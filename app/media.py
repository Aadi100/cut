"""Uploaded media: reading file details with ffprobe."""
from __future__ import annotations

import json
import subprocess

VIDEO_EXT = {"mp4", "m4v", "mov", "webm", "mkv", "avi", "3gp", "ogv", "mts", "m2ts", "ts", "wmv", "flv"}
AUDIO_EXT = {"mp3", "wav", "m4a", "aac", "ogg", "oga", "opus", "flac", "weba", "wma"}
IMAGE_EXT = {"png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "tif", "tiff"}


class ProbeError(Exception):
    pass


def ext_of(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def run_ffprobe(ffprobe: str, path: str) -> dict:
    try:
        out = subprocess.run([ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
                             capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ProbeError(f"Could not read the file ({e})") from e
    if out.returncode != 0:
        raise ProbeError("This file could not be read. It may be damaged or not a media file.")
    return json.loads(out.stdout or "{}")


def _rotation(stream: dict) -> int:
    rot = 0
    try:
        rot = int(float(stream.get("tags", {}).get("rotate", 0)))
    except (TypeError, ValueError):
        pass
    for sd in stream.get("side_data_list", []) or []:
        if "rotation" in sd:
            try:
                rot = int(float(sd["rotation"]))
            except (TypeError, ValueError):
                pass
    return rot % 360


def parse_probe(data: dict, name: str) -> dict:
    """Turn ffprobe JSON into what the editor needs. Width/height are as displayed (rotation applied)."""
    streams = data.get("streams", []) or []
    fmt = data.get("format", {}) or {}
    v = next((s for s in streams if s.get("codec_type") == "video"
              and not (s.get("disposition") or {}).get("attached_pic")), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    ext = ext_of(name)
    fmt_name = fmt.get("format_name", "")
    is_still = v is not None and (ext in IMAGE_EXT or "image2" in fmt_name or fmt_name.endswith("_pipe"))
    if is_still:
        kind = "image"
    elif v is not None:
        kind = "video"
    elif a is not None:
        kind = "audio"
    else:
        raise ProbeError("No picture or sound found in this file")
    width = height = 0
    if v is not None:
        width, height = int(v.get("width") or 0), int(v.get("height") or 0)
        if _rotation(v) in (90, 270):
            width, height = height, width
    duration = None
    if kind != "image":
        for src in (fmt.get("duration"), (v or {}).get("duration"), (a or {}).get("duration")):
            try:
                if src is not None and float(src) > 0:
                    duration = float(src)
                    break
            except (TypeError, ValueError):
                continue
        if not duration:
            raise ProbeError("Could not read the length of this file")
    return {"kind": kind, "width": width, "height": height, "duration": duration,
            "has_audio": kind == "audio" or (kind == "video" and a is not None)}
