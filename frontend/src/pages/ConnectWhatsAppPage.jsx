import { useEffect, useState } from "react";
import { CheckCircle2, QrCode, ShieldCheck, Smartphone, XCircle } from "lucide-react";
import { BrandLockup } from "../components/Brand";
import { Button, Spinner } from "../components/ui";
import { api } from "../services/api";
import { launchWhatsAppSignup, prepareWhatsAppSignup, SignupCancelled } from "../utils/whatsappSignup";

// Read once: the token is then removed from the address bar so it is not shown during screen sharing.
const initialToken = new URLSearchParams(window.location.search).get("token") ?? "";

const STEPS = [
  "Open this page on a laptop or computer. Keep your phone with WhatsApp Business nearby.",
  "Press “Connect WhatsApp” below and log in with the Facebook account that manages your business.",
  "Choose your business and enter your WhatsApp Business number.",
  "Open WhatsApp Business on your phone and scan the QR code shown on this screen.",
  "When asked, choose to share your chat history if you want old chats in the CRM.",
];

export default function ConnectWhatsAppPage() {
  const [token] = useState(initialToken);
  const [state, setState] = useState(initialToken ? "checking" : "invalid");
  const [config, setConfig] = useState(null);
  const [error, setError] = useState(initialToken ? "" : "This page needs the full link your CRM administrator sent you.");
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!token) return undefined;
    window.history.replaceState(null, "", window.location.pathname);
    let active = true;
    api.post("/public/whatsapp-signup/check", { token })
      .then(async (c) => {
        await prepareWhatsAppSignup(c);
        if (!active) return;
        setConfig(c);
        setState("ready");
      })
      .catch((e) => { if (active) { setError(e.message); setState("invalid"); } });
    return () => { active = false; };
  }, [token]);

  const connect = () => {
    setError("");
    setState("connecting");
    launchWhatsAppSignup(config, "coexistence")
      .then((signup) => api.post("/public/whatsapp-signup/complete", { token, ...signup }))
      .then((r) => { setResult(r); setState("done"); })
      .catch((e) => {
        setError(e instanceof SignupCancelled ? "The connection was closed before it finished. Nothing was changed. You can try again." : e.message);
        setState(e?.code === "LINK_INVALID" ? "invalid" : "ready");
      });
  };

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-10">
      <div className="mx-auto max-w-xl space-y-6">
        <BrandLockup />
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-xl font-bold text-slate-900">Connect your WhatsApp Business number</h1>
          <p className="mt-1 text-sm text-slate-600">Your CRM administrator asked you to connect your number so customer messages also appear in the CRM.</p>

          <ul className="mt-4 space-y-2 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">
            <li className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />You will <b>not</b> be logged out of WhatsApp on your phone.</li>
            <li className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />Your chats are <b>not</b> deleted. You keep using WhatsApp Business as normal.</li>
            <li className="flex gap-2"><Smartphone className="mt-0.5 h-4 w-4 shrink-0" />Open WhatsApp Business on your phone at least once every 14 days to keep the connection active.</li>
          </ul>

          {state === "checking" && <div className="flex items-center gap-2 py-8 text-sm text-slate-500"><Spinner />Checking your link…</div>}

          {state === "invalid" && (
            <div className="mt-5 flex gap-2 rounded-xl bg-rose-50 p-4 text-sm text-rose-800"><XCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>
          )}

          {(state === "ready" || state === "connecting") && (
            <>
              <ol className="mt-5 list-decimal space-y-1.5 pl-5 text-sm text-slate-700">
                {STEPS.map((step) => <li key={step}>{step}</li>)}
              </ol>
              {error && <p className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{error}</p>}
              <Button variant="solid" icon={QrCode} className="mt-5 w-full justify-center" loading={state === "connecting"} disabled={state === "connecting"} onClick={connect}>
                {state === "connecting" ? "Finish the steps in the Meta window…" : "Connect WhatsApp"}
              </Button>
              <p className="mt-2 text-xs text-slate-500">A Meta (Facebook) window will open. If nothing happens, allow pop-ups for this site and press the button again.</p>
            </>
          )}

          {state === "done" && (
            <div className="mt-5 space-y-2 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">
              <p className="flex items-center gap-2 font-semibold"><CheckCircle2 className="h-5 w-5" />Connected: {result?.displayName}</p>
              <p>Your WhatsApp Business app keeps working on your phone.{result?.historySync === "requested" ? " Shared old chats will be copied to the CRM over the next few minutes." : ""}</p>
              {(result?.warnings ?? []).map((w) => <p key={w} className="text-amber-800">{w}</p>)}
              <p>You can close this page now.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
