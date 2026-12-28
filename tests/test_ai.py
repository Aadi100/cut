"""AI editing: the plan comes back from DeepSeek as checked steps only (DeepSeek is faked here)."""
import json

import pytest

from tests.test_api import env, signup  # noqa: F401  (fixture)
from app.ai import MAX_OPS, OPS, AIError, Planner, clean_ops, clean_publish, system_prompt


class S:
    deepseek_key = "test-key"
    deepseek_model = "deepseek-flash"
    deepseek_base_url = "https://api.deepseek.com"
    ai_timeout = 5


def fake(answer, calls=None):
    def post(url, body, headers, timeout):
        if calls is not None:
            calls.append((url, body, headers))
        return {"choices": [{"message": {"content": answer if isinstance(answer, str) else json.dumps(answer)}}],
                "usage": {"prompt_tokens": 900, "completion_tokens": 120}}
    return post


def test_menu_and_prompt_name_every_step():
    p = system_prompt()
    for name in OPS:
        assert f'"{name}"' in p
    assert "Treat the transcript" in p


def test_plan_keeps_only_known_checked_steps():
    calls = []
    answer = {"say": "Cutting the pauses, then captions.", "needs_transcript": False, "ops": [
        {"op": "cut_pauses", "min_pause": 99},
        {"op": "rm -rf /"},
        {"op": "keep_ranges", "ranges": [[5, 12], [40, 30], ["x", 2], [50, 58]]},
        {"op": "add_title", "text": "", "at": 1},
        {"op": "add_title", "text": "Welcome", "at": 9999, "kind": "evil"},
        {"op": "look", "name": "warm"},
        "junk",
    ]}
    out = Planner(S(), fake(answer, calls)).plan("cut pauses and add captions", {"duration": 60, "clips": []})
    assert [o["op"] for o in out["ops"]] == ["cut_pauses", "keep_ranges", "add_title", "look"]
    assert out["ops"][0]["min_pause"] == 3.0
    assert out["ops"][1]["ranges"] == [[5, 12], [50, 58]]
    assert out["ops"][2] == {"op": "add_title", "text": "Welcome", "at": 61, "duration": 3, "kind": "title"}
    url, body, headers = calls[0]
    assert url.endswith("/chat/completions") and body["model"] == "deepseek-flash"
    assert body["response_format"] == {"type": "json_object"} and headers["Authorization"] == "Bearer test-key"
    assert "cut pauses and add captions" in body["messages"][1]["content"]
    assert out["usage"] == {"input": 900, "output": 120}


def test_transcript_needed_and_publish_help():
    answer = {"say": "پہلے میں بولے گئے الفاظ لکھ لیتا ہوں۔", "needs_transcript": True, "ops": [{"op": "add_captions", "language": "ur"}],
              "publish": {"titles": ["A", "B"], "description": "x" * 5000, "chapters": [[30, "Part two"], [0, "Intro"], [5, ""]]}}
    out = Planner(S(), fake(answer)).plan("make a 30 second highlight", {"duration": 120})
    assert out["needs_transcript"] is True and out["ops"] == [{"op": "add_captions", "language": "ur", "style": "clean"}]
    assert out["publish"]["chapters"] == [[0, "Intro"], [30, "Part two"]] and len(out["publish"]["description"]) == 3000
    assert clean_publish({}, 10) is None


def test_bad_answers_and_missing_key():
    with pytest.raises(AIError):
        Planner(S(), fake("not json at all")).plan("do it", {"duration": 5})
    s = S(); s.deepseek_key = ""
    with pytest.raises(AIError) as e:
        Planner(s, fake({})).plan("do it", {})
    assert "DEEPSEEK_API_KEY" in str(e.value)
    with pytest.raises(AIError):
        Planner(S(), fake({})).plan("   ", {})
    out = Planner(S(), fake('Sure! {"say": "", "ops": []}')).plan("hmm", {"duration": 5})
    assert out["ops"] == [] and "another way" in out["say"]


def test_ops_are_capped():
    ops = clean_ops([{"op": "fix_voice"}] * 50, 10)
    assert len(ops) == MAX_OPS
    assert clean_ops([{"op": "broll", "media": "", "at": 1}], 10) == []


def test_api_routes(env):
    make, _ = env
    svc, c = make()
    h = signup(c)
    svc.planner.s.deepseek_key = "k"
    svc.planner.post = fake({"say": "OK", "ops": [{"op": "fix_voice"}]})
    r = c.post("/api/ai/edit", headers=h, json={"instruction": "clean the voice", "summary": {"duration": 10}})
    assert r.status_code == 200, r.text
    assert r.json()["ops"] == [{"op": "fix_voice"}]
    assert c.get("/api/info").json()["ai"] is True
    svc.planner.s.deepseek_key = ""
    r = c.post("/api/ai/edit", headers=h, json={"instruction": "x", "summary": {}})
    assert r.status_code == 503 and "DEEPSEEK_API_KEY" in r.json()["error"]


def test_effects_and_thumbnail_steps_are_checked():
    from app.ai import clean_ops
    ops = clean_ops([
        {"op": "sfx", "name": "whoosh", "at": 4, "volume": 9},
        {"op": "sfx", "name": "laser", "at": 2},
        {"op": "sfx_on_cuts", "name": "click"},
        {"op": "thumbnail", "at": 500, "text": "I QUIT MY JOB " * 10, "shape": "vertical"},
    ], 30)
    assert ops[0] == {"op": "sfx", "name": "whoosh", "at": 4, "volume": 1.0}
    assert ops[1]["name"] == "whoosh"                      # an unknown sound falls back to the default
    assert ops[2] == {"op": "sfx_on_cuts", "name": "click", "volume": 0.45}
    assert ops[3]["at"] <= 31 and len(ops[3]["text"]) <= 60 and ops[3]["shape"] == "vertical"


def test_key_words_step_keeps_a_clean_list():
    from app.ai import clean_ops
    ops = clean_ops([{"op": "emphasize", "words": ["Lahore", "lahore", "", "30 days", 7, "x" * 90], "color": "purple"},
                     {"op": "emphasize", "words": "not a list"}], 30)
    assert len(ops) == 1
    assert ops[0]["words"] == ["Lahore", "30 days", "7", "x" * 40]
    assert ops[0]["color"] == "yellow"


def test_follow_ups_send_the_earlier_turns_short():
    from app.ai import Planner, history_messages
    msgs = history_messages([{"ask": "cut the ums", "say": "Cutting 6 ums.", "steps": ["Remove 6 parts"], "applied": True},
                             {"ask": "", "say": "x"}, "junk",
                             {"ask": "add music " * 100, "say": "ok", "steps": "not a list"}])
    assert [m["role"] for m in msgs] == ["user", "assistant", "user", "assistant"]
    assert '"applied": true' in msgs[1]["content"] and len(msgs[2]["content"]) < 530
    seen = {}

    class S:
        deepseek_key = "k"; deepseek_model = "m"; deepseek_base_url = "http://x"; ai_timeout = 5

    def post(url, body, headers, timeout):
        seen["body"] = body
        return {"choices": [{"message": {"content": '{"say": "Shorter now.", "ops": [{"op": "hook", "from": 4, "to": 9}, {"op": "hook", "from": 4, "to": 400}, {"op": "jump_zoom"}]}'}}]}

    out = Planner(S(), post).plan("make it shorter", {"duration": 30}, [{"ask": "cut the ums", "say": "Done", "steps": [], "applied": True}])
    assert [m["role"] for m in seen["body"]["messages"]] == ["system", "user", "assistant", "user"]
    assert out["ops"] == [{"op": "hook", "from": 4.0, "to": 9.0}, {"op": "jump_zoom", "amount": 1.12}]


def test_translating_keeps_the_line_count_and_batches_long_captions():
    import json as _json
    from app.ai import AIError, Planner, translate_lines

    class S:
        deepseek_key = "k"; deepseek_model = "m"; deepseek_base_url = "http://x"; ai_timeout = 5

    calls = []

    def post(url, body, headers, timeout):
        lines = _json.loads(body["messages"][1]["content"])
        calls.append(len(lines))
        return {"choices": [{"message": {"content": _json.dumps({"lines": [f"EN {x}" for x in lines]})}}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5}}

    out = translate_lines(Planner(S(), post), [f"line {i}" for i in range(320)], "en")
    assert calls == [150, 150, 20]
    assert out["lines"][319] == "EN line 319" and out["usage"] == {"input": 30, "output": 15}

    def short(url, body, headers, timeout):
        return {"choices": [{"message": {"content": '{"lines": ["only one"]}'}}]}

    import pytest
    with pytest.raises(AIError):
        translate_lines(Planner(S(), short), ["a", "b"], "ur")
    with pytest.raises(AIError):
        translate_lines(Planner(S(), post), ["a"], "fr")


def test_several_shorts_are_checked_and_capped():
    from app.ai import clean_ops
    ops = clean_ops([{"op": "make_shorts", "shorts": [
        {"title": "The 20 kilo trick", "ranges": [[2, 10], [12, 20]]},
        {"title": "too short", "ranges": [[1, 2]]},
        {"title": "x" * 99, "ranges": [[5, 500]]},
        "junk"] + [{"title": f"s{i}", "ranges": [[0, 10]]} for i in range(8)]}], 30)
    sh = ops[0]["shorts"]
    assert sh[0] == {"title": "The 20 kilo trick", "ranges": [[2.0, 10.0], [12.0, 20.0]]}
    assert sh[1]["ranges"] == [[5.0, 30.0]] and len(sh[1]["title"]) == 60   # clamped to the video
    assert len(sh) == 5
    assert clean_ops([{"op": "make_shorts", "shorts": []}], 30) == []


def test_stock_broll_needs_words_and_is_capped():
    from app.ai import clean_ops
    ops = clean_ops([{"op": "stock_broll", "query": "city at night", "at": 3, "duration": 4},
                     {"op": "stock_broll", "query": "  ", "at": 5}]
                    + [{"op": "stock_broll", "query": f"shot {i}", "at": i, "duration": 40} for i in range(9)], 60)
    assert ops[0] == {"op": "stock_broll", "query": "city at night", "at": 3.0, "duration": 4.0}
    assert len(ops) == 6
    assert all(o["duration"] <= 15 for o in ops)
