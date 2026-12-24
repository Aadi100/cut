"""Real ffmpeg renders of transitions, colour effects and green screen, checked against the same maths the
browser uses (web/js/effects.js). Skipped when ffmpeg is not installed."""
import shutil
import subprocess
import threading

import pytest

from app.jobs import ffmpeg_runner
from app.media import parse_probe, run_ffprobe
from app.render import build_command, check_project, color_params, fx_filters

FF = shutil.which("ffmpeg")
FP = shutil.which("ffprobe")
pytestmark = pytest.mark.skipif(not (FF and FP), reason="ffmpeg not installed")
W, H = 320, 180


def solid(tmp_path, name, color, video=True):
    out = tmp_path / (name + (".mp4" if video else ".png"))
    if video:
        cmd = [FF, "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c={color}:s=320x180:r=30:d=3",
               "-c:v", "libx264", "-pix_fmt", "yuv444p", "-crf", "1", str(out)]
    else:
        cmd = [FF, "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c={color}:s=320x180", "-frames:v", "1", str(out)]
    subprocess.run(cmd, check=True)
    return out


def files_for(paths):
    return {k: {"path": str(p), **parse_probe(run_ffprobe(FP, str(p)), p.name)} for k, p in paths.items()}


def render(tmp_path, project, paths):
    out = tmp_path / "out.mp4"
    plan = build_command(project, files_for(paths), str(out), ffmpeg=FF, preset="ultrafast", quality="max")
    seen = []
    ffmpeg_runner(plan.argv, plan.duration, seen.append, threading.Event(), 120)
    assert out.exists(), plan.filter
    return out, plan


def pixel(path, t, x, y):
    raw = subprocess.run([FF, "-v", "error", "-ss", str(t), "-i", str(path), "-frames:v", "1",
                          "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    i = (y * W + x) * 3
    return tuple(raw[i:i + 3])


def close(rgb, want, tol=24):
    return all(abs(a - b) <= tol for a, b in zip(rgb, want))


def base(clips, media):
    return {"settings": {"width": W, "height": H, "fps": 30, "background": "#000000"},
            "media": media, "tracks": [{"id": "V1", "kind": "video"}, {"id": "A1", "kind": "audio"}], "clips": clips}


def clip(cid, mid, start, length, **kw):
    c = {"id": cid, "trackId": "V1", "mediaId": mid, "start": start, "in": 0.5, "out": 0.5 + length,
         "x": 0, "y": 0, "scale": 1, "opacity": 1, "volume": 1}
    c.update(kw)
    return c


def test_check_project_keeps_fx_and_transitions():
    p = base([clip("a", "r", 0, 2), clip("b", "r", 2, 2, transition={"type": "wipeleft", "dur": 9},
                                          fx={"brightness": 500, "blur": -3, "key": {"on": True, "color": "nope"}})],
             {"r": {"kind": "video"}})
    q = check_project(p)
    b = q["clips"][1]
    assert b["transition"] == {"type": "wipeleft", "dur": 4.0}
    assert b["fx"]["brightness"] == 100 and b["fx"]["blur"] == 0 and b["fx"]["key"]["color"] == "#00ff00"
    p["clips"][1]["transition"] = {"type": "explode", "dur": 1}
    assert "transition" not in check_project(p)["clips"][1]


def test_color_params_match_browser_maths():
    k, i, m = color_params({"brightness": 20, "contrast": -10, "saturation": 0, "temperature": 0})
    assert abs(k - 1.2 * 0.9) < 1e-9 and abs(i - 12.75) < 1e-9
    assert all(abs(sum(row) - 1) < 1e-9 for row in m)          # greys stay grey with no warmth
    assert fx_filters({}, 1, 1) == ""
    assert "chromakey=color=0x00b140" in fx_filters({"key": {"color": "#00b140", "similarity": .1, "blend": .1}}, 1, 1)


def test_fade_and_wipe_transitions_render(tmp_path):
    paths = {"r": solid(tmp_path, "red", "red"), "b": solid(tmp_path, "blue", "blue")}
    media = {"r": {"kind": "video"}, "b": {"kind": "video"}}
    # red 0..2, blue 2..4, 1 s fade centred on the cut: at 2.0 s the picture is half red, half blue
    out, plan = render(tmp_path, base([clip("a", "r", 0, 2), clip("b", "b", 2, 2, transition={"type": "fade", "dur": 1})],
                                      media), paths)
    assert "xfade=transition=fade" in plan.filter
    assert close(pixel(out, 1.0, 160, 90), (255, 0, 0))
    assert close(pixel(out, 2.0, 160, 90), (128, 0, 128), tol=40)
    assert close(pixel(out, 3.2, 160, 90), (0, 0, 255))
    # wipe left at the middle: the right half is already blue, the left half still red
    out, _ = render(tmp_path, base([clip("a", "r", 0, 2), clip("b", "b", 2, 2, transition={"type": "wipeleft", "dur": 1})],
                                   media), paths)
    assert close(pixel(out, 2.0, 40, 90), (255, 0, 0))
    assert close(pixel(out, 2.0, 280, 90), (0, 0, 255))
    # the export is as long as the clips (the overlap does not shorten it)
    assert abs(float(run_ffprobe(FP, str(out))["format"]["duration"]) - 4) < 0.1


def test_color_effect_and_green_screen_render(tmp_path):
    paths = {"g": solid(tmp_path, "grey", "0x808080", video=False), "r": solid(tmp_path, "red", "red"),
             "k": solid(tmp_path, "green", "0x00b140", video=False)}
    media = {"g": {"kind": "image"}, "r": {"kind": "video"}, "k": {"kind": "image"}}
    fx = {"brightness": 25, "contrast": 0, "saturation": 0, "temperature": 0}
    out, _ = render(tmp_path, base([clip("a", "g", 0, 1, **{"in": 0, "out": 1, "fx": fx})], media), paths)
    want = min(255, int(128 * 1.25))
    assert close(pixel(out, 0.5, 160, 90), (want, want, want), tol=8)
    # green image keyed out on the top track shows the red clip underneath
    p = base([clip("r1", "r", 0, 1), dict(clip("k1", "k", 0, 1, **{"in": 0, "out": 1}), trackId="V2",
                                         fx={"key": {"on": True, "color": "#00b140", "similarity": 0.12, "blend": 0.08}})],
             media)
    p["tracks"].insert(0, {"id": "V2", "kind": "video"})
    out, _ = render(tmp_path, p, paths)
    assert close(pixel(out, 0.5, 160, 90), (255, 0, 0), tol=40)
