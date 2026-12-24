"""Filter-graph builder and probe parsing: no ffmpeg needed."""
import pytest

from app.media import ProbeError, parse_probe
from app.render import ProjectError, build_command, check_project, fit_rect, output_size, parse_progress


def project(**over):
    p = {
        "settings": {"width": 1920, "height": 1080, "fps": 30, "background": "#112233"},
        "media": {
            "v": {"id": "v", "kind": "video", "width": 1280, "height": 720, "hasAudio": True},
            "i": {"id": "i", "kind": "image", "width": 1000, "height": 1000},
            "a": {"id": "a", "kind": "audio"},
        },
        "tracks": [
            {"id": "V2", "kind": "video"}, {"id": "V1", "kind": "video"},
            {"id": "A1", "kind": "audio"},
        ],
        "clips": [
            {"id": "c1", "trackId": "V1", "mediaId": "v", "start": 0, "in": 2, "out": 7, "x": 0, "y": 0, "scale": 1, "opacity": 1, "volume": 1},
            {"id": "c2", "trackId": "V2", "mediaId": "i", "start": 1, "in": 0, "out": 3, "x": 100, "y": -50, "scale": 0.5, "opacity": 0.5, "volume": 1},
            {"id": "c3", "trackId": "A1", "mediaId": "a", "start": 2, "in": 0, "out": 4, "x": 0, "y": 0, "scale": 1, "opacity": 1, "volume": 0.8},
        ],
    }
    p.update(over)
    return p


FILES = {
    "v": {"path": "/m/v.mp4", "kind": "video", "width": 1280, "height": 720, "has_audio": True},
    "i": {"path": "/m/i.png", "kind": "image", "width": 1000, "height": 1000, "has_audio": False},
    "a": {"path": "/m/a.mp3", "kind": "audio", "width": 0, "height": 0, "has_audio": True},
}


def test_fit_rect_matches_browser_rule():
    # 1000x1000 into 1920x1080 contain -> 1080x1080, half size 540, centred, moved by (100, -50)
    x, y, w, h = fit_rect(1000, 1000, 1920, 1080, {"scale": 0.5, "x": 100, "y": -50})
    assert (w, h) == (540, 540)
    assert (x, y) == ((1920 - 540) / 2 + 100, (1080 - 540) / 2 - 50)
    # same shape fills exactly
    assert fit_rect(1280, 720, 1920, 1080, {}) == (0, 0, 1920, 1080)


def test_output_size_keeps_shape_and_even():
    assert output_size({"width": 1920, "height": 1080}, 720) == (1280, 720)
    assert output_size({"width": 1080, "height": 1920}, 1080) == (608, 1080)   # 607.5 -> even
    assert output_size({"width": 1920, "height": 1080}, None) == (1920, 1080)


def test_command_layers_inputs_and_audio():
    plan = build_command(project(), FILES, "/tmp/out.mp4")
    a = plan.argv
    assert plan.duration == 6            # image ends at 4, audio at 6, video at 5
    assert plan.layers == ["c1", "c2"]   # bottom track first, so the image is drawn on top
    # video input is seeked to its in point with its length
    i = a.index("/m/v.mp4")
    assert a[i - 5:i] == ["-ss", "2", "-t", "5", "-i"]
    # pictures loop at the project frame rate
    j = a.index("/m/i.png")
    assert a[j - 7:j] == ["-loop", "1", "-framerate", "30", "-t", "3", "-i"]
    g = plan.filter
    assert "color=c=0x112233:s=1920x1080" in g
    assert "scale=540:540" in g and "colorchannelmixer=aa=0.5000" in g
    assert "overlay=x=790:y=220" in g                 # (1920-540)/2+100, (1080-540)/2-50
    assert "adelay=2000:all=1" in g and "volume=0.8000" in g
    assert "amix=inputs=2" in g                       # video sound + music
    assert a[-1] == "/tmp/out.mp4" and "-progress" in a


def test_hidden_and_muted_tracks():
    p = project()
    p["tracks"][0]["hidden"] = True   # V2: the picture
    p["tracks"][2]["muted"] = True    # A1: the music
    plan = build_command(p, FILES, "/o.mp4")
    assert plan.layers == ["c1"]
    assert "amix" not in plan.filter and "[a0]apad[aout]" in plan.filter


def test_silent_project_gets_silent_track():
    p = project(clips=[project()["clips"][1]])
    plan = build_command(p, FILES, "/o.mp4")
    assert "anullsrc" in " ".join(plan.argv)


def test_scaled_output_moves_positions_too():
    plan = build_command(project(), FILES, "/o.mp4", max_height=540)   # half size
    assert plan.width == 960 and plan.height == 540
    assert "scale=270:270" in plan.filter and "overlay=x=395:y=110" in plan.filter


@pytest.mark.parametrize("bad, msg", [
    ({"settings": {"width": 5, "height": 5, "fps": 30}}, "Frame size"),
    ({"settings": {"width": 640, "height": 360, "fps": 0}}, "Frame rate"),
    ({"clips": []}, "empty"),
])
def test_bad_projects(bad, msg):
    with pytest.raises(ProjectError, match=msg):
        check_project(project(**bad))


def test_clip_on_wrong_track_and_bad_numbers():
    p = project()
    p["clips"][2]["trackId"] = "V1"
    with pytest.raises(ProjectError, match="wrong kind"):
        check_project(p)
    p = project()
    p["clips"][0]["scale"] = float("nan")
    with pytest.raises(ProjectError, match="bad scale"):
        check_project(p)


def test_missing_upload_is_refused():
    files = dict(FILES)
    files.pop("a")
    with pytest.raises(ProjectError, match="not been uploaded"):
        build_command(project(), files, "/o.mp4")


def test_parse_progress():
    assert parse_progress("out_time_us=3000000", 6) == 0.5
    assert parse_progress("out_time_ms=9000000", 6) == 1.0
    assert parse_progress("frame=12", 6) is None


def test_parse_probe_video_rotation_and_kinds():
    vid = {"format": {"duration": "12.5", "format_name": "mov,mp4"},
           "streams": [{"codec_type": "video", "width": 1920, "height": 1080, "side_data_list": [{"rotation": -90}]},
                       {"codec_type": "audio"}]}
    info = parse_probe(vid, "phone.mov")
    assert info == {"kind": "video", "width": 1080, "height": 1920, "duration": 12.5, "has_audio": True}
    img = {"format": {"format_name": "png_pipe"}, "streams": [{"codec_type": "video", "width": 800, "height": 600}]}
    assert parse_probe(img, "logo.png")["kind"] == "image"
    mp3 = {"format": {"duration": "3.2", "format_name": "mp3"},
           "streams": [{"codec_type": "audio"}, {"codec_type": "video", "disposition": {"attached_pic": 1}}]}
    assert parse_probe(mp3, "song.mp3")["kind"] == "audio"
    with pytest.raises(ProbeError):
        parse_probe({"streams": []}, "x.bin")
