import { useState, type FormEvent } from "react";
import { Shell } from "../components/Shell";
import { Moku } from "../components/mascot/Moku";
import { Button, TextInput } from "../components/ui";
import { IconMail } from "../components/icons";
import { api, errorText } from "../lib/api";
import { useRouter } from "../lib/router";
import { useSession } from "../lib/session";
import { hasKey, useI18n } from "../lib/i18n";

export function Login() {
  const { search, navigate } = useRouter();
  const { me, refresh } = useSession();
  const { t } = useI18n();
  const redirect = search.get("redirect") ?? "/library";
  const errKey = `login.err.${search.get("error") ?? ""}`;
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(hasKey(errKey) ? t(errKey) : null);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/email/start", { json: { email, redirect } });
      setSent(true);
    } catch (err) {
      setError(errorText(err, t));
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
      setError(errorText(err, t));
      setBusy(false);
    }
  };

  return (
    <Shell>
      <div className="login">
        <Moku state={sent ? "ready" : "idle"} size={110} decorative />
        <h1 className="page-title">{sent ? t("login.sentTitle") : t("login.title")}</h1>
        <p className="lede">{sent ? t("login.sentLede", { email }) : t("login.lede")}</p>
        {error && (
          <p className="alert alert-danger" role="alert">
            {error}
          </p>
        )}
        {!sent ? (
          <form className="stack login-form" onSubmit={send}>
            <TextInput label={t("login.email")} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} data-testid="login-email" />
            <Button type="submit" variant="primary" size="lg" icon={<IconMail size={18} />} loading={busy} data-testid="login-send">
              {t("login.send")}
            </Button>
            {me?.features.google && (
              <a className="btn btn-secondary btn-lg" href={`/api/auth/google/start?redirect=${encodeURIComponent(redirect)}`}>
                <span>{t("login.google")}</span>
              </a>
            )}
          </form>
        ) : (
          <form className="stack login-form" onSubmit={verify}>
            <TextInput label={t("login.code")} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="input otp" data-testid="login-code" />
            <Button type="submit" variant="primary" size="lg" loading={busy} disabled={code.length !== 6} data-testid="login-submit">
              {t("login.submit")}
            </Button>
            <Button type="button" variant="quiet" onClick={() => (setSent(false), setCode(""))}>
              {t("login.changeEmail")}
            </Button>
          </form>
        )}
      </div>
    </Shell>
  );
}
