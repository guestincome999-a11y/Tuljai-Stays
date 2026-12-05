-- Human-readable reference number (shown as #110001, #110002, ...)
CREATE SEQUENCE IF NOT EXISTS payment_reference_seq START 110001;

ALTER TABLE "payment_intents" ADD COLUMN "reference_number" TEXT;

WITH ordered AS (
  SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM "payment_intents"
)
UPDATE "payment_intents" pi
SET "reference_number" = (110000 + ordered.n)::text
FROM ordered
WHERE ordered.id = pi.id;

SELECT setval('payment_reference_seq', 110000 + (SELECT COUNT(*) FROM "payment_intents"), true);

ALTER TABLE "payment_intents"
  ALTER COLUMN "reference_number" SET DEFAULT ((nextval('payment_reference_seq'::regclass))::text),
  ALTER COLUMN "reference_number" SET NOT NULL;

CREATE UNIQUE INDEX "payment_intents_reference_number_key" ON "payment_intents"("reference_number");