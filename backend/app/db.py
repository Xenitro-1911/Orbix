"""Tiny pyodbc helper layer for SQL Server (no ORM)."""
import os
from contextlib import contextmanager

import pyodbc
from dotenv import load_dotenv

load_dotenv()  # read backend/.env if present

DEFAULT_CONN = (
    "DRIVER={ODBC Driver 18 for SQL Server};SERVER=localhost;DATABASE=InvoiceTracker;"
    "Trusted_Connection=yes;TrustServerCertificate=yes;"
)
DB_CONN = os.getenv("DB_CONN", DEFAULT_CONN)


@contextmanager
def get_conn():
    """Yield a connection; commit on success, rollback on error, always close."""
    conn = pyodbc.connect(DB_CONN, autocommit=False)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def query(sql, params=()):
    """Run a SELECT (use ? placeholders) and return rows as a list of dicts."""
    with get_conn() as conn:
        cur = conn.cursor()
        cur.execute(sql, params)
        if cur.description is None:  # statement returned no result set
            return []
        cols = [c[0] for c in cur.description]
        return [dict(zip(cols, row)) for row in cur.fetchall()]


def execute(sql, params=()):
    """Run an INSERT/UPDATE/DELETE/EXEC, commit, and return the rowcount."""
    with get_conn() as conn:
        cur = conn.cursor()
        cur.execute(sql, params)
        return cur.rowcount
