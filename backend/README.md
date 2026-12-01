# Invoice Tracker API (backend)

FastAPI + pyodbc on a local SQL Server database (`InvoiceTracker`, created from `database/invoice_tracker.sql`).

## Setup (Windows, PowerShell)

1. Install **Microsoft ODBC Driver 18 for SQL Server** if it is missing
   (check with `Get-OdbcDriver -Name "*SQL Server*"`; download from Microsoft's site).
2. From the `backend/` folder:

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   copy .env.example .env      # then edit DB_CONN if your server/auth differs
   ```

3. Start the API:

   ```powershell
   uvicorn app.main:app --reload
   ```

4. Open http://localhost:8000/docs for the interactive API docs.
   Health check: http://localhost:8000/api/health

## Smoke test

With the API running, in a second terminal (venv active):

```powershell
pip install requests
python smoke_test.py
```

It prints PASS/FAIL for every endpoint and creates a "Smoke Test Co <timestamp>" company with sample rows.

The database must exist first: run `database/invoice_tracker.sql` once in SSMS.
