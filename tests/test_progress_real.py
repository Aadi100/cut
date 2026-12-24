"""The progress bar from web/js/progress.js renders on the server: it fills from the left as the video plays."""
import shutil
import subprocess
import threading

import pytest

from app.jobs import ffmpeg_runner
from app.media import parse_probe, run_ffprobe
from app.render import build_command

FF = shutil.which("ffmpeg")
FP = shutil.which("ffprobe")
pytestmark = pytest.mark.skipif(not FF or not FP, reason="needs ffmpeg")


def test_bar_fills_left_to_right(tmp_path):
    W, H, h = 640, 360, 8                       # barHeight(360) = max(6, round(4.32)) = 6; a taller bar reads easier here
    bar = tmp_path / "bar.png"
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=0xff8a3d:s={W}x{h}", "-frames:v", "1", str(bar)], check=True)
    files = {"b": {"path": str(bar), **parse_probe(run_ffprobe(FP, str(bar)), bar.name)}}
    # what placeProgress makes: full-width picture at the bottom, x from -W to 0 over the video
    p = {"settings": {"width": W, "height": H, "fps": 30, "background": "#000000"}, "media": {"b": {"kind": "image"}},
         "tracks": [{"id": "V1", "kind": "video"}],
         "clips": [{"id": "bar", "trackId": "V1", "mediaId": "b", "start": 0, "in": 0, "out": 4, "scale": 1, "x": 0,
                    "y": H / 2 - h / 2, "keys": {"x": [[0, -W, "linear"], [4, 0, "linear"]]}}]}
    out = tmp_path / "out.mp4"
    plan = build_command(p, files, str(out), ffmpeg=FF, preset="ultrafast", quality="max")
    ffmpeg_runner(plan.argv, plan.duration, lambda x: None, threading.Event(), 120)

    def filled(t):
        raw = subprocess.run([FF, "-v", "error", "-ss", str(t), "-i", str(out), "-frames:v", "1", "-f", "rawvideo",
                              "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
        row = H - h // 2
        xs = [x for x in range(W) if raw[(row * W + x) * 3] > 150]
        return (max(xs) + 1) / W if xs else 0.0

    for t in (1.0, 2.0, 3.0):
        assert abs(filled(t) - t / 4) < 0.03, (t, filled(t))
