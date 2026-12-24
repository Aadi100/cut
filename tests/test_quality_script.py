"""The DeepSeek quality check grades plans sensibly (run here with a fake DeepSeek)."""
import importlib.util
import json
from pathlib import Path


def load():
    spec = importlib.util.spec_from_file_location("aiq", Path(__file__).resolve().parent.parent / "scripts" / "ai_quality_check.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def test_graders_reward_good_plans_and_not_empty_ones():
    m = load()
    fill = [[t - 0.05, t + 0.3] for t, _ in m.FILLERS]
    week = next(t for line in m.TR for t, w in line["words"] if w == "week")
    good = {"say": "ok", "ops": [{"op": "remove_ranges", "ranges": fill + [[week - 0.5, week + 1]]}], "publish": None}
    assert m.grade_fillers(good)[0] == 100
    assert m.grade_fillers({"say": "", "ops": [], "publish": None})[0] == 0
    short = {"say": "", "ops": [{"op": "keep_ranges", "ranges": [[2, 17]]}, {"op": "frame", "shape": "vertical"},
                                {"op": "add_captions", "language": "auto", "style": "bold"}]}
    assert m.grade_short(short)[0] == 100
    emph = {"say": "", "ops": [{"op": "emphasize", "words": ["20 kilos", "Lahore", "thirty days", "routine"], "color": "yellow"}]}
    assert m.grade_emphasize(emph)[0] == 100
    assert m.grade_thumbnail({"say": "", "ops": [{"op": "thumbnail", "at": 20, "text": "Lost 20 kilos", "shape": "landscape"}]})[0] == 100


def test_the_script_runs_end_to_end_with_a_fake_deepseek(monkeypatch, tmp_path, capsys):
    m = load()
    monkeypatch.setenv("DEEPSEEK_API_KEY", "test-key")
    answer = {"say": "Here you go.", "ops": [{"op": "fix_voice"}, {"op": "loudness", "target": "podcast"}], "needs_transcript": False}
    real = m.Planner.__init__

    def fake_init(self, settings, transport=None):
        real(self, settings, lambda url, body, headers, timeout: {
            "choices": [{"message": {"content": json.dumps(answer)}}], "usage": {"prompt_tokens": 900, "completion_tokens": 60}})
    monkeypatch.setattr(m.Planner, "__init__", fake_init)
    monkeypatch.setattr(m, "ROOT", tmp_path)
    monkeypatch.setattr("sys.argv", ["x", "--only", "8"])
    assert m.main() == 0
    out = capsys.readouterr().out
    assert "100/100" in out and "Tokens: 900 in, 60 out" in out
    saved = list((tmp_path / "reports").glob("ai_quality_*.json"))
    assert saved and json.loads(saved[0].read_text())["average"] == 100
