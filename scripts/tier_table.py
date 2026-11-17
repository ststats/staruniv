"""펨코 스타 티어표(대학별 카드 이미지 + FA 명단 글)를 읽어 DB 티어표와 비교한다.

    python scripts/tier_table.py --image <이미지 주소 또는 파일> [--fa-text FA명단.txt] [--out 결과.json]

카드의 사진 지문·티어·종족 글씨를 DB의 기억과 맞추고, 처음 보는 것은 OCR로 읽는다.
결과는 변동(changes)과 사람이 확인할 것(review). DB는 SUPABASE_DB_URL로 연결한다.
기억은 관리자 화면에서 반영한 작업으로만 배운다(--image는 읽기만 한다).
"""

import argparse
import json
import re
import sys
from pathlib import Path

from PIL import Image
from tiertable.cards import read_image
from tiertable.compare import compare
from tiertable.fa import read_fa_text
from tiertable.job import READ_ONLY, load_memory_sql, run_job
from tiertable.sources import db_connect, load_candidates, load_db, load_image, load_off_board


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--image", help="티어표 이미지 주소 또는 파일")
    ap.add_argument("--job", help="tier_update_jobs 작업 번호(GitHub Actions에서 실행, SUPABASE_DB_URL 필요)")
    ap.add_argument("--fa-text", help="FA 명단 글(텍스트 파일)")
    ap.add_argument("--out", help="결과 JSON 파일")
    args = ap.parse_args()
    if args.job:
        if not re.fullmatch(r"\d+", args.job):
            raise SystemExit("작업 번호는 숫자여야 합니다")
        run_job(int(args.job))
        return
    if not args.image:
        ap.error("--image 또는 --job이 필요합니다")
    im = load_image(args.image)
    if im.width != 1100:
        im = im.resize((1100, round(im.height * 1100 / im.width)), Image.LANCZOS)
    fa = read_fa_text(Path(args.fa_text).read_text(encoding="utf-8")) if args.fa_text else []
    with db_connect() as conn:
        sections = read_image(im, load_memory_sql(conn))
        db = load_db(conn)
        result = compare(sections, fa, db, load_candidates(conn), load_off_board(conn))
    result["sections"] = [
        {**s, "cards": [{k: v for k, v in c.items() if k not in READ_ONLY} for c in s["cards"]]} for s in sections
    ]
    result["fa"] = fa
    text = json.dumps(result, ensure_ascii=False, indent=1)
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
    for c in result["changes"]:
        print("변동", c["team"], c["nickname"], c["diff"])
    for r in result["review"]:
        print("확인", r)
    print(
        f"카드 {sum(len(s['cards']) for s in sections)}장, FA {len(fa)}명, 변동 {len(result['changes'])}건, 확인 {len(result['review'])}건",
        file=sys.stderr,
    )


if __name__ == "__main__":
    main()
