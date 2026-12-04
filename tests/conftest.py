"""Test configuration: isolated temp database, baseline reloaded on start."""
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

_TMP = tempfile.mkdtemp(prefix="aqs-test-")
os.environ["VAR_DIR"] = _TMP
os.environ["DB_PATH"] = os.path.join(_TMP, "test.db")
os.environ["LOG_DIR"] = os.path.join(_TMP, "logs")
os.environ["ADMIN_TOKEN"] = ""
os.environ["RESET_ON_START"] = "true"
os.environ["LOG_LEVEL"] = "WARNING"
os.environ.pop("CLOCK_OVERRIDE", None)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402


@pytest.fixture(scope="session")
def client():
    from backend.app.main import app
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture()
def fresh(client):
    """Reset to the Data_Pack baseline and clear all faults before a test."""
    client.post("/api/v1/system/faults", json={"fault": "all_off"})
    res = client.post("/api/v1/scenarios/reset")
    assert res.status_code == 200, res.text
    return client


def item(queue: dict, dma_id: str) -> dict:
    return next(i for i in queue["items"] if i["dma_id"] == dma_id)
