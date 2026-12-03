"""Generate FICTIONAL sample invoice PDFs for the import feature (dev only).

    pip install -r requirements-dev.txt
    python tests/make_sample_invoice.py

Writes into backend/sample_data/:
  sample_invoice_northwind.pdf         layout A: labels left, values right
  sample_invoice_northwind_moved.pdf   layout B: everything moved, a decoy
                                       "Summa" column in the line items, IBAN
                                       followed by a BIC on the same line
  sample_invoice_scanned.pdf           image only, no text layer (422 path)

  Long invoices, same supplier and template (amount on the last page):
  sample_invoice_long_1p.pdf           1 page; teaching file. "Vahesumma kokku" decoy
  sample_invoice_long_2p.pdf           2 pages; page 1 ends with a "Summa kokku" page
                                       subtotal, the final total is low on page 2
  sample_invoice_long_3p.pdf           3 pages; two "Summa kokku" subtotals, final
                                       total near the top of page 3
  sample_invoice_long_terms.pdf        final total on page 2, then a terms page whose
                                       sentence starts "Summa kokku tasuda ..."
  sample_invoice_long_terms_bare.pdf   as above, but the terms page ends with a bare
                                       "Summa kokku:" form line with no amount
  sample_invoice_long_relabelled.pdf   1 page, same positions, total labelled
                                       "Tasumisele kuulub:" (position-only path)

  Glued label+value tokens (the text layer has no space between label and value):
  sample_invoice_glued.pdf             "Reg nr.10030746", "IBAN:EE...", "Arve nr.2024001",
                                       "Kuupäev:01.03.2026", "Kokku:123,45", plus tokens that
                                       must stay whole (plain IBAN, NP-221, ARVE2024001,
                                       1.234,56, an e-mail address)
  sample_invoice_spaced.pdf            the spaced twin: same labels and values with spaces,
                                       other positions ("Reg. nr 10030746", "IBAN: EE38 ...")

Everything is invented: "Northwind Bakery OÜ", registration number 12345678,
and an IBAN that only has a valid checksum (it belongs to no bank account). The
glued pair uses the invented "Lõunatuul Paber OÜ" and its own invented IBAN.
"""
import io
from pathlib import Path

from PIL import Image, ImageDraw
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

OUT = Path(__file__).resolve().parents[1] / "sample_data"

SUPPLIER = "Northwind Bakery OÜ"
REG_NUMBER = "12345678"
BIC = "NWBKEE2X"


def make_iban(country: str, bban: str) -> str:
    """Compute ISO 13616 check digits for a fictional BBAN."""
    rearranged = bban + country + "00"
    digits = "".join(str(int(ch, 36)) for ch in rearranged)
    check = 98 - int(digits) % 97
    return f"{country}{check:02d}{bban}"


IBAN = make_iban("EE", "9900001234567890")          # fictional bank code 99


def grouped(iban: str) -> str:
    return " ".join(iban[i:i + 4] for i in range(0, len(iban), 4))


def layout_a(path: Path) -> None:
    c = canvas.Canvas(str(path), pagesize=A4)
    w, h = A4
    c.setTitle("Arve NWB-2026-0042 (fictional sample)")
    c.setFont("Helvetica-Bold", 20)
    c.drawString(60, h - 70, SUPPLIER)
    c.setFont("Helvetica", 10)
    c.drawString(60, h - 90, "Pagari tee 1, Näidislinn (fictional address)")
    c.drawString(60, h - 106, "Reg. nr")
    c.drawString(140, h - 106, REG_NUMBER)
    c.drawString(60, h - 122, "IBAN")
    c.drawString(140, h - 122, grouped(IBAN))

    c.setFont("Helvetica-Bold", 14)
    c.drawString(60, h - 170, "ARVE")
    c.setFont("Helvetica", 11)
    rows = [("Arve nr:", "NWB-2026-0042"), ("Kuupäev:", "01.03.2026"), ("Maksetähtaeg:", "15.03.2026")]
    for k, (label, value) in enumerate(rows):
        c.drawString(60, h - 200 - k * 18, label)
        c.drawString(200, h - 200 - k * 18, value)

    c.setFont("Helvetica-Bold", 10)
    c.drawString(60, h - 290, "Kirjeldus")
    c.drawString(420, h - 290, "Hind")
    c.setFont("Helvetica", 10)
    c.drawString(60, h - 308, "Rukkileib, 40 tk")
    c.drawString(420, h - 308, "1 012,35")
    c.drawString(60, h - 324, "Kaneelisaiad, 60 tk")
    c.drawString(420, h - 324, "222,21")

    c.setFont("Helvetica-Bold", 12)
    c.drawString(300, h - 370, "Summa kokku:")
    c.drawString(420, h - 370, "1 234,56 EUR")
    c.setFont("Helvetica", 8)
    c.drawString(60, 50, "Fictional sample invoice for testing Orbix. Not a real company or bank account.")
    c.showPage()
    c.save()


def layout_b(path: Path) -> None:
    """Same labels, new positions and values, plus decoys."""
    c = canvas.Canvas(str(path), pagesize=A4)
    w, h = A4
    c.setTitle("Arve NWB-2026-0107 (fictional sample)")
    c.setFont("Helvetica", 9)
    c.drawString(330, h - 50, "Fictional sample, second layout")
    c.setFont("Helvetica-Bold", 16)
    c.drawString(330, h - 75, SUPPLIER)

    c.setFont("Helvetica", 10)
    # Header block moved to the right column, order changed
    c.drawString(330, h - 110, "Maksetähtaeg:")
    c.drawString(430, h - 110, "2026-04-30")
    c.drawString(330, h - 126, "Arve nr:")
    c.drawString(430, h - 126, "NWB-2026-0107")
    c.drawString(330, h - 142, "Kuupäev:")
    c.drawString(430, h - 142, "16. aprill 2026")

    # Line items with a decoy "Summa" column header
    c.setFont("Helvetica-Bold", 10)
    c.drawString(60, h - 260, "Toode")
    c.drawString(300, h - 260, "Kogus")
    c.drawString(420, h - 260, "Summa")
    c.setFont("Helvetica", 10)
    c.drawString(60, h - 278, "Croissant, 120 tk")
    c.drawString(300, h - 278, "120")
    c.drawString(420, h - 278, "96,00")

    c.setFont("Helvetica-Bold", 12)
    c.drawString(60, h - 340, "Summa kokku:")
    c.drawString(200, h - 340, "96,00 EUR")

    c.setFont("Helvetica", 9)
    c.drawString(60, 110, "Reg. nr")
    c.drawString(120, 110, REG_NUMBER)
    c.drawString(60, 96, "IBAN")
    c.drawString(120, 96, grouped(IBAN) + "   BIC " + BIC)
    c.showPage()
    c.save()


def scanned(path: Path) -> None:
    """A raster 'photo' of an invoice: no text layer at all."""
    img = Image.new("RGB", (1240, 1754), "white")
    d = ImageDraw.Draw(img)
    d.text((120, 140), SUPPLIER, fill="black")
    d.text((120, 220), "Arve nr: NWB-2026-0999", fill="black")
    d.text((120, 260), "Summa kokku: 42,00 EUR", fill="black")
    for y in range(400, 1500, 60):                       # some scan-like lines
        d.line((120, y, 1100, y), fill=(210, 210, 210), width=2)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    buf.seek(0)
    c = canvas.Canvas(str(path), pagesize=A4)
    w, h = A4
    c.drawImage(ImageReader(buf), 0, 0, width=w, height=h)
    c.showPage()
    c.save()


# ---------- Long invoices: the final total moves with the number of items ----------

LONG_TOTALS = {          # file stem -> final total as printed (expected parse in comments)
    "long_1p": "512,40",          # 512.40
    "long_2p": "1 024,80",        # 1024.80
    "long_3p": "2 345,10",        # 2345.10
    "long_terms": "768,00",       # 768.00
    "long_terms_bare": "768,00",  # 768.00
    "long_relabelled": "512,40",  # 512.40
}


def _long_header(c, h, number):
    c.setFont("Helvetica-Bold", 18)
    c.drawString(60, h - 70, SUPPLIER)
    c.setFont("Helvetica", 10)
    c.drawString(60, h - 90, "Reg. nr")
    c.drawString(140, h - 90, REG_NUMBER)
    c.drawString(60, h - 106, "IBAN")
    c.drawString(140, h - 106, grouped(IBAN))
    c.setFont("Helvetica", 11)
    for k, (label, value) in enumerate([("Arve nr:", number), ("Kuupäev:", "02.05.2026"),
                                        ("Maksetähtaeg:", "16.05.2026")]):
        c.drawString(60, h - 150 - k * 18, label)
        c.drawString(200, h - 150 - k * 18, value)


def _totals_line(c, y, label, value, bold=True):
    c.setFont("Helvetica-Bold" if bold else "Helvetica", 11)
    c.drawString(300, y, label)
    c.drawString(420, y, value + " EUR")


def long_invoice(path: Path, number: str, items_per_page, subtotals, final_total,
                 total_label="Summa kokku:", terms=None):
    """items_per_page: item rows on each page. Every page but the last ends with a
    'Summa kokku:' page subtotal; the last page has a 'Vahesumma kokku:' decoy and
    the final total right after the items, so its height depends on the item count."""
    c = canvas.Canvas(str(path), pagesize=A4)
    w, h = A4
    c.setTitle(f"Arve {number} (fictional sample)")
    pages = len(items_per_page) + (1 if terms else 0)
    item = 0
    for p, n in enumerate(items_per_page):
        if p == 0:
            _long_header(c, h, number)
            y = h - 230
        else:
            c.setFont("Helvetica", 9)
            c.drawString(60, h - 50, f"{SUPPLIER} · Arve {number} (jätk)")
            y = h - 90
        c.setFont("Helvetica-Bold", 10)
        c.drawString(60, y, "Kirjeldus")
        c.drawString(420, y, "Hind")
        y -= 18
        c.setFont("Helvetica", 10)
        for _ in range(n):
            item += 1
            c.drawString(60, y, f"Toode {item:02d}, pagaritoode")
            c.drawString(420, y, f"{10 + item % 7},{(item * 13) % 100:02d}")
            y -= 16
        if p < len(items_per_page) - 1:
            _totals_line(c, y - 14, "Summa kokku:", subtotals[p])          # repeated label, page subtotal
        else:
            _totals_line(c, y - 14, "Vahesumma kokku:", "300,00", bold=False)  # decoy: not a whole-label match
            _totals_line(c, y - 34, total_label, final_total)
        c.setFont("Helvetica", 8)
        c.drawString(60, 40, f"Lehekülg {p + 1} / {pages} · fictional sample invoice")
        c.showPage()
    if terms:
        c.setFont("Helvetica-Bold", 12)
        c.drawString(60, h - 80, "Maksetingimused")
        c.setFont("Helvetica", 10)
        for k, line in enumerate(terms):
            c.drawString(60, h - 110 - k * 16, line)
        c.setFont("Helvetica", 8)
        c.drawString(60, 40, f"Lehekülg {pages} / {pages} · fictional sample invoice")
        c.showPage()
    c.save()


TERMS = ["Summa kokku tasuda 14 päeva jooksul arve kuupäevast.",
         "Viivis 0,05% päevas. Pretensioonid 7 päeva jooksul."]


def long_invoices(out: Path) -> None:
    long_invoice(out / "sample_invoice_long_1p.pdf", "NWB-2026-1001", [5], [], LONG_TOTALS["long_1p"])
    long_invoice(out / "sample_invoice_long_2p.pdf", "NWB-2026-1002", [30, 12], ["412,00"], LONG_TOTALS["long_2p"])
    long_invoice(out / "sample_invoice_long_3p.pdf", "NWB-2026-1003", [30, 38, 3], ["412,00", "980,55"],
                 LONG_TOTALS["long_3p"])
    long_invoice(out / "sample_invoice_long_terms.pdf", "NWB-2026-1004", [30, 20], ["412,00"],
                 LONG_TOTALS["long_terms"], terms=TERMS)
    long_invoice(out / "sample_invoice_long_terms_bare.pdf", "NWB-2026-1005", [30, 20], ["412,00"],
                 LONG_TOTALS["long_terms_bare"], terms=TERMS + ["", "Summa kokku:"])
    long_invoice(out / "sample_invoice_long_relabelled.pdf", "NWB-2026-1006", [5], [],
                 LONG_TOTALS["long_relabelled"], total_label="Tasumisele kuulub:")


# ---------- Glued label+value tokens and their spaced twin ----------

GLUED = {                 # what both files contain (expected parses)
    "supplier": "Lõunatuul Paber OÜ",
    "reg_number": "10030746",
    "iban": make_iban("EE", "9900007654321098"),   # fictional bank code 99, valid checksum only
    "other_iban": make_iban("EE", "9900001111222233"),
    "invoice_no": "2024001",
    "issue_date": ("01.03.2026", "2026-03-01"),
    "amount": ("123,45", "123.45"),
}


def glued_invoice(path: Path) -> None:
    """Labels and values drawn as ONE string without a space: the PDF text layer then
    holds 'nr.10030746', 'IBAN:EE...', 'Kokku:123,45' as single words."""
    g = GLUED
    c = canvas.Canvas(str(path), pagesize=A4)
    w, h = A4
    c.setTitle("Arve 2024001 (fictional sample, glued labels)")
    c.setFont("Helvetica-Bold", 18)
    c.drawString(60, h - 70, g["supplier"])
    c.setFont("Helvetica", 10)
    c.drawString(60, h - 92, "Reg nr." + g["reg_number"])
    c.drawString(60, h - 108, "IBAN:" + g["iban"])
    c.drawString(60, h - 124, "e-post: arved@example.com")
    c.setFont("Helvetica", 11)
    c.drawString(60, h - 170, "Arve nr." + g["invoice_no"])
    c.drawString(60, h - 188, "Kuupäev:" + g["issue_date"][0])
    # Tokens that must never be split
    c.setFont("Helvetica", 10)
    c.drawString(60, h - 240, "Viide NP-221")
    c.drawString(60, h - 256, "Tellimus ARVE2024001")
    c.drawString(60, h - 272, "Konto " + g["other_iban"])
    c.drawString(60, h - 288, "Eelmine saldo 1.234,56")
    c.setFont("Helvetica-Bold", 12)
    c.drawString(300, h - 340, "Kokku:" + g["amount"][0])
    c.setFont("Helvetica", 8)
    c.drawString(60, 50, "Fictional sample invoice for testing Orbix. Not a real company or bank account.")
    c.showPage()
    c.save()


def spaced_invoice(path: Path) -> None:
    """The same fields with a space between label and value, at other positions."""
    g = GLUED
    c = canvas.Canvas(str(path), pagesize=A4)
    w, h = A4
    c.setTitle("Arve 2024001 (fictional sample, spaced labels)")
    c.setFont("Helvetica-Bold", 16)
    c.drawString(320, h - 60, g["supplier"])
    c.setFont("Helvetica", 10)
    c.drawString(320, h - 84, "Reg. nr")
    c.drawString(380, h - 84, g["reg_number"])
    c.drawString(320, h - 100, "IBAN:")
    c.drawString(360, h - 100, grouped(g["iban"]))
    c.setFont("Helvetica", 11)
    c.drawString(60, h - 200, "Arve nr.")
    c.drawString(140, h - 200, g["invoice_no"])
    c.drawString(60, h - 218, "Kuupäev:")
    c.drawString(140, h - 218, g["issue_date"][0])
    c.setFont("Helvetica-Bold", 12)
    c.drawString(300, h - 400, "Kokku:")
    c.drawString(380, h - 400, g["amount"][0])
    c.setFont("Helvetica", 8)
    c.drawString(60, 50, "Fictional sample invoice for testing Orbix. Not a real company or bank account.")
    c.showPage()
    c.save()


def glued_invoices(out: Path) -> None:
    glued_invoice(out / "sample_invoice_glued.pdf")
    spaced_invoice(out / "sample_invoice_spaced.pdf")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    layout_a(OUT / "sample_invoice_northwind.pdf")
    layout_b(OUT / "sample_invoice_northwind_moved.pdf")
    scanned(OUT / "sample_invoice_scanned.pdf")
    long_invoices(OUT)
    glued_invoices(OUT)
    print(f"Wrote 11 fictional sample PDFs to {OUT}")
    print(f"  IBAN (fictional, valid checksum): {IBAN}")


if __name__ == "__main__":
    main()
