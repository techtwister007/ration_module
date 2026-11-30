"""Animated caption templates -> ASS subtitles (burned in by libass).

TEMPLATES is the single source of truth: the API serves it to the PWA so the live
preview and the final render use identical parameters."""
from ..providers.base import Word

TEMPLATES: dict[str, dict] = {
    "karaoke": {"name": "Karaoke", "font": "Inter", "weight": 900, "size": 0.058, "color": "#FFFFFF",
                "highlight": "#FFE500", "outline": "#000000", "outline_w": 0.006, "shadow": 0, "upper": True,
                "words": 3, "pos": 0.70, "anim": "pop", "box": False},
    "beast": {"name": "Beast", "font": "Inter", "weight": 900, "size": 0.072, "color": "#FFFFFF",
              "highlight": "#22FF55", "outline": "#000000", "outline_w": 0.009, "shadow": 0.004, "upper": True,
              "words": 2, "pos": 0.62, "anim": "pop", "box": False},
    "glow": {"name": "Neon Glow", "font": "Inter", "weight": 800, "size": 0.056, "color": "#FFFFFF",
             "highlight": "#FF3DCB", "outline": "#7A00FF", "outline_w": 0.004, "shadow": 0, "upper": False,
             "words": 3, "pos": 0.70, "anim": "pop", "box": False, "blur": 3},
    "boxed": {"name": "Boxed", "font": "Inter", "weight": 700, "size": 0.046, "color": "#FFFFFF",
              "highlight": "#FFFFFF", "outline": "#000000", "outline_w": 0.012, "shadow": 0, "upper": False,
              "words": 5, "pos": 0.74, "anim": "none", "box": True, "box_color": "#000000"},
    "minimal": {"name": "Minimal", "font": "Inter", "weight": 600, "size": 0.042, "color": "#FFFFFF",
                "highlight": "#FFFFFF", "outline": "#000000", "outline_w": 0.002, "shadow": 0.003,
                "upper": False, "words": 6, "pos": 0.80, "anim": "none", "box": False},
    "classic": {"name": "Classic Yellow", "font": "Inter", "weight": 800, "size": 0.05, "color": "#FFE500",
                "highlight": "#FFFFFF", "outline": "#000000", "outline_w": 0.006, "shadow": 0, "upper": False,
                "words": 4, "pos": 0.72, "anim": "none", "box": False},
    "fire": {"name": "Fire", "font": "Inter", "weight": 900, "size": 0.064, "color": "#FFFFFF",
             "highlight": "#FF6A00", "outline": "#000000", "outline_w": 0.008, "shadow": 0.004, "upper": True,
             "words": 2, "pos": 0.55, "anim": "pop", "box": False},
    "highlight": {"name": "Highlight", "font": "Inter", "weight": 900, "size": 0.056, "color": "#FFFFFF",
                  "highlight": "#FFFFFF", "outline": "#000000", "outline_w": 0.005, "shadow": 0, "upper": True,
                  "words": 3, "pos": 0.68, "anim": "box", "box": False, "mark": "#7C3AED"},
    "bounce": {"name": "Bounce", "font": "Inter", "weight": 900, "size": 0.062, "color": "#FFFFFF",
               "highlight": "#FFD400", "outline": "#000000", "outline_w": 0.008, "shadow": 0.003, "upper": True,
               "words": 3, "pos": 0.66, "anim": "bounce", "box": False},
    "punch": {"name": "Punch", "font": "Inter", "weight": 900, "size": 0.09, "color": "#FFFFFF",
              "highlight": "#FFFFFF", "outline": "#000000", "outline_w": 0.011, "shadow": 0.005, "upper": True,
              "words": 1, "pos": 0.58, "anim": "bounce", "box": False, "alt": "#3BFF6A"},
    "typewriter": {"name": "Typewriter", "font": "Inter", "weight": 700, "size": 0.048, "color": "#FFFFFF",
                   "highlight": "#FFFFFF", "outline": "#000000", "outline_w": 0.004, "shadow": 0.003, "upper": False,
                   "words": 6, "pos": 0.74, "anim": "type", "box": False},
    "none": {"name": "No captions", "font": "Inter", "weight": 700, "size": 0.05, "color": "#FFFFFF",
             "highlight": "#FFFFFF", "outline": "#000000", "outline_w": 0.0, "shadow": 0, "upper": False,
             "words": 4, "pos": 0.7, "anim": "none", "box": False, "hidden": True},
}

_WEIGHT_FAMILY = {900: "Inter Black", 800: "Inter ExtraBold", 700: "Inter", 600: "Inter SemiBold"}


def _ass_color(hex_: str, alpha: int = 0) -> str:
    h = hex_.lstrip("#")
    r, g, b = h[0:2], h[2:4], h[4:6]
    return f"&H{alpha:02X}{b}{g}{r}".upper()


def _ts(t: float) -> str:
    t = max(t, 0)
    h, rem = divmod(t, 3600)
    m, s = divmod(rem, 60)
    return f"{int(h)}:{int(m):02d}:{s:05.2f}"


def _esc(text: str) -> str:
    return text.replace("\\", "\\\\").replace("{", "(").replace("}", ")").replace("\n", " ")


def build_ass(words: list[Word], width: int, height: int, template: str = "karaoke", *, hook: str = "",
              hook_seconds: float = 3.0, watermark: str = "", overrides: dict | None = None,
              duration: float | None = None, keywords: list[str] | None = None, accent: str = "",
              cta: str = "", cta_seconds: float = 2.5, font_family: str = "",
              mid_ranges: list[tuple[float, float]] | None = None) -> str:
    """words are relative to the clip start (seconds)."""
    t = dict(TEMPLATES.get(template, TEMPLATES["karaoke"]))
    t.update({k: v for k, v in (overrides or {}).items() if v not in (None, "")})
    base = min(width, height)  # sizes relative to the short side keep 9:16 and 16:9 consistent
    fs = int(t["size"] * (height if height > width else base * 1.25))
    outline = max(int(t["outline_w"] * base * 1.6), 0)
    shadow = int(t.get("shadow", 0) * base * 1.6)
    family = font_family or _WEIGHT_FAMILY.get(int(t.get("weight", 700)), "Inter")
    margin_v = int(height * (1 - float(t["pos"])))
    border_style = 3 if t.get("box") else 1
    back = _ass_color(t.get("box_color", "#000000"), 0x40) if t.get("box") else _ass_color("#000000", 0x80)
    hook_fs = int(fs * 0.78)

    lines = [
        "[Script Info]", "ScriptType: v4.00+", f"PlayResX: {width}", f"PlayResY: {height}",
        "WrapStyle: 0", "ScaledBorderAndShadow: yes", "YCbCr Matrix: TV.709", "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
        "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, "
        "MarginR, MarginV, Encoding",
        f"Style: Cap,{family},{fs},{_ass_color(t['color'])},{_ass_color(t['highlight'])},{_ass_color(t['outline'])},"
        f"{back},0,0,0,0,100,100,0,0,{border_style},{outline},{shadow},2,{int(width * 0.08)},{int(width * 0.08)},"
        f"{margin_v},1",
        f"Style: CapMid,{family},{fs},{_ass_color(t['color'])},{_ass_color(t['highlight'])},{_ass_color(t['outline'])},"
        f"{back},0,0,0,0,100,100,0,0,{border_style},{outline},{shadow},5,{int(width * 0.08)},{int(width * 0.08)},"
        f"0,1",
        f"Style: Hook,Inter Black,{hook_fs},&H00000000,&H00000000,&H00FFFFFF,&H00FFFFFF,0,0,0,0,100,100,0,0,3,"
        f"{max(int(base * 0.018), 4)},0,8,{int(width * 0.1)},{int(width * 0.1)},{int(height * 0.12)},1",
        f"Style: Cta,{font_family or 'Inter Black'},{int(fs * 0.62)},&H00FFFFFF,&H00FFFFFF,"
        f"{_ass_color(accent or t['highlight'])},&H00000000,0,0,0,0,100,100,0,0,3,{max(int(base * 0.02), 5)},0,2,"
        f"{int(width * 0.1)},{int(width * 0.1)},{int(height * 0.16)},1",
        f"Style: Mark,Inter SemiBold,{int(fs * 0.45)},&H60FFFFFF,&H60FFFFFF,&H90000000,&H00000000,0,0,0,0,100,100,"
        f"0,0,1,{max(outline // 3, 1)},0,3,{int(width * 0.04)},{int(width * 0.04)},{int(height * 0.03)},1",
        "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    blur = f"\\blur{t['blur']}" if t.get("blur") else ""
    hl = _ass_color(t["highlight"])
    base_c = _ass_color(t["color"])
    kw = {k.lower().strip(".,!?") for k in (keywords or []) if k}
    acc = _ass_color(accent) if accent else hl

    if not t.get("hidden") and words:
        n = max(int(t.get("words", 3)), 1)
        pages: list[list[Word]] = []
        cur: list[Word] = []
        for w in words:
            gap = w[0] - cur[-1][1] if cur else 0
            if cur and (len(cur) >= n or gap > 0.8):
                pages.append(cur)
                cur = []
            cur.append(w)
        if cur:
            pages.append(cur)
        for pi, page in enumerate(pages):
            page_end = page[-1][1]
            nxt = pages[pi + 1][0][0] if pi + 1 < len(pages) else page_end + 0.3
            page_end = min(max(page_end, page[-1][0] + 0.25), nxt)
            for wi, w in enumerate(page):
                s = w[0]
                e = page[wi + 1][0] if wi + 1 < len(page) else page_end
                if e - s < 0.04:
                    continue
                parts = []
                anim = t.get("anim")
                for wj, w2 in enumerate(page):
                    txt = _esc(w2[2].upper() if t.get("upper") else w2[2])
                    is_kw = w2[2].lower().strip(".,!?\"'") in kw
                    if anim == "type" and wj > wi:  # typewriter: future words reserved but invisible
                        parts.append(f"{{\\alpha&HFF&}}{txt}{{\\alpha&H00&}}")
                    elif wj == wi and anim == "box":  # coloured marker behind the active word
                        mk = _ass_color(t.get("mark") or accent or "#7C3AED")
                        parts.append(f"{{\\3c{mk}\\bord{max(int(fs * 0.16), 6)}}}{txt}{{\\3c{_ass_color(t['outline'])}"
                                     f"\\bord{outline}}}")
                    elif wj == wi and anim == "bounce":
                        col = hl if t["highlight"] != t["color"] else (
                            _ass_color(t["alt"]) if t.get("alt") and (pi % 3 == 2 or is_kw) else base_c)
                        parts.append(f"{{\\c{col}\\fscx135\\fscy135\\t(0,110,\\fscx100\\fscy100)}}{txt}"
                                     f"{{\\c{base_c}\\fscx100\\fscy100}}")
                    elif wj == wi and t["highlight"] != t["color"]:
                        pop = "\\fscx112\\fscy112" if anim == "pop" else ""
                        parts.append(f"{{\\c{hl}{pop}}}{txt}{{\\c{base_c}\\fscx100\\fscy100}}")
                    elif is_kw:
                        parts.append(f"{{\\c{acc}}}{txt}{{\\c{base_c}}}")
                    else:
                        parts.append(txt)
                intro = "\\fad(60,0)" if wi == 0 and t.get("anim") == "pop" else ""
                style = "CapMid" if any(a <= s < b for a, b in (mid_ranges or [])) else "Cap"  # split screen: on the seam
                lines.append(f"Dialogue: 0,{_ts(s)},{_ts(e)},{style},,0,0,0,,{{{blur}{intro}}}" + " ".join(parts))
    if hook:
        lines.append(f"Dialogue: 1,{_ts(0)},{_ts(hook_seconds)},Hook,,0,0,0,,{{\\fad(150,200)}}{_esc(hook)}")
    if cta and duration:
        lines.append(f"Dialogue: 1,{_ts(max(duration - cta_seconds, 0))},{_ts(duration)},Cta,,0,0,0,,"
                     f"{{\\fad(200,0)}}{_esc(cta)}")
    if watermark:
        end = duration if duration else (words[-1][1] + 1 if words else 60)
        lines.append(f"Dialogue: 2,{_ts(0)},{_ts(end)},Mark,,0,0,0,,{_esc(watermark)}")
    return "\n".join(lines) + "\n"
