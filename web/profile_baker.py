"""Walks the `inherits` chain of an OrcaSlicer profile (machine / process /
filament) and produces a single self-contained JSON. The OrcaSlicer CLI
loads each file independently without resolving inheritance, so we have to
flatten beforehand.

The resources/profiles/<vendor>/ tree contains intermediate parents like
`fdm_process_neptune4_common.json` and roots like `fdm_process_common.json`.
We search the whole vendor tree by name match.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Optional


def _index_vendor(vendor_dir: Path) -> dict[str, Path]:
    index: dict[str, Path] = {}
    for path in vendor_dir.rglob("*.json"):
        try:
            with path.open("r", encoding="utf-8") as f:
                data = json.load(f)
        except Exception:
            continue
        name = data.get("name")
        if isinstance(name, str):
            index.setdefault(name, path)
    return index


_VENDOR_CACHE: dict[Path, dict[str, Path]] = {}


def vendor_index(vendor_dir: Path) -> dict[str, Path]:
    vendor_dir = vendor_dir.resolve()
    if vendor_dir not in _VENDOR_CACHE:
        _VENDOR_CACHE[vendor_dir] = _index_vendor(vendor_dir)
    return _VENDOR_CACHE[vendor_dir]


def _load(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def bake(profile_path: Path, vendor_dir: Path) -> dict:
    """Return a flattened dict for the profile at `profile_path`.

    Walks `inherits` parents in `vendor_dir`. Child fields override parent
    fields, mirroring how OrcaSlicer's profile system applies overlays.
    """
    index = vendor_index(vendor_dir)
    chain: list[dict] = []
    current = _load(profile_path)
    chain.append(current)
    seen = {current.get("name")}

    while True:
        parent_name = current.get("inherits")
        if not parent_name:
            break
        if parent_name in seen:
            raise ValueError(f"Inheritance cycle on {parent_name}")
        seen.add(parent_name)
        parent_path = index.get(parent_name)
        if parent_path is None:
            raise FileNotFoundError(
                f"Parent profile not found in {vendor_dir}: {parent_name}"
            )
        current = _load(parent_path)
        chain.append(current)

    flat: dict = {}
    for layer in reversed(chain):
        for k, v in layer.items():
            if k in ("inherits", "instantiation"):
                continue
            flat[k] = v

    flat.pop("inherits", None)
    flat.pop("instantiation", None)
    return flat


def write_baked(profile_name: str, profile_type: str, vendor_dir: Path,
                out_dir: Path) -> Path:
    """Find a profile by name + type, bake it, and write to `out_dir`.

    Returns the path to the produced file.
    """
    index = vendor_index(vendor_dir)
    src = index.get(profile_name)
    if src is None:
        raise FileNotFoundError(f"Profile '{profile_name}' not in {vendor_dir}")
    baked = bake(src, vendor_dir)
    if baked.get("type") != profile_type:
        raise ValueError(
            f"Profile '{profile_name}' is type '{baked.get('type')}', "
            f"expected '{profile_type}'"
        )
    out_dir.mkdir(parents=True, exist_ok=True)
    safe_name = profile_name.replace("/", "_").replace(":", "_")
    out = out_dir / f"{profile_type}_{safe_name}.json"
    with out.open("w", encoding="utf-8") as f:
        json.dump(baked, f, ensure_ascii=False, indent=2)
    return out


def list_profiles(vendor_dir: Path, profile_type: str,
                  printer_filter: Optional[str] = None) -> list[str]:
    """List instantiable profile names of a given type.

    For `process`, restrict to those whose flattened `compatible_printers`
    or whose path matches the printer family if a filter is given.
    """
    names: list[tuple[str, Path]] = []
    for path in vendor_dir.rglob("*.json"):
        try:
            data = _load(path)
        except Exception:
            continue
        if data.get("type") != profile_type:
            continue
        if data.get("instantiation") != "true":
            continue
        name = data.get("name")
        if not isinstance(name, str):
            continue
        names.append((name, path))

    if not printer_filter:
        return sorted({n for n, _ in names})

    filt = printer_filter.lower()
    matched: set[str] = set()
    for name, path in names:
        if filt in name.lower() or filt in str(path).lower():
            matched.add(name)
            continue
        try:
            flat = bake(path, vendor_dir)
        except Exception:
            continue
        compat = flat.get("compatible_printers") or []
        if isinstance(compat, list) and any(filt in str(c).lower() for c in compat):
            matched.add(name)
    return sorted(matched)
