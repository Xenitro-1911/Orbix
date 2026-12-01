"""Create the two Orbix accounts and link each to its company as owner.

Run from backend/ (venv active):  python seed_users.py

1. The public demo account: demo@orbix.app / orbix2026 -> 'Orbix Demo Café OÜ'
2. Your personal account: asks for email and password (password via getpass,
   never printed or stored in plain text) -> 'VaishnaviInvest OÜ'

Idempotent: an email that already exists is skipped (its password is never
changed); the owner link is added only if it is missing.
"""
import getpass
import sys

from app.auth import hash_password
from app.db import get_conn

DEMO_EMAIL = "demo@orbix.app"
DEMO_PASSWORD = "orbix2026"   # public demo credentials, shown on the login screen
DEMO_COMPANY = "Orbix Demo Café OÜ"
PERSONAL_NAME = "Vaibhav Bisht"
PERSONAL_COMPANY = "VaishnaviInvest OÜ"
MIN_PASSWORD = 8


def find_user(cursor, email):
    cursor.execute("SELECT user_id FROM users WHERE email = ?", (email,))
    row = cursor.fetchone()
    return row[0] if row else None


def create_user(cursor, email, password_hash, full_name, is_demo):
    cursor.execute(
        "SET NOCOUNT ON; INSERT INTO users (email, password_hash, full_name, is_demo) "
        "OUTPUT INSERTED.user_id VALUES (?, ?, ?, ?)",
        (email, password_hash, full_name, 1 if is_demo else 0),
    )
    return cursor.fetchone()[0]


def link_owner(cursor, user_id, company_name):
    """Add the owner link if missing. Returns a short status string."""
    cursor.execute("SELECT company_id FROM companies WHERE name = ?", (company_name,))
    row = cursor.fetchone()
    if row is None:
        return f"company '{company_name}' not found, no link made"
    company_id = row[0]
    # Explicit check (rowcount is unreliable after SET NOCOUNT ON on this connection)
    cursor.execute("SELECT role FROM user_companies WHERE user_id = ? AND company_id = ?",
                   (user_id, company_id))
    existing = cursor.fetchone()
    if existing:
        return f"already linked to '{company_name}' as {existing[0]}"
    cursor.execute(
        "INSERT INTO user_companies (user_id, company_id, role) VALUES (?, ?, 'owner')",
        (user_id, company_id),
    )
    return f"owner of '{company_name}'"


def ask_password():
    while True:
        first = getpass.getpass("Password for your account (hidden): ")
        if len(first) < MIN_PASSWORD:
            print(f"Use at least {MIN_PASSWORD} characters.")
            continue
        if len(first.encode("utf-8")) > 72:
            print("Use at most 72 bytes (bcrypt reads no further).")
            continue
        if getpass.getpass("Repeat the password: ") != first:
            print("The two entries differ. Try again.")
            continue
        return first


def seed(email, full_name, is_demo, company, get_password):
    email = email.strip().lower()
    with get_conn() as conn:
        cursor = conn.cursor()
        user_id = find_user(cursor, email)
        if user_id is not None:
            print(f"- {email}: already exists, skipped; {link_owner(cursor, user_id, company)}")
            return
    # Ask for the password only for a new account (outside any open transaction)
    password_hash = hash_password(get_password())
    with get_conn() as conn:
        cursor = conn.cursor()
        user_id = create_user(cursor, email, password_hash, full_name, is_demo)
        print(f"- {email}: created (user_id {user_id}); {link_owner(cursor, user_id, company)}")


def main():
    print("Seeding Orbix accounts")
    seed(DEMO_EMAIL, "Demo account", True, DEMO_COMPANY, lambda: DEMO_PASSWORD)

    email = input("Email for your personal account (blank to skip): ").strip()
    if not email:
        print("- personal account: skipped")
        return 0
    if "@" not in email or len(email) > 150:
        print("That does not look like an email address. Nothing created.")
        return 1
    seed(email, PERSONAL_NAME, False, PERSONAL_COMPANY, ask_password)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("\nCancelled. Nothing more was created.")
        sys.exit(1)
