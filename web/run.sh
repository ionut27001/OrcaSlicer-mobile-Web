#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -d venv ]; then
  python3 -m venv venv
  ./venv/bin/pip install --upgrade pip
  ./venv/bin/pip install -r requirements.txt
fi

if [ ! -f config.json ]; then
  echo "config.json not found, copying defaults from config.example.json"
  cp config.example.json config.json
  echo "Edit web/config.json to set orca_binary path and moonraker_url."
fi

exec ./venv/bin/python server.py
