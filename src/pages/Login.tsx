import { useState, type FormEvent } from "react";
import { Shell } from "../components/Shell";
import { Moku } from "../components/mascot/Moku";
import { Button, TextInput } from "../components/ui";
import { IconMail } from "../components/icons";
import { api, errorMessage } from "../lib/api";
import { useRouter } from "../lib/router";
import { useSession } from "../lib/session";

const ERRORS: Record<string, string> = {
  invalid_link: "登入連結格式不正確。",
  expired_link: "登入連結已過期或已使用過，請重新寄送。",
  google_state: "Google 登入逾時，請再試一次。",
  google_failed: "Google 登入失敗，請再試一次或改用電子郵件。",
  google_unavailable: "Google 登入尚未開放。",
};

export function Login() {
  const { search, navigate } = useRouter();
  const { me, refresh } = useSession();
  const redirect = search.get("redirect") ?? "/library";
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(ERRORS[search.get("error") ?? ""] ?? null);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/email/start", { json: { email, redirect } });
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ redirect: string }>("/api/auth/email/otp", { json: { email, code } });
      await refresh();
      navigate(r.redirect);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Shell>
      <div className="login">
        <Moku state={sent ? "ready" : "idle"} size={110} decorative />
        <h1 className="page-title">{sent ? "看一下信箱" : "登入墨軸"}</h1>
        <p className="lede">{sent ? `登入連結和 6 位數驗證碼寄到了 ${email}。點連結，或在下面輸入驗證碼。` : "不用密碼。登入後，這個瀏覽器裡的記錄會自動歸到你的帳號，也可以使用錢包。"}</p>
        {error && (
          <p className="alert alert-danger" role="alert">
            {error}
          </p>
        )}
        {!sent ? (
          <form className="stack login-form" onSubmit={send}>
            <TextInput label="電子郵件" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} data-testid="login-email" />
            <Button type="submit" variant="primary" size="lg" icon={<IconMail size={18} />} loading={busy}>
              寄送登入連結
            </Button>
            {me?.features.google && (
              <a className="btn btn-secondary btn-lg" href={`/api/auth/google/start?redirect=${encodeURIComponent(redirect)}`}>
                <span>使用 Google 登入</span>
              </a>
            )}
          </form>
        ) : (
          <form className="stack login-form" onSubmit={verify}>
            <TextInput label="驗證碼" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="input otp" data-testid="login-code" />
            <Button type="submit" variant="primary" size="lg" loading={busy} disabled={code.length !== 6}>
              登入
            </Button>
            <Button type="button" variant="quiet" onClick={() => (setSent(false), setCode(""))}>
              換一個信箱
            </Button>
          </form>
        )}
      </div>
    </Shell>
  );
}
