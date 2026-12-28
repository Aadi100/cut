"""Settings from environment variables (prefix RCUT_). Shared account settings use RADIXYN_."""
from __future__ import annotations

import os
import secrets
import shutil
from dataclasses import dataclass, field
from pathlib import Path


def load_dotenv(path: str = ".env") -> None:
    """Read KEY=value lines from .env (if present) without overriding real environment variables."""
    p = Path(os.environ.get("RCUT_ENV_FILE", path))
    if not p.is_file():
        return
    for line in p.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        v = v.strip().strip('"').strip("'")
        if v:
            os.environ.setdefault(k.strip(), v)


def _env(name: str, default: str = "") -> str:
    return os.environ.get(f"RCUT_{name}", default)


def _shared(name: str, default: str = "") -> str:
    # Settings shared by all Radixyn tools (one login and one plan across tools).
    return os.environ.get(f"RADIXYN_{name}", default)


@dataclass
class Settings:
    data_dir: Path = field(default_factory=lambda: Path(_env("DATA_DIR", "./data")).resolve())
    # MongoDB: a local server by default; paste a mongodb+srv:// string from Atlas to move to the cloud.
    mongo_uri: str = field(default_factory=lambda: _env("MONGO_URI", "") or os.environ.get("MONGODB_URI", "")
                           or "mongodb://localhost:27017")
    mongo_db: str = field(default_factory=lambda: _env("MONGO_DB", "radixyn_cut"))
    # Accounts can live in a shared database (same login and plan across Radixyn tools); by default they sit
    # next to the editor's own data.
    accounts_mongo_uri: str = field(default_factory=lambda: _shared("MONGO_URI", ""))
    accounts_db: str = field(default_factory=lambda: _shared("ACCOUNTS_DB", ""))
    secret_key: str = field(default_factory=lambda: _shared("SECRET", ""))
    cookie_domain: str = field(default_factory=lambda: _shared("COOKIE_DOMAIN", ""))   # e.g. .radixyn.com
    public_url: str = field(default_factory=lambda: _env("PUBLIC_URL", "http://localhost:8020"))

    # OPEN_SERVER=1: no sign-in at all (for your own computer or a private server). Everyone is the local admin.
    open_server: bool = field(default_factory=lambda: _env("OPEN_SERVER", "0") == "1")
    # RENDER=0 turns off server exports (the editor still works; exports run in the browser only).
    render_enabled: bool = field(default_factory=lambda: _env("RENDER", "1") == "1")
    ffmpeg: str = field(default_factory=lambda: _env("FFMPEG", "") or shutil.which("ffmpeg") or "ffmpeg")
    ffprobe: str = field(default_factory=lambda: _env("FFPROBE", "") or shutil.which("ffprobe") or "ffprobe")
    ffmpeg_threads: int = field(default_factory=lambda: int(_env("FFMPEG_THREADS", "0")))   # 0 = ffmpeg decides
    x264_preset: str = field(default_factory=lambda: _env("X264_PRESET", "veryfast"))
    render_timeout: int = field(default_factory=lambda: int(_env("RENDER_TIMEOUT", "7200")))
    max_upload_mb: int = field(default_factory=lambda: int(_env("MAX_UPLOAD_MB", "4000")))
    max_project_kb: int = field(default_factory=lambda: int(_env("MAX_PROJECT_KB", "2048")))
    max_clips: int = field(default_factory=lambda: int(_env("MAX_CLIPS", "400")))
    renders_keep_hours: int = field(default_factory=lambda: int(_env("RENDERS_KEEP_HOURS", "48")))
    # Automatic captions (speech to text). auto = Whisper if installed, else Gemini if a key is set.
    asr_provider: str = field(default_factory=lambda: _env("ASR_PROVIDER", "auto"))   # auto|whisper|gemini|mock|none
    asr_model: str = field(default_factory=lambda: _env("ASR_MODEL", "small"))
    asr_model_urdu: str = field(default_factory=lambda: _env("ASR_MODEL_URDU", "medium"))
    asr_threads: int = field(default_factory=lambda: int(_env("ASR_THREADS", "0")))
    asr_beam: int = field(default_factory=lambda: int(_env("ASR_BEAM", "1")))
    gemini_key: str = field(default_factory=lambda: os.environ.get("GEMINI_API_KEY", ""))
    gemini_model: str = field(default_factory=lambda: _env("GEMINI_MODEL", "gemini-2.5-flash"))
    # AI editing ("type or speak what to change"): DeepSeek is the only language model used.
    deepseek_key: str = field(default_factory=lambda: os.environ.get("DEEPSEEK_API_KEY", ""))
    deepseek_model: str = field(default_factory=lambda: _env("DEEPSEEK_MODEL", "deepseek-flash"))
    deepseek_base_url: str = field(default_factory=lambda: _env("DEEPSEEK_BASE_URL", "https://api.deepseek.com").rstrip("/"))
    ai_timeout: int = field(default_factory=lambda: int(_env("AI_TIMEOUT", "90")))
    ai_requests_per_hour: int = field(default_factory=lambda: int(_env("AI_REQUESTS_PER_HOUR", "60")))
    # Free stock footage (optional): a Pexels key lets the AI and the Media tab add stock videos.
    pexels_key: str = field(default_factory=lambda: os.environ.get("PEXELS_API_KEY", ""))
    signups_per_ip_day: int = field(default_factory=lambda: int(_env("SIGNUPS_PER_IP_DAY", "5")))
    allow_signup: bool = field(default_factory=lambda: _env("ALLOW_SIGNUP", "1") == "1")
    admin_emails: str = field(default_factory=lambda: _env("ADMIN_EMAILS", ""))

    def __post_init__(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        for sub in ("media", "renders", "tmp"):
            (self.data_dir / sub).mkdir(exist_ok=True)
        if not self.accounts_mongo_uri:
            self.accounts_mongo_uri = self.mongo_uri
        if not self.accounts_db:
            self.accounts_db = self.mongo_db
        if not self.secret_key:
            p = self.data_dir / "radixyn-secret.key"
            if p.exists():
                self.secret_key = p.read_text().strip()
            else:
                self.secret_key = secrets.token_hex(32)
                p.write_text(self.secret_key)
                os.chmod(p, 0o600)

    @property
    def admins(self) -> set[str]:
        return {e.strip().lower() for e in self.admin_emails.split(",") if e.strip()}
