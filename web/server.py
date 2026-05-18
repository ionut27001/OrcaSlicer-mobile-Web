"""Flask backend for the OrcaSlicer mobile web UI.

Endpoints:
  GET  /                          serve UI
  GET  /api/config                public config (printer, defaults)
  GET  /api/profiles              list machines/processes/filaments
  POST /api/upload                upload STL/3MF, returns job_id
  POST /api/jobs/<id>/slice       run slicer with given settings
  GET  /api/jobs                  list jobs
  GET  /api/jobs/<id>             job status
  GET  /api/jobs/<id>/log         slicer log
  GET  /api/jobs/<id>/gcode       download G-code
  GET  /api/jobs/<id>/gcode-text  G-code body (for in-browser preview)
  POST /api/jobs/<id>/send        push to Moonraker (Neptune 4 Pro)
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Optional

from flask import (Flask, abort, jsonify, request, send_file,
                   send_from_directory)

import orca_runner
import profile_baker
from moonraker import Moonraker, MoonrakerError


BASE = Path(__file__).resolve().parent
DEFAULT_CONFIG = BASE / "config.example.json"
USER_CONFIG = BASE / "config.json"


def load_config() -> dict:
    path = USER_CONFIG if USER_CONFIG.exists() else DEFAULT_CONFIG
    with path.open("r", encoding="utf-8") as f:
        cfg = json.load(f)
    cfg["resources_dir"] = str((BASE / cfg["resources_dir"]).resolve())
    cfg["data_dir"] = str((BASE / cfg["data_dir"]).resolve())
    return cfg


CONFIG = load_config()
DATA_DIR = Path(CONFIG["data_dir"])
JOBS_DIR = DATA_DIR / "jobs"
UPLOAD_DIR = DATA_DIR / "uploads"
JOBS_DIR.mkdir(parents=True, exist_ok=True)
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)


@dataclass
class Job:
    id: str
    status: str = "uploaded"   # uploaded | slicing | done | failed
    model_path: str = ""
    model_name: str = ""
    machine: str = ""
    process: str = ""
    filament: str = ""
    overrides: dict = field(default_factory=dict)
    gcode_path: str = ""
    gcode_size: int = 0
    error: str = ""
    duration_s: float = 0.0
    created_at: float = field(default_factory=time.time)


JOBS: dict[str, Job] = {}
JOBS_LOCK = threading.Lock()


def job_dir(job_id: str) -> Path:
    return JOBS_DIR / job_id


def save_job(job: Job) -> None:
    p = job_dir(job.id)
    p.mkdir(parents=True, exist_ok=True)
    with (p / "job.json").open("w", encoding="utf-8") as f:
        json.dump(asdict(job), f, ensure_ascii=False, indent=2)


def load_jobs() -> None:
    for sub in JOBS_DIR.iterdir():
        meta = sub / "job.json"
        if not meta.exists():
            continue
        try:
            with meta.open("r", encoding="utf-8") as f:
                data = json.load(f)
            JOBS[data["id"]] = Job(**data)
        except Exception:
            continue


load_jobs()


app = Flask(__name__, static_folder=str(BASE / "static"), static_url_path="")
app.config["MAX_CONTENT_LENGTH"] = CONFIG["max_upload_mb"] * 1024 * 1024


_SAFE_FILENAME = re.compile(r"[^A-Za-z0-9._-]+")


def sanitize_filename(name: str) -> str:
    base = os.path.basename(name)
    return _SAFE_FILENAME.sub("_", base) or "model"


@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.get("/api/config")
def api_config():
    return jsonify({
        "vendor": CONFIG["vendor"],
        "default_machine": CONFIG["default_machine"],
        "default_process": CONFIG["default_process"],
        "default_filament": CONFIG["default_filament"],
        "moonraker_url": CONFIG.get("moonraker_url", ""),
        "max_upload_mb": CONFIG["max_upload_mb"],
    })


@app.get("/api/profiles")
def api_profiles():
    vendor_dir = Path(CONFIG["resources_dir"]) / "profiles" / CONFIG["vendor"]
    machine_filter = request.args.get("machine_filter", "neptune 4")
    process_filter = request.args.get("process_filter", "neptune4")
    filament_filter = request.args.get("filament_filter", "neptune")
    machines = profile_baker.list_profiles(vendor_dir, "machine", machine_filter)
    processes = profile_baker.list_profiles(vendor_dir, "process", process_filter)
    filaments = profile_baker.list_profiles(vendor_dir, "filament", filament_filter)
    return jsonify({
        "machines": machines,
        "processes": processes,
        "filaments": filaments,
    })


@app.post("/api/upload")
def api_upload():
    if "file" not in request.files:
        return jsonify({"error": "no file"}), 400
    f = request.files["file"]
    if not f.filename:
        return jsonify({"error": "empty filename"}), 400
    name = sanitize_filename(f.filename)
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in {"stl", "3mf", "obj"}:
        return jsonify({"error": f"unsupported extension .{ext}"}), 400

    job_id = uuid.uuid4().hex[:12]
    jd = job_dir(job_id)
    jd.mkdir(parents=True, exist_ok=True)
    dest = jd / f"model.{ext}"
    f.save(dest)

    job = Job(
        id=job_id,
        model_path=str(dest),
        model_name=name,
        machine=CONFIG["default_machine"],
        process=CONFIG["default_process"],
        filament=CONFIG["default_filament"],
    )
    with JOBS_LOCK:
        JOBS[job_id] = job
    save_job(job)
    return jsonify(asdict(job))


@app.post("/api/jobs/<job_id>/slice")
def api_slice(job_id: str):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
    if job is None:
        abort(404)
    body = request.get_json(silent=True) or {}
    machine = body.get("machine") or job.machine
    process = body.get("process") or job.process
    filament = body.get("filament") or job.filament
    overrides = body.get("overrides") or {}
    plate = int(body.get("plate", 0))

    job.machine = machine
    job.process = process
    job.filament = filament
    job.overrides = overrides
    job.status = "slicing"
    job.error = ""
    job.gcode_path = ""
    save_job(job)

    def _run():
        try:
            req = orca_runner.SliceRequest(
                model_path=Path(job.model_path),
                machine=machine,
                process=process,
                filament=filament,
                overrides=overrides,
                plate=plate,
            )
            result = orca_runner.slice_job(
                job_dir(job_id),
                req,
                orca_binary=CONFIG["orca_binary"],
                resources_dir=Path(CONFIG["resources_dir"]),
                vendor=CONFIG["vendor"],
            )
            if result.returncode == 0 and result.gcode_path:
                job.status = "done"
                job.gcode_path = str(result.gcode_path)
                job.gcode_size = result.gcode_path.stat().st_size
            else:
                job.status = "failed"
                tail = "\n".join(result.log.splitlines()[-20:])
                job.error = f"orca-slicer exit {result.returncode}\n{tail}"
            job.duration_s = result.duration_s
        except Exception as exc:
            job.status = "failed"
            job.error = f"{type(exc).__name__}: {exc}"
        finally:
            save_job(job)

    threading.Thread(target=_run, daemon=True).start()
    return jsonify(asdict(job))


@app.get("/api/jobs")
def api_jobs():
    with JOBS_LOCK:
        items = sorted(JOBS.values(), key=lambda j: j.created_at, reverse=True)
    return jsonify([asdict(j) for j in items])


@app.get("/api/jobs/<job_id>")
def api_job(job_id: str):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
    if job is None:
        abort(404)
    return jsonify(asdict(job))


@app.get("/api/jobs/<job_id>/log")
def api_log(job_id: str):
    log = job_dir(job_id) / "log.txt"
    if not log.exists():
        return "", 204
    return send_file(log, mimetype="text/plain")


@app.get("/api/jobs/<job_id>/gcode")
def api_gcode(job_id: str):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
    if job is None or not job.gcode_path:
        abort(404)
    p = Path(job.gcode_path)
    if not p.exists():
        abort(404)
    return send_file(p, as_attachment=True, download_name=p.name)


@app.get("/api/jobs/<job_id>/gcode-text")
def api_gcode_text(job_id: str):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
    if job is None or not job.gcode_path:
        abort(404)
    p = Path(job.gcode_path)
    if not p.exists():
        abort(404)
    return send_file(p, mimetype="text/plain")


@app.get("/api/printer/status")
def api_printer_status():
    url = request.args.get("url") or CONFIG.get("moonraker_url")
    api_key = CONFIG.get("moonraker_api_key")
    if not url:
        return jsonify({"online": False, "error": "no moonraker_url"})
    try:
        mr = Moonraker(url, api_key=api_key, timeout=4.0)
        info = mr.info()
        return jsonify({"online": True, "info": info})
    except Exception as exc:
        return jsonify({"online": False, "error": f"{type(exc).__name__}: {exc}"})


@app.post("/api/jobs/<job_id>/send")
def api_send(job_id: str):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
    if job is None or not job.gcode_path:
        abort(404)
    body = request.get_json(silent=True) or {}
    start_print = bool(body.get("start_print", False))
    url = body.get("moonraker_url") or CONFIG.get("moonraker_url")
    api_key = body.get("moonraker_api_key") or CONFIG.get("moonraker_api_key")
    if not url:
        return jsonify({"error": "moonraker_url not configured"}), 400
    try:
        mr = Moonraker(url, api_key=api_key)
        result = mr.upload(Path(job.gcode_path), start_print=start_print)
    except (MoonrakerError, Exception) as exc:
        return jsonify({"error": f"{type(exc).__name__}: {exc}"}), 502
    return jsonify({"ok": True, "result": result})


if __name__ == "__main__":
    app.run(host=CONFIG["host"], port=CONFIG["port"], threaded=True)
