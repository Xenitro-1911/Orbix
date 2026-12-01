"""Generate FICTIONAL sample invoice PDFs for the import feature (dev only).

    pip install -r requirements-dev.txt
    python tests/make_sample_invoice.py

Writes into backend/sample_data/:
  sample_invoice_northwind.pdf         layout A: labels left, values right
  sample_invoice_northwind_moved.pdf   layout B: everything moved, a decoy
                                       "Summa" column in the line items, IBAN
                                       followed by a BIC on the same line
  sample_invoice_scanned.pdf           image only, no text layer (422 path)

Everything is invented: "Northwind Bakery OÜ", registration number 12345678,
and an IBAN that only has a valid checksum (it belongs to no bank account).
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


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    layout_a(OUT / "sample_invoice_northwind.pdf")
    layout_b(OUT / "sample_invoice_northwind_moved.pdf")
    scanned(OUT / "sample_invoice_scanned.pdf")
    print(f"Wrote 3 fictional sample PDFs to {OUT}")
    print(f"  IBAN (fictional, valid checksum): {IBAN}")


if __name__ == "__main__":
    main()
