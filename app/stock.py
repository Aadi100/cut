"""Free stock footage from Pexels (optional): search videos and fetch one for the editor's library.

The key stays on the server (PEXELS_API_KEY in .env); the browser never sees it. Files are fetched by the server
because Pexels' video links don't allow the editor's page to download them directly, and kept in a small cache.
"""
from __future__ import annotations

import os
import re
import tempfile
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

API = "https://api.pexels.com"
MAX_BYTES = 300 * 1024 * 1024
FILE_HOSTS = ("pexels.com",)          # only files on Pexels' own hosts are fetched


class StockError(Exception):
    def __init__(self, msg: str, status: int = 400):
        super().__init__(msg)
        self.status = status


def _pick_file(files: list[dict], max_h: int = 1080) -> dict | None:
    """The sharpest mp4 that is at most 1080 lines tall (smaller files edit faster in a browser)."""
    mp4 = [f for f in files if isinstance(f, dict) and f.get("link") and "mp4" in str(f.get("file_type", ""))
           and (f.get("width") or 0) > 0 and (f.get("height") or 0) > 0]
    fits = [f for f in mp4 if min(f["width"], f["height"]) <= max_h]
    pool = fits or mp4
    return max(pool, key=lambda f: f["width"] * f["height"]) if pool else None


def _host_ok(url: str) -> bool:
    u = urlparse(url)
    h = (u.hostname or "").lower()
    return u.scheme == "https" and any(h == d or h.endswith("." + d) for d in FILE_HOSTS)


class Stock:
    def __init__(self, key: str, cache_dir: Path, client: httpx.Client | None = None, per_hour: int = 120):
        self.key = key
        self.cache = Path(cache_dir)
        self.client = client or httpx.Client(timeout=30, follow_redirects=True)
        self.per_hour = per_hour
        self.calls: dict[Any, list[float]] = {}

    @property
    def ready(self) -> bool:
        return bool(self.key)

    def _limit(self, who: Any) -> None:
        now = time.time()
        recent = [t for t in self.calls.get(who, []) if t > now - 3600]
        if len(recent) >= self.per_hour:
            raise StockError("Too many stock searches this hour. Try again later.", 429)
        self.calls[who] = recent + [now]

    def _get(self, path: str, params: dict | None = None) -> dict:
        if not self.ready:
            raise StockError("Stock footage needs a free Pexels key: set PEXELS_API_KEY in the server's .env and restart it.", 503)
        try:
            r = self.client.get(f"{API}{path}", params=params, headers={"Authorization": self.key})
        except httpx.HTTPError as e:
            raise StockError(f"Couldn't reach Pexels: {type(e).__name__}", 502) from e
        if r.status_code in (401, 403):
            raise StockError("Pexels refused the key. Check PEXELS_API_KEY in the server's .env.", 502)
        if r.status_code == 429:
            raise StockError("Pexels says too many requests for now. Try again in a while.", 429)
        if r.status_code == 404:
            raise StockError("That stock video is gone.", 404)
        if r.status_code >= 400:
            raise StockError(f"Pexels answered {r.status_code}.", 502)
        return r.json()

    @staticmethod
    def _video(v: dict) -> dict | None:
        f = _pick_file(v.get("video_files") or [])
        if not f or not v.get("id"):
            return None
        user = v.get("user") or {}
        return {"id": int(v["id"]), "duration": float(v.get("duration") or 0), "width": f["width"], "height": f["height"],
                "thumb": str(v.get("image") or "") if _host_ok(str(v.get("image") or "")) else "", "by": str(user.get("name") or "")[:80],
                "page": str(v.get("url") or "")}

    def search(self, who: Any, query: str, orientation: str = "", per_page: int = 12) -> list[dict]:
        q = re.sub(r"\s+", " ", str(query or "")).strip()[:80]
        if not q:
            raise StockError("Type what the footage should show.")
        self._limit(who)
        params: dict[str, Any] = {"query": q, "per_page": max(1, min(30, int(per_page))), "size": "medium"}
        if orientation in ("landscape", "portrait", "square"):
            params["orientation"] = orientation
        data = self._get("/videos/search", params)
        out = [self._video(v) for v in data.get("videos") or [] if isinstance(v, dict)]
        return [v for v in out if v]

    def thumb(self, url: str) -> tuple[bytes, str]:
        """A search result's picture, fetched for the page so the browser only talks to this server."""
        if not _host_ok(url) or len(url) > 500:
            raise StockError("Not a Pexels picture.", 400)
        key = re.sub(r"[^A-Za-z0-9]+", "_", urlparse(url).path)[-120:] or "x"
        self.cache.mkdir(parents=True, exist_ok=True)
        dst = self.cache / f"thumb-{key}"
        if dst.exists():
            return dst.read_bytes(), "image/jpeg"
        try:
            r = self.client.get(url)
        except httpx.HTTPError as e:
            raise StockError(f"Couldn't reach Pexels: {type(e).__name__}", 502) from e
        kind = r.headers.get("content-type", "").split(";")[0]
        if r.status_code >= 400 or not kind.startswith("image/") or len(r.content) > 2_000_000:
            raise StockError("That picture isn't available.", 404)
        dst.write_bytes(r.content)
        return r.content, kind

    def file(self, who: Any, video_id: int) -> tuple[Path, dict]:
        """Download (or reuse) one video. Returns the local path and its details."""
        vid = int(video_id)
        if vid <= 0:
            raise StockError("No such stock video.", 404)
        self.cache.mkdir(parents=True, exist_ok=True)
        dst = self.cache / f"pexels-{vid}.mp4"
        self._limit(who)
        v = self._get(f"/videos/videos/{vid}")
        info = self._video(v)
        f = _pick_file(v.get("video_files") or [])
        if not info or not f:
            raise StockError("That stock video has no file the editor can use.", 404)
        if dst.exists() and dst.stat().st_size > 0:
            return dst, info
        if not _host_ok(f["link"]):
            raise StockError("That stock video's file isn't on Pexels.", 502)
        fd, tmp = tempfile.mkstemp(dir=self.cache, suffix=".part")
        size = 0
        try:
            with os.fdopen(fd, "wb") as out, self.client.stream("GET", f["link"]) as r:
                if r.status_code >= 400:
                    raise StockError(f"Pexels answered {r.status_code} for the file.", 502)
                for chunk in r.iter_bytes(1 << 16):
                    size += len(chunk)
                    if size > MAX_BYTES:
                        raise StockError("That stock video is too big.", 413)
                    out.write(chunk)
            if size == 0:
                raise StockError("The stock video came back empty.", 502)
            os.replace(tmp, dst)
        except httpx.HTTPError as e:
            raise StockError(f"Couldn't download from Pexels: {type(e).__name__}", 502) from e
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)
        return dst, info
