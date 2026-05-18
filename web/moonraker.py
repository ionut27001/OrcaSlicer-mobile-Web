"""Minimal Moonraker REST client for the Elegoo Neptune 4 Pro (Klipper).

Two operations: upload a G-code file, optionally autostart printing it.
Reference: https://moonraker.readthedocs.io/en/latest/web_api/
"""

from __future__ import annotations

from pathlib import Path
from typing import Optional

import requests


class MoonrakerError(RuntimeError):
    pass


class Moonraker:
    def __init__(self, base_url: str, api_key: Optional[str] = None,
                 timeout: float = 30.0):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key or None
        self.timeout = timeout

    def _headers(self) -> dict:
        return {"X-Api-Key": self.api_key} if self.api_key else {}

    def info(self) -> dict:
        r = requests.get(
            f"{self.base_url}/printer/info",
            headers=self._headers(),
            timeout=self.timeout,
        )
        r.raise_for_status()
        return r.json().get("result", {})

    def upload(self, gcode_path: Path, *, start_print: bool = False,
               remote_name: Optional[str] = None) -> dict:
        if not gcode_path.exists():
            raise FileNotFoundError(gcode_path)
        name = remote_name or gcode_path.name
        with gcode_path.open("rb") as f:
            files = {"file": (name, f, "application/octet-stream")}
            data = {
                "root": "gcodes",
                "print": "true" if start_print else "false",
            }
            r = requests.post(
                f"{self.base_url}/server/files/upload",
                headers=self._headers(),
                files=files,
                data=data,
                timeout=max(self.timeout, 600),
            )
        if not r.ok:
            raise MoonrakerError(
                f"upload failed: {r.status_code} {r.text[:500]}"
            )
        return r.json().get("result", {})
