"""Server-side work: media uploads, saved projects and server renders."""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import BinaryIO, Callable

from .accounts import Accounts, LimitError
from .asr import ASRError, make_asr
from .config import Settings, load_dotenv
from .db import ACCOUNTS_INDEXES, APP_INDEXES, DB, now
from .jobs import RenderFailed, RenderQueue, ffmpeg_runner
from .media import ProbeError, ext_of, parse_probe, run_ffprobe
from .plans import TOOL, limits
from .ai import AIError, Planner, translate_lines
from .stock import Stock, StockError
from .render import KINDS, ProjectError, build_command, check_project, measure_noise_floor, output_size

LOCAL_USER = {"id": 0, "email": "local", "name": "Local", "effective_plan": "max", "is_admin": True, "plan": "max"}


class UserError(Exception):
    def __init__(self, msg: str, status: int = 400):
        super().__init__(msg)
        self.user_message, self.status = msg, status


def project_info(project: dict) -> dict:
    """A few facts for the projects list: length, clip and file counts, frame size."""
    clips = [c for c in (project.get("clips") or []) if isinstance(c, dict)]
    end = 0.0
    for c in clips:
        try:
            sp = float(c.get("speed") or 1) or 1.0
            end = max(end, float(c.get("start", 0)) + (float(c.get("out", 0)) - float(c.get("in", 0))) / sp)
        except (TypeError, ValueError):
            continue
    st = project.get("settings") or {}
    media = project.get("media") or {}
    return {"duration": round(end, 2), "clips": len(clips), "files": len(media),
            "on_server": sum(1 for m in media.values() if isinstance(m, dict) and m.get("serverId")),
            "width": st.get("width"), "height": st.get("height")}


def new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(8)}"


class Service:
    def __init__(self, s: Settings | None = None, *, runner=None, prober: Callable[[str], dict] | None = None,
                 autostart: bool = True, asr=None, audio_extractor: Callable[[str, str], None] | None = None):
        load_dotenv()
        self.s = s or Settings()
        self.db = DB(self.s.mongo_uri, self.s.mongo_db, APP_INDEXES)
        if (self.s.accounts_mongo_uri, self.s.accounts_db) == (self.s.mongo_uri, self.s.mongo_db):
            acc_db = self.db            # one database holds both; accounts get their own indexes
            for coll, specs in ACCOUNTS_INDEXES.items():
                for keys, unique in specs:
                    acc_db.d[coll].create_index(keys, unique=unique)
        else:
            acc_db = DB(self.s.accounts_mongo_uri, self.s.accounts_db, ACCOUNTS_INDEXES)
        self.acc = Accounts(acc_db, self.s.secret_key, self.s.admins)
        self.prober = prober or (lambda path: run_ffprobe(self.s.ffprobe, path))
        self.q = RenderQueue(self.db, runner or ffmpeg_runner, timeout=self.s.render_timeout,
                             on_done=self._render_done, autostart=autostart)
        self._last_cleanup = 0.0
        self._cleanup_lock = threading.Lock()
        self.asr = asr if asr is not None else make_asr(self.s)
        self.extract_audio = audio_extractor or self._ffmpeg_audio
        self._asr_wake = threading.Event()
        self._asr_stop = threading.Event()
        self.db.update("transcripts", {"status": "running"}, set={"status": "queued", "progress": 0}, many=True)
        self.db.update("proxies", {"status": "running"}, set={"status": "queued", "progress": 0}, many=True)
        self.proxy_runner = runner or ffmpeg_runner
        self.planner = Planner(self.s)
        self._review_calls: dict[str, list[float]] = {}
        self.stock = Stock(self.s.pexels_key, self.s.data_dir / "stock")
        self._ai_calls: dict[int, list[float]] = {}
        self._proxy_wake = threading.Event()
        if autostart:
            threading.Thread(target=self._asr_loop, name="captions", daemon=True).start()
            threading.Thread(target=self._proxy_loop, name="proxies", daemon=True).start()

    # ---- users -----------------------------------------------------------------------------
    def plan(self, u: dict) -> dict:
        return limits(u.get("effective_plan", "free"))

    def usage_summary(self, u: dict) -> dict:
        used = {} if self.s.open_server else self.acc.usage(u["id"], TOOL)
        lim = self.plan(u)
        return {m: {"used": round(used.get(m, 0), 2), "limit": lim[m]} for m in ("render_minutes", "caption_minutes")}

    # ---- media -----------------------------------------------------------------------------
    def save_media(self, u: dict, name: str, stream: BinaryIO) -> dict:
        self.cleanup_soon()
        name = (os.path.basename(name or "file") or "file")[:200]
        ext = ext_of(name)
        max_mb = min(self.s.max_upload_mb, self.plan(u)["max_file_mb"])
        mid = new_id("m")
        folder = self.s.data_dir / "media" / str(u["id"])
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / (f"{mid}.{ext}" if ext.isalnum() and len(ext) <= 5 else mid)
        h = hashlib.sha256()
        size = 0
        with open(path, "wb") as out:
            while True:
                chunk = stream.read(1 << 20)
                if not chunk:
                    break
                size += len(chunk)
                if size > max_mb * 1024 * 1024:
                    out.close()
                    path.unlink(missing_ok=True)
                    raise UserError(f"Files can be up to {max_mb} MB on your plan", 413)
                h.update(chunk)
                out.write(chunk)
        if size == 0:
            path.unlink(missing_ok=True)
            raise UserError("The file is empty")
        digest = h.hexdigest()
        same = self.db.one("media", {"user_id": u["id"], "sha256": digest})
        if same and os.path.exists(same["path"]):
            path.unlink(missing_ok=True)
            self.db.update("media", {"id": same["id"]}, set={"last_used": now()})
            return self._media_out(same)
        try:
            info = parse_probe(self.prober(str(path)), name)
        except ProbeError as e:
            path.unlink(missing_ok=True)
            raise UserError(str(e)) from e
        self.db.insert("media", {"id": mid, "user_id": u["id"], "name": name, "kind": info["kind"], "ext": ext,
                                 "size": size, "path": str(path), "duration": info["duration"], "width": info["width"],
                                 "height": info["height"], "has_audio": int(info["has_audio"]), "sha256": digest,
                                 "created": now(), "last_used": now()})
        return self._media_out(self.db.one("media", {"id": mid}))

    @staticmethod
    def _media_out(m: dict) -> dict:
        return {"id": m["id"], "name": m["name"], "kind": m["kind"], "size": m["size"], "duration": m["duration"],
                "width": m["width"], "height": m["height"], "has_audio": bool(m["has_audio"])}

    def media(self, u: dict, mid: str) -> dict:
        m = self.db.one("media", {"id": mid, "user_id": u["id"]})
        if not m or not os.path.exists(m["path"]):
            raise UserError("Media not found", 404)
        return m

    def delete_media(self, u: dict, mid: str) -> None:
        m = self.media(u, mid)
        Path(m["path"]).unlink(missing_ok=True)
        self._drop_proxy(mid)
        self.db.delete("media", {"id": mid})

    def _drop_proxy(self, mid: str) -> None:
        r = self.db.one("proxies", {"media_id": mid}, fields=["path"])
        if r and r["path"]:
            Path(r["path"]).unlink(missing_ok=True)
        self.db.delete("proxies", {"media_id": mid})

    # ---- projects ----------------------------------------------------------------------------
    KEEP_VERSIONS = 30

    def save_project(self, u: dict, pid: str, project: dict, rev: int | None = None, thumb: str | None = None,
                     force: bool = False) -> dict:
        """Save a project. `rev` is the revision the editor last loaded or saved: if someone saved a newer one since
        (another computer or tab), nothing is overwritten and the answer is a 409 that says so, unless `force`.
        Every save that changes something is kept as a version (the last 30)."""
        if not isinstance(project, dict) or not pid or len(pid) > 80:
            raise UserError("Bad project")
        raw = json.dumps(project, ensure_ascii=False)
        if len(raw) > self.s.max_project_kb * 1024:
            raise UserError("This project is too large to save on the server", 413)
        if thumb is not None and (not isinstance(thumb, str) or not thumb.startswith("data:image/jpeg;base64,") or len(thumb) > 80_000):
            thumb = None
        name = str(project.get("name") or "Untitled project")[:120]
        cur = self.db.one("projects", {"user_id": u["id"], "id": pid}, fields=["rev", "data"])
        if cur and not force and rev is not None and int(rev) != cur["rev"]:
            raise UserError(f"This project was saved from another computer or tab since you opened it (version {cur['rev']})", 409)
        info = json.dumps(project_info(project))
        if cur and cur["data"] == raw:
            if thumb:
                self.db.update("projects", {"user_id": u["id"], "id": pid}, set={"thumb": thumb})
            return {"id": pid, "name": name, "rev": cur["rev"], "updated": now(), "changed": False}
        new_rev = (cur["rev"] if cur else 0) + 1
        t = now()
        fields = {"name": name, "data": raw, "updated": t, "rev": new_rev, "info": info}
        first = {"id": pid, "user_id": u["id"], "created": t}
        if thumb:                       # a save without a new thumbnail keeps the old one
            fields["thumb"] = thumb
        else:
            first["thumb"] = None
        self.db.upsert("projects", {"user_id": u["id"], "id": pid}, set=fields, on_insert=first)
        self.db.insert("project_versions", {"user_id": u["id"], "project_id": pid, "rev": new_rev, "name": name,
                                            "data": raw, "created": t})
        self.db.delete("project_versions", {"user_id": u["id"], "project_id": pid,
                                            "rev": {"$lte": new_rev - self.KEEP_VERSIONS}})
        self._touch_project_media(u, project)
        return {"id": pid, "name": name, "rev": new_rev, "updated": t, "changed": True}

    def _touch_project_media(self, u: dict, project: dict) -> None:
        """Files a saved project uses count as used, so the clean-up keeps them while the project is in use."""
        ids = [m.get("serverId") for m in (project.get("media") or {}).values() if isinstance(m, dict) and m.get("serverId")]
        for mid in ids[:500]:
            self.db.update("media", {"id": str(mid), "user_id": u["id"]}, set={"last_used": now()})

    def list_projects(self, u: dict) -> list[dict]:
        rows = self.db.all("projects", {"user_id": u["id"]}, sort=[("updated", -1)],
                           fields=["id", "name", "created", "updated", "rev", "thumb", "info"])
        for r in rows:
            r["info"] = json.loads(r["info"]) if r.get("info") else None
        return rows

    def load_project(self, u: dict, pid: str) -> dict:
        r = self.db.one("projects", {"user_id": u["id"], "id": pid}, fields=["data", "rev", "updated"])
        if not r:
            raise UserError("Project not found", 404)
        project = json.loads(r["data"])
        self._touch_project_media(u, project)
        return {"project": project, "rev": r["rev"], "updated": r["updated"]}

    def project_versions(self, u: dict, pid: str) -> list[dict]:
        if not self.db.one("projects", {"user_id": u["id"], "id": pid}, fields=["id"]):
            raise UserError("Project not found", 404)
        rows = self.db.all("project_versions", {"user_id": u["id"], "project_id": pid}, sort=[("rev", -1)],
                           fields=["rev", "name", "created", "data"])
        return [{"rev": r["rev"], "name": r["name"], "created": r["created"], "info": project_info(json.loads(r["data"]))}
                for r in rows]

    def project_version(self, u: dict, pid: str, rev: int) -> dict:
        r = self.db.one("project_versions", {"user_id": u["id"], "project_id": pid, "rev": int(rev)}, fields=["data"])
        if not r:
            raise UserError("That version is no longer kept", 404)
        return {"project": json.loads(r["data"]), "rev": int(rev)}

    def delete_project(self, u: dict, pid: str) -> None:
        self.db.delete("projects", {"user_id": u["id"], "id": pid})
        self.db.delete("project_versions", {"user_id": u["id"], "project_id": pid})

    # ---- renders -----------------------------------------------------------------------------
    def start_render(self, u: dict, project: dict, media_map: dict, quality: str = "high",
                     max_height: int | None = None, frame: dict | None = None, kind: str = "video",
                     audio_format: str | None = None, gif: dict | None = None, loudness: dict | None = None) -> dict:
        if not self.s.render_enabled:
            raise UserError("Server exports are turned off on this server", 503)
        lim = self.plan(u)
        try:
            p = check_project(project, max_clips=self.s.max_clips)
        except ProjectError as e:
            raise UserError(str(e)) from e
        minutes = p["duration"] / 60
        if minutes > lim["max_render_minutes"]:
            raise UserError(f"Server exports on your plan can be up to {lim['max_render_minutes']} minutes long", 402)
        height = min(int(max_height or p["settings"]["height"]), lim["max_height"])
        if not self.s.open_server:
            try:
                self.acc.check(u, TOOL, "render_minutes", minutes)
            except LimitError as e:
                raise UserError(f"{e}. Export in your browser instead (free and unlimited), or upgrade.", 402) from e
        if self.db.count("renders", {"user_id": u["id"], "status": {"$in": ["queued", "running"]}}) >= 2:
            raise UserError("You already have renders waiting. Wait for them to finish.", 429)
        files = {}
        used = {c["mediaId"] for c in p["clips"]}
        for local_id in used:
            server_id = (media_map or {}).get(local_id)
            if not server_id:
                raise UserError("Some files were not uploaded")
            m = self.media(u, str(server_id))
            files[local_id] = {"path": m["path"], "kind": m["kind"], "width": m["width"], "height": m["height"],
                               "has_audio": bool(m["has_audio"])}
            self.db.update("media", {"id": m["id"]}, set={"last_used": now()})
        rid = new_id("r")
        # what to make: an MP4, a GIF, or the sound alone
        what = kind if kind in ("video", "gif") else (audio_format if audio_format in ("m4a", "mp3", "wav") else "m4a")
        if not isinstance(frame, dict):
            frame = None
        ext = KINDS[what][0]
        out = str(self.s.data_dir / "renders" / f"{rid}.{ext}")
        # noise removal needs each clip's noise level: measure it from the clip's own sound
        floors = {}
        for c in p["clips"]:
            if (c.get("clean") or {}).get("denoise", 0) > 0 and c["mediaId"] in files and files[c["mediaId"]]["kind"] != "image":
                floors[c["id"]] = measure_noise_floor(self.s.ffmpeg, files[c["mediaId"]]["path"], c["in"], c["out"] - c["in"])
        try:
            plan = build_command(project, files, out, ffmpeg=self.s.ffmpeg, max_height=height,
                                 quality=quality if quality in ("standard", "high", "max") else "high",
                                 preset=self.s.x264_preset, threads=self.s.ffmpeg_threads, max_clips=self.s.max_clips,
                                 frame=frame, kind=what, gif=gif if isinstance(gif, dict) else None,
                                 loudness=loudness if isinstance(loudness, dict) else None, noise_floors=floors)
        except ProjectError as e:
            raise UserError(str(e)) from e
        self.q.submit(rid, u["id"], {"argv": plan.argv, "minutes": minutes,
                                     "size": [plan.width, plan.height], "kind": what},
                      out, plan.duration, priority=lim["priority"])
        return self.render(u, rid)

    def render(self, u: dict, rid: str) -> dict:
        j = self.db.one("renders", {"id": rid, "user_id": u["id"]})
        if not j:
            raise UserError("Render not found", 404)
        out = {"id": j["id"], "status": j["status"], "progress": j["progress"], "message": j["message"],
               "duration": j["duration"], "created": j["created"], "finished": j["finished"]}
        if j["status"] == "queued":
            out["ahead"] = self.q.position(rid)
        return out

    def render_download(self, u: dict, rid: str) -> tuple[str, str, str]:
        """(path, mime type, file name) of a finished render."""
        path = self.render_file(u, rid)
        ext = os.path.splitext(path)[1].lstrip(".") or "mp4"
        mime = next((m for e, m in KINDS.values() if e == ext), "application/octet-stream")
        return path, mime, f"{rid}.{ext}"

    def render_file(self, u: dict, rid: str) -> str:
        j = self.db.one("renders", {"id": rid, "user_id": u["id"]})
        if not j or j["status"] != "done" or not j["out_path"] or not os.path.exists(j["out_path"]):
            raise UserError("The video is not ready (or has been cleaned up)", 404)
        return j["out_path"]

    def cancel_render(self, u: dict, rid: str) -> None:
        self.render(u, rid)
        self.q.cancel(rid)

    def _render_done(self, job: dict) -> None:
        if self.s.open_server or not job.get("user_id"):
            return
        minutes = json.loads(job["params"]).get("minutes", 0)
        self.acc.charge(job["user_id"], TOOL, "render_minutes", float(minutes))

    # ---- automatic captions --------------------------------------------------------------------
    def start_transcript(self, u: dict, media_id: str, language: str = "auto") -> dict:
        if self.asr is None:
            raise UserError("Automatic captions are not set up on this server. Import a caption file instead.", 503)
        language = language if language in ("auto", "en", "ur", "hi", "ar", "es", "fr", "de", "tr", "pa") else "auto"
        m = self.media(u, media_id)
        if m["kind"] == "image" or not m["has_audio"]:
            raise UserError("This file has no sound to turn into captions")
        done = self.db.one("transcripts", {"user_id": u["id"], "sha256": m["sha256"], "language": language,
                                           "status": "done"}, sort=[("created", -1)], fields=["id"])
        if done:                      # same file, same language: reuse, no charge
            return self.transcript(u, done["id"])
        minutes = float(m["duration"] or 0) / 60
        if not self.s.open_server:
            try:
                self.acc.check(u, TOOL, "caption_minutes", minutes)
            except LimitError as e:
                raise UserError(f"{e}. Import a caption file instead, or upgrade.", 402) from e
        if self.db.count("transcripts", {"user_id": u["id"], "status": {"$in": ["queued", "running"]}}) >= 3:
            raise UserError("You already have captions being made. Wait for them to finish.", 429)
        tid = new_id("t")
        self.db.insert("transcripts", {"id": tid, "user_id": u["id"], "media_id": m["id"], "sha256": m["sha256"],
                                       "language": language, "status": "queued", "progress": 0, "message": "",
                                       "result": None, "minutes": minutes, "created": now(), "finished": None})
        self._asr_wake.set()
        return self.transcript(u, tid)

    def transcript(self, u: dict, tid: str) -> dict:
        t = self.db.one("transcripts", {"id": tid, "user_id": u["id"]})
        if not t:
            raise UserError("Captions job not found", 404)
        out = {"id": t["id"], "media_id": t["media_id"], "status": t["status"], "progress": t["progress"],
               "message": t["message"]}
        if t["status"] == "done" and t["result"]:
            out["result"] = json.loads(t["result"])
        return out

    # ---- AI editing ------------------------------------------------------------------------------
    def stock_search(self, u: dict, query: str, orientation: str = "") -> dict:
        try:
            return {"videos": self.stock.search(u["id"], query, orientation), "credit": "Videos from Pexels"}
        except StockError as e:
            raise UserError(str(e), e.status) from e

    def stock_thumb(self, url: str):
        try:
            return self.stock.thumb(url)
        except StockError as e:
            raise UserError(str(e), e.status) from e

    def stock_file(self, u: dict, video_id: int):
        try:
            return self.stock.file(u["id"], video_id)
        except StockError as e:
            raise UserError(str(e), e.status) from e

    def ai_plan(self, u: dict, instruction: str, summary: dict, history: list | None = None) -> dict:
        """An edit plan from DeepSeek for what the person typed or said (see app/ai.py)."""
        calls = [t for t in self._ai_calls.get(u["id"], []) if t > now() - 3600]
        if len(calls) >= self.s.ai_requests_per_hour:
            raise UserError("That's a lot of AI requests this hour. Wait a few minutes and try again.", 429)
        calls.append(now())
        self._ai_calls[u["id"]] = calls
        try:
            return self.planner.plan(instruction, summary if isinstance(summary, dict) else {}, history if isinstance(history, list) else [])
        except AIError as e:
            raise UserError(str(e), e.status) from e

    def ai_translate(self, u: dict, lines: list, language: str) -> dict:
        """Caption lines translated by DeepSeek (counts as one AI request per 150 lines)."""
        calls = [t for t in self._ai_calls.get(u["id"], []) if t > now() - 3600]
        need = max(1, -(-len(lines if isinstance(lines, list) else []) // 150))
        if len(calls) + need > self.s.ai_requests_per_hour:
            raise UserError("That's a lot of AI requests this hour. Wait a few minutes and try again.", 429)
        self._ai_calls[u["id"]] = calls + [now()] * need
        try:
            return translate_lines(self.planner, lines, language)
        except AIError as e:
            raise UserError(str(e), e.status) from e

    def ai_listen(self, u: dict, filename: str, fileobj, language: str = "auto") -> dict:
        """Words from a short spoken request (up to 2 minutes), with the server's speech-to-text."""
        if self.asr is None:
            raise UserError("Speech to text is not set up on this server. Type the request instead.", 503)
        tmp = self.s.data_dir / "tmp"
        src = tmp / f"voice_{secrets.token_hex(6)}{Path(filename or 'v.webm').suffix[:8] or '.webm'}"
        wav = src.with_suffix(".wav")
        try:
            size = 0
            with open(src, "wb") as f:
                while chunk := fileobj.read(1 << 16):
                    size += len(chunk)
                    if size > 20 * 1024 * 1024:
                        raise UserError("That recording is too long. Keep spoken requests under 2 minutes.", 413)
                    f.write(chunk)
            self.extract_audio(str(src), str(wav))
            lang = language if language in ("auto", "en", "ur") else "auto"
            res = self.asr.transcribe(wav, lang, 120.0, lambda *_: None)
            text = " ".join(str(seg.get("text", "")).strip() for seg in res.get("segments", [])).strip() or str(res.get("text", "")).strip()
            return {"text": text[:2000], "language": res.get("language", lang)}
        except ASRError as e:
            raise UserError(str(e), 422) from e
        finally:
            src.unlink(missing_ok=True)
            wav.unlink(missing_ok=True)

    def _ffmpeg_audio(self, src: str, dst: str) -> None:
        r = subprocess.run([self.s.ffmpeg, "-nostdin", "-v", "error", "-y", "-i", src, "-vn", "-ac", "1", "-ar", "16000",
                            "-c:a", "pcm_s16le", dst], capture_output=True, text=True, timeout=1800)
        if r.returncode != 0:
            raise ASRError("Could not read the sound in this file")

    def run_transcript_once(self) -> bool:
        t = self.db.claim("transcripts", {"status": "queued"}, [("created", 1)], {"status": "running", "progress": 0})
        if not t:
            return False
        m = self.db.one("media", {"id": t["media_id"]})
        wav = self.s.data_dir / "tmp" / f"{t['id']}.wav"
        try:
            if not m or not os.path.exists(m["path"]):
                raise ASRError("The uploaded file is gone; upload it again")
            self.extract_audio(m["path"], str(wav))
            last = [0.0]

            def progress(p: float):
                if p - last[0] >= 0.02:
                    last[0] = p
                    self.db.update("transcripts", {"id": t["id"]}, set={"progress": round(p, 3)})

            result = self.asr.transcribe(wav, t["language"], float(m["duration"] or 0), progress)
            self.db.update("transcripts", {"id": t["id"]},
                           set={"status": "done", "progress": 1, "result": json.dumps(result, ensure_ascii=False),
                                "finished": now()})
            if not self.s.open_server and t["user_id"]:
                self.acc.charge(t["user_id"], TOOL, "caption_minutes", float(t["minutes"] or 0))
        except Exception as e:  # noqa: BLE001 - report every failure to the user
            msg = str(e) if isinstance(e, ASRError) else f"Captions failed: {e}"
            self.db.update("transcripts", {"id": t["id"]}, set={"status": "error", "message": msg[:300], "finished": now()})
        finally:
            wav.unlink(missing_ok=True)
        return True

    def _asr_loop(self):
        while not self._asr_stop.is_set():
            try:
                if self.run_transcript_once():
                    continue
            except Exception:  # noqa: BLE001
                time.sleep(2)
            self._asr_wake.wait(timeout=5)
            self._asr_wake.clear()

    # ---- editing copies ----------------------------------------------------------------------
    PROXY_SHORT_SIDE = 720

    def start_proxy(self, u: dict, media_id: str) -> dict:
        """Make a light H.264 copy of a video for editing in the browser (for files the browser can't play, or
        that are too heavy to scrub). The original stays for the final export."""
        m = self.media(u, media_id)
        if m["kind"] != "video":
            raise UserError("Editing copies are for videos")
        have = self.db.one("proxies", {"media_id": media_id})
        if have and have["status"] in ("queued", "running"):
            return self.proxy(u, media_id)
        if have and have["status"] == "done" and have["path"] and os.path.exists(have["path"]):
            return self.proxy(u, media_id)
        if self.db.count("proxies", {"user_id": u["id"], "status": {"$in": ["queued", "running"]}}) >= 4:
            raise UserError("Several editing copies are already being made. Wait for them to finish.", 429)
        self.db.replace("proxies", {"media_id": media_id},
                        {"media_id": media_id, "user_id": u["id"], "status": "queued", "progress": 0, "message": "",
                         "path": None, "width": None, "height": None, "created": now(), "finished": None})
        self._proxy_wake.set()
        return self.proxy(u, media_id)

    def proxy(self, u: dict, media_id: str) -> dict:
        r = self.db.one("proxies", {"media_id": media_id, "user_id": u["id"]})
        if not r:
            raise UserError("No editing copy for this file", 404)
        return {"media_id": media_id, "status": r["status"], "progress": r["progress"], "message": r["message"],
                "width": r["width"], "height": r["height"]}

    def proxy_file(self, u: dict, media_id: str) -> str:
        r = self.db.one("proxies", {"media_id": media_id, "user_id": u["id"]})
        if not r or r["status"] != "done" or not r["path"] or not os.path.exists(r["path"]):
            raise UserError("The editing copy isn't ready", 404)
        return r["path"]

    def proxy_command(self, src: str, dst: str, width: int, height: int) -> tuple[list, int, int]:
        """ffmpeg arguments for an editing copy: short side at most 720 px, a keyframe every half second so
        scrubbing is quick, and AAC sound."""
        short = self.PROXY_SHORT_SIDE
        w, h = width or 1280, height or 720
        k = min(1.0, short / max(1, min(w, h)))
        ow, oh = max(2, int(round(w * k / 2)) * 2), max(2, int(round(h * k / 2)) * 2)
        argv = [self.s.ffmpeg, "-nostdin", "-y", "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
                "-vf", f"scale={ow}:{oh}:flags=bicubic,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast",
                "-crf", "26", "-g", "15", "-keyint_min", "15", "-sc_threshold", "0", "-c:a", "aac", "-b:a", "128k",
                "-ac", "2", "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", dst]
        return argv, ow, oh

    def run_proxy_once(self) -> bool:
        r = self.db.claim("proxies", {"status": "queued"}, [("created", 1)], {"status": "running", "progress": 0})
        if not r:
            return False
        m = self.db.one("media", {"id": r["media_id"]})
        folder = self.s.data_dir / "proxies" / str(r["user_id"])
        folder.mkdir(parents=True, exist_ok=True)
        dst = folder / f"{r['media_id']}.mp4"
        try:
            if not m or not os.path.exists(m["path"]):
                raise RenderFailed("The uploaded file is gone; upload it again")
            argv, ow, oh = self.proxy_command(m["path"], str(dst), m["width"], m["height"])
            last = [0.0]

            def progress(pct: float):
                if pct - last[0] >= 0.02:
                    last[0] = pct
                    self.db.update("proxies", {"media_id": r["media_id"]}, set={"progress": round(pct, 3)})

            self.proxy_runner(argv, float(m["duration"] or 1), progress, threading.Event(), self.s.render_timeout)
            if not dst.exists() or dst.stat().st_size == 0:
                raise RenderFailed("The editing copy came out empty")
            self.db.update("proxies", {"media_id": r["media_id"]},
                           set={"status": "done", "progress": 1, "path": str(dst), "width": ow, "height": oh,
                                "finished": now()})
        except Exception as e:  # noqa: BLE001 - report every failure to the user
            dst.unlink(missing_ok=True)
            msg = str(e) if isinstance(e, RenderFailed) else f"Could not make the editing copy: {e}"
            self.db.update("proxies", {"media_id": r["media_id"]}, set={"status": "error", "message": msg[:300], "finished": now()})
        return True

    def _proxy_loop(self):
        while not self._asr_stop.is_set():
            try:
                if self.run_proxy_once():
                    continue
            except Exception:  # noqa: BLE001
                time.sleep(2)
            self._proxy_wake.wait(timeout=5)
            self._proxy_wake.clear()

    def stop(self):
        self.q.stop()
        self._asr_stop.set()
        self._asr_wake.set()
        self._proxy_wake.set()

    # ---- housekeeping ------------------------------------------------------------------------
    # ---- review links: a finished video others can watch and comment on, by time ------------------
    REVIEW_DAYS = 14
    REVIEW_TYPES = {"mp4": "video/mp4", "webm": "video/webm", "gif": "image/gif", "mp3": "audio/mpeg", "wav": "audio/wav",
                    "m4a": "audio/mp4"}

    def create_review(self, u: dict, name: str, stream: BinaryIO, project_id: str, title: str) -> dict:
        ext = ext_of(name or "video.mp4")
        if ext not in self.REVIEW_TYPES:
            raise UserError("Review links take a finished video, GIF or sound file")
        if self.db.count("reviews", {"user_id": u["id"], "expires": {"$gt": now()}}) >= 50:
            raise UserError("You have 50 review links open. Delete old ones first.", 429)
        token = secrets.token_urlsafe(18)
        folder = self.s.data_dir / "reviews"
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"{token}.{ext}"
        max_mb = min(self.s.max_upload_mb, self.plan(u)["max_file_mb"])
        size = 0
        with open(path, "wb") as out:
            while chunk := stream.read(1 << 20):
                size += len(chunk)
                if size > max_mb * 1024 * 1024:
                    out.close()
                    path.unlink(missing_ok=True)
                    raise UserError(f"Files can be up to {max_mb} MB on your plan", 413)
                out.write(chunk)
        if size == 0:
            path.unlink(missing_ok=True)
            raise UserError("The file is empty")
        doc = {"id": token, "user_id": u["id"], "project_id": str(project_id or "")[:80],
               "title": re.sub(r"[\x00-\x1f]", " ", str(title or "Untitled"))[:120].strip() or "Untitled",
               "path": str(path), "mime": self.REVIEW_TYPES[ext], "size": size, "created": now(),
               "expires": now() + self.REVIEW_DAYS * 86400}
        self.db.insert("reviews", doc)
        return self._review_out(doc)

    @staticmethod
    def _review_out(r: dict, comments: list | None = None) -> dict:
        out = {"token": r["id"], "url": f"/r/{r['id']}", "title": r["title"], "project_id": r.get("project_id", ""),
               "kind": r["mime"].split("/")[0], "created": r["created"], "expires": r["expires"]}
        if comments is not None:
            out["comments"] = comments
        return out

    def _comments(self, rid: str) -> list:
        return [{"id": c["id"], "t": c["t"], "name": c["name"], "text": c["text"], "created": c["created"]}
                for c in self.db.all("review_comments", {"review_id": rid}, sort=[("created", 1)])]

    def _open_review(self, token: str) -> dict:
        r = self.db.one("reviews", {"id": str(token)[:64]}) if re.fullmatch(r"[A-Za-z0-9_-]{16,64}", str(token)) else None
        if not r or r["expires"] < now() or not os.path.exists(r["path"]):
            raise UserError("This review link has ended or doesn't exist", 404)
        return r

    def public_review(self, token: str) -> dict:
        r = self._open_review(token)
        return self._review_out(r, self._comments(r["id"]))

    def review_media(self, token: str) -> tuple[str, str]:
        r = self._open_review(token)
        return r["path"], r["mime"]

    def add_review_comment(self, token: str, ip: str, t: float, name: str, text: str) -> dict:
        r = self._open_review(token)
        recent = [x for x in self._review_calls.get(ip, []) if x > now() - 3600]
        if len(recent) >= 60:
            raise UserError("That's a lot of comments this hour. Try again later.", 429)
        if self.db.count("review_comments", {"review_id": r["id"]}) >= 500:
            raise UserError("This review has the most comments it can take", 429)
        clean = lambda x, n: re.sub(r"[\x00-\x08\x0b-\x1f]", "", str(x or "")).strip()[:n]  # noqa: E731
        text = clean(text, 1000)
        if not text:
            raise UserError("Write a comment first")
        try:
            t = max(0.0, min(36000.0, float(t)))
        except (TypeError, ValueError):
            t = 0.0
        c = {"id": new_id("rc"), "review_id": r["id"], "t": round(t, 2), "name": clean(name, 60) or "Viewer",
             "text": text, "created": now()}
        self.db.insert("review_comments", c)
        self._review_calls[ip] = recent + [now()]
        return {k: c[k] for k in ("id", "t", "name", "text", "created")}

    def project_reviews(self, u: dict, project_id: str) -> list:
        rows = self.db.all("reviews", {"user_id": u["id"], "project_id": str(project_id)[:80], "expires": {"$gt": now()}},
                           sort=[("created", -1)])
        return [self._review_out(r, self._comments(r["id"])) for r in rows]

    def delete_review(self, u: dict, token: str) -> None:
        r = self.db.one("reviews", {"id": str(token)[:64], "user_id": u["id"]})
        if not r:
            raise UserError("Review link not found", 404)
        Path(r["path"]).unlink(missing_ok=True)
        self.db.delete("review_comments", {"review_id": r["id"]})
        self.db.delete("reviews", {"id": r["id"]})

    def cleanup_soon(self) -> None:
        if time.time() - self._last_cleanup > 3600 and self._cleanup_lock.acquire(blocking=False):
            try:
                self._last_cleanup = time.time()
                self.cleanup()
            finally:
                self._cleanup_lock.release()

    def cleanup(self) -> dict:
        """Delete finished renders after RENDERS_KEEP_HOURS and uploads unused for the plan's storage days."""
        gone = {"renders": 0, "media": 0}
        cutoff = now() - self.s.renders_keep_hours * 3600
        for j in self.db.all("renders", {"status": {"$in": ["done", "error", "cancelled"]}, "finished": {"$lt": cutoff}},
                             fields=["id", "out_path"]):
            if j["out_path"]:
                Path(j["out_path"]).unlink(missing_ok=True)
            self.db.delete("renders", {"id": j["id"]})
            gone["renders"] += 1
        for m in self.db.all("media", fields=["id", "user_id", "path", "last_used"]):
            plan = "max"
            if not self.s.open_server and m["user_id"]:
                try:
                    plan = self.acc.user(m["user_id"])["effective_plan"]
                except Exception:  # noqa: BLE001 - deleted account
                    plan = "free"
            if m["last_used"] < now() - limits(plan)["storage_days"] * 86400:
                Path(m["path"]).unlink(missing_ok=True)
                self._drop_proxy(m["id"])
                self.db.delete("media", {"id": m["id"]})
                gone["media"] += 1
        for r in self.db.all("reviews", {"expires": {"$lt": now()}}, fields=["id", "path"]):
            Path(r["path"]).unlink(missing_ok=True)
            self.db.delete("review_comments", {"review_id": r["id"]})
            self.db.delete("reviews", {"id": r["id"]})
        shutil.rmtree(self.s.data_dir / "tmp", ignore_errors=True)
        (self.s.data_dir / "tmp").mkdir(exist_ok=True)
        return gone
