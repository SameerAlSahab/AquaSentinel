#!/usr/bin/env bash
# Run without Docker (Python 3.10+). Creates .venv on first use.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -d .venv ]; then
  python3 -m venv .venv
fi
# shellcheck disable=SC1091
source .venv/bin/activate
pip install -q -r requirements.txt
exec uvicorn backend.app.main:app --host 0.0.0.0 --port "${APP_PORT:-8000}" --workers 1
