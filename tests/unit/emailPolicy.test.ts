import { describe, expect, it } from "vitest";
import { checkEmailDomain, parseExtraDomains } from "../../shared/emailPolicy";

describe("sign-in email policy", () => {
  it("accepts major global and Taiwan providers and academic / government suffixes", () => {
    for (const e of ["a@gmail.com", "b@icloud.com", "c@outlook.com", "d@yahoo.com.tw", "e@proton.me", "f@msa.hinet.net", "g@pchome.com.tw", "h@gs.ncku.edu.tw", "i@mit.edu", "j@ox.ac.uk", "k@moe.gov.tw", "L@GMAIL.COM"]) {
      expect(checkEmailDomain(e).ok, e).toBe(true);
    }
  });
  it("rejects disposable domains (and their subdomains) explicitly", () => {
    for (const e of ["x@mailinator.com", "x@guerrillamail.com", "x@10minutemail.com", "x@yopmail.com", "x@sub.mailinator.com", "x@maildrop.cc"]) {
      expect(checkEmailDomain(e)).toEqual({ ok: false, reason: "disposable" });
    }
  });
  it("rejects unlisted domains and look-alikes, and malformed addresses", () => {
    expect(checkEmailDomain("x@example.com")).toEqual({ ok: false, reason: "unsupported" });
    expect(checkEmailDomain("x@mail.gmail.com")).toEqual({ ok: false, reason: "unsupported" }); // provider subdomains aren't mailboxes
    expect(checkEmailDomain("x@gmail.com.evil.io")).toEqual({ ok: false, reason: "unsupported" });
    expect(checkEmailDomain("x@notedu")).toEqual({ ok: false, reason: "invalid" });
    expect(checkEmailDomain("no-at-sign")).toEqual({ ok: false, reason: "invalid" });
  });
  it("EMAIL_ALLOWLIST_EXTRA admits company domains", () => {
    const extra = parseExtraDomains(" Acme.com, @studio.tw ,bad domain, ");
    expect(extra).toEqual(["acme.com", "studio.tw", "bad", "domain"].filter((d) => d.includes(".")));
    expect(checkEmailDomain("ceo@acme.com", extra).ok).toBe(true);
    expect(checkEmailDomain("x@mailinator.com", ["mailinator.com"]).ok).toBe(false); // denylist always wins
  });
});
