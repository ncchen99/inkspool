import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { config, type Env } from "../../worker/env";
import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import {
  MOCK_NEWEBPAY_KEYS as K, buildMpgForm, methodLabels, decryptTradeInfo, encryptTradeInfo, microsToTwdCeil, mpgParams, pad32, signNotify, tradeSha, twdToMicros, unpad32, verifyNotify,
} from "../../worker/lib/billing/newebpay";

/** NewebPay's PHP reference: http_build_query → addpadding(32) → AES-256-CBC with OPENSSL_ZERO_PADDING → bin2hex. */
function opensslEncrypt(plain: string) {
  const c = createCipheriv("aes-256-cbc", Buffer.from(K.hashKey), Buffer.from(K.hashIv));
  c.setAutoPadding(false);
  return Buffer.concat([c.update(Buffer.from(pad32(new TextEncoder().encode(plain)))), c.final()]).toString("hex");
}
function opensslDecrypt(hex: string) {
  const d = createDecipheriv("aes-256-cbc", Buffer.from(K.hashKey), Buffer.from(K.hashIv));
  d.setAutoPadding(false);
  return new TextDecoder().decode(unpad32(new Uint8Array(Buffer.concat([d.update(Buffer.from(hex, "hex")), d.final()]))));
}

describe("NewebPay MPG crypto (byte-compatible with the PHP reference)", () => {
  it("encrypts exactly like OpenSSL with 32-byte padding, for every pad length 1..32", async () => {
    for (let len = 0; len < 70; len++) {
      const plain = "A".repeat(len) + "&Amt=30";
      expect(await encryptTradeInfo(plain, K)).toBe(opensslEncrypt(plain));
      expect(await decryptTradeInfo(opensslEncrypt(plain), K)).toBe(plain); // pad values > 16 included
      expect(opensslDecrypt(await encryptTradeInfo(plain, K))).toBe(plain);
    }
  });
  it("TradeSha is the uppercase SHA-256 of HashKey=…&TradeInfo&HashIV=…", async () => {
    const info = await encryptTradeInfo("MerchantID=X&Amt=100", K);
    const expected = createHash("sha256").update(`HashKey=${K.hashKey}&${info}&HashIV=${K.hashIv}`).digest("hex").toUpperCase();
    expect(await tradeSha(info, K)).toBe(expected);
  });
  it("builds MPG params with the agreed payment methods (no CVS / barcode)", () => {
    const p = mpgParams({ merchantOrderNo: "pay_abc123", amountTwd: 300, itemDesc: "墨軸錢包儲值 NT$300", notifyUrl: "https://inkspool.app/api/webhooks/newebpay", returnUrl: "https://inkspool.app/api/billing/newebpay/return", clientBackUrl: "https://inkspool.app/wallet", timestamp: 1 }, K);
    expect(Object.fromEntries(p)).toMatchObject({ Version: "2.0", RespondType: "JSON", Amt: "300", CREDIT: "1", APPLEPAY: "0", ANDROIDPAY: "0", SAMSUNGPAY: "0", TAIWANPAY: "0", LINEPAY: "0", VACC: "0", CVS: "0", BARCODE: "0" });
    expect(() => mpgParams({ merchantOrderNo: "bad-no!", amountTwd: 30, itemDesc: "", notifyUrl: "", returnUrl: "", clientBackUrl: "" }, K)).toThrow();
    expect(() => mpgParams({ merchantOrderNo: "ok", amountTwd: 30.5, itemDesc: "", notifyUrl: "", returnUrl: "", clientBackUrl: "" }, K)).toThrow();
  });
  it("the checkout form round-trips: TradeSha verifies and TradeInfo decrypts to the order", async () => {
    const form = await buildMpgForm({ merchantOrderNo: "pay_x1", amountTwd: 30, itemDesc: "x", notifyUrl: "n", returnUrl: "r", clientBackUrl: "c" }, K, "https://ccore.newebpay.com/MPG/mpg_gateway");
    expect(form.fields.TradeSha).toBe(await tradeSha(form.fields.TradeInfo, K));
    expect(new URLSearchParams(await decryptTradeInfo(form.fields.TradeInfo, K)).get("Amt")).toBe("30");
  });
  it("verifies notifies and rejects tampering before decryption", async () => {
    const good = await signNotify({ Status: "SUCCESS", Result: { MerchantID: K.merchantId, Amt: 100, TradeNo: "T1", MerchantOrderNo: "pay_x" } }, K);
    const ok = await verifyNotify(good, K);
    expect(ok.ok && ok.status === "SUCCESS" && ok.result.Amt === 100 && ok.result.MerchantOrderNo === "pay_x").toBe(true);
    // flip one hex digit of TradeInfo → signature fails
    const tampered = { ...good, TradeInfo: (good.TradeInfo[0] === "a" ? "b" : "a") + good.TradeInfo.slice(1) };
    expect(await verifyNotify(tampered, K)).toEqual({ ok: false, reason: "bad_signature" });
    expect(await verifyNotify({ ...good, TradeSha: "" }, K)).toEqual({ ok: false, reason: "missing" });
    // signed with other keys (another merchant) → signature fails under ours
    const other = await signNotify({ Status: "SUCCESS", Result: { MerchantID: "OTHER", Amt: 100, TradeNo: "T", MerchantOrderNo: "p" } }, { merchantId: "OTHER", hashKey: "x".repeat(32), hashIv: "y".repeat(16) });
    expect(await verifyNotify(other, K)).toEqual({ ok: false, reason: "bad_signature" });
    // validly signed by us but for another MerchantID → rejected
    const wrongMerchant = await signNotify({ Status: "SUCCESS", Result: { MerchantID: "SOMEONE_ELSE", Amt: 100, TradeNo: "T", MerchantOrderNo: "p" } }, K);
    expect(await verifyNotify(wrongMerchant, K)).toEqual({ ok: false, reason: "merchant_mismatch" });
  });
  it("converts USD micros to whole TWD (rounding up) and back", () => {
    expect(microsToTwdCeil(1_000_000, 32)).toBe(32);
    expect(microsToTwdCeil(1_010_000, 32)).toBe(33); // 32.32 → 33
    expect(microsToTwdCeil(312_500, 32)).toBe(10); // exactly 10.00
    expect(twdToMicros(100, 32)).toBe(3_125_000);
  });
});

describe("payment methods follow the approved store", () => {
  const order = { merchantOrderNo: "pay_m1", amountTwd: 300, itemDesc: "x", notifyUrl: "https://inkspool.app/api/webhooks/newebpay", returnUrl: "https://inkspool.app/api/billing/newebpay/return", clientBackUrl: "https://inkspool.app/wallet", timestamp: 1 };
  it("defaults to card only: no unenabled method flag is ever sent", () => {
    const p = mpgParams(order, K);
    expect(p.get("CREDIT")).toBe("1");
    for (const f of ["APPLEPAY", "ANDROIDPAY", "SAMSUNGPAY", "TAIWANPAY", "LINEPAY", "VACC", "CVS", "BARCODE"]) expect(p.get(f), f).toBe("0");
  });
  it("the live wrangler.jsonc flags produce exactly the approved MPG 2.0 parameters (Phase 19)", () => {
    const live = readFileSync("wrangler.jsonc", "utf8");
    const vars = Object.fromEntries([...live.matchAll(/"(NEWEBPAY_(?:ENV|ENABLE_[A-Z]+))":\s*"([^"]*)"/g)].map((m) => [m[1], m[2]]));
    expect(vars).toEqual({ NEWEBPAY_ENV: "production", NEWEBPAY_ENABLE_CREDIT: "1", NEWEBPAY_ENABLE_APPLEPAY: "1", NEWEBPAY_ENABLE_GOOGLEPAY: "1", NEWEBPAY_ENABLE_SAMSUNGPAY: "1", NEWEBPAY_ENABLE_TAIWANPAY: "0", NEWEBPAY_ENABLE_LINEPAY: "0", NEWEBPAY_ENABLE_ATM: "0" });
    const cfg = config({ APP_URL: "http://localhost:5173", SESSION_SECRET: "x".repeat(40), INKSPOOL_MOCK_EXTERNAL: "0", PAYMENT_PROVIDER: "newebpay", NEWEBPAY_MERCHANT_ID: K.merchantId, NEWEBPAY_HASH_KEY: K.hashKey, NEWEBPAY_HASH_IV: K.hashIv, ...vars } as unknown as Env);
    expect(cfg.newebpay!.gatewayUrl).toBe("https://core.newebpay.com/MPG/mpg_gateway");
    expect(Object.fromEntries(mpgParams({ ...order, methods: cfg.newebpay!.methods }, K))).toMatchObject({ Version: "2.0", CREDIT: "1", APPLEPAY: "1", ANDROIDPAY: "1", SAMSUNGPAY: "1", TAIWANPAY: "0", LINEPAY: "0", VACC: "0", CVS: "0", BARCODE: "0" });
    expect(methodLabels(cfg.newebpay!.methods)).toEqual(["card", "Apple Pay", "Google Pay", "Samsung Pay"]);
  });
  it("sends exactly the enabled methods, and refuses an order with none", () => {
    const p = mpgParams({ ...order, methods: { applePay: true, googlePay: true, linePay: true } }, K);
    expect([p.get("CREDIT"), p.get("APPLEPAY"), p.get("ANDROIDPAY"), p.get("TAIWANPAY"), p.get("LINEPAY"), p.get("VACC")]).toEqual(["1", "1", "1", "0", "1", "0"]);
    expect(() => mpgParams({ ...order, methods: { credit: false } }, K)).toThrow(/at least one/);
    expect(methodLabels({ credit: true, applePay: true, googlePay: false, samsungPay: false, taiwanPay: true, linePay: false, atm: false })).toEqual(["card", "Apple Pay", "台灣 Pay"]);
  });
});

describe("notify payload robustness", () => {
  it("a validly signed but non-JSON Result string is rejected as bad_payload, not a crash", async () => {
    const info = await encryptTradeInfo(JSON.stringify({ Status: "SUCCESS", Message: "", Result: "{bad" }), K);
    expect(await verifyNotify({ MerchantID: K.merchantId, TradeInfo: info, TradeSha: await tradeSha(info, K) }, K)).toEqual({ ok: false, reason: "bad_payload" });
  });
});
