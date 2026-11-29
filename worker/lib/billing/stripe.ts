import { hmacHex, randomId, timingSafeEqual } from "../security/crypto";

export interface CheckoutRequest {
  paymentId: string;
  amountCents: number;
  productName: string;
  description: string;
  successUrl: string;
  cancelUrl: string;
  customerEmail?: string | null;
  metadata: Record<string, string>;
}

export interface CheckoutSession {
  id: string;
  url: string;
}

export interface PaymentGateway {
  readonly name: "stripe" | "mock";
  createCheckout(req: CheckoutRequest): Promise<CheckoutSession>;
  refund(paymentIntentId: string, amountCents: number, idempotencyKey: string): Promise<{ id: string }>;
}

/** Stripe form encoding with bracketed nested keys. */
export function formEncode(obj: Record<string, unknown>, prefix = ""): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => (typeof item === "object" ? out.push(...formEncode(item as Record<string, unknown>, `${key}[${i}]`)) : out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(item))}`)));
    else if (typeof v === "object") out.push(...formEncode(v as Record<string, unknown>, key));
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out;
}

export class StripeGateway implements PaymentGateway {
  readonly name = "stripe" as const;
  constructor(private readonly secretKey: string, private readonly fetchImpl: typeof fetch = (i, init) => fetch(i, init)) {}

  private async post<T>(path: string, params: Record<string, unknown>, idempotencyKey: string): Promise<T> {
    const res = await this.fetchImpl(`https://api.stripe.com/v1${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": idempotencyKey,
      },
      body: formEncode(params).join("&"),
    });
    const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!res.ok) throw new Error(`Stripe ${path} failed (${res.status}): ${body.error?.message?.slice(0, 200) ?? ""}`);
    return body;
  }

  async createCheckout(req: CheckoutRequest): Promise<CheckoutSession> {
    const s = await this.post<{ id: string; url: string }>(
      "/checkout/sessions",
      {
        mode: "payment",
        success_url: req.successUrl,
        cancel_url: req.cancelUrl,
        client_reference_id: req.paymentId,
        customer_email: req.customerEmail ?? undefined,
        expires_at: Math.floor(Date.now() / 1000) + 30 * 60 + 60,
        line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: req.amountCents, product_data: { name: req.productName, description: req.description } } }],
        metadata: req.metadata,
        payment_intent_data: { metadata: req.metadata, description: req.description },
      },
      `checkout:${req.paymentId}`,
    );
    if (!s.url?.startsWith("https://checkout.stripe.com/")) throw new Error("Stripe returned an unexpected checkout URL");
    return { id: s.id, url: s.url };
  }

  async refund(paymentIntentId: string, amountCents: number, idempotencyKey: string) {
    return this.post<{ id: string }>("/refunds", { payment_intent: paymentIntentId, amount: amountCents, reason: "requested_by_customer" }, idempotencyKey);
  }
}

/** Mock gateway: checkout happens on a local page that posts a correctly signed webhook. */
export class MockStripeGateway implements PaymentGateway {
  readonly name = "mock" as const;
  constructor(private readonly appUrl: URL) {}
  async createCheckout(_req: CheckoutRequest): Promise<CheckoutSession> {
    const id = `cs_mock_${randomId("", 16)}`;
    return { id, url: new URL(`/dev/checkout/${id}`, this.appUrl).toString() };
  }
  async refund(_pi: string, _amount: number, idempotencyKey: string) {
    return { id: `re_mock_${idempotencyKey.replace(/[^a-z0-9]/gi, "").slice(-16)}` };
  }
}

export type SignatureCheck = { ok: true; timestamp: number } | { ok: false; reason: string };

/**
 * Verify a `Stripe-Signature` header: `t=<unix>,v1=<hex>[,v1=<hex>]` over `${t}.${rawBody}` with the
 * endpoint secret, constant-time compare, 5-minute tolerance (replay protection).
 */
export async function verifyStripeSignature(rawBody: string, header: string | null | undefined, secret: string, nowMs = Date.now(), toleranceS = 300): Promise<SignatureCheck> {
  if (!header) return { ok: false, reason: "missing signature" };
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2).map((x) => x?.trim());
    if (k === "t" && v && /^\d+$/.test(v)) t = Number(v);
    else if (k === "v1" && v && /^[0-9a-f]{64}$/.test(v)) v1.push(v);
  }
  if (t == null || v1.length === 0) return { ok: false, reason: "malformed signature" };
  if (Math.abs(nowMs / 1000 - t) > toleranceS) return { ok: false, reason: "timestamp outside tolerance" };
  const expected = await hmacHex(secret, `${t}.${rawBody}`);
  return v1.some((s) => timingSafeEqual(s, expected)) ? { ok: true, timestamp: t } : { ok: false, reason: "signature mismatch" };
}

export async function signStripePayload(rawBody: string, secret: string, nowMs = Date.now()): Promise<string> {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${await hmacHex(secret, `${t}.${rawBody}`)}`;
}
