const REASONS = {
  SYMPTOMS: "describes symptoms", EMERGENCY: "possible emergency", COMPLAINT: "complaint", PAYMENT_DISPUTE: "payment dispute",
  MEDICAL_ADVICE_REQUESTED: "asks for medical advice", LOW_CONFIDENCE: "AI is not sure what the message means", OTHER: "please check the message",
};

/** "OTHER, LOW_CONFIDENCE" in words staff understand; free-text reasons stay as they are. */
export const handoffText = (reason) => (reason ?? "").split(", ").map((r) => REASONS[r] ?? r).join(", ");
