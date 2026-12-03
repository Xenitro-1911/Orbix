"""Optional OCR for scanned invoices.

Nothing here is required: when no engine is installed available() is False and the
caller keeps refusing scanned PDFs as before. Engines, tried in this order:

  1. Tesseract through its command line (no pip package; found on PATH or in the
     usual Windows install folders). Languages "est+eng" when installed, else "eng".
  2. RapidOCR (`rapidocr_onnxruntime`), if importable.

Public API (do not change without telling the extract.py owner):
  OcrError, available(), engine_name(), warnings(),
  ocr_words(png_bytes, scale, page_w_pt, page_h_pt) -> list[dict]

Returned words: {"text","x0","y0","x1","y1","conf"} in PDF points, origin top-left,
reading order, conf 0..100 (words below MIN_CONF or blank are dropped).

The input is an untrusted upload: arguments are fixed lists (never a shell), every
run has a timeout and the process is killed on expiry, temp files live in a
TemporaryDirectory, and no recognised text ever goes into logs or exception messages.
"""
from __future__ import annotations

import io
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time

log = logging.getLogger("orbix.ocr")

MIN_CONF = 30.0
TARGET_DPI = 300.0
MAX_SIDE_PX = 4000                 # longest side after preprocessing
MAX_INPUT_PX = 40_000_000          # refuse absurd images before decoding (decompression bombs)
MAX_PNG_BYTES = 32 * 1024 * 1024
PAGE_TIMEOUT_S = 30
PROBE_TIMEOUT_S = 15
MIN_WORDS_BEFORE_RETRY = 3         # fewer words than this with psm 6 -> retry with psm 4

_WIN_PATHS = (
    r"C:\Program Files\Tesseract-OCR\tesseract.exe",
    r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
)


class OcrError(Exception):
    """Any OCR failure. Messages are generic and never contain document text."""


_lock = threading.Lock()
_state: dict | None = None         # filled once by _detect()
_rapid = None                      # cached RapidOCR instance
_rapid_lock = threading.Lock()


# ---------------------------------------------------------------- detection

def _find_tesseract() -> str | None:
    found = shutil.which("tesseract")
    if found:
        return found
    for p in _WIN_PATHS:
        if os.path.isfile(p):
            return p
    return None


def _creationflags() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0


def _run(args: list[str], timeout: float) -> subprocess.CompletedProcess:
    """Run a fixed argument list; kill the process on timeout."""
    env = dict(os.environ)
    env["OMP_THREAD_LIMIT"] = "1"          # tesseract is faster and calmer single-threaded per page
    proc = subprocess.Popen(
        args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        shell=False, env=env, creationflags=_creationflags(),
    )
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        try:
            proc.communicate(timeout=5)
        except Exception:
            pass
        raise
    return subprocess.CompletedProcess(args, proc.returncode, out, err)


def _probe_tesseract(exe: str) -> dict | None:
    try:
        r = _run([exe, "--list-langs"], PROBE_TIMEOUT_S)
    except (OSError, subprocess.SubprocessError):
        return None
    if r.returncode != 0:
        return None
    # older versions print the list on stderr; take both
    text = (r.stdout or b"").decode("utf-8", "replace") + "\n" + (r.stderr or b"").decode("utf-8", "replace")
    langs = {ln.strip() for ln in text.splitlines()
             if ln.strip() and not ln.startswith("List of") and " " not in ln.strip()}
    if not langs:
        return None
    warns: list[str] = []
    if "eng" in langs and "est" in langs:
        lang = "est+eng"
    elif "est" in langs:
        lang = "est"
    elif "eng" in langs:
        lang = "eng"
        warns.append("Estonian language data not installed, accuracy lower")
    else:
        lang = sorted(langs - {"osd"})[0] if langs - {"osd"} else None
        if lang is None:
            return None
        warns.append("Estonian language data not installed, accuracy lower")
    return {"engine": "tesseract", "exe": exe, "lang": lang, "warnings": warns}


def _probe_rapidocr() -> dict | None:
    try:
        import importlib.util
        if importlib.util.find_spec("rapidocr_onnxruntime") is None:
            return None
    except (ImportError, ValueError):
        return None
    return {"engine": "rapidocr", "warnings": [
        "RapidOCR has no Estonian model, accuracy on Estonian letters is lower"]}


def _detect() -> dict:
    global _state
    with _lock:
        if _state is None:
            st = None
            exe = _find_tesseract()
            if exe:
                st = _probe_tesseract(exe)
            if st is None:
                st = _probe_rapidocr()
            _state = st or {"engine": None, "warnings": []}
            log.info("ocr engine detected: %s", _state["engine"])
        return _state


def available() -> bool:
    return _detect()["engine"] is not None


def engine_name() -> str | None:
    return _detect()["engine"]


def warnings() -> list[str]:
    return list(_detect()["warnings"])


# ------------------------------------------------------------ preprocessing

def _preprocess(png_bytes: bytes, scale: float):
    """Return (PIL grayscale image, effective pixels-per-point scale of that image)."""
    try:
        from PIL import Image, ImageFilter, ImageOps
    except ImportError:
        raise OcrError("Pillow is required for OCR") from None
    if not isinstance(png_bytes, (bytes, bytearray)) or not png_bytes or len(png_bytes) > MAX_PNG_BYTES:
        raise OcrError("Invalid page image")
    if not (scale and scale > 0):
        raise OcrError("Invalid page scale")
    try:
        img = Image.open(io.BytesIO(png_bytes))
        w0, h0 = img.size
        if w0 < 1 or h0 < 1 or w0 * h0 > MAX_INPUT_PX:
            raise OcrError("Page image has unsupported dimensions")
        img.load()
        if img.mode in ("RGBA", "LA", "P"):
            img = img.convert("RGBA")
            bg = Image.new("RGBA", img.size, (255, 255, 255, 255))
            img = Image.alpha_composite(bg, img)
        img = img.convert("L")
    except OcrError:
        raise
    except Exception:
        raise OcrError("Could not read the page image") from None

    try:
        img = ImageOps.autocontrast(img, cutoff=1)
        factor = max(1.0, TARGET_DPI / (scale * 72.0))           # only ever upscale for DPI
        factor = min(factor, MAX_SIDE_PX / max(w0, h0))          # hard cap (may downscale huge pages)
        w1, h1 = max(1, round(w0 * factor)), max(1, round(h0 * factor))
        if (w1, h1) != (w0, h0):
            img = img.resize((w1, h1), Image.LANCZOS)
        img = img.filter(ImageFilter.UnsharpMask(radius=1.2, percent=60, threshold=3))
    except Exception:
        raise OcrError("Image preprocessing failed") from None
    return img, scale * (w1 / w0), scale * (h1 / h0)


# ---------------------------------------------------------------- tesseract

def _parse_tsv(text: str) -> list[dict]:
    """Word rows of tesseract TSV, in output order, boxes in pixels."""
    rows = []
    for ln in text.splitlines()[1:]:
        parts = ln.split("\t", 11)
        if len(parts) < 12 or parts[0] != "5":
            continue
        try:
            left, top, wd, ht = (float(parts[i]) for i in (6, 7, 8, 9))
            conf = float(parts[10])
        except ValueError:
            continue
        rows.append({"text": parts[11], "px": (left, top, left + wd, top + ht), "conf": conf})
    return rows


def _tesseract_run(st: dict, img_path: str, psm: int) -> list[dict]:
    args = [st["exe"], img_path, "stdout", "-l", st["lang"], "--psm", str(psm), "--dpi", "300", "tsv"]
    try:
        r = _run(args, PAGE_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise OcrError("OCR timed out") from None
    except (OSError, subprocess.SubprocessError):
        raise OcrError("OCR engine could not be started") from None
    if r.returncode != 0:
        raise OcrError(f"OCR engine failed (exit code {r.returncode})")
    return _parse_tsv((r.stdout or b"").decode("utf-8", "replace"))


def _words_tesseract(st: dict, img) -> list[dict]:
    with tempfile.TemporaryDirectory(prefix="orbix-ocr-") as tmp:
        path = os.path.join(tmp, "page.png")
        try:
            img.save(path, format="PNG", dpi=(300, 300))
        except Exception:
            raise OcrError("Could not prepare the page image") from None
        def real(rs):                   # word rows with text (TSV also has empty level-5 rows)
            return sum(1 for r in rs if r["text"].strip())
        rows = _tesseract_run(st, path, 6)
        if real(rows) < MIN_WORDS_BEFORE_RETRY:
            alt = _tesseract_run(st, path, 4)
            if real(alt) > real(rows):
                rows = alt
    return rows


# ----------------------------------------------------------------- rapidocr

def _get_rapid():
    global _rapid
    with _rapid_lock:
        if _rapid is None:
            try:
                from rapidocr_onnxruntime import RapidOCR
                _rapid = RapidOCR()
            except Exception:
                raise OcrError("OCR engine could not be started") from None
        return _rapid


def _words_rapidocr(img) -> list[dict]:
    try:
        import numpy as np
    except ImportError:
        raise OcrError("OCR engine could not be started") from None
    engine = _get_rapid()
    try:
        arr = np.array(img.convert("RGB"))
        with _rapid_lock:                       # onnx sessions are not guaranteed thread-safe
            result, _ = engine(arr)
    except Exception:
        raise OcrError("OCR failed") from None
    rows: list[dict] = []
    for item in result or []:
        try:
            poly, text, score = item[0], str(item[1]), float(item[2])
            xs = [float(p[0]) for p in poly]
            ys = [float(p[1]) for p in poly]
        except (TypeError, ValueError, IndexError):
            continue
        x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
        # split the line into words, widths proportional to character counts
        # (separating space counts as one character so gaps look natural)
        words = text.split()
        if not words:
            continue
        total = sum(len(w) for w in words) + (len(words) - 1)
        step = (x1 - x0) / total if total else 0
        pos = 0
        for w in words:
            rows.append({"text": w, "px": (x0 + pos * step, y0, x0 + (pos + len(w)) * step, y1),
                         "conf": score * 100.0})
            pos += len(w) + 1
    # reading order: top-to-bottom by line (centre-y bucketed by box height), then left-to-right
    rows.sort(key=lambda r: ((r["px"][1] + r["px"][3]) / 2, r["px"][0]))
    return _stable_lines(rows)


def _stable_lines(rows: list[dict]) -> list[dict]:
    """Group boxes that share a line (vertical overlap) and order each line left to right."""
    lines: list[list[dict]] = []
    for r in rows:
        cy = (r["px"][1] + r["px"][3]) / 2
        for ln in lines:
            ref = ln[0]["px"]
            if ref[1] <= cy <= ref[3]:
                ln.append(r)
                break
        else:
            lines.append([r])
    out: list[dict] = []
    for ln in lines:
        out.extend(sorted(ln, key=lambda r: r["px"][0]))
    return out


# --------------------------------------------------------------------- main

def ocr_words(png_bytes: bytes, scale: float, page_w_pt: float, page_h_pt: float) -> list[dict]:
    """OCR one rendered page. scale = image pixels per PDF point. Raises OcrError."""
    st = _detect()
    if st["engine"] is None:
        raise OcrError("No OCR engine installed")
    try:
        page_w, page_h = float(page_w_pt), float(page_h_pt)
    except (TypeError, ValueError):
        raise OcrError("Invalid page size") from None
    if not (page_w > 0 and page_h > 0):
        raise OcrError("Invalid page size")

    started = time.monotonic()
    img, sx, sy = _preprocess(png_bytes, float(scale))
    try:
        rows = _words_tesseract(st, img) if st["engine"] == "tesseract" else _words_rapidocr(img)
    finally:
        img.close()

    out: list[dict] = []
    for r in rows:
        text = r["text"].strip()
        if not text or r["conf"] < MIN_CONF:
            continue
        l, t, rt, b = r["px"]
        x0, x1 = sorted((l / sx, rt / sx))
        y0, y1 = sorted((t / sy, b / sy))
        x0, x1 = max(0.0, min(page_w, x0)), max(0.0, min(page_w, x1))
        y0, y1 = max(0.0, min(page_h, y0)), max(0.0, min(page_h, y1))
        if x1 <= x0 or y1 <= y0:
            continue
        out.append({"text": text, "x0": round(x0, 2), "y0": round(y0, 2),
                    "x1": round(x1, 2), "y1": round(y1, 2),
                    "conf": round(min(100.0, r["conf"]), 1)})
    log.info("ocr engine=%s duration=%.2fs words=%d", st["engine"], time.monotonic() - started, len(out))
    return out
