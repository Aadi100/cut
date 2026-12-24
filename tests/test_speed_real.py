"""Speed changes on the server: the right source frame shows at each moment, backwards plays backwards, and the
sound keeps its pitch (atempo) or changes it like a tape, as the browser does."""
import shutil
import subprocess
import threading

import pytest

from app.jobs import ffmpeg_runner
from app.media import parse_probe, run_ffprobe
from app.render import atempo_steps, build_command, check_project, clip_len

FF = shutil.which("ffmpeg")
FP = shutil.which("ffprobe")
need_ff = pytest.mark.skipif(not (FF and FP), reason="ffmpeg not installed")


def test_speed_fields_are_checked():
    p = {"settings": {"width": 64, "height": 36, "fps": 30}, "media": {"m": {"kind": "video"}, "i": {"kind": "image"}},
         "tracks": [{"id": "V1", "kind": "video"}],
         "clips": [{"id": "a", "trackId": "V1", "mediaId": "m", "start": 0, "in": 0, "out": 4, "speed": 99, "reverse": 1,
                    "keepPitch": False},
                   {"id": "b", "trackId": "V1", "mediaId": "i", "start": 9, "in": 0, "out": 2, "speed": 4, "reverse": True}]}
    a, b = check_project(p)["clips"]
    assert a["speed"] == 16 and a["reverse"] is True and a["keepPitch"] is False and clip_len(a) == 0.25
    assert b["speed"] == 1 and b["reverse"] is False and b["keepPitch"] is True


def test_atempo_steps_match_the_browser():
    assert atempo_steps(1.5) == [1.5]
    assert atempo_steps(8) == [2.0, 2.0, 2.0]
    assert atempo_steps(0.25) == [0.5, 0.5]
    assert atempo_steps(3) == [2.0, 1.5]


def ramp(tmp_path, seconds=8):
    """A grey picture that gets 25 levels brighter every second (so a frame tells you its source time), with a
    440 Hz tone."""
    src = tmp_path / "ramp.mp4"
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=black:s=160x90:r=30:d={seconds},geq=lum='T*25+10':cb=128:cr=128",
                    "-f", "lavfi", "-i", f"sine=f=440:d={seconds}:sample_rate=48000",
                    "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv444p", "-c:a", "aac", "-shortest",
                    str(src)], check=True)
    return {"m": {"path": str(src), **parse_probe(run_ffprobe(FP, str(src)), src.name)}}


def render(tmp_path, files, clip):
    p = {"settings": {"width": 160, "height": 90, "fps": 30, "background": "#000000"}, "media": {"m": {"kind": "video"}},
         "tracks": [{"id": "V1", "kind": "video"}],
         "clips": [{"id": "a", "trackId": "V1", "mediaId": "m", "start": 0, "in": 0, "out": 8, **clip}]}
    out = tmp_path / "out.mp4"
    plan = build_command(p, files, str(out), ffmpeg=FF, preset="ultrafast", quality="max")
    ffmpeg_runner(plan.argv, plan.duration, lambda x: None, threading.Event(), 120)
    return out, plan


def level_at(path, t):
    raw = subprocess.run([FF, "-v", "error", "-ss", str(t), "-i", str(path), "-frames:v", "1", "-f", "rawvideo",
                          "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
    return sum(raw) / len(raw)


CAL = {}


def source_time_shown(out, t):
    """Which source second the rendered frame at t shows, read off the ramp's brightness (calibrated on the source)."""
    src = out.parent / "ramp.mp4"
    if src not in CAL:
        a, b = level_at(src, 1.0), level_at(src, 6.0)
        CAL[src] = (a, (b - a) / 5)
    a, per = CAL[src]
    return 1.0 + (level_at(out, t) - a) / per


def tone(out):
    """(seconds of sound, Hz) from the rendered file."""
    pcm = subprocess.run([FF, "-v", "error", "-i", str(out), "-vn", "-ac", "1", "-ar", "48000", "-f", "s16le", "-"],
                         capture_output=True, check=True).stdout
    import array
    a = array.array("h", pcm)
    mid = a[len(a) // 4: len(a) * 3 // 4]
    zc = sum(1 for i in range(1, len(mid)) if (mid[i - 1] < 0) != (mid[i] < 0))
    return len(a) / 48000, zc / 2 / (len(mid) / 48000)


@need_ff
def test_double_speed_shows_the_right_frames_and_keeps_pitch(tmp_path):
    files = ramp(tmp_path)
    out, plan = render(tmp_path, files, {"in": 1, "out": 7, "speed": 2})
    assert abs(plan.duration - 3) < 0.01
    for t in (0.5, 1.0, 2.0):
        assert abs(source_time_shown(out, t) - (1 + 2 * t)) < 0.15, t
    secs, hz = tone(out)
    assert abs(secs - 3) < 0.1 and abs(hz - 440) < 15, (secs, hz)


@need_ff
def test_half_speed_without_pitch_sounds_lower(tmp_path):
    files = ramp(tmp_path)
    out, plan = render(tmp_path, files, {"in": 2, "out": 4, "speed": 0.5, "keepPitch": False})
    assert abs(plan.duration - 4) < 0.01
    for t in (0.5, 2.5):
        assert abs(source_time_shown(out, t) - (2 + t / 2)) < 0.15, t
    secs, hz = tone(out)
    assert abs(secs - 4) < 0.1 and abs(hz - 220) < 10, (secs, hz)


@need_ff
def test_backwards_plays_from_the_end(tmp_path):
    files = ramp(tmp_path)
    out, plan = render(tmp_path, files, {"in": 2, "out": 6, "reverse": True})
    assert "reverse," in plan.filter and "areverse" in plan.filter
    for t in (0.5, 3.0):
        assert abs(source_time_shown(out, t) - (6 - t)) < 0.15, t


@need_ff
def test_keyframes_follow_source_time_when_sped_up(tmp_path):
    files = ramp(tmp_path)
    # keys sit in source seconds: x goes -40 → +40 over source 0..8; at 2x the clip reaches source 1+2t at time t
    out, _ = render(tmp_path, files, {"in": 1, "out": 7, "speed": 2, "scale": 0.25,
                                      "keys": {"x": [[0, -40, "linear"], [8, 40, "linear"]]}})
    for t in (0.5, 2.0):
        raw = subprocess.run([FF, "-v", "error", "-ss", str(t), "-i", str(out), "-frames:v", "1", "-f", "rawvideo",
                              "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
        xs = [x for x in range(160) if raw[45 * 160 + x] > 24]
        want = 80 + (-40 + 80 * (1 + 2 * t) / 8)
        assert abs((min(xs) + max(xs)) / 2 - want) < 2, (t, xs[:1], xs[-1:], want)
