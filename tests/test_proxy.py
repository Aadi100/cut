"""Editing copies: the API with a fake ffmpeg, the command it builds, and one real conversion."""
import shutil
import subprocess
import threading

import pytest

from app.jobs import ffmpeg_runner
from tests.test_api import env, signup, upload  # noqa: F401 - pytest fixture

FF = shutil.which("ffmpeg")


def test_editing_copy_api(env):  # noqa: F811
    make, calls = env
    svc, c = make(open_server=True)
    mid = upload(c, {}, "clip.mp4")["id"]
    r = c.post(f"/api/media/{mid}/proxy")
    assert r.status_code == 200 and r.json()["status"] == "queued"
    assert c.post(f"/api/media/{mid}/proxy").json()["status"] == "queued"      # asking again is fine
    assert c.get(f"/api/media/{mid}/proxy/file").status_code == 404
    assert svc.run_proxy_once() is True
    st = c.get(f"/api/media/{mid}/proxy").json()
    assert st["status"] == "done" and (st["width"], st["height"]) == (1280, 720)
    argv = calls[-1]
    assert "-g" in argv and argv[argv.index("-vf") + 1].startswith("scale=1280:720")
    f = c.get(f"/api/media/{mid}/proxy/file")
    assert f.status_code == 200 and f.content.startswith(b"\x00\x00\x00\x18ftyp")
    # deleting the media deletes its copy
    assert c.delete(f"/api/media/{mid}").status_code == 200
    assert c.get(f"/api/media/{mid}/proxy").status_code == 404
    # sounds don't get copies
    aid = upload(c, {}, "song.mp3")["id"]
    assert c.post(f"/api/media/{aid}/proxy").status_code == 400


def test_copy_size_keeps_shape_and_never_grows(env):  # noqa: F811
    make, _ = env
    svc, _c = make(open_server=True)
    _, w, h = svc.proxy_command("in", "out", 3840, 2160)
    assert (w, h) == (1280, 720)
    _, w, h = svc.proxy_command("in", "out", 1080, 1920)
    assert (w, h) == (720, 1280)
    _, w, h = svc.proxy_command("in", "out", 640, 360)
    assert (w, h) == (640, 360)


@pytest.mark.skipif(not FF, reason="ffmpeg not installed")
def test_real_copy_of_a_4k_clip(env, tmp_path):  # noqa: F811
    make, _ = env
    svc, _c = make(open_server=True)
    src = tmp_path / "big.mov"
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=3840x2160:r=30:d=1", "-f", "lavfi",
                    "-i", "sine=duration=1", "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", str(src)], check=True)
    argv, w, h = svc.proxy_command(str(src), str(tmp_path / "copy.mp4"), 3840, 2160)
    argv[0] = FF
    ffmpeg_runner(argv, 1.0, lambda p: None, threading.Event(), 120)
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name,width,height", "-of", "csv=p=0",
                          str(tmp_path / "copy.mp4")], capture_output=True, text=True).stdout.split()
    assert "h264,1280,720" in out and "aac" in out
