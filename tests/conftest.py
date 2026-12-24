import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


import uuid

import pytest


@pytest.fixture(autouse=True)
def _throwaway_mongo(monkeypatch):
    """Every test gets its own empty MongoDB database (dropped afterwards), never your real data."""
    from pymongo import MongoClient

    uri = os.environ.get("RCUT_TEST_MONGO_URI", "mongodb://localhost:27017")
    name = f"rcut_test_{uuid.uuid4().hex[:12]}"
    monkeypatch.setenv("RCUT_MONGO_URI", uri)
    monkeypatch.setenv("RCUT_MONGO_DB", name)
    monkeypatch.delenv("RADIXYN_MONGO_URI", raising=False)
    monkeypatch.delenv("RADIXYN_ACCOUNTS_DB", raising=False)
    yield
    MongoClient(uri, serverSelectionTimeoutMS=3000).drop_database(name)
