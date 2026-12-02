import { timingSafeEqual } from "../security/crypto";

/**
 * NewebPay（藍新金流）MPG 2.0 with the standard Web Crypto API (Cloudflare Workers compatible).
 *
 *   TradeInfo = hex(AES-256-CBC(PKCS7, key = HashKey (32 bytes), iv = HashIV (16 bytes), urlencoded params))
 *   TradeSha  = UPPER(SHA-256("HashKey=<HashKey>&<TradeInfo>&HashIV=<HashIV>"))
 *
 * Checkout is a browser form POST (MerchantID, TradeInfo, TradeSha, Version) to the MPG gateway.
 * NotifyURL (server to server) and ReturnURL (browser) carry Status, MerchantID, TradeInfo, TradeSha;
 * TradeSha is verified (constant time) BEFORE TradeInfo is decrypted.
 */

export const NEWEBPAY_GATEWAY = {
  sandbox: "https://ccore.newebpay.com/MPG/mpg_gateway",
  production: "https://core.newebpay.com/MPG/mpg_gateway",
} as const;
export type NewebpayEnv = keyof typeof NEWEBPAY_GATEWAY;

export interface NewebpayKeys {
  merchantId: string;
  hashKey: string;
  hashIv: string;
}

/** Local-only keys for INKSPOOL_MOCK_EXTERNAL=1 (32 / 16 chars, like real ones). Never used in production. */
export const MOCK_NEWEBPAY_KEYS: NewebpayKeys = { merchantId: "MS_MOCK_INKSPOOL", hashKey: "inkspoolmockhashkey0123456789abc", hashIv: "inkspoolmockiv00" };

const enc = new TextEncoder();

function hex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

function fromHex(h: string): Uint8Array {
  if (!/^(?:[0-9a-fA-F]{2})+$/.test(h)) throw new Error("bad hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function aesKey(keys: NewebpayKeys): Promise<CryptoKey> {
  const raw = enc.encode(keys.hashKey);
  if (raw.length !== 32 || enc.encode(keys.hashIv).length !== 16) throw new Error("NewebPay HashKey must be 32 bytes and HashIV 16 bytes");
  return crypto.subtle.importKey("raw", raw, { name: "AES-CBC" }, false, ["encrypt", "decrypt"]);
}

/**
 * NewebPay's reference code pads to a 32-byte block (PKCS7-style, pad value 1–32) and encrypts with
 * OPENSSL_ZERO_PADDING. Web Crypto always adds standard 16-byte PKCS7, so:
 *  - encrypt: pad to 32 ourselves, encrypt, then drop Web Crypto's trailing all-padding block;
 *  - decrypt: append a synthesized valid PKCS7 block (one-block CBC encryption of empty input with
 *    iv = last ciphertext block), decrypt, then strip NewebPay's own padding.
 */
export function pad32(data: Uint8Array): Uint8Array {
  const pad = 32 - (data.length % 32);
  const out = new Uint8Array(data.length + pad);
  out.set(data);
  out.fill(pad, data.length);
  return out;
}

export function unpad32(data: Uint8Array): Uint8Array {
  const pad = data[data.length - 1] ?? 0;
  if (pad < 1 || pad > 32 || pad > data.length) return data;
  for (let i = data.length - pad; i < data.length; i++) if (data[i] !== pad) return data;
  return data.subarray(0, data.length - pad);
}

export async function encryptTradeInfo(plain: string, keys: NewebpayKeys): Promise<string> {
  const key = await aesKey(keys);
  const padded = pad32(enc.encode(plain));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: enc.encode(keys.hashIv) }, key, padded));
  return hex(ct.subarray(0, padded.length)); // drop Web Crypto's extra PKCS7 block
}

export async function decryptTradeInfo(cipherHex: string, keys: NewebpayKeys): Promise<string> {
  const key = await aesKey(keys);
  const ct = fromHex(cipherHex);
  if (ct.length === 0 || ct.length % 16 !== 0) throw new Error("bad ciphertext length");
  const lastBlock = ct.subarray(ct.length - 16);
  const padBlock = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: lastBlock }, key, new Uint8Array(0))).subarray(0, 16);
  const full = new Uint8Array(ct.length + 16);
  full.set(ct);
  full.set(padBlock, ct.length);
  const pt = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: enc.encode(keys.hashIv) }, key, full));
  return new TextDecoder().decode(unpad32(pt));
}

export async function tradeSha(tradeInfo: string, keys: NewebpayKeys): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(`HashKey=${keys.hashKey}&${tradeInfo}&HashIV=${keys.hashIv}`));
  return hex(new Uint8Array(digest)).toUpperCase();
}

export interface MpgOrder {
  merchantOrderNo: string;
  /** whole New Taiwan dollars */
  amountTwd: number;
  itemDesc: string;
  email?: string | null;
  notifyUrl: string;
  returnUrl: string;
  clientBackUrl: string;
  /** seconds the payment page stays valid (60–900) */
  tradeLimit?: number;
  /** which MPG payment methods to offer; only methods enabled on the merchant's store (default: card only) */
  methods?: Partial<NewebpayMethods>;
  timestamp?: number;
}

/** MPG payment methods. Sending a flag the store hasn't enabled makes NewebPay reject the checkout. */
export interface NewebpayMethods {
  credit: boolean;
  applePay: boolean;
  googlePay: boolean;
  samsungPay: boolean;
  taiwanPay: boolean;
  linePay: boolean;
  atm: boolean;
}
export const DEFAULT_NEWEBPAY_METHODS: NewebpayMethods = { credit: true, applePay: false, googlePay: false, samsungPay: false, taiwanPay: false, linePay: false, atm: false };

/** Badge names for the methods that are on (Studio shows these instead of a hard-coded list). */
export function methodLabels(m: NewebpayMethods): string[] {
  const out: string[] = [];
  if (m.credit) out.push("card");
  if (m.applePay) out.push("Apple Pay");
  if (m.googlePay) out.push("Google Pay");
  if (m.samsungPay) out.push("Samsung Pay");
  if (m.taiwanPay) out.push("台灣 Pay");
  if (m.linePay) out.push("LINE Pay");
  if (m.atm) out.push("atm");
  return out;
}

/** MPG 2.0 TradeInfo parameters. Only enabled methods are sent as "1"; CVS and BARCODE stay off. */
export function mpgParams(order: MpgOrder, keys: NewebpayKeys): URLSearchParams {
  if (!Number.isInteger(order.amountTwd) || order.amountTwd <= 0) throw new Error("amount must be a positive integer TWD");
  if (!/^[A-Za-z0-9_]{1,30}$/.test(order.merchantOrderNo)) throw new Error("MerchantOrderNo must be ≤ 30 letters, digits or _");
  const m: NewebpayMethods = { ...DEFAULT_NEWEBPAY_METHODS, ...order.methods };
  if (!Object.values(m).some(Boolean)) throw new Error("at least one NewebPay payment method must be enabled");
  const flag = (on: boolean) => (on ? "1" : "0");
  const p = new URLSearchParams({
    MerchantID: keys.merchantId,
    RespondType: "JSON",
    TimeStamp: String(order.timestamp ?? Math.floor(Date.now() / 1000)),
    Version: "2.0",
    LangType: "zh-tw",
    MerchantOrderNo: order.merchantOrderNo,
    Amt: String(order.amountTwd),
    ItemDesc: order.itemDesc.slice(0, 50),
    TradeLimit: String(Math.min(900, Math.max(60, order.tradeLimit ?? 900))),
    NotifyURL: order.notifyUrl,
    ReturnURL: order.returnUrl,
    ClientBackURL: order.clientBackUrl,
    LoginType: "0",
    CREDIT: flag(m.credit),
    APPLEPAY: flag(m.applePay),
    ANDROIDPAY: flag(m.googlePay),
    SAMSUNGPAY: flag(m.samsungPay),
    TAIWANPAY: flag(m.taiwanPay),
    LINEPAY: flag(m.linePay),
    VACC: flag(m.atm),
    CVS: "0",
    BARCODE: "0",
  });
  if (order.email) p.set("Email", order.email);
  return p;
}

export interface MpgForm {
  action: string;
  fields: { MerchantID: string; TradeInfo: string; TradeSha: string; Version: string };
}

export async function buildMpgForm(order: MpgOrder, keys: NewebpayKeys, gatewayUrl: string): Promise<MpgForm> {
  const tradeInfo = await encryptTradeInfo(mpgParams(order, keys).toString(), keys);
  return { action: gatewayUrl, fields: { MerchantID: keys.merchantId, TradeInfo: tradeInfo, TradeSha: await tradeSha(tradeInfo, keys), Version: "2.0" } };
}

export interface NewebpayResult {
  MerchantID: string;
  Amt: number;
  TradeNo: string;
  MerchantOrderNo: string;
  PaymentType?: string;
  PayTime?: string;
}

export type NotifyCheck =
  | { ok: true; status: string; message: string; result: NewebpayResult }
  | { ok: false; reason: "missing" | "bad_signature" | "bad_payload" | "merchant_mismatch" };

/** Verify TradeSha (constant time) BEFORE decrypting, then parse the JSON result. */
export async function verifyNotify(form: { MerchantID?: string | null; TradeInfo?: string | null; TradeSha?: string | null }, keys: NewebpayKeys): Promise<NotifyCheck> {
  const info = form.TradeInfo ?? "";
  const sha = (form.TradeSha ?? "").toUpperCase();
  if (!info || !sha) return { ok: false, reason: "missing" };
  if (!/^[0-9a-fA-F]+$/.test(info) || info.length > 64_000) return { ok: false, reason: "bad_payload" };
  if (!timingSafeEqual(sha, await tradeSha(info, keys))) return { ok: false, reason: "bad_signature" };
  let body: { Status?: string; Message?: string; Result?: Record<string, unknown> | string };
  let r: Record<string, unknown>;
  try {
    body = JSON.parse(await decryptTradeInfo(info, keys));
    r = typeof body.Result === "string" ? (JSON.parse(body.Result) as Record<string, unknown>) : (body.Result ?? {});
  } catch {
    return { ok: false, reason: "bad_payload" };
  }
  const result: NewebpayResult = {
    MerchantID: String(r.MerchantID ?? ""),
    Amt: Number(r.Amt),
    TradeNo: String(r.TradeNo ?? ""),
    MerchantOrderNo: String(r.MerchantOrderNo ?? ""),
    PaymentType: r.PaymentType != null ? String(r.PaymentType) : undefined,
    PayTime: r.PayTime != null ? String(r.PayTime) : undefined,
  };
  if (result.MerchantID !== keys.merchantId || (form.MerchantID && form.MerchantID !== keys.merchantId)) return { ok: false, reason: "merchant_mismatch" };
  return { ok: true, status: String(body.Status ?? ""), message: String(body.Message ?? ""), result };
}

/** Build the notify payload NewebPay would send (used by the mock checkout and tests). */
export async function signNotify(payload: { Status: string; Message?: string; Result: NewebpayResult }, keys: NewebpayKeys): Promise<{ Status: string; MerchantID: string; Version: string; TradeInfo: string; TradeSha: string }> {
  const info = await encryptTradeInfo(JSON.stringify({ Status: payload.Status, Message: payload.Message ?? "", Result: payload.Result }), keys);
  return { Status: payload.Status, MerchantID: keys.merchantId, Version: "2.0", TradeInfo: info, TradeSha: await tradeSha(info, keys) };
}

/** USD micro-dollars → whole TWD, rounded up (never undercharge the cap). */
export function microsToTwdCeil(micros: number, usdTwdRate: number): number {
  return Math.ceil(Math.round((micros / 1_000_000) * usdTwdRate * 100) / 100);
}

/** Whole TWD → USD micro-dollars at the configured rate (wallet credits). */
export function twdToMicros(twd: number, usdTwdRate: number): number {
  return Math.round((twd / usdTwdRate) * 1_000_000);
}
