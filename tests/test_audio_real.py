"""Real ffmpeg renders of sound fades, track volume and the dip under speech, measured from the output."""
import shutil
import subprocess
import threading

import pytest

np = pytest.importorskip("numpy")

from app.jobs import ffmpeg_runner
from app.media import parse_probe, run_ffprobe
from app.render import build_command, check_project, clean_points, gain_expr

FF = shutil.which("ffmpeg")
FP = shutil.which("ffprobe")
pytestmark = pytest.mark.skipif(not (FF and FP), reason="ffmpeg not installed")


def tone(tmp_path):
    out = tmp_path / "tone.wav"
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4",
                    "-af", "volume=0.5", str(out)], check=True)
    return out


def render(tmp_path, clips, track_volume=1.0):
    t = tone(tmp_path)
    files = {"m": {"path": str(t), **parse_probe(run_ffprobe(FP, str(t)), t.name)}}
    p = {"settings": {"width": 64, "height": 36, "fps": 30, "background": "#000000"},
         "media": {"m": {"kind": "audio"}},
         "tracks": [{"id": "V1", "kind": "video"}, {"id": "A1", "kind": "audio", "volume": track_volume}], "clips": clips}
    out = tmp_path / "out.mp4"
    plan = build_command(p, files, str(out), ffmpeg=FF, preset="ultrafast")
    ffmpeg_runner(plan.argv, plan.duration, lambda x: None, threading.Event(), 120)
    raw = subprocess.run([FF, "-v", "error", "-i", str(out), "-f", "f32le", "-ac", "1", "-ar", "48000", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32), plan


def rms(x, a, b):
    seg = x[int(a * 48000):int(b * 48000)]
    return float(np.sqrt(np.mean(seg ** 2)))


def clip(**kw):
    c = {"id": "a", "trackId": "A1", "mediaId": "m", "start": 0, "in": 0, "out": 4, "x": 0, "y": 0, "scale": 1, "opacity": 1, "volume": 1}
    c.update(kw)
    return c


def test_points_are_checked():
    assert clean_points([[0, 1], [1, 0.5]], 4) == [[0, 1], [1, 0.5]]
    assert clean_points([[1, 1], [0, 0.5]], 4) == []           # out of order
    assert clean_points([[0, 3], [9, -1]], 4) == [[0, 1.0], [4, 0.0]]
    assert "gte(t" in gain_expr([[0, 1], [1, 0.5]])
    p = check_project({"settings": {"width": 64, "height": 36, "fps": 30}, "media": {"m": {"kind": "audio"}},
                       "tracks": [{"id": "A1", "kind": "audio", "volume": 7}],
                       "clips": [clip(audioFadeIn=99, duckPoints="nope")]})
    assert p["tracks"][0]["volume"] == 2 and p["clips"][0]["audioFadeIn"] == 10 and p["clips"][0]["duckPoints"] == []


def test_dip_under_speech_and_fades(tmp_path):
    full = 0.125 * 0.5 / np.sqrt(2)              # ffmpeg sine is 1/8 loud, then 50%
    pts = [[0, 1], [1, 1], [1.2, 0.2], [2.8, 0.2], [3.0, 1], [4, 1]]
    x, plan = render(tmp_path, [clip(duckPoints=pts)])
    assert "asetnsamples" in plan.filter
    assert abs(rms(x, 0.2, 0.8) - full) < 0.004
    assert abs(rms(x, 1.5, 2.5) / full - 0.2) < 0.03                 # dipped to 20%
    assert abs(rms(x, 3.2, 3.8) / full - 1) < 0.03                      # back up
    # one second fade in and out, track at 50%
    x, _ = render(tmp_path, [clip(audioFadeIn=1, audioFadeOut=1)], track_volume=0.5)
    assert rms(x, 0.0, 0.1) < 0.1 * full                             # starts silent
    assert abs(rms(x, 1.5, 2.5) / full - 0.5) < 0.03                 # middle at the track's 50%
    assert rms(x, 3.9, 4.0) < 0.1 * full                             # ends silent
    assert 0.35 < rms(x, 0.45, 0.55) / (0.5 * full) < 0.65           # halfway through the fade: half as loud
