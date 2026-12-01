/* ============================================================
   Orbix: location keywords migration (non-destructive, run once)
   Keywords let the invoice import suggest a location by matching
   text found on the PDF (e.g. "Paide", "Pärnu tn 60").
   ============================================================ */
USE InvoiceTracker;
GO

IF OBJECT_ID('dbo.location_keywords') IS NULL
CREATE TABLE location_keywords (
    keyword_id  INT IDENTITY(1,1) PRIMARY KEY,
    location_id INT NOT NULL REFERENCES locations(location_id),
    keyword     NVARCHAR(60) NOT NULL,
    CONSTRAINT ck_location_keywords_len CHECK (LEN(LTRIM(RTRIM(keyword))) >= 2),
    UNIQUE (location_id, keyword)
);
GO

CREATE INDEX idx_location_keywords_location ON location_keywords (location_id);
GO

SELECT name FROM sys.tables WHERE name = 'location_keywords';
