"""Read-only report endpoints, all scoped to one company.

Invoices have no company_id, so every query joins invoices -> suppliers
and filters on suppliers.company_id. Overdue is always calculated:
status = 'unpaid' AND due_date < today.
"""
import json
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from app.auth import company_reader
from app.db import query

# Every report route has {company_id}: one guard covers them all (401 / 404 for non-members)
router = APIRouter(prefix="/api", tags=["reports"], dependencies=[Depends(company_reader)])

TODAY = "CAST(GETDATE() AS DATE)"


def ensure_company(company_id: int) -> None:
    """404 if the company does not exist."""
    if not query("SELECT 1 AS ok FROM companies WHERE company_id = ?", (company_id,)):
        raise HTTPException(status_code=404, detail="Company not found")


def scope(company_id: int, location_id: Optional[int]):
    """WHERE fragment + params for 'this company' and, optionally, one of its locations.
    A location from another company is a 404, never an empty report."""
    ensure_company(company_id)
    if location_id is None:
        return "s.company_id = ?", (company_id,)
    if not query("SELECT 1 AS ok FROM locations WHERE location_id = ? AND company_id = ?",
                 (location_id, company_id)):
        raise HTTPException(status_code=404, detail="Location not found")
    return "s.company_id = ? AND i.location_id = ?", (company_id, location_id)


@router.get("/companies/{company_id}/summary")
def summary(company_id: int, location_id: Optional[int] = None):
    where, wp = scope(company_id, location_id)
    invoice_totals = query(
        f"""
        SELECT
            ISNULL(SUM(CASE WHEN i.status = 'unpaid' THEN i.amount END), 0) AS total_unpaid_amount,
            COUNT(CASE WHEN i.status = 'unpaid' THEN 1 END)                 AS unpaid_count,
            COUNT(CASE WHEN i.status = 'unpaid' AND i.due_date < {TODAY} THEN 1 END) AS overdue_count,
            ISNULL(SUM(CASE WHEN i.status = 'unpaid' AND i.due_date < {TODAY}
                            THEN i.amount END), 0)                          AS overdue_amount,
            COUNT(CASE WHEN i.status = 'unpaid'
                        AND i.due_date BETWEEN {TODAY} AND DATEADD(DAY, 2, {TODAY})
                       THEN 1 END)                                          AS due_soon_count
        FROM invoices i
        JOIN suppliers s ON s.supplier_id = i.supplier_id
        WHERE {where}
        """,
        wp,
    )[0]
    # Payments made in the current calendar month
    paid = query(
        f"""
        SELECT ISNULL(SUM(p.amount), 0) AS paid_this_month_amount
        FROM payments p
        JOIN invoices i  ON i.invoice_id = p.invoice_id
        JOIN suppliers s ON s.supplier_id = i.supplier_id
        WHERE {where}
          AND p.paid_date >= DATEFROMPARTS(YEAR(GETDATE()), MONTH(GETDATE()), 1)
          AND p.paid_date <  DATEADD(MONTH, 1, DATEFROMPARTS(YEAR(GETDATE()), MONTH(GETDATE()), 1))
        """,
        wp,
    )[0]
    return {**invoice_totals, **paid}


@router.get("/companies/{company_id}/invoices")
def list_invoices(
    company_id: int,
    status: Optional[Literal["unpaid", "paid"]] = None,
    location_id: Optional[int] = None,
    supplier_id: Optional[int] = None,
    category_id: Optional[int] = None,
):
    ensure_company(company_id)
    sql = f"""
        SELECT i.invoice_id, i.invoice_no, i.issue_date, i.due_date, i.amount, i.status,
               i.supplier_id, s.name AS supplier,
               i.location_id, l.name AS location,
               i.category_id, c.name AS category,
               CASE
                   WHEN i.status = 'paid'       THEN 'paid'
                   WHEN i.due_date < {TODAY}    THEN 'overdue'
                   WHEN i.due_date <= DATEADD(DAY, 2, {TODAY}) THEN 'due_soon'
                   ELSE 'upcoming'
               END AS state
        FROM invoices i
        JOIN suppliers s  ON s.supplier_id = i.supplier_id
        JOIN locations l  ON l.location_id = i.location_id
        JOIN categories c ON c.category_id = i.category_id
        WHERE s.company_id = ?
    """
    params: list = [company_id]
    # Optional filters, each added as a parameter
    for column, value in (
        ("i.status", status),
        ("i.location_id", location_id),
        ("i.supplier_id", supplier_id),
        ("i.category_id", category_id),
    ):
        if value is not None:
            sql += f" AND {column} = ?"
            params.append(value)
    sql += " ORDER BY i.due_date, i.invoice_id"
    return query(sql, tuple(params))


@router.get("/companies/{company_id}/invoices/due-soon")
def invoices_due_soon(company_id: int, days: int = Query(2, ge=0, le=365), location_id: Optional[int] = None):
    where, wp = scope(company_id, location_id)
    # Same logic as the invoices_due_soon view, with a configurable window
    return query(
        f"""
        SELECT i.invoice_id, s.name AS supplier, l.name AS location, i.invoice_no,
               i.amount, i.due_date,
               DATEDIFF(DAY, {TODAY}, i.due_date) AS days_left
        FROM invoices i
        JOIN suppliers s ON s.supplier_id = i.supplier_id
        JOIN locations l ON l.location_id = i.location_id
        WHERE {where}
          AND i.status = 'unpaid'
          AND i.due_date BETWEEN {TODAY} AND DATEADD(DAY, ?, {TODAY})
        ORDER BY i.due_date
        """,
        (*wp, days),
    )


@router.get("/companies/{company_id}/invoices/overdue")
def invoices_overdue(company_id: int, location_id: Optional[int] = None):
    where, wp = scope(company_id, location_id)
    # Same logic as the invoices_overdue view, worst first
    return query(
        f"""
        SELECT i.invoice_id, s.name AS supplier, l.name AS location, i.invoice_no,
               i.amount, i.due_date,
               DATEDIFF(DAY, i.due_date, {TODAY}) AS days_overdue
        FROM invoices i
        JOIN suppliers s ON s.supplier_id = i.supplier_id
        JOIN locations l ON l.location_id = i.location_id
        WHERE {where}
          AND i.status = 'unpaid'
          AND i.due_date < {TODAY}
        ORDER BY days_overdue DESC
        """,
        wp,
    )


@router.get("/companies/{company_id}/spend/by-supplier")
def spend_by_supplier(company_id: int, location_id: Optional[int] = None):
    where, wp = scope(company_id, location_id)
    return query(
        f"""
        SELECT s.name, COUNT(*) AS invoice_count, SUM(i.amount) AS total_spend
        FROM invoices i
        JOIN suppliers s ON s.supplier_id = i.supplier_id
        WHERE {where}
        GROUP BY s.supplier_id, s.name
        ORDER BY total_spend DESC
        """,
        wp,
    )


@router.get("/companies/{company_id}/spend/by-category")
def spend_by_category(company_id: int, location_id: Optional[int] = None):
    where, wp = scope(company_id, location_id)
    return query(
        f"""
        SELECT c.name, COUNT(*) AS invoice_count, SUM(i.amount) AS total_spend
        FROM invoices i
        JOIN suppliers s  ON s.supplier_id = i.supplier_id
        JOIN categories c ON c.category_id = i.category_id
        WHERE {where}
        GROUP BY c.category_id, c.name
        ORDER BY total_spend DESC
        """,
        wp,
    )


@router.get("/companies/{company_id}/spend/monthly")
def spend_monthly(company_id: int, location_id: Optional[int] = None):
    where, wp = scope(company_id, location_id)
    # Month-over-month spend using LAG over monthly totals
    return query(
        f"""
        WITH monthly AS (
            SELECT DATEFROMPARTS(YEAR(i.issue_date), MONTH(i.issue_date), 1) AS month_start,
                   SUM(i.amount) AS total
            FROM invoices i
            JOIN suppliers s ON s.supplier_id = i.supplier_id
            WHERE {where}
            GROUP BY DATEFROMPARTS(YEAR(i.issue_date), MONTH(i.issue_date), 1)
        )
        SELECT month_start, total,
               LAG(total) OVER (ORDER BY month_start)         AS previous_month,
               total - LAG(total) OVER (ORDER BY month_start) AS change
        FROM monthly
        ORDER BY month_start
        """,
        wp,
    )


@router.get("/companies/{company_id}/payments")
def list_payments(company_id: int, location_id: Optional[int] = None):
    where, wp = scope(company_id, location_id)
    return query(
        f"""
        SELECT p.payment_id, p.invoice_id, i.invoice_no, s.name AS supplier,
               p.paid_date, p.amount, p.method
        FROM payments p
        JOIN invoices i  ON i.invoice_id = p.invoice_id
        JOIN suppliers s ON s.supplier_id = i.supplier_id
        WHERE {where}
        ORDER BY p.paid_date DESC, p.payment_id DESC
        """,
        wp,
    )


@router.get("/companies/{company_id}/spend/by-location")
def spend_by_location(company_id: int):
    ensure_company(company_id)
    # Every location of the company, including ones without invoices (zeros)
    return query(
        f"""
        SELECT l.location_id, l.name, l.is_active,
               COUNT(i.invoice_id)                                              AS invoice_count,
               ISNULL(SUM(i.amount), 0)                                         AS total_spend,
               ISNULL(SUM(CASE WHEN i.status = 'unpaid' THEN i.amount END), 0)  AS unpaid_amount,
               ISNULL(SUM(CASE WHEN i.status = 'unpaid' AND i.due_date < {TODAY}
                               THEN i.amount END), 0)                           AS overdue_amount,
               COUNT(CASE WHEN i.status = 'unpaid' AND i.due_date < {TODAY} THEN 1 END) AS overdue_count
        FROM locations l
        LEFT JOIN invoices i ON i.location_id = l.location_id
        WHERE l.company_id = ?
        GROUP BY l.location_id, l.name, l.is_active
        ORDER BY total_spend DESC, l.name
        """,
        (company_id,),
    )


def parse_confirmed(raw) -> dict:
    """confirmed_json exactly as stored, or {} when it is missing or not a JSON object. Never raises."""
    if not raw or not isinstance(raw, str):
        return {}
    try:
        value = json.loads(raw)
    except (ValueError, TypeError, RecursionError):
        return {}
    return value if isinstance(value, dict) else {}


# {invoice_id:int} only matches digits, so /invoices/due-soon and /invoices/overdue keep working
@router.get("/companies/{company_id}/invoices/{invoice_id:int}")
def invoice_dossier(company_id: int, invoice_id: int):
    ensure_company(company_id)
    rows = query(
        f"""
        SELECT i.invoice_id, i.invoice_no, i.issue_date, i.due_date, i.amount, i.status, i.source,
               CASE
                   WHEN i.status = 'paid'       THEN 'paid'
                   WHEN i.due_date < {TODAY}    THEN 'overdue'
                   WHEN i.due_date <= DATEADD(DAY, 2, {TODAY}) THEN 'due_soon'
                   ELSE 'upcoming'
               END AS state,
               s.supplier_id, s.name AS supplier_name, s.reg_number, s.iban, s.email, s.payment_terms_days,
               l.location_id, l.name AS location_name,
               c.category_id, c.name AS category_name
        FROM invoices i
        JOIN suppliers s  ON s.supplier_id = i.supplier_id
        JOIN locations l  ON l.location_id = i.location_id
        JOIN categories c ON c.category_id = i.category_id
        WHERE i.invoice_id = ? AND s.company_id = ?
        """,
        (invoice_id, company_id),
    )
    if not rows:
        raise HTTPException(status_code=404, detail="Invoice not found")
    r = rows[0]
    payments = query(
        "SELECT payment_id, paid_date, amount, method FROM payments "
        "WHERE invoice_id = ? ORDER BY paid_date, payment_id",
        (invoice_id,),
    )
    imports = query(
        "SELECT TOP (1) import_id, file_name, status, created_at, confirmed_json FROM invoice_imports "
        "WHERE invoice_id = ? AND company_id = ? ORDER BY import_id DESC",
        (invoice_id, company_id),
    )
    imp = None
    if imports:
        row = imports[0]
        imp = {"import_id": row["import_id"], "file_name": row["file_name"], "status": row["status"],
               "created_at": row["created_at"], "confirmed": parse_confirmed(row["confirmed_json"])}
    return {
        "invoice": {k: r[k] for k in ("invoice_id", "invoice_no", "issue_date", "due_date",
                                      "amount", "status", "state", "source")},
        "supplier": {"supplier_id": r["supplier_id"], "name": r["supplier_name"],
                     "reg_number": r["reg_number"], "iban": r["iban"], "email": r["email"],
                     "payment_terms_days": r["payment_terms_days"]},
        "location": {"location_id": r["location_id"], "name": r["location_name"]},
        "category": {"category_id": r["category_id"], "name": r["category_name"]},
        "payments": payments,
        "import": imp,
    }
