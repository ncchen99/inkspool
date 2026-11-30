-- Phase 9 §8: NewebPay（藍新金流）MPG 2.0 as the primary payment provider.
-- payments: which provider, the provider order number (MerchantOrderNo, unique) and trade number.
-- Amounts of NewebPay payments are whole TWD in amount_cents with currency 'twd'.
ALTER TABLE payments ADD COLUMN provider TEXT NOT NULL DEFAULT 'stripe';
ALTER TABLE payments ADD COLUMN provider_order_no TEXT;
ALTER TABLE payments ADD COLUMN provider_trade_no TEXT;
CREATE UNIQUE INDEX idx_payments_provider_order ON payments(provider, provider_order_no);

-- NewebPay one-off payments can't be partially refunded through MPG, so overpayment (paid minus the
-- exact cost) and failed jobs are credited back as wallet balance. Guests hold that credit here until
-- they sign in, when it moves into the user's wallet.
ALTER TABLE owner_balances ADD COLUMN credit_micros INTEGER NOT NULL DEFAULT 0 CHECK (credit_micros >= 0);
