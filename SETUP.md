# Setting up Radixyn Cut

The editor is a set of static files plus an optional Python server. Three ways to run it:

## 1. Try it on your own computer (2 minutes)

Needs Python 3.10+, a MongoDB server (local, default `mongodb://localhost:27017`) and ffmpeg if you want server exports.
To use MongoDB Atlas instead, set `RCUT_MONGO_URI` to your `mongodb+srv://...` string (and optionally `RCUT_MONGO_DB`).

```bash
unzip radixyn-cut.zip && cd video-editor
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
RCUT_OPEN_SERVER=1 uvicorn app.main:app --port 8020
```

Open http://localhost:8020 in Chrome, Edge, Firefox or Safari. `RCUT_OPEN_SERVER=1` means no sign-in.

The editor also works from any static web host with no Python at all (serve the `web/` folder and open
`/editor.html`); then only the browser and compatibility exports are offered. The home, sign-in and dashboard pages
need the Python server.

## 2. On your Radixyn server (Ubuntu, next to the other tools)

```bash
sudo apt install -y ffmpeg python3-venv
sudo mkdir -p /opt/radixyn-cut && sudo chown radixyn: /opt/radixyn-cut
# copy the files into /opt/radixyn-cut, then as the radixyn user:
cd /opt/radixyn-cut
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp .env.example .env      # then edit: data folder, shared accounts database and secret
sudo cp deploy/radixyn-cut.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now radixyn-cut
```

Add the block in `deploy/Caddyfile` to your Caddyfile (it allows 4 GB uploads) and reload Caddy. Point a
DNS record such as `cut.radixyn.com` at the server.

To share sign-in and plans with Radixyn Notes and the other tools, give every tool the same
`RADIXYN_MONGO_URI`, `RADIXYN_ACCOUNTS_DB` (a MongoDB database name), `RADIXYN_SECRET` and `RADIXYN_COOKIE_DOMAIN=.radixyn.com`. Billing webhooks stay on
the tool that already receives them; this one only reads the plan.

**CPU and memory:** in testing here, a 5.5-second 720p server render took about 2 seconds; time it on your
own server with `scripts/smoke_test.py`. The service file gives renders a lower priority (Nice=10, CPUWeight=50) and caps memory at 6 GB so the
other tools stay responsive. Set `RCUT_FFMPEG_THREADS=2` to leave more CPU free, or `RCUT_RENDER=0` to turn
server exports off and keep everything in the browser.

**Disk:** uploads are deleted after the plan's storage days without use, and finished renders after
`RCUT_RENDERS_KEEP_HOURS` (48 by default).

## 3. Docker

```bash
docker build -t radixyn-cut .
docker run -d -p 8020:8020 -v radixyn-cut:/data -e RCUT_OPEN_SERVER=0 radixyn-cut
```

## Optional: automatic captions

Captions from speech run on your server. The free option is Whisper on the CPU:

```bash
.venv/bin/pip install -r requirements-captions.txt
sudo systemctl restart radixyn-cut
```

The first caption job downloads the model (about 0.5 GB for English, 1.5 GB for Urdu's medium model) into
the data folder. For better Urdu, set `GEMINI_API_KEY` in `.env` and `RCUT_ASR_PROVIDER=gemini`; Gemini charges
per minute of audio on your Google account. With neither, the Captions tab still imports SRT and VTT files and
lets people type captions.

## Optional: compatibility mode (ffmpeg.wasm)

For browsers without WebCodecs, the editor can export with ffmpeg.wasm. Its 31 MB core is not in the zip;
install it once with npm:

```bash
bash scripts/fetch_ffmpeg_wasm.sh
```

## Checking it works

```bash
pip install -r requirements-dev.txt
python -m pytest -q                         # server tests (one renders a real video if ffmpeg is installed)
cd web && npm test
npm install && npm run test:ui              # whole editor screen in jsdom (optional)
cd .. && python scripts/smoke_test.py http://127.0.0.1:8020   # against a running server
```

## Settings

All in `.env` (see `.env.example`): `RCUT_DATA_DIR`, `RCUT_OPEN_SERVER`, `RCUT_RENDER`, `RCUT_X264_PRESET`,
`RCUT_FFMPEG_THREADS`, `RCUT_MAX_UPLOAD_MB`, `RCUT_MAX_CLIPS`, `RCUT_RENDER_TIMEOUT`, `RCUT_RENDERS_KEEP_HOURS`,
`RCUT_ALLOW_SIGNUP`, `RCUT_ADMIN_EMAILS`, `RCUT_PLANS_JSON`, `RCUT_ASR_PROVIDER`, `RCUT_ASR_MODEL`,
`RCUT_ASR_MODEL_URDU`, `GEMINI_API_KEY`, plus the shared `RADIXYN_*` account settings.
