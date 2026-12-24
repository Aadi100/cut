"""API with a fake ffprobe and a fake ffmpeg runner: no media tools or real files needed."""
import io
import json
import os

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.service import Service

PROBES = {
    "clip.mp4": {"format": {"duration": "8", "format_name": "mov,mp4"},
                 "streams": [{"codec_type": "video", "width": 1280, "height": 720}, {"codec_type": "audio"}]},
    "song.mp3": {"format": {"duration": "30", "format_name": "mp3"}, "streams": [{"codec_type": "audio"}]},
}


def fake_runner(calls):
    def run(argv, duration, progress, cancel, timeout):
        calls.append(argv)
        progress(0.5)
        progress(1.0)
        with open(argv[-1], "wb") as f:
            f.write(b"\x00\x00\x00\x18ftypmp42fake")
    return run


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("RCUT_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RCUT_ENV_FILE", str(tmp_path / "none.env"))
    for k in ("RCUT_OPEN_SERVER", "RADIXYN_ACCOUNTS_DB", "RADIXYN_SECRET"):
        monkeypatch.delenv(k, raising=False)
    calls = []

    def make(open_server=False):
        monkeypatch.setenv("RCUT_OPEN_SERVER", "1" if open_server else "0")
        names = {}

        def prober(path):
            return PROBES[names.get(os.path.basename(path).split(".")[0], "clip.mp4")]

        svc = Service(Settings(), runner=fake_runner(calls), prober=lambda path: PROBES[_guess(path)], autostart=False)
        return svc, TestClient(create_app(svc))

    return make, calls


def _guess(path):
    return "song.mp3" if path.endswith(".mp3") else "clip.mp4"


def signup(c, email="aadi@example.com"):
    r = c.post("/api/auth/signup", json={"email": email, "password": "correct-horse-1"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def project(clips=None, settings=None):
    return {
        "id": "prj_1", "name": "Test",
        "settings": settings or {"width": 1280, "height": 720, "fps": 30, "background": "#000000"},
        "media": {"L1": {"id": "L1", "kind": "video", "width": 1280, "height": 720, "hasAudio": True},
                  "L2": {"id": "L2", "kind": "audio"}},
        "tracks": [{"id": "V1", "kind": "video"}, {"id": "A1", "kind": "audio"}],
        "clips": clips or [
            {"id": "c1", "trackId": "V1", "mediaId": "L1", "start": 0, "in": 0, "out": 8, "x": 0, "y": 0, "scale": 1, "opacity": 1, "volume": 1},
            {"id": "c2", "trackId": "A1", "mediaId": "L2", "start": 0, "in": 0, "out": 8, "x": 0, "y": 0, "scale": 1, "opacity": 1, "volume": 0.5},
        ],
    }


def upload(c, h, name, data=b"x" * 1000):
    r = c.post("/api/media", headers=h, files={"file": (name, io.BytesIO(data), "application/octet-stream")})
    assert r.status_code == 200, r.text
    return r.json()


def test_info_and_static_page(env):
    make, _ = env
    svc, c = make()
    assert c.get("/api/info").json()["render"] is True
    page = c.get("/")
    assert page.status_code == 200 and "Radixyn" in page.text
    js = c.get("/js/model.js")
    assert js.status_code == 200 and "javascript" in js.headers["content-type"]


def test_auth_required_and_signup_flow(env):
    make, _ = env
    svc, c = make()
    assert c.post("/api/media", files={"file": ("a.mp4", b"x")}).status_code == 401
    h = signup(c)
    me = c.get("/api/me", headers=h).json()
    assert me["user"]["effective_plan"] == "free" and me["usage"]["render_minutes"]["limit"] == 20


def test_upload_probe_and_dedupe(env):
    make, _ = env
    svc, c = make()
    h = signup(c)
    m = upload(c, h, "clip.mp4")
    assert m["kind"] == "video" and m["duration"] == 8 and m["has_audio"]
    again = upload(c, h, "copy.mp4")
    assert again["id"] == m["id"]          # same bytes -> same media, stored once
    assert c.get(f"/api/media/{m['id']}", headers=h).status_code == 200
    other = signup(c, "someone@example.com")
    assert c.get(f"/api/media/{m['id']}", headers=other).status_code == 404   # not theirs


def test_render_end_to_end_with_fake_ffmpeg(env):
    make, calls = env
    svc, c = make()
    h = signup(c)
    v = upload(c, h, "clip.mp4")
    a = upload(c, h, "song.mp3", b"y" * 500)
    r = c.post("/api/renders", headers=h, json={"project": project(), "media": {"L1": v["id"], "L2": a["id"]}})
    assert r.status_code == 200, r.text
    rid = r.json()["id"]
    assert r.json()["status"] == "queued"
    assert svc.q.run_once() is True
    st = c.get(f"/api/renders/{rid}", headers=h).json()
    assert st["status"] == "done" and st["progress"] == 1
    f = c.get(f"/api/renders/{rid}/file", headers=h)
    assert f.status_code == 200 and f.content.startswith(b"\x00\x00\x00\x18ftyp")
    argv = calls[0]
    assert argv[0].endswith("ffmpeg") and "-filter_complex" in argv
    # 8 seconds were charged to the plan
    used = c.get("/api/me", headers=h).json()["usage"]["render_minutes"]["used"]
    assert abs(used - 8 / 60) < 0.01


def test_render_limits(env):
    make, _ = env
    svc, c = make()
    h = signup(c)
    v = upload(c, h, "clip.mp4")
    long = project(clips=[{"id": "c1", "trackId": "V1", "mediaId": "L1", "start": 0, "in": 0, "out": 8 * 60 * 2,
                           "x": 0, "y": 0, "scale": 1, "opacity": 1, "volume": 1}])
    r = c.post("/api/renders", headers=h, json={"project": long, "media": {"L1": v["id"]}})
    assert r.status_code == 402 and "10 minutes" in r.json()["error"]
    # missing upload
    r = c.post("/api/renders", headers=h, json={"project": project(), "media": {"L1": v["id"]}})
    assert r.status_code == 400 and "not uploaded" in r.json()["error"]
    # broken project
    bad = project()
    bad["clips"][0]["trackId"] = "A1"
    r = c.post("/api/renders", headers=h, json={"project": bad, "media": {"L1": v["id"], "L2": v["id"]}})
    assert r.status_code == 400 and "wrong kind" in r.json()["error"]


def test_cancel_queued_render(env):
    make, _ = env
    svc, c = make()
    h = signup(c)
    v = upload(c, h, "clip.mp4")
    a = upload(c, h, "song.mp3", b"z" * 10)
    rid = c.post("/api/renders", headers=h, json={"project": project(), "media": {"L1": v["id"], "L2": a["id"]}}).json()["id"]
    assert c.post(f"/api/renders/{rid}/cancel", headers=h).status_code == 200
    assert c.get(f"/api/renders/{rid}", headers=h).json()["status"] == "cancelled"
    assert svc.q.run_once() is False


def test_projects_saved_per_user(env):
    make, _ = env
    svc, c = make()
    h = signup(c)
    assert c.put("/api/projects/prj_1", headers=h, json={"project": project()}).status_code == 200
    assert c.get("/api/projects", headers=h).json()[0]["name"] == "Test"
    assert c.get("/api/projects/prj_1", headers=h).json()["project"]["clips"][0]["id"] == "c1"
    other = signup(c, "b@example.com")
    assert c.get("/api/projects/prj_1", headers=other).status_code == 404


def test_open_server_needs_no_login(env):
    make, _ = env
    svc, c = make(open_server=True)
    assert c.get("/api/info").json()["open"] is True
    m = upload(c, {}, "clip.mp4")
    assert m["kind"] == "video"
    assert c.get("/api/me").json()["user"]["email"] == "local"


def test_cleanup_removes_old_renders(env):
    make, _ = env
    svc, c = make()
    h = signup(c)
    v = upload(c, h, "clip.mp4")
    a = upload(c, h, "song.mp3", b"q" * 10)
    rid = c.post("/api/renders", headers=h, json={"project": project(), "media": {"L1": v["id"], "L2": a["id"]}}).json()["id"]
    svc.q.run_once()
    svc.db.run("UPDATE renders SET finished = finished - 999999 WHERE id=?", (rid,))
    svc.db.run("UPDATE media SET last_used = last_used - 99999999")
    gone = svc.cleanup()
    assert gone == {"renders": 1, "media": 2}


def test_render_sound_only_and_presets_reach_ffmpeg(env):
    make, calls = env
    svc, c = make()
    h = signup(c)
    v = upload(c, h, "clip.mp4")
    a = upload(c, h, "song.mp3", b"y" * 500)
    media = {"L1": v["id"], "L2": a["id"]}
    r = c.post("/api/renders", headers=h, json={"project": project(), "media": media, "kind": "audio", "format": "mp3"})
    assert r.status_code == 200, r.text
    assert svc.q.run_once() is True
    argv = calls[-1]
    assert argv[-1].endswith(".mp3") and "libmp3lame" in argv and "[vout]" not in " ".join(argv)
    f = c.get(f"/api/renders/{r.json()['id']}/file", headers=h)
    assert f.status_code == 200 and f.headers["content-type"].startswith("audio/mpeg")
    assert 'filename="' in f.headers["content-disposition"] and ".mp3" in f.headers["content-disposition"]
    r = c.post("/api/renders", headers=h, json={"project": project(), "media": media,
                                                "frame": {"width": 1080, "height": 1920, "fit": "fit"}})
    assert r.status_code == 200, r.text
    svc.q.run_once()
    graph = calls[-1][calls[-1].index("-filter_complex") + 1]
    assert "pad=" in graph and "format=yuv420p[vout]" in graph


def test_projects_keep_versions_and_refuse_stale_saves(env):
    make, _ = env
    svc, c = make()
    h = signup(c)
    v = upload(c, h, "clip.mp4")
    p = project()
    p["media"]["L1"]["serverId"] = v["id"]
    r = c.put("/api/projects/prj_9", headers=h, json={"project": p, "thumb": "data:image/jpeg;base64,AAAA"}).json()
    assert r["rev"] == 1 and r["changed"]
    p["name"] = "Second"
    r = c.put("/api/projects/prj_9", headers=h, json={"project": p, "rev": 1}).json()
    assert r["rev"] == 2
    # the same content again is not a new version
    assert c.put("/api/projects/prj_9", headers=h, json={"project": p, "rev": 2}).json()["changed"] is False
    # someone else saved rev 3 meanwhile: a save from rev 2 is refused, unless forced
    p["name"] = "Third"
    assert c.put("/api/projects/prj_9", headers=h, json={"project": p, "rev": 2}).json()["rev"] == 3
    p["name"] = "Stale"
    stale = c.put("/api/projects/prj_9", headers=h, json={"project": p, "rev": 2})
    assert stale.status_code == 409 and "version 3" in stale.text
    assert c.put("/api/projects/prj_9", headers=h, json={"project": p, "rev": 2, "force": True}).json()["rev"] == 4
    listed = c.get("/api/projects", headers=h).json()[0]
    assert listed["rev"] == 4 and listed["thumb"].startswith("data:image/jpeg") and listed["info"]["files"] >= 1
    assert listed["info"]["on_server"] == 1
    vers = c.get("/api/projects/prj_9/versions", headers=h).json()
    assert [x["rev"] for x in vers] == [4, 3, 2, 1] and vers[-1]["name"] == "Test"
    old = c.get("/api/projects/prj_9/versions/1", headers=h).json()
    assert old["project"]["name"] == "Test"
    loaded = c.get("/api/projects/prj_9", headers=h).json()
    assert loaded["rev"] == 4 and loaded["project"]["name"] == "Stale"
    other = signup(c, "else@example.com")
    assert c.get("/api/projects/prj_9/versions", headers=other).status_code == 404
    assert c.delete("/api/projects/prj_9", headers=h).status_code == 200
    assert c.get("/api/projects/prj_9/versions/1", headers=h).status_code == 404
