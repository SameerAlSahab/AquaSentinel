@echo off
REM Run without Docker on Windows (Python 3.10+). Creates .venv on first use.
cd /d "%~dp0\.."
if not exist .venv (
  python -m venv .venv
)
call .venv\Scripts\activate.bat
pip install -q -r requirements.txt
uvicorn backend.app.main:app --host 0.0.0.0 --port 8000 --workers 1
