"""Keyframes on the server: the maths matches web/js/keys.js, and a real render moves the picture."""
import shutil
import subprocess
import threading

import pytest

from app.jobs import ffmpeg_runner
from app.media import parse_probe, run_ffprobe
from app.render import build_command, check_project, clean_keys, ease, opacity_commands, valueat

FF = shutil.which("ffmpeg")
FP = shutil.which("ffprobe")


def test_easing_and_values_match_the_browser():
    assert ease("ease", 0.5) == 0.5 and ease("in", 0.5) == 0.25 and ease("out", 0.5) == 0.75 and ease("hold", 0.9) == 0
    keys = [[2, 1, "linear"], [6, 2, "ease"]]
    assert valueat(keys, 4) == 1.5 and valueat(keys, 0) == 1 and valueat(keys, 9) == 2
    assert clean_keys({"scale": [[1, 99, "zoom"], [0, 0.5]], "bogus": [[0, 1]]}) == {"scale": [[0, 0.5, "ease"], [1, 20.0, "ease"]]}
    cmds = opacity_commands([[0, 0, "linear"], [1, 1, "linear"]], 0, 1, 10, "colorchannelmixer@op0")
    assert cmds.startswith("0.0000 colorchannelmixer@op0 aa 0.000;0.1000 colorchannelmixer@op0 aa 0.100")


def test_check_project_keeps_rotation_and_keys():
    p = {"settings": {"width": 64, "height": 36, "fps": 30}, "media": {"m": {"kind": "image"}},
         "tracks": [{"id": "V1", "kind": "video"}],
         "clips": [{"id": "a", "trackId": "V1", "mediaId": "m", "start": 0, "in": 0, "out": 2, "rotation": 9999,
                    "keys": {"x": [[0, -10, "linear"], [2, 10, "linear"]]}}]}
    c = check_project(p)["clips"][0]
    assert c["rotation"] == 3600 and c["keys"]["x"][1] == [2, 10, "linear"]


@pytest.mark.skipif(not (FF and FP), reason="ffmpeg not installed")
def test_moving_square_lands_where_the_keys_say(tmp_path):
    sq = tmp_path / "sq.png"
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=100x100", "-frames:v", "1", str(sq)], check=True)
    files = {"m": {"path": str(sq), **parse_probe(run_ffprobe(FP, str(sq)), sq.name)}}
    # 100x100 red square fitted into 640x360 = 360x360 at scale 1; at 0.25 it's 90 px. It slides from x=-200 to +200
    p = {"settings": {"width": 640, "height": 360, "fps": 30, "background": "#000000"}, "media": {"m": {"kind": "image"}},
         "tracks": [{"id": "V1", "kind": "video"}],
         "clips": [{"id": "a", "trackId": "V1", "mediaId": "m", "start": 0, "in": 0, "out": 2, "scale": 0.25,
                    "keys": {"x": [[0, -200, "linear"], [2, 200, "linear"]]}}]}
    out = tmp_path / "out.mp4"
    plan = build_command(p, files, str(out), ffmpeg=FF, preset="ultrafast", quality="max")
    assert "perspective=" in plan.filter
    ffmpeg_runner(plan.argv, plan.duration, lambda x: None, threading.Event(), 120)

    def red_center(t):
        raw = subprocess.run([FF, "-v", "error", "-ss", str(t), "-i", str(out), "-frames:v", "1", "-f", "rawvideo",
                              "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
        xs = [x for x in range(640) if raw[(180 * 640 + x) * 3] > 128 and raw[(180 * 640 + x) * 3 + 1] < 90]
        return (min(xs) + max(xs)) / 2, max(xs) - min(xs) + 1

    for t in (0.5, 1.0, 1.5):
        cx, w = red_center(t)
        want = 320 + (-200 + 400 * t / 2)
        assert abs(cx - want) < 3, (t, cx, want)
        assert abs(w - 90) < 4, (t, w)
