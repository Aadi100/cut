# Radixyn Cut: a video editor that runs in the browser

Import videos, pictures and music, arrange them on a multi-track timeline, trim, split and move clips, set
size, position, opacity and volume, then export an MP4. Editing and exporting happen on the user's own
computer, so nothing is uploaded unless they choose a server export. Setup: [SETUP.md](SETUP.md).

Rounds 1 to 8 of the plan in the research doc "Video editor: what the leaders do and how to build it in a browser".
Original design and code: it learns from Filmora, Premiere, Resolve, CapCut and others but copies none of
their code, look or names.

## What works now

### Round 38: a sample project to try things with

- **Try a sample project:** on an empty editor (or from Ctrl+K), one press makes a short project right in the
  browser: three pictures, a music bed and narration captions with word times. It's enough to try the Script
  tab (delete the "Um,"), caption looks, the AI, export and the rest without footage of your own. The preview
  uses it too.

### Round 37: suggestions that fit this video

- **For this video:** the Ask bar's suggestions now open with up to four requests picked from what is on the
  timeline, each with its reason: pauses and ums found, someone talks with no captions yet, music in the library
  but not used, a long wide video that could become shorts, two cameras with their own sound, a silent screen
  recording, clips from different files with unmatched colour, loudness not set. One press asks the AI.

### Round 36: auto zoom for screen recordings

- **Auto zoom:** in a video clip's Smart tools (or "zoom in where things happen on my screen recording" to the
  AI), the picture zooms in wherever something small changes on screen, like typing, a click or a menu, and
  eases back out when the whole page changes or things go quiet. Nearby moments pan from one to the next. The
  result is ordinary size and position keyframes, so you can fine-tune them and server exports match.

### Round 35: what's new, and a real check of camera switching

- **New in Radixyn Cut:** the dashboard shows the newest features once per browser, each with a "Try it" link
  that opens a project with the AI request ready, until you press "Got it".
- A real ffmpeg render test proves podcast camera switching on the server: the hidden camera lets the one below
  show through, and both voices stay in the mix.

### Round 34: one word at a time, and karaoke captions

- **New caption looks:** "One word" shows a single big word at a time, the style used on Shorts and Reels;
  "Karaoke" shows the line and colours each word as it's said. Any captions can switch between the whole line,
  one word and karaoke under "Show" in their settings. Server exports match, word by word.
- The AI's "bold" and "karaoke" caption styles now map to real looks (before, they fell back to Clean), and it
  can ask for "one_word".

### Round 33: every shape in one export

- **Also make:** under the export settings, tick the other shapes you want (9:16 for Shorts, Reels and TikTok,
  1:1, 4:5, 16:9). One press of Export makes the main video and then each extra shape, cropped to fill its
  frame, and saves them with the shape in the file name.
- The DeepSeek quality check has cases for several shorts, colour match, stock B-roll and camera switching.

### Round 32: edit history

- **History button (next to Undo and Redo):** every change you can undo, by name, newest first ("Cut words",
  "Match colour", "Add stock video"…). Click one to go back to just before it, several steps at once; changes you
  undid stay listed, crossed out, so you can bring them back. Also in the command palette.

### Round 31: command palette

- **Ctrl+K (⌘K on a Mac), or "Find a command" at the top:** type a few letters to run anything in the editor
  (export, split, undo, open the Script tab, find stock videos, get review comments…) or any AI tool. Type a
  whole sentence and the last row sends it straight to the AI.

### Round 30: review links

- **Get review link:** after an export, one button uploads the finished file to your server and gives a link.
  Anyone with it can watch (no account needed) and leave comments at moments in the video: pause, type, send.
  Links work for 14 days and aren't listed by search engines.
- **Get review comments:** in Markers, pull the comments in as pink markers at their moments, written as
  "Name: comment". Pulling again only adds new ones.

### Round 29: podcast camera switching

- **Switch cameras:** film a podcast or interview with one camera and one mic per person, stack the cameras on
  separate tracks at the same time, and press "Cut to whoever is talking" in a camera's Smart tools (or ask the
  AI). Each camera's own sound says when that person speaks. Short interjections and cross-talk don't cause a
  cut, and every shot lasts at least 1.6 seconds. All the sound keeps playing: the cameras are split at the same
  moments and the ones not on screen are hidden, shown striped on the timeline. One undo puts it back.

### Round 28: free stock videos (Pexels)

- **Stock videos window:** the search button next to Import in the Media tab searches free Pexels videos in the
  shape of your project. Pick one and it lands in your library with its maker's name kept.
- **Stock B-roll by AI:** "add stock B-roll where I mention places and things" finds a fitting shot for each
  moment and lays it over the talking video, muted, with soft edges.
- Needs a free key from pexels.com/api in the server's `.env` (`PEXELS_API_KEY`). The key stays on the server,
  and the server downloads the files (kept in a small cache) so the browser never needs it. Settings shows
  whether stock videos are on.

### Round 27: colour match

- **Match colour:** in a clip's Smart tools, pick another clip and press "Match this clip", or "Match all to
  this" to give every picture clip this clip's colour. It compares a few small frames of each (brightness,
  contrast, colour strength and warmth) and sets the normal Colour sliders, so you can still fine-tune them.
  The AI can do it too: "match the colours of all my clips".

### Round 26: edit by text

- **Script tab:** captions made from speech show as a script, one paragraph per stretch of talking, with grey marks
  for pauses. Select words (click, drag, Shift+click or Shift+arrow keys) or a pause, press Delete, and that
  stretch leaves the picture, the sound and the captions together, as one undo step. Find a word, like
  "basically", to see every time it's said and cut them all. Click a word to jump there; the word being heard
  lights up while it plays.

### Version 0.25: an AI tools page, and several shorts at once

- **AI tools page (`/app/ai`):** every AI ability in one place, grouped (tighten a talking video, shorts and
  highlights, captions and text, look and feel, sound, posting). Each card opens a new project with the request
  already typed into the Ask bar. It's in the sidebar of every app page and linked from the dashboard's AI card,
  and it says plainly when the AI isn't connected on the server.
- **Several shorts at once:** "make 3 vertical shorts from the best moments" picks up to five strong moments
  (whole sentences, 15 to 60 seconds each), and saves each as its own new vertical project with its title on
  screen and the picture filling the 9:16 frame. The video you have open stays as it is. Needs the server, since
  the shorts are saved as projects.

### Version 0.24: a complete web app, not one page

The server now serves real pages with their own addresses, all in one dark, orange-accent design
(`web/css/base.css` holds the shared tokens, buttons and focus styles):

| Address | Page |
|---|---|
| `/` | Home: what it does, a picture of the editor, the AI features, pricing (Free, Pro, Max), "Start editing" and "Sign in" |
| `/signin`, `/signup` | One form, two modes, errors shown inline. Goes straight on when the server has sign-in turned off |
| `/app` | Dashboard: your projects as cards (thumbnail, length, last edit), search, New project, Rename, Delete (with a confirm), templates (YouTube 16:9, Shorts 9:16, Square 1:1), recent exports, and an "Edit with AI" card |
| `/app/editor?project=<id>` | The editor. Opens that project; the Project menu has "Back to dashboard". Extra options: `template=youtube|shorts|square`, `ask=1` (focus the Ask bar), `say=<text>` (pre-fill it) |
| `/app/settings` | Account, AI status ("AI connected", or how to add `DEEPSEEK_API_KEY` to the server's `.env`; the page never asks for the key), plan and usage, default export settings |
| `/help` | How AI editing works and the keyboard shortcuts |
| anything else | A friendly 404 page |

Also new: an **AI** button in the editor's top bar (or press `/`) that jumps to the Ask bar, example requests
next to "Choose files" on an empty editor, and a fix for the preview growing over the Ask bar and the play
controls on laptop-size screens (the preview now shrinks to fit at 1280x620 and up). The editor needs a screen
at least 1280 pixels wide and shows a polite message below that; the home page, sign-in and dashboard work on a
phone. `/docs`, `/redoc` and `/openapi.json` are switched off, and `web/tests`, `package.json` and
`node_modules` are never served. Every `/api` route is unchanged.

Tests for this: `tests/test_pages.py` (every route, 404, no public docs), `web/tests/site.test.mjs` (dashboard
list and sign-in form in jsdom, `npm run test:ui`) and `web/tests/layout.test.mjs` (the editor at laptop sizes in a
real Chrome or Edge through puppeteer-core, `npm run test:layout`; skips when no browser is found).

### Round 23: cut filler words without AI, outros, a live step list

- **Cut filler words:** select a talking clip, and the smart tools card counts the "um", "uh", "er", "you know",
  "I mean", "matlab" and "yaani" in your captions and cuts them all by their exact word times, from the video,
  the sound and the caption lines, in one undo. It needs captions with word times (automatic captions have
  them) and works without DeepSeek. The AI uses the same tool when you ask it to cut filler words.
- **Outro:** "end with Thanks for watching" puts a big closing line on the last few seconds and fades the
  picture and sound out under it.
- **Watch it work:** while a plan runs, each step ticks off in a live list, with progress for slow steps like
  captions.

### Round 22: translate captions with DeepSeek

- Select a captions clip and pick English, Urdu, Hindi or Arabic: **Translate** changes the captions into that
  language, and **Add as 2nd line** keeps them and puts the translation above, for two-language videos. The
  timing stays the same, and Urdu and Arabic get their own script fonts. You can also just ask: "add English
  subtitles above my Urdu captions".
- It runs on your server with your DeepSeek key, 150 lines per request, and DeepSeek has to return exactly one
  line for each line sent. Hindi uses the computer's own Devanagari font in the preview.
- **Review my edit:** ask "review my edit and fix what is weak" and the AI names the two or three biggest
  problems (a slow start, pauses left in, no captions, music over the voice) and offers the steps that fix them.
  The quality check now has 12 cases.

### Round 21: follow-ups, hooks and jump-cut zooms

- **Follow-ups:** the Ask bar remembers your last four requests in this session and whether you applied or
  undid them, so "now make it shorter", "less music" or "undo the zooms" build on what came before.
  "Start fresh" clears it.
- **Hook:** "start with my best line" copies the strongest moment (2 to 8 seconds, whole sentences) to the very
  start, on every track, and the full video follows.
- **Jump-cut zoom:** after cutting pauses, every other cut of the same take zooms in slightly, so the cuts look
  deliberate. Running it again doesn't stack the zoom.

### Round 20: progress bar

- "Add a progress bar" puts a thin bar along the bottom (or top) that fills from left to right as the video
  plays, over a faint full-width track, in orange, red, yellow, blue, green or white. It's made from a plain
  picture that slides in with a keyframed move, so the preview, the browser export and the server export all
  show the same bar (a server render test measures it filling). Asking again replaces the old bar.

### Round 18: key words by hand, recent requests, calls to action

- **Key words by hand:** select a captions clip and type the words to colour ("Lahore, 20 kilos"), with a
  colour picker beside it. They stay coloured when you fix a line's text.
- **Recent requests:** the Ask bar keeps your last 8 requests (in this browser only) above the suggestions,
  and the up arrow brings back the last one.
- **Calls to action:** "ask people to subscribe near the end" pops a bold pill like "Subscribe for part 2" low on
  the screen with a pop sound. The quality check now has 11 cases.
- **Jump to a step's moment:** each step in a plan that happens at a time has a time button; press it to see
  that spot in the preview before you apply.

### Round 17: key words in captions, and a check against the real DeepSeek

- **Key words in captions:** ask "colour the important words" and DeepSeek picks the names, numbers and strong
  words from the transcript; they show in yellow, green, red, blue or pink in every line, in the preview and
  in every export (Urdu too). Fast "YouTube style" edits now include this by default.
- **Check the AI for real:** `python scripts/ai_quality_check.py` sends 12 sample requests (English and Urdu,
  from "cut the ums" to "make a thumbnail") to DeepSeek with your key from `.env`, grades each plan out of 100
  and saves the answers in `reports/`. It costs a few cents. Send the report back to have the prompts tuned.
- Fixed: the optional DeepSeek settings are `RCUT_DEEPSEEK_MODEL`, `RCUT_AI_TIMEOUT` and
  `RCUT_AI_REQUESTS_PER_HOUR` (the example file had them without the `RCUT_` start, so they were ignored).

### Round 16: sound effects, AI thumbnails, and the AI reads the pictures

- **Sound effects, made by the editor:** whoosh, pop, ding, riser, boom and click are drawn with math and saved
  as WAV files, so there's nothing to license. Ask for "a whoosh on every cut" or "a ding when I say the
  result" and each one lands so its main moment hits the spot, on its own Sound effects track.
- **AI thumbnail picture:** "make a thumbnail that says I tried it for 30 days" picks a frame, makes it
  punchier and puts the words on it in big outlined letters (Urdu in Nastaliq). It comes back as a YouTube
  1280×720, a vertical cover or a square picture to download, and doesn't touch the video.
- **The AI knows the shots:** DeepSeek reads text only, so before planning the editor samples each video (at
  most 400 small frames per file, once) and finds where the shot changes, how much each shot moves and whether
  it's nearly black. The plan can then drop long still or dark shots, put B-roll and sound effects on shot
  changes, and pick a lively frame for the thumbnail.
- **Fast "YouTuber" edits in one ask:** "make it a fast YouTube style edit with sound effects" combines tighter
  speech, bold captions, zoom punch-ins, sound effects, music under the voice and even loudness. A plan can now
  have up to 24 steps.

### Round 15: edit by typing or speaking (DeepSeek)

Under the preview there is an **Ask** bar. Type what you want, or press the mic and say it in English or Urdu,
and the editor shows a plan as plain numbered steps. Untick any step you don't want, press **Apply**, and it all
happens as one undo step. Nothing changes before you press Apply.

Things you can ask for, in your own words:

- **Tighten a talking video:** cut pauses, filler words (um, uh, matlab, yaani) and the earlier take when a line
  is said twice. The planner reads the words with their times, so it needs captions; if there are none it adds
  them first and then plans the cuts by itself.
- **Make a short or a highlight:** "the best 30 seconds, vertical, with captions" keeps whole sentences, changes
  the shape to 9:16 and reframes each wide clip to follow the action.
- **Captions, titles and lower thirds**, in any of the caption and title styles.
- **Look and feel:** a colour look on every clip, transitions on every cut, gentle camera moves, zoom punch-ins
  on a moment, speed changes, a fade in and out.
- **Sound:** clean up voices, a voice EQ, make voices equally loud, lower the music under speech, even loudness
  for YouTube or podcasts, add a music bed from your library, cut the pictures to the beat.
- **B-roll:** "show the drone shot over the intro" puts a library clip on a track above.
- **Posting:** titles to choose from, a description, YouTube chapters (copy them, or add them as markers) and a
  short line for the thumbnail.

How it works: the browser sends DeepSeek a short summary of the timeline (clips, file names, times, captions
text; never the video itself). DeepSeek answers with steps from a fixed list of 21, and the server checks every
step and number before the browser sees it. The browser then does the work with the same tools as the buttons,
so everything stays editable. Speaking uses the browser's own speech recognition where it has one (Chrome,
Edge, Safari); elsewhere the recording goes to your server's speech-to-text.

Set it up: put your key in the server's `.env` as `DEEPSEEK_API_KEY=...` (from platform.deepseek.com) and
restart. Without a key the bar says so and the rest of the editor works as before. Each person gets 60 requests
an hour (`RCUT_AI_REQUESTS_PER_HOUR`).

The steps were chosen from what people show AI agents doing with video today: transcript-based cutting of
silences, filler and retakes; turning long videos into vertical shorts with captions; styled captions, titles
and lower thirds; zoom punch-ins and B-roll; music under voice; voice clean-up and loudness; and titles,
descriptions, chapters and thumbnail text for posting.

### Round 14: sound clean-up

- **Remove noise:** a slider on any clip with sound. It learns the hiss or hum from the clip's own quiet moments
  and turns it down by up to 30 dB, frequency by frequency, smoothly enough that speech doesn't flutter. In the
  tests, steady hiss dropped by about 10 dB while the voice stayed within half a decibel.
- **Voice EQ:** Clear voice, Warm voice, Bright voice and Phone call, heard live in the preview (the same filter
  shapes as the export).
- **Fix this voice in one click:** noise removal at 50%, Clear voice EQ, and the clip marked as a voice so music
  dips under it.
- **Hear it cleaned / Hear the original:** plays 8 seconds from the playhead with or without the clean-up, mixed
  exactly as the export mixes it.
- **Even loudness on export:** Project panel ▸ Loudness when exporting: YouTube, Spotify and social (-14 LUFS),
  podcasts (-16) or TV (-23). The whole mix is measured the EBU R128 way, turned up or down to the target and kept
  under -1 dB peaks. "Measure the mix" says how loud it is now and what the export will do.
- Server: the same EQ filters and loudness gain (the browser measures the mix and sends the gain; if it can't
  read every file, the server's loudnorm measures it). Noise removal there uses ffmpeg's afftdn, set from the
  clip's measured noise level, so it is close to the browser's but not identical. See
  `dist/round14-sound-cleanup.png`.

### Round 13: projects saved on your server

- **Autosave to the server:** with a server connected (and signed in, unless it's an open server), the project
  saves there a couple of seconds after each change. The top bar says "Saved to your server", or "Saved in this
  browser only" when the server can't be reached.
- **Safe from two places at once:** each save carries the revision it started from. If the project was saved from
  another computer or tab since, nothing is overwritten: you choose to open that version or keep yours. On start,
  a newer save on the server is offered the same way.
- **Earlier saves:** the last 30 saves of every project are kept. Project ▸ Projects on your server lists them by
  time, with clip count and length, and "Go back to this" opens one (the newer saves stay in the history).
- **Projects window:** every project with a thumbnail of its picture, length, clip count, when it was saved and how
  many of its files are on the server; open or delete from there.
- **Open it anywhere:** "Upload them" sends the open project's files to the server. On another computer, opening the
  project downloads any file that browser doesn't have. Files a saved project uses count as in use, so the
  server's clean-up keeps them while you work on it.
- Server API: `PUT /api/projects/{id}` takes `rev`, `thumb` and `force` and answers 409 for a stale save;
  `GET /api/projects/{id}` returns `{project, rev}`; `GET /api/projects/{id}/versions` and
  `/versions/{rev}` list and fetch earlier saves.

### Round 12: export presets, GIF, thumbnails and sound only

- **One export dialog, four kinds:** Video, GIF, Sound only and Still image, with the last choices remembered.
- **Presets:** YouTube 1080p and 4K, Shorts/Reels/TikTok (1080×1920), Instagram square and portrait, and a small
  file for WhatsApp or email. When the preset is a different shape from the project, choose "Fit, with bars"
  (the project's background colour) or "Fill, cut the edges", with a small preview of the current frame in that
  shape. The browser, the server and compatibility mode all place the picture with the same formula.
- **GIF:** 320, 480 or 640 px wide at 10, 12 or 15 frames a second, up to 60 seconds, with a size estimate before
  you start. The browser uses its own encoder (a fresh 256-colour palette for every frame, lightly dithered);
  the server uses ffmpeg's palette GIF.
- **Sound only:** the whole mix (levels, fades, speed changes and the dip under speech) as M4A or WAV in the
  browser, or M4A, MP3 or WAV from the server.
- **Still image:** the frame under the playhead, read from the original files at full size, as a PNG or a
  YouTube thumbnail (1280×720 JPG kept under YouTube's 2 MB limit), square or vertical cover.
- Server API: `POST /api/renders` also takes `frame: {width, height, fit}`, `kind: "gif"` with
  `gif: {width, fps}`, or `kind: "audio"` with `format: "m4a" | "mp3" | "wav"`; the download comes with the
  right file type and name. See `dist/round12-export-presets.png`.

### Round 11: pro trimming tools, markers and J/K/L

- **Ripple trim (B, or Alt+drag an edge):** shorten or lengthen a clip and everything after it on the track moves
  with it, so no gap or overlap is left.
- **Roll (E):** drag the cut between two clips to move it. One clip gets longer as the other gets shorter, and
  nothing else moves.
- **Slip (Y):** drag a clip to show a different part of its footage in the same place, with a label saying which
  moment of the footage it now starts on.
- **Slide (U):** drag a clip between its neighbours; they get longer or shorter so everything stays touching.
- All four respect speed changes, backwards clips and how much footage each file has, and snap like other edits.
- **Markers:** M pins a marker at the playhead. Markers show as flags on the ruler with a line through the tracks,
  can be dragged, and are listed in the Project panel with a note and a colour. Shift+M and Alt+M jump between
  them. "Copy as YouTube chapters" turns them into a chapter list and says if YouTube would refuse it (fewer than
  three chapters, or one shorter than 10 seconds).
- **J/K/L:** L plays, pressing it again plays at 2×, 4× and 8×; J plays backwards the same way; K stops. Hold K
  and tap J or L to step one frame.

### Round 10: crop, masks and blend modes

- **Crop:** hide any edge of a picture with the Left, Right, Top and Bottom sliders. The rest stays exactly where it
  was, so cropping never jumps the picture around. "Trim black bars" removes the bars of a wide film picture, and
  "Square" keeps a square from the middle.
- **Masks:** show only an ellipse or a rectangle of the picture, placed and sized with sliders, with a soft edge
  and a switch to hide the inside instead. The mask moves, turns and grows with the clip, and its outline shows on
  the preview while the clip is selected. Good for a circle around a face, a split screen, or a spotlight.
- **Blend modes:** Multiply, Screen, Overlay, Darken, Lighten and Difference mix a picture with the tracks below,
  for light leaks, paper textures and double exposures. Each mode says in one line what it is good for.
- **Tidier inspector:** cards fold to their title. Cards a clip doesn't use yet (crop, mask, blend, speed, green
  screen, smart tools) start folded, and what you open or fold is remembered.
- The server draws each mask from the same formula as the browser; side by side the two pictures differ by about
  1 to 3 levels out of 255 (see `dist/round10-crop-mask-blend.png`).

### Round 9: speed, backwards and freeze frame

- **Speed:** pick 0.25×, 0.5×, 0.75×, 1×, 1.5×, 2×, 4× or 8× in the Speed card, or drag the slider anywhere from
  0.1× to 16×. The clip gets longer or shorter and everything after it on the same track moves along, so no gap
  or overlap appears. The clip shows its speed on the timeline.
- **Voices sound normal at any speed:** with "Keep voice pitch" on, sped up speech is faster but not squeaky, in
  the preview, the browser export (a time stretch written for this) and the server export (ffmpeg's atempo).
  Turn it off for the tape effect: faster sounds higher, slower sounds lower.
- **Play backwards:** a switch plays the clip from its end to its start. Trimming, splitting, keyframes and fades
  all follow the clip's direction.
- **Freeze frame:** holds the picture under the playhead for 2 seconds. It saves that frame as a picture at the
  video's full size, splits the clip, makes room and puts the still in, placed and sized like the clip was at
  that moment. Drag its edge to hold it longer.
- Speed and direction are worked out in one place and used by the preview, both exports, captions, keyframes, the
  dip under speech, pause cutting and beat finding, so they all agree.

### Round 8: speed for big files

- **Light copies for smooth editing:** a video bigger than 1080p (or over 1.5 GB) shows "Make light copy" in the
  media bin. The browser makes a 720p H.264 copy with a keyframe every half second, written straight to disk, and
  the preview plays it; every export still uses the original. "Light copies" next to the play controls switches
  between copies and originals.
- **Files the browser can't play:** HEVC from some phones, ProRes, AVI and other formats used to fail on import.
  With a server connected they now import as "Make editing copy": the server makes the 720p copy with ffmpeg,
  you edit with it, and the export runs on the server from the original. A 2 second 4K clip took about a second
  here.
- **Preview quality:** Full, Good or Fast preview, remembered between visits. Exports are always full quality.
- **Quicker timeline:** drawn waveforms are kept and reused until a zoom, trim, level or dip changes them.

Server API additions: `POST /api/media/{id}/proxy` starts an editing copy, `GET /api/media/{id}/proxy` reports
progress, `GET /api/media/{id}/proxy/file` downloads it. Copies live in `data/proxies/` and are deleted with
their media.

### Round 7: smart tools

All of these run in the browser on the waveform data and a few small frames: no cloud service, no download,
nothing to pay. Each one makes ordinary edits that you can see on the timeline and undo.

- **Cut pauses:** in a voice clip, finds the quiet stretches (short, normal or long pauses) and cuts them out,
  keeping a little breathing room around each word, then closes the gaps on that track. The card says how many
  pauses and how many seconds before you cut.
- **Even out voices:** sets the volume of every voice clip so they all speak at the same loudness.
- **Find the beat:** works out the tempo of a music clip and draws the beats on it; clips snap to the beats while
  you drag. **Cut pictures to the beat** then re-times the pictures and videos over the music so they change every
  1, 2, 4 or 8 beats.
- **Auto reframe:** for an upright (or square) video made from wide footage, it fills the frame and pans with
  keyframes to follow where the most is happening, moving smoothly and never past the picture's edge.
- Fixed: deleting several clips with ripple delete now closes every gap.

### Round 6: templates and brand kit

- **Brand kit (new Brand tab):** your name, three colours (main, dark, light), a heading font and a text font, and
  your logo. It is kept in this browser and used in every project.
- **Logo on the whole video:** pick a corner and a size, then one click puts the logo on its own track from start
  to end. Press it again after changing the corner and it moves instead of adding a second one.
- **Use my brand on all titles:** puts your fonts and main colour on every title and caption in the project.
  Urdu and other right-to-left text keeps its own font.
- **Six templates:** Photo slideshow (every picture with its own gentle motion, dissolves between, a title, and the
  first unused music clip fading in and out and dipping under any voice), Intro, Outro (with a subscribe line),
  Name tag, Quote card and Vertical short (turns the frame to 9:16 and fills it with your footage). Each one adds
  ordinary clips at the playhead, drawn in your colours, so you can change anything afterwards and every export
  handles them.
- New titles now always land on a track above the footage they cover.

### Round 5: motion with keyframes

- **Keyframes:** size, horizontal and vertical position, rotation and opacity can change over a clip. Press the
  diamond next to a setting to add a keyframe at the playhead, then move the playhead and change the value; the
  editor fills in the movement between. Arrows jump between keyframes, and five curves set how each stretch moves
  (Smooth, Steady, Speed up, Slow down, Jump). Dragging a clip on the preview sets keyframes too.
- **One-click motion:** Zoom in, Zoom out, Pan left, Pan right, Pop in and Drift (a slow zoom with a little turn),
  for photos and footage alike. Clear stops the movement and keeps how the clip looks at the playhead.
- **On the timeline:** yellow diamonds show keyframes along the bottom of a clip; click one to go there.
- **Stays on the footage:** keyframes are stored against the source, so trimming or splitting a clip keeps every
  movement on the same moment of the footage.
- **Same result on the server:** the server moves the four corners of the picture each frame with the same curves.
  Ten test frames (zoom, pan, turn, drift, pop, a moving clip inside a transition) match the preview to within a
  few steps out of 255.

### Round 4: sound

- **Waveforms:** every sound and video clip shows its real waveform, worked out once per file in the background
  and kept beside the file. The bars follow the level the clip plays at, so fades and dips are visible.
- **Sound fades and volume:** fade in and fade out for each clip's sound (separate from the picture fades),
  volume up to 200%, and a volume slider on every audio track. The preview now plays through Web Audio, so it
  hears the same levels as the export, including volumes above 100%.
- **Music that dips under speech:** mark a clip as Voice, Music or Effects (videos and recordings start as Voice,
  sound files as Music). Turn on "Lower under voice" for music and it drops by the amount you choose (3 to 30 dB)
  wherever the editor finds speech in the voice clips, with smooth ramps down and back up. A yellow line on the
  clip shows the dip.
- **Voiceover:** press Record voice (or R), count down 3, 2, 1 and talk while the video plays from the playhead.
  The take lands on a Voiceover track exactly where you started. It plays the video silently unless you turn on
  the headphones button. A level meter by the play controls shows the preview or the microphone.
- **Same levels in every export:** the browser mixer and the server use the same order (volume, then fades, then
  the dip), and the dip goes to the server as gain points. Tests measure the server's output: the dip lands at
  20% when asked for 20%, and a fade is half as loud halfway through.

### Round 3: transitions and effects

- **Transitions:** cross dissolve, dip to black, dip to white, wipe left and right, slide left and right, and circle
  reveal. Pick one in the new Effects tab (it goes on the cut at the selected clip, or the cut nearest the
  playhead), press the + that appears on any cut in the timeline, or choose it in the clip's settings. Change its
  length up to 4 seconds; it is centred on the cut, so the video stays the same length.
- **Colour:** eight ready looks (Original, Vivid, Warm, Cool, Mono, Faded, Punch, Night), shown on the selected
  clip's own picture, plus sliders for brightness, contrast, saturation, warmth and blur.
- **Green screen:** turn it on for any clip, pick the background colour (studio green, blue, or any colour from the
  preview in Chrome and Edge), then set the strength and a soft edge. The track underneath shows through.
- **Same result everywhere:** each effect follows the formula of the ffmpeg filter the server uses (xfade,
  lutrgb with colorchannelmixer, chromakey, gblur). A check that draws 13 cases in the browser code and on the
  server differs by about 1 step out of 255 on average, which is video compression noise.

### Round 2: titles and captions

- **Titles:** seven ready looks (Title, Subtitle, Headline, Cinematic, Lower third, Boxed, Urdu title). Click one or
  drag it onto the timeline, then type. Change the font (6 bundled open fonts, including Nastaliq and Naskh for
  Urdu), size, bold, capitals, colour, alignment, outline, background box and shadow. Animations: fade, rise and pop
  in; fade and sink out. Press T to add a title at the playhead.
- **Captions:** made automatically from speech (English, Urdu and more) on your server, typed by hand, or imported
  from SRT and WebVTT files. Five caption looks, including a word-by-word highlight like social-video captions and
  an Urdu look written right to left. Edit any line in a list that follows the playhead, add lines, move the
  captions up or down, and download them as SRT or VTT for YouTube.
- **Captions follow your cuts:** the words from each file are placed where that file's clips sit on the timeline,
  so trimming and rearranging before captioning gives correctly timed captions.
- **Fades:** fade in and out on any video or picture clip.
- **Same look in every export:** the browser draws titles and captions for the server too, so a server render
  shows exactly the fonts and Urdu shaping of the preview.

### Round 1: the editor

- **Import:** video (MP4, WebM, MOV with H.264/VP9/AV1), pictures (PNG, JPEG, WebP, GIF, AVIF) and sound
  (MP3, WAV, M4A, OGG, FLAC). Drag files onto the window or use Import. Files are kept on the user's disk
  (Origin Private File System), so a page reload keeps the project and its media.
- **Timeline:** as many video and audio tracks as you like; drag to move (also between tracks), drag edges to
  trim, split at the playhead (S) or with the cut tool (C), delete or delete-and-close-the-gap, duplicate,
  snapping to clip edges and the playhead, zoom with Ctrl+wheel, hide, mute and lock tracks, undo and redo
  (150 steps).
- **Preview:** plays the timeline with sound, frame stepping, scrubbing; drag a selected clip on the preview
  to move it.
- **Clip settings:** size, position, opacity, volume (up to 200%), fit, fill frame, centre.
- **Project:** frame size presets (16:9, 9:16, 1:1, 4:5, 720p, 4K), 24 to 60 fps, background colour,
  autosave in the browser, save and open `.rcut.json` project files, save a frame as PNG.
- **Export to MP4 (H.264 + AAC), three ways:**
  1. In the browser with the hardware encoder (WebCodecs, through [Mediabunny](https://mediabunny.dev)).
     Fast, private, free. Chrome and Edge 94+, Firefox 130+, Safari 26+.
  2. On the server with native ffmpeg: for long or 4K exports and for browsers without WebCodecs. Uploads the
     used files once (de-duplicated), queues one render at a time, shows progress, lets you cancel.
  3. Compatibility mode with ffmpeg.wasm: works in any modern browser with no server, but slowly; up to 5
     minutes of video.
  "Automatic" picks the browser, or the server for jobs over 20 minutes or above 1440p.

## How it is built

```
web/                 the web app (plain HTML, CSS and JavaScript modules; no build step)
  index.html         home page         auth.html (sign in, sign up)    dashboard.html   settings.html
  help.html          help page         404.html                        editor.html (the editor itself)
  css/base.css       shared tokens, reset, buttons; css/site.css styles every page except the editor
  js/site/           the pages' scripts: shell (session, user menu), dashboard, auth, settings, help
  js/model.js        project data and every timeline edit (pure functions)
  js/compose.js      the frame painter: what any moment looks like (shared by preview and all exports)
  js/player.js       preview playback on a canvas
  js/timeline.js     the timeline screen
  js/export.js       the three exporters and the sound mixer
  js/media.js        import, thumbnails, keeping files on disk
  js/text.js         title and caption looks, layout, Urdu right to left, SRT/VTT, cue making
  js/captions.js     automatic captions: upload, transcribe, place on the timeline
  js/textui.js       the Text and Captions tabs and their settings
  js/effects.js      colour, blur, green screen and transition maths (follows ffmpeg's formulas)
  js/fxui.js         the Effects tab, the Transition and Colour cards, the marks on timeline cuts
  js/audio.js        waveform data, speech finding, dips, fades and levels (shared by preview and exports)
  js/audioui.js      the Sound card, the level meter and voiceover recording
  js/keys.js         keyframes, easing curves and one-click motions
  js/brand.js        brand kit, logo placement and the templates (plain clips, so every exporter handles them)
  js/brandui.js      the Brand tab
  js/smart.js        pauses, voice loudness, beat finding, beat timing, reframe path (pure)
  js/smartui.js      the Smart tools card and frame sampling for reframe
  js/copies.js       light editing copies (browser or server) and which file the preview plays
  fonts/             6 open fonts (SIL Open Font License)
  js/server.js       small client for the optional server
  js/app.js          the editor screen: panels, keys, dialogs
  vendor/            Mediabunny and the ffmpeg.wasm loader (see THIRD_PARTY.md)
app/                 the optional server (FastAPI)
  render.py          project JSON -> one ffmpeg command, following the same rules as compose.js
  asr.py             speech to text for captions: Whisper on the CPU (free), Gemini (cloud) or a test engine
  jobs.py            render queue in MongoDB, one render at a time
  service.py         uploads, saved projects, renders, plan limits, clean-up
  accounts.py        shared Radixyn login, API keys, usage (same file as the other Radixyn tools)
  main.py            HTTP API; also serves the pages and the editor
tests/               server tests (pytest), including a real ffmpeg render checked pixel by pixel
web/tests/           editor and page tests (node --test): jsdom screens, and layout in a real browser
scripts/             smoke_test.py (whole server), fetch_ffmpeg_wasm.sh (optional compatibility mode)
deploy/              systemd service and Caddy config
```

The project file is plain JSON: settings, media, tracks and clips (start on the timeline, in and out points in
the source, position, scale, opacity, volume). The browser preview, the browser exporters and the server's
ffmpeg filter graph all follow the same layout rule (fit inside the frame, then scale, centre and move), and a
test renders a real video on the server and checks pixel colours at known positions to prove it.

## Server API in one minute

```bash
curl -F file=@holiday.mp4 https://cut.radixyn.com/api/media -H "Authorization: Bearer $TOKEN"   # -> {"id": "m_..."}
curl -X POST https://cut.radixyn.com/api/renders -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"project": {...}, "media": {"<project media id>": "m_..."}, "quality": "high", "max_height": 1080}'
curl https://cut.radixyn.com/api/renders/r_...             # status and progress
curl -o video.mp4 https://cut.radixyn.com/api/renders/r_.../file
```

Other routes: `/api/info`, `/api/auth/*`, `/api/me`, `/api/projects` (save and load project JSON),
`/api/renders/{id}/cancel`, `/api/transcribe` (speech to text with word timings for an uploaded file), `/api/ai/edit` (a request and a
timeline summary in, checked edit steps out), `/api/ai/listen` (a short voice recording in, its words out), `/api/ai/translate` (caption lines in, the
same number of lines in another language out). Interactive docs at `/docs`.

## Plans (server exports only; browser editing and export are always free)

| Plan | Server render minutes a month | Caption minutes a month | Longest render | Tallest | Upload size | Files kept |
| --- | --- | --- | --- | --- | --- | --- |
| Free | 20 | 30 | 10 min | 1080p | 500 MB | 3 days |
| Pro | 300 | 600 | 60 min | 4K | 2 GB | 14 days |
| Max | 1000 | 2000 | 3 hours | 4K | 4 GB | 30 days |

Captioning the same file in the same language again costs nothing: the result is reused.

Change them in `app/plans.py` or with `RCUT_PLANS_JSON`. Plans are shared with the other Radixyn tools
(see SHARED_ACCOUNTS.md), so one Pro payment unlocks all of them.

## Honest limits

- AI editing has been tested against a fake DeepSeek here, not the real service: the first real requests may
  show steps it plans badly. It plans from captions text and file names, not by watching the pictures, so
  "cut the part where the dog runs" works only if someone says it or a file or marker is named for it.

- A browser tab has a few GB of memory: long 4K projects belong on the server export.
- Browsers can't play every format. Without a server, HEVC from some phones, ProRes, AVI and some MKV files
  still fail to import; with a server they import through an editing copy (see round 8), and those projects
  export on the server.
- Speech finding listens for loud stretches in clips marked Voice, so a voice clip with loud background noise can
  dip the music more than needed; mark such a clip as Effects, or lower the dip.
- Auto reframe follows edges and movement, not faces: with a busy background it may follow the background.
  The keyframes it makes can be adjusted by hand. Removing a background without a green screen needs a
  segmentation model and is not in this version.
- A clip playing backwards is silent in the preview (browsers can't play sound backwards); its sound is in both
  exports. On the server, a backwards clip is held in memory while it renders, so keep backwards clips under a
  minute or two. Backwards clips can't have a transition.
- Masks keep one shape for the whole clip: they move with the picture but can't be animated on their own yet.
  A clip joined to its neighbour by a transition always mixes normally (blend modes need the clip on its own).
- Ripple trims and slides move clips on the same track only. Clips on other tracks stay where they are, so
  check music and titles above a long ripple. Playing backwards with J, or faster than 2×, is silent.
- GIFs from the browser need WebCodecs (recent Chrome, Edge, Safari or Firefox); otherwise the server makes them.
  Stills in browsers without WebCodecs come from the preview, so they are only as sharp as the preview.
- Files uploaded to the server are removed after the plan's storage days without use (opening or saving a
  project that uses them counts as use). Projects themselves stay until you delete them.
- Noise removal works best on steady noise (hiss, fans, hum). Sudden noises like a door or a dog stay. The
  preview plays the EQ live but not the noise removal; use "Hear it cleaned" to check it.
- Recording needs microphone permission in the browser, and works best with headphones.
- Keyframes work on videos and pictures. Titles and captions keep their own in and out animations for now.
  Colour and effects stay the same for the whole clip. Transitions work between two pictures or videos on the
  same track.
- On the server, a moving clip that shrinks a lot during its movement can look slightly less smooth than in the
  browser, because each frame is drawn from one copy at the largest size it reaches.
- Blur and colour work on video frames, so in the browser preview they cost more on slow laptops. Browsers
  without canvas filters (older Safari) show the preview without blur; server exports still blur. Blur near the clip's edges differs slightly
  between the browser and the server.
- A transition needs footage on both sides: where a file has no more frames past a clip's edge, the first or
  last frame is held during the overlap, like Premiere and Resolve do.
- On server exports, the Pop title animation becomes a fade (rise, sink and fades match the preview).
- Automatic captions need the server: Whisper there is free but slow on a CPU (roughly half real time for the
  small model, slower for Urdu's medium model). Urdu accuracy from small Whisper models is modest; Gemini is better
  but costs a little per minute.
- The server renders all clips in one ffmpeg run, so very long timelines with hundreds of clips use a lot of
  memory on the server; up to 400 clips per server render.
- The editor works on tablets; on phones the screen is cramped.
