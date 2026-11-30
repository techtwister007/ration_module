"""Animated emoji captions: an emoji pops in above the caption on words that carry emotion.

libass can't draw colour emoji, so each emoji is rendered to a PNG with Pillow (Noto Color
Emoji) and overlaid by ffmpeg with a pop + settle animation. The editor preview mirrors it."""
import re
from functools import lru_cache
from pathlib import Path

from ..providers.base import Word

# keyword -> emoji (English + Hindi/Hinglish). Stems match word starts ("invest" matches "investing").
KEYWORDS: dict[str, str] = {
    "money": "💰", "paisa": "💰", "paise": "💰", "rupee": "💰", "rupay": "💰", "cash": "💵", "rich": "🤑", "salary": "💵",
    "invest": "📈", "stock": "📈", "growth": "📈", "grow": "🌱", "profit": "📈", "loss": "📉", "crash": "📉",
    "fire": "🔥", "hot": "🔥", "insane": "🤯", "crazy": "🤯", "mind": "🤯", "shock": "😱", "scary": "😱", "fear": "😨",
    "love": "❤️", "pyaar": "❤️", "heart": "❤️", "happy": "😄", "khush": "😄", "laugh": "😂", "funny": "😂", "joke": "😂",
    "sad": "😢", "cry": "😭", "angry": "😡", "gussa": "😡", "secret": "🤫", "truth": "💯", "sach": "💯", "real": "💯",
    "idea": "💡", "think": "🤔", "why": "🤔", "kyun": "🤔", "question": "❓", "learn": "📚", "study": "📚", "book": "📚",
    "time": "⏰", "fast": "⚡", "quick": "⚡", "power": "⚡", "energy": "⚡", "strong": "💪", "gym": "💪", "work": "💼",
    "business": "💼", "job": "💼", "goal": "🎯", "target": "🎯", "win": "🏆", "success": "🏆", "best": "🏆", "first": "🥇",
    "mistake": "❌", "galti": "❌", "wrong": "❌", "never": "🚫", "stop": "🛑", "right": "✅", "correct": "✅", "yes": "✅",
    "food": "🍔", "khana": "🍛", "eat": "🍽️", "coffee": "☕", "chai": "☕", "health": "🩺", "doctor": "🩺", "sleep": "😴",
    "phone": "📱", "app": "📱", "internet": "🌐", "world": "🌍", "india": "🇮🇳", "travel": "✈️", "car": "🚗", "home": "🏠",
    "family": "👨‍👩‍👧", "friend": "🤝", "dost": "🤝", "team": "🤝", "god": "🙏", "bhagwan": "🙏", "thank": "🙏",
    "music": "🎵", "song": "🎵", "game": "🎮", "camera": "🎥", "video": "🎬", "million": "🚀", "lakh": "🚀", "crore": "🚀",
    "rocket": "🚀", "future": "🔮", "dream": "✨", "magic": "✨", "star": "⭐", "big": "🐘", "small": "🤏", "brain": "🧠",
    "smart": "🧠", "attention": "👀", "look": "👀", "watch": "👀", "dekho": "👀", "listen": "👂", "talk": "🗣️", "baat": "🗣️",
}
_STEMS = sorted(KEYWORDS, key=len, reverse=True)


def emoji_for(word: str) -> str | None:
    w = re.sub(r"[^\w]", "", word.lower())
    if len(w) < 3:
        return None
    for k in _STEMS:
        if w == k or (len(k) >= 4 and w.startswith(k)):
            return KEYWORDS[k]
    return None


def plan_emojis(words_rel: list[Word], duration: float, min_gap: float = 3.5, max_n: int = 12) -> list[dict]:
    """Keyword-based placement: at most one emoji every `min_gap` seconds, never in the first second."""
    out: list[dict] = []
    for s, _, w in words_rel:
        e = emoji_for(w)
        if not e or s < 0.8 or s > duration - 0.6:
            continue
        if out and s - out[-1]["t"] < min_gap:
            continue
        out.append({"t": round(s, 2), "e": e, "word": w.strip(".,!?")})
        if len(out) >= max_n:
            break
    return out


EMOJI_PROMPT = """You add emoji to short-video captions like top creators do: ONE emoji on a word that carries emotion
or a concrete object, roughly every 3-5 seconds, never in the first second. Choose expressive, common emoji.
Return ONLY JSON: {"emojis":[{"t": start_time_of_the_word_in_seconds, "e": "🔥", "word": "the word"}]}"""


def plan_emojis_llm(words_rel: list[Word], duration: float) -> list[dict]:
    from ..providers.ai import llm_json

    lines = " ".join(f"[{w[0]:.1f}]{w[2]}" for w in words_rel)[:7000]
    res = llm_json(EMOJI_PROMPT, f"Clip length: {duration:.0f}s\nWords with start times:\n{lines}", 0.5)
    starts = [w[0] for w in words_rel]
    out = []
    for it in res.get("emojis", []):
        try:
            t, e = float(it["t"]), str(it["e"])[:8]
        except (KeyError, TypeError, ValueError):
            continue
        if not e or t < 0.8 or t > duration - 0.6 or (out and t - out[-1]["t"] < 2.5):
            continue
        t = min(starts, key=lambda x: abs(x - t)) if starts else t  # snap to a real word
        out.append({"t": round(t, 2), "e": e, "word": str(it.get("word", ""))[:30]})
    return out[:14]


FONT_CANDIDATES = ["/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf", "/usr/share/fonts/noto/NotoColorEmoji.ttf",
                   "/System/Library/Fonts/Apple Color Emoji.ttc"]


@lru_cache(maxsize=1)
def _font_path() -> str | None:
    return next((p for p in FONT_CANDIDATES if Path(p).exists()), None)


def available() -> bool:
    return _font_path() is not None


def emoji_png(e: str, out: Path) -> Path:
    """Render one emoji to a transparent PNG (~136 px; scaled by ffmpeg)."""
    from PIL import Image, ImageDraw, ImageFont

    font = ImageFont.truetype(_font_path(), 109)  # Noto Color Emoji only has a 109 px bitmap strike
    im = Image.new("RGBA", (160, 150), (0, 0, 0, 0))
    ImageDraw.Draw(im).text((8, 4), e, font=font, embedded_color=True)
    bbox = im.getbbox()
    if bbox:
        im = im.crop(bbox)
    im.save(out)
    return out


def overlay_graph(last: str, items: list[dict], first_input: int, W: int, H: int, cap_pos: float, cap_fs: int,
                  tmp: Path) -> tuple[str, list[str], str]:
    """Filter graph that pops each emoji in above the caption. Returns (graph, extra ffmpeg inputs, last label)."""
    inputs: list[str] = []
    graph = ""
    size = int(min(W, H) * 0.2)
    y_base = int(H * cap_pos - cap_fs * 2.5 - size)  # above the caption block (up to two lines)
    y_base = max(int(H * 0.08), y_base)
    for k, it in enumerate(items):
        png = emoji_png(it["e"], tmp / f"emoji{k}.png")
        t0, dur = float(it["t"]), float(it.get("dur", 1.3))
        idx = first_input + k
        inputs += ["-loop", "1", "-t", f"{t0 + dur:.2f}", "-i", str(png)]
        # pop: 0 -> 115% -> 100% in 0.25 s, tiny float afterwards
        sc = (f"{size}*if(lt(t-{t0:.2f},0.15),max((t-{t0:.2f})/0.15*1.15,0.05),"
              f"if(lt(t-{t0:.2f},0.25),1.15-(t-{t0:.2f}-0.15)*1.5,1))")
        graph += (f";[{idx}:v]format=rgba,scale=w='{sc}':h=-1:eval=frame[em{k}];"
                  f"[{last}][em{k}]overlay=x='(W-w)/2':y='{y_base}+({size}-h)/2-6*sin((t-{t0:.2f})*5)':"
                  f"enable='between(t,{t0:.2f},{t0 + dur:.2f})':eof_action=pass[ev{k}]")
        last = f"ev{k}"
    return graph, inputs, last
