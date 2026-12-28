"""The web app's pages: every route answers, the 404 page works, and developer files are not served."""
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import PAGES, WEB, create_app
from app.plans import PLANS
from app.service import Service


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("RCUT_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RCUT_ENV_FILE", str(tmp_path / "none.env"))
    monkeypatch.setenv("RCUT_OPEN_SERVER", "0")
    svc = Service(Settings(), runner=lambda *a: None, autostart=False)
    return TestClient(create_app(svc))


TITLES = {
    "/": "Tell it what to cut",
    "/signin": "Sign in",
    "/signup": "Sign in",           # same file; the script switches the wording
    "/app": "Your projects",
    "/app/editor": "ask-slot",
    "/app/settings": "Default export settings",
    "/app/ai": "tool-groups",
    "/help": "Keyboard shortcuts",
}


@pytest.mark.parametrize("route", sorted(PAGES))
def test_every_page_route_returns_html(client, route):
    r = client.get(route)
    assert r.status_code == 200, route
    assert r.headers["content-type"].startswith("text/html")
    assert TITLES[route] in r.text


def test_all_routes_are_covered_by_this_test():
    assert set(PAGES) == set(TITLES)


def test_trailing_slash_still_finds_the_page(client):
    assert client.get("/app/").status_code == 200
    assert client.get("/help/").status_code == 200


def test_missing_page_gets_the_friendly_404(client):
    r = client.get("/no-such-page", headers={"accept": "text/html"})
    assert r.status_code == 404
    assert "cut from the timeline" in r.text


def test_missing_api_path_stays_json(client):
    r = client.get("/api/nope", headers={"accept": "text/html"})
    assert r.status_code == 404
    assert r.headers["content-type"].startswith("application/json")


def test_api_routes_are_unchanged(client):
    info = client.get("/api/info").json()
    assert info["name"] == "Radixyn Cut" and "ai" in info and "open" in info
    assert client.get("/api/projects").status_code == 401       # needs sign-in
    assert client.get("/api/me").status_code == 401
    assert client.get("/healthz").json() == {"ok": True}


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_api_docs_are_not_public(client, path):
    assert client.get(path).status_code == 404


@pytest.mark.parametrize("path", ["/package.json", "/package-lock.json", "/tests/site.test.mjs", "/tests/browser.mjs", "/node_modules/jsdom/package.json"])
def test_developer_files_are_not_served(client, path):
    assert client.get(path).status_code == 404


@pytest.mark.parametrize("path", ["/css/base.css", "/css/site.css", "/styles.css", "/js/app.js", "/js/site/dashboard.js", "/icon.svg", "/fonts/fonts.css"])
def test_assets_are_served(client, path):
    assert client.get(path).status_code == 200


def test_home_prices_match_the_plans(client):
    html = client.get("/").text
    for name in ("free", "pro", "max"):
        plan = PLANS[name]
        assert f">{plan['title']}</h3>" in html
        assert f'class="price">${plan["price_usd"]}<' in html
        assert f"<b>{plan['render_minutes']:,}</b> server render minutes" in html
        assert f"<b>{plan['caption_minutes']:,}</b> caption minutes" in html


def test_home_has_the_two_calls_to_action(client):
    html = client.get("/").text
    assert 'href="/signup">Start editing' in html
    assert 'href="/signin">Sign in' in html


def test_editor_has_the_ai_button_and_a_way_back(client):
    html = client.get("/app/editor").text
    assert 'id="btn-ai"' in html and 'id="ask-slot"' in html
    assert 'id="btn-dashboard" class="menu-link" href="/app"' in html


def test_no_page_loads_anything_from_another_site():
    """No CDNs: every script, style, font and image comes from this server."""
    for html in Path(WEB).glob("*.html"):
        text = html.read_text(encoding="utf-8")
        for url in re.findall(r'(?:src|href)="(https?://[^"]+)"', text):
            pytest.fail(f"{html.name} loads {url}")
