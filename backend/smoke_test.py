"""Smoke test: hit every API endpoint and print PASS/FAIL.

Start the API first (uvicorn app.main:app), run `python seed_users.py` once,
then: python smoke_test.py
Needs `requests` (pip install requests).

It logs in as the public demo user and creates a throwaway "Smoke Test Co"
company (owned by the demo user) with some rows in it, then checks:
- every endpoint works for a logged-in member
- calls without a session get 401
- the demo user gets 404 on every company it does not belong to
  (including the personal company); these probes are read-only
- PDF import: supplier reg. number/IBAN, extract without a template, teach a
  template from word ids, extract a moved layout, fraud-guard mismatch,
  confirm, duplicate -> 409, viewer -> 403, outsider -> 404
  (needs the sample PDFs: python tests/make_sample_invoice.py)
- Round 3: location edit + keywords, location suggestion on extract, sharp
  page render (PNG + X-Scale), bulk add (happy path and all-or-nothing
  failure), invoice dossier, location-filtered reports and spend by location
- Glued label+value tokens (engine level, no server or database needed):
  python smoke_test.py --engine   runs only these; a full run starts with them.
  Glued words split into exact touching pieces, plain IBANs / invoice numbers /
  amounts / e-mail stay whole, a template taught on the glued file reads the
  spaced twin and the reverse, saved labels match however they are split,
  and value cleaning removes 'nr.' with an informational message.
  Scanned pages through OCR with a FAKE engine (no OCR engine needed): ocr keys,
  ids, splitting, templates both ways, low-confidence message, mixed PDFs, engine
  failure, the time budget and ocr.py's TSV / language / pixel-to-point code.
  (Needs pdfplumber and reportlab; the PDFs are written to a temp folder.)
"""
import atexit
import secrets
import sys
import time
from datetime import date
from pathlib import Path



def engine_checks(record):
    """Pure-Python checks of app.extract on freshly generated glued/spaced PDFs."""
    import importlib.util
    import tempfile
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from app import extract as X
    spec = importlib.util.spec_from_file_location(
        "make_sample_invoice", Path(__file__).resolve().parent / "tests" / "make_sample_invoice.py")
    gen = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gen)
    g = gen.GLUED

    # 1) The split rules on their own
    split_cases = {
        "nr.10030746": ("nr.", "10030746"), "No.12345": ("No.", "12345"),
        "Reg.nr:10030746": ("Reg.nr:", "10030746"), "Arve:2024001": ("Arve:", "2024001"),
        "Kokku:123,45": ("Kokku:", "123,45"), "#4411": ("#", "4411"),
        "IBAN:EE382200221020145685": ("IBAN:", "EE382200221020145685"),
        "Kuupäev:01.03.2026": ("Kuupäev:", "01.03.2026"), "Nr.A123": ("Nr.", "A123"),
    }
    for text, want in split_cases.items():
        got = X.split_text(text)
        record(got == want, f"split '{text}' -> {want}", str(got))
    for text in ("EE382200221020145685", "NP-221", "ARVE2024001", "1.234,56", "01.03.2026",
                 "arved@example.com", "https://example.com/a1", "www.example.com", "KMKR",
                 "Arve:NWB-2026-0042", "nr.", "e-post:", "St.Peterburi"):
        record(X.split_text(text) is None, f"'{text}' is never split", str(X.split_text(text)))

    # 2) Estimated cut (OCR words have no character boxes): pieces touch, inside the box
    ocr = X.split_glued_words([{"text": "nr.10030746", "page": 1, "x0": 100.0, "y0": 10.0, "x1": 160.0,
                                "y1": 20.0, "conf": 90.0}, {"text": "Kokku", "page": 1, "x0": 170.0,
                                "y0": 10.0, "x1": 200.0, "y1": 20.0, "conf": 90.0}])
    record([w["text"] for w in ocr] == ["nr.", "10030746", "Kokku"] and [w["i"] for w in ocr] == [0, 1, 2]
           and ocr[0]["x0"] == 100.0 and ocr[0]["x1"] == ocr[1]["x0"] and 100 < ocr[0]["x1"] < 160
           and ocr[1]["x1"] == 160.0 and ocr[1]["conf"] == 90.0,
           "OCR word without char boxes: estimated cut, touching pieces, ids renumbered", str(ocr))

    with tempfile.TemporaryDirectory() as tmp:
        glued_pdf, spaced_pdf = Path(tmp) / "glued.pdf", Path(tmp) / "spaced.pdf"
        gen.glued_invoice(glued_pdf)
        gen.spaced_invoice(spaced_pdf)
        glued = X.read_pdf(glued_pdf.read_bytes(), images=False)
        spaced = X.read_pdf(spaced_pdf.read_bytes(), images=False)
        import pdfplumber
        with pdfplumber.open(str(glued_pdf)) as pdf:          # the unsplit words, with character boxes
            raw = pdf.pages[0].extract_words(x_tolerance=1.5, y_tolerance=2, keep_blank_chars=False,
                                             return_chars=True)

    words = glued["words"]
    texts = [w["text"] for w in words]
    record([w["i"] for w in words] == list(range(len(words))), "word ids are the running index (unique, in order)", "")

    def pieces_of(original):
        """The consecutive words that replaced `original`, and the original pdfplumber box."""
        box = next((r for r in raw if r["text"] == original), None)
        for k in range(len(words) - 1):
            if words[k]["text"] + words[k + 1]["text"] == original:
                return words[k:k + 2], box
        return None, box

    expected = {"nr." + g["reg_number"]: ["nr.", g["reg_number"]],
                "IBAN:" + g["iban"]: ["IBAN:", g["iban"]],
                "nr." + g["invoice_no"]: ["nr.", g["invoice_no"]],
                "Kuupäev:" + g["issue_date"][0]: ["Kuupäev:", g["issue_date"][0]],
                "Kokku:" + g["amount"][0]: ["Kokku:", g["amount"][0]]}
    for original, want in expected.items():
        got, box = pieces_of(original)
        good = bool(got and box) and [w["text"] for w in got] == want
        if good:
            a, b = got
            good = (a["x1"] == b["x0"]                                   # touching, no overlap
                    and abs(a["x0"] - round(box["x0"], 2)) < 0.01 and abs(b["x1"] - round(box["x1"], 2)) < 0.01
                    and a["x0"] < a["x1"] < b["x1"]                      # inside the original box
                    and a["y0"] == b["y0"] and a["y1"] == b["y1"] and a["page"] == b["page"]
                    and b["i"] == a["i"] + 1)
        record(good, f"glued '{original}' -> {want}: exact touching boxes inside the original", str(got)[:200])
    # the cut sits at the first value character's left edge (character geometry, not an estimate)
    reg = next(r for r in raw if r["text"] == "nr." + g["reg_number"])
    got, _ = pieces_of("nr." + g["reg_number"])
    record(bool(got) and got[0]["x1"] == round(reg["chars"][3]["x0"], 2),
           "cut at the exact character boundary from the PDF's character boxes", str(got)[:160])
    for whole in (g["other_iban"], "NP-221", "ARVE2024001", "1.234,56", "arved@example.com", "e-post:"):
        record(whole in texts, f"'{whole}' stays one word", str([t for t in texts if t[:3] == whole[:3]]))

    # 3) Teach on the glued file, read the spaced twin; and the reverse
    def ids_after(doc, label_words, count):
        ws = doc["words"]
        for k in range(len(ws)):
            if [w["text"] for w in ws[k:k + len(label_words)]] == label_words:
                y = ws[k]["y0"]
                return [w["i"] for w in ws[k + len(label_words):] if abs(w["y0"] - y) < 3][:count]
        return []

    want_values = {"reg_number": g["reg_number"], "iban": g["iban"], "invoice_no": g["invoice_no"],
                   "issue_date": g["issue_date"][1], "amount": g["amount"][1]}
    teach_glued = {"reg_number": ids_after(glued, ["Reg", "nr."], 1), "iban": ids_after(glued, ["IBAN:"], 1),
                   "invoice_no": ids_after(glued, ["Arve", "nr."], 1),
                   "issue_date": ids_after(glued, ["Kuupäev:"], 1), "amount": ids_after(glued, ["Kokku:"], 1)}
    teach_spaced = {"reg_number": ids_after(spaced, ["Reg.", "nr"], 1), "iban": ids_after(spaced, ["IBAN:"], 5),
                    "invoice_no": ids_after(spaced, ["Arve", "nr."], 1),
                    "issue_date": ids_after(spaced, ["Kuupäev:"], 1), "amount": ids_after(spaced, ["Kokku:"], 1)}
    for taught, source, target, sel in (("glued", glued, spaced, teach_glued), ("spaced", spaced, glued, teach_spaced)):
        try:
            tfields = X.derive_template(source, {k: {"word_ids": v} for k, v in sel.items()})
        except X.ExtractError as exc:
            record(False, f"teach on the {taught} file", exc.message)
            continue
        anchors = {f["field_name"]: f["anchor_text"] for f in tfields}
        record(all(anchors.values()), f"template taught on the {taught} file has a label for every field", str(anchors))
        got = X.run_template(target, tfields)
        for name, value in want_values.items():
            f = got[name]
            record(f["status"] == "ok" and f["value"] == value and not f["message"],
                   f"taught on {taught}, read the other file: {name} = {value}", str(f)[:200])

    # 4) Saved labels match however the label words are split now
    for anchor in ("Reg nr.", "Reg. nr", "Reg.nr:", "reg nr"):
        for doc_name, doc in (("glued", glued), ("spaced", spaced)):
            f = X.run_template(doc, [{"field_name": "reg_number", "anchor_text": anchor, "direction": "right",
                                      "page": 1, "bbox_x0": None, "bbox_y0": None, "bbox_x1": None, "bbox_y1": None}])
            r = f["reg_number"]
            record(r["status"] == "ok" and r["value"] == g["reg_number"],
                   f"saved label '{anchor}' reads the {doc_name} file", str(r)[:160])

    # 5) Value cleaning (defence in depth): an import stored before glued tokens were split
    old = {"pages": glued["pages"], "words": []}
    for k, r in enumerate(raw):                                  # the unsplit word list
        old["words"].append({"i": k, "page": 1, "text": r["text"], "x0": round(r["x0"], 2),
                             "y0": round(r["top"], 2), "x1": round(r["x1"], 2), "y1": round(r["bottom"], 2)})
    glued_id = next(w["i"] for w in old["words"] if w["text"] == "nr." + g["reg_number"])
    tf = X.derive_template(old, {"reg_number": {"word_ids": [glued_id]}})[0]
    record(tf.get("message") == "Removed 'nr.' from the value." and tf["anchor_text"] == "Reg",
           "teaching on a stored glued word strips 'nr.' (informational message)", str(tf))
    r = X.run_template(old, [tf])["reg_number"]
    record(r["status"] == "ok" and r["value"] == g["reg_number"] and r["message"].startswith("Removed 'nr.'"),
           "reading the glued word: value without 'nr.', status ok, message says what was removed", str(r))
    r = X.run_template(spaced, [tf])["reg_number"]
    record(r["status"] == "ok" and r["value"] == g["reg_number"],
           "that template ('Reg') also reads the spaced file", str(r)[:160])
    for name, text, value in (("reg_number", "nr: 10030746", "10030746"), ("invoice_no", "#4411", "4411"),
                              ("iban", "IBAN: " + gen.grouped(g["iban"]).lower(), g["iban"])):
        ws = [{"i": k, "page": 1, "text": t, "x0": 10.0 * k, "y0": 0.0, "x1": 10.0 * k + 8, "y1": 9.0}
              for k, t in enumerate(text.split())]
        cleaned, msg = X.clean_value_words(name, ws)
        try:
            v, _ = X.PARSERS[name](cleaned)
        except ValueError as exc:
            v = str(exc)
        record(v == value and msg.startswith("Removed"), f"clean {name} '{text}' -> {value}", f"{v} / {msg}")
    for name, text in (("invoice_no", "ARVE2024001"), ("invoice_no", "NO123"), ("invoice_no", "NP-221")):
        ws = [{"i": 0, "page": 1, "text": text, "x0": 0.0, "y0": 0.0, "x1": 50.0, "y1": 9.0}]
        cleaned, msg = X.clean_value_words(name, ws)
        record(cleaned[0]["text"] == text and not msg, f"'{text}' is not cleaned", msg)

    ocr_checks(record, X, gen)


def ocr_checks(record, X, gen):
    """Scanned pages through OCR, with a FAKE engine (no Tesseract/RapidOCR needed): the fake
    returns the original PDF's words (glued, unsplit) mapped through the render scale."""
    import io
    import subprocess
    import tempfile
    import pdfplumber
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen import canvas
    from app import ocr

    def scan_page(c, pdf_path):
        """Draw page 1 of pdf_path as a picture only (no text layer)."""
        with pdfplumber.open(str(pdf_path)) as pdf:
            img = pdf.pages[0].to_image(resolution=150).original.convert("RGB")
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        buf.seek(0)
        c.drawImage(ImageReader(buf), 0, 0, width=A4[0], height=A4[1])
        c.showPage()

    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        glued_pdf = tmp / "glued.pdf"
        gen.glued_invoice(glued_pdf)
        with pdfplumber.open(str(glued_pdf)) as pdf:
            raw = pdf.pages[0].extract_words(x_tolerance=1.5, y_tolerance=2, keep_blank_chars=False)
        scan_pdf, mixed_pdf = tmp / "scan.pdf", tmp / "mixed.pdf"
        c = canvas.Canvas(str(scan_pdf), pagesize=A4)
        scan_page(c, glued_pdf)
        c.save()
        c = canvas.Canvas(str(mixed_pdf), pagesize=A4)          # page 1 text, page 2 scanned
        c.setFont("Helvetica", 11)
        c.drawString(60, A4[1] - 80, "Kaaskiri")
        c.drawString(60, A4[1] - 98, "Arve on lisatud järgmisel lehel.")
        c.showPage()
        scan_page(c, glued_pdf)
        c.save()
        text_doc = X.read_pdf(glued_pdf.read_bytes(), images=False)
        scan_bytes, mixed_bytes = scan_pdf.read_bytes(), mixed_pdf.read_bytes()

    low = "nr." + gen.GLUED["reg_number"]                        # this word comes back uncertain
    calls = []

    def fake_words(png, scale, page_w, page_h):
        from PIL import Image
        w_px, h_px = Image.open(io.BytesIO(png)).size
        calls.append((round(scale, 4), round(w_px / page_w, 4), max(w_px, h_px)))
        out = []
        for r in raw:                                            # points -> render pixels -> points
            px = [r["x0"] * scale, r["top"] * scale, r["x1"] * scale, r["bottom"] * scale]
            out.append({"text": r["text"], "x0": round(px[0] / scale, 2), "y0": round(px[1] / scale, 2),
                        "x1": round(px[2] / scale, 2), "y1": round(px[3] / scale, 2),
                        "conf": 50.0 if r["text"] == low else 95.0})
        return out

    saved = (ocr.available, ocr.ocr_words, ocr.engine_name, ocr.warnings, X.OCR_BUDGET_S)

    def restore():
        ocr.available, ocr.ocr_words, ocr.engine_name, ocr.warnings, X.OCR_BUDGET_S = saved

    def read(data):
        try:
            return X.read_pdf(data, images=False), None
        except X.ExtractError as exc:
            return None, exc

    try:
        # 1) No engine: today's refusal, word for word
        ocr.available = lambda: False
        doc, err = read(scan_bytes)
        record(doc is None and err.status == 422 and err.message == X.NO_TEXT,
               "no OCR engine: scanned PDF gets the unchanged friendly refusal", str(err and err.message))
        doc, err = read(mixed_bytes)
        record(doc is not None and "ocr" not in doc and all("source" not in p for p in doc["pages"])
               and {w["page"] for w in doc["words"]} == {1},
               "no OCR engine: mixed PDF reads its text page as before, no OCR keys", str(err and err.message))

        # 2) Fake engine on the scanned invoice
        ocr.available = lambda: True
        ocr.ocr_words = fake_words
        ocr.engine_name = lambda: "fake"
        ocr.warnings = lambda: ["fake engine"]
        doc, err = read(scan_bytes)
        record(doc is not None and doc.get("ocr") is True and doc.get("ocr_engine") == "fake"
               and doc.get("ocr_warnings") == ["fake engine"] and doc["pages"][0].get("source") == "ocr",
               "scanned PDF with an engine: ocr true, engine, warnings, page source 'ocr'",
               str(err and err.message) if err else str({k: doc.get(k) for k in ("ocr", "ocr_engine")}))
        if doc:
            ws = doc["words"]
            record([w["i"] for w in ws] == list(range(len(ws))), "OCR word ids are consecutive from 0", "")
            joined = [w["text"] for w in ws]
            record("".join(joined) == "".join(r["text"] for r in raw),
                   "OCR words keep the engine's reading order", "")
            k = next((n for n in range(len(ws) - 1) if ws[n]["text"] == "nr." and ws[n + 1]["text"] == gen.GLUED["reg_number"]), None)
            record(k is not None and ws[k]["x1"] == ws[k + 1]["x0"] and ws[k]["conf"] == ws[k + 1]["conf"] == 50.0,
                   "glued OCR word split into touching pieces that keep their conf", str(ws[k:k + 2] if k else None))
            record(all(isinstance(w.get("conf"), float) for w in ws), "every OCR word carries conf", "")
            sc, ratio, longest = calls[-1]
            record(abs(sc - 300 / 72) < 0.01 and abs(sc - ratio) < 0.01 and longest <= X.OCR_MAX_PX,
                   "page rendered at ~300 dpi (scale = dpi/72 = image px per point), longest side <= 4000",
                   str(calls[-1]))

            # 3) A template taught on the text-layer file reads the scanned one, and the reverse
            def ids_after(d, label_words, count):
                w2 = d["words"]
                for n in range(len(w2)):
                    if [w["text"] for w in w2[n:n + len(label_words)]] == label_words:
                        return [w["i"] for w in w2[n + len(label_words):] if abs(w["y0"] - w2[n]["y0"]) < 3][:count]
                return []
            sel = lambda d: {"reg_number": {"word_ids": ids_after(d, ["Reg", "nr."], 1)},
                             "iban": {"word_ids": ids_after(d, ["IBAN:"], 1)},
                             "invoice_no": {"word_ids": ids_after(d, ["Arve", "nr."], 1)},
                             "amount": {"word_ids": ids_after(d, ["Kokku:"], 1)}}
            want = {"reg_number": gen.GLUED["reg_number"], "iban": gen.GLUED["iban"],
                    "invoice_no": gen.GLUED["invoice_no"], "amount": gen.GLUED["amount"][1]}
            for taught, src, dst in (("text", text_doc, doc), ("OCR", doc, text_doc)):
                try:
                    got = X.run_template(dst, X.derive_template(src, sel(src)))
                except X.ExtractError as exc:
                    record(False, f"template taught on the {taught} file", exc.message)
                    continue
                for name, value in want.items():
                    f = got[name]
                    expect_low = dst is doc and name == "reg_number"
                    record(f["status"] == "ok" and f["value"] == value
                           and (X.LOW_CONF_MSG in f["message"]) == expect_low,
                           f"taught on {taught}: {name} = {value}"
                           + (" with the low-confidence message" if expect_low else ", no low-confidence message"),
                           str(f)[:200])

        # 4) Mixed PDF: page 1 text layer, page 2 OCR, ids running across pages
        doc, err = read(mixed_bytes)
        if doc is None:
            record(False, "mixed text+scan PDF", err.message)
        else:
            ws = doc["words"]
            pages = [w["page"] for w in ws]
            record([p.get("source") for p in doc["pages"]] == ["text", "ocr"] and doc.get("ocr") is True,
                   "mixed PDF: page sources text, ocr", str([p.get("source") for p in doc["pages"]]))
            record([w["i"] for w in ws] == list(range(len(ws))) and pages == sorted(pages) and set(pages) == {1, 2}
                   and all("conf" not in w for w in ws if w["page"] == 1) and all("conf" in w for w in ws if w["page"] == 2),
                   "mixed PDF: ids consecutive across pages, page 1 words before page 2, conf only on OCR words", "")
            got = X.run_template(doc, X.derive_template(text_doc, sel(text_doc)))
            record(all(got[n]["status"] == "ok" and got[n]["value"] == v and got[n]["page"] == 2 for n, v in want.items()),
                   "mixed PDF: the template finds every field on the scanned page 2", str({n: got[n]["value"] for n in want}))

        # 5) Engine failure: the page stays unread, exactly as without an engine
        def broken(*args):
            raise ocr.OcrError("OCR failed")
        ocr.ocr_words = broken
        doc, err = read(scan_bytes)
        record(doc is None and err.message == X.NO_TEXT, "OcrError on a scan-only PDF: the unchanged refusal",
               str(err and err.message))
        doc, err = read(mixed_bytes)
        record(doc is not None and "ocr" not in doc and {w["page"] for w in doc["words"]} == {1},
               "OcrError on the mixed PDF: text page read, no OCR keys", str(err and err.message))

        # 6) Time budget
        ocr.ocr_words = fake_words
        X.OCR_BUDGET_S = -1.0
        doc, err = read(scan_bytes)
        record(doc is None and err.status == 422 and err.message == X.OCR_SLOW,
               "over the OCR time budget: 'This scanned invoice took too long to read'", str(err and err.message))
    finally:
        restore()

    # 7) ocr.py internals without an engine: TSV parsing, --list-langs, pixel -> point mapping
    tsv = ("level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n"
           "1\t1\t0\t0\t0\t0\t0\t0\t2480\t3508\t-1\t\n"
           "4\t1\t1\t1\t1\t0\t100\t200\t600\t40\t-1\t\n"
           "5\t1\t1\t1\t1\t1\t100\t200\t120\t40\t96.5\tArve\n"
           "5\t1\t1\t1\t1\t2\t240\t200\t300\t40\t91\tnr.2024001\n")
    rows = ocr._parse_tsv(tsv)
    record([r["text"] for r in rows] == ["Arve", "nr.2024001"] and rows[1]["px"] == (240.0, 200.0, 540.0, 240.0)
           and rows[0]["conf"] == 96.5, "ocr: TSV word rows (level 5) with pixel boxes and conf", str(rows))
    saved_run = ocr._run
    try:
        listing = b'List of available languages in "C:\\Program Files\\Tesseract-OCR/tessdata/" (3):\neng\nest\nosd\n'
        ocr._run = lambda args, timeout: subprocess.CompletedProcess(args, 0, listing, b"")
        st = ocr._probe_tesseract("tesseract")
        record(bool(st) and st["lang"] == "est+eng" and not st["warnings"], "ocr: --list-langs header skipped, est+eng chosen", str(st))
        ocr._run = lambda args, timeout: subprocess.CompletedProcess(args, 0, b"List of available languages (2):\neng\nosd\n", b"")
        st = ocr._probe_tesseract("tesseract")
        record(bool(st) and st["lang"] == "eng" and bool(st["warnings"]), "ocr: without Estonian data, eng with a warning", str(st))
    finally:
        ocr._run = saved_run
    saved_detect, saved_tess = ocr._detect, ocr._words_tesseract
    try:
        from PIL import Image
        page_w, page_h, scale = 595.28, 841.89, 150 / 72        # a 150 dpi render: upscaled to 300 dpi inside
        img = Image.new("RGB", (round(page_w * scale), round(page_h * scale)), "white")
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        seen = {}

        def tess(st, im):                                        # a word box at 10%..30% x, 20%..22% y
            seen["size"] = im.size
            W, H = im.size
            return [{"text": "Arve", "px": (0.1 * W, 0.2 * H, 0.3 * W, 0.22 * H), "conf": 88.0},
                    {"text": "faint", "px": (0.5 * W, 0.5 * H, 0.6 * W, 0.52 * H), "conf": 12.0}]
        ocr._detect = lambda: {"engine": "tesseract", "exe": "x", "lang": "eng", "warnings": []}
        ocr._words_tesseract = tess
        words = ocr.ocr_words(buf.getvalue(), scale, page_w, page_h)
        w0 = words[0] if words else {}
        record(len(words) == 1 and abs(w0["x0"] - 0.1 * page_w) < 0.5 and abs(w0["x1"] - 0.3 * page_w) < 0.5
               and abs(w0["y0"] - 0.2 * page_h) < 0.5 and w0["conf"] == 88.0 and max(seen["size"]) > max(img.size),
               "ocr: pixel boxes map back to points (points = pixels / scale), low-conf words dropped", str(words))
    finally:
        ocr._detect, ocr._words_tesseract = saved_detect, saved_tess


if "--engine" in sys.argv:
    _engine_results = []

    def _engine_record(ok, label, detail=""):
        _engine_results.append(ok)
        print(f"{'PASS' if ok else 'FAIL'}  {label}{'' if ok else ' -> ' + detail}")
    engine_checks(_engine_record)
    print(f"\n{sum(_engine_results)}/{len(_engine_results)} engine checks passed")
    sys.exit(0 if all(_engine_results) else 1)

import requests  # noqa: E402  (after the engine-only branch, which needs no HTTP client)

BASE = "http://localhost:8000/api"
TODAY = date.today()
RUN = int(time.time())  # companies.name is UNIQUE, so make each run's name unique
DEMO = {"email": "demo@orbix.app", "password": "orbix2026"}

# --- POST bodies, matching columns in database/invoice_tracker.sql ---
PAYLOADS = {
    "company": {"name": f"Smoke Test Co {RUN}", "reg_number": "00000000"},
    "location": {"name": "Head Office", "address": "1 Test Street", "phone": "+372 0000 0000"},
    "supplier": {"name": "Smoke Supplier", "email": "supplier@example.com", "payment_terms_days": 14},
    "category": {"name": "Office Supplies"},
    # supplier_id / category_id / location_id are filled in at runtime;
    # due_date is omitted so the trg_set_due_date trigger fills it from supplier terms
    "invoice": {"invoice_no": f"SMOKE-{RUN}", "issue_date": TODAY.isoformat(), "amount": 123.45},
    # body for POST /invoices/{id}/pay (mark_paid takes only invoice_id and method)
    "pay": {"method": "bank transfer"},
}
REPORTS = ["summary", "invoices", "invoices/due-soon", "invoices/overdue",
           "spend/by-supplier", "spend/by-category", "spend/monthly", "payments"]

results = []
session = requests.Session()      # carries the orbix_session cookie after login
anon = requests.Session()         # never logs in


def record(ok, label, detail=""):
    results.append(ok)
    print(f"{'PASS' if ok else 'FAIL'}  {label}{'' if ok else ' -> ' + detail}")


# Engine-level glued-token checks first: they need no server or database
try:
    engine_checks(record)
except ImportError as exc:
    record(False, "glued-token engine checks", f"{exc}: pip install -r requirements-dev.txt")


def check(method, path, body=None, expect=None, client=None):
    """Call one endpoint and record PASS/FAIL. With `expect`, the status must
    match exactly; otherwise any status below 400 passes. Returns JSON or None."""
    client = client or session
    label = f"{method} /api{path}" + (f" expects {expect}" if expect else "")
    try:
        r = client.request(method, BASE + path, json=body, timeout=15)
    except Exception as e:  # connection refused, ...
        record(False, label, str(e))
        return None
    ok = r.status_code == expect if expect else r.status_code < 400
    record(ok, label, f"{r.status_code} {r.text[:200]}")
    try:
        return r.json() if ok and r.content else None
    except ValueError:
        return None


def pick_id(data, *keys):
    """Pull an id out of a POST response: tries the given keys, then 'id'."""
    if isinstance(data, list) and data:
        data = data[0]
    if isinstance(data, dict):
        for k in (*keys, "id"):
            if data.get(k) is not None:
                return data[k]
    return None


# Health (public)
check("GET", "/health", client=anon)

# ---------- Without a session: everything else is 401 ----------
for method, path in [("GET", "/auth/me"), ("GET", "/companies"), ("POST", "/companies"),
                     ("GET", "/companies/1/locations"), ("POST", "/companies/1/locations"),
                     ("GET", "/companies/1/suppliers"), ("POST", "/companies/1/suppliers"),
                     ("GET", "/companies/1/categories"), ("POST", "/companies/1/categories"),
                     ("POST", "/companies/1/invoices"), ("POST", "/invoices/1/pay"),
                     ("PATCH", "/companies/1/suppliers/1"), ("GET", "/companies/1/imports"),
                     ("POST", "/companies/1/imports/extract"), ("POST", "/companies/1/imports/1/confirm"),
                     ("POST", "/companies/1/imports/1/reject"), ("POST", "/companies/1/suppliers/1/templates"),
                     ("PATCH", "/companies/1/locations/1"), ("POST", "/companies/1/imports/render"),
                     ("POST", "/companies/1/invoices/bulk"), ("GET", "/companies/1/invoices/1"),
                     ("GET", "/companies/1/spend/by-location"), ("GET", "/companies/1/summary?location_id=1")]:
    check(method, path, body={} if method == "POST" else None, expect=401, client=anon)
for path in REPORTS:
    check("GET", f"/companies/1/{path}", expect=401, client=anon)

# Wrong password: generic 401
check("POST", "/auth/login", {"email": DEMO["email"], "password": "wrong-password"}, expect=401, client=anon)

# ---------- Log in as the demo user ----------
me = check("POST", "/auth/login", DEMO)
if not me:
    print("Demo login failed. Run `python seed_users.py` first, then try again.")
    sys.exit(1)
me = check("GET", "/auth/me") or me
member_ids = {c["company_id"] for c in me.get("companies", [])}
print(f"      demo user is a member of {len(member_ids)} company(ies)")

# Companies: only the user's own
listed = check("GET", "/companies") or []
record({c["company_id"] for c in listed} <= member_ids,
       "GET /api/companies lists only member companies", str([c.get("name") for c in listed]))
cid = pick_id(check("POST", "/companies", PAYLOADS["company"]), "company_id")
if cid is None:
    print("No company_id returned from POST /companies; cannot continue.")
    sys.exit(1)
member_ids.add(cid)

# Lookups for the company
check("GET", f"/companies/{cid}/locations")
loc_id = pick_id(check("POST", f"/companies/{cid}/locations", PAYLOADS["location"]), "location_id")
check("GET", f"/companies/{cid}/suppliers")
sup_id = pick_id(check("POST", f"/companies/{cid}/suppliers", PAYLOADS["supplier"]), "supplier_id")
check("GET", f"/companies/{cid}/categories")
cat_id = pick_id(check("POST", f"/companies/{cid}/categories", PAYLOADS["category"]), "category_id")

# Invoice + payment
invoice = {**PAYLOADS["invoice"], "supplier_id": sup_id, "category_id": cat_id, "location_id": loc_id}
inv_id = pick_id(check("POST", f"/companies/{cid}/invoices", invoice), "invoice_id")
if inv_id is not None:
    check("POST", f"/invoices/{inv_id}/pay", PAYLOADS["pay"])
else:
    record(False, "POST /api/invoices/{id}/pay", "skipped, no invoice_id")

# Reports
for path in REPORTS:
    check("GET", f"/companies/{cid}/{path}")

# ---------- Temporary viewer and outsider (no membership API exists) ----------
# Created directly in the database with random passwords that are never printed,
# and always deleted at exit (atexit runs even if a check fails or the script stops early).
temp_users = []
viewer = outsider = None


def _cleanup_temp_users():
    if not temp_users:
        return
    try:
        from app.db import get_conn
        with get_conn() as conn:
            cur = conn.cursor()
            for uid in temp_users:
                cur.execute("DELETE FROM user_companies WHERE user_id = ?", (uid,))
                cur.execute("DELETE FROM users WHERE user_id = ?", (uid,))
    except Exception as e:
        print(f"WARN  could not delete temporary smoke users {temp_users}: {e}")


atexit.register(_cleanup_temp_users)


def temp_user(tag, role):
    from app.auth import hash_password
    from app.db import get_conn
    email = f"smoke-{tag}-{RUN}@example.invalid"
    password = secrets.token_urlsafe(18)            # never printed
    with get_conn() as conn:
        cur = conn.cursor()
        cur.execute("SET NOCOUNT ON; INSERT INTO users (email, password_hash, full_name, is_demo) "
                    "OUTPUT INSERTED.user_id VALUES (?, ?, ?, 0)",
                    (email, hash_password(password), f"Smoke {tag}"))
        uid = cur.fetchone()[0]
        if role:
            cur.execute("INSERT INTO user_companies (user_id, company_id, role) VALUES (?, ?, ?)",
                        (uid, cid, role))
    temp_users.append(uid)
    s = requests.Session()
    s.post(f"{BASE}/auth/login", json={"email": email, "password": password}, timeout=15)
    return s


try:
    viewer = temp_user("viewer", "viewer")
    outsider = temp_user("outsider", None)
except Exception as e:
    record(False, "create temporary viewer/outsider users", f"{type(e).__name__}: {e}")

# ---------- Isolation: 404 on every company the demo user is not in ----------
# Read-only probes. The personal company (VaishnaviInvest OÜ) is one of these ids;
# a non-member must not be able to tell it apart from a company that does not exist.
foreign = [i for i in range(1, max(member_ids) + 26) if i not in member_ids]
for fid in foreign:
    for path in ["summary", "invoices", "payments"]:
        r = session.get(f"{BASE}/companies/{fid}/{path}", timeout=15)
        if r.status_code != 404:
            record(False, f"GET /api/companies/{fid}/{path} expects 404", f"{r.status_code} {r.text[:120]}")
            break
    else:
        continue
    break
else:
    record(True, f"GET non-member company ids ({len(foreign)} ids incl. the personal company) -> all 404")

# ---------- PDF import ----------
SAMPLES = Path(__file__).resolve().parent / "sample_data"
PDF_A = SAMPLES / "sample_invoice_northwind.pdf"
PDF_B = SAMPLES / "sample_invoice_northwind_moved.pdf"
PDF_SCAN = SAMPLES / "sample_invoice_scanned.pdf"
SAMPLE_IBAN = "EE219900001234567890"            # fictional, valid checksum (see tests/make_sample_invoice.py)
OTHER_IBAN = "EE269900009876543210"             # fictional, valid checksum, deliberately different


def norm_token(t):
    import unicodedata
    t = unicodedata.normalize("NFKD", t)
    t = "".join(ch for ch in t if not unicodedata.combining(ch))
    return t.casefold().strip(".:;,#()[]*")


def words_after(pages, label, count, last=False):
    """Pure helper: ids of the `count` words right after `label` on the same line
    (the first occurrence, or the last one with last=True)."""
    words = [dict(w, page=p.get("page")) for p in pages for w in p["words"]]
    want = [norm_token(x) for x in label.split()]
    found = None
    for k in range(len(words)):
        if [norm_token(w["text"]) for w in words[k:k + len(want)]] == want:
            found = k
            if not last:
                break
    if found is None:
        return []
    y, page = words[found]["y0"], words[found]["page"]
    return [w["i"] for w in words[found + len(want):]
            if w["page"] == page and abs(w["y0"] - y) < 3][:count]


def upload(path, supplier_id, expect, client=None, label=None):
    client = client or session
    label = label or f"POST /api/companies/{cid}/imports/extract ({path.name}) expects {expect}"
    try:
        with open(path, "rb") as fh:
            r = client.post(f"{BASE}/companies/{cid}/imports/extract", timeout=60,
                            data={"supplier_id": str(supplier_id)},
                            files={"file": (path.name, fh, "application/pdf")})
    except Exception as e:
        record(False, label, str(e))
        return None
    record(r.status_code == expect, label, f"{r.status_code} {r.text[:200]}")
    return r.json() if r.status_code == expect and r.content else None


if not (PDF_A.exists() and PDF_B.exists() and PDF_SCAN.exists()):
    record(False, "PDF import checks", "sample PDFs missing: run `python tests/make_sample_invoice.py` first")
else:
    imp_sup = pick_id(check("POST", f"/companies/{cid}/suppliers",
                            {"name": f"Northwind Bakery OÜ (sample {RUN})", "payment_terms_days": 14}),
                      "supplier_id")
    # Supplier details: validation and partial update
    check("PATCH", f"/companies/{cid}/suppliers/{imp_sup}", {"iban": "EE22 9900 0012 3456 7890"}, expect=422)
    check("PATCH", f"/companies/{cid}/suppliers/{imp_sup}", {"reg_number": "12-34"}, expect=422)
    patched = check("PATCH", f"/companies/{cid}/suppliers/{imp_sup}", {"reg_number": " 1234 5678 "}) or {}
    record(patched.get("reg_number") == "12345678" and patched.get("iban") is None,
           "PATCH stores reg_number (spaces stripped), leaves IBAN untouched", str(patched))
    rows = check("GET", f"/companies/{cid}/suppliers") or []
    row = next((r for r in rows if r.get("supplier_id") == imp_sup), {})
    record(row.get("has_template") is False, "new supplier has_template is false", str(row))

    # Error paths of the upload itself
    upload(PDF_SCAN, imp_sup, 422)
    try:
        r = session.post(f"{BASE}/companies/{cid}/imports/extract", timeout=30, data={"supplier_id": str(imp_sup)},
                         files={"file": ("note.txt", b"plain text, not a pdf", "text/plain")})
        record(r.status_code == 415, "extract a text file expects 415", f"{r.status_code} {r.text[:120]}")
    except Exception as e:
        record(False, "extract a text file expects 415", str(e))

    # 1) First extraction: no template yet, every field missing
    first = upload(PDF_A, imp_sup, 201) or {}
    record(first.get("template") is None and all(f["status"] == "missing" for f in first.get("fields", {}).values()),
           "first extract: template null, all fields missing", str(first.get("fields"))[:200])
    pg = (first.get("pages") or [{}])[0]
    record(pg.get("image", "missing") is None and pg.get("width", 0) > 0 and pg.get("height", 0) > 0
           and bool(pg.get("words")), "extract returns pages with size and words, image null (use /render)", str(pg)[:200])

    # 2) Teach the template by word ids
    pages = first.get("pages", [])
    selection = {
        "invoice_no": {"word_ids": words_after(pages, "Arve nr:", 1)},
        "issue_date": {"word_ids": words_after(pages, "Kuupäev:", 1)},
        "due_date": {"word_ids": words_after(pages, "Maksetähtaeg:", 1)},
        "amount": {"word_ids": words_after(pages, "Summa kokku:", 2)},
        "reg_number": {"word_ids": words_after(pages, "Reg. nr", 1)},
        "iban": {"word_ids": words_after(pages, "IBAN", 5)},
    }
    tpl = check("POST", f"/companies/{cid}/suppliers/{imp_sup}/templates",
                {"import_id": first.get("import_id"), "fields": selection, "name": "Northwind sample"}) or {}
    record(bool(tpl.get("template_id")), "template created from word ids", str(tpl)[:200])
    check("POST", f"/companies/{cid}/suppliers/{imp_sup}/templates",
          {"import_id": first.get("import_id"), "fields": {"amount": {"word_ids": selection["invoice_no"]["word_ids"]}}},
          expect=422)   # an invoice number is not an amount
    rows = check("GET", f"/companies/{cid}/suppliers") or []
    record(next((r for r in rows if r.get("supplier_id") == imp_sup), {}).get("has_template") is True,
           "supplier has_template is true after teaching", "")

    # 3) Extract the MOVED layout with the template: every field ok
    moved = upload(PDF_B, imp_sup, 201) or {}
    expected = {"invoice_no": "NWB-2026-0107", "issue_date": "2026-04-16", "due_date": "2026-04-30",
                "amount": "96.00", "reg_number": "12345678", "iban": SAMPLE_IBAN}
    for name, value in expected.items():
        f = moved.get("fields", {}).get(name, {})
        record(f.get("status") == "ok" and f.get("value") == value, f"moved layout: {name} = {value}", str(f))
    checks = moved.get("checks", {})
    record(checks.get("reg_number_matches_supplier") is True and checks.get("iban_matches_supplier") is None
           and checks.get("duplicate_invoice") is False,
           "checks: reg number matches, IBAN not saved yet, not a duplicate", str(checks))

    # 4) Fraud guard: a different saved IBAN is reported as a mismatch
    check("PATCH", f"/companies/{cid}/suppliers/{imp_sup}", {"iban": OTHER_IBAN})
    guarded = upload(PDF_A, imp_sup, 201) or {}
    record(guarded.get("checks", {}).get("iban_matches_supplier") is False,
           "IBAN on the invoice differs from the saved one -> iban_matches_supplier false",
           str(guarded.get("checks")))

    # 5) Confirm the moved-layout import
    confirm_body = {"invoice_no": expected["invoice_no"], "issue_date": expected["issue_date"],
                    "due_date": expected["due_date"], "amount": expected["amount"],
                    "location_id": loc_id, "category_id": cat_id}
    inv = check("POST", f"/companies/{cid}/imports/{moved.get('import_id')}/confirm", confirm_body) or {}
    record(inv.get("source") == "import" and inv.get("invoice_no") == expected["invoice_no"],
           "confirmed invoice has source 'import'", str(inv)[:200])
    check("POST", f"/companies/{cid}/imports/{moved.get('import_id')}/confirm", confirm_body, expect=409)
    check("POST", f"/companies/{cid}/imports/{moved.get('import_id')}/reject", expect=409)

    # 6) Same invoice again: flagged as duplicate, confirm -> 409, then reject it
    again = upload(PDF_B, imp_sup, 201) or {}
    record(again.get("checks", {}).get("duplicate_invoice") is True, "re-import flagged as duplicate_invoice", "")
    check("POST", f"/companies/{cid}/imports/{again.get('import_id')}/confirm", confirm_body, expect=409)
    check("POST", f"/companies/{cid}/imports/{again.get('import_id')}/reject")
    history = check("GET", f"/companies/{cid}/imports") or []
    statuses = {h["import_id"]: h["status"] for h in history}
    record(statuses.get(moved.get("import_id")) == "confirmed" and statuses.get(again.get("import_id")) == "rejected",
           "import history shows confirmed and rejected", str(list(statuses.items())[:5]))

    # 7) A viewer cannot confirm; a user outside the company gets 404
    if viewer and outsider:
        target = guarded.get("import_id")                   # still 'extracted'
        check("POST", f"/companies/{cid}/imports/{target}/confirm", confirm_body, expect=403, client=viewer)
        check("GET", f"/companies/{cid}/imports", client=viewer)                       # viewers may read
        upload(PDF_A, imp_sup, 403, client=viewer, label="viewer extract expects 403")
        check("POST", f"/companies/{cid}/imports/{target}/confirm", confirm_body, expect=404, client=outsider)
        check("GET", f"/companies/{cid}/imports", expect=404, client=outsider)
        upload(PDF_A, imp_sup, 404, client=outsider, label="outsider extract expects 404")
    check("POST", f"/companies/{cid}/imports/{guarded.get('import_id')}/reject")

# ---------- Round 3 ----------
def close(a, b):
    try:
        return abs(float(a) - float(b)) < 0.005
    except (TypeError, ValueError):
        return False


# C1: edit a location and its keywords
loc_rows = check("GET", f"/companies/{cid}/locations") or []
row = next((r for r in loc_rows if r.get("location_id") == loc_id), {})
record(set(row) == {"location_id", "name", "address", "phone", "is_active", "keywords"} and row.get("keywords") == [],
       "GET locations rows have the contract shape (keywords list)", str(row))
upd = check("PATCH", f"/companies/{cid}/locations/{loc_id}",
            {"address": "Pagari tee 1", "keywords": ["  Näidislinn ", "näidislinn", "Bakery Lane"]}) or {}
record(upd.get("keywords") == ["Näidislinn", "Bakery Lane"] and upd.get("address") == "Pagari tee 1"
       and upd.get("name") == PAYLOADS["location"]["name"],
       "PATCH location: keywords trimmed + de-duplicated, other fields kept", str(upd))
loc2_row = check("POST", f"/companies/{cid}/locations", {"name": "Second Shop", "keywords": ["Elsewhere"]}) or {}
loc2 = loc2_row.get("location_id")
record(loc2_row.get("keywords") == ["Elsewhere"] and loc2_row.get("is_active") is True,
       "POST location with keywords", str(loc2_row))
check("PATCH", f"/companies/{cid}/locations/{loc2}", {"name": PAYLOADS["location"]["name"]}, expect=409)
check("PATCH", f"/companies/{cid}/locations/{loc2}", {"keywords": ["x"]}, expect=422)
check("PATCH", f"/companies/{cid}/locations/{loc2}", {"keywords": None}, expect=422)
# A location of another company the demo user DOES belong to: still 404 here
other_cids = [c for c in member_ids if c != cid]
foreign_loc = None
for oc in other_cids:
    rows_ = session.get(f"{BASE}/companies/{oc}/locations", timeout=15)
    if rows_.ok and rows_.json():
        foreign_loc = rows_.json()[0]["location_id"]
        break
if foreign_loc:
    check("PATCH", f"/companies/{cid}/locations/{foreign_loc}", {"name": "nope"}, expect=404)
    check("GET", f"/companies/{cid}/summary?location_id={foreign_loc}", expect=404)

# C2 + C3: location suggestion on extract, and the sharp render
if PDF_A.exists():
    one = upload(PDF_A, sup_id, 201, label="extract for location suggestion (one keyword match)") or {}
    sug = one.get("location_suggestion") or {}
    record(sug.get("location_id") == loc_id and [c["location_id"] for c in sug.get("candidates", [])] == [loc_id]
           and sug["candidates"][0].get("keywords_matched") == ["Näidislinn"],
           "one matching location -> location_id set", str(sug))
    record(all(p.get("image") is None for p in one.get("pages", [])), "extract pages[].image is null", "")
    check("PATCH", f"/companies/{cid}/locations/{loc2}", {"keywords": ["Pagari tee"]})
    two = upload(PDF_A, sup_id, 201, label="extract for location suggestion (two matches)") or {}
    sug2 = two.get("location_suggestion") or {}
    record(sug2.get("location_id") is None and sorted(c["location_id"] for c in sug2.get("candidates", [])) == sorted([loc_id, loc2]),
           "two matching locations -> location_id null, both candidates", str(sug2))
    check("PATCH", f"/companies/{cid}/locations/{loc2}", {"is_active": False})
    three = upload(PDF_A, sup_id, 201, label="extract after deactivating the second location") or {}
    record((three.get("location_suggestion") or {}).get("location_id") == loc_id,
           "inactive locations are ignored by the suggestion", str(three.get("location_suggestion")))
    check("PATCH", f"/companies/{cid}/locations/{loc2}", {"is_active": True})
    for imp in (one, two, three):
        if imp.get("import_id"):
            check("POST", f"/companies/{cid}/imports/{imp['import_id']}/reject")
    with open(PDF_A, "rb") as fh:
        pdf_bytes = fh.read()
    try:
        r = session.post(f"{BASE}/companies/{cid}/imports/render", timeout=60,
                         data={"page": "1", "dpi": "150"}, files={"file": ("a.pdf", pdf_bytes, "application/pdf")})
        record(r.status_code == 200 and r.headers.get("content-type") == "image/png" and r.content[:4] == b"\x89PNG"
               and close(r.headers.get("X-Scale"), 150 / 72), "render returns PNG bytes with X-Scale",
               f"{r.status_code} {r.headers.get('content-type')} {r.headers.get('X-Scale')}")
        r = session.post(f"{BASE}/companies/{cid}/imports/render", timeout=60,
                         data={"page": "9"}, files={"file": ("a.pdf", pdf_bytes, "application/pdf")})
        record(r.status_code == 422, "render a page that does not exist expects 422", f"{r.status_code}")
        if outsider:
            r = outsider.post(f"{BASE}/companies/{cid}/imports/render", timeout=60,
                              data={"page": "1"}, files={"file": ("a.pdf", pdf_bytes, "application/pdf")})
            record(r.status_code == 404, "outsider render expects 404", f"{r.status_code}")
    except Exception as e:
        record(False, "render checks", str(e))
else:
    record(False, "location suggestion + render checks", "sample PDFs missing: run `python tests/make_sample_invoice.py`")

# C4: bulk add, happy path and an all-or-nothing failure
bulk_rows = [
    {"supplier_id": sup_id, "location_id": loc_id, "category_id": cat_id,
     "invoice_no": f"BULK-{RUN}-1", "issue_date": TODAY.isoformat(), "amount": "40.10"},
    {"supplier_id": sup_id, "location_id": loc2, "category_id": cat_id,
     "invoice_no": f"BULK-{RUN}-2", "issue_date": TODAY.isoformat(), "amount": "75.25"},
]
created = (check("POST", f"/companies/{cid}/invoices/bulk", {"invoices": bulk_rows}) or {}).get("created", [])
record(len(created) == 2 and all(c.get("due_date") for c in created) and created[1].get("location_id") == loc2,
       "bulk creates every row, due dates filled by the trigger", str(created)[:200])
try:
    r = session.post(f"{BASE}/companies/{cid}/invoices/bulk", timeout=30, json={"invoices": [
        {**bulk_rows[0], "invoice_no": f"BULK-{RUN}-NEVER"},      # valid on its own
        bulk_rows[0],                                             # duplicates an existing invoice
    ]})
    body = r.json()
    record(r.status_code == 422 and isinstance(body.get("detail"), str)
           and [(e["row"], e["field"]) for e in body.get("errors", [])] == [(1, "invoice_no")],
           "bulk with a duplicate -> 422 with a row error", f"{r.status_code} {str(body)[:200]}")
except Exception as e:
    record(False, "bulk failure", str(e))
numbers = {x["invoice_no"] for x in (check("GET", f"/companies/{cid}/invoices") or [])}
record(f"BULK-{RUN}-NEVER" not in numbers, "failed bulk inserted nothing (all-or-nothing)", "")

# C5: dossier
if created:
    d = check("GET", f"/companies/{cid}/invoices/{created[0]['invoice_id']}") or {}
    record(set(d) == {"invoice", "supplier", "location", "category", "payments", "import"}
           and d["invoice"].get("source") == "manual" and d.get("import") is None
           and d["location"] == {"location_id": loc_id, "name": PAYLOADS["location"]["name"]}
           and d["invoice"].get("state") in ("paid", "overdue", "due_soon", "upcoming"),
           "dossier shape for a manual invoice", str(d)[:300])
imported = globals().get("inv") if isinstance(globals().get("inv"), dict) else {}
if imported.get("invoice_id"):
    d = check("GET", f"/companies/{cid}/invoices/{imported['invoice_id']}") or {}
    imp = d.get("import") or {}
    record(d.get("invoice", {}).get("source") == "import" and imp.get("status") == "confirmed"
           and imp.get("confirmed", {}).get("invoice_no") == imported.get("invoice_no"),
           "dossier of an imported invoice includes the confirmed fields", str(imp)[:300])
check("GET", f"/companies/{cid}/invoices/99999999", expect=404)
inv_rows = check("GET", f"/companies/{cid}/invoices") or []
record(bool(inv_rows) and {"location_id", "supplier_id", "category_id"} <= set(inv_rows[0]),
       "invoice list rows include location_id, supplier_id, category_id", "")

# C6: location-aware reports
summ = check("GET", f"/companies/{cid}/summary?location_id={loc2}") or {}
record(close(summ.get("total_unpaid_amount"), 75.25) and summ.get("unpaid_count") == 1,
       "summary filtered to the second location", str(summ))
for ep in ("invoices/due-soon", "invoices/overdue", "spend/by-supplier", "spend/by-category", "spend/monthly", "payments"):
    check("GET", f"/companies/{cid}/{ep}?location_id={loc2}")
byloc = check("GET", f"/companies/{cid}/spend/by-location") or []
l2 = next((x for x in byloc if x.get("location_id") == loc2), {})
record(l2.get("invoice_count") == 1 and close(l2.get("total_spend"), 75.25) and close(l2.get("unpaid_amount"), 75.25),
       "spend by location totals the second location", str(l2))
bysup = check("GET", f"/companies/{cid}/spend/by-supplier") or []
record(close(sum(float(x["total_spend"]) for x in byloc), sum(float(x["total_spend"]) for x in bysup)),
       "spend by location adds up to spend by supplier", "")

# Viewer and outsider on everything new
if viewer and outsider:
    check("GET", f"/companies/{cid}/locations", client=viewer)
    check("PATCH", f"/companies/{cid}/locations/{loc_id}", {"address": "x"}, expect=403, client=viewer)
    check("POST", f"/companies/{cid}/invoices/bulk", {"invoices": bulk_rows}, expect=403, client=viewer)
    for m, path, body in [("GET", f"/companies/{cid}/locations", None),
                          ("PATCH", f"/companies/{cid}/locations/{loc_id}", {"address": "x"}),
                          ("POST", f"/companies/{cid}/invoices/bulk", {"invoices": bulk_rows}),
                          ("GET", f"/companies/{cid}/invoices/{(created or [{}])[0].get('invoice_id', 1)}", None),
                          ("GET", f"/companies/{cid}/spend/by-location", None),
                          ("GET", f"/companies/{cid}/summary?location_id={loc_id}", None)]:
        check(m, path, body, expect=404, client=outsider)

# ---------- Long invoices: the final total on any page (amount only) ----------
LONG = {   # file stem -> (expected amount, expected page, expected message start or "" for none)
    "long_1p": ("512.40", 1, ""),
    "long_2p": ("1024.80", 2, "Label found 2 times; used the last one (page 2). Please check."),
    "long_3p": ("2345.10", 3, "Label found 3 times; used the last one (page 3). Please check."),
    "long_terms": ("768.00", 2, "Label found 2 times; used the last one (page 2). Please check."),
    "long_terms_bare": ("768.00", 2, "The last 'Summa kokku' (page 3) has no readable amount; used an earlier one (page 2)"),
    "long_relabelled": ("512.40", 1, "Found by position only"),
}
long_files = {stem: SAMPLES / f"sample_invoice_{stem}.pdf" for stem in LONG}
if not all(p.exists() for p in long_files.values()):
    record(False, "long invoice checks", "sample PDFs missing: run `python tests/make_sample_invoice.py` first")
else:
    long_sup = pick_id(check("POST", f"/companies/{cid}/suppliers",
                             {"name": f"Northwind long invoices {RUN}", "payment_terms_days": 14}), "supplier_id")
    long_imports = []

    def amount_of(stem):
        r = upload(long_files[stem], long_sup, 201, label=f"extract {long_files[stem].name}") or {}
        if r.get("import_id"):
            long_imports.append(r["import_id"])
        return r.get("fields", {}).get("amount", {})

    # Teach on the 1-page file (amount only), then every other file must give its final total
    teach = upload(long_files["long_1p"], long_sup, 201, label="extract the 1-page file to teach") or {}
    long_imports.append(teach.get("import_id"))
    check("POST", f"/companies/{cid}/suppliers/{long_sup}/templates",
          {"import_id": teach.get("import_id"), "name": "Long invoices (taught on 1 page)",
           "fields": {"amount": {"word_ids": words_after(teach.get("pages", []), "Summa kokku:", 2)}}})
    for stem, (value, page, message) in LONG.items():
        f = amount_of(stem)
        got_msg = f.get("message") or ""
        record(f.get("status") == "ok" and f.get("value") == value and f.get("page") == page
               and (got_msg.startswith(message) if message else got_msg == ""),
               f"1-page template -> {stem}: amount {value} on page {page}"
               + (f", message '{message[:40]}...'" if message else ", no message"), str(f)[:300])

    # Re-teach on the 3-page file (final total on page 3) and read the 1-page file
    teach3 = upload(long_files["long_3p"], long_sup, 201, label="extract the 3-page file to teach") or {}
    long_imports.append(teach3.get("import_id"))
    check("POST", f"/companies/{cid}/suppliers/{long_sup}/templates",
          {"import_id": teach3.get("import_id"), "name": "Long invoices (taught on page 3)",
           "fields": {"amount": {"word_ids": words_after(teach3.get("pages", []), "Summa kokku:", 3, last=True)}}})
    f = amount_of("long_1p")
    record(f.get("status") == "ok" and f.get("value") == "512.40" and not f.get("message"),
           "3-page template -> 1-page file: amount 512.40, no message", str(f)[:300])
    for import_id in long_imports:
        if import_id:
            check("POST", f"/companies/{cid}/imports/{import_id}/reject")

# ---------- Log out: the session stops working ----------
check("POST", "/auth/logout")
check("GET", "/auth/me", expect=401)

passed = sum(results)
print(f"\n{passed}/{len(results)} passed")
sys.exit(0 if passed == len(results) else 1)
