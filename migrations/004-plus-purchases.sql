BEGIN;

CREATE TABLE IF NOT EXISTS plus_purchase_orders (
  id UUID PRIMARY KEY,
  browser_token_hash TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK (mode IN ('test', 'live')),
  shop_id TEXT NOT NULL,
  amount_kop INTEGER NOT NULL CHECK (amount_kop > 0),
  access_days INTEGER NOT NULL CHECK (access_days > 0),
  return_url TEXT NOT NULL,
  receipt_vat_code SMALLINT NOT NULL CHECK (receipt_vat_code BETWEEN 1 AND 12),
  receipt_subject TEXT NOT NULL CHECK (receipt_subject IN ('service', 'intellectual_activity')),
  telegram_user_id BIGINT,
  payment_id TEXT UNIQUE,
  receipt_email TEXT,
  checkout_started_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  paid_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'canceled', 'refunded')),
  CHECK (payment_id IS NULL OR telegram_user_id IS NOT NULL),
  CHECK ((status IN ('succeeded', 'refunded')) = (paid_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS plus_purchase_user_paid_idx
  ON plus_purchase_orders (telegram_user_id, mode, paid_at, id) WHERE status = 'succeeded';

ALTER TABLE plus_purchase_orders ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS plus_purchase_refunds (
  id UUID PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES plus_purchase_orders (id),
  amount_kop INTEGER NOT NULL CHECK (amount_kop > 0)
);

CREATE INDEX IF NOT EXISTS plus_purchase_refunds_order_idx ON plus_purchase_refunds (order_id);
ALTER TABLE plus_purchase_refunds ENABLE ROW LEVEL SECURITY;

COMMIT;
