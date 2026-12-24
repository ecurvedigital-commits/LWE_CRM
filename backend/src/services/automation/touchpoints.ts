import type { TemplatePurpose } from "@prisma/client";
import type { SendPurpose } from "../consent.service.js";

/**
 * Every patient message an automation can send. The text is only the seeded default: staff edit it (and add other
 * languages) in Templates. WhatsApp copies are seeded as NOT_SUBMITTED, so they are never used outside the 24-hour
 * window until an admin submits them to Meta and marks them approved.
 *
 * `marketing` messages are also blocked for sensitive cases. No template contains medical claims or prices.
 */
export type Touchpoint = { key: string; label: string; purpose: TemplatePurpose; consent: SendPurpose; marketing?: boolean; body: string };

export const TOUCHPOINTS: Touchpoint[] = [
  { key: "welcome_lead", label: "welcome message", purpose: "WELCOME", consent: "REPLY", body: "Hello {firstName}, thank you for contacting LWE. We have received your enquiry ({leadCode}) and a member of our patient care team will reply shortly. If you have medical reports, you can share them here." },
  { key: "off_hours_reply", label: "off-hours reply", purpose: "WELCOME", consent: "REPLY", body: "Hello {firstName}, thank you for your message. Our team is offline right now and will reply from {officeOpensAt} (India time). If this is a medical emergency, please contact your local emergency services immediately." },
  { key: "ask_whatsapp_number", label: "WhatsApp number request", purpose: "WELCOME", consent: "REPLY", body: "Hello {firstName}, to share updates about your enquiry quickly, could you please send us your WhatsApp number with the country code (for example +971 50 123 4567)?" },
  { key: "tp_followup_d1", label: "treatment plan follow-up (day 1)", purpose: "FOLLOW_UP", consent: "OUTREACH", marketing: true, body: "Hello {firstName}, we shared your treatment plan for {treatment} yesterday. Do you have any questions for the doctor or our team? Reply STOP to stop messages." },
  { key: "tp_followup_d3", label: "treatment plan follow-up (day 3)", purpose: "FOLLOW_UP", consent: "OUTREACH", marketing: true, body: "Hello {firstName}, just checking whether you had a chance to review your treatment plan for {treatment}. We are happy to arrange a call with our team. Reply STOP to stop messages." },
  { key: "tp_followup_d7", label: "treatment plan follow-up (day 7)", purpose: "FOLLOW_UP", consent: "OUTREACH", marketing: true, body: "Hello {firstName}, your treatment plan for {treatment} is ready whenever you are. Let us know if you would like any changes or a second option. Reply STOP to stop messages." },
  { key: "tp_viewed_prompt", label: "treatment plan viewed prompt", purpose: "FOLLOW_UP", consent: "OUTREACH", marketing: true, body: "Hello {firstName}, thank you for viewing your treatment plan. Would you like to discuss it with our team or ask the doctor a question? Reply STOP to stop messages." },
  { key: "tp_expiry_reminder", label: "treatment plan expiry reminder", purpose: "QUOTE", consent: "OUTREACH", marketing: true, body: "Hello {firstName}, the hospital estimate in your treatment plan for {treatment} is valid until {planExpiry}. Please let us know if you would like to go ahead or need more time. Reply STOP to stop messages." },
  { key: "pre_visit_t7", label: "visit reminder (7 days before)", purpose: "TRAVEL", consent: "TRANSACTIONAL", body: "Hello {firstName}, your visit to {hospital} is planned for {arrivalDate}. Please keep ready your ID proof, original medical reports and current medicines list. Still needed from you: {missingDocuments}. Your coordinator: {coordinatorName}, {coordinatorPhone}." },
  { key: "pre_visit_t3", label: "visit reminder (3 days before)", purpose: "TRAVEL", consent: "TRANSACTIONAL", body: "Hello {firstName}, a reminder that your visit to {hospital}, {city} is on {arrivalDate}. Your coordinator {coordinatorName} ({coordinatorPhone}) will help you with anything you need." },
  { key: "pre_visit_t1", label: "visit reminder (1 day before)", purpose: "TRAVEL", consent: "TRANSACTIONAL", body: "Hello {firstName}, see you tomorrow at {hospital}. Your coordinator {coordinatorName} can be reached on {coordinatorPhone}. Please bring your ID proof and medical reports." },
  { key: "pre_visit_t1_pickup", label: "pickup details (1 day before)", purpose: "TRAVEL", consent: "TRANSACTIONAL", body: "Hello {firstName}, your pickup is arranged for {pickupTime} at {pickupPoint}. Driver: {driverName}, {driverPhone}, vehicle {vehicleNumber}. Your coordinator: {coordinatorName}, {coordinatorPhone}." },
  { key: "in_treatment_checkin", label: "care check-in during the stay", purpose: "POST_TREATMENT", consent: "TRANSACTIONAL", body: "Hello {firstName}, we hope you and your family are settling in well at {hospital}. Is there anything you need from us? Just reply here and your coordinator will help." },
  { key: "post_discharge_checkin", label: "post-discharge check-in", purpose: "POST_TREATMENT", consent: "TRANSACTIONAL", body: "Hello {firstName}, we hope your recovery is going well. If you need help with a follow-up appointment, your reports or medicines, reply here and our team will help. For any urgent health concern, please contact your doctor or local emergency services." },
  { key: "payment_reminder", label: "payment reminder", purpose: "QUOTE", consent: "TRANSACTIONAL", body: "Hello {firstName}, a reminder that {currency} {amount} is due on {dueDate}. Paid so far: {currency} {paid}. Balance: {currency} {balance}. Reply here if you need the payment details." },
  { key: "payment_receipt", label: "payment receipt", purpose: "QUOTE", consent: "TRANSACTIONAL", body: "Hello {firstName}, we have received your payment of {currency} {amount}. Receipt number: {receiptNo}. Remaining balance: {currency} {balance}. Thank you." },
  { key: "invoice_issued", label: "invoice issued", purpose: "QUOTE", consent: "TRANSACTIONAL", body: "Hello {firstName}, your invoice {invoiceNo} for {currency} {amount} has been issued. Reply here if you need a copy." },
  { key: "refund_processed", label: "refund processed", purpose: "QUOTE", consent: "TRANSACTIONAL", body: "Hello {firstName}, your refund of {currency} {amount} has been processed by {refundMode}. Reference: {refundReference}. It may take a few working days to reach your account." },
  { key: "feedback_request", label: "feedback request", purpose: "POST_TREATMENT", consent: "TRANSACTIONAL", marketing: true, body: "Hello {firstName}, thank you for choosing LWE. Could you take a minute to rate your experience with us? {feedbackLink} Thank you." },
  { key: "review_invite", label: "review invitation", purpose: "POST_TREATMENT", consent: "REPLY", marketing: true, body: "Thank you for your kind rating, {firstName}! It would mean a lot if you shared your experience here: {reviewLink} Thank you!" },
  { key: "low_rating_apology", label: "apology after a low rating", purpose: "POST_TREATMENT", consent: "REPLY", body: "Hello {firstName}, we are sorry your experience was not what you expected. A senior member of our team will contact you shortly to understand what happened." },
  { key: "referral_offer", label: "referral offer", purpose: "RE_ENGAGEMENT", consent: "OUTREACH", marketing: true, body: "Hello {firstName}, thank you again for trusting LWE. If a friend or family member needs treatment, they can mention your code {referralCode} when they contact us. {referralOffer} Reply STOP to stop messages." },
  { key: "wish_birthday", label: "birthday wishes", purpose: "RE_ENGAGEMENT", consent: "OUTREACH", marketing: true, body: "Happy birthday, {firstName}! Everyone at LWE wishes you good health and a wonderful year ahead. Reply STOP to stop messages." },
  { key: "treatment_anniversary", label: "treatment anniversary message", purpose: "POST_TREATMENT", consent: "OUTREACH", marketing: true, body: "Hello {firstName}, it has been a year since your treatment with us. We hope you are doing well. If your doctor advised an annual check-up, we are happy to help you plan it. Reply STOP to stop messages." },
  { key: "festival_greeting", label: "festival greeting", purpose: "RE_ENGAGEMENT", consent: "OUTREACH", marketing: true, body: "Hello {firstName}, warm wishes to you and your family on {festival} from everyone at LWE. Reply STOP to stop messages." },
  { key: "patient_advisory", label: "patient advisory", purpose: "TRAVEL", consent: "TRANSACTIONAL", body: "Hello {firstName}, an important update about your visit: {advisory} Your coordinator will contact you if anything changes for you." },
];

export const TOUCHPOINT = new Map(TOUCHPOINTS.map((t) => [t.key, t]));
export const touchpoint = (key: string) => {
  const t = TOUCHPOINT.get(key);
  if (!t) throw new Error(`Unknown automation touchpoint "${key}"`);
  return t;
};
