/**
 * What a patient's message is about, decided without AI and without the database: a bare greeting that is left for a
 * person, or the topic an automatic acknowledgement must match. Also the prompt rules that hold Claude to the same policy.
 */

/** How every AI prompt that writes to patients must greet. */
export const GREETING_RULE = `Greetings: when you greet, always use "Hello" or "Hi" (in other languages, that language's everyday word for hello; in Hindi "Hello"). Do NOT use "Namaste" or "Namaskar", in any script, unless the patient greeted that way first.`;

/** Answer what was asked, and ask only what that topic needs. */
export const TOPIC_RULES = `First work out what the patient is actually asking for, then reply ONLY to that topic. Never send a general treatment or travel questionnaire to someone who asked about something else. If details are missing, ask only for those that belong to the topic, never for ones they already gave:
- Visa (tourist, business, medical or e-visa, sticker visa, appointment, VFS, embassy, invitation letter): country, visa type, travel month, number of applicants, passport nationality. Do NOT ask about hotel, cab or departure city.
- Flight or train only: origin, destination, travel date(s), number of passengers.
- Hotel or stay only: city or area, check-in and check-out dates, rooms, guests.
- Cab or airport pickup only: pickup, drop, travel date, number of passengers.
- Treatment, surgery or a treatment package: treatment needed, country, medical reports, preferred travel date.
- General question, payment, status, complaint, or a business enquiry: answer it directly and politely, without asking for treatment or trip details.`;

const normalise = (text: string | null | undefined) =>
  (text ?? "").normalize("NFKC").toLowerCase().replace(/[’'`]/g, "").replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

// ───────────────────────── Greetings ─────────────────────────

/** Greetings at the start of a message (already normalised), longest first. Customers do write "namaste". */
const GREETING = new RegExp(`^(?:${[
  "good (?:morning|afternoon|evening|night|day)", "gd (?:mrng|morning|evening|night)", "very good (?:morning|afternoon|evening)", "gm", "ge",
  "as+ ?ala+m ?(?:o|u|ual|ul|wa|a)? ?alai?ku+m", "assalamu? ?alai?ku+m", "walai?ku+m ?(?:as+ala+m|salam)", "sala+m(?: ?alai?ku+m)?",
  "h+i+", "h+e+l+o+", "h+l+o+", "h+a?l+o+", "h+e+y+", "hiya", "greetings",
  "namast[eay]+", "namaskaa?r(?:am)?", "namaskara", "pranaa?m", "sat ?sri ?aka+l", "ram ram", "radhe radhe", "jai (?:shree|shri|sri) (?:ram|krishna)", "vanakkam",
  "bonjour", "hola", "ola", "jambo", "habari", "marhaba", "merhaba",
  "नमस्ते", "नमस्कार", "प्रणाम", "हेलो", "हैलो", "हाय", "নমস্কার", "হ্যালো", "হাই", "السلام عليكم", "سلام", "مرحبا", "اهلا", "привет", "здравствуйте", "добрый (?:день|вечер)", "доброе утро",
].join("|")})(?=\\s|$)`, "u");

/** Small talk that adds no request: "Hello, how are you?" */
const SMALL_TALK = /^(?:how are you(?: doing)?(?: today)?|how r u|how do you do|hope you are (?:doing )?well|kaise (?:ho|hain|hai)(?: aa?p)?|aa?p kaise (?:ho|hain|hai)|kya haa?l (?:hai|he))(?=\s|$)/u;

/** Words people add to a name. In other scripts only these may follow a greeting, because names there cannot be told from requests. */
const HONORIFIC = new Set(["ji", "jee", "sir", "sirji", "madam", "maam", "mam", "bhai", "bhaiya", "bhaiyya", "bro", "brother", "sister", "didi", "dear", "dr", "doctor", "mr", "mrs", "ms", "miss", "sahab", "saab", "sahib", "team", "there", "all", "everyone", "friend", "जी", "सर", "मैडम", "भाई", "भैया", "डॉक्टर", "টিম", "স্যার", "ম্যাডাম", "দাদা", "دکتور", "دكتور"]);

/**
 * Words that make a message more than a greeting: requests, services, medical words and everyday function words (English
 * and Hinglish). A name never matches these; when unsure the message is answered, so nobody with a real question waits.
 */
const NOT_A_NAME = new Set(`
a an the i im ive me my mine we us our you your u ur he she it they them his her this that these those is are am was were be been do does did done can could will would shall should may might must have has had
and or but if so because for from to in on at of off with without about by as not no yes ok okay please pls plz kindly thanks thank thx ty sorry just only also more much many some any new old here now later soon today tomorrow yesterday tonight week month year day days time date dates morning evening night
what whats when where which who whom whose why how
need needs needed want wants wanted looking look find search get give send sent share shared show tell told ask asked asking know talk speak call callback calling contact connect chat message msg reply respond response wait waiting help helping support urgent urgently emergency asap immediately quick interested interest enquiry inquiry enquire query question questions detail details info information available availability arrange book booking booked cancel cancelled change confirm confirmed plan planning travel travelling traveling trip tour tours package packages holiday vacation itinerary visit visiting come coming go going arrive arrival
visa visas passport embassy vfs evisa letter invitation flight flights ticket tickets train airport airline hotel hotels room rooms stay accommodation guesthouse cab taxi car transfer pickup drop transport bus
price prices pricing cost costs rate rates fee fees charge charges quote quotation estimate budget cheap discount offer pay paid payment payments refund refunds invoice receipt bill emi loan insurance money amount status update updates complaint complain problem issue wrong bad worst fraud cheat scam job jobs hiring vacancy salary business partner partnership agent agency company franchise marketing seo website
report reports file files document documents scan mri ct xray test tests result results prescription medicine medicines medication tablet dose drug
treatment treatments treat surgery surgeries surgical operation operate procedure transplant replacement therapy chemo chemotherapy radiation dialysis ivf fertility pregnancy pregnant delivery baby consult consultation consultant appointment opinion admission admit discharge doctors specialist surgeon hospital hospitals clinic opd icu nurse patient patients medical health healthcare checkup recovery
pain ache fever cough cold vomiting vomit bleeding blood pressure sugar diabetes diabetic cancer tumor tumour tb heart cardiac chest brain stroke spine back neck kidney liver lung lungs stomach knee hip bone joint joints shoulder leg arm hand foot eye eyes ear nose throat tooth teeth dental skin hair weight obesity gallstone stone stones hernia piles fistula thyroid prostate uterus fibroid breast infection injury accident fracture sick ill illness disease symptoms weak weakness breath breathing breathe dizzy faint unconscious seizure fits swelling lump allergy asthma depression anxiety suicide die dying dead death critical serious severe paralysis cataract lasik autism epilepsy
son daughter mother father mom dad mummy papa wife husband uncle aunty aunt child kid parents family
mujhe muje mujhko mera meri mere hame hume humko hamara aap aapka apka tum tumhara kya kab kaha kahan kaise kitna kitne kitni kyu kyun kyon kaun kon hai hain ho hu hun hoon tha thi raha rahi rahe chahiye chaiye chahie karna karo karwana karana kare karein krna batao bataye bataiye bata dena dijiye do de bhejo bhejiye baat madad dard ilaaj ilaj bimari bimaar bimar dawa dawai kharcha paisa paise jaldi abhi aaj kal ke ki ka ko se mein main me hum aur ya nahi nahin haan haa acha accha theek thik
dubai uae india delhi mumbai chennai kolkata bangalore hyderabad gurgaon noida kashmir goa kerala manali thailand singapore malaysia turkey saudi oman qatar kuwait bahrain iraq iran yemen kenya nigeria ghana ethiopia uganda tanzania sudan somalia zambia bangladesh nepal afghanistan uzbekistan europe usa uk canada australia africa bali vietnam maldives
`.split(/\s+/).filter(Boolean));

/** Endings of medical terms ("angioplasty", "arthritis", "carcinoma"). */
const MEDICAL_ENDING = /(?:ectomy|plasty|itis|oscopy|ology|ologist|carcinoma|lymphoma|leuka?emia|otomy|ostomy|graphy)$/;

/**
 * True when the message is only a greeting, optionally with a name ("Hi", "Hello Priya ji", "Namaste Deepak bhai"):
 * those are left for a person to answer. Anything that may carry a request returns false and is answered as usual.
 */
export function isPersonalGreeting(text: string | null | undefined): boolean {
  let rest = normalise(text);
  if (!rest || rest.length > 80 || /\p{N}/u.test(rest)) return false;
  let greeted = false;
  for (let m = GREETING.exec(rest); m; m = GREETING.exec(rest)) {
    greeted = true;
    rest = rest.slice(m[0].length).trim();
  }
  if (!greeted) return false;
  const withoutSmallTalk = (words: string) => words.replace(SMALL_TALK, "").trim();
  rest = withoutSmallTalk(rest);
  const names: string[] = [];
  while (rest) {
    const [word] = rest.split(" ", 1);
    if (!HONORIFIC.has(word) && (NOT_A_NAME.has(word) || MEDICAL_ENDING.test(word) || !/^\p{Script=Latin}{2,20}$/u.test(word))) return false;
    names.push(word);
    if (names.length > 3) return false;
    rest = withoutSmallTalk(rest.slice(word.length).trim());
  }
  return true;
}

// ───────────────────────── Topics ─────────────────────────

/** "treatment" is this CRM's package topic: the enquiry a treatment questionnaire fits. */
export type QueryTopic = "visa" | "flight" | "hotel" | "cab" | "treatment" | "general";

const VISA = /\b(?:e ?-?visas?|visas?|vfs|embassy|consulate|visa letter|invitation letter|vil)\b|वीज़ा|वीजा|ভিসা|تأشيرة|تاشيرة|виз[аыуе]/iu;
const FLIGHT = /\b(?:flights?|air ?tickets?|air ?fares?|airlines?|plane tickets?|trains?|railway|irctc)\b|फ्लाइट/iu;
const HOTEL = /\b(?:hotels?|guest ?-?houses?|accomm?odation|service apartments?|(?:place|somewhere) to stay|rooms?)\b|होटल/iu;
const CAB = /\b(?:cabs?|taxis?|airport (?:pick ?-?up|transfer|drop)|pick ?-?up|car (?:hire|rental)|chauffeur|transport(?:ation)?)\b|टैक्सी/iu;
/** Questions about something that already happened, or not from a patient at all. */
const GENERAL = /\b(?:refunds?|complain(?:t|ts|ing)?|invoices?|receipts?|payment (?:status|failed|done|link|made|receipt|not)|(?:i|we) (?:have )?paid|status of|(?:my|any) (?:status|update)|partnership|partner with|collaborat\w*|b2b|franchise|vacanc(?:y|ies)|job (?:opening|vacancy|application)|resume|hiring|supplier|seo)\b/iu;
/** A named treatment, procedure or condition. */
const PROCEDURE = /\b(?:surger(?:y|ies)|surgical|operations?|transplants?|(?:knee|hip|joint|valve) replacements?|replacements?|chemo\w*|radiation|dialysis|ivf|bypass|angio\w+|stents?|cancer|tumou?rs?|knee|hip|spine|kidney|liver|heart|cardiac|brain|hernia|cataract|lasik|fibroids?|gall ?stones?|kidney stones?|dental|\w+(?:ectomy|plasty|oscopy|itis))\b/iu;
const TREATMENT = /\b(?:treatments?|treatment plan|packages?|hospitals?|doctors?|specialists?|consultations?|second opinion|medical reports?|my reports?|ilaa?j|check ?-?ups?|health|cure)\b|इलाज|চিকিৎসা|علاج|лечени/iu;
/** The visa is what is asked for, even when the treatment it is for is named. */
const VISA_FIRST = /\b(?:visa|visas) (?:for|cost|price|fees?|process|documents?|appointment|status|requirements?)\b|\b(?:tourist|business|medical|attendant|sticker|e) ?-?visa\b/iu;

/** The topic an automatic acknowledgement must stick to. */
export function detectQueryTopic(text: string | null | undefined): QueryTopic {
  const t = (text ?? "").normalize("NFKC");
  if (!t.trim()) return "general";
  if (GENERAL.test(t)) return "general";
  const services = ([["visa", VISA], ["flight", FLIGHT], ["hotel", HOTEL], ["cab", CAB]] as const).filter(([, re]) => re.test(t)).map(([k]) => k);
  // Someone planning the whole visit (several services), or naming the treatment, wants the treatment team.
  if (services.length > 1) return PROCEDURE.test(t) || TREATMENT.test(t) ? "treatment" : services[0];
  if (services.length === 1) return PROCEDURE.test(t) && !(services[0] === "visa" && VISA_FIRST.test(t)) ? "treatment" : services[0];
  return PROCEDURE.test(t) || TREATMENT.test(t) ? "treatment" : "general";
}

/** Touchpoint used to acknowledge each topic when the AI has not answered. */
export const TOPIC_WELCOME: Record<QueryTopic, string> = {
  treatment: "welcome_lead", visa: "welcome_visa", flight: "welcome_flight", hotel: "welcome_hotel", cab: "welcome_cab", general: "welcome_general",
};
