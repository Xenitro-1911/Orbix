"""FastAPI entry point: run with `uvicorn app.main:app --reload` from backend/."""
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app import db
from app.routers import auth_routes, imports, manage, reports

app = FastAPI(title="Invoice Tracker API")

# Allow the local frontend (and Swagger on :8000) to call the API
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://localhost:8000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health():
    """Check that the database answers."""
    db.query("SELECT 1 AS ok")
    return {"status": "ok"}


app.include_router(auth_routes.router)
app.include_router(reports.router)
app.include_router(manage.router)
app.include_router(imports.router)

# Serve the static landing page (Orbix/frontend) at "/". Mounted last so every
# /api/* route above is matched first; html=True serves index.html for folders.
FRONTEND_DIR = Path(__file__).resolve().parents[2] / "frontend"
app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
