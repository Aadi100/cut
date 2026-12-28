"""HTTP API and the editor web app. Run: uvicorn app.main:app --host 127.0.0.1 --port 8020"""
from __future__ import annotations

import mimetypes
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Body, Depends, FastAPI, File, Form, Header, Query, Request, Response, UploadFile
from fastapi.exception_handlers import http_exception_handler
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import __version__
from .accounts import AuthError, LimitError
from .plans import limits
from .service import LOCAL_USER, Service, UserError

WEB = Path(__file__).resolve().parent.parent / "web"
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("application/wasm", ".wasm")

# Pages of the web app: one HTML file each, all sharing css/base.css. These win over the static mount.
PAGES = {
    "/": "index.html",                 # home (landing)
    "/signin": "auth.html",
    "/signup": "auth.html",
    "/app": "dashboard.html",
    "/app/editor": "editor.html",
    "/app/settings": "settings.html",
    "/app/ai": "aitools.html",
    "/help": "help.html",
}
# Files in web/ that are for developers only and must never be served to visitors.
_PRIVATE_DIRS = {"tests", "node_modules"}
_PRIVATE_FILES = {"package.json", "package-lock.json"}


class PublicFiles(StaticFiles):
    """web/ without its tests, package files and node_modules."""

    async def get_response(self, path: str, scope):
        parts = [x for x in path.replace("\\", "/").split("/") if x]
        if (parts and parts[0] in _PRIVATE_DIRS) or (parts and parts[-1] in _PRIVATE_FILES):
            raise StarletteHTTPException(404)
        if parts and parts[0] == "api":       # an unknown API path is a JSON 404, never the HTML page
            raise StarletteHTTPException(404)
        return await super().get_response(path, scope)


def create_app(svc: Service | None = None) -> FastAPI:
    state = {"svc": svc}

    @asynccontextmanager
    async def lifespan(_app):
        if state["svc"] is None:
            state["svc"] = Service()
        yield
        state["svc"].stop()

    app = FastAPI(title="Radixyn Cut API", version=__version__, lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url=None,   # no public API docs
                  description="Media uploads, saved projects and server renders for the Radixyn Cut video editor. "
                              "Editing and browser exports need none of this.")

    def S() -> Service:
        if state["svc"] is None:
            state["svc"] = Service()
        return state["svc"]

    @app.exception_handler(UserError)
    async def _user_error(_, e: UserError):
        return JSONResponse({"error": e.user_message}, status_code=e.status)

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(request: Request, e: StarletteHTTPException):
        # a missing page gets the friendly 404 page; API and file requests keep the plain JSON answer
        if (e.status_code == 404 and not request.url.path.startswith("/api/")
                and "text/html" in request.headers.get("accept", "")):
            return FileResponse(WEB / "404.html", status_code=404)
        return await http_exception_handler(request, e)

    @app.exception_handler(AuthError)
    async def _auth_error(_, e: AuthError):
        return JSONResponse({"error": str(e)}, status_code=401)

    @app.exception_handler(LimitError)
    async def _limit_error(_, e: LimitError):
        return JSONResponse({"error": str(e)}, status_code=402)

    def user(request: Request, authorization: str = Header(default="")) -> dict:
        if S().s.open_server:
            return LOCAL_USER
        tok = authorization[7:].strip() if authorization.lower().startswith("bearer ") else ""
        tok = tok or request.cookies.get("rdx_token", "")
        if not tok:
            raise AuthError("Please sign in")
        if tok.startswith("rdx_"):
            u = S().acc.user_for_key(tok)
            if not limits(u["effective_plan"])["api"]:
                raise UserError("API access is part of the Pro and Max plans", 402)
            return u
        return S().acc.read_token(tok)

    def _set_cookie(resp: Response, token: str):
        s = S().s
        resp.set_cookie("rdx_token", token, max_age=30 * 86400, httponly=True, samesite="lax",
                        secure=s.public_url.startswith("https"), domain=s.cookie_domain or None)

    # ---- info and accounts ------------------------------------------------------------------
    @app.get("/api/info")
    def info():
        s = S().s
        return {"name": "Radixyn Cut", "version": __version__, "render": s.render_enabled, "open": s.open_server,
                "signup": s.allow_signup and not s.open_server, "max_upload_mb": s.max_upload_mb,
                "captions": S().asr is not None, "ai": S().planner.ready, "stock": S().stock.ready}

    signups: dict[str, list[float]] = {}

    @app.post("/api/auth/signup")
    def signup(request: Request, response: Response, email: str = Body(...), password: str = Body(...),
               name: str = Body("")):
        if not S().s.allow_signup:
            raise UserError("New sign-ups are closed for now", 403)
        ip = (request.headers.get("x-forwarded-for", "").split(",")[0].strip()
              or (request.client.host if request.client else "?"))
        recent = [t for t in signups.get(ip, []) if t > time.time() - 86400]
        if len(recent) >= S().s.signups_per_ip_day:
            raise UserError("Too many new accounts from this network today. Try again tomorrow.", 429)
        u = S().acc.signup(email, password, name)
        signups[ip] = recent + [time.time()]
        tok = S().acc.make_token(u["id"])
        _set_cookie(response, tok)
        return {"user": u, "token": tok}

    @app.post("/api/auth/login")
    def login(response: Response, email: str = Body(...), password: str = Body(...)):
        u = S().acc.login(email, password)
        tok = S().acc.make_token(u["id"])
        _set_cookie(response, tok)
        return {"user": u, "token": tok}

    @app.post("/api/auth/logout")
    def logout(response: Response):
        response.delete_cookie("rdx_token", domain=S().s.cookie_domain or None)
        return {"ok": True}

    @app.get("/api/me")
    def me(u: dict = Depends(user)):
        return {"user": u, "plan": limits(u["effective_plan"]), "usage": S().usage_summary(u)}

    # ---- media -------------------------------------------------------------------------------
    @app.post("/api/media")
    def upload(file: UploadFile = File(...), u: dict = Depends(user)):
        return S().save_media(u, file.filename or "file", file.file)

    @app.get("/api/media/{mid}")
    def media_info(mid: str, u: dict = Depends(user)):
        return S()._media_out(S().media(u, mid))

    @app.get("/api/media/{mid}/file")
    def media_file(mid: str, u: dict = Depends(user)):
        m = S().media(u, mid)
        return FileResponse(m["path"], filename=m["name"])

    @app.post("/api/media/{mid}/proxy")
    def proxy_start(mid: str, u: dict = Depends(user)):
        return S().start_proxy(u, mid)

    @app.get("/api/media/{mid}/proxy")
    def proxy_status(mid: str, u: dict = Depends(user)):
        return S().proxy(u, mid)

    @app.get("/api/media/{mid}/proxy/file")
    def proxy_file(mid: str, u: dict = Depends(user)):
        return FileResponse(S().proxy_file(u, mid), media_type="video/mp4", filename=f"{mid}-editing-copy.mp4")

    @app.delete("/api/media/{mid}")
    def media_delete(mid: str, u: dict = Depends(user)):
        S().delete_media(u, mid)
        return {"ok": True}

    # ---- projects ----------------------------------------------------------------------------
    @app.get("/api/projects")
    def projects(u: dict = Depends(user)):
        return S().list_projects(u)

    @app.get("/api/projects/{pid}")
    def project_get(pid: str, u: dict = Depends(user)):
        return S().load_project(u, pid)

    @app.put("/api/projects/{pid}")
    def project_put(pid: str, project: dict = Body(...), rev: int | None = Body(None), thumb: str | None = Body(None),
                    force: bool = Body(False), u: dict = Depends(user)):
        return S().save_project(u, pid, project, rev=rev, thumb=thumb, force=force)

    @app.get("/api/projects/{pid}/versions")
    def project_versions(pid: str, u: dict = Depends(user)):
        return S().project_versions(u, pid)

    @app.get("/api/projects/{pid}/versions/{rev}")
    def project_version(pid: str, rev: int, u: dict = Depends(user)):
        return S().project_version(u, pid, rev)

    @app.delete("/api/projects/{pid}")
    def project_delete(pid: str, u: dict = Depends(user)):
        S().delete_project(u, pid)
        return {"ok": True}

    # ---- renders -----------------------------------------------------------------------------
    @app.post("/api/renders")
    def render_start(project: dict = Body(...), media: dict = Body(...), quality: str = Body("high"),
                     max_height: int | None = Body(None), frame: dict | None = Body(None), kind: str = Body("video"),
                     format: str | None = Body(None), gif: dict | None = Body(None), loudness: dict | None = Body(None),
                     u: dict = Depends(user)):
        return S().start_render(u, project, media, quality, max_height, frame=frame, kind=kind,
                                audio_format=format, gif=gif, loudness=loudness)

    @app.get("/api/renders/{rid}")
    def render_status(rid: str, u: dict = Depends(user)):
        return S().render(u, rid)

    @app.post("/api/renders/{rid}/cancel")
    def render_cancel(rid: str, u: dict = Depends(user)):
        S().cancel_render(u, rid)
        return {"ok": True}

    @app.get("/api/renders/{rid}/file")
    def render_file(rid: str, u: dict = Depends(user)):
        path, mime, name = S().render_download(u, rid)
        return FileResponse(path, media_type=mime, filename=name)

    # ---- AI editing (DeepSeek) -------------------------------------------------------------------
    @app.post("/api/ai/edit")
    def ai_edit(instruction: str = Body(...), summary: dict = Body({}), history: list = Body([]), u: dict = Depends(user)):
        return S().ai_plan(u, instruction, summary, history)

    @app.post("/api/ai/translate")
    def ai_translate(lines: list = Body(...), language: str = Body("en"), u: dict = Depends(user)):
        return S().ai_translate(u, lines, language)

    @app.post("/api/ai/listen")
    def ai_listen(file: UploadFile = File(...), language: str = Form("auto"), u: dict = Depends(user)):
        return S().ai_listen(u, file.filename or "voice.webm", file.file, language)

    # ---- review links: share a finished video, collect comments by time ------------------------------
    @app.post("/api/reviews")
    def review_create(file: UploadFile = File(...), project_id: str = Form(""), title: str = Form(""), u: dict = Depends(user)):
        return S().create_review(u, file.filename or "video.mp4", file.file, project_id, title)

    @app.get("/api/projects/{pid}/reviews")
    def review_list(pid: str, u: dict = Depends(user)):
        return {"reviews": S().project_reviews(u, pid)}

    @app.delete("/api/reviews/{token}")
    def review_delete(token: str, u: dict = Depends(user)):
        S().delete_review(u, token)
        return {"ok": True}

    # public: anyone with the link (no account)
    @app.get("/api/review/{token}")
    def review_public(token: str):
        return S().public_review(token)

    @app.get("/api/review/{token}/media")
    def review_media(token: str):
        path, mime = S().review_media(token)
        return FileResponse(path, media_type=mime, headers={"Cache-Control": "private, max-age=3600"})

    @app.post("/api/review/{token}/comments")
    def review_comment(token: str, request: Request, t: float = Body(0), name: str = Body(""), text: str = Body(...)):
        ip = (request.headers.get("x-forwarded-for", "").split(",")[0].strip()
              or (request.client.host if request.client else "?"))
        return S().add_review_comment(token, ip, t, name, text)

    @app.get("/r/{token}", include_in_schema=False)
    def review_page(token: str):
        return FileResponse(WEB / "review.html", headers={"Cache-Control": "no-cache", "X-Robots-Tag": "noindex",
                                                         "Referrer-Policy": "no-referrer"})

    # ---- free stock footage (Pexels) ------------------------------------------------------------
    @app.get("/api/stock/videos")
    def stock_search(q: str = "", orientation: str = "", u: dict = Depends(user)):
        return S().stock_search(u, q, orientation)

    @app.get("/api/stock/thumb")
    def stock_thumb(u_: str = Query("", alias="u"), u: dict = Depends(user)):
        data, kind = S().stock_thumb(u_)
        return Response(data, media_type=kind, headers={"Cache-Control": "private, max-age=86400"})

    @app.get("/api/stock/videos/{video_id}/file")
    def stock_file(video_id: int, u: dict = Depends(user)):
        path, info = S().stock_file(u, video_id)
        return FileResponse(path, media_type="video/mp4", filename=f"Pexels {info['id']}.mp4",
                            headers={"X-Credit": (f"Video by {info['by']} on Pexels" if info["by"] else "Video from Pexels").encode("ascii", "ignore").decode()})

    # ---- automatic captions --------------------------------------------------------------------
    @app.post("/api/transcribe")
    def transcribe(media_id: str = Body(...), language: str = Body("auto"), u: dict = Depends(user)):
        return S().start_transcript(u, media_id, language)

    @app.get("/api/transcribe/{tid}")
    def transcribe_status(tid: str, u: dict = Depends(user)):
        return S().transcript(u, tid)

    @app.get("/healthz")
    def health():
        return {"ok": True}

    def _page(name: str):
        def handler():
            return FileResponse(WEB / name, headers={"Cache-Control": "no-cache"})
        return handler

    for route, name in PAGES.items():
        for r in {route, route.rstrip("/") + "/"}:       # /app and /app/ both work
            app.add_api_route(r, _page(name), methods=["GET"], include_in_schema=False)

    # Scripts, styles, fonts and the other static files. Mounted last so /api and the pages win.
    app.mount("/", PublicFiles(directory=str(WEB), html=True), name="web")
    return app


app = create_app()
