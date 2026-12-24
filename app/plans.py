"""Plans and limits. Plan names are shared by every Radixyn tool; limits are per tool.

Override with RCUT_PLANS_JSON='{"pro": {"render_minutes": 900}}' (merged into the defaults).
Editing and exporting in the browser are free and unmetered; these limits cover the server only.
"""
from __future__ import annotations

import json
import os

TOOL = "editor"

PLANS: dict[str, dict] = {
    "free": {
        "title": "Free", "price_usd": 0,
        "render_minutes": 20,       # minutes of finished video rendered on the server per month
        "max_render_minutes": 10,   # longest single server render
        "max_height": 1080,         # tallest server render (1080p)
        "caption_minutes": 30,      # minutes of speech turned into captions per month
        "max_file_mb": 500, "storage_days": 3,
        "priority": 0, "api": False,
    },
    "pro": {
        "title": "Pro", "price_usd": 5,
        "render_minutes": 300, "max_render_minutes": 60, "max_height": 2160, "caption_minutes": 600,
        "max_file_mb": 2000, "storage_days": 14, "priority": 1, "api": True,
    },
    "max": {
        "title": "Max", "price_usd": 12,
        "render_minutes": 1000, "max_render_minutes": 180, "max_height": 2160, "caption_minutes": 2000,
        "max_file_mb": 4000, "storage_days": 30, "priority": 2, "api": True,
    },
}

_override = os.environ.get("RCUT_PLANS_JSON", "")
if _override:
    for _name, _vals in json.loads(_override).items():
        PLANS.setdefault(_name, dict(PLANS["free"])).update(_vals)

METRICS = ("render_minutes", "caption_minutes")


def limits(plan: str) -> dict:
    return {"name": plan if plan in PLANS else "free", **PLANS.get(plan, PLANS["free"])}
