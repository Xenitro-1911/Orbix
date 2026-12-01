/* ============================================================
   Orbix: invoice import + supplier details migration
   Non-destructive. Run once in SSMS against InvoiceTracker.
   ============================================================ */
USE InvoiceTracker;
GO

/* 1) Supplier registration number and bank details */
IF COL_LENGTH('dbo.suppliers', 'reg_number') IS NULL
    ALTER TABLE suppliers ADD reg_number NVARCHAR(30) NULL;
IF COL_LENGTH('dbo.suppliers', 'iban') IS NULL
    ALTER TABLE suppliers ADD iban NVARCHAR(40) NULL;
GO

/* 2) Where an invoice came from */
IF COL_LENGTH('dbo.invoices', 'source') IS NULL
    ALTER TABLE invoices ADD source NVARCHAR(10) NOT NULL
        CONSTRAINT df_invoices_source DEFAULT 'manual'
        CONSTRAINT ck_invoices_source CHECK (source IN ('manual','import'));
GO

/* 3) Per-supplier extraction templates */
IF OBJECT_ID('dbo.supplier_templates') IS NULL
CREATE TABLE supplier_templates (
    template_id INT IDENTITY(1,1) PRIMARY KEY,
    supplier_id INT NOT NULL REFERENCES suppliers(supplier_id),
    name        NVARCHAR(100) NOT NULL,
    is_active   BIT NOT NULL DEFAULT 1,
    created_by  INT NULL REFERENCES users(user_id),
    created_at  DATETIME2 NOT NULL DEFAULT SYSDATETIME()
);
GO

/* 4) One row per field the template knows how to find */
IF OBJECT_ID('dbo.template_fields') IS NULL
CREATE TABLE template_fields (
    field_id    INT IDENTITY(1,1) PRIMARY KEY,
    template_id INT NOT NULL REFERENCES supplier_templates(template_id),
    field_name  NVARCHAR(20) NOT NULL
                CHECK (field_name IN ('invoice_no','issue_date','due_date','amount','reg_number','iban')),
    anchor_text NVARCHAR(100) NULL,   -- label text next to the value, e.g. 'Arve nr'
    direction   NVARCHAR(10)  NOT NULL DEFAULT 'right'
                CHECK (direction IN ('right','below')),
    page        INT NOT NULL DEFAULT 1,
    bbox_x0     FLOAT NULL, bbox_y0 FLOAT NULL,   -- fallback region in PDF points
    bbox_x1     FLOAT NULL, bbox_y1 FLOAT NULL,
    UNIQUE (template_id, field_name)
);
GO

/* 5) Import log: every extraction, who confirmed it, which invoice it created */
IF OBJECT_ID('dbo.invoice_imports') IS NULL
CREATE TABLE invoice_imports (
    import_id      INT IDENTITY(1,1) PRIMARY KEY,
    company_id     INT NOT NULL REFERENCES companies(company_id),
    supplier_id    INT NOT NULL REFERENCES suppliers(supplier_id),
    template_id    INT NULL REFERENCES supplier_templates(template_id),
    user_id        INT NOT NULL REFERENCES users(user_id),
    file_name      NVARCHAR(200) NOT NULL,
    status         NVARCHAR(10) NOT NULL DEFAULT 'extracted'
                   CHECK (status IN ('extracted','confirmed','rejected')),
    extracted_json NVARCHAR(MAX) NULL,   -- words + detected fields (no PDF file is stored)
    confirmed_json NVARCHAR(MAX) NULL,   -- what the user finally saved
    invoice_id     INT NULL REFERENCES invoices(invoice_id),
    created_at     DATETIME2 NOT NULL DEFAULT SYSDATETIME()
);
GO

CREATE INDEX idx_imports_company ON invoice_imports (company_id, created_at);
GO

SELECT name FROM sys.tables ORDER BY name;
SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'suppliers';
