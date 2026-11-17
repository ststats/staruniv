"""멤버 대표 사진·영상에서 얼굴 자리를 찾아 data/photo_focus.json({경로: [가로, 세로, 화면비]})으로 쓴다.

build_html.py가 페이지에 넣고 core.js placeMemberPhoto가 칸 안에서 얼굴이 가운데 오게 맞춘다. 얼굴을 못 찾은 것은 뺀다.
환경변수: SUPABASE_DB_URL, SUPABASE_URL
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageSequence

ROOT = Path(__file__).resolve().parents[1]
OUTPUT_PATH = ROOT / "data" / "photo_focus.json"
MODEL = ROOT / "scripts" / "assets" / "face_detection_yunet_2023mar.onnx"
SAMPLES = 24
DETECT_WIDTH = 640
MIN_FACE = 0.15  # 얼굴 높이가 화면의 이만큼도 안 되면 멀리 찍은 장면이라 세지 않는다
MIN_HIT = 0.4  # 얼굴이 이보다 적게 보이면 얼굴 영상이 아니라고 보고 가운데로 둔다
CARD_RATIO = 4 / 5  # 사진 카드의 화면비. 영상은 이 폭만큼만 보인다


def read_frames(path: Path) -> list[np.ndarray]:
    """고르게 뽑은 장면들. 움직이지 않는 사진은 한 장."""
    if path.suffix.lower() not in (".mp4", ".webm"):
        with Image.open(path) as image:
            step = max(1, getattr(image, "n_frames", 1) // SAMPLES)
            return [
                cv2.cvtColor(np.asarray(frame.convert("RGB")), cv2.COLOR_RGB2BGR)
                for index, frame in enumerate(ImageSequence.Iterator(image))
                if index % step == 0
            ]
    video = cv2.VideoCapture(str(path))
    step = max(1, int(video.get(cv2.CAP_PROP_FRAME_COUNT)) // SAMPLES)
    frames = []
    index = 0
    while True:
        ok, frame = video.read()
        if not ok:
            break
        if index % step == 0:
            frames.append(frame)
        index += 1
    video.release()
    return frames


def best_center(centers: np.ndarray, widths: np.ndarray, window: float) -> float:
    """폭 window(0~1)인 창을 어디에 고정해야 얼굴이 가장 오래, 많이 보이는지. 비기면 얼굴이 주로 있는 자리에 가깝게."""
    middle = float(np.median(centers))
    tries = np.append(np.arange(0, 1.001, 0.01), middle)
    seen = np.clip(
        (window / 2 + widths / 2 - np.abs(centers - tries[:, None])) / np.minimum(widths, window), 0, 1
    ).mean(axis=1)
    good = tries[seen >= seen.max() - 0.01]
    return float(good[np.abs(good - middle).argmin()])


def find_focus(path: Path, detector) -> list[float] | None:
    frames = read_frames(path)
    if not frames:
        return None
    height, width = frames[0].shape[:2]
    size = (DETECT_WIDTH, round(height * DETECT_WIDTH / width))
    detector.setInputSize(size)
    faces = []
    for frame in frames:
        _, found = detector.detect(cv2.resize(frame, size))
        if found is None:
            continue
        x, y, w, h = max(found, key=lambda f: f[2] * f[3])[:4]
        if h / size[1] >= MIN_FACE:
            faces.append(((x + w / 2) / size[0], (y + h / 2) / size[1], w / size[0]))
    if len(faces) < len(frames) * MIN_HIT:
        return None
    xs, ys, widths = np.array(faces).T
    ratio = width / height
    x = best_center(xs, widths, min(1.0, CARD_RATIO / ratio))
    return [round(x, 3), round(float(np.median(ys)), 3), round(ratio, 3)]


def local_copy(photo: str, folder: Path) -> Path:
    if re.fullmatch(r"media/members/[a-z0-9_-]+\.[a-z0-9]+", photo):
        return ROOT / "templates" / "static" / photo
    base = os.environ["SUPABASE_URL"].rstrip("/")
    path = folder / f"photo{Path(photo).suffix}"
    with urllib.request.urlopen(
        f"{base}/storage/v1/object/public/staruniv-media/{urllib.parse.quote(photo)}", timeout=60
    ) as response:
        path.write_bytes(response.read())
    return path


def member_photos(dsn: str) -> list[str]:
    import psycopg

    with psycopg.connect(dsn) as conn:
        rows = conn.execute(
            "select distinct split_part(photo_path, '?', 1) from public.members where coalesce(photo_path, '') <> ''"
        ).fetchall()
    return sorted(row[0] for row in rows)


def main() -> None:
    detector = cv2.FaceDetectorYN.create(str(MODEL), "", (320, 320), 0.6, 0.3, 5000)
    result = {}
    with tempfile.TemporaryDirectory() as folder:
        for photo in member_photos(os.environ["SUPABASE_DB_URL"]):
            try:
                focus = find_focus(local_copy(photo, Path(folder)), detector)
            except (OSError, cv2.error) as e:
                print(f"   {photo}: 실패 {e}")
                continue
            print(f"   {photo}: {focus or '얼굴을 못 찾아 가운데로 둠'}")
            if focus:
                result[photo] = focus
    OUTPUT_PATH.parent.mkdir(exist_ok=True)
    OUTPUT_PATH.write_text(json.dumps(result), encoding="utf-8")
    print(f"✅ 얼굴 자리 {len(result)}개")


if __name__ == "__main__":
    main()
