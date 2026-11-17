"""링크 미리보기 이미지(1200×630 PNG)를 templates/static/images/share/에 만든다. 결과는 저장소에 올린다.

python scripts/make_share_images.py            # 크롬으로 PNG까지
python scripts/make_share_images.py --html DIR # 카드 HTML만 DIR에 쓴다
"""

import html
import os
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(__file__))
from build_html import PAGES

W, H = 1200, 630
STATIC_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "templates", "static")
OUT_DIR = os.path.join(STATIC_DIR, "images", "share")
# 사이트용 로고는 96px로 줄여 두어 원본을 쓴다
LOGO = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "캄몬스타즈-원본.webp")
FONT_CSS = "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+KR:wght@400;600;700&display=swap"


def card_html(page_id: str, title: str, description: str) -> str:
    logo_url = "file://" + LOGO
    return f"""<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8">
<link rel="stylesheet" href="{FONT_CSS}">
<style>
* {{ margin: 0; box-sizing: border-box; }}
html, body {{ width: {W}px; height: {H}px; overflow: hidden; }}
body {{ position: relative; padding: 64px 72px; background: #0f131b; color: #eff3f9; font-family: "IBM Plex Sans KR", sans-serif; }}
.logo {{ font-size: 40px; font-weight: 700; }}
.logo b {{ color: #7aaeff; }}
h1 {{ margin-top: 128px; font-size: 104px; font-weight: 700; line-height: 1.15; }}
p {{ margin-top: 24px; max-width: 700px; font-size: 30px; line-height: 1.45; color: #a3afc1; word-break: keep-all;
     display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }}
.team {{ position: absolute; right: 72px; top: 135px; width: 360px; height: 360px; border-radius: 48px;
         background: #1a212d url("{logo_url}") center / 280px no-repeat; }}
.url {{ position: absolute; right: 72px; bottom: 48px; font-size: 24px; font-weight: 600; color: #7aaeff; }}
</style></head>
<body>
<div class="logo">스타<b>대학</b></div>
<h1>{html.escape(title)}</h1>
<p>{html.escape(description)}</p>
<div class="team"></div>
<div class="url">staruniv.vercel.app</div>
</body></html>"""


def cards():
    for page_id, _label, title, description in PAGES:
        yield page_id, card_html(page_id, title or "캄몬스타즈", description)
    # 단독 페이지(templates/standalone/webp-maker.html의 og:image)
    yield (
        "webp-maker",
        card_html("webp-maker", "움짤변환기", "영상·움짤·사진에 글자와 테두리를 얹어 GIF나 WebP로 만듭니다"),
    )


def main() -> None:
    if len(sys.argv) == 3 and sys.argv[1] == "--html":
        os.makedirs(sys.argv[2], exist_ok=True)
        for page_id, text in cards():
            with open(os.path.join(sys.argv[2], f"{page_id}.html"), "w", encoding="utf-8") as f:
                f.write(text)
        return
    os.makedirs(OUT_DIR, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        for page_id, text in cards():
            src = os.path.join(tmp, f"{page_id}.html")
            with open(src, "w", encoding="utf-8") as f:
                f.write(text)
            out = os.path.join(OUT_DIR, f"{page_id}.png")
            subprocess.run(
                ["node", str(Path(__file__).with_name("capture_page.mjs")), Path(src).as_uri(), out, str(W), str(H)],
                check=True,
                timeout=180,
            )
            print("✅", out)


if __name__ == "__main__":
    main()
