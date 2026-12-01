/* ============================================================
   Invoice and Payment Tracking Database for Small Businesses
   SQL Server (T-SQL), run in SSMS. Run the whole file once.
   ============================================================ */

IF DB_ID('InvoiceTracker') IS NOT NULL
BEGIN
    ALTER DATABASE InvoiceTracker SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
    DROP DATABASE InvoiceTracker;
END
GO
CREATE DATABASE InvoiceTracker;
GO
USE InvoiceTracker;
GO

/* ---------- TABLES ---------- */

CREATE TABLE companies (
    company_id  INT IDENTITY(1,1) PRIMARY KEY,
    name        NVARCHAR(100) NOT NULL UNIQUE,
    reg_number  NVARCHAR(20),
    created_at  DATETIME2 NOT NULL DEFAULT SYSDATETIME()
);

CREATE TABLE locations (
    location_id INT IDENTITY(1,1) PRIMARY KEY,
    company_id  INT NOT NULL REFERENCES companies(company_id),
    name        NVARCHAR(100) NOT NULL,
    address     NVARCHAR(200),
    phone       NVARCHAR(30),
    is_active   BIT NOT NULL DEFAULT 1,
    UNIQUE (company_id, name)
);

CREATE TABLE suppliers (
    supplier_id        INT IDENTITY(1,1) PRIMARY KEY,
    company_id         INT NOT NULL REFERENCES companies(company_id),
    name               NVARCHAR(100) NOT NULL,
    email              NVARCHAR(100),
    payment_terms_days INT NOT NULL DEFAULT 14 CHECK (payment_terms_days >= 0),
    UNIQUE (company_id, name)
);

CREATE TABLE categories (
    category_id INT IDENTITY(1,1) PRIMARY KEY,
    company_id  INT NOT NULL REFERENCES companies(company_id),
    name        NVARCHAR(50) NOT NULL,
    UNIQUE (company_id, name)
);

CREATE TABLE invoices (
    invoice_id  INT IDENTITY(1,1) PRIMARY KEY,
    supplier_id INT NOT NULL REFERENCES suppliers(supplier_id),
    location_id INT NOT NULL REFERENCES locations(location_id),
    category_id INT NOT NULL REFERENCES categories(category_id),
    invoice_no  NVARCHAR(50) NOT NULL,
    issue_date  DATE NOT NULL,
    due_date    DATE NULL,   -- filled by trigger from supplier payment terms if left empty
    amount      DECIMAL(12,2) NOT NULL CHECK (amount > 0),
    status      NVARCHAR(10) NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','paid')),
    UNIQUE (supplier_id, invoice_no),
    CHECK (due_date >= issue_date)
);

CREATE TABLE payments (
    payment_id  INT IDENTITY(1,1) PRIMARY KEY,
    invoice_id  INT NOT NULL REFERENCES invoices(invoice_id),
    paid_date   DATE NOT NULL DEFAULT CAST(GETDATE() AS DATE),
    amount      DECIMAL(12,2) NOT NULL CHECK (amount > 0),
    method      NVARCHAR(30) NOT NULL DEFAULT 'bank transfer'
);

CREATE INDEX idx_invoices_status_due ON invoices (status, due_date);
CREATE INDEX idx_invoices_supplier   ON invoices (supplier_id);
GO

/* ---------- TRIGGER: set due date from supplier terms ---------- */

CREATE TRIGGER trg_set_due_date ON invoices
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE i
    SET due_date = DATEADD(DAY, s.payment_terms_days, i.issue_date)
    FROM invoices i
    JOIN inserted ins ON ins.invoice_id = i.invoice_id
    JOIN suppliers s  ON s.supplier_id = i.supplier_id
    WHERE i.due_date IS NULL;
END
GO

/* ---------- VIEWS (overdue is calculated, never stored) ---------- */

CREATE VIEW invoices_due_soon AS
SELECT i.invoice_id, s.name AS supplier, l.name AS location, i.invoice_no,
       i.amount, i.due_date,
       DATEDIFF(DAY, CAST(GETDATE() AS DATE), i.due_date) AS days_left
FROM invoices i
JOIN suppliers s ON s.supplier_id = i.supplier_id
JOIN locations l ON l.location_id = i.location_id
WHERE i.status = 'unpaid'
  AND i.due_date BETWEEN CAST(GETDATE() AS DATE)
                     AND DATEADD(DAY, 2, CAST(GETDATE() AS DATE));
GO

CREATE VIEW invoices_overdue AS
SELECT i.invoice_id, s.name AS supplier, l.name AS location, i.invoice_no,
       i.amount, i.due_date,
       DATEDIFF(DAY, i.due_date, CAST(GETDATE() AS DATE)) AS days_overdue
FROM invoices i
JOIN suppliers s ON s.supplier_id = i.supplier_id
JOIN locations l ON l.location_id = i.location_id
WHERE i.status = 'unpaid'
  AND i.due_date < CAST(GETDATE() AS DATE);
GO

CREATE VIEW spend_per_supplier AS
SELECT s.name AS supplier, COUNT(*) AS invoice_count, SUM(i.amount) AS total_spend
FROM invoices i
JOIN suppliers s ON s.supplier_id = i.supplier_id
GROUP BY s.name;
GO

CREATE VIEW spend_per_category AS
SELECT c.name AS category, COUNT(*) AS invoice_count, SUM(i.amount) AS total_spend
FROM invoices i
JOIN categories c ON c.category_id = i.category_id
GROUP BY c.name;
GO

/* ---------- PROCEDURE: mark an invoice paid (one transaction) ---------- */

CREATE PROCEDURE mark_paid
    @invoice_id INT,
    @method     NVARCHAR(30) = 'bank transfer'
AS
BEGIN
    SET NOCOUNT ON;
    BEGIN TRY
        BEGIN TRANSACTION;

        DECLARE @amount DECIMAL(12,2);

        UPDATE invoices
        SET status = 'paid', @amount = amount
        WHERE invoice_id = @invoice_id AND status = 'unpaid';

        IF @@ROWCOUNT = 0
            THROW 50001, 'Invoice not found or already paid.', 1;

        INSERT INTO payments (invoice_id, amount, method)
        VALUES (@invoice_id, @amount, @method);

        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END
GO

/* ---------- SAMPLE DATA (fictional suppliers and amounts) ---------- */

INSERT INTO companies (name, reg_number) VALUES (N'VaishnaviInvest OÜ', '16886052');

INSERT INTO locations (company_id, name) VALUES (1, N'Paide'), (1, N'Kose');

INSERT INTO suppliers (company_id, name, email, payment_terms_days) VALUES
(1, N'Metro Food Wholesale', 'billing@metrofood.example', 14),
(1, N'Fresh Produce Co',     'accounts@freshproduce.example', 7),
(1, N'Nordic Packaging',     'invoices@nordicpack.example', 30),
(1, N'City Utilities',       'billing@cityutilities.example', 14),
(1, N'Beverage Depot',       'sales@bevdepot.example', 14);

INSERT INTO categories (company_id, name) VALUES
(1, N'Food'), (1, N'Packaging'), (1, N'Utilities'), (1, N'Beverages');

-- due_date left out on purpose: the trigger fills it from supplier terms
INSERT INTO invoices (supplier_id, location_id, category_id, invoice_no, issue_date, amount) VALUES
(1, 1, 1, 'INV-1001', DATEADD(DAY, -20, CAST(GETDATE() AS DATE)),  842.50),  -- overdue
(2, 2, 1, 'INV-1002', DATEADD(DAY,  -9, CAST(GETDATE() AS DATE)),  310.00),  -- overdue
(3, 1, 2, 'NP-221',   DATEADD(DAY, -29, CAST(GETDATE() AS DATE)),  560.00),  -- due tomorrow
(4, 1, 3, 'CU-7781',  DATEADD(DAY, -13, CAST(GETDATE() AS DATE)),  420.75),  -- due tomorrow
(5, 2, 4, 'BD-310',   DATEADD(DAY,  -5, CAST(GETDATE() AS DATE)),  975.00),  -- due later
(1, 2, 1, 'INV-1000', DATEADD(DAY, -50, CAST(GETDATE() AS DATE)),  790.00),  -- will be paid
(2, 1, 1, 'INV-0990', DATEADD(DAY, -40, CAST(GETDATE() AS DATE)),  295.40);  -- will be paid

EXEC mark_paid @invoice_id = 6;
EXEC mark_paid @invoice_id = 7, @method = 'cash';
GO

/* ============================================================
   QUERIES FOR THE PROOF OF CONCEPT (run one at a time)
   ============================================================ */

-- Q1: invoices due in the next 2 days
SELECT * FROM invoices_due_soon ORDER BY due_date;

-- Q2: overdue invoices, worst first
SELECT * FROM invoices_overdue ORDER BY days_overdue DESC;

-- Q3: month-over-month spend with LAG
WITH monthly AS (
    SELECT DATEFROMPARTS(YEAR(issue_date), MONTH(issue_date), 1) AS month_start,
           SUM(amount) AS total
    FROM invoices
    GROUP BY DATEFROMPARTS(YEAR(issue_date), MONTH(issue_date), 1)
)
SELECT month_start, total,
       LAG(total) OVER (ORDER BY month_start)         AS previous_month,
       total - LAG(total) OVER (ORDER BY month_start) AS change
FROM monthly
ORDER BY month_start;

-- Q4: mark an invoice as paid (creates a payment row in one transaction)
EXEC mark_paid @invoice_id = 2;
SELECT * FROM invoices WHERE invoice_id = 2;
SELECT * FROM payments;

-- Bonus: spend reports
SELECT * FROM spend_per_supplier ORDER BY total_spend DESC;
SELECT * FROM spend_per_category ORDER BY total_spend DESC;
