from app.engine.captions import TEMPLATES, build_ass
from app.engine.reframe import crop_x_expr, plan_shots
from app.engine.render import out_size
from app.pipeline import dedupe, snap
from app.providers.ai import HeuristicPicker, parse_ts, transcript_lines
from app.providers.base import ClipSuggestion, Meta
from app.providers.youtube import _iso_duration, json3_to_words, parse_video_id


def test_parse_video_id():
    for u in ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10", "https://youtu.be/dQw4w9WgXcQ",
              "https://youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ", "https://m.youtube.com/live/dQw4w9WgXcQ?x=1"]:
        assert parse_video_id(u) == "dQw4w9WgXcQ"
    assert parse_video_id("https://example.com") is None


def test_iso_duration():
    assert _iso_duration("PT1H2M3S") == 3723
    assert _iso_duration("PT45S") == 45


def test_json3_auto_word_offsets():
    data = {"events": [
        {"tStartMs": 1000, "dDurationMs": 3000, "segs": [{"utf8": "hello"}, {"utf8": " world", "tOffsetMs": 500},
                                                       {"utf8": " again", "tOffsetMs": 1200}]},
        {"tStartMs": 4000, "dDurationMs": 2000, "segs": [{"utf8": "\n"}]},
        {"tStartMs": 4100, "dDurationMs": 2000, "segs": [{"utf8": "next line."}]},
    ]}
    w = json3_to_words(data)
    assert [x[2] for x in w] == ["hello", "world", "again", "next", "line."]
    assert w[1][0] == 1.5 and w[0][1] == 1.5
    assert w[3][0] >= 4.1


def test_parse_ts_and_lines():
    assert parse_ts("1:05") == 65 and parse_ts("1:00:05") == 3605 and parse_ts(12) == 12
    words = [(i * 0.5, i * 0.5 + 0.4, f"w{i}." if i % 10 == 9 else f"w{i}") for i in range(60)]
    lines = transcript_lines(words)
    assert lines[0].startswith("[0:00]") and len(lines) >= 3


def test_ass_has_highlight_and_watermark():
    words = [(0.0, 0.4, "hello"), (0.4, 0.9, "world"), (0.9, 1.5, "again")]
    ass = build_ass(words, 720, 1280, "karaoke", hook="Big hook", watermark="Made with X", duration=2)
    assert "PlayResX: 720" in ass and "HELLO" in ass and "Big hook" in ass and "Made with X" in ass
    assert ass.count("Dialogue: 0,") == 3
    assert "\\c&H0000E5FF" in ass  # yellow highlight in BGR
    none = build_ass(words, 720, 1280, "none")
    assert "Dialogue: 0," not in none
    assert set(TEMPLATES) >= {"karaoke", "beast", "minimal"}


def test_out_size():
    assert out_size("9:16", 1080) == (1080, 1920)
    assert out_size("16:9", 720) == (1280, 720)
    assert out_size("1:1", 720) == (720, 720)


def test_plan_shots_stable_and_cuts():
    track = [(i / 3, 0.3) for i in range(9)] + [(3 + i / 3, None) for i in range(3)] + \
            [(4 + i / 3, 0.75) for i in range(9)]
    shots = plan_shots(track, crop_frac=0.32)
    assert len(shots) == 2 and shots[0][1] < 0.4 and shots[1][1] > 0.6
    expr = crop_x_expr(shots, 1920, 608)
    assert expr.startswith("if(lt(t,") and expr.count("if(") == 1
    assert plan_shots([(0, None)], 0.3) == [(0.0, 0.5)]


def test_snap_and_dedupe():
    words = [(i * 0.5, i * 0.5 + 0.45, "end." if i % 12 == 11 else "word") for i in range(400)]
    s = snap(ClipSuggestion(start=10.2, end=40.1, title="x", score=80), words, 15, 90, 200)
    assert s and abs(s.start - 10.0) < 0.6 and s.end - s.start >= 15
    c = [ClipSuggestion(start=0, end=30, title="a", score=90), ClipSuggestion(start=5, end=35, title="b", score=80),
         ClipSuggestion(start=40, end=70, title="c", score=70)]
    assert [x.title for x in dedupe(c, 5)] == ["a", "c"]


def test_heuristic_picker():
    text = ("Here is the biggest mistake people make with money. Nobody tells you this secret. "
            "You must start early. Why does it work? Because compounding is insane! ").split()
    words = [(i * 0.4, i * 0.4 + 0.35, text[i % len(text)]) for i in range(600)]
    clips = HeuristicPicker().pick(words, Meta(video_id="x"), {"clip_length": "medium", "max_clips": 5})
    assert 1 <= len(clips) <= 5
    for c in clips:
        assert 30 * 0.9 <= c.end - c.start <= 60 + 1
