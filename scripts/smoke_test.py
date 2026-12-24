"""Whole-server check: makes two tiny clips with ffmpeg, uploads them, renders a project on the server and checks
the MP4. Run against a server you started, for example:

    RCUT_OPEN_SERVER=1 uvicorn app.main:app --port 8020 &
    python scripts/smoke_test.py http://127.0.0.1:8020

On a server with sign-in, pass --email and --password of a test account (it is created if missing).
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx


def make_media(folder: Path) -> tuple[Path, Path]:
    ff = shutil.which("ffmpeg")
    if not ff:
        sys.exit("ffmpeg is needed to make the test clips")
    clip, music = folder / "bars.mp4", folder / "tone.m4a"
    subprocess.run([ff, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=4", "-f", "lavfi", "-i",
                    "sine=frequency=330:duration=4", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                    str(clip)], check=True)
    subprocess.run([ff, "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=523:duration=6", "-c:a", "aac",
                    str(music)], check=True)
    return clip, music


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("base", nargs="?", default="http://127.0.0.1:8020")
    ap.add_argument("--email")
    ap.add_argument("--password")
    a = ap.parse_args()
    c = httpx.Client(base_url=a.base, timeout=120)
    info = c.get("/api/info").json()
    print("server:", info)
    if not info["open"]:
        if not (a.email and a.password):
            sys.exit("This server needs sign-in: pass --email and --password")
        r = c.post("/api/auth/login", json={"email": a.email, "password": a.password})
        if r.status_code != 200:
            r = c.post("/api/auth/signup", json={"email": a.email, "password": a.password})
        r.raise_for_status()
        c.headers["Authorization"] = f"Bearer {r.json()['token']}"
    with tempfile.TemporaryDirectory() as tmp:
        clip, music = make_media(Path(tmp))
        up = {}
        for key, path in (("L1", clip), ("L2", music)):
            with open(path, "rb") as f:
                r = c.post("/api/media", files={"file": (path.name, f)})
            r.raise_for_status()
            up[key] = r.json()["id"]
            print("uploaded", path.name, r.json())
        project = {
            "id": "smoke", "name": "Smoke test",
            "settings": {"width": 1280, "height": 720, "fps": 30, "background": "#202020"},
            "media": {"L1": {"id": "L1", "kind": "video", "width": 640, "height": 360, "hasAudio": True},
                      "L2": {"id": "L2", "kind": "audio"}},
            "tracks": [{"id": "V2", "kind": "video"}, {"id": "V1", "kind": "video"}, {"id": "A1", "kind": "audio"}],
            "clips": [
                # two halves of the same video joined by a cross dissolve, the first one with a warm colour look
                {"id": "a", "trackId": "V1", "mediaId": "L1", "start": 0, "in": 0, "out": 2, "x": 0, "y": 0, "scale": 1, "opacity": 1, "volume": 1,
                 "fx": {"temperature": 45, "saturation": 8, "brightness": 3}},
                {"id": "a2", "trackId": "V1", "mediaId": "L1", "start": 2, "in": 2, "out": 4, "x": 0, "y": 0, "scale": 1, "opacity": 1, "volume": 1,
                 "transition": {"type": "fade", "dur": 1}},
                {"id": "b", "trackId": "V2", "mediaId": "L1", "start": 1, "in": 1, "out": 3, "x": 300, "y": -150, "scale": 0.35, "opacity": 0.8, "volume": 0},
                {"id": "c", "trackId": "A1", "mediaId": "L2", "start": 0.5, "in": 0, "out": 5, "x": 0, "y": 0, "scale": 1, "opacity": 1, "volume": 0.4},
            ],
        }
        r = c.post("/api/renders", json={"project": project, "media": up, "quality": "standard"})
        r.raise_for_status()
        rid = r.json()["id"]
        t0 = time.time()
        while True:
            st = c.get(f"/api/renders/{rid}").json()
            print(f"  {st['status']} {st['progress']:.0%}")
            if st["status"] in ("done", "error", "cancelled"):
                break
            time.sleep(1)
        if st["status"] != "done":
            sys.exit(f"render failed: {st}")
        out = Path(tmp) / "out.mp4"
        out.write_bytes(c.get(f"/api/renders/{rid}/file").content)
        probe = json.loads(subprocess.run([shutil.which("ffprobe") or "ffprobe", "-v", "error", "-print_format", "json",
                                           "-show_format", "-show_streams", str(out)], capture_output=True, text=True).stdout)
        dur = float(probe["format"]["duration"])
        v = next(s for s in probe["streams"] if s["codec_type"] == "video")
        print(f"OK: {dur:.2f} s, {v['width']}x{v['height']} {v['codec_name']}, rendered in {time.time() - t0:.1f} s")
        assert abs(dur - 5.5) < 0.15 and v["width"] == 1280

        # projects: save twice (two versions), a stale save is refused, the earlier save comes back
        project["id"] = f"prj_smoke_{int(time.time())}"
        project["media"]["L1"]["serverId"] = up["L1"]
        r1 = c.put(f"/api/projects/{project['id']}", json={"project": project}).json()
        project["name"] = "Smoke test, second save"
        r2 = c.put(f"/api/projects/{project['id']}", json={"project": project, "rev": r1["rev"]}).json()
        stale = c.put(f"/api/projects/{project['id']}", json={"project": project | {"name": "x"}, "rev": r1["rev"]})
        vers = c.get(f"/api/projects/{project['id']}/versions").json()
        first = c.get(f"/api/projects/{project['id']}/versions/{vers[-1]['rev']}").json()["project"]
        assert r2["rev"] == r1["rev"] + 1 and stale.status_code == 409 and len(vers) == 2 and first["name"] != project["name"]
        c.delete(f"/api/projects/{project['id']}")
        # a GIF and the sound alone
        g = c.post("/api/renders", json={"project": project, "media": up, "kind": "gif", "gif": {"width": 320, "fps": 10}}).json()
        a = c.post("/api/renders", json={"project": project, "media": up, "kind": "audio", "format": "mp3"}).json()
        for rid2 in (g["id"], a["id"]):
            while c.get(f"/api/renders/{rid2}").json()["status"] not in ("done", "error", "cancelled"):
                time.sleep(0.5)
        gif = c.get(f"/api/renders/{g['id']}/file")
        mp3 = c.get(f"/api/renders/{a['id']}/file")
        assert gif.headers["content-type"] == "image/gif" and gif.content[:6] == b"GIF89a"
        assert mp3.headers["content-type"].startswith("audio/mpeg") and len(mp3.content) > 10_000
        print("OK: projects with versions, GIF and MP3 from the server")


if __name__ == "__main__":
    main()
