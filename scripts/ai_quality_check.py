"""Send sample editing requests to the real DeepSeek and grade the plans it returns.

Run it on your own computer, from the radixyn-cut folder, with your key in .env (DEEPSEEK_API_KEY=...):

    python scripts/ai_quality_check.py            # all 12 cases, about 12 requests
    python scripts/ai_quality_check.py --only 3   # one case

Each case is a made-up timeline (clips, shots, a transcript with word times) and a request, typed the way people
type them, in English and Urdu. The plan goes through the same checks as in the editor, then this script grades
it: the right kinds of step, times that make sense, filler words actually cut, a highlight close to the length
asked, and so on. It prints a score out of 100 per case and saves the answers in reports/ for fixing prompts.
It costs a few cents at most; the report shows the tokens used.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.ai import AIError, Planner  # noqa: E402
from app.config import Settings, load_dotenv  # noqa: E402

# ---- sample timelines ----------------------------------------------------------------------------
TALK = "So um today I want to show you how I lost 20 kilos in Lahore. Uh it took me thirty days. Like, you know, " \
       "the first week was hard. The first week was really hard. But then I found a routine that works. " \
       "And honestly the best part is you don't need a gym. Okay so let's start with breakfast."


def words(text: str, start: float = 0.5, per: float = 0.36):
    out, t = [], start
    for w in text.split():
        out.append([round(t, 2), w])
        t += per + (0.25 if w.endswith(".") else 0)
    return out


def transcript(text: str):
    ws = words(text)
    lines, cur = [], []
    for t, w in ws:
        cur.append([t, w])
        if w.endswith(".") or len(cur) >= 9:
            lines.append({"t": cur[0][0], "end": round(cur[-1][0] + 0.35, 2), "text": " ".join(x[1] for x in cur), "words": cur})
            cur = []
    if cur:
        lines.append({"t": cur[0][0], "end": round(cur[-1][0] + 0.35, 2), "text": " ".join(x[1] for x in cur), "words": cur})
    return lines


TR = transcript(TALK)
DUR = round(TR[-1]["end"] + 1, 2)
FILLERS = [(t, w) for line in TR for t, w in line["words"] if w.strip(",.").lower() in ("um", "uh", "like")]


def summary(**extra):
    base = {
        "duration": DUR, "frame": "1920x1080", "fps": 30, "playhead": 0,
        "tracks": [{"id": "trk_v1", "kind": "video", "name": "Video 1"}, {"id": "trk_a1", "kind": "audio", "name": "Audio 1"}],
        "clips": [{"id": "clp_1", "track": "trk_v1", "start": 0, "end": DUR, "kind": "video", "file": "vlog-lahore.mp4", "sound": "voice",
                   "shots": [{"t": 0, "end": 18, "motion": "calm"}, {"t": 18, "end": 30, "motion": "busy"}, {"t": 30, "end": DUR, "motion": "still"}]}],
        "library": [{"name": "vlog-lahore.mp4", "kind": "video", "seconds": DUR, "onTimeline": True},
                    {"name": "chill beat.mp3", "kind": "audio", "seconds": 120, "onTimeline": False},
                    {"name": "food street drone.mp4", "kind": "video", "seconds": 14, "onTimeline": False}],
        "transcript": TR, "markers": [], "loudness": "off",
    }
    base.update(extra)
    return base


def ops_named(plan, name):
    return [o for o in plan["ops"] if o["op"] == name]


def grade_fillers(plan):
    rs = [r for o in ops_named(plan, "remove_ranges") for r in o["ranges"]]
    if ops_named(plan, "cut_fillers"):
        # the editor cuts the fillers itself; the earlier take still needs a remove_ranges
        week = next(t for line in TR for t, w in line["words"] if w == "week")
        retake = any(a <= week <= b for a, b in rs)
        return (85 + (15 if retake else 0)), f"cut_fillers used{', earlier take removed' if retake else ''}"
    if not rs:
        return 0, "no cut_fillers or remove_ranges step"
    hit = sum(any(a - 0.15 <= t <= b + 0.1 for a, b in rs) for t, _ in FILLERS)
    total = sum(b - a for a, b in rs)
    score = 60 * hit / len(FILLERS) + (25 if total < 12 else 0)
    # the repeated line: "The first week was hard." should go, the second take stays
    week = next(t for line in TR for t, w in line["words"] if w == "week")   # "week" in the first take
    score += 15 if any(a <= week <= b for a, b in rs) else 0
    return round(score), f"{hit}/{len(FILLERS)} filler words cut, {total:.1f} s removed"


def grade_short(plan):
    keep = [r for o in ops_named(plan, "keep_ranges") for r in o["ranges"]]
    if not keep:
        return 0, "no keep_ranges step"
    total = sum(b - a for a, b in keep)
    score = 50 if 10 <= total <= 20 else 25 if 6 <= total <= 25 else 0
    score += 25 if any(o["shape"] == "vertical" for o in ops_named(plan, "frame")) else 0
    score += 25 if ops_named(plan, "add_captions") or ops_named(plan, "emphasize") else 0
    return score, f"keeps {total:.1f} s"


def expect(*names, bonus=None):
    def g(plan):
        got = {o["op"] for o in plan["ops"]}
        hit = [n for n in names if n in got]
        score = round(100 * len(hit) / len(names))
        if bonus:
            score = min(100, score + bonus(plan))
        return score, f"steps: {', '.join(o['op'] for o in plan['ops']) or 'none'}"
    return g


def grade_emphasize(plan):
    ws = [w for o in ops_named(plan, "emphasize") for w in o["words"]]
    if not ws:
        return 0, "no emphasize step"
    text = TALK.lower()
    real = [w for w in ws if w.lower().strip(",.!") in text]
    junk = [w for w in ws if w.lower() in ("um", "uh", "like", "so", "the", "and")]
    score = round(70 * len(real) / len(ws)) + (30 if not junk and 3 <= len(ws) <= 25 else 0)
    return score, f"{len(ws)} words, {len(real)} found in the transcript"


def grade_thumbnail(plan):
    th = ops_named(plan, "thumbnail")
    if not th:
        return 0, "no thumbnail step"
    o = th[0]
    score = 40 + (30 if 18 <= o["at"] < 30 else 10) + (30 if 2 <= len(o["text"].split()) <= 6 else 0)
    return score, f"at {o['at']} s, text {o['text']!r}"


def grade_question(plan):
    return (100 if not plan["ops"] and "?" in plan["say"] else 30), f"say: {plan['say'][:80]!r}"


def grade_publish(plan):
    pub = plan.get("publish") or {}
    score = (30 if pub.get("titles") else 0) + (30 if pub.get("description") else 0) + \
            (40 if pub.get("chapters") and pub["chapters"][0]["t"] == 0 else 0)
    return score, f"{len(pub.get('titles') or [])} titles, {len(pub.get('chapters') or [])} chapters"


CASES = [
    ("Cut the ums, uhs and the line I said twice", summary(), grade_fillers),
    ("Make a 15 second vertical short of the best part with captions", summary(), grade_short),
    ("ums aur uhs nikal do aur jo line do baar boli hai woh bhi", summary(), grade_fillers),
    ("Make it a fast YouTube style edit with sound effects and music", summary(),
     expect("remove_ranges", "zoom_punch", "sfx", "music", "loudness")),
    ("Colour the important words in the captions", summary(clips=summary()["clips"] + [{"id": "clp_c", "track": "trk_v0", "start": 0, "end": DUR, "kind": "captions"}]),
     grade_emphasize),
    ("Make a thumbnail for YouTube", summary(), grade_thumbnail),
    ("Show the drone shot when I say Lahore and put chill music under everything", summary(),
     expect("broll", "music", bonus=lambda p: 0)),
    ("Clean up my voice and make it ready for a podcast", summary(), expect("fix_voice", "loudness")),
    ("Write titles, a description and chapters for YouTube", summary(), grade_publish),
    ("Ask people to subscribe near the end", summary(),
     lambda p: ((60 if ops_named(p, "call_to_action") else 0) + (40 if any(o["at"] >= DUR - 12 for o in ops_named(p, "call_to_action")) else 0),
                f"steps: {', '.join(o['op'] for o in p['ops']) or 'none'}")),
    ("Review my edit and fix what is weak", summary(),
     lambda p: (min(100, 25 * len({o["op"] for o in p["ops"]} & {"remove_ranges", "add_captions", "emphasize", "hook", "loudness", "fix_voice"})),
                f"steps: {', '.join(o['op'] for o in p['ops']) or 'none'}; say: {p['say'][:60]!r}")),
    ("Make 3 vertical shorts from the best moments", summary(),
     lambda p: ((50 if ops_named(p, "make_shorts") else 0)
                + (50 if any(2 <= len(o["shorts"]) <= 5 and all(10 <= sum(b - a for a, b in s["ranges"]) <= 70 for s in o["shorts"])
                             for o in ops_named(p, "make_shorts")) else 0),
                f"steps: {', '.join(o['op'] for o in p['ops']) or 'none'}")),
    ("Match the colours of all my clips to the first shot", summary(), expect("match_color")),
    ("Add stock B-roll where I mention places and food", summary(stock_footage=True),
     lambda p: ((60 if ops_named(p, "stock_broll") else 0)
                + (40 if ops_named(p, "stock_broll") and all(1 <= len(o["query"].split()) <= 5 for o in ops_named(p, "stock_broll")) else 0),
                f"queries: {[o['query'] for o in ops_named(p, 'stock_broll')]}")),
    ("Switch the cameras to whoever is talking", summary(clips=summary()["clips"] + [
        {"id": "clp_2", "track": "trk_v2", "start": 0, "end": DUR, "kind": "video", "file": "guest-cam.mp4", "sound": "voice"}]),
     expect("switch_speakers")),
    ("make it better", summary(), lambda p: (100 if p["ops"] or "?" in p["say"] else 0, f"{len(p['ops'])} steps; say: {p['say'][:60]!r}")),
]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", type=int, help="run one case by its number")
    args = ap.parse_args()
    load_dotenv(str(ROOT / ".env"))
    planner = Planner(Settings())
    if not planner.ready:
        print("Add DEEPSEEK_API_KEY=... to the .env file in the radixyn-cut folder first.")
        return 2
    results, tokens = [], [0, 0]
    for i, (ask, summ, grade) in enumerate(CASES, 1):
        if args.only and i != args.only:
            continue
        t0 = time.time()
        try:
            plan = planner.plan(ask, summ)
            score, why = grade(plan)
            tokens[0] += plan["usage"]["input"]; tokens[1] += plan["usage"]["output"]
        except AIError as e:
            plan, score, why = None, 0, f"error: {e}"
        except Exception as e:  # a grading slip shouldn't hide the other cases
            score, why = 0, f"grading failed: {e}"
        secs = time.time() - t0
        print(f"{i:2}. {score:3}/100  {secs:4.1f}s  {ask}\n            {why}")
        results.append({"case": i, "ask": ask, "score": score, "why": why, "seconds": round(secs, 1), "plan": plan})
    if not results:
        print("No case with that number.")
        return 1
    avg = round(sum(r["score"] for r in results) / len(results))
    print(f"\nAverage {avg}/100 over {len(results)} case(s). Tokens: {tokens[0]} in, {tokens[1]} out.")
    out = ROOT / "reports"
    out.mkdir(exist_ok=True)
    path = out / f"ai_quality_{time.strftime('%Y%m%d-%H%M')}.json"
    path.write_text(json.dumps({"average": avg, "tokens": tokens, "model": planner.s.deepseek_model, "results": results},
                               ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Saved {path.relative_to(ROOT)}. Send it to Claude to tune the prompts.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
