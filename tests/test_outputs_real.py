"""Export presets (other frame shapes), GIFs and sound-only files from the server, matching export.js."""
import shutil
import subprocess
import threading

import pytest

from app.jobs import ffmpeg_runner
from app.media import parse_probe, run_ffprobe
from app.render import ProjectError, build_command, even, frame_layout, gif_size

FF = shutil.which("ffmpeg")
FP = shutil.which("ffprobe")
need_ff = pytest.mark.skipif(not (FF and FP), reason="ffmpeg not installed")


def test_layout_matches_the_browser_formula():
    s = {"width": 1920, "height": 1080}
    fit = frame_layout(s, {"width": 1080, "height": 1920}, "fit")
    assert fit == {"render_w": 1080, "render_h": 608, "width": 1080, "height": 1920, "dx": 0, "dy": 656, "same": False}
    fill = frame_layout(s, {"width": 1080, "height": 1920}, "fill")
    assert (fill["render_w"], fill["render_h"], fill["dx"], fill["dy"]) == (3414, 1920, -1167, 0)
    assert frame_layout(s, {"width": 3840, "height": 2160})["same"]
    assert even(5) == 6 and even(7) == 8 and even(1) == 2      # halves round up, like Math.floor(n/2+0.5)
    assert gif_size(s, 480) == (480, 270) and gif_size({"width": 400, "height": 400}, 480) == (400, 400)


def setup(tmp_path, seconds=3):
    src = tmp_path / "src.mp4"
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=red:s=320x180:r=30:d={seconds}",
                    "-f", "lavfi", "-i", f"sine=f=440:d={seconds}:sample_rate=48000", "-c:v", "libx264", "-preset", "ultrafast",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(src)], check=True)
    files = {"m": {"path": str(src), **parse_probe(run_ffprobe(FP, str(src)), src.name)}}
    p = {"settings": {"width": 320, "height": 180, "fps": 30, "background": "#0000ff"}, "media": {"m": {"kind": "video"}},
         "tracks": [{"id": "V1", "kind": "video"}],
         "clips": [{"id": "a", "trackId": "V1", "mediaId": "m", "start": 0, "in": 0, "out": seconds}]}
    return p, files


def run(plan):
    ffmpeg_runner(plan.argv, plan.duration, lambda x: None, threading.Event(), 120)


def probe(path):
    out = subprocess.run([FP, "-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height:format=duration",
                          "-of", "json", str(path)], capture_output=True, check=True, text=True).stdout
    import json
    return json.loads(out)


def pixel(path, x, y, w):
    raw = subprocess.run([FF, "-v", "error", "-ss", "1", "-i", str(path), "-frames:v", "1", "-f", "rawvideo",
                          "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    return tuple(raw[(y * w + x) * 3:(y * w + x) * 3 + 3])


@need_ff
def test_vertical_preset_with_bars(tmp_path):
    p, files = setup(tmp_path)
    out = tmp_path / "v.mp4"
    plan = build_command(p, files, str(out), ffmpeg=FF, preset="ultrafast",
                         frame={"width": 1080, "height": 1920, "fit": "fit"})
    run(plan)
    v = [s for s in probe(out)["streams"] if s["codec_type"] == "video"][0]
    assert (v["width"], v["height"]) == (1080, 1920)
    assert pixel(out, 540, 100, 1080)[2] > 200        # bar in the background colour (blue)
    assert pixel(out, 540, 960, 1080)[0] > 200        # the red picture in the middle


@need_ff
def test_square_preset_fills_and_crops(tmp_path):
    p, files = setup(tmp_path)
    out = tmp_path / "s.mp4"
    run(build_command(p, files, str(out), ffmpeg=FF, preset="ultrafast", frame={"width": 1080, "height": 1080, "fit": "fill"}))
    v = [s for s in probe(out)["streams"] if s["codec_type"] == "video"][0]
    assert (v["width"], v["height"]) == (1080, 1080)
    assert pixel(out, 10, 10, 1080)[0] > 200          # no bars: red right to the corner


@need_ff
def test_gif(tmp_path):
    p, files = setup(tmp_path, 2)
    out = tmp_path / "a.gif"
    plan = build_command(p, files, str(out), ffmpeg=FF, kind="gif", gif={"width": 160, "fps": 10})
    assert plan.ext == "gif" and "paletteuse" in plan.filter
    run(plan)
    info = probe(out)
    v = info["streams"][0]
    assert v["codec_name"] == "gif" and (v["width"], v["height"]) == (160, 90)
    assert abs(float(info["format"]["duration"]) - 2) < 0.15
    long_p, _ = setup(tmp_path, 2)
    long_p["clips"][0]["out"] = 2
    long_p["clips"].append({**long_p["clips"][0], "id": "b", "start": 70})
    with pytest.raises(ProjectError):
        build_command(long_p, files, str(out), ffmpeg=FF, kind="gif")


@need_ff
@pytest.mark.parametrize("kind,codec", [("m4a", "aac"), ("mp3", "mp3"), ("wav", "pcm_s16le")])
def test_sound_only(tmp_path, kind, codec):
    p, files = setup(tmp_path)
    out = tmp_path / f"s.{kind}"
    plan = build_command(p, files, str(out), ffmpeg=FF, kind=kind)
    assert plan.ext == kind and "[vout]" not in plan.filter
    run(plan)
    info = probe(out)
    assert [s["codec_type"] for s in info["streams"]] == ["audio"]
    assert info["streams"][0]["codec_name"] == codec
    assert abs(float(info["format"]["duration"]) - 3) < 0.1
