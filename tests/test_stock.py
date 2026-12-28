"""Stock footage from Pexels, against a fake Pexels (no key or network needed)."""
import httpx

from app.stock import Stock, _pick_file
from tests.test_api import env  # noqa: F401 - pytest fixture

FILES = [
    {"id": 1, "file_type": "video/mp4", "width": 3840, "height": 2160, "link": "https://videos.pexels.com/v/7/uhd.mp4"},
    {"id": 2, "file_type": "video/mp4", "width": 1920, "height": 1080, "link": "https://videos.pexels.com/v/7/hd.mp4"},
    {"id": 3, "file_type": "video/mp4", "width": 640, "height": 360, "link": "https://videos.pexels.com/v/7/sd.mp4"},
]
VIDEO = {"id": 7, "duration": 12, "image": "https://images.pexels.com/7.jpg", "url": "https://www.pexels.com/video/7/",
         "user": {"name": "Sana K"}, "video_files": FILES}


def fake(seen, link_override=None):
    def handler(req: httpx.Request):
        seen.append((req.url.host, req.url.path, dict(req.url.params), req.headers.get("authorization")))
        if req.url.path == "/videos/search":
            return httpx.Response(200, json={"videos": [VIDEO, {"id": 8, "video_files": []}]})
        if req.url.path == "/videos/videos/7":
            v = dict(VIDEO)
            if link_override:
                v["video_files"] = [{**FILES[1], "link": link_override}]
            return httpx.Response(200, json=v)
        if req.url.path == "/videos/videos/9":
            return httpx.Response(404)
        if req.url.host == "images.pexels.com":
            return httpx.Response(200, content=b"\xff\xd8jpeg", headers={"content-type": "image/jpeg"})
        if req.url.host == "videos.pexels.com":
            return httpx.Response(200, content=b"\x00\x00\x00\x18ftypmp42" + b"x" * 5000)
        return httpx.Response(500)
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_picks_the_sharpest_file_up_to_1080():
    assert _pick_file(FILES)["id"] == 2
    assert _pick_file([FILES[0]])["id"] == 1          # only 4K: take it
    assert _pick_file([{"file_type": "video/webm", "width": 1, "height": 1, "link": "x"}]) is None


def test_search_and_fetch_through_the_server(env, tmp_path):  # noqa: F811
    make, _ = env
    svc, c = make(open_server=True)
    assert c.get("/api/info").json()["stock"] is False
    r = c.get("/api/stock/videos", params={"q": "city"})
    assert r.status_code == 503 and "PEXELS_API_KEY" in r.json()["error"]
    seen = []
    svc.stock = Stock("pk_test", tmp_path / "stock", client=fake(seen))
    assert c.get("/api/info").json()["stock"] is True
    r = c.get("/api/stock/videos", params={"q": "  city   at night ", "orientation": "portrait"})
    assert r.status_code == 200
    vids = r.json()["videos"]
    assert vids == [{"id": 7, "duration": 12.0, "width": 1920, "height": 1080, "thumb": "https://images.pexels.com/7.jpg",
                     "by": "Sana K", "page": "https://www.pexels.com/video/7/"}]
    host, path, params, auth = seen[0]
    assert (host, path, auth) == ("api.pexels.com", "/videos/search", "pk_test")
    assert params["query"] == "city at night" and params["orientation"] == "portrait"
    f = c.get("/api/stock/videos/7/file")
    assert f.status_code == 200 and f.content.startswith(b"\x00\x00\x00\x18ftyp")
    assert f.headers["x-credit"] == "Video by Sana K on Pexels"
    assert seen[-1][1] == "/v/7/hd.mp4"
    n = len(seen)
    assert c.get("/api/stock/videos/7/file").status_code == 200
    assert not any(s[0] == "videos.pexels.com" for s in seen[n:]), "second time comes from the cache"
    assert c.get("/api/stock/videos/9/file").status_code == 404
    t = c.get("/api/stock/thumb", params={"u": "https://images.pexels.com/7.jpg"})
    assert t.status_code == 200 and t.content == b"\xff\xd8jpeg" and t.headers["content-type"] == "image/jpeg"
    assert c.get("/api/stock/thumb", params={"u": "https://evil.example.com/x.jpg"}).status_code == 400
    assert c.get("/api/stock/thumb", params={"u": "http://images.pexels.com/7.jpg"}).status_code == 400
    assert c.get("/api/stock/videos", params={"q": " "}).status_code == 400


def test_refuses_files_that_are_not_on_pexels(tmp_path):
    st = Stock("k", tmp_path, client=fake([], link_override="https://evil.example.com/x.mp4"))
    try:
        st.file(1, 7)
        raise AssertionError("should refuse")
    except Exception as e:  # noqa: BLE001
        assert "isn't on Pexels" in str(e)
    assert not list(tmp_path.glob("*.mp4"))


def test_searches_are_limited_per_hour(tmp_path):
    st = Stock("k", tmp_path, client=fake([]), per_hour=2)
    st.search(1, "a"); st.search(1, "b")
    try:
        st.search(1, "c")
        raise AssertionError("should be limited")
    except Exception as e:  # noqa: BLE001
        assert getattr(e, "status", 0) == 429
    st.search(2, "c")                                   # someone else is fine
