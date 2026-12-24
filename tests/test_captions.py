"""Automatic captions: job flow with the mock speech engine, reuse, limits, and the server side of titles
(fades and rise animations in the filter graph, and a real ffmpeg render of a fading picture)."""
import io
import shutil
import subprocess
import threading
import wave

import pytest
from fastapi.testclient import TestClient

from app.asr import MockASR, _secs
from app.config import Settings
from app.main import create_app
from app.render import build_command
from app.service import Service

from .test_api import PROBES, _guess, signup, upload


def fake_extract(seconds):
    def run(src, dst):
        with wave.open(dst, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes(b"\x00\x00" * int(16000 * seconds))
    return run


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("RCUT_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RCUT_ENV_FILE", str(tmp_path / "none.env"))
    monkeypatch.setenv("RCUT_OPEN_SERVER", "0")
    svc = Service(Settings(), runner=lambda *a: None, prober=lambda p: PROBES[_guess(p)], autostart=False,
                  asr=MockASR(), audio_extractor=fake_extract(8))
    return svc, TestClient(create_app(svc))


def test_captions_job_mock_engine(client):
    svc, c = client
    assert c.get("/api/info").json()["captions"] is True
    h = signup(c)
    m = upload(c, h, "clip.mp4")
    r = c.post("/api/transcribe", headers=h, json={"media_id": m["id"], "language": "en"})
    assert r.status_code == 200, r.text
    tid = r.json()["id"]
    assert r.json()["status"] == "queued"
    assert svc.run_transcript_once() is True
    out = c.get(f"/api/transcribe/{tid}", headers=h).json()
    assert out["status"] == "done"
    segs = out["result"]["segments"]
    assert len(segs) == 3 and segs[0]["words"][0] == {"start": 0.0, "end": 0.75, "text": "This"}
    # 8 s clip -> 8/60 caption minutes charged
    assert abs(c.get("/api/me", headers=h).json()["usage"]["caption_minutes"]["used"] - 8 / 60) < 0.01
    # asking again for the same file and language reuses the result without a new job
    again = c.post("/api/transcribe", headers=h, json={"media_id": m["id"], "language": "en"}).json()
    assert again["id"] == tid and again["status"] == "done"
    assert svc.run_transcript_once() is False


def test_urdu_and_bad_inputs(client):
    svc, c = client
    h = signup(c)
    m = upload(c, h, "clip.mp4")
    tid = c.post("/api/transcribe", headers=h, json={"media_id": m["id"], "language": "ur"}).json()["id"]
    svc.run_transcript_once()
    res = c.get(f"/api/transcribe/{tid}", headers=h).json()["result"]
    assert res["language"] == "ur" and "جملہ" in res["segments"][0]["text"]
    assert c.post("/api/transcribe", headers=h, json={"media_id": "m_nope"}).status_code == 404
    other = signup(c, "x@example.com")
    assert c.get(f"/api/transcribe/{tid}", headers=other).status_code == 404


def test_caption_limit(client, monkeypatch):
    svc, c = client
    h = signup(c)
    m = upload(c, h, "song.mp3")   # 30 s
    svc.db.run("UPDATE media SET duration=? WHERE id=?", (60 * 31, m["id"]))   # longer than the free 30 minutes
    r = c.post("/api/transcribe", headers=h, json={"media_id": m["id"]})
    assert r.status_code == 402 and "caption" in r.json()["error"].lower()


def test_failed_extraction_reports_error(client):
    svc, c = client

    def broken(src, dst):
        from app.asr import ASRError
        raise ASRError("Could not read the sound in this file")
    svc.extract_audio = broken
    h = signup(c)
    m = upload(c, h, "clip.mp4")
    tid = c.post("/api/transcribe", headers=h, json={"media_id": m["id"]}).json()["id"]
    svc.run_transcript_once()
    out = c.get(f"/api/transcribe/{tid}", headers=h).json()
    assert out["status"] == "error" and "sound" in out["message"]


def test_no_engine_means_clear_message(tmp_path, monkeypatch):
    monkeypatch.setenv("RCUT_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RCUT_OPEN_SERVER", "1")
    monkeypatch.setenv("RCUT_ASR_PROVIDER", "none")
    svc = Service(Settings(), runner=lambda *a: None, prober=lambda p: PROBES[_guess(p)], autostart=False)
    c = TestClient(create_app(svc))
    assert c.get("/api/info").json()["captions"] is False
    m = upload(c, {}, "clip.mp4")
    r = c.post("/api/transcribe", json={"media_id": m["id"]})
    assert r.status_code == 503 and "caption file" in r.json()["error"]


def test_gemini_time_strings():
    assert _secs("01:02.5") == 62.5 and _secs("1:00:00") == 3600 and _secs(4) == 4.0 and _secs("x") == 0.0


def title_project(**clip):
    base = {"id": "t1", "trackId": "V1", "mediaId": "png", "start": 1, "in": 0, "out": 2, "x": 0, "y": 100,
            "scale": 0.5, "opacity": 1, "volume": 0}
    base.update(clip)
    return {"settings": {"width": 640, "height": 360, "fps": 30, "background": "#000000"},
            "media": {"png": {"kind": "image"}}, "tracks": [{"id": "V1", "kind": "video"}], "clips": [base]}


FILES = {"png": {"path": "/m/t.png", "kind": "image", "width": 200, "height": 100, "has_audio": False}}


def test_fades_and_rise_in_filter_graph():
    plan = build_command(title_project(fadeIn=0.4, fadeOut=0.5, riseIn=30), FILES, "/o.mp4")
    g = plan.filter
    assert "fade=t=in:st=0:d=0.4:alpha=1" in g
    assert "fade=t=out:st=1.5:d=0.5:alpha=1" in g
    assert "30.00*pow(1-min(1,max(0,(t-1)/0.4)),3)':eval=frame" in g
    plain = build_command(title_project(), FILES, "/o.mp4").filter
    assert "fade=" not in plain and "eval=frame" not in plain


FF = shutil.which("ffmpeg")


@pytest.mark.skipif(not FF, reason="ffmpeg not installed")
def test_real_fade_of_a_title_picture(tmp_path):
    from app.jobs import ffmpeg_runner
    png = tmp_path / "t.png"
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=white:s=200x100", "-frames:v", "1", str(png)], check=True)
    files = {"png": {**FILES["png"], "path": str(png)}}
    p = title_project(start=0, out=2, y=0, scale=1, fadeIn=1.0)   # contain: 200x100 -> 640x320, centred
    out = tmp_path / "o.mp4"
    plan = build_command(p, files, str(out), ffmpeg=FF, preset="ultrafast")
    ffmpeg_runner(plan.argv, plan.duration, lambda x: None, threading.Event(), 60)

    def luma(t):
        raw = subprocess.run([FF, "-v", "error", "-ss", str(t), "-i", str(out), "-frames:v", "1", "-f", "rawvideo",
                              "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
        return raw[180 * 640 + 320]
    early, mid, late = luma(0.1), luma(0.5), luma(1.5)
    assert early < mid < late and late > 230 and early < 60
