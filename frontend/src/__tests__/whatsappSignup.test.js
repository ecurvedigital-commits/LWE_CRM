import { expect, it, vi } from "vitest";
import { launchWhatsAppSignup, prepareWhatsAppSignup } from "../utils/whatsappSignup";

it("opens Embedded Signup v5 and reads its account ids", async () => {
  let done;
  window.FB = { init: vi.fn(), login: vi.fn((cb) => { done = cb; }) };
  await prepareWhatsAppSignup({ appId: "1", graphVersion: "v27.0" });
  const result = launchWhatsAppSignup({ configId: "2" });
  expect(window.FB.login.mock.calls[0][1]).toMatchObject({ config_id: "2", response_type: "code", extras: { version: "v5" } });
  const send = (origin, id) => window.dispatchEvent(new MessageEvent("message", { origin, data: JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", data: { phone_number_id: "111", is_on_biz_app: true, messaging_account_ids: [id], business_id: "5" } }) }));
  send("https://facebook.com.evil.test", "666");
  send("https://www.facebook.com", "900");
  done({ authResponse: { code: "abc" } });
  expect(await result).toEqual({ code: "abc", wabaId: "900", phoneNumberId: "111", businessId: "5", mode: "coexistence" });
});
