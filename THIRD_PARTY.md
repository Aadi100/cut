# Third-party code

| Part | Licence | Where | How it is used |
| --- | --- | --- | --- |
| [Mediabunny](https://mediabunny.dev) 1.66.8 | MPL-2.0 | `web/vendor/mediabunny/` (unchanged, with its LICENSE) | Reads and writes MP4 with WebCodecs for the fast browser export |
| [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) wrapper 0.12.15 | MIT | `web/vendor/ffmpeg/ffmpeg/` | Loads the core for compatibility-mode export |
| ffmpeg.wasm core 0.12.10 | GPL-2.0-or-later | downloaded by `scripts/fetch_ffmpeg_wasm.sh`, not in the zip | Optional, compatibility mode only |
| FFmpeg (system install) | LGPL/GPL | your server, run as a separate program | Server exports |
| Inter, Montserrat, Playfair Display, Bebas Neue, Noto Nastaliq Urdu, Noto Naskh Arabic (via Fontsource) | SIL OFL 1.1 | `web/fonts/` with each licence | Titles and captions |
| faster-whisper (optional) | MIT | pip, `requirements-captions.txt` | Automatic captions |
| FastAPI, Uvicorn, python-multipart | MIT / BSD | pip | Server |

MPL-2.0 lets you ship Mediabunny inside a closed product as long as Mediabunny's own files stay available
under MPL-2.0 (they are, unchanged, in `web/vendor/mediabunny/`).
