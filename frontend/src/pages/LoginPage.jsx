import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Eye, EyeOff, Lock, Mail, ShieldCheck } from "lucide-react";
import { BrandLockup } from "../components/Brand";
import { ChannelIcon } from "../components/ChannelIcon";
import { Button, Field, Input } from "../components/ui";
import { useAuth } from "../contexts/AuthContext";

export default function LoginPage() {
  const { login, status } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  if (status === "authenticated") return <Navigate to={location.state?.from?.pathname ?? "/"} replace />;

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    if (!email.trim() || !password) return setError("Enter your email and password.");
    setLoading(true);
    try {
      await login(email.trim(), password);
      navigate(location.state?.from?.pathname ?? "/", { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid min-h-screen bg-slate-50 lg:grid-cols-[1.05fr_1fr]">
      <section className="relative hidden overflow-hidden bg-gradient-to-br from-indigo-700 via-indigo-600 to-violet-700 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="absolute -right-24 -top-24 h-96 w-96 rounded-full bg-white/10 blur-3xl" />
        <div className="absolute -bottom-32 -left-16 h-96 w-96 rounded-full bg-violet-400/20 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <div className="rounded-2xl bg-white p-2.5"><BrandLockup /></div>
        </div>
        <div className="relative max-w-lg">
          <h1 className="text-4xl font-extrabold leading-tight tracking-tight">Every patient enquiry, every channel, one command center.</h1>
          <p className="mt-4 text-base text-indigo-100">Capture leads from WhatsApp, Instagram, Meta Ads, Gmail and phone, then guide each patient from first message to treatment and safe return home.</p>
          <div className="mt-8 flex flex-wrap gap-2">
            {["WHATSAPP", "INSTAGRAM", "FACEBOOK", "GMAIL", "PHONE"].map((c) => (
              <span key={c} className="flex h-11 w-11 items-center justify-center rounded-xl bg-white shadow-lg shadow-indigo-900/20"><ChannelIcon channel={c} className="h-5 w-5" /></span>
            ))}
          </div>
        </div>
        <p className="relative flex items-center gap-2 text-sm text-indigo-100"><ShieldCheck className="h-4 w-4" /> Role-based access · Encrypted credentials · Full audit trail</p>
      </section>

      <section className="flex items-center justify-center px-5 py-10">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden"><BrandLockup /></div>
          <h2 className="text-2xl font-extrabold tracking-tight text-slate-900">Sign in to your workspace</h2>
          <p className="mt-1 text-sm text-slate-500">Use the account your administrator created for you.</p>
          <form onSubmit={submit} className="mt-8 space-y-4" noValidate>
            <Field label="Work email or username">
              <Input icon={Mail} type="text" autoComplete="username" placeholder="admin or name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
            </Field>
            <Field label="Password">
              <div className="relative">
                <Input icon={Lock} type={show ? "text" : "password"} autoComplete="current-password" placeholder="••••••••" value={password} onChange={(e) => setPassword(e.target.value)} className="pr-10" />
                <button type="button" onClick={() => setShow((s) => !s)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600" aria-label={show ? "Hide password" : "Show password"}>
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </Field>
            {error && <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert">{error}</p>}
            <Button type="submit" variant="primary" size="lg" loading={loading} className="w-full justify-center">Sign in</Button>
          </form>
          <p className="mt-6 text-center text-xs text-slate-400">Forgot your password? Ask a workspace administrator to reset it from Settings › Team.</p>
        </div>
      </section>
    </div>
  );
}
