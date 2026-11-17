"""관리자에서 올린 움직이는 멤버 대표 사진·영상을 카드용 480×270 MP4(docs/media/members/small/)로 만들고 data/small_photos.json({경로: 파일})에 적는다.

멤버 카드는 여러 개가 같이 돌아서 큰 원본을 쓰면 느리다. 저장소에 둔 영상은 templates/static/media/members/small/에 이미 있다.
올릴 때마다 파일 이름이 바뀌므로, 사이트에 같은 이름의 파일이 있으면 다시 쓴다. build_html.py가 목록을 페이지에 넣고 core.js memberPhotoHtml이 쓴다.
환경변수: SUPABASE_DB_URL, SUPABASE_URL
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

from photo_focus import local_copy, member_photos
from PIL import Image, ImageSequence

ROOT = Path(__file__).resolve().parents[1]
OUTPUT_PATH = ROOT / "data" / "small_photos.json"
FOLDER = "media/members/small"
SITE = "https://ststats.github.io/staruniv"
WIDTH, HEIGHT = 480, 270
ENCODE = (
    f"-an -vf scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=increase:flags=lanczos,crop={WIDTH}:{HEIGHT} "
    "-c:v libx264 -preset veryslow -crf 29 -pix_fmt yuv420p -movflags +faststart"
).split()


def encode(source: Path, target: Path) -> bool:
    """움직이지 않는 사진이면 만들지 않고 False."""
    import imageio_ffmpeg

    command = [imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-y"]
    if source.suffix.lower() in (".mp4", ".webm"):
        subprocess.run([*command, "-i", str(source), *ENCODE, str(target)], check=True)
        return True
    # ffmpeg은 움직이는 webp를 못 읽어 장면을 풀어서 넘긴다
    with Image.open(source) as image:
        frames, durations = [], []
        for frame in ImageSequence.Iterator(image):
            frames.append(frame.convert("RGB").tobytes())
            durations.append(frame.info.get("duration") or 100)
        size = image.size
    if len(frames) < 2:
        return False
    fps = len(frames) * 1000 / sum(durations)
    raw = ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{size[0]}x{size[1]}", "-r", f"{fps:.3f}", "-i", "-"]
    subprocess.run([*command, *raw, *ENCODE, str(target)], input=b"".join(frames), check=True)
    return True


def deployed(name: str) -> bytes | None:
    try:
        with urllib.request.urlopen(f"{SITE}/{FOLDER}/{name}", timeout=30) as response:
            return response.read()
    except urllib.error.URLError:
        return None


def make(photo: str, out_dir: Path) -> str | None:
    """작은 영상의 사이트 경로. 저장소 영상이거나 움직이지 않거나 원본보다 작아지지 않으면 None."""
    found = re.fullmatch(r"members-photo/([A-Za-z0-9_-]+)\.(?:mp4|webm|webp|gif)", photo)
    if not found:
        return None
    name = f"{found[1]}.mp4"
    target = out_dir / name
    if body := deployed(name):
        target.write_bytes(body)
        return f"{FOLDER}/{name}"
    with tempfile.TemporaryDirectory() as folder:
        source = local_copy(photo, Path(folder))
        if not encode(source, target):
            return None
        if target.stat().st_size >= source.stat().st_size:
            target.unlink()
            return None
    return f"{FOLDER}/{name}"


def main() -> None:
    out_dir = ROOT / "docs" / FOLDER
    out_dir.mkdir(parents=True, exist_ok=True)
    result = {}
    for photo in member_photos(os.environ["SUPABASE_DB_URL"]):
        try:
            small = make(photo, out_dir)
        except (OSError, ValueError, subprocess.CalledProcessError) as e:
            print(f"   {photo}: 실패 {e}")
            continue
        if small:
            result[photo] = small
            print(f"   {photo}: {(ROOT / 'docs' / small).stat().st_size // 1024}KB")
    OUTPUT_PATH.parent.mkdir(exist_ok=True)
    OUTPUT_PATH.write_text(json.dumps(result), encoding="utf-8")
    print(f"✅ 카드용 작은 영상 {len(result)}개")


if __name__ == "__main__":
    main()
