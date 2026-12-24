"""Sound clean-up on the server: the same EQ presets as web/js/clean.js, noise turned down, loudness on target."""
import json
import math
import re
import shutil
import subprocess
import threading

import pytest

from app.jobs import ffmpeg_runner
from app.media import parse_probe, run_ffprobe
from app.render import (EQ_PRESETS, LOUDNESS_TARGETS, build_command, check_project, eq_filters, loudness_filter,
                        measure_noise_floor)

FF = shutil.which("ffmpeg")
FP = shutil.which("ffprobe")
NODE = shutil.which("node")
need_ff = pytest.mark.skipif(not (FF and FP), reason="ffmpeg not installed")


@pytest.mark.skipif(not NODE, reason="node not installed")
def test_presets_match_the_browser():
    js = subprocess.run([NODE, "--input-type=module", "-e",
                         "import('./web/js/clean.js').then(m => console.log(JSON.stringify({eq: m.EQ_PRESETS, "
                         "loud: Object.fromEntries(Object.entries(m.LOUDNESS_TARGETS).map(([k, v]) => [k, v.lufs]))})))"],
                        capture_output=True, text=True, check=True).stdout
    data = json.loads(js)
    for name, steps in EQ_PRESETS.items():
        want = [(s["type"], s["f"], s["q"], s.get("g", 0)) for s in data["eq"][name]["steps"]]
        assert [tuple(x) for x in steps] == want, name
    assert LOUDNESS_TARGETS == data["loud"]


def test_filters_and_checks():
    assert eq_filters("voice") == "highpass=f=80:p=2:t=q:w=0.707,equalizer=f=250:t=q:w=1:g=-3,equalizer=f=3000:t=q:w=1:g=3"
    assert eq_filters("none") == ""
    assert loudness_filter(-14, 3.5).startswith("volume=3.500dB,alimiter=limit=0.89125")
    assert loudness_filter(-16, None).startswith("loudnorm=I=-16:TP=-1")
    assert loudness_filter(None, 2) == ""
    p = {"settings": {"width": 64, "height": 36, "fps": 30, "loudness": "web"}, "media": {"m": {"kind": "audio"}},
         "tracks": [{"id": "A1", "kind": "audio"}],
         "clips": [{"id": "a", "trackId": "A1", "mediaId": "m", "start": 0, "in": 0, "out": 2, "clean": {"denoise": 500, "eq": "evil"}}]}
    q = check_project(p)
    assert q["clips"][0]["clean"] == {"denoise": 100, "eq": "none"} and q["settings"]["loudness"] == "web"


def tone_file(tmp_path, name, expr, seconds=4):
    path = tmp_path / f"{name}.wav"
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", f"aevalsrc='{expr}':s=48000:d={seconds}", str(path)], check=True)
    return {"path": str(path), **parse_probe(run_ffprobe(FP, str(path)), path.name)}


def render_wav(tmp_path, files, clips, settings=None, **kw):
    p = {"settings": {"width": 64, "height": 36, "fps": 30, **(settings or {})}, "media": {k: {"kind": "audio"} for k in files},
         "tracks": [{"id": "A1", "kind": "audio"}], "clips": clips}
    out = tmp_path / "out.wav"
    plan = build_command(p, files, str(out), ffmpeg=FF, kind="wav", **kw)
    ffmpeg_runner(plan.argv, plan.duration, lambda x: None, threading.Event(), 120)
    raw = subprocess.run([FF, "-v", "error", "-i", str(out), "-ac", "1", "-f", "f32le", "-"], capture_output=True, check=True).stdout
    import array
    a = array.array("f"); a.frombytes(raw)
    return a, plan, out


def rms(a, s, e):
    return math.sqrt(sum(x * x for x in a[s:e]) / max(1, e - s))


def clip(cid, mid, **kw):
    return {"id": cid, "trackId": "A1", "mediaId": mid, "start": 0, "in": 0, "out": 4, **kw}


@need_ff
@pytest.mark.parametrize("hz,want_db", [(3000, 3.0), (250, -3.0), (40, -12.0)])
def test_voice_eq_shapes_the_sound(tmp_path, hz, want_db):
    files = {"t": tone_file(tmp_path, "t", f"0.2*sin(2*PI*{hz}*t)")}
    flat, _, _ = render_wav(tmp_path, files, [clip("a", "t")])
    eq, plan, _ = render_wav(tmp_path, files, [clip("a", "t", clean={"eq": "voice"})])
    assert "equalizer=f=3000" in plan.filter
    got = 20 * math.log10(rms(eq, 48000, 144000) / rms(flat, 48000, 144000))
    assert abs(got - want_db) < 1.6, (hz, got)


@need_ff
def test_noise_is_turned_down_and_the_voice_kept(tmp_path):
    # a tone that comes and goes, over steady hiss
    files = {"n": tone_file(tmp_path, "n", "0.3*sin(2*PI*440*t)*lt(mod(t,2),1)+0.02*(random(0)*2-1)", 6)}
    raw, _, _ = render_wav(tmp_path, files, [clip("a", "n", out=6)])
    floor = measure_noise_floor(FF, files["n"]["path"], 0, 6)
    assert floor is not None and -45 < floor < -30
    clean, plan, _ = render_wav(tmp_path, files, [clip("a", "n", out=6, clean={"denoise": 80})], noise_floors={"a": floor})
    assert "afftdn" in plan.filter
    quiet_before, quiet_after = rms(raw, 160000, 184000), rms(clean, 160000, 184000)     # 3.3-3.8 s: hiss only
    tone_before, tone_after = rms(raw, 200000, 230000), rms(clean, 200000, 230000)       # 4.2-4.8 s: tone
    assert 20 * math.log10(quiet_after / quiet_before) < -6
    assert abs(20 * math.log10(tone_after / tone_before)) < 2


def measure_lufs(path):
    err = subprocess.run([FF, "-hide_banner", "-nostats", "-i", str(path), "-af", "ebur128", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    return float(re.findall(r"I:\s+(-?[\d.]+) LUFS", err)[-1])


@need_ff
def test_loudness_with_a_measured_gain_and_without(tmp_path):
    files = {"t": tone_file(tmp_path, "t", "0.05*sin(2*PI*1000*t)", 6)}
    _, _, quiet = render_wav(tmp_path, files, [clip("a", "t", out=6)])
    before = measure_lufs(quiet)
    _, _, loud = render_wav(tmp_path, files, [clip("a", "t", out=6)], loudness={"target": "web", "gain_db": -14 - before})
    assert abs(measure_lufs(loud) + 14) < 0.5
    _, plan, auto = render_wav(tmp_path, files, [clip("a", "t", out=6)], settings={"loudness": "podcast"})
    assert "loudnorm=I=-16" in plan.filter
    assert abs(measure_lufs(auto) + 16) < 1.5
