"""Server export: turn a project (the same JSON the browser edits) into one ffmpeg command.

The picture rules match web/js/compose.js exactly:
  - each clip is fitted inside the frame keeping its shape ("contain"), times clip.scale, centred,
    then moved by (clip.x, clip.y) pixels; opacity multiplies;
  - the video track listed first is drawn on top; hidden tracks are not drawn;
  - sound comes from audio clips and from videos that have sound, unless the track is muted.
"""
from __future__ import annotations

import math
import re
import subprocess
from dataclasses import dataclass, field

EPS = 1e-6
MIN_CLIP = 1 / 30
CRF = {"standard": 26, "high": 21, "max": 18}
HEX = re.compile(r"^#?[0-9a-fA-F]{6}$")


class ProjectError(ValueError):
    pass


def speed_of(c: dict) -> float:
    v = c.get("speed", 1) or 1
    return float(v) if v > 0 else 1.0


def src_len(c: dict) -> float:
    """How much of the source a clip uses (seconds)."""
    return float(c["out"]) - float(c["in"])


def clip_len(c: dict) -> float:
    """How long a clip lasts on the timeline: its source span divided by its speed (see speedOf in model.js)."""
    return src_len(c) / speed_of(c)


def clip_end(c: dict) -> float:
    return float(c["start"]) + clip_len(c)


def even(n: float) -> int:
    """Nearest even number, at least 2 (same rounding as even() in export.js: halves round up)."""
    return max(2, int(math.floor(n / 2.0 + 0.5)) * 2)


def frame_layout(settings: dict, out: dict, fit: str = "fit") -> dict:
    """Where the project's picture goes in an output frame of another size: frameLayout() in export.js."""
    W0, H0 = float(settings["width"]), float(settings["height"])
    OW, OH = even(float(out["width"])), even(float(out["height"]))
    s = max(OW / W0, OH / H0) if fit == "fill" else min(OW / W0, OH / H0)
    rh = even(H0 * s)
    rw = even(W0 * rh / H0)
    return {"render_w": rw, "render_h": rh, "width": OW, "height": OH,
            "dx": int(math.floor((OW - rw) / 2 + 0.5)), "dy": int(math.floor((OH - rh) / 2 + 0.5)),
            "same": rw == OW and rh == OH}


def gif_size(settings: dict, width: int = 480) -> tuple[int, int]:
    """gifSize() in export.js."""
    w = min(float(width), float(settings["width"]))
    return even(w), even(float(settings["height"]) * w / float(settings["width"]))


GIF_MAX_SECONDS = 60
KINDS = {"video": ("mp4", "video/mp4"), "gif": ("gif", "image/gif"), "m4a": ("m4a", "audio/mp4"),
         "mp3": ("mp3", "audio/mpeg"), "wav": ("wav", "audio/wav")}


def fit_rect(src_w: float, src_h: float, W: float, H: float, clip: dict) -> tuple[float, float, float, float]:
    """Same maths as fitRect() in compose.js. Returns x, y, w, h in output pixels (floats)."""
    if not (src_w > 0 and src_h > 0):
        return 0.0, 0.0, float(W), float(H)
    base = min(W / src_w, H / src_h)
    s = base * float(clip.get("scale", 1))
    w, h = src_w * s, src_h * s
    return (W - w) / 2 + float(clip.get("x", 0)), (H - h) / 2 + float(clip.get("y", 0)), w, h


TRANSITIONS = ("fade", "fadeblack", "fadewhite", "wipeleft", "wiperight", "slideleft", "slideright", "circleopen")


def _fnum(v, lo, hi, default=0.0) -> float:
    try:
        x = float(v)
    except (TypeError, ValueError):
        return default
    return default if not math.isfinite(x) else min(hi, max(lo, x))


def clean_fx(fx) -> dict:
    if not isinstance(fx, dict):
        return {}
    out = {k: _fnum(fx.get(k), -100, 100) for k in ("brightness", "contrast", "saturation", "temperature")}
    out["blur"] = _fnum(fx.get("blur"), 0, 60)
    key = fx.get("key")
    if isinstance(key, dict) and key.get("on"):
        color = str(key.get("color") or "#00ff00")
        out["key"] = {"color": color if HEX.match(color) else "#00ff00",
                      "similarity": _fnum(key.get("similarity"), 0.0, 1.0, 0.12), "blend": _fnum(key.get("blend"), 0.0, 1.0, 0.08)}
    return out


MAX_POINTS = 4000


def clean_points(pts, length: float) -> list:
    """Gain points [[t, g], ...] in the clip's own time (the dip under speech the browser worked out)."""
    if not isinstance(pts, list) or len(pts) < 2:
        return []
    out = []
    for item in pts[:MAX_POINTS]:
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            return []
        t, g = _fnum(item[0], 0.0, max(0.0, length)), _fnum(item[1], 0.0, 1.0, 1.0)
        if out and t < out[-1][0]:
            return []
        out.append([t, g])
    return out


def gain_expr(pts: list) -> str:
    """ffmpeg expression for linear gain points over t (flat sum of segments, held at both ends)."""
    terms = [f"lt(t\\,{pts[0][0]:.4f})*{pts[0][1]:.4f}"]
    for (ta, ga), (tb, gb) in zip(pts, pts[1:]):
        if tb - ta < 1e-6:
            continue
        slope = (gb - ga) / (tb - ta)
        terms.append(f"gte(t\\,{ta:.4f})*lt(t\\,{tb:.4f})*({ga:.4f}+{slope:.6f}*(t-{ta:.4f}))")
    terms.append(f"gte(t\\,{pts[-1][0]:.4f})*{pts[-1][1]:.4f}")
    return "+".join(terms)


EASES = ("ease", "linear", "in", "out", "hold")
KEY_LIMITS = {"scale": (0.01, 20.0), "x": (-20000.0, 20000.0), "y": (-20000.0, 20000.0), "opacity": (0.0, 1.0),
              "rotation": (-3600.0, 3600.0)}


# Sound clean-up: the same presets and targets as web/js/clean.js
EQ_PRESETS = {
    "none": [],
    "voice": [("highpass", 80, 0.707, 0), ("peaking", 250, 1, -3), ("peaking", 3000, 1, 3)],
    "warm": [("highpass", 60, 0.707, 0), ("peaking", 180, 0.8, 2.5), ("peaking", 6000, 1, -2)],
    "bright": [("highpass", 100, 0.707, 0), ("peaking", 400, 1, -2), ("peaking", 5000, 0.8, 4)],
    "phone": [("highpass", 400, 0.707, 0), ("lowpass", 3400, 0.707, 0), ("peaking", 1500, 1, 4)],
}
LOUDNESS_TARGETS = {"off": None, "web": -14, "podcast": -16, "broadcast": -23}


def eq_filters(preset: str) -> str:
    """ffmpeg filters for an EQ preset: RBJ biquads, the same as Web Audio's BiquadFilterNode."""
    out = []
    for kind, f, q, g in EQ_PRESETS.get(preset, []):
        if kind == "peaking":
            out.append(f"equalizer=f={_f(f)}:t=q:w={_f(q)}:g={_f(g)}")
        else:
            out.append(f"{kind}=f={_f(f)}:p=2:t=q:w={_f(q)}")
    return ",".join(out)


def denoise_filter(strength: float, floor_db: float | None = None) -> str:
    """ffmpeg's FFT noise reduction, turning noise down by up to 30 dB like denoise() in clean.js. afftdn needs
    to know how loud the noise is: floor_db comes from measure_noise_floor() on the clip's own sound."""
    if strength <= 0:
        return ""
    nf = -50.0 if floor_db is None else max(-80.0, min(-20.0, float(floor_db)))
    return f"afftdn=nr={max(0.5, 30 * strength / 100):.2f}:nf={nf:.1f}"


def measure_noise_floor(ffmpeg: str, path: str, start: float, duration: float, timeout: float = 120) -> float | None:
    """The clip's noise level in dB (ffmpeg astats' noise floor: its quietest stretch), or None if unknown."""
    try:
        err = subprocess.run([ffmpeg, "-hide_banner", "-nostats", "-ss", _f(start), "-t", _f(max(0.1, duration)), "-i", path,
                              "-vn", "-af", "astats=metadata=0", "-f", "null", "-"],
                             capture_output=True, text=True, timeout=timeout).stderr
    except (OSError, subprocess.TimeoutExpired):
        return None
    vals = re.findall(r"Noise floor dB:\s*(-?[\d.]+|-inf)", err)
    if not vals or vals[-1] == "-inf":
        return None
    return float(vals[-1])


def loudness_filter(target: float | None, gain_db: float | None) -> str:
    """Even loudness for the finished mix. With a gain measured in the browser: that gain and a -1 dB peak limiter
    (as normalizeLoudness() in clean.js); without one, ffmpeg's loudnorm, which measures and adjusts as it goes."""
    if target is None:
        return ""
    if gain_db is not None:
        return f"volume={max(-60.0, min(20.0, float(gain_db))):.3f}dB,alimiter=limit={10 ** (-1 / 20):.5f}:attack=5:release=80:level=false"
    return f"loudnorm=I={_f(target)}:TP=-1:LRA=11,aresample=48000"


BLENDS = ("normal", "multiply", "screen", "overlay", "darken", "lighten", "difference")


def clean_crop(cr) -> dict | None:
    """Same as cleanCrop() in shape.js: fractions hidden at each edge, at least a tenth of the picture left."""
    if not isinstance(cr, dict):
        return None
    out = {k: _fnum(cr.get(k, 0), 0.0, 0.45) for k in ("l", "t", "r", "b")}
    if out["l"] + out["r"] > 0.9:
        out["r"] = 0.9 - out["l"]
    if out["t"] + out["b"] > 0.9:
        out["b"] = 0.9 - out["t"]
    out = {k: round(v, 4) for k, v in out.items()}
    return out if any(out.values()) else None


def clean_mask(m) -> dict | None:
    """Same as cleanMask() in shape.js."""
    if not isinstance(m, dict) or m.get("shape") not in ("rect", "ellipse"):
        return None
    return {"shape": m["shape"], "x": _fnum(m.get("x", 0.5), -0.5, 1.5, 0.5), "y": _fnum(m.get("y", 0.5), -0.5, 1.5, 0.5),
            "w": _fnum(m.get("w", 0.6), 0.02, 2.0, 0.6), "h": _fnum(m.get("h", 0.6), 0.02, 2.0, 0.6),
            "feather": _fnum(m.get("feather", 0), 0.0, 0.5), "invert": bool(m.get("invert"))}


def mask_expr(m: dict, w: int, h: int) -> str:
    """geq expression for maskAlpha() in shape.js: 0-255 visibility of the pixel at (X, Y), judged at its centre."""
    sig = m["feather"] * min(w, h)

    def step(z: str) -> str:
        return f"1/(1+exp(-1.702*({z})/{sig:.6f}))" if sig > 0 else f"gte({z},0)"
    cx, cy, rx, ry = m["x"] * w, m["y"] * h, m["w"] * w / 2, m["h"] * h / 2
    px, py = "(X+0.5)", "(Y+0.5)"
    if m["shape"] == "rect":
        a = "*".join(f"({step(z)})" for z in (f"{px}-{cx - rx:.4f}", f"{cx + rx:.4f}-{px}", f"{py}-{cy - ry:.4f}", f"{cy + ry:.4f}-{py}"))
    else:
        dn = f"hypot(({px}-{cx:.4f})/{rx:.4f},({py}-{cy:.4f})/{ry:.4f})"
        a = step(f"(1-{dn})*{min(rx, ry):.4f}")
    if m["invert"]:
        a = f"1-({a})"
    return f"255*({a})".replace(",", "\\,")


def crop_filter(cr: dict | None, w: int, h: int) -> str:
    """Hide the picture's edges but keep its size, so it stays in place (drawImage with a source rect in compose.js)."""
    if not cr:
        return ""
    x0, y0 = int(round(cr["l"] * w)), int(round(cr["t"] * h))
    cw = max(1, w - x0 - int(round(cr["r"] * w)))
    ch = max(1, h - y0 - int(round(cr["b"] * h)))
    return f",crop={cw}:{ch}:{x0}:{y0},pad={w}:{h}:{x0}:{y0}:color=black@0"


def mask_filter(m: dict | None, w: int, h: int, label: str, fps: float) -> str:
    """Multiply the picture's alpha by the mask. The mask is drawn once and repeated for every frame."""
    if not m:
        return ""
    e = mask_expr(m, w, h)
    return (f",split[{label}a][{label}b];[{label}b]alphaextract[{label}c];"
            f"color=c=black:s={w}x{h}:r={_f(fps)},format=gray,trim=end_frame=1,geq=lum='{e}',"
            f"loop=loop=-1:size=1,setpts=N/FRAME_RATE/TB[{label}d];"
            f"[{label}c][{label}d]blend=all_mode=multiply:shortest=1[{label}e];[{label}a][{label}e]alphamerge")


def clean_keys(keys) -> dict:
    """Keyframes {prop: [[t, value, ease], ...]} with t in the clip's source seconds (see web/js/keys.js)."""
    if not isinstance(keys, dict):
        return {}
    out = {}
    for prop, (lo, hi) in KEY_LIMITS.items():
        lst = keys.get(prop)
        if not isinstance(lst, list) or not lst:
            continue
        clean = []
        for item in lst[:500]:
            if not isinstance(item, (list, tuple)) or len(item) < 2:
                continue
            e = item[2] if len(item) > 2 and item[2] in EASES else "ease"
            clean.append([_fnum(item[0], -1e6, 1e6), _fnum(item[1], lo, hi, KEY_LIMITS[prop][0] if prop == "scale" else 0.0), e])
        clean.sort(key=lambda r: r[0])
        if clean:
            out[prop] = clean
    return out


def ease(kind: str, u: float) -> float:
    u = min(1.0, max(0.0, u))
    if kind == "linear":
        return u
    if kind == "in":
        return u * u
    if kind == "out":
        return 1 - (1 - u) * (1 - u)
    if kind == "hold":
        return 0.0
    return u * u * (3 - 2 * u)


def valueat(keys: list, s: float, default: float = 0.0) -> float:
    """Same as valueAt() in web/js/keys.js."""
    if not keys:
        return default
    if s <= keys[0][0]:
        return keys[0][1]
    for (ta, va, e), (tb, vb, _) in zip(keys, keys[1:]):
        if s < tb:
            return va + (vb - va) * ease(e, (s - ta) / (tb - ta))
    return keys[-1][1]


EASE_EXPR = {"linear": "U", "in": "U*U", "out": "(1-(1-U)*(1-U))", "hold": "0", "ease": "U*U*(3-2*U)"}


def key_expr(keys: list, s: str) -> str:
    """ffmpeg expression for keyframes at source time s (an expression), as a flat sum of stretches."""
    terms = [f"lt({s}\\,{keys[0][0]:.4f})*({keys[0][1]:.5f})"]
    for (ta, va, e), (tb, vb, _) in zip(keys, keys[1:]):
        if tb - ta < 1e-6:
            continue
        u = f"(({s}-{ta:.4f})/{tb - ta:.4f})"
        curve = EASE_EXPR.get(e, EASE_EXPR["ease"]).replace("U", u)
        terms.append(f"gte({s}\\,{ta:.4f})*lt({s}\\,{tb:.4f})*({va:.5f}+({vb - va:.5f})*{curve})")
    terms.append(f"gte({s}\\,{keys[-1][0]:.4f})*({keys[-1][1]:.5f})")
    return "+".join(terms)


def opacity_commands(keys: list, s0: float, length: float, fps: float, target: str, step: float = 1.0) -> str:
    """sendcmd lines that set the opacity on every frame (colorchannelmixer can change while running). Frame i
    shows source time s0 + i / fps * step (step = speed, negative when the clip plays backwards)."""
    n = max(1, int(math.ceil(length * fps)) + 1)
    out, last = [], None
    for i in range(n):
        v = round(valueat(keys, s0 + step * i / fps, 1.0), 3)
        if v != last:
            out.append(f"{i / fps:.4f} {target} aa {v:.3f}")
            last = v
    return ";".join(out)


def atempo_steps(speed: float) -> list:
    """Speed as atempo steps between 0.5 and 2 (same as atempoSteps() in stretch.js)."""
    steps, v = [], speed
    while v > 2:
        steps.append(2.0)
        v /= 2
    while v < 0.5:
        steps.append(0.5)
        v /= 0.5
    steps.append(round(v, 6))
    return steps


def color_params(fx: dict) -> tuple[float, float, list[list[float]]]:
    """Same maths as colorParams() in web/js/effects.js."""
    b, c = fx.get("brightness", 0) / 100, fx.get("contrast", 0) / 100
    s, T = 1 + fx.get("saturation", 0) / 100, fx.get("temperature", 0) / 100
    k = (1 + b) * (1 + c)
    i = -0.5 * c * 255
    S = [[0.2126 + 0.7874 * s, 0.7152 - 0.7152 * s, 0.0722 - 0.0722 * s],
         [0.2126 - 0.2126 * s, 0.7152 + 0.2848 * s, 0.0722 - 0.0722 * s],
         [0.2126 - 0.2126 * s, 0.7152 - 0.7152 * s, 0.0722 + 0.9278 * s]]
    D = [1 + 0.12 * T, 1, 1 - 0.12 * T]
    return k, i, [[v * D[r] for v in row] for r, row in enumerate(S)]


def fx_filters(fx: dict, opacity: float, k_out: float) -> str:
    """ffmpeg filters for a clip's effects, run on the scaled RGBA picture (key, colour, opacity, blur)."""
    parts = []
    key = fx.get("key")
    if key:
        parts.append(f"format=yuva444p,chromakey=color=0x{key['color'].lstrip('#')}:similarity={key['similarity']:.4f}"
                     f":blend={key['blend']:.4f},format=rgba")
    has_color = any(fx.get(n) for n in ("brightness", "contrast", "saturation", "temperature"))
    if has_color:
        k, i, m = color_params(fx)
        e = f"clip(val*{k:.6f}+{i:.4f}\\,0\\,255)"
        parts.append(f"lutrgb=r='{e}':g='{e}':b='{e}'")
    if has_color:
        m = color_params(fx)[2]
        names = ("r", "g", "b")
        mix = ":".join(f"{names[r]}{names[c]}={m[r][c]:.6f}" for r in range(3) for c in range(3))
        parts.append(f"colorchannelmixer={mix}:aa={opacity:.4f}")
    elif opacity < 1:
        parts.append(f"colorchannelmixer=aa={opacity:.4f}")
    if fx.get("blur", 0) > 0:
        parts.append(f"gblur=sigma={fx['blur'] * k_out:.3f}")
    return ",".join(parts)


def output_size(settings: dict, max_height: int | None) -> tuple[int, int]:
    w, h = float(settings["width"]), float(settings["height"])
    if max_height and h > max_height:
        w, h = w * max_height / h, float(max_height)
    return even(w), even(h)


def _num(c: dict, k: str, default: float) -> float:
    v = c.get(k, default)
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ProjectError(f"Clip {c.get('id')} has a bad {k}")
    return float(v)


def check_project(p: dict, *, max_clips: int = 400) -> dict:
    """Validate the parts the server uses and return a cleaned copy. Raises ProjectError."""
    if not isinstance(p, dict):
        raise ProjectError("Not a project")
    s = p.get("settings") or {}
    try:
        W, H, fps = int(s.get("width")), int(s.get("height")), float(s.get("fps"))
    except (TypeError, ValueError) as e:
        raise ProjectError("Bad project settings") from e
    if not (16 <= W <= 7680 and 16 <= H <= 4320):
        raise ProjectError("Frame size must be between 16 and 7680 by 4320 pixels")
    if not (1 <= fps <= 120):
        raise ProjectError("Frame rate must be between 1 and 120")
    bg = str(s.get("background") or "#000000")
    if not HEX.match(bg):
        bg = "#000000"
    tracks = p.get("tracks") or []
    media = p.get("media") or {}
    clips = p.get("clips") or []
    if not isinstance(tracks, list) or not isinstance(media, dict) or not isinstance(clips, list):
        raise ProjectError("Bad project layout")
    if len(clips) > max_clips:
        raise ProjectError(f"Server exports take up to {max_clips} clips")
    tmap = {}
    for t in tracks:
        if not isinstance(t, dict) or t.get("kind") not in ("video", "audio") or not t.get("id"):
            raise ProjectError("Bad track")
        tmap[str(t["id"])] = {"id": str(t["id"]), "kind": t["kind"], "muted": bool(t.get("muted")),
                              "hidden": bool(t.get("hidden")), "volume": _fnum(t.get("volume", 1), 0.0, 2.0, 1.0)}
    out_clips = []
    for c in clips:
        if not isinstance(c, dict):
            raise ProjectError("Bad clip")
        cid, mid, tid = str(c.get("id", "")), str(c.get("mediaId", "")), str(c.get("trackId", ""))
        m = media.get(mid)
        if not isinstance(m, dict) or m.get("kind") not in ("video", "image", "audio"):
            raise ProjectError(f"Clip {cid} uses missing media")
        if tid not in tmap:
            raise ProjectError(f"Clip {cid} is on a missing track")
        want = "audio" if m["kind"] == "audio" else "video"
        if tmap[tid]["kind"] != want:
            raise ProjectError(f"Clip {cid} is on the wrong kind of track")
        cc = {"id": cid, "mediaId": mid, "trackId": tid,
              "start": _num(c, "start", 0), "in": _num(c, "in", 0), "out": _num(c, "out", 0),
              "x": _num(c, "x", 0), "y": _num(c, "y", 0), "scale": _num(c, "scale", 1),
              "opacity": min(1.0, max(0.0, _num(c, "opacity", 1))), "volume": min(2.0, max(0.0, _num(c, "volume", 1))),
              "fadeIn": min(10.0, max(0.0, _num(c, "fadeIn", 0))), "fadeOut": min(10.0, max(0.0, _num(c, "fadeOut", 0))),
              "riseIn": min(2000.0, max(0.0, _num(c, "riseIn", 0))), "sinkOut": min(2000.0, max(0.0, _num(c, "sinkOut", 0)))}
        if cc["start"] < -EPS or cc["in"] < -EPS or clip_len(cc) < MIN_CLIP - EPS:
            raise ProjectError(f"Clip {cid} has a bad start or length")
        if not (0.01 <= cc["scale"] <= 20):
            raise ProjectError(f"Clip {cid} has a bad size")
        cc["speed"] = 1.0 if m["kind"] == "image" else _fnum(c.get("speed", 1), 0.1, 16.0, 1.0)
        cc["reverse"] = bool(c.get("reverse")) and m["kind"] != "image"
        cc["keepPitch"] = c.get("keepPitch") is not False
        cc["audioFadeIn"] = min(10.0, max(0.0, _num(c, "audioFadeIn", 0)))
        cc["audioFadeOut"] = min(10.0, max(0.0, _num(c, "audioFadeOut", 0)))
        cc["duckPoints"] = clean_points(c.get("duckPoints"), clip_len(cc))
        cc["fx"] = clean_fx(c.get("fx"))
        cc["rotation"] = _fnum(c.get("rotation", 0), -3600.0, 3600.0)
        cc["keys"] = clean_keys(c.get("keys"))
        cc["crop"] = clean_crop(c.get("crop"))
        cc["mask"] = clean_mask(c.get("mask"))
        cc["blend"] = c.get("blend") if c.get("blend") in BLENDS else "normal"
        cl = c.get("clean") if isinstance(c.get("clean"), dict) else {}
        cc["clean"] = {"denoise": _fnum(cl.get("denoise", 0), 0, 100), "eq": cl.get("eq") if cl.get("eq") in EQ_PRESETS else "none"}
        tr = c.get("transition")
        if isinstance(tr, dict) and tr.get("type") in TRANSITIONS:
            cc["transition"] = {"type": tr["type"], "dur": min(4.0, max(0.1, _num(tr, "dur", 0.6)))}
        out_clips.append(cc)
    duration = max((clip_end(c) for c in out_clips), default=0.0)
    if duration <= 0:
        raise ProjectError("The timeline is empty")
    loud = s.get("loudness") if s.get("loudness") in LOUDNESS_TARGETS else "off"
    return {"settings": {"width": W, "height": H, "fps": fps, "background": bg, "loudness": loud}, "tracks": list(tmap.values()),
            "track_order": [str(t["id"]) for t in tracks], "media": media, "clips": out_clips, "duration": duration}


@dataclass
class RenderPlan:
    argv: list[str]
    duration: float
    width: int
    height: int
    inputs: int
    filter: str = ""
    layers: list = field(default_factory=list)
    ext: str = "mp4"
    mime: str = "video/mp4"


def build_command(project: dict, files: dict, out_path: str, *, ffmpeg: str = "ffmpeg", max_height: int | None = None,
                  quality: str = "high", preset: str = "veryfast", threads: int = 0, max_clips: int = 400,
                  frame: dict | None = None, kind: str = "video", gif: dict | None = None,
                  loudness: dict | None = None, noise_floors: dict | None = None) -> RenderPlan:
    """files maps the project's media ids to {'path', 'kind', 'width', 'height', 'has_audio'} on this server.
    kind: 'video' (MP4), 'gif', or a sound-only format ('m4a', 'mp3', 'wav'). frame = {width, height, fit}
    renders for another output shape (fit inside with bars, or fill with the edges cut off)."""
    p = check_project(project, max_clips=max_clips)
    if kind not in KINDS:
        raise ProjectError(f"Unknown export kind {kind}")
    sound_only = kind in ("m4a", "mp3", "wav")
    W0 = p["settings"]["width"]
    layout = None
    gif = gif or {}
    if kind == "gif":
        if p["duration"] > GIF_MAX_SECONDS + 1e-6:
            raise ProjectError(f"GIFs can be up to {GIF_MAX_SECONDS} seconds")
        W, H = gif_size(p["settings"], int(_fnum(gif.get("width", 480), 64, 1280, 480)))
    elif frame:
        fw = _fnum(frame.get("width"), 16, 7680, W0)
        fh = _fnum(frame.get("height"), 16, 4320, p["settings"]["height"])
        if max_height and fh > max_height:        # the plan's size limit applies to the output frame
            fw, fh = fw * max_height / fh, float(max_height)
        layout = frame_layout(p["settings"], {"width": fw, "height": fh}, "fill" if frame.get("fit") == "fill" else "fit")
        W, H = layout["render_w"], layout["render_h"]
    else:
        W, H = output_size(p["settings"], max_height)
    k = W / W0                                   # positions are stored in project pixels
    fps = p["settings"]["fps"]
    D = p["duration"]
    tracks = {t["id"]: t for t in p["tracks"]}
    video_order = [tid for tid in p["track_order"] if tracks[tid]["kind"] == "video"]
    for c in p["clips"]:
        if c["mediaId"] not in files:
            raise ProjectError(f"The file for clip {c['id']} has not been uploaded")

    args: list[str] = [ffmpeg, "-hide_banner", "-nostdin", "-y"]
    filters: list[str] = []
    n_inputs = 0
    input_of: dict[str, int] = {}

    def add_input(c: dict, kind: str) -> int:
        nonlocal n_inputs
        f = files[c["mediaId"]]
        length = clip_len(c)
        if kind == "image":
            args.extend(["-loop", "1", "-framerate", _f(fps), "-t", _f(length), "-i", f["path"]])
        else:
            args.extend(["-ss", _f(c["in"]), "-t", _f(src_len(c)), "-i", f["path"]])
        n_inputs += 1
        return n_inputs - 1

    # Pictures: bottom track first (the last listed video track), like layersAt() in compose.js. Clips joined by
    # transitions form a "run" that is built as one stream with xfade.
    def is_visual(c):
        return files[c["mediaId"]]["kind"] in ("video", "image")

    def media_len(c):
        f = files[c["mediaId"]]
        return float(f.get("duration") or 0) if f["kind"] == "video" else math.inf

    extended: set[str] = set()
    runs = []          # each: list of (clip, incoming transition or None)
    for tid in reversed(video_order):
        if tracks[tid]["hidden"]:
            continue
        clips = sorted((c for c in p["clips"] if c["trackId"] == tid and files[c["mediaId"]]["kind"] != "audio"),
                       key=lambda c: c["start"])
        cur = []
        for c in clips:
            tr = c.get("transition")
            prev = cur[-1][0] if cur else None
            joined = (tr and prev is not None and is_visual(c) and is_visual(prev)
                      and not c.get("reverse") and not prev.get("reverse")
                      and abs(clip_end(prev) - c["start"]) < 1e-3)
            if joined:
                d = min(tr["dur"], 2 * clip_len(prev), 2 * clip_len(c), 4.0)
                joined = d >= 0.1
            if joined:
                cur.append((c, {"type": tr["type"], "dur": d}))
            else:
                if cur:
                    runs.append(cur)
                cur = [(c, None)]
        if cur:
            runs.append(cur)
    layers = [c for run in runs for c, _ in run]

    # Sounds: audio clips and videos with sound, on unmuted tracks.
    sounds = []
    for c in p["clips"]:
        f = files[c["mediaId"]]
        tr = tracks[c["trackId"]]
        if tr["muted"] or c["volume"] <= 0 or tr["volume"] <= 0 or f["kind"] == "image":
            continue
        if f["kind"] == "video" and not f.get("has_audio"):
            continue
        sounds.append(c)
    if kind == "gif":
        sounds = []               # GIFs have no sound

    def add_extended_input(c, pre, post):
        """Input for a clip in a run: pre/post seconds of extra picture around it, held frames where the file ends."""
        nonlocal n_inputs
        f = files[c["mediaId"]]
        total = clip_len(c) + pre + post
        if f["kind"] == "image":
            args.extend(["-loop", "1", "-framerate", _f(fps), "-t", _f(total), "-i", f["path"]])
            n_inputs += 1
            return n_inputs - 1, 0.0, 0.0
        v = speed_of(c)                   # pre/post are timeline seconds; the source moves v times as fast
        s0 = c["in"] - pre * v
        lead = max(0.0, -s0)
        s0 = max(0.0, s0)
        e0 = c["out"] + post * v
        limit = media_len(c) - 0.001 if media_len(c) > 0 else e0
        tail = max(0.0, e0 - limit)
        e0 = min(e0, limit)
        args.extend(["-ss", _f(s0), "-t", _f(max(0.04, e0 - s0)), "-i", f["path"]])
        n_inputs += 1
        return n_inputs - 1, lead / v, tail / v

    def clip_chain(c, idx, lead=0.0, tail=0.0, fade_shift=0.0, pre=0.0, in_run=False):
        """Filters for one picture clip. Returns (chain, x, y): x and y are overlay positions, plain numbers or,
        for a moving clip, expressions in the overlay's t. `pre` is how many timeline seconds before the clip its
        stream starts (inside a transition); in_run means the overlay's t = 0 is that same moment."""
        f = files[c["mediaId"]]
        H0 = p["settings"]["height"]
        sw0, sh0 = f.get("width") or W0, f.get("height") or H0
        length = clip_len(c)
        v = speed_of(c)
        chain = f"[{idx}:v]" + ("reverse," if c.get("reverse") else "")
        chain += f"setpts=(PTS-STARTPTS)/{_f(v)},fps={_f(fps)}" if abs(v - 1) > 1e-9 else f"setpts=PTS-STARTPTS,fps={_f(fps)}"

        def src_at(tl: str) -> str:
            """Source time (expression) at `tl` timeline seconds after the clip starts, as sourceTime() in model.js."""
            return f"({_f(c['out'])}-({tl})*{_f(v)})" if c.get("reverse") else f"({_f(c['in'])}+({tl})*{_f(v)})"
        if lead > 0 or tail > 0:
            chain += f",tpad=start_mode=clone:start_duration={_f(lead)}:stop_mode=clone:stop_duration={_f(tail)}"
        keys = c.get("keys") or {}
        moving = bool(keys) or abs(c.get("rotation", 0)) > 1e-6
        if not moving:
            x, y, w, h = fit_rect(sw0, sh0, W0, H0, c)
            x, y, w, h = x * k, y * k, w * k, h * k
            sw, sh = max(2, int(round(w))), max(2, int(round(h)))
            chain += f",scale={sw}:{sh}:flags=bicubic,format=rgba"
            chain += crop_filter(c.get("crop"), sw, sh) + mask_filter(c.get("mask"), sw, sh, f"mk{idx}", fps)
            fxs = fx_filters(c.get("fx") or {}, c["opacity"], k)
            if fxs:
                chain += "," + fxs
            xs, ys = str(int(round(x))), str(int(round(y)))
        else:
            # Moving clip. The picture keeps one size the whole way (most filters can't follow a frame that
            # changes size), sits in a transparent full frame, and perspective moves its four corners each frame:
            # size, turn and position together, like the canvas transform in compose.js.
            T = src_at(f"(in-1)/{_f(fps)}-{_f(pre)}")
            _, _, bw, bh = fit_rect(sw0, sh0, W0, H0, {"scale": 1, "x": 0, "y": 0})
            bw, bh = bw * k, bh * k
            smax = max([kv[1] for kv in keys.get("scale", [])] or [c["scale"]])
            m = 2
            cw = max(2, min(W - 2 * m, int(round(bw * smax))))
            chh = max(2, min(H - 2 * m, int(round(bh * smax))))
            chain += f",scale={cw}:{chh}:flags=bicubic,format=rgba"
            chain += crop_filter(c.get("crop"), cw, chh) + mask_filter(c.get("mask"), cw, chh, f"mk{idx}", fps)
            fxs = fx_filters(c.get("fx") or {}, 1.0, k * cw / max(1.0, bw))
            if fxs:
                chain += "," + fxs
            label = f"op{idx}"
            if "opacity" in keys:
                s0 = (c["out"] + pre * v) if c.get("reverse") else (c["in"] - pre * v)
                step = -v if c.get("reverse") else v
                cmds = opacity_commands(keys["opacity"], s0, length + lead + tail + pre, fps, f"colorchannelmixer@{label}", step)
                chain += f",sendcmd=c='{cmds}',colorchannelmixer@{label}=aa={valueat(keys['opacity'], s0, 1):.4f}"
            elif c["opacity"] < 1:
                chain += f",colorchannelmixer=aa={c['opacity']:.4f}"
            chain += f",pad={W}:{H}:{m}:{m}:color=black@0"
            S = key_expr(keys["scale"], T) if "scale" in keys else _f(c["scale"])
            R = key_expr(keys["rotation"], T) if "rotation" in keys else _f(c.get("rotation", 0))
            X = key_expr(keys["x"], T) if "x" in keys else _f(c["x"])
            Y = key_expr(keys["y"], T) if "y" in keys else _f(c["y"])
            th = f"(({R})*PI/180)"
            sx = f"({bw:.4f}*({S})/{cw})"
            sy = f"({bh:.4f}*({S})/{chh})"
            cx = f"({W / 2:.4f}+({X})*{k:.6f})"
            cy = f"({H / 2:.4f}+({Y})*{k:.6f})"
            pts = []
            for u, w_ in ((-m, -m), (W - m, -m), (-m, H - m), (W - m, H - m)):
                dx = f"({u - cw / 2:.4f}*{sx})"
                dy = f"({w_ - chh / 2:.4f}*{sy})"
                pts.append((f"{cx}+cos({th})*{dx}-sin({th})*{dy}", f"{cy}+sin({th})*{dx}+cos({th})*{dy}"))
            corners = ":".join(f"x{i}='{px}':y{i}='{py}'" for i, (px, py) in enumerate(pts))
            chain += f",perspective={corners}:sense=destination:eval=frame:interpolation=cubic"
            xs, ys = "0", "0"
        if c["fadeIn"] > 0:
            chain += f",fade=t=in:st={_f(fade_shift)}:d={_f(min(c['fadeIn'], length))}:alpha=1"
        if c["fadeOut"] > 0:
            d = min(c["fadeOut"], length)
            chain += f",fade=t=out:st={_f(fade_shift + length - d)}:d={_f(d)}:alpha=1"
        return chain, xs, ys

    bg = p["settings"]["background"].lstrip("#")
    filters.append(f"color=c=0x{bg}:s={W}x{H}:r={_f(fps)}:d={_f(D)},format=yuv420p[base]")
    last = "base"
    n = 0
    if sound_only:
        runs = []                 # no pictures needed; sounds get their own inputs below
        filters.pop()
    for run in runs:
        if len(run) == 1:
            c = run[0][0]
            idx = add_input(c, files[c["mediaId"]]["kind"])
            input_of[c["id"]] = idx
            chain, xi, yi = clip_chain(c, idx)
            chain += f",setpts=PTS+{_f(c['start'])}/TB[v{n}]"
            filters.append(chain)
            ypos = yi
            if c["riseIn"] > 0 or c["sinkOut"] > 0:
                # titles that rise in or sink out: the same ease-out curve as animState() in text.js
                d_in = max(0.05, c["fadeIn"] or 0.4)
                d_out = max(0.05, c["fadeOut"] or 0.4)
                ps = [ypos]
                if c["riseIn"] > 0:
                    ps.append(f"{c['riseIn'] * k:.2f}*pow(1-min(1,max(0,(t-{_f(c['start'])})/{_f(d_in)})),3)")
                if c["sinkOut"] > 0:
                    ps.append(f"{c['sinkOut'] * k:.2f}*pow(1-min(1,max(0,({_f(clip_end(c))}-t)/{_f(d_out)})),3)")
                ypos = "'" + "+".join(ps) + "':eval=frame"
            on = f"enable='between(t,{_f(c['start'])},{_f(clip_end(c) - 1e-4)})'"
            if c.get("blend", "normal") != "normal" and not c.get("type"):
                # blend mode: the clip on its own transparent full frame, mixed with everything below by ffmpeg's
                # blend (lower layers first, as the canvas backdrop), then put back through the clip's own alpha
                b = f"b{n}"
                filters.append(f"color=c=black@0.0:s={W}x{H}:r={_f(fps)}:d={_f(D)},format=rgba[{b}t]")
                filters.append(f"[{b}t][v{n}]overlay=x={xi}:y={ypos}:format=auto:eof_action=pass,format=gbrap,split[{b}l1][{b}l2]")
                filters.append(f"[{b}l1]alphaextract[{b}al]")
                filters.append(f"[{b}l2]format=gbrp[{b}rgb]")
                filters.append(f"[{last}]format=gbrp,split[{b}u1][{b}u2]")
                filters.append(f"[{b}u1][{b}rgb]blend=all_mode={c['blend']}:{on}[{b}mx]")
                filters.append(f"[{b}mx][{b}al]alphamerge[{b}ma]")
                filters.append(f"[{b}u2][{b}ma]overlay=x=0:y=0:eof_action=pass:{on}[o{n}]")
            else:
                filters.append(f"[{last}][v{n}]overlay=x={xi}:y={ypos}:eof_action=pass:{on}[o{n}]")
            last = f"o{n}"
            n += 1
            continue
        # a run: every clip on its own transparent full frame, then xfade from one to the next
        run_start = run[0][0]["start"]
        names = []
        for j, (c, inc) in enumerate(run):
            pre = inc["dur"] / 2 if inc else 0.0
            nxt = run[j + 1][1] if j + 1 < len(run) else None
            post = nxt["dur"] / 2 if nxt else 0.0
            idx, lead, tail = add_extended_input(c, pre, post)
            extended.add(c["id"])
            chain, xi, yi = clip_chain(c, idx, lead, tail, fade_shift=pre, pre=pre, in_run=True)
            total = clip_len(c) + pre + post
            filters.append(chain + f"[r{n}_{j}c]")
            filters.append(f"color=c=black@0.0:s={W}x{H}:r={_f(fps)}:d={_f(total)},format=rgba[r{n}_{j}bg]")
            filters.append(f"[r{n}_{j}bg][r{n}_{j}c]overlay=x={xi}:y={yi}:format=auto:eof_action=pass,format=gbrap,"
                           f"setpts=PTS-STARTPTS,settb=AVTB[r{n}_{j}]")
            names.append(f"r{n}_{j}")
        cur = names[0]
        for j in range(1, len(run)):
            c, inc = run[j]
            off = (c["start"] - inc["dur"] / 2) - run_start
            out = f"r{n}x{j}"
            filters.append(f"[{cur}][{names[j]}]xfade=transition={inc['type']}:duration={_f(inc['dur'])}:offset={_f(off)}[{out}]")
            cur = out
        run_end = clip_end(run[-1][0])
        filters.append(f"[{cur}]setpts=PTS+{_f(run_start)}/TB[v{n}]")
        filters.append(f"[{last}][v{n}]overlay=x=0:y=0:eof_action=pass"
                       f":enable='between(t,{_f(run_start)},{_f(run_end - 1e-4)})'[o{n}]")
        last = f"o{n}"
        n += 1

    for c in sounds:
        if c["id"] not in input_of or c["id"] in extended:
            input_of[c["id"]] = add_input(c, files[c["mediaId"]]["kind"])
    if not sound_only:
        tail = f"[{last}]"
        if layout and not layout["same"]:
            if layout["dx"] >= 0 and layout["dy"] >= 0:
                tail += f"pad={layout['width']}:{layout['height']}:{layout['dx']}:{layout['dy']}:color=0x{bg},"
            else:
                tail += f"crop={layout['width']}:{layout['height']}:{-min(0, layout['dx'])}:{-min(0, layout['dy'])},"
                if layout["dx"] > 0 or layout["dy"] > 0:
                    tail += f"pad={layout['width']}:{layout['height']}:{max(0, layout['dx'])}:{max(0, layout['dy'])}:color=0x{bg},"
        if kind == "gif":
            gfps = _fnum(gif.get("fps", 12), 5, 25, 12)
            filters.append(tail + f"fps={_f(gfps)},split[g1][g2]")
            filters.append("[g1]palettegen=stats_mode=diff[gpal]")
            filters.append("[g2][gpal]paletteuse=dither=bayer:bayer_scale=4[vout]")
        else:
            filters.append(tail + "format=yuv420p[vout]")

    if sounds:
        labels = []
        for j, c in enumerate(sounds):
            ms = int(round(c["start"] * 1000))
            length = clip_len(c)
            vol = c["volume"] * tracks[c["trackId"]]["volume"]
            chain = (f"[{input_of[c['id']]}:a]asetpts=PTS-STARTPTS,aresample=48000,"
                     f"aformat=sample_fmts=fltp:channel_layouts=stereo")
            # background noise out first, as cleanBuffer() in export.js does before speed changes
            if c["clean"]["denoise"] > 0:
                chain += "," + denoise_filter(c["clean"]["denoise"], (noise_floors or {}).get(c["id"]))
            # backwards, then the speed (pitch kept with atempo, or like a tape), as shapeForSpeed() in export.js
            if c["reverse"]:
                chain += ",areverse"
            sp = speed_of(c)
            if abs(sp - 1) > 1e-9:
                if c["keepPitch"]:
                    chain += "".join(f",atempo={_f(st)}" for st in atempo_steps(sp))
                else:
                    chain += f",asetrate={_f(48000 * sp)},aresample=48000"
            if c["clean"]["eq"] != "none":
                chain += "," + eq_filters(c["clean"]["eq"])
            chain += f",volume={vol:.4f}"
            # same order as the browser mixer: volume, linear sound fades, then the dip under speech
            if c["audioFadeIn"] > 0:
                chain += f",afade=t=in:st=0:d={_f(min(c['audioFadeIn'], length))}:curve=tri"
            if c["audioFadeOut"] > 0:
                d = min(c["audioFadeOut"], length)
                chain += f",afade=t=out:st={_f(length - d)}:d={_f(d)}:curve=tri"
            if c["duckPoints"]:
                chain += f",asetnsamples=n=480:p=0,volume=eval=frame:volume='{gain_expr(c['duckPoints'])}'"
            filters.append(chain + f",adelay={ms}:all=1[a{j}]")
            labels.append(f"[a{j}]")
        target = LOUDNESS_TARGETS.get((loudness or {}).get("target") or p["settings"]["loudness"])
        gain = (loudness or {}).get("gain_db")
        lf = loudness_filter(target, gain if isinstance(gain, (int, float)) else None)
        lf = f"{lf}," if lf else ""
        if len(labels) == 1:
            filters.append(f"{labels[0]}{lf}apad[aout]")
        else:
            filters.append(f"{''.join(labels)}amix=inputs={len(labels)}:duration=longest:normalize=0,{lf}apad[aout]")
    elif kind != "gif":
        args.extend(["-f", "lavfi", "-t", _f(D), "-i", "anullsrc=r=48000:cl=stereo"])
        filters.append(f"[{n_inputs}:a]anull[aout]")
        n_inputs += 1

    graph = ";".join(filters)
    args.extend(["-filter_complex", graph])
    if kind == "gif":
        args.extend(["-map", "[vout]", "-loop", "0", "-t", _f(D), "-f", "gif"])
    elif sound_only:
        codec = {"m4a": ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-f", "mp4"],
                 "mp3": ["-c:a", "libmp3lame", "-q:a", "2", "-f", "mp3"], "wav": ["-c:a", "pcm_s16le", "-f", "wav"]}[kind]
        args.extend(["-map", "[aout]", "-ar", "48000", "-t", _f(D), *codec])
    else:
        args.extend(["-map", "[vout]", "-map", "[aout]",
                     "-c:v", "libx264", "-preset", preset, "-crf", str(CRF.get(quality, 21)), "-pix_fmt", "yuv420p",
                     "-r", _f(fps), "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-t", _f(D),
                     "-movflags", "+faststart"])
    if threads:
        args.extend(["-threads", str(threads)])
    args.extend(["-progress", "pipe:1", "-nostats", out_path])
    ow, oh = (layout["width"], layout["height"]) if layout else (W, H)
    ext, mime = KINDS[kind]
    return RenderPlan(argv=args, duration=D, width=ow, height=oh, inputs=n_inputs, filter=graph,
                      layers=[c["id"] for c in layers], ext=ext, mime=mime)


def _f(x: float) -> str:
    s = f"{float(x):.6f}".rstrip("0").rstrip(".")
    return s or "0"


def parse_progress(line: str, duration: float) -> float | None:
    """ffmpeg -progress lines: out_time_us=12345678 (also out_time_ms, which is in microseconds too)."""
    line = line.strip()
    for key in ("out_time_us=", "out_time_ms="):
        if line.startswith(key):
            try:
                us = int(line[len(key):])
            except ValueError:
                return None
            return max(0.0, min(1.0, us / 1e6 / duration)) if duration > 0 else None
    return None
