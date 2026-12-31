import type { Channel, TemplatePurpose } from "@prisma/client";
import type { SendPurpose } from "../consent.service.js";

/**
 * Every patient message an automation can send, for WhatsApp, Instagram, Facebook and email. The text is only the
 * default: staff edit it in Templates, and other languages are translated from it when a patient needs them.
 * WhatsApp copies are seeded as NOT_SUBMITTED, so they are never used outside the 24-hour window until an admin
 * submits them to Meta and marks them approved.
 *
 * `marketing` messages are also blocked for sensitive cases. No template contains medical claims or prices.
 */
export type Touchpoint = {
  key: string;
  label: string;
  /** Shown to staff in Templates: when this message goes out. */
  when: string;
  purpose: TemplatePurpose;
  consent: SendPurpose;
  marketing?: boolean;
  /** Chat text (WhatsApp, Instagram, Facebook). */
  body: string;
  /** Email paragraphs between the greeting and the signature. */
  email: string;
};

const STOP = "Reply STOP to stop messages.";

export const TOUCHPOINTS: Touchpoint[] = [
  { key: "welcome_lead", label: "welcome message", when: "A new lead arrives and the AI has not already replied", purpose: "WELCOME", consent: "REPLY",
    body: "Hello {firstName}, thank you for contacting LWE.\n\nWe have received your enquiry ({leadCode}). Please share your medical reports here if you have them, and tell us which treatment you are looking for.",
    email: "Thank you for contacting LWE. We have received your enquiry ({leadCode}).\n\nTo help you faster, please reply to this email with:\n- the treatment you are looking for\n- your medical reports, if you have them\n- the country you will travel from" },
  // The same welcome for people who asked about something other than treatment: each asks only what its topic needs.
  { key: "welcome_visa", label: "welcome message (visa question)", when: "A new enquiry is about a visa and the AI has not already replied", purpose: "WELCOME", consent: "REPLY",
    body: "Hello {firstName}, thank you for contacting LWE.\n\nWe have received your visa enquiry ({leadCode}). Please tell us the country, the visa type, your travel month, the number of applicants and their passport nationality. Our team will confirm the requirements and cost.",
    email: "Thank you for contacting LWE.\n\nWe have received your visa enquiry ({leadCode}). To help you, please reply with:\n- the country and visa type\n- your travel month\n- the number of applicants and their passport nationality\n\nOur team will confirm the requirements and cost." },
  { key: "welcome_flight", label: "welcome message (flight or train question)", when: "A new enquiry is about a flight or train and the AI has not already replied", purpose: "WELCOME", consent: "REPLY",
    body: "Hello {firstName}, thank you for contacting LWE.\n\nWe have received your travel enquiry ({leadCode}). Please tell us where you will travel from and to, your travel dates and the number of passengers. Our team will confirm the options.",
    email: "Thank you for contacting LWE.\n\nWe have received your travel enquiry ({leadCode}). To help you, please reply with:\n- where you will travel from and to\n- your travel dates\n- the number of passengers\n\nOur team will confirm the options." },
  { key: "welcome_hotel", label: "welcome message (hotel question)", when: "A new enquiry is about a hotel or stay and the AI has not already replied", purpose: "WELCOME", consent: "REPLY",
    body: "Hello {firstName}, thank you for contacting LWE.\n\nWe have received your enquiry about a stay ({leadCode}). Please tell us the city or area, your check-in and check-out dates, and the number of rooms and guests. Our team will confirm the options.",
    email: "Thank you for contacting LWE.\n\nWe have received your enquiry about a stay ({leadCode}). To help you, please reply with:\n- the city or area\n- your check-in and check-out dates\n- the number of rooms and guests\n\nOur team will confirm the options." },
  { key: "welcome_cab", label: "welcome message (cab question)", when: "A new enquiry is about a cab or pickup and the AI has not already replied", purpose: "WELCOME", consent: "REPLY",
    body: "Hello {firstName}, thank you for contacting LWE.\n\nWe have received your enquiry about a cab ({leadCode}). Please tell us the pickup and drop places, the travel date and the number of passengers. Our team will confirm the details.",
    email: "Thank you for contacting LWE.\n\nWe have received your enquiry about a cab ({leadCode}). To help you, please reply with:\n- the pickup and drop places\n- the travel date\n- the number of passengers\n\nOur team will confirm the details." },
  { key: "welcome_general", label: "welcome message (general question)", when: "A new enquiry is a general question, not about treatment or travel, and the AI has not already replied", purpose: "WELCOME", consent: "REPLY",
    body: "Hello {firstName}, thank you for contacting LWE.\n\nWe have received your message ({leadCode}). A member of our team will read it and reply to you here.",
    email: "Thank you for contacting LWE.\n\nWe have received your message ({leadCode}). A member of our team will read it and reply to you by email." },
  { key: "ask_whatsapp_number", label: "WhatsApp number request", when: "A patient who wrote by email, Instagram or Facebook has no WhatsApp number", purpose: "WELCOME", consent: "REPLY",
    body: "Hello {firstName}, could you please send us your WhatsApp number with the country code (for example +971 50 123 4567)? We can then share updates about your enquiry quickly.",
    email: "Could you please send us your WhatsApp number with the country code (for example +971 50 123 4567)? We can then share updates about your enquiry quickly." },
  // Staff may already have this exact WhatsApp text approved by Meta: keep it word for word.
  { key: "requested_message", label: "message the patient asked for", when: "On the day the patient asked to be messaged again", purpose: "FOLLOW_UP", consent: "REPLY",
    body: "Hello {firstName}, you asked us to message you today about {treatment}. Would you like to continue? Reply here and our team will help you.",
    email: "You asked us to write to you today about {treatment}.\n\nWould you like to continue? Simply reply to this email and our team will help you with the next step." },
  { key: "tp_followup_d1", label: "treatment plan follow-up (day 1)", when: "1 day after the treatment plan was sent", purpose: "FOLLOW_UP", consent: "OUTREACH", marketing: true,
    body: `Hello {firstName}, we shared your treatment plan for {treatment} yesterday.\n\nDo you have any questions for the doctor or our team?\n\n${STOP}`,
    email: `We shared your treatment plan for {treatment} yesterday.\n\nDo you have any questions for the doctor or our team? Reply to this email and we will get you the answers.\n\n${STOP}` },
  { key: "tp_followup_d3", label: "treatment plan follow-up (day 3)", when: "3 days after the treatment plan was sent", purpose: "FOLLOW_UP", consent: "OUTREACH", marketing: true,
    body: `Hello {firstName}, did you get a chance to look at your treatment plan for {treatment}?\n\nWe are happy to arrange a call to go through it with you.\n\n${STOP}`,
    email: `Did you get a chance to look at your treatment plan for {treatment}?\n\nWe are happy to arrange a call to go through it with you. Tell us a day and time that suits you.\n\n${STOP}` },
  { key: "tp_followup_d7", label: "treatment plan follow-up (day 7)", when: "7 days after the treatment plan was sent", purpose: "FOLLOW_UP", consent: "OUTREACH", marketing: true,
    body: `Hello {firstName}, your treatment plan for {treatment} is ready whenever you are.\n\nWould you like any changes, or a second option?\n\n${STOP}`,
    email: `Your treatment plan for {treatment} is ready whenever you are.\n\nIf you would like any changes, or a second option to compare, let us know and we will prepare it.\n\n${STOP}` },
  { key: "tp_viewed_prompt", label: "treatment plan viewed prompt", when: "After the patient opens the treatment plan link", purpose: "FOLLOW_UP", consent: "OUTREACH", marketing: true,
    body: `Hello {firstName}, thank you for looking at your treatment plan.\n\nWould you like to discuss it with our team, or ask the doctor a question?\n\n${STOP}`,
    email: `Thank you for looking at your treatment plan.\n\nWould you like to discuss it with our team, or ask the doctor a question? Reply to this email and we will arrange it.\n\n${STOP}` },
  { key: "tp_expiry_reminder", label: "treatment plan expiry reminder", when: "Before the hospital estimate in the plan expires", purpose: "QUOTE", consent: "OUTREACH", marketing: true,
    body: `Hello {firstName}, the hospital estimate in your treatment plan for {treatment} is valid until {planExpiry}.\n\nWould you like to go ahead, or do you need more time?\n\n${STOP}`,
    email: `The hospital estimate in your treatment plan for {treatment} is valid until {planExpiry}.\n\nPlease tell us if you would like to go ahead or need more time. We can ask the hospital for a new estimate if needed.\n\n${STOP}` },
  { key: "pre_visit_t7", label: "visit reminder (7 days before)", when: "7 days before the hospital visit", purpose: "TRAVEL", consent: "TRANSACTIONAL",
    body: "Hello {firstName}, your visit to {hospital} is planned for {arrivalDate}.\n\nPlease keep ready: ID proof, original medical reports and your list of current medicines.\nStill needed from you: {missingDocuments}.\n\nYour coordinator is {coordinatorName}, {coordinatorPhone}. Reply here with any question.",
    email: "Your visit to {hospital} is planned for {arrivalDate}.\n\nPlease keep ready:\n- ID proof\n- original medical reports\n- your list of current medicines\n\nStill needed from you: {missingDocuments}.\n\nYour coordinator is {coordinatorName}, {coordinatorPhone}." },
  { key: "pre_visit_t3", label: "visit reminder (3 days before)", when: "3 days before the hospital visit", purpose: "TRAVEL", consent: "TRANSACTIONAL",
    body: "Hello {firstName}, your visit to {hospital}, {city} is on {arrivalDate}.\n\nYour coordinator {coordinatorName} ({coordinatorPhone}) will help you with anything you need.",
    email: "This is a reminder that your visit to {hospital}, {city} is on {arrivalDate}.\n\nYour coordinator {coordinatorName} ({coordinatorPhone}) will help you with anything you need." },
  { key: "pre_visit_t1", label: "visit reminder (1 day before)", when: "1 day before the hospital visit, when no pickup is arranged", purpose: "TRAVEL", consent: "TRANSACTIONAL",
    body: "Hello {firstName}, see you tomorrow at {hospital}.\n\nPlease bring your ID proof and medical reports. You can reach your coordinator {coordinatorName} on {coordinatorPhone} at any time.",
    email: "We look forward to seeing you tomorrow at {hospital}.\n\nPlease bring your ID proof and medical reports. You can reach your coordinator {coordinatorName} on {coordinatorPhone}." },
  { key: "pre_visit_t1_pickup", label: "pickup details (1 day before)", when: "1 day before the visit, when a pickup is arranged", purpose: "TRAVEL", consent: "TRANSACTIONAL",
    body: "Hello {firstName}, your pickup is arranged.\n\nTime: {pickupTime}\nPlace: {pickupPoint}\nDriver: {driverName}, {driverPhone}\nVehicle: {vehicleNumber}\nCoordinator: {coordinatorName}, {coordinatorPhone}\n\nReply here if anything changes.",
    email: "Your pickup is arranged.\n\nTime: {pickupTime}\nPlace: {pickupPoint}\nDriver: {driverName}, {driverPhone}\nVehicle: {vehicleNumber}\nCoordinator: {coordinatorName}, {coordinatorPhone}\n\nPlease tell us if anything changes." },
  { key: "in_treatment_checkin", label: "care check-in during the stay", when: "While the patient is in hospital", purpose: "POST_TREATMENT", consent: "TRANSACTIONAL",
    body: "Hello {firstName}, we hope you and your family are settling in well at {hospital}.\n\nIs there anything you need? Just reply here and your coordinator will help.",
    email: "We hope you and your family are settling in well at {hospital}.\n\nIs there anything you need from us? Reply to this email and your coordinator will help." },
  { key: "post_discharge_checkin", label: "post-discharge check-in", when: "After the patient is discharged", purpose: "POST_TREATMENT", consent: "TRANSACTIONAL",
    body: "Hello {firstName}, we hope your recovery is going well.\n\nIf you need help with a follow-up appointment, your reports or medicines, reply here.\n\nFor any urgent health concern, please contact your doctor or local emergency services.",
    email: "We hope your recovery is going well.\n\nIf you need help with a follow-up appointment, your reports or medicines, reply to this email and our team will help.\n\nFor any urgent health concern, please contact your doctor or local emergency services." },
  { key: "payment_reminder", label: "payment reminder", when: "Before a payment is due", purpose: "QUOTE", consent: "TRANSACTIONAL",
    body: "Hello {firstName}, this is a payment reminder.\n\nAmount due: {currency} {amount}\nDue date: {dueDate}\nPaid so far: {currency} {paid}\nBalance: {currency} {balance}\n\nReply here if you need the payment details.",
    email: "This is a reminder about your upcoming payment.\n\nAmount due: {currency} {amount}\nDue date: {dueDate}\nPaid so far: {currency} {paid}\nBalance: {currency} {balance}\n\nReply to this email if you need the payment details." },
  { key: "payment_receipt", label: "payment receipt", when: "When a payment is recorded", purpose: "QUOTE", consent: "TRANSACTIONAL",
    body: "Hello {firstName}, we have received your payment of {currency} {amount}.\n\nReceipt number: {receiptNo}\nRemaining balance: {currency} {balance}\n\nThank you.",
    email: "We have received your payment of {currency} {amount}. Thank you.\n\nReceipt number: {receiptNo}\nRemaining balance: {currency} {balance}" },
  { key: "invoice_issued", label: "invoice issued", when: "When an invoice is issued", purpose: "QUOTE", consent: "TRANSACTIONAL",
    body: "Hello {firstName}, your invoice {invoiceNo} for {currency} {amount} has been issued. Reply here if you need a copy.",
    email: "Your invoice {invoiceNo} for {currency} {amount} has been issued.\n\nReply to this email if you need another copy." },
  { key: "refund_processed", label: "refund processed", when: "When a refund is processed", purpose: "QUOTE", consent: "TRANSACTIONAL",
    body: "Hello {firstName}, your refund of {currency} {amount} has been processed by {refundMode}.\n\nReference: {refundReference}\n\nIt may take a few working days to reach your account.",
    email: "Your refund of {currency} {amount} has been processed by {refundMode}.\n\nReference: {refundReference}\n\nIt may take a few working days to reach your account." },
  { key: "feedback_request", label: "feedback request", when: "Some days after discharge", purpose: "POST_TREATMENT", consent: "TRANSACTIONAL", marketing: true,
    body: "Hello {firstName}, thank you for choosing LWE.\n\nCould you take a minute to rate your experience with us?\n{feedbackLink}\n\nThank you.",
    email: "Thank you for choosing LWE.\n\nCould you take a minute to rate your experience with us?\n{feedbackLink}\n\nYour answer helps us look after other patients better." },
  { key: "review_invite", label: "review invitation", when: "After the patient gives 4 or 5 stars", purpose: "POST_TREATMENT", consent: "REPLY", marketing: true,
    body: "Hello {firstName}, thank you for your kind rating!\n\nIt would mean a lot if you shared your experience here:\n{reviewLink}\n\nThank you.",
    email: "Thank you for your kind rating!\n\nIt would mean a lot if you shared your experience here:\n{reviewLink}" },
  { key: "low_rating_apology", label: "apology after a low rating", when: "After the patient gives 1 to 3 stars", purpose: "POST_TREATMENT", consent: "REPLY",
    body: "Hello {firstName}, we are sorry your experience was not what you expected.\n\nA senior member of our team will contact you shortly to understand what happened.",
    email: "We are sorry your experience was not what you expected.\n\nA senior member of our team will contact you shortly to understand what happened." },
  { key: "referral_offer", label: "referral offer", when: "Some days after a 5-star rating", purpose: "RE_ENGAGEMENT", consent: "OUTREACH", marketing: true,
    body: `Hello {firstName}, thank you again for trusting LWE.\n\nIf a friend or family member needs treatment, they can mention your code {referralCode} when they contact us. {referralOffer}\n\n${STOP}`,
    email: `Thank you again for trusting LWE.\n\nIf a friend or family member needs treatment, they can mention your code {referralCode} when they contact us. {referralOffer}\n\n${STOP}` },
  { key: "treatment_anniversary", label: "treatment anniversary message", when: "One year after treatment", purpose: "POST_TREATMENT", consent: "OUTREACH", marketing: true,
    body: `Hello {firstName}, it has been a year since your treatment with us. We hope you are doing well.\n\nIf your doctor advised an annual check-up, we are happy to help you plan it.\n\n${STOP}`,
    email: `It has been a year since your treatment with us. We hope you are doing well.\n\nIf your doctor advised an annual check-up, we are happy to help you plan it.\n\n${STOP}` },
  { key: "festival_greeting", label: "festival greeting", when: "On dates in the festival calendar, by country", purpose: "RE_ENGAGEMENT", consent: "OUTREACH", marketing: true,
    body: `Hello {firstName}, warm wishes to you and your family on {festival} from everyone at LWE.\n\n${STOP}`,
    email: `Warm wishes to you and your family on {festival} from everyone at LWE.\n\n${STOP}` },
  { key: "patient_advisory", label: "patient advisory", when: "When staff send an advisory to patients with a visit", purpose: "TRAVEL", consent: "TRANSACTIONAL",
    body: "Hello {firstName}, an important update about your visit:\n\n{advisory}\n\nYour coordinator will contact you if anything changes for you.",
    email: "We have an important update about your visit:\n\n{advisory}\n\nYour coordinator will contact you if anything changes for you." },
];

/** Every channel a patient can be messaged on has its own copy of each message. */
export const TOUCHPOINT_CHANNELS = ["WHATSAPP", "INSTAGRAM", "FACEBOOK", "GMAIL"] as const satisfies readonly Channel[];

export const touchpointBody = (t: Touchpoint, channel: Channel) =>
  channel === "GMAIL" ? `Hello {firstName},\n\n${t.email}\n\nWarm regards,\nPatient Care Team\nLWE` : t.body;

export const TOUCHPOINT = new Map(TOUCHPOINTS.map((t) => [t.key, t]));
export const touchpoint = (key: string) => {
  const t = TOUCHPOINT.get(key);
  if (!t) throw new Error(`Unknown automation touchpoint "${key}"`);
  return t;
};
