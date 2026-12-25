-- ==============================================================================
-- IkedaDev Platform: Billing Service — Partial Payments, Payment Source & Booking Index
-- File: 20261208000001_partial_payments_and_booking_index.sql
-- Description:
--   100% additive, idempotent migration enabling:
--   - PARTIALLY_PAID status on invoices (split payments / deposits)
--   - Fast tenant-scoped lookup of invoices by booking_id
--   - Agnostic payment_source & reference metadata on payment_transactions
--   - Index supporting GET /v1/billing/summary period aggregations under RLS
-- ==============================================================================

-- 1. Expand invoices.status CHECK constraint to include PARTIALLY_PAID
DO $$
DECLARE
    constraint_name TEXT;
BEGIN
    FOR constraint_name IN
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'invoices'
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) ILIKE '%status%'
          AND pg_get_constraintdef(c.oid) ILIKE '%OPEN%'
    LOOP
        EXECUTE format('ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS %I', constraint_name);
    END LOOP;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'invoices'
          AND c.conname = 'chk_invoices_status'
    ) THEN
        ALTER TABLE public.invoices
            ADD CONSTRAINT chk_invoices_status
            CHECK (status IN (
                'DRAFT',
                'OPEN',
                'PARTIALLY_PAID',
                'PAID',
                'VOID',
                'UNCOLLECTIBLE',
                'REFUNDED',
                'PARTIALLY_REFUNDED'
            ));
    END IF;
END $$;

-- 2. Partial index for booking -> invoice lookup (zero cross-service HTTP)
CREATE INDEX IF NOT EXISTS idx_invoices_tenant_booking
    ON invoices (tenant_id, booking_id)
    WHERE booking_id IS NOT NULL AND deleted_at IS NULL;

-- 3. Agnostic payment_source & optional reference on payment_transactions
ALTER TABLE payment_transactions
    ADD COLUMN IF NOT EXISTS payment_source VARCHAR(32) NOT NULL DEFAULT 'GATEWAY';

ALTER TABLE payment_transactions
    ADD COLUMN IF NOT EXISTS reference VARCHAR(120) DEFAULT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'payment_transactions'
          AND c.conname = 'chk_payment_transactions_source'
    ) THEN
        ALTER TABLE public.payment_transactions
            ADD CONSTRAINT chk_payment_transactions_source
            CHECK (payment_source IN ('GATEWAY', 'MANUAL', 'VOUCHER', 'GIFTCARD', 'CREDIT'));
    END IF;
END $$;

-- Soft backfill for existing manual transactions
UPDATE payment_transactions
SET payment_source = 'MANUAL'
WHERE gateway_provider = 'MANUAL'
  AND payment_source = 'GATEWAY';

-- 4. Index for fast period-scoped financial summary aggregations
CREATE INDEX IF NOT EXISTS idx_payment_transactions_tenant_approved_processed
    ON payment_transactions (tenant_id, processed_at)
    WHERE status = 'APPROVED';
