"""Render queue: one ffmpeg render at a time (a CPU server has no room for two), kept in MongoDB so the queue
survives restarts. The ffmpeg runner can be swapped out, which is how the tests avoid running ffmpeg."""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from typing import Callable

from .db import DB, now
from .render import parse_progress

Runner = Callable[[list, float, Callable[[float], None], threading.Event, int], None]


class RenderFailed(Exception):
    pass


def ffmpeg_runner(argv: list, duration: float, on_progress: Callable[[float], None], cancel: threading.Event,
                  timeout: int) -> None:
    """Run ffmpeg, report progress from -progress pipe:1, stop on cancel or timeout."""
    proc = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
    err_tail: list[str] = []

    def read_err():
        for line in proc.stderr:  # keep the last lines for the error message
            err_tail.append(line.rstrip())
            del err_tail[:-15]

    t = threading.Thread(target=read_err, daemon=True)
    t.start()
    started = time.time()
    try:
        for line in proc.stdout:
            if cancel.is_set() or time.time() - started > timeout:
                proc.kill()
                break
            p = parse_progress(line, duration)
            if p is not None:
                on_progress(p)
        proc.wait(timeout=30)
    finally:
        if proc.poll() is None:
            proc.kill()
    t.join(timeout=2)
    if cancel.is_set():
        raise RenderFailed("cancelled")
    if time.time() - started > timeout:
        raise RenderFailed("The render took too long and was stopped")
    if proc.returncode != 0:
        detail = next((l for l in reversed(err_tail) if l.strip()), "")
        raise RenderFailed(f"ffmpeg failed: {detail[:300]}")


class RenderQueue:
    def __init__(self, db: DB, runner: Runner = ffmpeg_runner, timeout: int = 7200,
                 on_done: Callable[[dict], None] | None = None, autostart: bool = True):
        self.db = db
        self.runner = runner
        self.timeout = timeout
        self.on_done = on_done or (lambda job: None)
        self.cancels: dict[str, threading.Event] = {}
        self._stop = threading.Event()
        self._wake = threading.Event()
        # anything left "running" from a previous process is retried
        self.db.update("renders", {"status": "running"}, set={"status": "queued", "progress": 0}, many=True)
        self.thread = None
        if autostart:
            self.start()

    def start(self):
        self.thread = threading.Thread(target=self._loop, name="render-queue", daemon=True)
        self.thread.start()

    def stop(self):
        self._stop.set()
        self._wake.set()
        for ev in self.cancels.values():
            ev.set()

    def submit(self, job_id: str, user_id: int, params: dict, out_path: str, duration: float, priority: int = 0) -> None:
        self.db.insert("renders", {"id": job_id, "user_id": user_id, "status": "queued", "progress": 0, "message": "",
                                   "params": json.dumps(params), "out_path": out_path, "duration": duration,
                                   "priority": priority, "created": now(), "started": None, "finished": None})
        self._wake.set()

    def cancel(self, job_id: str) -> None:
        self.db.update("renders", {"id": job_id, "status": "queued"}, set={"status": "cancelled", "finished": now()})
        ev = self.cancels.get(job_id)
        if ev:
            ev.set()

    def position(self, job_id: str) -> int:
        j = self.db.one("renders", {"id": job_id}, fields=["priority", "created"])
        if not j:
            return 0
        return self.db.count("renders", {"status": {"$in": ["queued", "running"]},
                                         "$or": [{"priority": {"$gt": j["priority"]}},
                                                 {"priority": j["priority"], "created": {"$lt": j["created"]}}]})

    def run_once(self) -> bool:
        """Run the next queued render. Returns False when the queue is empty."""
        job = self.db.claim("renders", {"status": "queued"}, [("priority", -1), ("created", 1)],
                            {"status": "running", "started": now(), "progress": 0, "message": ""})
        if not job:
            return False
        cancel = threading.Event()
        self.cancels[job["id"]] = cancel
        params = json.loads(job["params"])
        last = [0.0]

        def progress(p: float):
            if p - last[0] >= 0.01 or p >= 1:
                last[0] = p
                self.db.update("renders", {"id": job["id"]}, set={"progress": round(p, 4)})

        try:
            self.runner(params["argv"], float(job["duration"]), progress, cancel, self.timeout)
            if not os.path.exists(job["out_path"]) or os.path.getsize(job["out_path"]) == 0:
                raise RenderFailed("ffmpeg finished but wrote no video")
            self.db.update("renders", {"id": job["id"]}, set={"status": "done", "progress": 1, "finished": now()})
            self.on_done(self.db.one("renders", {"id": job["id"]}))
        except RenderFailed as e:
            status = "cancelled" if str(e) == "cancelled" else "error"
            self.db.update("renders", {"id": job["id"]},
                           set={"status": status, "message": "" if status == "cancelled" else str(e), "finished": now()})
            _remove(job["out_path"])
        except Exception as e:  # noqa: BLE001 - never let one job kill the worker
            self.db.update("renders", {"id": job["id"]},
                           set={"status": "error", "message": f"Render failed: {e}", "finished": now()})
            _remove(job["out_path"])
        finally:
            self.cancels.pop(job["id"], None)
        return True

    def _loop(self):
        while not self._stop.is_set():
            try:
                if self.run_once():
                    continue
            except Exception:  # noqa: BLE001
                time.sleep(2)
            self._wake.wait(timeout=5)
            self._wake.clear()


def _remove(path: str | None) -> None:
    if path:
        try:
            os.remove(path)
        except OSError:
            pass
