"""Crop, masks and blend modes on the server: same numbers as web/js/shape.js and real renders that look right."""
import math
import shutil
import subprocess
import threading

import pytest

from app.jobs import ffmpeg_runner
from app.media import parse_probe, run_ffprobe
from app.render import build_command, check_project, clean_crop, clean_mask, mask_expr

FF = shutil.which("ffmpeg")
FP = shutil.which("ffprobe")
need_ff = pytest.mark.skipif(not (FF and FP), reason="ffmpeg not installed")


def mask_alpha(m, w, h):
    """maskAlpha() from shape.js, in Python."""
    sig = m["feather"] * min(w, h)

    def step(z):
        return 1 / (1 + math.exp(-1.702 * z / sig)) if sig > 0 else (1.0 if z >= 0 else 0.0)
    cx, cy, rx, ry = m["x"] * w, m["y"] * h, m["w"] * w / 2, m["h"] * h / 2
    out = []
    for j in range(h):
        for i in range(w):
            px, py = i + 0.5, j + 0.5
            if m["shape"] == "rect":
                a = step(px - (cx - rx)) * step(cx + rx - px) * step(py - (cy - ry)) * step(cy + ry - py)
            else:
                a = step((1 - math.hypot((px - cx) / rx, (py - cy) / ry)) * min(rx, ry))
            out.append(round((1 - a if m["invert"] else a) * 255))
    return out


def test_crop_and_mask_are_checked_like_the_browser():
    assert clean_crop({"l": 0.6, "r": 0.45, "t": -1, "b": 0.1}) == {"l": 0.45, "t": 0.0, "r": 0.45, "b": 0.1}
    assert clean_crop({"l": 0}) is None
    assert clean_mask({"shape": "star"}) is None
    assert clean_mask({"shape": "rect", "x": 9, "w": 0, "feather": 2, "invert": 1}) == {
        "shape": "rect", "x": 1.5, "y": 0.5, "w": 0.02, "h": 0.6, "feather": 0.5, "invert": True}
    p = {"settings": {"width": 64, "height": 36, "fps": 30}, "media": {"m": {"kind": "image"}},
         "tracks": [{"id": "V1", "kind": "video"}],
         "clips": [{"id": "a", "trackId": "V1", "mediaId": "m", "start": 0, "in": 0, "out": 2, "blend": "evil",
                    "crop": {"l": 0.1}, "mask": {"shape": "ellipse"}}]}
    c = check_project(p)["clips"][0]
    assert c["blend"] == "normal" and c["crop"]["l"] == 0.1 and c["mask"]["shape"] == "ellipse"


@need_ff
@pytest.mark.parametrize("m", [
    {"shape": "ellipse", "x": 0.45, "y": 0.5, "w": 0.7, "h": 0.8, "feather": 0.1, "invert": False},
    {"shape": "rect", "x": 0.5, "y": 0.4, "w": 0.5, "h": 0.5, "feather": 0.05, "invert": True},
])
def test_mask_drawn_by_ffmpeg_matches_the_browser_formula(m):
    w, h = 48, 32
    e = mask_expr(m, w, h)
    raw = subprocess.run([FF, "-v", "error", "-f", "lavfi", "-i", f"color=c=black:s={w}x{h}:d=0.04,format=gray,geq=lum='{e}'",
                          "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
    want = mask_alpha(m, w, h)
    worst = max(abs(a - b) for a, b in zip(raw, want))
    assert worst <= 2, worst


def solid(tmp_path, name, color, w=160, h=90):
    path = tmp_path / f"{name}.png"
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c={color}:s={w}x{h}", "-frames:v", "1", str(path)], check=True)
    return {"path": str(path), **parse_probe(run_ffprobe(FP, str(path)), path.name)}


def render(tmp_path, files, clips):
    p = {"settings": {"width": 160, "height": 90, "fps": 30, "background": "#000000"},
         "media": {k: {"kind": "image"} for k in files},
         "tracks": [{"id": "V1", "kind": "video"}, {"id": "V2", "kind": "video"}], "clips": clips}
    out = tmp_path / "out.mp4"
    plan = build_command(p, files, str(out), ffmpeg=FF, preset="ultrafast", quality="max")
    ffmpeg_runner(plan.argv, plan.duration, lambda x: None, threading.Event(), 120)
    raw = subprocess.run([FF, "-v", "error", "-ss", "0.5", "-i", str(out), "-frames:v", "1", "-f", "rawvideo",
                          "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    return lambda x, y: tuple(raw[(y * 160 + x) * 3:(y * 160 + x) * 3 + 3]), plan


def clip(cid, mid, track, **kw):
    return {"id": cid, "trackId": track, "mediaId": mid, "start": 0, "in": 0, "out": 1, **kw}


@need_ff
def test_crop_hides_edges_and_keeps_the_rest_in_place(tmp_path):
    files = {"r": solid(tmp_path, "r", "red")}
    px, _ = render(tmp_path, files, [clip("a", "r", "V1", crop={"l": 0.25, "t": 0, "r": 0, "b": 0.5})])
    assert px(20, 20)[0] < 30          # left quarter hidden
    assert px(100, 20)[0] > 200        # the rest still red, where it was
    assert px(100, 70)[0] < 30         # bottom half hidden


@need_ff
def test_mask_shows_the_track_below_outside_the_shape(tmp_path):
    files = {"r": solid(tmp_path, "r", "red"), "b": solid(tmp_path, "b", "blue")}
    px, plan = render(tmp_path, files, [clip("b", "b", "V2"),
                                        clip("a", "r", "V1", mask={"shape": "ellipse", "x": 0.5, "y": 0.5, "w": 0.5, "h": 0.5})])
    assert "alphamerge" in plan.filter
    r, _, b = px(80, 45)
    assert r > 200 and b < 40          # red inside the ellipse
    r, _, b = px(5, 5)
    assert b > 200 and r < 40          # blue outside


@need_ff
@pytest.mark.parametrize("mode,want", [("multiply", (0, 0, 0)), ("screen", (255, 0, 255)), ("lighten", (255, 0, 255)),
                                       ("difference", (255, 0, 255))])
def test_blend_modes_mix_with_the_track_below(tmp_path, mode, want):
    files = {"r": solid(tmp_path, "r", "red"), "b": solid(tmp_path, "b", "blue")}
    px, plan = render(tmp_path, files, [clip("b", "b", "V2"), clip("a", "r", "V1", blend=mode)])
    assert f"all_mode={mode}" in plan.filter
    got = px(80, 45)
    assert all(abs(g - w) < 20 for g, w in zip(got, want)), got
