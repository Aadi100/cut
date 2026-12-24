"""Real ffmpeg render of tiny generated clips, checking that the server draws what the browser would draw.
Skipped when ffmpeg is not installed."""
import shutil
import subprocess

import pytest

from app.jobs import ffmpeg_runner
from app.media import parse_probe, run_ffprobe
from app.render import build_command

FF = shutil.which("ffmpeg")
FP = shutil.which("ffprobe")
pytestmark = pytest.mark.skipif(not (FF and FP), reason="ffmpeg not installed")


def make_media(tmp_path):
    red = tmp_path / "red.mp4"
    blue = tmp_path / "blue.png"
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=320x240:r=30:d=2",
                    "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-shortest", "-c:v", "libx264",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", str(red)], check=True)
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=blue:s=100x100", "-frames:v", "1", str(blue)],
                   check=True)
    return red, blue


def pixel(path, t, x, y):
    raw = subprocess.run([FF, "-v", "error", "-ss", str(t), "-i", str(path), "-frames:v", "1",
                          "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    w = 640
    i = (y * w + x) * 3
    return tuple(raw[i:i + 3])


def close(rgb, want, tol=60):
    return all(abs(a - b) <= tol for a, b in zip(rgb, want))


def test_real_render_matches_layout(tmp_path):
    red, blue = make_media(tmp_path)
    infos = {k: parse_probe(run_ffprobe(FP, str(p)), p.name) for k, p in (("r", red), ("b", blue))}
    files = {k: {"path": str(p), **infos[k]} for k, p in (("r", red), ("b", blue))}
    project = {
        "settings": {"width": 640, "height": 360, "fps": 30, "background": "#000000"},
        "media": {"r": {"kind": "video"}, "b": {"kind": "image"}},
        "tracks": [{"id": "V2", "kind": "video"}, {"id": "V1", "kind": "video"}, {"id": "A1", "kind": "audio"}],
        "clips": [
            # red 320x240 fills 480x360 in the middle of 640x360 (bars of 80 px left and right)
            {"id": "c1", "trackId": "V1", "mediaId": "r", "start": 0, "in": 0.5, "out": 2, "x": 0, "y": 0, "scale": 1, "opacity": 1, "volume": 1},
            # blue square, from 1 s, half the contain size (180 px), moved 100 px right
            {"id": "c2", "trackId": "V2", "mediaId": "b", "start": 1, "in": 0, "out": 0.5, "x": 100, "y": 0, "scale": 0.5, "opacity": 1, "volume": 1},
        ],
    }
    out = tmp_path / "out.mp4"
    plan = build_command(project, files, str(out), ffmpeg=FF, preset="ultrafast")
    seen = []
    import threading
    ffmpeg_runner(plan.argv, plan.duration, seen.append, threading.Event(), 120)
    assert out.exists() and seen and seen[-1] > 0.9
    probe = run_ffprobe(FP, str(out))
    dur = float(probe["format"]["duration"])
    assert abs(dur - 1.5) < 0.1
    kinds = sorted(s["codec_type"] for s in probe["streams"])
    assert kinds == ["audio", "video"]
    # 0.5 s: red in the middle, black bar at the left edge
    assert close(pixel(out, 0.5, 320, 180), (255, 0, 0))
    assert close(pixel(out, 0.5, 20, 180), (0, 0, 0))
    # 1.2 s: blue square centred at 320+100 = 420, red still around it
    assert close(pixel(out, 1.2, 420, 180), (0, 0, 255))
    assert close(pixel(out, 1.2, 250, 180), (255, 0, 0))
