"""움직이거나 용량이 큰 SOOP 프로필 사진을 작은 정지 사진(docs/images/still/)으로 만들고 data/still_avatars.json({아이디: 원본 해시})에 적는다.

SOOP은 움직이는 GIF(한 장에 2MB까지)를 원본 그대로 준다. 작은 얼굴 칸마다 그대로 재생하면 화면이 버벅인다.
원본이 지난 배포 때와 같으면 사이트에 있는 정지 사진을 다시 쓴다. build_html.py가 목록을 페이지에 넣고 core.js getProfileImgUrl이 목록에 있는 사람만 이 사진을 쓴다.
환경변수: SUPABASE_DB_URL
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image, ImageFilter, ImageOps, ImageSequence, ImageStat

ROOT = Path(__file__).resolve().parents[1]
OUTPUT_PATH = ROOT / "data" / "still_avatars.json"
IMAGE_DIR = ROOT / "docs" / "images" / "still"
SITE = "https://ststats.github.io/staruniv"
HEAVY = 40_000  # 바이트. 보통 사진은 1~20KB다
SIZE = 160  # 가장 큰 얼굴 칸(80px)의 두 배
FACE_MODEL = ROOT / "scripts" / "assets" / "face_detection_yunet_2023mar.onnx"
SAMPLES = 16  # 서서히 나타나는 사진이 많아 여러 장면 중에서 고른다
WORKERS = 6


def download(url: str, headers: dict[str, str] | None = None):
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers or {}), timeout=20)


def source_version(soop_id: str) -> str | None:
    """원본의 해시. 가벼운 사진이면 None."""
    with download(photo_url(soop_id), {"Range": "bytes=0-0"}) as response:
        total = response.headers.get("Content-Range", "").rpartition("/")[2]
        total = int(total or response.headers.get("Content-Length") or 0)
        if total < HEAVY:
            return None
        mark = f"{total} {response.headers.get('ETag')} {response.headers.get('Last-Modified')}"
        return hashlib.sha256(mark.encode()).hexdigest()[:8]


def photo_url(soop_id: str) -> str:
    return f"https://stimg.sooplive.com/LOGO/{soop_id[:2]}/{soop_id}/m/{soop_id}.webp"


def face_score(flat: Image.Image) -> float:
    """얼굴이 또렷할수록 크다(없으면 0)."""
    os.environ.setdefault("OPENCV_LOG_LEVEL", "ERROR")  # 장면마다 나오는 안내 글을 끈다
    import cv2
    import numpy as np

    detector = cv2.FaceDetectorYN.create(str(FACE_MODEL), "", (SIZE * 2, SIZE * 2), 0.6, 0.3, 50)
    _, found = detector.detect(cv2.cvtColor(np.asarray(flat.resize((SIZE * 2, SIZE * 2))), cv2.COLOR_RGB2BGR))
    return 0 if found is None else float(max(found[:, -1]))


def quality(image: Image.Image) -> tuple[float, float]:
    """얼굴이 보이는 장면이 먼저, 없으면 윤곽이 많은 장면(비어 있거나 흐리게 나타나는 중인 장면을 거른다)."""
    backdrop = Image.new("RGBA", image.size, "white")
    backdrop.alpha_composite(image)
    flat = backdrop.convert("RGB")
    edges = flat.convert("L").filter(ImageFilter.GaussianBlur(1)).filter(ImageFilter.FIND_EDGES)
    return round(face_score(flat), 2), ImageStat.Stat(edges.crop((20, 20, SIZE - 20, SIZE - 20))).mean[0]


def still(body: bytes) -> bytes:
    """얼굴이 가장 잘 보이는 장면을 가운데 정사각형으로 잘라 줄인 webp."""
    with Image.open(io.BytesIO(body)) as image:
        step = max(1, getattr(image, "n_frames", 1) // SAMPLES)
        shots = [
            ImageOps.fit(frame.convert("RGBA"), (SIZE, SIZE), Image.Resampling.LANCZOS)
            for index, frame in enumerate(ImageSequence.Iterator(image))
            if index % step == 0
        ]
    out = io.BytesIO()
    max(shots, key=quality).save(out, "WEBP", quality=82, method=6)
    return out.getvalue()


def make(soop_id: str, deployed: dict[str, str]) -> tuple[str, str, bytes] | None:
    try:
        version = source_version(soop_id)
        if not version:
            return None
        if deployed.get(soop_id) == version:
            with download(f"{SITE}/images/still/{soop_id}.webp") as response:
                return soop_id, version, response.read()
        with download(photo_url(soop_id)) as response:
            return soop_id, version, still(response.read())
    except (OSError, EOFError, ValueError) as e:
        if getattr(e, "code", None) != 404:
            print(f"   {soop_id}: 실패 {e}")
        return None


def deployed_versions() -> dict[str, str]:
    try:
        with download(f"{SITE}/images/still/versions.json") as response:
            return json.load(response)
    except (OSError, ValueError):
        return {}


def soop_ids(dsn: str) -> list[str]:
    import psycopg

    with psycopg.connect(dsn) as conn:
        rows = conn.execute(
            "select lower(btrim(soop_id)) from public.members union select lower(btrim(soop_id)) from public.tier_members"
        ).fetchall()
    return sorted(row[0] for row in rows if re.fullmatch(r"[a-z0-9_-]+", row[0] or ""))


def main() -> None:
    IMAGE_DIR.mkdir(parents=True, exist_ok=True)
    deployed = deployed_versions()
    ids = soop_ids(os.environ["SUPABASE_DB_URL"])
    with ThreadPoolExecutor(WORKERS) as pool:
        made = [item for item in pool.map(lambda soop_id: make(soop_id, deployed), ids) if item]
    for soop_id, _, image in made:
        (IMAGE_DIR / f"{soop_id}.webp").write_bytes(image)
    result = {soop_id: version for soop_id, version, _ in made}
    OUTPUT_PATH.parent.mkdir(exist_ok=True)
    for path in (OUTPUT_PATH, IMAGE_DIR / "versions.json"):
        path.write_text(json.dumps(result), encoding="utf-8")
    print(f"✅ 정지 프로필 사진 {len(result)}개")


if __name__ == "__main__":
    main()
