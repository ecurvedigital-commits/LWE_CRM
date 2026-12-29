/**
 * Meta WhatsApp Embedded Signup in the browser.
 *
 * "coexistence" onboards a number that already runs in the WhatsApp Business app: the business scans a
 * QR code from the app, keeps using WhatsApp on the phone (no logout, chats kept) and may share up to
 * ~6 months of chat history with the CRM.
 *
 * Call prepareWhatsAppSignup() when the page loads, then launchWhatsAppSignup() directly inside a click
 * handler: browsers block Meta's popup if it opens after an await.
 */

const SDK_URL = "https://connect.facebook.net/en_US/sdk.js";
let sdkPromise = null;
let initialisedFor = "";

export class SignupCancelled extends Error {
  constructor() {
    super("WhatsApp connection was cancelled before it finished.");
    this.name = "SignupCancelled";
  }
}

export function prepareWhatsAppSignup({ appId, graphVersion }) {
  if (!sdkPromise) {
    sdkPromise = new Promise((resolve, reject) => {
      if (window.FB) return resolve();
      window.fbAsyncInit = () => resolve();
      const script = document.createElement("script");
      script.src = SDK_URL;
      script.async = true;
      script.defer = true;
      script.crossOrigin = "anonymous";
      script.onerror = () => { sdkPromise = null; reject(new Error("Could not load Meta's login script. Disable ad/tracker blockers for this page and try again.")); };
      document.body.appendChild(script);
    });
  }
  return sdkPromise.then(() => {
    const key = `${appId}:${graphVersion}`;
    if (initialisedFor !== key) {
      window.FB.init({ appId, autoLogAppEvents: false, xfbml: false, version: graphVersion });
      initialisedFor = key;
    }
  });
}

export const isSignupReady = () => !!window.FB && !!initialisedFor;

const isMetaOrigin = (origin) => {
  try {
    const host = new URL(origin).hostname;
    return host === "facebook.com" || host.endsWith(".facebook.com");
  } catch {
    return false;
  }
};

/** Opens Meta's popup. Resolves { code, wabaId, phoneNumberId, businessId, mode } for the backend. */
export function launchWhatsAppSignup({ configId }, mode = "coexistence") {
  if (!isSignupReady()) return Promise.reject(new Error("Meta's login is still loading. Wait a moment and try again."));
  return new Promise((resolve, reject) => {
    let code = null;
    let session = null;
    let settled = false;
    let sessionTimer = null;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("message", onMessage);
      clearTimeout(sessionTimer);
      fn();
    };
    const tryResolve = () => { if (code && session) finish(() => resolve({ code, ...session, mode })); };

    function onMessage(event) {
      if (!isMetaOrigin(event.origin)) return;
      let data;
      try { data = typeof event.data === "string" ? JSON.parse(event.data) : event.data; } catch { return; }
      if (data?.type !== "WA_EMBEDDED_SIGNUP") return;
      const info = data.data ?? {};
      if (data.event === "CANCEL") return finish(() => reject(new SignupCancelled()));
      if (data.event === "ERROR") return finish(() => reject(new Error(info.error_message || "Meta reported an error during WhatsApp signup.")));
      if (typeof data.event === "string" && data.event.startsWith("FINISH")) {
        // Embedded Signup v5 sends messaging_account_ids; earlier versions sent waba_id.
        const wabaId = info.messaging_account_ids?.[0] ?? info.waba_id;
        if (!wabaId) return finish(() => reject(new Error("Meta did not return a WhatsApp Business account. Please try again.")));
        session = { wabaId: String(wabaId), phoneNumberId: info.phone_number_id ? String(info.phone_number_id) : undefined, businessId: info.business_id ? String(info.business_id) : undefined };
        tryResolve();
      }
    }
    window.addEventListener("message", onMessage);

    // FB.login's callback must not be an async function.
    window.FB.login((response) => {
      const authCode = response?.authResponse?.code;
      if (!authCode) return finish(() => reject(new SignupCancelled()));
      code = authCode;
      tryResolve();
      // The account details normally arrive just before the code; allow a short delay.
      sessionTimer = setTimeout(() => finish(() => reject(new Error("Meta did not send the WhatsApp account details. Please try again."))), 20_000);
    }, {
      config_id: configId,
      response_type: "code",
      override_default_response_type: true,
      // v5 offers the WhatsApp Business app (QR) path by default; it has to be switched off, not on.
      extras: {
        version: "v5",
        ...(mode === "coexistence" ? {} : { features: [{ name: "whatsapp_business_app_onboarding", enabled: false }] }),
      },
    });
  });
}
