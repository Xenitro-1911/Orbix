"""PDF invoice extraction: per-supplier templates, in memory only.

The PDF never touches disk: it arrives as bytes, is opened from a BytesIO,
and only its words, field results and preview images leave this module.

Pipeline
  check_upload(data)      size (413), %PDF magic (415)
  read_pdf(data)          pages (<= 5), words with top-left coordinates,
                          PNG previews at ~110 dpi; 422 if there is no text layer.
                          A glued label+value word ('nr.10030746') is split in two at
                          its exact character boundary (split_word); ids stay the
                          running index. A page without a text layer is OCR'd when
                          the optional app.ocr finds an engine (300 dpi render, 60 s
                          budget per request, inside the same lock); the words get
                          the same splitting and ids, plus "conf". Without an engine
                          (or when OCR fails) the page stays empty, as before.
  run_template(doc, tf)   for each template field: find the anchor label,
                          take the value to its right / on the line below,
                          else fall back to the saved bbox; then parse
  derive_template(doc, s) turn the user's word selection into anchors + bboxes

Parsing never guesses: anything that does not parse cleanly is "invalid".
"""
import base64
import io
import re
import threading
import time
import unicodedata
from datetime import date
from decimal import Decimal, InvalidOperation

MAX_BYTES = 8 * 1024 * 1024
MAX_PAGES = 5
PREVIEW_DPI = 110
MAX_PREVIEW_PX = 2200            # longest side of a preview image
COLUMN_GAP = 12.0                # pt: a wider horizontal gap ends a value
BELOW_MAX = 3.2                  # line heights: how far below a label a value may sit
BBOX_PAD = 3.0                   # pt around a saved fallback region
FIELDS = ("invoice_no", "issue_date", "due_date", "amount", "reg_number", "iban")
NO_TEXT = "This PDF has no text layer (scanned or image-only). Please enter the invoice manually."
OCR_SLOW = "This scanned invoice took too long to read. Please enter the invoice manually."
OCR_DPI = 300                    # pages without a text layer are rendered at this resolution for OCR
OCR_MAX_PX = 4000                # ... with the longest side capped here
OCR_BUDGET_S = 60.0              # total OCR time per extract request
LOW_CONF = 60.0                  # an OCR word below this confidence makes its field ask for a check
LOW_CONF_MSG = "Low OCR confidence, please check it."


# PDFium (used by pdfplumber for previews) is not documented as thread-safe:
# FastAPI runs requests in a thread pool, so PDFs are read one at a time.
_PDF_LOCK = threading.Lock()


class ExtractError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


# ======================================================================
# Validators shared with the supplier endpoints (no pdfplumber needed)
# ======================================================================

def iban_checksum_ok(iban: str) -> bool:
    """ISO 13616 mod-97: move the first four characters to the end, letters -> 10..35."""
    rearranged = iban[4:] + iban[:4]
    digits = "".join(str(int(ch, 36)) for ch in rearranged)
    return int(digits) % 97 == 1


def clean_iban(value):
    """Uppercase, strip spaces, validate (length 15-34, shape, mod-97). None/'' -> None."""
    if value is None:
        return None
    s = re.sub(r"\s+", "", str(value)).upper()
    if not s:
        return None
    if not (15 <= len(s) <= 34) or not re.fullmatch(r"[A-Z]{2}\d{2}[A-Z0-9]+", s) or not iban_checksum_ok(s):
        raise ValueError("Enter a valid IBAN: a country code, two check digits and 11-30 letters "
                         "or digits, with a correct checksum")
    return s


def clean_reg_number(value):
    """Digits only, up to 20 (Estonian company codes are 8). None/'' -> None."""
    if value is None:
        return None
    s = re.sub(r"\s+", "", str(value))
    if not s:
        return None
    if not re.fullmatch(r"\d{1,20}", s):
        raise ValueError("Registration number must be digits only, up to 20")
    return s


# ======================================================================
# Upload checks and PDF reading
# ======================================================================

def check_upload(data: bytes) -> None:
    if len(data) > MAX_BYTES:
        raise ExtractError(413, "The file is larger than 8 MB.")
    if not data or b"%PDF-" not in data[:1024]:
        raise ExtractError(415, "Only PDF files can be imported.")


def _round(v):
    return round(float(v), 2)


def read_pdf(data: bytes, images: bool = True) -> dict:
    """Open the PDF from memory and return {pages, words}. Raises ExtractError.
    images=False skips the previews (pages[].image and scale are None): the
    import flow asks /imports/render for sharp page images instead."""
    check_upload(data)
    with _PDF_LOCK:
        return _read_pdf(data, images)


def _safe_close(pdf):
    """pdfplumber's close() walks the pages again, so a broken page tree raises there too."""
    try:
        pdf.close()
    except Exception:
        try:
            pdf.stream.close()
        except Exception:
            pass


def _open_pdf(data: bytes):
    import pdfplumber  # lazy: the rest of the API works even if it is not installed
    try:
        pdf = pdfplumber.open(io.BytesIO(data))
    except Exception as exc:  # pdfminer raises several types for broken/encrypted files
        if "password" in type(exc).__name__.lower() or "encrypt" in str(exc).lower():
            raise ExtractError(422, "This PDF is password-protected. Remove the password and try again.")
        raise ExtractError(422, "This file could not be read as a PDF.")
    try:
        n = len(pdf.pages)          # pages are built lazily: a broken page tree fails here
    except Exception:
        _safe_close(pdf)
        raise ExtractError(422, "This file could not be read as a PDF.")
    if n == 0:
        _safe_close(pdf)
        raise ExtractError(422, "This PDF has no pages.")
    if n > MAX_PAGES:
        _safe_close(pdf)
        raise ExtractError(422, f"Invoices can have at most {MAX_PAGES} pages; this PDF has {n}.")
    return pdf


def _ocr_module():
    """app.ocr, or None when it cannot even be imported (OCR is optional)."""
    try:
        from app import ocr
        return ocr
    except Exception:
        return None


def _ocr_ready(ocr) -> bool:
    try:
        return bool(ocr.available())
    except Exception:
        return False


def _ocr_meta(ocr):
    """(engine name, engine warnings); never raises."""
    try:
        name = ocr.engine_name()
    except Exception:
        name = None
    try:
        warns = [str(w) for w in ocr.warnings()]
    except Exception:
        warns = []
    return name, warns


def _ocr_page(page, width, height, ocr, started):
    """OCR words of one page without a text layer (PDF points, top-left origin), or raise
    ocr.OcrError. The page is rendered with the preview renderer at OCR_DPI, longest side
    capped at OCR_MAX_PX; scale = image pixels per PDF point on both axes."""
    if time.monotonic() - started > OCR_BUDGET_S:
        raise ExtractError(422, OCR_SLOW)
    longest_in = max(width, height) / 72.0
    resolution = min(float(OCR_DPI), OCR_MAX_PX / longest_in) if longest_in else float(OCR_DPI)
    image = page.to_image(resolution=resolution).original.convert("RGB")
    if max(image.size) > OCR_MAX_PX:                    # rounding safety, as in render_page
        image.thumbnail((OCR_MAX_PX, OCR_MAX_PX))
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    scale = image.width / width if width else 0.0
    found = ocr.ocr_words(buf.getvalue(), scale, width, height)
    if time.monotonic() - started > OCR_BUDGET_S:
        raise ExtractError(422, OCR_SLOW)
    return found


def _read_pdf(data: bytes, images: bool = True) -> dict:
    pdf = _open_pdf(data)
    pages, words = [], []
    ocr, ocr_state = None, {"used": False, "started": None, "warnings": []}
    try:
        with pdf:
            for number, page in enumerate(pdf.pages, start=1):
                ox, oy = float(page.bbox[0]), float(page.bbox[1])
                width, height = float(page.width), float(page.height)
                source = "text"
                first = len(words)
                for w in page.extract_words(x_tolerance=1.5, y_tolerance=2, keep_blank_chars=False,
                                            return_chars=True):
                    text = w["text"].strip()
                    if not text:
                        continue
                    # pdfplumber's x0/x1/top/bottom are already top-left origin
                    word = {"page": number, "text": text,
                            "x0": _round(w["x0"] - ox), "y0": _round(w["top"] - oy),
                            "x1": _round(w["x1"] - ox), "y1": _round(w["bottom"] - oy)}
                    # A glued label+value ('nr.10030746') becomes separate words, cut at the
                    # exact character boundary; ids stay the running index, so they remain
                    # unique, in reading order and equal to the position in `words`
                    for piece in split_word(word, _char_edges(w, text, ox)):
                        piece["i"] = len(words)
                        words.append(piece)
                if len(words) == first:
                    # No text layer on this page: OCR it when an engine is installed. Without one,
                    # or when OCR fails, the page stays empty exactly as before (and a PDF with
                    # no words at all gets the NO_TEXT refusal below). Never logs invoice text.
                    if ocr is None:
                        ocr = _ocr_module() or False
                    if ocr and _ocr_ready(ocr):
                        if ocr_state["started"] is None:
                            ocr_state["started"] = time.monotonic()
                        try:
                            found = _ocr_page(page, width, height, ocr, ocr_state["started"])
                        except ExtractError:
                            raise                    # over the OCR time budget
                        except Exception:            # OcrError, or anything else from the optional module
                            found = None
                            ocr_state["warnings"].append(f"Page {number} could not be read by OCR.")
                        if found is not None:
                            source = "ocr"
                            ocr_state["used"] = ocr_state["used"] or bool(found)
                            # same splitting and the same id scheme as text-layer words
                            for piece in split_glued_words([dict(w, page=number) for w in found]):
                                piece["i"] = len(words)
                                piece["page"] = number
                                words.append(piece)
                if not images:
                    pages.append({"page": number, "width": _round(width), "height": _round(height),
                                  "scale": None, "image": None, "source": source})
                    continue
                dpi = PREVIEW_DPI
                longest = max(width, height) / 72.0
                if longest * dpi > MAX_PREVIEW_PX:
                    dpi = MAX_PREVIEW_PX / longest
                image = page.to_image(resolution=dpi).original
                buf = io.BytesIO()
                image.convert("RGB").save(buf, format="PNG", optimize=True)
                pages.append({
                    "page": number, "width": _round(width), "height": _round(height),
                    "scale": round(image.width / width, 4) if width else 0,
                    "image": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii"),
                    "source": source,
                })
    except ExtractError:
        raise
    except Exception:
        raise ExtractError(422, "This file could not be read as a PDF.")
    if not words:
        raise ExtractError(422, NO_TEXT)
    doc = {"pages": pages, "words": words}
    if ocr_state["used"]:
        engine, warns = _ocr_meta(ocr)
        doc["ocr"] = True
        doc["ocr_engine"] = engine
        doc["ocr_warnings"] = warns + ocr_state["warnings"]
    else:
        for p in pages:                 # "source" is reported only when OCR was used
            p.pop("source", None)
    return doc


# ======================================================================
# Glued label+value tokens: 'nr.10030746' -> 'nr.' + '10030746'
# ======================================================================
#
# PDFs often draw a label and its value with no space ('Reg nr.10030746',
# 'IBAN:EE38...'), so the text layer holds one word and the user could not select
# the value alone. A word is split in two, conservatively, only when:
#   A) a short letter prefix (1-8 letters, up to three dot-joined parts such as
#      'Reg.nr') ends in '.', ':' or '#' and is directly followed by a digit or a
#      letter-digit value (1-4 letters then a digit): 'nr.10030746', 'No.12345',
#      'Reg.nr:10030746', 'Arve:2024001', 'Kokku:123,45'; or the token is '#'
#      followed by a digit: '#4411';
#   B) a letter label (up to 20 letters, optionally dot-joined) ends in ':' and is
#      followed by anything: 'IBAN:EE382200221020145685', 'Kuupäev:01.03.2026'.
# Never split: e-mail addresses ('@'), URLs ('://', 'www.', 'name.tld'), any word
# with an internal hyphen ('NP-221', 'Arve:NWB-2026-0042'), and tokens without a
# letter label before the punctuation (amounts '1.234,56', dates '01.03.2026',
# IBANs, 'ARVE2024001', 'KMKR' have none).

_L = r"[^\W\d_]"                                    # any letter, Estonian Ä Ö Ü Õ Š Ž included
_SPLIT_A = re.compile(rf"((?:{_L}{{1,8}}\.){{0,2}}{_L}{{1,8}}[.:#]|#)((?:{_L}{{1,4}})?\d.*)", re.S)
_SPLIT_B = re.compile(rf"((?:{_L}{{1,8}}\.){{0,2}}{_L}{{1,20}}:)(.+)", re.S)
_NO_SPLIT = re.compile(r"@|://|^www\.|\w-\w|[a-z]\.[a-z]{2,}(?:/|$)", re.I)

# Relative glyph widths for words without character boxes (OCR): narrow punctuation
# and digits-ish, wide capitals; good enough to place a cut inside the word's box
_NARROW, _WIDE = set(".,:;'|!ilIjft1()[]"), set("MWmwÖÄÜÕOQGDHN@%")


def split_text(text: str):
    """The two pieces of a glued label+value token, or None when it stays one word."""
    if not text or any(ch.isspace() for ch in text) or _NO_SPLIT.search(text):
        return None
    m = _SPLIT_A.fullmatch(text) or _SPLIT_B.fullmatch(text)
    if not m or not m.group(2):
        return None
    return m.group(1), m.group(2)


def _char_edges(w: dict, text: str, ox: float):
    """Left edge (page coordinates) of every character of `text`, from pdfplumber's
    per-character boxes; None when they do not map one-to-one (ligatures, rotated
    text, stripped blanks): the caller then estimates the cut."""
    chars = w.get("chars") or []
    edges = []
    for c in chars:
        if c.get("upright") is False:
            return None
        t = c.get("text") or ""
        if len(t) != 1:                                 # a ligature or empty glyph: no exact mapping
            return None
        edges.append(float(c["x0"]) - ox)
    if len(edges) != len(text) or "".join(c["text"] for c in chars) != text:
        return None
    return edges


def _estimated_cut(word: dict, k: int) -> float:
    """x of the boundary before character k, from relative glyph widths (OCR words)."""
    def width(ch):
        return 0.32 if ch in _NARROW else 0.85 if ch in _WIDE else 0.62 if ch.isupper() else 0.55
    weights = [width(ch) for ch in word["text"]]
    total = sum(weights) or 1.0
    return word["x0"] + (word["x1"] - word["x0"]) * sum(weights[:k]) / total


def split_word(word: dict, edges=None) -> list:
    """[word] or its two pieces. Pieces copy every other key (page, conf, ...), keep
    the line (same y0/y1), touch at the character boundary (first.x1 == second.x0)
    and stay inside the original box; their texts concatenate to the original.
    edges: per-character left edges (exact cut); without them the cut is estimated."""
    parts = split_text(word["text"])
    if not parts:
        return [word]
    k = len(parts[0])
    cut = edges[k] if edges and len(edges) == len(word["text"]) else _estimated_cut(word, k)
    cut = _round(min(max(cut, word["x0"]), word["x1"]))
    if not word["x0"] < cut < word["x1"]:
        return [word]                                   # degenerate box: keep the word whole
    first, second = dict(word), dict(word)
    first["text"], first["x1"] = parts[0], cut
    second["text"], second["x0"] = parts[1], cut
    return [first, second]


def split_glued_words(words: list) -> list:
    """Split every glued token in an already built word list (e.g. OCR words, which
    have no character boxes) and renumber "i" as the running index, as read_pdf does."""
    out = []
    for w in words:
        for piece in split_word(w):
            piece = dict(piece)
            piece["i"] = len(out)
            out.append(piece)
    return out


# ======================================================================
# Stateless page render (sharp previews for the import screen)
# ======================================================================

RENDER_MIN_DPI, RENDER_MAX_DPI, RENDER_DEFAULT_DPI = 72, 250, 200
RENDER_MAX_PX = 3200          # longest side of a rendered page


def render_page(data: bytes, page: int, dpi: int = RENDER_DEFAULT_DPI):
    """PNG bytes of one page and the scale (image px per PDF point).
    Same upload checks as extract; one PDF at a time (PDFium)."""
    check_upload(data)
    if not RENDER_MIN_DPI <= dpi <= RENDER_MAX_DPI:
        raise ExtractError(422, f"dpi must be between {RENDER_MIN_DPI} and {RENDER_MAX_DPI}.")
    with _PDF_LOCK:
        pdf = _open_pdf(data)
        try:
            with pdf:
                if not 1 <= page <= len(pdf.pages):
                    raise ExtractError(422, f"page must be between 1 and {len(pdf.pages)}.")
                p = pdf.pages[page - 1]
                width, height = float(p.width), float(p.height)
                longest_in = max(width, height) / 72.0
                resolution = min(float(dpi), RENDER_MAX_PX / longest_in) if longest_in else float(dpi)
                image = p.to_image(resolution=resolution).original.convert("RGB")
                if max(image.size) > RENDER_MAX_PX:          # rounding safety: never exceed the cap
                    image.thumbnail((RENDER_MAX_PX, RENDER_MAX_PX))
                buf = io.BytesIO()
                image.save(buf, format="PNG")             # no optimize=True: speed matters under the lock
                return buf.getvalue(), (image.width / width if width else 0.0)
        except ExtractError:
            raise
        except Exception:
            raise ExtractError(422, "This file could not be read as a PDF.")


# ======================================================================
# Location suggestion: match location keywords anywhere in the invoice text
# ======================================================================

def _tokens(text: str) -> list:
    """Case-, accent- and punctuation-insensitive word tokens ('Pärnu-mnt 60,' -> parnu, mnt, 60)."""
    return re.findall(r"[^\W_]+", norm(text))


def suggest_location(words: list, locations: list) -> dict:
    """words: extracted words (all pages); locations: [{location_id, name, keywords:[str]}]
    (active ones only). Whole-word or whole-phrase match on the full token stream.
    Exactly one matching location -> location_id is set; otherwise null."""
    # Reading order from real lines (vertical overlap), so a phrase whose words sit at
    # slightly different heights on one line (mixed fonts) is never split apart
    stream = []
    lines_by_page = group_lines(words)
    for page in sorted(lines_by_page):
        for line in lines_by_page[page]:
            for w in line:
                stream.extend(_tokens(w["text"]))
    # index of every position by token, for quick phrase checks
    positions = {}
    for k, tok in enumerate(stream):
        positions.setdefault(tok, []).append(k)
    candidates = []
    for loc in locations:
        matched = []
        for kw in loc.get("keywords") or []:
            toks = _tokens(kw)
            if not toks:
                continue
            for start in positions.get(toks[0], []):
                if stream[start:start + len(toks)] == toks:
                    matched.append(kw)
                    break
        if matched:
            candidates.append({"location_id": loc["location_id"], "name": loc["name"],
                               "keywords_matched": matched})
    candidates.sort(key=lambda c: (norm(c["name"]), c["location_id"]))
    return {"location_id": candidates[0]["location_id"] if len(candidates) == 1 else None,
            "candidates": candidates}


# ======================================================================
# Text normalisation and line grouping
# ======================================================================

def norm(s: str) -> str:
    """Case-, diacritic- and whitespace-insensitive form."""
    s = unicodedata.normalize("NFKD", str(s))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    return " ".join(s.casefold().split())


def norm_token(s: str) -> str:
    return norm(s).strip(".:;,#()[]*")


def group_lines(words: list) -> dict:
    """{page: [line, ...]}, each line a list of words sorted left to right.
    Words share a line when they overlap vertically by half the smaller height."""
    by_page = {}
    for w in sorted(words, key=lambda w: (w["page"], w["y0"], w["x0"])):
        lines = by_page.setdefault(w["page"], [])
        h = w["y1"] - w["y0"]
        placed = False
        for line in reversed(lines[-4:]):
            top, bottom = line["top"], line["bottom"]
            overlap = min(bottom, w["y1"]) - max(top, w["y0"])
            if overlap >= 0.5 * min(h, bottom - top):
                line["words"].append(w)
                line["top"], line["bottom"] = min(top, w["y0"]), max(bottom, w["y1"])
                placed = True
                break
        if not placed:
            lines.append({"top": w["y0"], "bottom": w["y1"], "words": [w]})
    out = {}
    for page, lines in by_page.items():
        lines.sort(key=lambda l: l["top"])
        out[page] = [sorted(l["words"], key=lambda w: w["x0"]) for l in lines]
    return out


def _line_height(line):
    return max(w["y1"] for w in line) - min(w["y0"] for w in line)


def _run_right(words, start):
    """Words from index `start` rightwards until a column-sized gap."""
    out = []
    for k in range(start, len(words)):
        w = words[k]
        if out:
            gap = w["x0"] - out[-1]["x1"]
            if gap > max(COLUMN_GAP, 1.2 * (w["y1"] - w["y0"])):
                break
        out.append(w)
    return out


# ======================================================================
# Value parsers: (words) -> (value, words_used); raise ValueError(message)
# ======================================================================

def _strip(t):
    return t.strip(":;,#()[]*")


def parse_invoice_no(words):
    if not words:
        raise ValueError("No invoice number found")
    t = _strip(words[0]["text"]).rstrip(".")
    if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9\-/._]{0,49}", t) and re.search(r"\d", t):
        return t, words[:1]
    raise ValueError(f"'{words[0]['text']}' does not look like an invoice number")


_MONTHS = {
    # English
    "january": 1, "jan": 1, "february": 2, "feb": 2, "march": 3, "mar": 3, "april": 4, "apr": 4,
    "may": 5, "june": 6, "jun": 6, "july": 7, "jul": 7, "august": 8, "aug": 8,
    "september": 9, "sep": 9, "sept": 9, "october": 10, "oct": 10, "november": 11, "nov": 11,
    "december": 12, "dec": 12,
    # Estonian (diacritics stripped: "märts" -> "marts")
    "jaanuar": 1, "jaan": 1, "veebruar": 2, "veebr": 2, "marts": 3, "aprill": 4,
    "mai": 5, "juuni": 6, "juuli": 7, "oktoober": 10, "okt": 10, "detsember": 12, "dets": 12,
}


def _make_date(y, m, d):
    y, m, d = int(y), int(m), int(d)
    if not 1900 <= y <= 2100:
        raise ValueError("year out of range")
    return date(y, m, d).isoformat()


def parse_date(words):
    if not words:
        raise ValueError("No date found")
    for k in range(1, min(4, len(words)) + 1):
        text = norm(" ".join(w["text"] for w in words[:k])).rstrip(",;")
        try:
            m = re.fullmatch(r"(\d{1,2})[./](\d{1,2})[./](\d{4})", text)
            if m:
                return _make_date(m.group(3), m.group(2), m.group(1)), words[:k]
            m = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", text)
            if m:
                return _make_date(m.group(1), m.group(2), m.group(3)), words[:k]
            m = re.fullmatch(r"(\d{1,2})\.?\s+([a-z]+)\.?\s+(\d{4})", text)
            if m and m.group(2) in _MONTHS:
                return _make_date(m.group(3), _MONTHS[m.group(2)], m.group(1)), words[:k]
        except ValueError:
            raise ValueError(f"'{text}' is not a real calendar date")
    raise ValueError(f"'{words[0]['text']}' is not a date (use dd.mm.yyyy, dd/mm/yyyy, yyyy-mm-dd or '1. march 2026')")


_CURRENCY = {"eur", "€", "euro", "eurot"}


def _number_tokens(words):
    """Leading words that form one number, allowing space-grouped thousands
    ('1 234,56', also with NBSP / narrow NBSP inside one word)."""
    # Split each word on (non-breaking) spaces, remembering which word a piece came from
    pieces = []
    for w in words:
        t = w["text"].replace(" ", " ").replace(" ", " ")
        for part in t.split():
            pieces.append((part, w))
    toks, used = [], []
    k = 0
    while k < len(pieces):
        raw, w = pieces[k]
        core = raw.strip("€")
        if not toks:
            if norm(raw) in _CURRENCY or not core:   # currency before the number ('€', 'EUR')
                if w not in used:
                    used.append(w)
                k += 1
                continue
            if not re.fullmatch(r"-?\d[\d.,]*", core):
                break
            toks.append(core)
            if w not in used:
                used.append(w)
            k += 1
            if raw.endswith("€") or not re.fullmatch(r"-?\d{1,3}", core):
                break                             # not a group lead: a single token number
        else:
            if re.fullmatch(r"\d{3}([.,]\d{1,2})?", core):
                toks.append(core)
                if w not in used:
                    used.append(w)
                k += 1
                if raw.endswith("€") or not re.fullmatch(r"\d{3}", core):
                    break
            else:
                break
    # a currency word right after the number belongs to it
    if toks and k < len(pieces) and (norm(pieces[k][0]) in _CURRENCY or pieces[k][0] == "€"):
        if pieces[k][1] not in used:
            used.append(pieces[k][1])
    return toks, used


def parse_amount(words):
    toks, used = _number_tokens(words)
    if not toks:
        raise ValueError("No amount found")
    s = "".join(toks)
    neg = s.startswith("-")
    s = s.lstrip("-")
    dots, commas = s.count("."), s.count(",")
    if dots and commas:
        dec = "." if s.rfind(".") > s.rfind(",") else ","
        thou = "," if dec == "." else "."
        whole, frac = s.rsplit(dec, 1)
        groups = whole.split(thou)
        if s.count(dec) != 1 or not all(len(g) == 3 for g in groups[1:]) or not 1 <= len(groups[0]) <= 3:
            raise ValueError(f"'{' '.join(toks)}' is not a well-formed amount")
        whole = whole.replace(thou, "")
    elif dots or commas:
        sep = "." if dots else ","
        whole, frac = s.rsplit(sep, 1)
        if s.count(sep) > 1:                       # 1.234.567 -> thousands only
            groups = s.split(sep)
            if not all(len(g) == 3 for g in groups[1:]) or not 1 <= len(groups[0]) <= 3:
                raise ValueError(f"'{s}' is not a well-formed amount")
            whole, frac = s.replace(sep, ""), ""
        elif len(frac) == 3 and len(toks) == 1:
            raise ValueError(f"'{s}' is ambiguous (thousands or decimals?); enter it manually")
        elif len(frac) not in (1, 2):
            raise ValueError(f"'{s}' is not a well-formed amount")
        whole = whole.replace(sep, "")
    else:
        whole, frac = s, ""
    try:
        value = Decimal(whole + ("." + frac if frac else ""))
    except InvalidOperation:
        raise ValueError(f"'{s}' is not a number")
    if neg or value <= 0:
        raise ValueError("The amount must be greater than zero")
    if value >= Decimal("10000000000"):
        raise ValueError("The amount is too large")
    return str(value.quantize(Decimal("0.01"))), used


def parse_reg_number(words):
    """Digits and letters only, with at least one digit. Stray punctuation at either end and
    spaces are dropped; punctuation inside ('12-345') is not a registration number."""
    if not words:
        raise ValueError("No registration number found")
    t = re.sub(r"\s+", "", words[0]["text"]).strip(".,:;#()[]*'\"")
    if re.fullmatch(r"[0-9A-Za-z]{1,20}", t) and re.search(r"\d", t):
        return t, words[:1]
    raise ValueError(f"'{words[0]['text']}' is not a registration number")


def parse_iban(words):
    """Longest run of leading tokens that forms a valid IBAN (so a trailing BIC is never merged)."""
    if not words or not re.match(r"[A-Za-z]{2}\d{2}", _strip(words[0]["text"])):
        raise ValueError("No IBAN found")
    best = None
    acc = ""
    for k, w in enumerate(words[:9], start=1):
        acc += re.sub(r"[^A-Za-z0-9]", "", w["text"]).upper()
        if len(acc) > 34:
            break
        if len(acc) >= 15 and re.fullmatch(r"[A-Z]{2}\d{2}[A-Z0-9]+", acc) and iban_checksum_ok(acc):
            best = (acc, words[:k])
    if best:
        return best
    raise ValueError("The IBAN checksum does not match; check it on the invoice")


PARSERS = {
    "invoice_no": parse_invoice_no, "issue_date": parse_date, "due_date": parse_date,
    "amount": parse_amount, "reg_number": parse_reg_number, "iban": parse_iban,
}


# ======================================================================
# Running a template
# ======================================================================

# ======================================================================
# Value cleaning (defence in depth): label text left in front of a value
# ======================================================================
# Glued tokens are split when the PDF is read, but imports stored before that,
# OCR text and odd layouts can still hand a value over with its label in front
# ('nr.10030746', 'Reg nr 10030746', 'IBAN:EE38...', '#4411'). For these fields the
# label prefix is removed and reported in the field's (informational) message.

_CLEANED_FIELDS = ("reg_number", "invoice_no", "iban")
_VALUE_PREFIX = re.compile(r"""^\s*(?:
      reg(?:istri)?(?:\s*\.)?\s*(?:nr|no|kood)\b\s*[.:#]*          # 'Reg nr', 'Reg.nr:', 'Registrikood'
    | reg\s*[.:]+                                                 # 'Reg.', 'Reg:'
    | (?:arve|invoice|iban)(?:\s*(?:nr|no)\b)?\s*[.:#]+           # 'Arve nr:', 'IBAN:'
    | (?:arve|invoice|iban)(?:\s*(?:nr|no)\b)?\s+                 # 'Arve nr 2024001', 'IBAN EE38 ...'
    | (?:nr|no|n\u00ba)\s*[.:#]+                                   # 'nr.', 'nr:', 'No.'
    | (?:nr|no|n\u00ba)\b\s+                                       # a bare 'nr' word before the value
    | \#                                                          # '#4411'
    )""", re.I | re.X)


def clean_value_words(name: str, words: list):
    """(words, message): for reg_number / invoice_no / iban, drop a label prefix from the
    start of the value words. Whole label words are dropped; a word that starts with the
    label is replaced by a copy holding the rest (same id and box). message is '' or
    "Removed 'nr.' from the value"."""
    if name not in _CLEANED_FIELDS or not words:
        return words, ""
    joined = " ".join(w["text"] for w in words)
    m = _VALUE_PREFIX.match(joined)
    if not m:
        return words, ""
    cut = m.end()
    while cut < len(joined) and joined[cut] in " .:;,#":        # stray punctuation and spaces
        cut += 1
    if cut >= len(joined):
        return words, ""                                         # nothing but a label: let the parser say so
    out, start = [], 0
    for w in words:
        end = start + len(w["text"])
        if start >= cut:
            out.append(w)
        elif end > cut:
            piece = dict(w)
            piece["text"] = w["text"][cut - start:]
            out.append(piece)
        start = end + 1
    return out, f"Removed '{joined[:cut].strip()}' from the value"


def _label_only(name: str, words: list) -> bool:
    """True when the words are nothing but a label prefix ('nr', 'nr.', 'Reg nr:')."""
    if name not in _CLEANED_FIELDS or not words:
        return False
    joined = " ".join(w["text"] for w in words)
    m = _VALUE_PREFIX.match(joined + " 0")             # a stand-in value after the run
    return bool(m) and m.end() >= len(joined)


def _join_messages(*parts):
    return " ".join(p for p in parts if p)


def _result(status, value=None, page=None, used=(), message=""):
    return {"value": value, "status": status, "page": page,
            "word_ids": [w["i"] for w in used], "message": message}


def missing_fields(message="No template for this supplier yet: select each value once to teach Orbix"):
    return {name: _result("missing", message=message) for name in FIELDS}


def _label_key(text: str) -> str:
    """Label text for matching: normalised, with spaces and . : ; , # ( ) [ ] * removed,
    so 'Reg. nr', 'Reg nr.', 'Reg.nr:' and the words 'Reg' + 'nr.' all read 'regnr'."""
    return re.sub(r"[\s.:;,#()\[\]*]+", "", norm(text))


def _label_spans(line, want):
    """(s, e) for every run of whole consecutive words line[s..e] whose label keys
    concatenate to `want`, however the label was split into words."""
    keys = [_label_key(w["text"]) for w in line]
    for s in range(len(line)):
        if not keys[s] or not want.startswith(keys[s]):
            continue
        acc = ""
        for e in range(s, len(line)):
            acc += keys[e]
            if acc == want:
                yield s, e
                break
            if not want.startswith(acc):
                break


def _find_anchor(lines_by_page, anchor, pref_page, bbox):
    """All occurrences of the anchor as consecutive whole words on one line, matched on
    the label key (so a template taught on 'Reg.nr:' finds 'Reg. nr' and the reverse).
    Preference: the template page, then the occurrence nearest the saved bbox."""
    want = _label_key(anchor or "")
    if not want:
        return None
    hits = []
    for page, lines in lines_by_page.items():
        for li, line in enumerate(lines):
            for s, e in _label_spans(line, want):
                hits.append((page, li, s, e))
    if not hits:
        return None

    def rank(h):
        page, li, s, e = h
        w = lines_by_page[page][li][e]
        dist = 0.0
        if bbox and None not in bbox:
            dist = abs(w["x1"] - bbox[0]) + abs(w["y0"] - bbox[1])
        return (0 if page == pref_page else 1, dist, page, li)
    return min(hits, key=rank)


def _value_words(lines_by_page, hit, direction):
    page, li, s, e = hit
    lines = lines_by_page[page]
    line = lines[li]
    label_last, label_first = line[e], line[s]
    if direction == "right":
        rest = [w for w in line[e + 1:] if w["x0"] >= label_last["x1"] - 0.5]
        return _run_right(rest, 0)
    # below: the nearest line underneath with a word starting under the label
    h = _line_height(line)
    for nxt in lines[li + 1:]:
        if nxt[0]["y0"] - label_first["y1"] > BELOW_MAX * h:
            break
        for k, w in enumerate(nxt):
            if label_first["x0"] - 15 <= w["x0"] <= label_last["x1"] + 15 or \
               (w["x0"] < label_first["x0"] and w["x1"] > label_first["x0"]):
                return _run_right(nxt, k)
    return []


def _bbox_words(lines_by_page, tf):
    page = tf.get("page") or 1
    x0, y0, x1, y1 = tf.get("bbox_x0"), tf.get("bbox_y0"), tf.get("bbox_x1"), tf.get("bbox_y1")
    if None in (x0, y0, x1, y1):
        return []
    out = []
    for line in lines_by_page.get(page, []):
        for w in line:
            cx, cy = (w["x0"] + w["x1"]) / 2, (w["y0"] + w["y1"]) / 2
            if x0 - BBOX_PAD <= cx <= x1 + BBOX_PAD and y0 - BBOX_PAD <= cy <= y1 + BBOX_PAD:
                out.append(w)
    return out


def _contiguous(left, right):
    """True when `right` continues the same run of text as `left` (same gap rule as _run_right)."""
    return right["x0"] - left["x1"] <= max(COLUMN_GAP, 1.2 * (left["y1"] - left["y0"]))


def _labelish(w):
    """A word that reads as label text (has a letter) rather than an amount or currency."""
    return bool(re.search(r"[^\W\d_]", w["text"])) and norm(w["text"].strip("€:")) not in _CURRENCY


def _whole_label_hits(lines_by_page, anchor, direction):
    """Every occurrence of the anchor that is the WHOLE label, in reading order (page, line, x).
    'Kokku' does not match inside 'Lehekülje kokku' or 'Vahesumma kokku', and 'Summa' does not
    match the start of 'Summa kokku'. For 'below' the anchor must be the whole header run."""
    want = _label_key(anchor or "")
    if not want:
        return []
    hits = []
    for page in sorted(lines_by_page):
        for li, line in enumerate(lines_by_page[page]):
            for s, e in _label_spans(line, want):
                if s > 0 and _contiguous(line[s - 1], line[s]):
                    continue                     # a longer label continues to the left
                if e + 1 < len(line) and _contiguous(line[e], line[e + 1]):
                    if direction == "below" or _labelish(line[e + 1]):
                        continue                 # the label (or header) continues to the right
                hits.append((page, li, s, e))
    return hits


def _run_amount(lines_by_page, tf):
    """Amount by label: the LAST whole-label match in reading order that has a parseable
    amount next to it. The saved page and bbox are not used for ranking, so totals that
    move down the page or onto page 2/3 are found. Returns None when the label is absent."""
    anchor, direction = tf["anchor_text"], tf.get("direction") or "right"
    hits = _whole_label_hits(lines_by_page, anchor, direction)
    if not hits:
        return None
    results = []                                 # (hit, value, used_words, error)
    for hit in hits:
        candidates = _value_words(lines_by_page, hit, direction)
        if not candidates:
            results.append((hit, None, [], None))
            continue
        try:
            value, used = parse_amount(candidates)
            results.append((hit, value, used, None))
        except ValueError as exc:
            results.append((hit, None, candidates[:6], str(exc)))
    readable = [r for r in results if r[1] is not None]
    if not readable:
        last = results[-1]
        if last[2]:
            return _result("invalid", page=last[0][0], used=last[2], message=last[3])
        return _result("missing", page=last[0][0], message=f"Found '{anchor}' but no value next to it")
    chosen = readable[-1]
    page = chosen[0][0]
    message = ""
    if chosen is not results[-1]:
        # Never hand back an earlier value silently when the last label had no readable amount
        message = (f"The last '{anchor}' (page {results[-1][0][0]}) has no readable amount; "
                   f"used an earlier one (page {page}). Please check.")
    elif len({r[1] for r in readable}) > 1:
        message = f"Label found {len(results)} times; used the last one (page {page}). Please check."
    return _result("ok", value=chosen[1], page=page, used=chosen[2], message=message)


def run_field(lines_by_page, tf):
    name = tf["field_name"]
    parser = PARSERS[name]
    bbox = (tf.get("bbox_x0"), tf.get("bbox_y0"), tf.get("bbox_x1"), tf.get("bbox_y1"))
    candidates, how = [], ""
    if name == "amount" and tf.get("anchor_text"):
        found = _run_amount(lines_by_page, tf)
        if found is not None:
            return found
        # label absent everywhere: fall through to the saved position, which always warns
    elif tf.get("anchor_text"):
        hit = _find_anchor(lines_by_page, tf["anchor_text"], tf.get("page") or 1, bbox)
        if hit:
            direction = tf.get("direction") or "right"
            candidates = _value_words(lines_by_page, hit, direction)
            if direction == "right" and _label_only(name, candidates):
                # The run after the saved label is more label ('Reg' + 'nr' when the template was
                # taught as 'Reg'): treat it as part of the label and take the next run
                line = lines_by_page[hit[0]][hit[1]]
                end = max(line.index(w) for w in candidates)
                candidates = _value_words(lines_by_page, (hit[0], hit[1], hit[2], end), direction)
            how = "anchor"
            if not candidates:
                return _result("missing", page=hit[0],
                               message=f"Found '{tf['anchor_text']}' but no value next to it")
    if not candidates:
        candidates = _bbox_words(lines_by_page, tf)
        how = "position" if candidates else ""
    if not candidates:
        label = f"'{tf['anchor_text']}'" if tf.get("anchor_text") else "the saved position"
        return _result("missing", message=f"Could not find {label} on this invoice")
    candidates, cleaned = clean_value_words(name, candidates)      # informational, never blocking
    try:
        value, used = parser(candidates)
    except ValueError as exc:
        return _result("invalid", page=candidates[0]["page"], used=candidates[:6], message=str(exc))
    if how == "anchor":
        msg = ""
    elif tf.get("anchor_text"):
        msg = "Found by position only: the label was not on this invoice. Please double-check."
    else:
        msg = "Found by position only (the template has no label for this field). Please double-check."
    return _result("ok", value=value, page=used[0]["page"], used=used,
                   message=_join_messages(cleaned + "." if cleaned else "", msg))


def run_template(doc: dict, template_fields: list) -> dict:
    lines_by_page = group_lines(doc["words"])
    fields = {name: _result("missing", message="This template does not cover this field")
              for name in FIELDS}
    for tf in template_fields:
        if tf["field_name"] in PARSERS:
            fields[tf["field_name"]] = run_field(lines_by_page, tf)
    # OCR words carry a confidence: a field built from an uncertain word asks for a check
    conf = {w["i"]: w["conf"] for w in doc["words"] if isinstance(w.get("conf"), (int, float))}
    if conf:
        for f in fields.values():
            if any(conf.get(i, 100.0) < LOW_CONF for i in f["word_ids"]) and LOW_CONF_MSG not in f["message"]:
                f["message"] = _join_messages(f["message"], LOW_CONF_MSG)
    return fields


# ======================================================================
# Deriving a template from the user's selection
# ======================================================================

def _label_run(words):
    """Trim a run of words to the label part (must contain letters), max 5 words."""
    words = words[-5:]
    text = " ".join(w["text"] for w in words).strip().rstrip(":").strip()
    return text if re.search(r"[^\W\d_]", text) and len(text) <= 100 else None


def derive_template(doc: dict, selection: dict) -> list:
    """selection = {field_name: {"word_ids": [...]}} -> list of template field dicts."""
    by_id = {w["i"]: w for w in doc["words"]}
    lines_by_page = group_lines(doc["words"])
    line_of = {}
    for page, lines in lines_by_page.items():
        for li, line in enumerate(lines):
            for w in line:
                line_of[w["i"]] = (page, li)
    out = []
    if not selection:
        raise ExtractError(422, "Select at least one field.")
    for name, sel in selection.items():
        if name not in PARSERS:
            raise ExtractError(422, f"Unknown field '{name}'.")
        ids = list(dict.fromkeys(sel.get("word_ids") or []))
        if not ids or len(ids) > 12:
            raise ExtractError(422, f"Select 1 to 12 words for {name}.")
        if any(i not in by_id for i in ids):
            raise ExtractError(422, f"Some selected words for {name} are not in this import.")
        chosen = sorted((by_id[i] for i in ids), key=lambda w: (line_of[w["i"]][1], w["x0"]))
        pages = {w["page"] for w in chosen}
        if len(pages) != 1:
            raise ExtractError(422, f"The words for {name} must be on one page.")
        page = pages.pop()
        # A label selected with the value ('nr.' + '10030746', or a glued 'nr.10030746' in an
        # import stored before glued tokens were split) is dropped: it becomes the anchor instead
        chosen, cleaned = clean_value_words(name, chosen)
        try:
            value, _ = PARSERS[name](chosen)
        except ValueError as exc:
            raise ExtractError(422, f"The selection for {name} does not parse: {exc}.")
        x0 = min(w["x0"] for w in chosen); y0 = min(w["y0"] for w in chosen)
        x1 = max(w["x1"] for w in chosen); y1 = max(w["y1"] for w in chosen)
        first = chosen[0]
        _, li = line_of[first["i"]]
        line = lines_by_page[page][li]
        chosen_ids = {w["i"] for w in chosen}

        anchor, direction = None, "right"
        # 1) a label to the left on the same line (the words just before the value)
        left = [w for w in line if w["x1"] <= x0 + 0.5 and w["i"] not in chosen_ids]
        if left:
            run = [left[-1]]
            for w in reversed(left[:-1]):
                if run[0]["x0"] - w["x1"] > max(COLUMN_GAP, 1.2 * (w["y1"] - w["y0"])):
                    break
                run.insert(0, w)
            anchor = _label_run(run)
        # 2) otherwise a label on the line above, over the value
        if not anchor:
            lines = lines_by_page[page]
            h = _line_height(line)
            for prev in reversed(lines[:li]):
                if first["y0"] - max(w["y1"] for w in prev) > BELOW_MAX * h:
                    break
                over = [w for w in prev if w["x1"] >= x0 - 15 and w["x0"] <= x1 + 15]
                if over:
                    k = prev.index(over[0])
                    if name == "amount":
                        # store the whole header run, so the whole-label match finds it again
                        while k > 0 and _contiguous(prev[k - 1], prev[k]):
                            k -= 1
                    anchor = _label_run(_run_right(prev, k))
                    if anchor:
                        direction = "below"
                    break
        field = {"field_name": name, "anchor_text": anchor, "direction": direction, "page": page,
                 "bbox_x0": x0, "bbox_y0": y0, "bbox_x1": x1, "bbox_y1": y1}
        if cleaned:
            field["message"] = cleaned + "."               # informational; imports.py stores only the columns above
        # Self-check: the template must find the same value on its own source
        check = run_field(lines_by_page, field)
        if anchor and (check["status"] != "ok" or check["value"] != value):
            field["anchor_text"], field["direction"] = None, "right"   # position only
        out.append(field)
    return out
