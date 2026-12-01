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
"""
import sys
import time
from datetime import date

import requests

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
                     ("POST", "/companies/1/invoices"), ("POST", "/invoices/1/pay")]:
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

# ---------- Log out: the session stops working ----------
check("POST", "/auth/logout")
check("GET", "/auth/me", expect=401)

passed = sum(results)
print(f"\n{passed}/{len(results)} passed")
sys.exit(0 if passed == len(results) else 1)
