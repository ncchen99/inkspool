import { config, type Env } from "../../env";
import { escapeHtml } from "../security/escape";
import { randomId } from "../security/crypto";
import { log } from "../security/redact";

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailSender {
  readonly name: string;
  send(msg: OutgoingEmail): Promise<void>;
}

function parseFrom(from: string): { email: string; name?: string } {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(from);
  return m ? { name: m[1] || undefined, email: m[2]! } : { email: from.trim() };
}

export class CloudflareEmailSender implements EmailSender {
  readonly name = "cloudflare";
  constructor(private readonly binding: NonNullable<Env["EMAIL"]>, private readonly from: string) {}
  async send(msg: OutgoingEmail) {
    await this.binding.send({ to: msg.to, from: parseFrom(this.from), subject: msg.subject, html: msg.html, text: msg.text });
  }
}

export class ResendEmailSender implements EmailSender {
  readonly name = "resend";
  constructor(private readonly apiKey: string, private readonly from: string, private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init)) {}
  async send(msg: OutgoingEmail) {
    const res = await this.fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: this.from, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
    });
    if (!res.ok) throw new Error(`Resend failed (${res.status})`);
  }
}

/** Mock-mode outbox: stored in D1 so E2E tests can read the link. Never used outside mock mode. */
export class OutboxEmailSender implements EmailSender {
  readonly name = "outbox";
  constructor(private readonly db: D1Database) {}
  async send(msg: OutgoingEmail) {
    await this.db.prepare("INSERT INTO dev_outbox (id, to_email, subject, body_text, created_at) VALUES (?, ?, ?, ?, ?)").bind(randomId("mail"), msg.to, msg.subject, msg.text, Date.now()).run();
  }
}

export function emailSender(env: Env): EmailSender | null {
  const cfg = config(env);
  if (cfg.mock) return new OutboxEmailSender(env.DB);
  if (env.EMAIL) return new CloudflareEmailSender(env.EMAIL, cfg.emailFrom);
  if (env.RESEND_API_KEY) return new ResendEmailSender(env.RESEND_API_KEY, cfg.emailFrom);
  log("warn", "email.no_sender", {});
  return null;
}

export function magicLinkEmail(to: string, link: string, code: string): OutgoingEmail {
  const text = `你的墨軸登入連結（15 分鐘內有效）：\n${link}\n\n或在登入頁輸入驗證碼：${code}\n只在 inkspool.app/login 輸入這組驗證碼，墨軸不會在分享頁或其他網站跟你要驗證碼。\n\n如果不是你本人要求的，忽略這封信即可。`;
  const html = `<!doctype html><html lang="zh-Hant"><body style="margin:0;background:#FAF7F2;font-family:-apple-system,'PingFang TC','Microsoft JhengHei',sans-serif;color:#171614">
<div style="max-width:520px;margin:0 auto;padding:40px 24px">
<p style="font:600 22px/1.3 Georgia,'Songti TC',serif;margin:0 0 24px">墨軸 Inkspool</p>
<p style="margin:0 0 20px;line-height:1.7">按下面的按鈕登入。連結 15 分鐘內有效，只能用一次。</p>
<p style="margin:0 0 28px"><a href="${escapeHtml(link)}" style="display:inline-block;background:#C4401F;color:#fff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:8px">登入墨軸</a></p>
<p style="margin:0 0 6px;color:#5C574F">也可以在登入頁輸入驗證碼：</p>
<p style="font:600 28px/1.2 ui-monospace,Menlo,monospace;letter-spacing:.2em;margin:0 0 28px">${escapeHtml(code)}</p>
<p style="color:#8A5410;font-size:13px;line-height:1.6;margin:0 0 12px">只在 inkspool.app/login 輸入這組驗證碼。墨軸不會在分享頁或其他網站跟你要驗證碼。</p>
<p style="color:#5C574F;font-size:13px;line-height:1.6;margin:0">如果不是你本人要求的，忽略這封信即可，帳號不會有任何變動。</p>
</div></body></html>`;
  return { to, subject: `墨軸登入驗證碼 ${code}`, text, html };
}
