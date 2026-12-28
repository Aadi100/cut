"""Small MongoDB helper (pymongo). Rows are plain dicts; MongoDB's own `_id` is never shown to callers.

Point it at a local server or at MongoDB Atlas just by changing the connection string (RCUT_MONGO_URI).
"""
from __future__ import annotations

import json
import time
from typing import Any

from pymongo import ASCENDING, DESCENDING, MongoClient, ReturnDocument
from pymongo.errors import DuplicateKeyError  # noqa: F401 - re-exported for callers

ASC, DESC = ASCENDING, DESCENDING


class DB:
    def __init__(self, uri: str, name: str, indexes: dict[str, list[tuple[list[tuple[str, int]], bool]]] | None = None):
        self.uri, self.name = uri, name
        self.client = MongoClient(uri, serverSelectionTimeoutMS=8000, appname="radixyn-cut")
        self.d = self.client[name]
        self.client.admin.command("ping")           # fail early with a clear error if the server is unreachable
        for coll, specs in (indexes or {}).items():
            for keys, unique in specs:
                self.d[coll].create_index(keys, unique=unique)

    # ---- helpers ---------------------------------------------------------------------
    @staticmethod
    def _clean(doc: dict | None) -> dict | None:
        if doc is not None:
            doc.pop("_id", None)
        return doc

    @staticmethod
    def _proj(fields: list[str] | None) -> dict | None:
        if not fields:
            return {"_id": 0}
        return {"_id": 0, **{f: 1 for f in fields}}

    def next_id(self, seq: str) -> int:
        """Auto-increment integer ids (users, API keys): atomic, safe across processes."""
        r = self.d["counters"].find_one_and_update({"_id": seq}, {"$inc": {"seq": 1}}, upsert=True,
                                                   return_document=ReturnDocument.AFTER)
        return int(r["seq"])

    # ---- reads -----------------------------------------------------------------------
    def one(self, coll: str, flt: dict | None = None, sort: list | None = None, fields: list[str] | None = None) -> dict | None:
        cur = self.d[coll].find(flt or {}, self._proj(fields), sort=sort or None, limit=1)
        return next(iter(cur), None)

    def all(self, coll: str, flt: dict | None = None, sort: list | None = None, limit: int = 0,
            fields: list[str] | None = None) -> list[dict]:
        return list(self.d[coll].find(flt or {}, self._proj(fields), sort=sort or None, limit=limit))

    def count(self, coll: str, flt: dict | None = None) -> int:
        return self.d[coll].count_documents(flt or {})

    # ---- writes ----------------------------------------------------------------------
    def insert(self, coll: str, doc: dict) -> None:
        self.d[coll].insert_one(dict(doc))

    def update(self, coll: str, flt: dict, set: dict | None = None, inc: dict | None = None, many: bool = False) -> int:
        """Update the first (or, with many=True, every) match. Returns how many matched."""
        ops: dict[str, Any] = {}
        if set:
            ops["$set"] = set
        if inc:
            ops["$inc"] = inc
        if not ops:
            return 0
        fn = self.d[coll].update_many if many else self.d[coll].update_one
        return fn(flt, ops).matched_count

    def upsert(self, coll: str, flt: dict, set: dict | None = None, inc: dict | None = None,
               on_insert: dict | None = None) -> None:
        ops: dict[str, Any] = {}
        if set:
            ops["$set"] = set
        if inc:
            ops["$inc"] = inc
        if on_insert:
            ops["$setOnInsert"] = on_insert
        self.d[coll].update_one(flt, ops, upsert=True)

    def replace(self, coll: str, flt: dict, doc: dict) -> None:
        self.d[coll].replace_one(flt, dict(doc), upsert=True)

    def claim(self, coll: str, flt: dict, sort: list, set: dict) -> dict | None:
        """Atomically take the first matching row and update it (so two workers never take the same job)."""
        r = self.d[coll].find_one_and_update(flt, {"$set": set}, sort=sort, projection={"_id": 0},
                                             return_document=ReturnDocument.AFTER)
        return r

    def delete(self, coll: str, flt: dict, many: bool = True) -> int:
        fn = self.d[coll].delete_many if many else self.d[coll].delete_one
        return fn(flt).deleted_count

    def drop(self) -> None:
        self.client.drop_database(self.name)

    def close(self) -> None:
        self.client.close()


def now() -> float:
    return time.time()


def dumps(x: Any) -> str:
    return json.dumps(x, ensure_ascii=False)


# (keys, unique) per collection
ACCOUNTS_INDEXES = {
    "users": [([("id", ASC)], True), ([("email", ASC)], True), ([("email_canon", ASC)], True)],
    "api_keys": [([("id", ASC)], True), ([("key_hash", ASC)], True), ([("user_id", ASC)], False)],
    "usage": [([("user_id", ASC), ("tool", ASC), ("period", ASC), ("metric", ASC)], True)],
    "billing_events": [([("source", ASC), ("event_id", ASC)], True), ([("email", ASC)], False)],
}

APP_INDEXES = {
    "media": [([("id", ASC)], True), ([("user_id", ASC), ("created", ASC)], False), ([("user_id", ASC), ("sha256", ASC)], False)],
    "projects": [([("user_id", ASC), ("id", ASC)], True)],
    "renders": [([("id", ASC)], True), ([("status", ASC), ("priority", DESC), ("created", ASC)], False)],
    "transcripts": [([("id", ASC)], True), ([("status", ASC), ("created", ASC)], False)],
    "proxies": [([("media_id", ASC)], True), ([("status", ASC), ("created", ASC)], False)],
    "project_versions": [([("user_id", ASC), ("project_id", ASC), ("rev", ASC)], True)],
    "reviews": [([("id", ASC)], True), ([("user_id", ASC), ("project_id", ASC)], False)],
    "review_comments": [([("id", ASC)], True), ([("review_id", ASC), ("created", ASC)], False)],
}
