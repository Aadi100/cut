"""Podcast camera switching renders right on the server: hidden camera pieces (opacity 0) let the camera below
show through, and their sound still plays. Skipped when ffmpeg is not installed."""
import shutil
import subprocess

import pytest

from tests.test_effects_real import FF, FP, W, H, pixel, close, render

pytestmark = pytest.mark.skipif(not (FF and FP), reason="ffmpeg not installed")


def cam(tmp_path, name, color, freq):
    out = tmp_path / f"{name}.mp4"
    subprocess.run([FF, "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c={color}:s={W}x{H}:r=30:d=6",
                    "-f", "lavfi", "-i", f"sine=frequency={freq}:sample_rate=48000:duration=6",
                    "-c:v", "libx264", "-pix_fmt", "yuv444p", "-crf", "1", "-c:a", "aac", "-shortest", str(out)], check=True)
    return out


def piece(cid, track, mid, start, end, opacity):
    return {"id": cid, "trackId": track, "mediaId": mid, "start": start, "in": start, "out": end, "x": 0, "y": 0,
            "scale": 1, "opacity": opacity, "volume": 1}


def test_hidden_camera_pieces_show_the_camera_below_and_keep_their_sound(tmp_path):
    a = cam(tmp_path, "host", "red", 440)
    b = cam(tmp_path, "guest", "blue", 880)
    project = {"settings": {"width": W, "height": H, "fps": 30, "background": "#000000"},
               "media": {"A": {"kind": "video", "hasAudio": True}, "B": {"kind": "video", "hasAudio": True}},
               "tracks": [{"id": "V2", "kind": "video"}, {"id": "V1", "kind": "video"}, {"id": "A1", "kind": "audio"}],
               # host on the lower track all along; guest above, shown only from 2 to 4 s
               "clips": [piece("a1", "V1", "A", 0, 6, 1),
                         piece("b1", "V2", "B", 0, 2, 0), piece("b2", "V2", "B", 2, 4, 1), piece("b3", "V2", "B", 4, 6, 0)]}
    out, plan = render(tmp_path, project, {"A": a, "B": b})
    assert close(pixel(out, 1.0, W // 2, H // 2), (255, 0, 0)), "host shows while the guest piece is hidden"
    assert close(pixel(out, 3.0, W // 2, H // 2), (0, 0, 255)), "guest shows when on screen"
    assert close(pixel(out, 5.0, W // 2, H // 2), (255, 0, 0))
    # both voices are in the mix the whole time: check for both tones near the start, while the guest is hidden
    pcm = subprocess.run([FF, "-v", "error", "-ss", "0.5", "-t", "1", "-i", str(out), "-ac", "1", "-ar", "8000",
                          "-f", "s16le", "-"], capture_output=True, check=True).stdout
    import array
    import math
    s = array.array("h", pcm)
    def power(freq):
        re = sum(v * math.cos(2 * math.pi * freq * i / 8000) for i, v in enumerate(s))
        im = sum(v * math.sin(2 * math.pi * freq * i / 8000) for i, v in enumerate(s))
        return math.hypot(re, im) / len(s)
    assert power(440) > 300 and power(880) > 300, (power(440), power(880), power(1500))
    assert power(1500) < power(880) / 10
