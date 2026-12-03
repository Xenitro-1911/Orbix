"""Manual OCR check. No server or database needed.

    python tests/ocr_check.py <image.png> [scale]

scale = image pixels per PDF point (default 200/72, i.e. a 200 dpi render).
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from app import ocr  # noqa: E402


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    path = sys.argv[1]
    scale = float(sys.argv[2]) if len(sys.argv) > 2 else 200 / 72

    print("available():  ", ocr.available())
    print("engine_name():", ocr.engine_name())
    print("warnings():   ", ocr.warnings())
    if not ocr.available():
        return 1

    from PIL import Image
    with open(path, "rb") as f:
        data = f.read()
    with Image.open(path) as im:
        page_w, page_h = im.size[0] / scale, im.size[1] / scale
    print(f"page: {page_w:.1f} x {page_h:.1f} pt, scale {scale:.4f}")

    try:
        words = ocr.ocr_words(data, scale, page_w, page_h)
    except ocr.OcrError as e:
        print("OcrError:", e)
        return 1
    print(f"{len(words)} words")
    for w in words:
        print(f"{w['conf']:5.1f}  ({w['x0']:7.2f},{w['y0']:7.2f})-({w['x1']:7.2f},{w['y1']:7.2f})  {w['text']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
