# OrcaSlicer Mobile Web

Mobile-friendly web interface to drive the OrcaSlicer CLI from a phone
browser. The slicer runs **on a server** (your PC, Raspberry Pi, or a NAS)
— this tree only ships the Python backend that wraps `orca-slicer` plus a
self-contained HTML/CSS/JS frontend.

Default printer target: **Elegoo Neptune 4 Pro** (Klipper + Moonraker).

## Features

- Upload `.stl` / `.3mf` / `.obj` from your phone
- Pick machine, process, and filament profiles
- Quick overrides: layer height, infill %, walls, infill pattern, supports,
  brim type and width
- Slice via `orca-slicer` and download the resulting G-code
- In-browser 2D layer-by-layer G-code preview with pinch/scroll/pan
- One-tap upload to the printer via the Moonraker API, with optional
  "start print after upload"
- Job history with status, duration, and per-job G-code download
- PWA manifest, so you can install it to the home screen

## Prerequisites

- A built `orca-slicer` binary on the server. Linux build:

  ```bash
  ./build_linux.sh -d         # deps
  ./build_linux.sh -s         # slicer
  ```

  Binary lands at `build/src/orca-slicer`.

- Python 3.9+ and `python3-venv`.

## Setup

```bash
cd web
cp config.example.json config.json
# edit config.json — at minimum set:
#   orca_binary      → absolute path to your built orca-slicer
#   moonraker_url    → http://<neptune-ip>:7125
./run.sh
```

The server listens on `0.0.0.0:8765` by default. Open
`http://<server-ip>:8765` on your Android browser. To make it look like a
real app, use Chrome's "Install app" / "Add to Home screen".

## Configuration

`web/config.json` (created automatically from `config.example.json` on
first run):

| Key | Meaning |
|---|---|
| `orca_binary` | Path to the `orca-slicer` executable |
| `resources_dir` | Where `resources/profiles` lives (default: `../resources`, the OrcaSlicer tree) |
| `data_dir` | Where uploads and job outputs are stored |
| `vendor` | Profile vendor folder under `resources/profiles/` (default `Elegoo`) |
| `default_machine` / `default_process` / `default_filament` | Profile names preselected in the UI |
| `moonraker_url` | Moonraker base URL (`http://host:7125`) |
| `moonraker_api_key` | Optional, only if your Moonraker has auth enabled |
| `host`, `port` | Where the Flask server binds |
| `max_upload_mb` | Upload size limit |

## How profiles are applied

OrcaSlicer profile JSONs use an `"inherits": "..."` chain. The CLI does
not resolve that chain by itself, so `profile_baker.py` walks the chain
inside `resources/profiles/<vendor>/`, flattens it, and writes a
self-contained JSON into the per-job workspace. User-supplied overrides
(layer height, infill, supports, brim, …) are merged on top of the baked
process JSON before invoking the slicer.

The actual command for a slice job looks roughly like:

```
orca-slicer \
  --slice 0 \
  --load-settings "<job>/profiles/machine_*.json;<job>/profiles/process_*.json" \
  --load-filaments "<job>/profiles/filament_*.json" \
  --outputdir "<job>/output" \
  <job>/model.stl
```

The exact command for every job is stored at `data/jobs/<id>/command.txt`,
and the full slicer log at `data/jobs/<id>/log.txt`.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET`  | `/`                          | UI |
| `GET`  | `/api/config`                | Public config |
| `GET`  | `/api/profiles`              | List machines / processes / filaments |
| `POST` | `/api/upload`                | Upload a model, returns a job id |
| `POST` | `/api/jobs/<id>/slice`       | Start a slice |
| `GET`  | `/api/jobs`                  | List jobs |
| `GET`  | `/api/jobs/<id>`             | Job status |
| `GET`  | `/api/jobs/<id>/log`         | Slicer log |
| `GET`  | `/api/jobs/<id>/gcode`       | Download G-code |
| `GET`  | `/api/jobs/<id>/gcode-text`  | G-code for the in-browser preview |
| `POST` | `/api/jobs/<id>/send`        | Upload G-code to Moonraker |

## Security notes

- The server is intended for **trusted LANs**. There is no authentication.
  Do **not** expose it to the public internet. If you need remote access,
  put it behind a Tailscale tailnet, a reverse proxy with auth, or an SSH
  tunnel.
- Uploaded filenames are sanitized but inputs are treated as binary blobs,
  not parsed.
- Moonraker API keys are kept in `config.json`; treat that file as a
  secret.

## Troubleshooting

- **`orca-slicer: command not found`** — set the absolute path in
  `config.json`.
- **`Parent profile not found ... fdm_process_neptune4_common`** —
  `resources_dir` is wrong; point it at the `resources/` next to the
  OrcaSlicer source.
- **Slice fails with `CLI_INVALID_PARAMS`** — open
  `data/jobs/<id>/log.txt` to see what the slicer rejected.
- **Moonraker upload `401/403`** — your Moonraker has auth on; set
  `moonraker_api_key`.
- **No G-code in `output/`** — make sure the chosen filament's
  `compatible_printers` list includes the Neptune 4 Pro variant; that's
  the most common cause of an empty output.
