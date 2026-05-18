"""Runs the orca-slicer CLI as a subprocess. Builds a job workspace,
applies user overrides on top of baked profiles, and invokes the binary.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import profile_baker


@dataclass
class SliceRequest:
    model_path: Path
    machine: str
    process: str
    filament: str
    overrides: dict
    plate: int = 0


@dataclass
class SliceResult:
    returncode: int
    gcode_path: Optional[Path]
    log: str
    duration_s: float


# Subset of process keys we let the UI override. Each one maps to its
# expected serialized form in OrcaSlicer profile JSONs (mostly strings).
_OVERRIDE_KEYS = {
    "layer_height",
    "initial_layer_print_height",
    "sparse_infill_density",
    "sparse_infill_pattern",
    "wall_loops",
    "top_shell_layers",
    "bottom_shell_layers",
    "enable_support",
    "support_type",
    "support_threshold_angle",
    "brim_type",
    "brim_width",
    "enable_arc_fitting",
    "outer_wall_speed",
    "inner_wall_speed",
    "infill_speed",
    "travel_speed",
}


def apply_overrides(process_json: Path, overrides: dict) -> None:
    """Patch a baked process JSON in place with user-supplied overrides."""
    with process_json.open("r", encoding="utf-8") as f:
        data = json.load(f)
    for key, value in overrides.items():
        if key not in _OVERRIDE_KEYS:
            continue
        if value is None or value == "":
            continue
        if isinstance(value, bool):
            data[key] = "1" if value else "0"
        else:
            data[key] = str(value)
    with process_json.open("w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def slice_job(job_dir: Path, req: SliceRequest, *, orca_binary: str,
              resources_dir: Path, vendor: str) -> SliceResult:
    job_dir.mkdir(parents=True, exist_ok=True)
    profiles_dir = job_dir / "profiles"
    output_dir = job_dir / "output"
    profiles_dir.mkdir(exist_ok=True)
    output_dir.mkdir(exist_ok=True)

    vendor_dir = (resources_dir / "profiles" / vendor).resolve()

    machine_json = profile_baker.write_baked(
        req.machine, "machine", vendor_dir, profiles_dir
    )
    process_json = profile_baker.write_baked(
        req.process, "process", vendor_dir, profiles_dir
    )
    filament_json = profile_baker.write_baked(
        req.filament, "filament", vendor_dir, profiles_dir
    )

    if req.overrides:
        apply_overrides(process_json, req.overrides)

    load_settings = f"{machine_json};{process_json}"
    load_filaments = str(filament_json)

    cmd = [
        orca_binary,
        "--slice", str(req.plate),
        "--load-settings", load_settings,
        "--load-filaments", load_filaments,
        "--outputdir", str(output_dir),
        "--debug", "2",
        str(req.model_path),
    ]

    start = time.monotonic()
    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=1800,
            check=False,
        )
        log = proc.stdout.decode("utf-8", errors="replace")
        rc = proc.returncode
    except subprocess.TimeoutExpired as e:
        log = (e.stdout or b"").decode("utf-8", errors="replace") + \
            "\n[ERROR] slicing timed out after 30 minutes"
        rc = 124
    duration = time.monotonic() - start

    gcode = next((p for p in sorted(output_dir.rglob("*.gcode"))), None)

    (job_dir / "command.txt").write_text(" ".join(cmd), encoding="utf-8")
    (job_dir / "log.txt").write_text(log, encoding="utf-8")

    return SliceResult(returncode=rc, gcode_path=gcode, log=log,
                       duration_s=duration)
