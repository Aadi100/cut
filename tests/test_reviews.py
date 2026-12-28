"""Review links: share a finished video, collect comments by time, pull them back into the editor."""
from tests.test_api import env, signup  # noqa: F401 - pytest fixture


def _make(c, name="cut.mp4", data=b"\x00\x00\x00\x18ftypmp42" + b"v" * 4000):
    return c.post("/api/reviews", files={"file": (name, data, "video/mp4")}, data={"project_id": "prj_1", "title": "Trip to Hunza"})


def test_review_link_round_trip(env):  # noqa: F811
    make, _ = env
    svc, c = make(open_server=True)
    r = _make(c)
    assert r.status_code == 200, r.text
    rv = r.json()
    tok = rv["token"]
    assert rv["url"] == f"/r/{tok}" and rv["title"] == "Trip to Hunza" and rv["kind"] == "video"
    assert len(tok) >= 20
    # the public page and its data, with no account
    page = c.get(f"/r/{tok}")
    assert page.status_code == 200 and "rv-form" in page.text
    assert page.headers["x-robots-tag"] == "noindex"
    pub = c.get(f"/api/review/{tok}").json()
    assert pub["comments"] == [] and pub["title"] == "Trip to Hunza"
    m = c.get(f"/api/review/{tok}/media")
    assert m.status_code == 200 and m.headers["content-type"] == "video/mp4" and m.content.startswith(b"\x00\x00\x00\x18ftyp")
    # comments by time; text is kept as plain text
    a = c.post(f"/api/review/{tok}/comments", json={"t": 12.345, "name": "Sana", "text": "Cut this <b>pause</b>"})
    assert a.status_code == 200
    assert a.json()["t"] == 12.35 and a.json()["text"] == "Cut this <b>pause</b>"
    c.post(f"/api/review/{tok}/comments", json={"t": -5, "name": "", "text": "Louder music here"})
    assert c.post(f"/api/review/{tok}/comments", json={"t": 3, "text": "   "}).status_code == 400
    got = c.get(f"/api/review/{tok}").json()["comments"]
    assert [(x["t"], x["name"]) for x in got] == [(12.35, "Sana"), (0.0, "Viewer")]
    # the owner sees them per project
    mine = c.get("/api/projects/prj_1/reviews").json()["reviews"]
    assert len(mine) == 1 and len(mine[0]["comments"]) == 2
    assert c.get("/api/projects/other/reviews").json()["reviews"] == []
    # wrong or ended links
    assert c.get("/api/review/not-a-real-token-at-all").status_code == 404
    assert c.get("/api/review/x").status_code == 404
    svc.db.update("reviews", {"id": tok}, set={"expires": 1})
    assert c.get(f"/api/review/{tok}").status_code == 404
    assert c.post(f"/api/review/{tok}/comments", json={"t": 1, "text": "late"}).status_code == 404
    gone = svc.cleanup()
    assert gone is not None
    assert svc.db.count("reviews", {"id": tok}) == 0 and svc.db.count("review_comments", {"review_id": tok}) == 0


def test_review_links_need_an_account_and_take_media_only(env):  # noqa: F811
    make, _ = env
    svc, c = make(open_server=False)
    assert _make(c).status_code == 401
    signup(c)
    assert _make(c, "notes.txt", b"hello").status_code == 400
    r = _make(c)
    assert r.status_code == 200
    tok = r.json()["token"]
    other = make(open_server=False)[1]
    signup(other, "someone@example.com")
    assert other.get("/api/projects/prj_1/reviews").json()["reviews"] == [], "only the owner lists them"
    assert other.delete(f"/api/reviews/{tok}").status_code == 404
    assert c.delete(f"/api/reviews/{tok}").status_code == 200
    assert c.get(f"/api/review/{tok}").status_code == 404


def test_comments_are_rate_limited(env):  # noqa: F811
    make, _ = env
    svc, c = make(open_server=True)
    tok = _make(c).json()["token"]
    for i in range(60):
        assert c.post(f"/api/review/{tok}/comments", json={"t": i, "text": f"note {i}"}).status_code == 200
    assert c.post(f"/api/review/{tok}/comments", json={"t": 1, "text": "one more"}).status_code == 429
