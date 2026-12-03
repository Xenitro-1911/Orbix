"""PDF invoice import: extract -> (teach a template) -> human confirmation.

The uploaded PDF is read into memory with a hard size cap and parsed there;
it is never written to disk or stored. invoice_imports keeps only the words
and the detected fields (extracted_json) plus what the user confirmed.
"""
import json
import re
from datetime import date
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, Field, ValidationError, field_validator, model_validator

from app import extract
from app.auth import company_reader, company_writer
from app.db import get_conn, query
from app.routers.manage import (DUPLICATE_INVOICE, InvoiceCreate, Name, _database_errors,
                                _fetch_one, insert_invoice)

try:
    from python_multipart.multipart import MultipartParser, parse_options_header
except ImportError:  # older python-multipart
    from multipart.multipart import MultipartParser, parse_options_header

router = APIRouter(prefix="/api", tags=["imports"])

MAX_BODY = extract.MAX_BYTES + 256 * 1024     # the file plus multipart overhead
IMPORT_NOT_FOUND = "Import not found"


# ---------- Multipart, entirely in memory ----------

async def _read_body(request: Request) -> bytes:
    length = request.headers.get("content-length")
    if length and length.isdigit() and int(length) > MAX_BODY:
        raise HTTPException(status_code=413, detail="The file is larger than 8 MB.")
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_BODY:
            raise HTTPException(status_code=413, detail="The file is larger than 8 MB.")
    return bytes(body)


def _parse_multipart(content_type: str, body: bytes) -> dict:
    """{field name: {"filename": str|None, "data": bytes}} without temp files."""
    ctype, params = parse_options_header(content_type)
    boundary = params.get(b"boundary")
    if ctype != b"multipart/form-data" or not boundary:
        raise HTTPException(status_code=415, detail="Upload the PDF as multipart/form-data.")
    parts, cur = [], {}

    def begin():
        cur.clear()
        cur.update(headers={}, hname=bytearray(), hval=bytearray(), data=bytearray())

    def header_end():
        cur["headers"][bytes(cur["hname"]).lower()] = bytes(cur["hval"])
        cur["hname"], cur["hval"] = bytearray(), bytearray()

    callbacks = {
        "on_part_begin": begin,
        "on_header_field": lambda d, s, e: cur["hname"].extend(d[s:e]),
        "on_header_value": lambda d, s, e: cur["hval"].extend(d[s:e]),
        "on_header_end": header_end,
        "on_part_data": lambda d, s, e: cur["data"].extend(d[s:e]),
        "on_part_end": lambda: parts.append({"headers": cur["headers"], "data": bytes(cur["data"])}),
    }
    try:
        parser = MultipartParser(boundary, callbacks)
        parser.write(body)
        parser.finalize()
    except Exception:
        raise HTTPException(status_code=422, detail="The upload could not be read. Send it again.")
    out = {}
    for part in parts:
        _, disp = parse_options_header(part["headers"].get(b"content-disposition", b""))
        name = disp.get(b"name", b"").decode("utf-8", "replace")
        filename = disp.get(b"filename")
        out[name] = {"filename": filename.decode("utf-8", "replace") if filename is not None else None,
                     "data": part["data"]}
    return out


def _safe_name(name) -> str:
    name = re.split(r"[\\/]", name or "")[-1].strip()
    name = re.sub(r"[\x00-\x1f]", "", name)[:200]
    return name or "invoice.pdf"


# ---------- Shared lookups ----------

def _supplier(cursor, supplier_id, company_id):
    cursor.execute("SELECT supplier_id, name, reg_number, iban FROM suppliers "
                   "WHERE supplier_id = ? AND company_id = ?", (supplier_id, company_id))
    row = cursor.fetchone()
    return dict(zip((c[0] for c in cursor.description), row)) if row else None


def _active_template(cursor, supplier_id):
    cursor.execute("SELECT TOP (1) template_id, name FROM supplier_templates "
                   "WHERE supplier_id = ? AND is_active = 1 ORDER BY template_id DESC", (supplier_id,))
    row = cursor.fetchone()
    if not row:
        return None, []
    template = {"template_id": row[0], "name": row[1]}
    cursor.execute("SELECT field_name, anchor_text, direction, page, bbox_x0, bbox_y0, bbox_x1, bbox_y1 "
                   "FROM template_fields WHERE template_id = ?", (template["template_id"],))
    cols = [c[0] for c in cursor.description]
    return template, [dict(zip(cols, r)) for r in cursor.fetchall()]


def _active_locations_with_keywords(cursor, company_id):
    cursor.execute("SELECT l.location_id, l.name, k.keyword FROM locations l "
                   "LEFT JOIN location_keywords k ON k.location_id = l.location_id "
                   "WHERE l.company_id = ? AND l.is_active = 1 ORDER BY l.location_id, k.keyword_id",
                   (company_id,))
    out = {}
    for location_id, name, keyword in cursor.fetchall():
        loc = out.setdefault(location_id, {"location_id": location_id, "name": name, "keywords": []})
        if keyword:
            loc["keywords"].append(keyword)
    return list(out.values())


def _same(a, b):
    return None if not a or not b else a == b


# ---------- POST /companies/{id}/imports/extract ----------

@router.post("/companies/{company_id}/imports/extract", status_code=201, max_body_size=MAX_BODY)
async def extract_invoice(company_id: int, request: Request, user: dict = Depends(company_writer)):
    body = await _read_body(request)
    form = _parse_multipart(request.headers.get("content-type", ""), body)
    upload = form.get("file")
    if not upload or upload["filename"] is None:
        raise HTTPException(status_code=422, detail="Attach the invoice PDF in the 'file' field.")
    raw_supplier = form.get("supplier_id", {}).get("data", b"").decode("ascii", "replace").strip()
    if not raw_supplier.isdigit():
        raise HTTPException(status_code=422, detail="supplier_id is required.")
    data = upload["data"]
    try:
        extract.check_upload(data)          # 413 / 415 before any parsing
    except extract.ExtractError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message)
    return await run_in_threadpool(_extract, company_id, user, int(raw_supplier),
                                   _safe_name(upload["filename"]), data)


def _extract(company_id, user, supplier_id, file_name, data):
    with get_conn() as conn:
        cursor = conn.cursor()
        supplier = _supplier(cursor, supplier_id, company_id)
        if not supplier:
            raise HTTPException(status_code=422, detail="supplier_id must belong to this company")
        template, tfields = _active_template(cursor, supplier_id)
        locations = _active_locations_with_keywords(cursor, company_id)
    try:
        # in memory; raises for >5 pages, broken files, and scans when no OCR engine is
        # installed (pages without a text layer are OCR'd when one is). No images: see /imports/render
        doc = extract.read_pdf(data, images=False)
    except extract.ExtractError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message)
    finally:
        data = None                         # drop the PDF bytes as early as possible
    fields = extract.run_template(doc, tfields) if template else extract.missing_fields()

    def ok(name):
        return fields[name]["value"] if fields[name]["status"] == "ok" else None

    checks = {
        # Fraud guard: a different reg. number or IBAN than the supplier's saved one is reported
        "reg_number_matches_supplier": _same(ok("reg_number"), supplier["reg_number"]),
        "iban_matches_supplier": _same(ok("iban"),
                                       extract.clean_iban(supplier["iban"]) if supplier["iban"] else None),
        "duplicate_invoice": False,
    }
    stored = {"pages": [{k: p[k] for k in ("page", "width", "height", "scale", "source") if k in p}
                        for p in doc["pages"]],
              "words": doc["words"], "fields": fields}
    # OCR keys only when OCR read at least one page (templates taught later use these words)
    ocr_keys = {k: doc[k] for k in ("ocr", "ocr_engine", "ocr_warnings") if k in doc}
    stored.update(ocr_keys)
    with get_conn() as conn:
        cursor = conn.cursor()
        if ok("invoice_no"):
            cursor.execute("SELECT 1 FROM invoices WHERE supplier_id = ? AND invoice_no = ?",
                           (supplier_id, ok("invoice_no")))
            checks["duplicate_invoice"] = cursor.fetchone() is not None
        cursor.execute(
            "INSERT INTO invoice_imports (company_id, supplier_id, template_id, user_id, file_name, "
            "status, extracted_json) OUTPUT INSERTED.import_id VALUES (?, ?, ?, ?, ?, 'extracted', ?)",
            (company_id, supplier_id, template["template_id"] if template else None, user["user_id"],
             file_name, json.dumps(stored, ensure_ascii=False)),
        )
        import_id = cursor.fetchone()[0]

    pages = []
    for p in doc["pages"]:
        # OCR words also carry their confidence ("conf", 0..100); text-layer words do not
        pages.append({**p, "words": [{k: w[k] for k in ("i", "text", "x0", "y0", "x1", "y1", "conf") if k in w}
                                     for w in doc["words"] if w["page"] == p["page"]]})
    return {
        "import_id": import_id,
        "supplier": {"supplier_id": supplier["supplier_id"], "name": supplier["name"]},
        "template": template,
        "pages": pages,
        "fields": fields,
        "checks": checks,
        "location_suggestion": extract.suggest_location(doc["words"], locations),
        **ocr_keys,
    }


# ---------- POST /companies/{id}/imports/render (stateless, PNG) ----------

@router.post("/companies/{company_id}/imports/render", max_body_size=MAX_BODY)
async def render_page(company_id: int, request: Request, user: dict = Depends(company_reader)):
    """One page of the uploaded PDF as image/png, with X-Scale (image px per PDF point).
    Nothing is stored; the client keeps the file and asks page by page."""
    body = await _read_body(request)
    form = _parse_multipart(request.headers.get("content-type", ""), body)
    upload = form.get("file")
    if not upload or upload["filename"] is None:
        raise HTTPException(status_code=422, detail="Attach the invoice PDF in the 'file' field.")

    def int_field(name, default=None):
        raw = form.get(name, {}).get("data", b"").decode("ascii", "replace").strip()
        if not raw:
            if default is None:
                raise HTTPException(status_code=422, detail=f"{name} is required.")
            return default
        if not raw.lstrip("-").isdigit():
            raise HTTPException(status_code=422, detail=f"{name} must be a whole number.")
        return int(raw)

    page = int_field("page")
    dpi = int_field("dpi", extract.RENDER_DEFAULT_DPI)
    data = upload["data"]
    try:
        png, scale = await run_in_threadpool(extract.render_page, data, page, dpi)
    except extract.ExtractError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message)
    return Response(content=png, media_type="image/png", headers={
        "X-Scale": f"{scale:.6f}",
        "Access-Control-Expose-Headers": "X-Scale",   # readable from a cross-origin dev server too
        "Cache-Control": "no-store",
    })


# ---------- POST /companies/{id}/suppliers/{sid}/templates ----------

class FieldSelection(BaseModel):
    word_ids: list[int] = Field(min_length=1, max_length=12)


class TemplateCreate(BaseModel):
    import_id: int
    fields: dict[str, FieldSelection] = Field(min_length=1)
    name: str | None = Field(default=None, max_length=100)


@router.post("/companies/{company_id}/suppliers/{supplier_id}/templates", status_code=201)
def create_template(company_id: int, supplier_id: int, body: TemplateCreate,
                    user: dict = Depends(company_writer)):
    with get_conn() as conn:
        cursor = conn.cursor()
        supplier = _supplier(cursor, supplier_id, company_id)
        if not supplier:
            raise HTTPException(status_code=404, detail="Supplier not found")
        cursor.execute("SELECT extracted_json FROM invoice_imports "
                       "WHERE import_id = ? AND company_id = ? AND supplier_id = ?",
                       (body.import_id, company_id, supplier_id))
        row = cursor.fetchone()
        if not row or not row[0]:
            raise HTTPException(status_code=404, detail=IMPORT_NOT_FOUND)
        doc = json.loads(row[0])
        try:
            tfields = extract.derive_template(
                doc, {k: {"word_ids": v.word_ids} for k, v in body.fields.items()})
        except extract.ExtractError as exc:
            raise HTTPException(status_code=exc.status, detail=exc.message)

        name = (body.name or "").strip() or f"{supplier['name']} ({date.today().isoformat()})"
        # One active template per supplier: retire the old one in the same transaction
        cursor.execute("UPDATE supplier_templates SET is_active = 0 WHERE supplier_id = ? AND is_active = 1",
                       (supplier_id,))
        cursor.execute("INSERT INTO supplier_templates (supplier_id, name, is_active, created_by) "
                       "OUTPUT INSERTED.template_id VALUES (?, ?, 1, ?)",
                       (supplier_id, name[:100], user["user_id"]))
        template_id = cursor.fetchone()[0]
        for f in tfields:
            cursor.execute(
                "INSERT INTO template_fields (template_id, field_name, anchor_text, direction, page, "
                "bbox_x0, bbox_y0, bbox_x1, bbox_y1) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (template_id, f["field_name"], f["anchor_text"], f["direction"], f["page"],
                 f["bbox_x0"], f["bbox_y0"], f["bbox_x1"], f["bbox_y1"]),
            )
        return {"template_id": template_id, "name": name[:100],
                "fields": [{k: f[k] for k in ("field_name", "anchor_text", "direction", "page")} for f in tfields]}


# ---------- POST /companies/{id}/imports/{import_id}/confirm ----------

class ConfirmBody(BaseModel):
    invoice_no: Name = Field(max_length=50)
    issue_date: date
    due_date: date | None = None
    amount: Decimal = Field(gt=0, max_digits=12, decimal_places=2, allow_inf_nan=False)
    location_id: int
    category_id: int
    save_supplier_details: bool = False
    reg_number: str | None = None
    iban: str | None = None

    _reg = field_validator("reg_number", mode="before")(lambda cls, v: extract.clean_reg_number(v))
    _iban = field_validator("iban", mode="before")(lambda cls, v: extract.clean_iban(v))

    @model_validator(mode="after")
    def validate_dates(self):          # same rule as InvoiceCreate, checked before any locking
        if self.due_date is not None and self.due_date < self.issue_date:
            raise ValueError("due_date must not be before issue_date")
        return self


@router.post("/companies/{company_id}/imports/{import_id}/confirm", status_code=201)
def confirm_import(company_id: int, import_id: int, body: ConfirmBody,
                   user: dict = Depends(company_writer)):
    with _database_errors(DUPLICATE_INVOICE):
        with get_conn() as conn:          # ONE transaction: invoice + import status + supplier details
            cursor = conn.cursor()
            cursor.execute("SELECT supplier_id, status FROM invoice_imports WITH (UPDLOCK, HOLDLOCK) "
                           "WHERE import_id = ? AND company_id = ?", (import_id, company_id))
            row = cursor.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail=IMPORT_NOT_FOUND)
            supplier_id, status = row
            if status != "extracted":
                raise HTTPException(status_code=409, detail=f"This import was already {status}.")
            try:  # exactly the validation of POST /invoices; the supplier comes from the import
                invoice_body = InvoiceCreate(
                    supplier_id=supplier_id, location_id=body.location_id, category_id=body.category_id,
                    invoice_no=body.invoice_no, issue_date=body.issue_date, amount=body.amount,
                    due_date=body.due_date)
            except ValidationError as exc:
                raise RequestValidationError(exc.errors())
            invoice = insert_invoice(cursor, company_id, invoice_body, source="import")
            confirmed = body.model_dump(mode="json")
            cursor.execute("UPDATE invoice_imports SET status = 'confirmed', confirmed_json = ?, "
                           "invoice_id = ? WHERE import_id = ?",
                           (json.dumps(confirmed, ensure_ascii=False), invoice["invoice_id"], import_id))
            if body.save_supplier_details:
                # Only fill empty details; never overwrite what is already saved
                if body.reg_number:
                    cursor.execute("UPDATE suppliers SET reg_number = ? WHERE supplier_id = ? "
                                   "AND (reg_number IS NULL OR reg_number = '')", (body.reg_number, supplier_id))
                if body.iban:
                    cursor.execute("UPDATE suppliers SET iban = ? WHERE supplier_id = ? "
                                   "AND (iban IS NULL OR iban = '')", (body.iban, supplier_id))
            return invoice


# ---------- POST /companies/{id}/imports/{import_id}/reject ----------

@router.post("/companies/{company_id}/imports/{import_id}/reject")
def reject_import(company_id: int, import_id: int, user: dict = Depends(company_writer)):
    with get_conn() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT status FROM invoice_imports WITH (UPDLOCK, HOLDLOCK) "
                       "WHERE import_id = ? AND company_id = ?", (import_id, company_id))
        row = cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail=IMPORT_NOT_FOUND)
        if row[0] != "extracted":
            raise HTTPException(status_code=409, detail=f"This import was already {row[0]}.")
        cursor.execute("UPDATE invoice_imports SET status = 'rejected' WHERE import_id = ?", (import_id,))
        return {"import_id": import_id, "status": "rejected"}


# ---------- GET /companies/{id}/imports ----------

@router.get("/companies/{company_id}/imports")
def list_imports(company_id: int, user: dict = Depends(company_reader)):
    return query(
        "SELECT TOP (100) i.import_id, i.file_name, s.name AS supplier, i.status, i.created_at, i.invoice_id "
        "FROM invoice_imports i JOIN suppliers s ON s.supplier_id = i.supplier_id "
        "WHERE i.company_id = ? ORDER BY i.created_at DESC, i.import_id DESC",
        (company_id,),
    )
