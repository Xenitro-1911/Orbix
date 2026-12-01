"""Company setup, invoice creation, and payment endpoints."""

import re
from contextlib import contextmanager
from datetime import date
from decimal import Decimal
from typing import Annotated

import pyodbc
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StringConstraints, ValidationError, field_validator, model_validator

from app.auth import company_reader, company_writer, current_user, require_company
from app.db import get_conn, query
from app.extract import clean_iban, clean_reg_number


router = APIRouter(prefix="/api", tags=["manage"])

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class CompanyCreate(BaseModel):
    name: Name = Field(max_length=100)
    reg_number: str | None = Field(default=None, max_length=20)


def clean_keywords(values):
    """Trim, 2-60 chars, de-duplicate case-insensitively (first spelling wins), max 20."""
    out, seen = [], set()
    for v in values:
        t = v.strip()
        if not 2 <= len(t) <= 60:
            raise ValueError(f"each keyword must be 2-60 characters ('{t[:60]}')")
        if t.casefold() not in seen:      # the database collation is case-insensitive too
            seen.add(t.casefold())
            out.append(t)
    if len(out) > 20:
        raise ValueError("at most 20 keywords per location")
    return out


class LocationCreate(BaseModel):
    name: Name = Field(max_length=100)
    address: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=30)
    keywords: list[str] = Field(default_factory=list)

    _kw = field_validator("keywords")(lambda cls, v: clean_keywords(v))


class LocationUpdate(BaseModel):
    """Partial update. keywords, when sent, replaces the whole list ([] clears it).
    null is allowed only for address and phone."""
    name: Name = Field(default=None, max_length=100)
    address: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=30)
    is_active: bool = None
    keywords: list[str] = None

    _kw = field_validator("keywords")(lambda cls, v: clean_keywords(v))


class SupplierCreate(BaseModel):
    name: Name = Field(max_length=100)
    email: str | None = Field(default=None, max_length=100)
    payment_terms_days: int = Field(default=14, ge=0, le=2147483647)
    reg_number: str | None = None   # digits only, up to 20
    iban: str | None = None         # uppercased, spaces removed, mod-97 checked

    _reg = field_validator("reg_number", mode="before")(lambda cls, v: clean_reg_number(v))
    _iban = field_validator("iban", mode="before")(lambda cls, v: clean_iban(v))


class SupplierUpdate(BaseModel):
    """Partial update: only the fields sent are changed; null clears email, reg_number, iban."""
    email: str | None = Field(default=None, max_length=100)
    payment_terms_days: int | None = Field(default=None, ge=0, le=2147483647)
    reg_number: str | None = None
    iban: str | None = None

    _reg = field_validator("reg_number", mode="before")(lambda cls, v: clean_reg_number(v))
    _iban = field_validator("iban", mode="before")(lambda cls, v: clean_iban(v))

    @field_validator("email", mode="before")
    @classmethod
    def _blank_email(cls, v):
        return None if isinstance(v, str) and not v.strip() else v

    @model_validator(mode="after")
    def _terms_not_null(self):
        if "payment_terms_days" in self.model_fields_set and self.payment_terms_days is None:
            raise ValueError("payment_terms_days cannot be empty")
        return self


# Suppliers are always returned with has_template (an active import template exists)
SUPPLIER_SELECT = (
    "SELECT s.*, CAST(CASE WHEN EXISTS (SELECT 1 FROM supplier_templates t "
    "WHERE t.supplier_id = s.supplier_id AND t.is_active = 1) THEN 1 ELSE 0 END AS bit) AS has_template "
    "FROM suppliers s "
)


class CategoryCreate(BaseModel):
    name: Name = Field(max_length=50)


class InvoiceCreate(BaseModel):
    supplier_id: int
    location_id: int
    category_id: int
    invoice_no: Name = Field(max_length=50)
    issue_date: date
    amount: Decimal = Field(gt=0, max_digits=12, decimal_places=2, allow_inf_nan=False)
    due_date: date | None = None

    @model_validator(mode="after")
    def validate_dates(self):
        if self.due_date is not None and self.due_date < self.issue_date:
            raise ValueError("due_date must not be before issue_date")
        return self


class PaymentCreate(BaseModel):
    method: Name = Field(default="bank transfer", max_length=30)


@contextmanager
def _database_errors(duplicate_message):
    try:
        yield
    except pyodbc.Error as exc:
        message = " ".join(str(arg) for arg in exc.args)
        if re.search(r"\b50001\b", message):
            raise HTTPException(status_code=409, detail=message) from exc
        if re.search(r"\b(?:2627|2601)\b", message):
            raise HTTPException(status_code=409, detail=duplicate_message) from exc
        raise


def _fetch_one(cursor):
    # Batches and stored procedures can emit row counts before their result set.
    while cursor.description is None:
        if not cursor.nextset():
            raise RuntimeError("The database did not return the expected row")
    row = cursor.fetchone()
    if row is None:
        raise RuntimeError("The database did not return the expected row")
    return dict(zip((column[0] for column in cursor.description), row))


def _require_company(company_id, cursor=None):
    sql = "SELECT company_id FROM companies WHERE company_id = ?"
    if cursor is None:
        exists = bool(query(sql, (company_id,)))
    else:
        cursor.execute(sql, (company_id,))
        exists = cursor.fetchone() is not None
    if not exists:
        raise HTTPException(status_code=404, detail="Company not found")


@router.get("/companies")
def list_companies(user: dict = Depends(current_user)):
    # Only the companies this user belongs to
    return query(
        "SELECT c.* FROM companies c "
        "JOIN user_companies uc ON uc.company_id = c.company_id "
        "WHERE uc.user_id = ? ORDER BY c.company_id",
        (user["user_id"],),
    )


@router.post("/companies", status_code=201)
def create_company(body: CompanyCreate, user: dict = Depends(current_user)):
    with _database_errors("A company with this name already exists"):
        with get_conn() as conn:
            cursor = conn.cursor()
            cursor.execute(
                "INSERT INTO companies (name, reg_number) OUTPUT INSERTED.* VALUES (?, ?)",
                (body.name, body.reg_number),
            )
            company = _fetch_one(cursor)  # read before the next statement on this cursor
            # Same transaction: the creator becomes the owner
            cursor.execute(
                "INSERT INTO user_companies (user_id, company_id, role) VALUES (?, ?, 'owner')",
                (user["user_id"], company["company_id"]),
            )
            return company


LOCATION_DUPLICATE = "A location with this name already exists in this company"
LOCATION_COLUMNS = "l.location_id, l.name, l.address, l.phone, l.is_active"


def _location_rows(cursor, where_sql, params):
    """Location rows in the contract shape {location_id, name, address, phone, is_active, keywords}."""
    cursor.execute("SELECT " + LOCATION_COLUMNS + ", k.keyword FROM locations l "
                   "LEFT JOIN location_keywords k ON k.location_id = l.location_id "
                   "WHERE " + where_sql + " ORDER BY l.location_id, k.keyword_id", params)
    rows = {}
    for location_id, name, address, phone, is_active, keyword in cursor.fetchall():
        row = rows.setdefault(location_id, {"location_id": location_id, "name": name, "address": address,
                                            "phone": phone, "is_active": bool(is_active), "keywords": []})
        if keyword is not None:
            row["keywords"].append(keyword)
    return list(rows.values())


def _replace_keywords(cursor, location_id, keywords):
    cursor.execute("DELETE FROM location_keywords WHERE location_id = ?", (location_id,))
    for kw in keywords:
        cursor.execute("INSERT INTO location_keywords (location_id, keyword) VALUES (?, ?)", (location_id, kw))


@router.get("/companies/{company_id}/locations")
def list_locations(company_id: int, user: dict = Depends(company_reader)):
    with get_conn() as conn:
        return _location_rows(conn.cursor(), "l.company_id = ?", (company_id,))


@router.post("/companies/{company_id}/locations", status_code=201)
def create_location(company_id: int, body: LocationCreate, user: dict = Depends(company_writer)):
    with _database_errors(LOCATION_DUPLICATE):
        with get_conn() as conn:          # location and its keywords in one transaction
            cursor = conn.cursor()
            _require_company(company_id, cursor)
            cursor.execute(
                "INSERT INTO locations (company_id, name, address, phone) "
                "OUTPUT INSERTED.location_id VALUES (?, ?, ?, ?)",
                (company_id, body.name, body.address, body.phone),
            )
            location_id = cursor.fetchone()[0]
            _replace_keywords(cursor, location_id, body.keywords)
            return _location_rows(cursor, "l.location_id = ?", (location_id,))[0]


@router.patch("/companies/{company_id}/locations/{location_id}")
def update_location(company_id: int, location_id: int, body: LocationUpdate,
                    user: dict = Depends(company_writer)):
    sent = body.model_fields_set
    for field in ("name", "is_active", "keywords"):
        if field in sent and getattr(body, field) is None:
            raise HTTPException(status_code=422, detail=f"{field} cannot be null")
    with _database_errors(LOCATION_DUPLICATE):
        with get_conn() as conn:          # one transaction: fields + full keyword replacement
            cursor = conn.cursor()
            # Lock and check ownership before changing anything
            cursor.execute("SELECT location_id FROM locations WITH (UPDLOCK, HOLDLOCK) "
                           "WHERE location_id = ? AND company_id = ?", (location_id, company_id))
            if cursor.fetchone() is None:
                raise HTTPException(status_code=404, detail="Location not found")
            columns = [c for c in ("name", "address", "phone", "is_active") if c in sent]
            if columns:
                cursor.execute(
                    "UPDATE locations SET " + ", ".join(c + " = ?" for c in columns) + " WHERE location_id = ?",
                    tuple(getattr(body, c) for c in columns) + (location_id,),
                )
            if "keywords" in sent:
                _replace_keywords(cursor, location_id, body.keywords)
            return _location_rows(cursor, "l.location_id = ?", (location_id,))[0]


@router.get("/companies/{company_id}/suppliers")
def list_suppliers(company_id: int, user: dict = Depends(company_reader)):
    _require_company(company_id)
    return query(SUPPLIER_SELECT + "WHERE s.company_id = ? ORDER BY s.supplier_id", (company_id,))


@router.post("/companies/{company_id}/suppliers", status_code=201)
def create_supplier(company_id: int, body: SupplierCreate, user: dict = Depends(company_writer)):
    with _database_errors("A supplier with this name already exists in this company"):
        with get_conn() as conn:
            cursor = conn.cursor()
            _require_company(company_id, cursor)
            cursor.execute(
                "INSERT INTO suppliers (company_id, name, email, payment_terms_days, reg_number, iban) "
                "OUTPUT INSERTED.* VALUES (?, ?, ?, ?, ?, ?)",
                (company_id, body.name, body.email, body.payment_terms_days, body.reg_number, body.iban),
            )
            return {**_fetch_one(cursor), "has_template": False}


@router.patch("/companies/{company_id}/suppliers/{supplier_id}")
def update_supplier(company_id: int, supplier_id: int, body: SupplierUpdate,
                    user: dict = Depends(company_writer)):
    # Whitelisted columns only; values are always parameters
    columns = [c for c in ("email", "payment_terms_days", "reg_number", "iban") if c in body.model_fields_set]
    with _database_errors("A supplier with these details already exists in this company"):
        with get_conn() as conn:
            cursor = conn.cursor()
            if columns:
                cursor.execute(
                    "UPDATE suppliers SET " + ", ".join(c + " = ?" for c in columns) +
                    " WHERE supplier_id = ? AND company_id = ?",
                    tuple(getattr(body, c) for c in columns) + (supplier_id, company_id),
                )
            cursor.execute(SUPPLIER_SELECT + "WHERE s.supplier_id = ? AND s.company_id = ?",
                           (supplier_id, company_id))
            row = cursor.fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="Supplier not found")
            return dict(zip((c[0] for c in cursor.description), row))


@router.get("/companies/{company_id}/categories")
def list_categories(company_id: int, user: dict = Depends(company_reader)):
    _require_company(company_id)
    return query(
        "SELECT * FROM categories WHERE company_id = ? ORDER BY category_id",
        (company_id,),
    )


@router.post("/companies/{company_id}/categories", status_code=201)
def create_category(company_id: int, body: CategoryCreate, user: dict = Depends(company_writer)):
    with _database_errors("A category with this name already exists in this company"):
        with get_conn() as conn:
            cursor = conn.cursor()
            _require_company(company_id, cursor)
            cursor.execute(
                "INSERT INTO categories (company_id, name) OUTPUT INSERTED.* VALUES (?, ?)",
                (company_id, body.name),
            )
            return _fetch_one(cursor)


@router.post("/companies/{company_id}/invoices", status_code=201)
def create_invoice(company_id: int, body: InvoiceCreate, user: dict = Depends(company_writer)):
    with _database_errors(DUPLICATE_INVOICE):
        with get_conn() as conn:
            return insert_invoice(conn.cursor(), company_id, body, source="manual")


DUPLICATE_INVOICE = "An invoice with this invoice_no already exists for this supplier"


def insert_invoice(cursor, company_id: int, body: InvoiceCreate, source: str = "manual") -> dict:
    """Insert one invoice inside the caller's transaction. Shared by manual entry and
    PDF import confirmation, so both get exactly the same checks."""
    _require_company(company_id, cursor)
    # Keep ownership stable until the invoice has been inserted.
    ownership_checks = (
        ("supplier_id", body.supplier_id,
         "SELECT supplier_id FROM suppliers WITH (HOLDLOCK) "
         "WHERE supplier_id = ? AND company_id = ?"),
        ("location_id", body.location_id,
         "SELECT location_id FROM locations WITH (HOLDLOCK) "
         "WHERE location_id = ? AND company_id = ?"),
        ("category_id", body.category_id,
         "SELECT category_id FROM categories WITH (HOLDLOCK) "
         "WHERE category_id = ? AND company_id = ?"),
    )
    for field, identifier, sql in ownership_checks:
        cursor.execute(sql, (identifier, company_id))
        if cursor.fetchone() is None:
            raise HTTPException(
                status_code=422, detail=field + " must belong to this company"
            )
    # Read after the AFTER INSERT trigger; bare OUTPUT is invalid here.
    cursor.execute(
        "SET NOCOUNT ON; "
        "INSERT INTO invoices "
        "(supplier_id, location_id, category_id, invoice_no, issue_date, amount, due_date, source) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?); "
        "SELECT * FROM invoices WHERE invoice_id = CAST(SCOPE_IDENTITY() AS int);",
        (body.supplier_id, body.location_id, body.category_id, body.invoice_no,
         body.issue_date, body.amount, body.due_date, source),
    )
    return _fetch_one(cursor)


# ---------- Bulk add (all-or-nothing) ----------

MAX_BULK = 50


class BulkError(Exception):
    def __init__(self, errors):
        super().__init__("bulk")
        self.errors = errors


def _bulk_response(errors):
    errors = sorted(errors, key=lambda e: (e["row"] is not None, e["row"] if e["row"] is not None else -1))
    first = errors[0]
    detail = (f"Row {first['row'] + 1}: " if first["row"] is not None else "") + first["message"]
    more = len(errors) - 1
    if more:
        detail += f" (and {more} more problem{'s' if more > 1 else ''})"
    return JSONResponse(status_code=422, content={"detail": detail, "errors": errors})


def _plain_message(err):
    """One pydantic error -> (field, plain sentence)."""
    loc = [str(x) for x in err.get("loc", ())]
    field = loc[0] if loc else None
    t, ctx, msg = err.get("type", ""), err.get("ctx") or {}, err.get("msg", "")
    if t == "value_error":                       # model validator, e.g. due date before issue date
        text = msg.replace("Value error, ", "")
        return ("due_date" if "due_date" in text else field), text
    name = field or "value"
    simple = {
        "missing": f"{name} is required",
        "string_too_short": f"{name} is required",
        "int_parsing": f"{name} must be a whole number", "int_type": f"{name} must be a whole number",
        "int_from_float": f"{name} must be a whole number",
        "date_parsing": f"{name} must be a date (YYYY-MM-DD)", "date_type": f"{name} must be a date (YYYY-MM-DD)",
        "date_from_datetime_parsing": f"{name} must be a date (YYYY-MM-DD)",
        "date_from_datetime_inexact": f"{name} must be a date (YYYY-MM-DD)",
        "decimal_parsing": f"{name} must be a number", "decimal_type": f"{name} must be a number",
        "decimal_max_places": f"{name} can have at most 2 decimals",
        "decimal_max_digits": f"{name} is too large", "decimal_whole_digits": f"{name} is too large",
        "finite_number": f"{name} must be a number", "string_type": f"{name} must be text",
    }
    if t in simple:
        return field, simple[t]
    if t == "greater_than":
        return field, f"{name} must be greater than {ctx.get('gt')}"
    if t == "string_too_long":
        return field, f"{name} must be at most {ctx.get('max_length')} characters"
    return field, f"{name}: {msg}"


def _bulk_insert(company_id, rows):
    errors, bodies = [], []
    for i, row in enumerate(rows):
        if not isinstance(row, dict):
            errors.append({"row": i, "field": None, "message": "each invoice must be an object"})
            bodies.append(None)
            continue
        try:
            bodies.append(InvoiceCreate(**row))
        except ValidationError as exc:
            bodies.append(None)
            for e in exc.errors():
                field, message = _plain_message(e)
                errors.append({"row": i, "field": field, "message": message})

    with get_conn() as conn:                     # ONE transaction for the checks and every insert
        cursor = conn.cursor()

        def ids(sql):
            cursor.execute(sql, (company_id,))
            return {r[0] for r in cursor.fetchall()}
        suppliers = ids("SELECT supplier_id FROM suppliers WHERE company_id = ?")
        locations = ids("SELECT location_id FROM locations WHERE company_id = ?")
        categories = ids("SELECT category_id FROM categories WHERE company_id = ?")

        seen = {}
        for i, b in enumerate(bodies):
            if b is None:
                continue
            for field, value, allowed in (("supplier_id", b.supplier_id, suppliers),
                                          ("location_id", b.location_id, locations),
                                          ("category_id", b.category_id, categories)):
                if value not in allowed:
                    errors.append({"row": i, "field": field, "message": f"{field} must belong to this company"})
            key = (b.supplier_id, b.invoice_no.casefold())   # the collation is case-insensitive
            if key in seen:
                errors.append({"row": i, "field": "invoice_no",
                               "message": f"invoice_no {b.invoice_no} appears more than once for this "
                                          f"supplier in this batch (also row {seen[key] + 1})"})
            else:
                seen[key] = i

        # Duplicates already in the database (parameterized IN lists, at most 50 each)
        pairs = {k: i for k, i in seen.items() if k[0] in suppliers}
        if pairs:
            sup_ids = sorted({k[0] for k in pairs})
            numbers = sorted({bodies[i].invoice_no for i in pairs.values()})
            cursor.execute(
                "SELECT supplier_id, invoice_no FROM invoices WHERE supplier_id IN (" +
                ", ".join("?" * len(sup_ids)) + ") AND invoice_no IN (" + ", ".join("?" * len(numbers)) + ")",
                tuple(sup_ids) + tuple(numbers),
            )
            for supplier_id, invoice_no in cursor.fetchall():
                i = pairs.get((supplier_id, invoice_no.casefold()))
                if i is not None:
                    errors.append({"row": i, "field": "invoice_no", "message": DUPLICATE_INVOICE})

        if errors:
            raise BulkError(errors)

        created = []
        for i, b in enumerate(bodies):
            try:
                created.append(insert_invoice(cursor, company_id, b, source="manual"))
            except HTTPException as exc:          # a change between the checks and the insert
                raise BulkError([{"row": i, "field": None, "message": str(exc.detail)}])
            except pyodbc.Error as exc:
                text = " ".join(str(a) for a in exc.args)
                if re.search(r"\b(?:2627|2601)\b", text):
                    raise BulkError([{"row": i, "field": "invoice_no", "message": DUPLICATE_INVOICE}])
                raise
        return {"created": created}


@router.post("/companies/{company_id}/invoices/bulk", status_code=201, max_body_size=1024 * 1024)
async def bulk_create_invoices(company_id: int, request: Request, user: dict = Depends(company_writer)):
    """All-or-nothing: every row is checked first; any problem -> 422 with row errors, nothing inserted."""
    try:
        payload = await request.json()
    except Exception:
        return _bulk_response([{"row": None, "field": None,
                                "message": 'Send JSON like {"invoices": [ ... ]}'}])
    rows = payload.get("invoices") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        return _bulk_response([{"row": None, "field": "invoices", "message": "invoices must be a list"}])
    if not 1 <= len(rows) <= MAX_BULK:
        return _bulk_response([{"row": None, "field": "invoices",
                                "message": f"send between 1 and {MAX_BULK} invoices"}])
    try:
        result = await run_in_threadpool(_bulk_insert, company_id, rows)
    except BulkError as exc:                     # raised inside the transaction: it was rolled back
        return _bulk_response(exc.errors)
    return JSONResponse(status_code=201, content=jsonable(result))


def jsonable(value):
    from fastapi.encoders import jsonable_encoder
    return jsonable_encoder(value)


@router.post("/invoices/{invoice_id}/pay")
def pay_invoice(invoice_id: int, body: PaymentCreate = PaymentCreate(),
                user: dict = Depends(current_user)):
    with _database_errors("A conflicting payment already exists"):
        with get_conn() as conn:
            cursor = conn.cursor()
            # Serialize payments and keep both response rows in this transaction.
            cursor.execute(
                "SELECT s.company_id FROM invoices i WITH (UPDLOCK, HOLDLOCK) "
                "JOIN suppliers s ON s.supplier_id = i.supplier_id WHERE i.invoice_id = ?",
                (invoice_id,),
            )
            row = cursor.fetchone()
            if row is None:
                raise HTTPException(status_code=404, detail="Invoice not found")
            # Not a member: answer exactly like a missing invoice. Viewer: 403.
            try:
                require_company(row[0], user, write=True, cursor=cursor)
            except HTTPException as exc:
                if exc.status_code == 404:
                    raise HTTPException(status_code=404, detail="Invoice not found") from None
                raise
            cursor.execute("EXEC mark_paid @invoice_id=?, @method=?", (invoice_id, body.method))
            while cursor.nextset():
                pass
            cursor.execute("SELECT * FROM invoices WHERE invoice_id = ?", (invoice_id,))
            invoice = _fetch_one(cursor)
            cursor.execute(
                "SELECT TOP (1) * FROM payments WHERE invoice_id = ? ORDER BY payment_id DESC",
                (invoice_id,),
            )
            return {"invoice": invoice, "payment": _fetch_one(cursor)}
