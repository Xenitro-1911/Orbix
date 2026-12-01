"""Company setup, invoice creation, and payment endpoints."""

import re
from contextlib import contextmanager
from datetime import date
from decimal import Decimal
from typing import Annotated

import pyodbc
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, StringConstraints, model_validator

from app.auth import company_reader, company_writer, current_user, require_company
from app.db import get_conn, query


router = APIRouter(prefix="/api", tags=["manage"])

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class CompanyCreate(BaseModel):
    name: Name = Field(max_length=100)
    reg_number: str | None = Field(default=None, max_length=20)


class LocationCreate(BaseModel):
    name: Name = Field(max_length=100)
    address: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=30)


class SupplierCreate(BaseModel):
    name: Name = Field(max_length=100)
    email: str | None = Field(default=None, max_length=100)
    payment_terms_days: int = Field(default=14, ge=0, le=2147483647)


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


@router.get("/companies/{company_id}/locations")
def list_locations(company_id: int, user: dict = Depends(company_reader)):
    _require_company(company_id)
    return query(
        "SELECT * FROM locations WHERE company_id = ? ORDER BY location_id",
        (company_id,),
    )


@router.post("/companies/{company_id}/locations", status_code=201)
def create_location(company_id: int, body: LocationCreate, user: dict = Depends(company_writer)):
    with _database_errors("A location with this name already exists in this company"):
        with get_conn() as conn:
            cursor = conn.cursor()
            _require_company(company_id, cursor)
            cursor.execute(
                "INSERT INTO locations (company_id, name, address, phone) "
                "OUTPUT INSERTED.* VALUES (?, ?, ?, ?)",
                (company_id, body.name, body.address, body.phone),
            )
            return _fetch_one(cursor)


@router.get("/companies/{company_id}/suppliers")
def list_suppliers(company_id: int, user: dict = Depends(company_reader)):
    _require_company(company_id)
    return query(
        "SELECT * FROM suppliers WHERE company_id = ? ORDER BY supplier_id",
        (company_id,),
    )


@router.post("/companies/{company_id}/suppliers", status_code=201)
def create_supplier(company_id: int, body: SupplierCreate, user: dict = Depends(company_writer)):
    with _database_errors("A supplier with this name already exists in this company"):
        with get_conn() as conn:
            cursor = conn.cursor()
            _require_company(company_id, cursor)
            cursor.execute(
                "INSERT INTO suppliers (company_id, name, email, payment_terms_days) "
                "OUTPUT INSERTED.* VALUES (?, ?, ?, ?)",
                (company_id, body.name, body.email, body.payment_terms_days),
            )
            return _fetch_one(cursor)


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
    with _database_errors("An invoice with this invoice_no already exists for this supplier"):
        with get_conn() as conn:
            cursor = conn.cursor()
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
                "(supplier_id, location_id, category_id, invoice_no, issue_date, amount, due_date) "
                "VALUES (?, ?, ?, ?, ?, ?, ?); "
                "SELECT * FROM invoices WHERE invoice_id = CAST(SCOPE_IDENTITY() AS int);",
                (body.supplier_id, body.location_id, body.category_id, body.invoice_no,
                 body.issue_date, body.amount, body.due_date),
            )
            return _fetch_one(cursor)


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
