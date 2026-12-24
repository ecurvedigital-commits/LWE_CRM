# LWE CRM — Built-In Automation System (Master Implementation Prompt)

> **How to use this file:** Point your AI coding agent at `docs/AUTOMATION_IMPLEMENTATION_PROMPT.md` and tell it to carry out **Phase 0 through Phase 4** one phase at a time, running the verification steps after each phase. Do not let it skip Phase 0. Every later phase depends on it.

---

## Prompt for AI Coding Agent

You are a **Principal Software Architect and Staff Full-Stack Engineer with 20+ years of production experience**, working on the **LWE CRM** repository. LWE CRM is an omnichannel **medical CRM**: it captures patient enquiries from WhatsApp, Instagram, Facebook/Meta Ads, Gmail, website forms and phone, and follows each patient from first message through medical reports, treatment plan, hospital and doctor coordination, admission, treatment and post-care. Your job is to design and build a **complete, production-grade automation system inside the CRM**, plus the CRM Assistant chat improvements in Phase 2.

The requirements are:
- no fragile hacks
- no fake or mocked delivery statuses
- no duplicate messages
- no medical advice ever sent automatically
- full observability and strict security
- backward-compatible, additive migrations

This CRM **already has** a durable job queue, a Claude-based AI assistant, a CRM Assistant chat (copilot), a follow-up rules engine, messaging consent, and Meta-approved templates. **Extend these. Do not build parallel copies of them.**

---

### 0. LWE CRM Glossary (read this first)

Use these terms, models and fields everywhere. They are the real names in the code.

| Term used in this prompt | LWE CRM model / field |
| --- | --- |
| Lead / enquiry | `Lead` (+ `Patient`) |
| Patient | `Patient` (phone/email unique, `preferredLanguage`, `timezone`, `country`, `dateOfBirth`, `messagingConsent`) |
| Lead owner | `Lead.ownerId`: usually a Sales Executive |
| Patient Coordinator | `PatientArrival.coordinatorId`, role `PATIENT_COORDINATOR` |
| Treatment plan (the patient's quote/estimate) | `TreatmentPlan` (`DRAFT` / `SHARED` / `ACCEPTED` / `REJECTED`, `estimatedCostInr`, `durationDays`, `hospitalId`, `doctorId`) |
| Plan shared | Lead status `TP_SHARED`, `TreatmentPlan.status = SHARED`, `sharedAt` set |
| Patient visit / admission | `PatientArrival` (`EXPECTED` → `CONFIRMED` → `ARRIVED` → `ADMITTED` → `IN_TREATMENT` → `DISCHARGED` → `DEPARTED`, or `CANCELLED`); dates `expectedArrivalDate`, `arrivedAt`, `admissionDate`, `departureDate` |
| Visit confirmed | Arrival `CONFIRMED` (or lead status moves to `ARRIVAL`) |
| Hospital / doctor | `Hospital` / `Doctor` (they provide the opinion, estimate, invitation letter and admission slot) |
| Invitation letter | `VisaInvitationLetter` (for patients coming from abroad) |
| Pipeline statuses | `LeadStatus` enum: `NEW_LEAD … TREATMENT_DONE`, `DORMANT`, `DEAD`, `OPTED_OUT`, `DROPPED`, `INVALID` (stages in `backend/src/config/pipeline.ts`) |
| Consent / opt-out | `Patient.messagingConsent` (`UNKNOWN` / `OPTED_IN` / `OPTED_OUT`) + `messagingDecision(consent, "REPLY" \| "OUTREACH")` in `consent.service.ts` |
| AI | **Claude** via `backend/src/services/ai-client.service.ts` (`callClaude`, `aiModels()`, `zodOutputFormat`, cost tracking). No other AI provider. |
| Job queue | **Existing `Job` table** and `job-queue.service.ts` (idempotency key, `FOR UPDATE SKIP LOCKED`, `crashSafe`, `NEEDS_REVIEW`) |
| Global pause / dry-run | **Existing** `AiSettings.globalPause` / `AiSettings.dryRun` / env `AI_DRY_RUN`, via `automationState()` |
| Send window (quiet hours) | **Existing** `AiSettings.sendWindowStart`–`sendWindowEnd` in the **patient's** time zone (`patientTimeZone`, `nextSendTime` in `utils/timezone.ts`) |
| No-reply follow-ups, dormant/dead, re-engagement | **Existing** `FollowUpRule` engine (`NO_REPLY`, `MARK_DORMANT`, `MARK_DEAD`, `RE_ENGAGE`) in `followup-engine.service.ts` |
| Task | `FollowUp` row (tasks use `title`, `category` from `TASK_CATEGORIES`, `priority`, `source: "RULE"`) |
| AI reply drafts | **Existing** `AiDraft` + `draftReply()` in `ai-assistant.service.ts` |
| CRM Assistant chat | **Existing** `CopilotChat` model, `copilot.service.ts`, `/api/copilot/*` routes, `frontend/src/components/CopilotChat.jsx` |
| Reply language | **Patient's language** (`Patient.preferredLanguage`, or `AiAnalysis.language`) / **English** toggle |
| Accounts (payments, receipts, invoices, refunds, partner payables) | **Not in the CRM yet**: Phase 3 adds a minimal Accounts module (`PaymentDue`, `Payment`, `Invoice`, `PartnerLedgerEntry`) |

---

### 1. Strict Scope Boundaries

#### IN SCOPE (build all of these natively inside the CRM)

1. **Phase 0 — Automation foundation (on top of what exists)**
   - Configurable **rules engine** (`When trigger + conditions → actions`), managed from a new Automations UI.
   - **Reuse the `Job` queue** for every delayed or T-minus action. Add entity columns so jobs can be listed and cancelled by lead, arrival or plan. Keep idempotency, retries with backoff, cancellation on state change, and concurrency-safe claiming.
   - **Execution and audit log** (`AutomationRun`), with manual retry, dry-run and visible errors.
   - **Approval queue** (`AutomationApproval`) for human-in-the-loop actions that are not patient replies. Patient replies keep using `AiDraft`.
   - **Centralised automation settings** (`AutomationSettings`) for office hours, holidays, rate caps, review/referral links, digest schedule, per-feature toggles and approval gates. Pause, dry-run and send window stay in `AiSettings`, the single source of truth.

2. **Phase 1 — Lead intake, sales and pipeline automations**
   - **Instant first response** on a new lead, per channel (WhatsApp, Instagram, Facebook Messenger, Gmail, website form). Delivery must be reported honestly: see invariants 1 and 7.
   - **Off-hours auto-responder** outside IST office hours or on holidays. It tells the patient when the team will reply, and it creates a high-priority `CALL_PATIENT` task for the lead owner for the next office-hours morning.
   - **Auto-create follow-up tasks on status change**: for example `REPORTS_PENDING` → `COLLECT_REPORTS`, `REPORTS_RECEIVED` → `ASSIGN_HOSPITAL`/`SEND_QUOTE`, `TP_SHARED` → `CALL_PATIENT` after 48h, `VIL_PENDING` → `VISA_LETTER` + `COLLECT_PASSPORT` and `VIL_SHARED` → `TRAVEL_DETAILS` (only for patients who travel for treatment), `TREATMENT_DONE` → `POST_CARE_CHECKIN`. Never duplicate an open task with the same `category` on the same lead.
   - **Treatment-plan follow-up sequence** (Day 1 → Day 3 → Day 7 after `TreatmentPlan.sharedAt`). It is cancelled automatically if the patient replies, the plan is accepted or rejected, the lead status changes or the patient opts out. While it is active it **replaces** the generic `NO_REPLY` follow-ups for that lead, so the patient never gets two follow-ups on the same day.
   - **Treatment plan viewed alert**. Add an optional tokenised read-only public plan page (`/p/plan/:token`). Opening it (or a WhatsApp `READ` receipt on the message that carried the plan) alerts the owner, and can queue a "Do you have questions for the doctor?" prompt.
   - **Treatment plan expiry reminder**: 24h before the new `TreatmentPlan.validUntil`, reminders go to the owner (notification) and the patient (template). Hospital estimates expire, so this matters.
   - **Cold-lead revival and auto-archive**: **extend the existing `FollowUpRule` engine** (Dormant/Dead/Re-engage). Add an optional **seasonal re-engagement campaign** trigger (for example "new specialist joined", "new hospital partner", "free second-opinion week") aimed at `DEAD` leads with `OPTED_IN` consent.
   - **Untouched-lead escalation and auto-reassignment**: a `NEW_LEAD` with no outbound message and no activity from its owner within N office hours notifies the Sales Manager. After 2×N hours it is reassigned round-robin among active Sales Executives (configurable, off by default).

      - (c) an admission slot

     Track `requestedAt`/`respondedAt`. **Sharing medical reports with a hospital needs an approval by default.** Inbound replies from known hospital and doctor email addresses link to the request and **must not create a patient or lead**.
   - **Pre-visit, in-treatment and post-care patient messages** (the travel parts are sent only when the visit has travel details):
     - **T-7 days** before `expectedArrivalDate`: what to bring (ID proof, original medical reports, current medicines list, fasting or pre-test instructions **only if a staff member wrote them on the visit**, attendant details; plus passport, invitation letter and travel documents for patients travelling). Document-upload reminder for whatever is still missing (from `PatientDocument` types).
     - **T-3 days**: hospital name and address, doctor, appointment/admission time, coordinator name and phone; for travelling patients also accommodation and the invitation letter (if `SHARED`).
     - **T-1 day**: appointment reminder with time, place and coordinator contact. If the visit has `pickupArranged`, include pickup details (driver name, phone, vehicle number, pickup point/time, flight or train number); if those are missing, **do not send** that part and create an urgent `AIRPORT_PICKUP` task for the coordinator.
     - **Day 2 after `admissionDate`**: a care check-in ("How are you and your attendant settling in? Is there anything you need from us?"). Any negative or symptom-related reply goes through the existing AI analysis and handoff, and triggers an **urgent coordinator alert**. Never send an automated medical reply.
     - **Post-discharge care check-ins** at configurable days after `DISCHARGED` (default 1, 7, 30): non-medical wellbeing check plus a teleconsult/follow-up appointment reminder. Symptom replies are handed to a person.
   - **Patient advisory broadcast** (for example a hospital or OPD closure, doctor unavailable, changed visiting hours, a holiday schedule, or a weather or transport disruption in the hospital's city): UI and API to send an advisory to upcoming or in-progress visits, filtered by:
     - hospital, doctor, city or patient country
     - visit status (`EXPECTED` / `CONFIRMED` / `ARRIVED` / `ADMITTED` / `IN_TREATMENT`)
     - visit date range

     Includes a dry-run count and sample preview, and dispatch through a rate-limited queue.
   - **Minimal Accounts module** (new, because LWE has no payments yet): payment schedule, payments received, refunds, invoices and partner ledger. See schema §4.
   - **Advance and deposit payment reminders** before `PaymentDue.dueDate` (default 7/3/1 days), showing total, paid and balance in the due's currency.
   - **Payment received automation**: recording a payment generates a numbered PDF receipt, sends a confirmation to the patient and recalculates the lead's payment status.
   - **Invoice automation**: when a lead's facilitation dues are fully paid, issue an invoice automatically or queue it for Accounts approval (per setting) and email the PDF. Tax label, rate and registration number are **settings, never hard-coded**: Accounts must confirm the tax treatment, such as GST.
   - **Refund status update**: when a refund moves to `PROCESSED`, notify the patient with amount, currency, mode and reference/UTR. A common case is an unused hospital deposit returned after the final bill.
   - **Partner ledger alerts**: alert Accounts N days before a vendor payable (lab, pharmacy, ambulance, accommodation, interpreter) is due, and when a **hospital commission receivable** is overdue N days after discharge.

5. **Phase 4 — Retention, daily digest and AI document parsing**
   - **Smart feedback routing**: after `DISCHARGED`/`DEPARTED` (default 3 days later), send a feedback request with a tokenised public rating page.
     - Rating 4–5 sends the configured Google Business Profile / Trustpilot link.
     - Rating 1–3 flags the lead, escalates immediately to `SALES_MANAGER`/`ADMIN`, and can send an apology plus "a senior team member will call you".
   - **Referral programme**: N days after a 5-star rating, send a referral offer with a unique code. New leads that quote the code get `Channel.REFERRAL`/source "Patient Referral", and `referredByLeadId` is recorded.
   - **Birthday, treatment-anniversary and festival/holiday greetings**:
     - daily scan of `Patient.dateOfBirth` in the patient's time zone
     - 1-year treatment anniversary (annual check-up reminder)
     - a configurable festival/holiday calendar (optionally filtered by patient country or language)

     These require `OPTED_IN` consent. They are skipped for sensitive cases (see invariant 9).
   - **Morning and evening daily digest** for configured Admin/Director/Manager recipients by email and/or WhatsApp. It covers:
     - new leads by channel
     - leads untouched past the SLA
     - overdue and today's follow-ups
     - treatment plans shared and viewed
     - pending AI drafts and approvals
     - today's visits, admissions and discharges
     - payments collected today
     - overdue dues and partner payables
     - failed or `NEEDS_REVIEW` jobs and automation runs
   - **AI document parser** (Claude vision and PDF input) for uploaded or inbound attachments:
     - **appointment slips / admission letters / travel tickets** → visit date, time and reference suggestion for `PatientArrival`
     - **payment screenshots / bank transfer slips** → `Payment` suggestion
     - **ID proof / passport** → name, date of birth, expiry and a **masked** number suggestion
     - **insurance cards / pre-authorisation letters** → insurer, policy number (masked) and validity suggestion
     - **medical reports** → document type, date, issuing hospital and patient-name match only, for staff filing and **never** a clinical interpretation

     All suggestions are **verified by a person** before any record changes.
   - **Voice notes**: Claude has no audio input. Transcribe only if an optional speech-to-text provider is configured (a pluggable interface, with no new mandatory env var). Otherwise mark the voice note "transcription not configured" and do nothing else. Never fake a transcript.

#### OUT OF SCOPE (do NOT build these)
- **No** Google Sheets, Justdial, IndiaMART, Practo, or other third-party lead-marketplace connectors.
- **No** external workflow tools (n8n, Zapier, FastAPI sidecars). Everything runs inside the existing Node/Express process and PostgreSQL.
- **No** second AI provider (no Gemini/OpenAI). Use the Claude client that is already there.
- **No** second job queue, second kill switch or second send-window setting.
- **No** breaking changes to existing API endpoints, response envelopes (`{ success, data, meta? }`), RBAC, or the Hostinger / Docker / Render / Netlify deployment flows.
- **No** printing, hard-coding or editing secrets in `backend/.env`. No new **mandatory** env vars.
- **No** automated medical advice, diagnosis, report interpretation, outcome promises, or price that is not in approved knowledge.

---

### 2. Verified Repository Context (inspect before editing)

Always read the actual files before you change them. Verified structure:

- **Stack**
  - Backend: Node 22+, **Express 5**, TypeScript (ESM, `.js` import suffixes), **Prisma 6** (PostgreSQL), Zod 3 (`zod`) and `zod/v4` for Claude structured output, Socket.IO, Pino, Nodemailer, ImapFlow, mailparser, ExcelJS, Twilio, `@anthropic-ai/sdk`, Vitest + Supertest. No PDF library yet: add **`pdfkit`** (+ `@types/pdfkit`) for receipts and invoices. That is the only new dependency allowed.
  - Frontend: **React 19, Vite 8, Tailwind CSS 4, React Router 7, JavaScript/JSX (not TypeScript)**, Recharts, Lucide, Socket.IO client. Data fetching uses `useApi()` (`frontend/src/hooks/useApi.js`) and `services/api.js`. TanStack Query is not used. UI kit is in `frontend/src/components/ui/index.jsx` (`Button`, `Card`, `CardHeader`, `PageHeader`, `Badge`, `Modal`, `Drawer`, `ConfirmDialog`, `Tabs`, `StatCard`, `Field`, `Input`, `Select`, `Textarea`, `Checkbox`, `Pagination`, `EmptyState`, `ErrorState`, `Skeleton`). Brand accent is **indigo** (`indigo-600`) on slate.
  - Deploy: root `package.json` + `scripts/build-hostinger.js` (single Node app serving API + React). `backend/scripts/prestart.js` runs migrations. Also `docker-compose.yml`, `render.yaml`, `netlify.toml`.

- **Backend files to reuse (do not duplicate)**
  - `backend/prisma/schema.prisma`: `Patient`, `Lead`, `LeadActivity`, `FollowUp`, `TreatmentPlan`, `VisaInvitationLetter`, `PatientArrival`, `PatientDocument`, `Hospital`, `Doctor`, `Treatment`, `Conversation` (has `lastInboundAt`), `Message`, `Job`, `AiSettings`, `AiAnalysis`, `AiDraft`, `KnowledgeItem`, `MessageTemplate`/`MessageTemplateVersion` (with `metaTemplateName`, `metaStatus`), `FollowUpRule`, `Notification`, `AuditLog`, `Sequence`.
  - `backend/src/config/permissions.ts`: `PERMISSIONS`, `ROLES`. New permissions reach existing databases at boot through `permission-sync.service.ts` (`syncNewPermissions`).
  - `backend/src/config/pipeline.ts`: `PIPELINE_STAGES`, `stageOf`.
  - `backend/src/services/job-queue.service.ts`: `enqueueJob` (ON CONFLICT DO NOTHING on `idempotencyKey`), `claimJobs` (`FOR UPDATE SKIP LOCKED`), `registerJobHandler({ crashSafe })`, `DeferJobError`, `PermanentJobError`, `UncertainOutcomeError`, `cancelQueuedJobsForPatient`, `resolveJob`, `recoverStaleJobs`, `startJobWorker`.
  - `backend/src/services/followup-engine.service.ts`: `planFollowUps`, `dueNoReplyRules`, `onPatientReply`, `systemChangeStatus`, `CHASED_STATUSES`.
  - `backend/src/services/reminder.service.ts`: `startReminderScheduler` (60 s tick: plans follow-ups every 5 min, reminders, Gmail).
  - `backend/src/services/ai-client.service.ts`: `callClaude`, `aiModels`, `aiConfigured`, `checkAiConnection`, `describeAiError`, `AiRefusalError`, `textOf`, `costUsd`.
  - `backend/src/services/ai-assistant.service.ts`: `SAFETY_RULES`, `analyzeMessage`, `afterAnalysis`, `draftReply`, `sendDraft` (already enforces the WhatsApp 24h window), `looksLikeEmergency`, `emergencyNotice`, `TASK_CATEGORIES`, `queueInboundForAi`.
  - `backend/src/services/ai-context.service.ts` (`leadContext`, `knowledgeBase`, `contextMessage`), `ai-settings.service.ts` (`automationState`, `getAiSettings`), `ai-ops.service.ts` (`onboardingChecklist`, `ONBOARDED_STATUSES`, `aiDashboard`).
  - `backend/src/services/consent.service.ts`: `messagingDecision`, `optOutPatient`, `isStopMessage`.
  - `backend/src/services/template.service.ts`: `pickTemplate`, `sendTemplateToLead` (Meta template outside 24h, honest `FAILED` + `uncertain`), `TEMPLATE_VARIABLES`, `assertKnownVariables`, `toMetaBody`, `generateTemplate`.
  - `backend/src/services/followup-message.service.ts`: `conversationForLead`, `renderMessage`.
  - `backend/src/services/integration.service.ts`: `processInboundMessage` (the inbound hook point: STOP → opt-out, `onPatientReply`, `queueInboundForAi`), `processInboundLead`, `handleWebsiteLead`, `importFormLeadEmail`, `sendViaChannel`, `isConnected`, `getCredentials`.
  - `backend/src/services/lead.service.ts`: `createLead`, `updateLead`, `changeStatus`, `assignLead`, `logActivity`, `syncNextFollowUp`, `findDuplicatePatient`, `STATUS_LABEL`, `CONVERTED`, `INACTIVE`.
  - `backend/src/services/notification.service.ts` (`notify`, `notifyPermissionHolders`), `audit.service.ts`, `document.service.ts` (`storeUploadedFiles`), `realtime/socket.ts` (`realtime.leadEvent`, `realtime.toUser`, `realtime.conversationEvent`).
  - `backend/src/utils/`: `timezone.ts` (`patientTimeZone`, `localTime`, `inWindow`, `nextSendTime`), `phone.ts` (`normalizePhone`, `normalizeEmail`), `crypto.ts` (AES-256-GCM `encryptJson`/`decryptJson`, `hmacSha256Hex`, `safeEqual`), `sequence.ts` (human-readable codes), `errors.ts` (`ApiError`), `response.ts`, `pagination.ts`.
  - Controllers: `arrival.controller.ts` (arrivals, treatment plans, visa letters), `conversation.controller.ts`, `lead.controller.ts`, `ai.controller.ts`, `hospital.controller.ts`.
  - Routes: `backend/src/routes/index.ts` (mounts `/leads`, `/conversations`, `/followups`, `/patients`, `/documents`, `/hospitals`, `/doctors`, `/arrivals`, `/ai`, `/copilot`, journey routes `/leads/:id/treatment-plans`, `/treatment-plans/:id`, `/leads/:id/visa-letters`, `/visa-letters/:id`). Public, unauthenticated routes go **above** `apiRouter.use(authenticate)` with `publicLinkLimiter`.
  - `backend/src/server.ts`: boot order (`ensureDefaultRules`, `registerAiJobs`, `registerFollowUpJobs`, `startReminderScheduler`, `startJobWorker`).
  - `backend/src/docs/openapi.ts`: OpenAPI 3.1.

- **Frontend files**
  - `frontend/src/App.jsx` (routes, `guard(el, perms)`), `layouts/AppLayout.jsx` (sidebar nav groups with `perms` and badges).
  - `pages/settings/SettingsPage.jsx` (tabs: profile, team, channels, ai, catalogues, audit) + `pages/ai/AiSettingsTab.jsx`.
  - `pages/inbox/InboxPage.jsx`, `pages/channels/ChannelPage.jsx`, `pages/leads/LeadDetailPage.jsx`, `LeadsPage.jsx`, `LeadActions.jsx`, `pages/ai/LeadAiPanel.jsx`, `AiInboxPage.jsx`, `AiTasksPage.jsx`, `AiTemplatesPage.jsx`, `AiDashboardPage.jsx`, `pages/arrivals/ArrivalsPage.jsx`, `pages/hospitals/*`, `pages/pipeline/PipelinePage.jsx`, `pages/followups/FollowUpsPage.jsx`, `pages/dashboard/OverviewPage.jsx`.
  - `contexts/RealtimeContext.jsx` (Socket.IO), `constants/crm.js`.

- **Tests**
  - `backend/tests/*.test.ts` (Vitest + Supertest; helpers in `tests/helpers.ts`: `userWithToken(roleKey)`, `makeUser`, `sourceId`). They run against `TEST_DATABASE_URL`, and the setup refuses any DB whose name lacks `test`.
  - Unit tests that need no DB are listed in `backend/vitest.unit.config.ts` → **add new unit test files to its `include` array**.
  - Commands: `cd backend && npm run typecheck && npm test` (plus `npm run test:unit`); `cd frontend && npm run lint && npm test && npm run build`.

---

### 3. Target Architecture

```mermaid
flowchart LR
    E["Domain events\n(lead, message, plan,\narrival, payment, feedback)"] --> BUS["Event bus\n(services/automation/events.ts)"]
    BUS --> RE["Rules engine\n(AutomationRule)"]
    RE -->|"Immediate"| RUN["Executor + guardrails\n(pause/dry-run, consent,\n24h window, send window,\nrate caps, sensitive case)"]
    RE -->|"Delayed / T-N"| Q["Existing Job queue\n(PostgreSQL + SKIP LOCKED)"]
    SCAN["Scanners\n(advisory lock + per-day keys)"] --> Q
    Q --> WORKER["startJobWorker()"]
    WORKER --> RUN
    RUN --> AI["Claude (ai-client.service)\noptional, graceful fallback"]
    RUN --> MSG["template.service / sendViaChannel\n(honest delivery)"]
    RUN --> APR["AutomationApproval / AiDraft\n(human review)"]
    RUN --> LOG["AutomationRun log\n+ LeadActivity + Socket.IO + AuditLog"]
```

**Core design invariants (non-negotiable):**

1. **Honest delivery.** Send only through `sendTemplateToLead` / `sendViaChannel` / `sendDraft`. Never record `SENT` when a channel is disconnected (`isConnected` false), when the WhatsApp 24h window has closed and no Meta-`APPROVED` template exists, or when the provider rejected the message. Record the run as `SKIPPED` with an exact machine-readable reason (`CHANNEL_NOT_CONNECTED`, `OUTSIDE_24H_NO_TEMPLATE`, `CONSENT_REQUIRED`, `OPTED_OUT`, `NO_TEMPLATE`, `RATE_CAPPED`, `DRY_RUN`, `SENSITIVE_CASE`, `PAUSED`, `MISSING_DATA:<field>`). Possibly-delivered failures throw `UncertainOutcomeError` → `NEEDS_REVIEW`, never an automatic resend.
2. **Idempotency everywhere.** Every job and every `AutomationRun` has a deterministic key enforced by a PostgreSQL unique constraint. Examples:
   - `auto:welcome:${leadId}`
   - `auto:tp:${planId}:d3`
   - `auto:tp:${planId}:expiry`
   - `auto:arrival:${arrivalId}:${expectedArrivalDate.toISOString().slice(0,10)}:t7`

     Include the date so a rescheduled arrival gets new reminders.
   - `auto:due:${dueId}:d3`
   - `auto:digest:morning:2026-12-24`
   - `auto:wish:birthday:${patientId}:2026`

   Restarts, redeploys and double clicks must never send twice.
3. **Concurrency safety.** Jobs are already claimed with `FOR UPDATE SKIP LOCKED`. Wrap every periodic scanner in `pg_try_advisory_lock(hashtext('auto:<scanner>'))` (release it in `finally`), **and** rely on per-day idempotency keys, so two instances or overlapping ticks never double-plan.
4. **Cancel on state change.** When a lead changes status, a patient replies, a plan is accepted, rejected or expires, an arrival date changes or the arrival is cancelled, a due is paid or cancelled, or the patient opts out, cancel every stale `QUEUED` automation job tied to that entity with a `cancelReason`. Every send-type handler **also re-checks** at run time that its reason still holds, as `stillDue()` does in `followup-engine.service.ts`.
5. **Non-blocking mutations.** Emit events **after** the primary transaction commits (`setImmediate`/`queueMicrotask`, or enqueue a job inside the transaction with the same `tx`). A failing automation must never fail or roll back the user's request (creating a lead, sharing a plan, recording a payment). Failures go to `AutomationRun` and the UI.
6. **No leakage of secrets, PII or health data.**
   - Never log the Claude API key, channel tokens, SMTP/OAuth secrets, or full passport numbers.
   - `AutomationRun.details` and `AutomationApproval.payload` are sanitised. Passport and national-ID numbers are stored **masked** (`••••1234`), with the full value only in an `encryptJson` field used when the approval is applied. Note that `Patient.passportNumber` is plaintext today; flag this to the owner and do not make it worse.
   - Medical reports and attachments go to Claude only when `ai.documentParsing` is enabled, and only the minimum needed. Never send them to any other third party.
   - AI-parsed payments, passport data, arrival details and patient merges always create a **pending `AutomationApproval`**. Nothing changes until a person approves.
7. **Consent and anti-ban guards.**
   - `messagingDecision(consent, purpose)` gates every send. **REPLY** (we are answering a patient who wrote first, such as the welcome, off-hours reply or contact ask) needs consent ≠ `OPTED_OUT`. **OUTREACH** (plan follow-ups, feedback, referral, greetings, re-engagement, campaigns) needs `OPTED_IN`. **TRANSACTIONAL** (a new purpose to add: appointment and visit logistics, receipts, refunds, urgent advisories for an upcoming or current visit) needs consent ≠ `OPTED_OUT`. Nothing is ever sent to an `OPTED_OUT` patient.
   - **Meta 24-hour window** (`Conversation.lastInboundAt`): inside 24h, free text is allowed. Outside 24h, WhatsApp must use an `APPROVED` `MessageTemplate` with `metaTemplateName`; otherwise skip with `OUTSIDE_24H_NO_TEMPLATE` and create a task. Instagram/Messenger outside 24h → skip cleanly and create a follow-up task to reach the patient by WhatsApp, email or phone.
   - **Send window**: reuse `AiSettings.sendWindowStart/End` in the **patient's** time zone (`patientTimeZone` + `nextSendTime`). Non-urgent jobs throw `DeferJobError(nextSendTime)`. Only urgent advisories and the off-hours/welcome auto-reply (which answers a message the patient just sent) may skip the window.
   - **Rate caps**: maximum automated messages per patient per rolling 24h (default 3; covers *all* engines, including existing follow-ups and AI auto-replies) and maximum global WhatsApp automated sends per hour (default 120). Excess jobs are deferred, not dropped.
8. **Backward compatibility.** Existing routes, tests, `FollowUpRule` behaviour, `AiSettings` shape and job types (`ai.*`, `fu.*`) keep working. New columns are nullable or have safe defaults. New job types use the `auto.` prefix.
9. **Medical safety and dignity.**
   - Automated text comes only from staff-approved templates, or from AI drafts that follow `SAFETY_RULES`.
   - Any inbound reply to an automated message runs through the existing `analyzeMessage` → `afterAnalysis` path, so symptoms and emergencies are handed to a person.
   - Add `Lead.sensitiveCase Boolean @default(false)` (staff toggle: adverse outcome, bereavement, complaint, legal). When true, **all** feedback, referral, greeting, anniversary, re-engagement and campaign automations are skipped (`SENSITIVE_CASE`). Set it automatically when a 1–3★ rating arrives or a `COMPLAINT` / `PAYMENT_DISPUTE` handoff is raised. Retention automations also require arrival status `DISCHARGED`/`DEPARTED` and no open handoff.

---

### 4. Database Schema Changes (`backend/prisma/schema.prisma`)

Create one additive migration per phase under `backend/prisma/migrations/<timestamp>_<name>/migration.sql` (follow the existing naming, such as `20261222120000_ai_foundation`). Names: `automation_foundation`, `automation_sales`, `automation_ai`, `automation_accounts_care`, `automation_retention`. They must be fast and non-destructive, because `prestart.js` runs `prisma migrate deploy` on boot.

1. **New enums**
   - `AutomationTrigger`: `LEAD_CREATED`, `LEAD_STATUS_CHANGED`, `LEAD_UNTOUCHED`, `MESSAGE_RECEIVED`, `PLAN_SHARED`, `PLAN_VIEWED`, `PLAN_EXPIRING`, `PLAN_DECIDED`, `ARRIVAL_CONFIRMED`, `ARRIVAL_STATUS_CHANGED`, `HOSPITAL_REQUEST_RESPONDED`, `PAYMENT_RECEIVED`, `PAYMENT_DUE`, `REFUND_PROCESSED`, `PARTNER_ENTRY_DUE`, `FEEDBACK_SUBMITTED`, `MANUAL_BROADCAST`, `SCHEDULED_DAILY`
   - `AutomationRunStatus`: `SUCCESS`, `SKIPPED`, `FAILED`, `DRY_RUN`, `PARTIAL`, `PENDING_APPROVAL`
   - `ApprovalStatus`: `PENDING`, `APPROVED`, `REJECTED`, `EXPIRED`
   - `LeadTier`: `HOT`, `WARM`, `COLD`
   - Accounts (Phase 3): `PaymentDueStatus` (`OPEN`, `PARTIALLY_PAID`, `PAID`, `CANCELLED`, `WAIVED`), `PaymentDirection` (`RECEIVED`, `REFUND`), `PaymentStatus` (`PENDING`, `PROCESSED`, `FAILED`), `PaymentMethod` (`WIRE`, `CARD`, `UPI`, `CASH`, `MONEY_TRANSFER`, `OTHER`), `Payee` (`COMPANY`, `HOSPITAL`), `InvoiceStatus` (`DRAFT`, `PENDING_APPROVAL`, `ISSUED`, `CANCELLED`), `PartnerEntryKind` (`HOSPITAL_COMMISSION_RECEIVABLE`, `VENDOR_PAYABLE`), `PartnerEntryStatus` (`OPEN`, `SETTLED`, `WRITTEN_OFF`)
   - `HospitalRequestKind`: `OPINION_ESTIMATE`, `VISA_INVITATION`, `ADMISSION`. `HospitalRequestStatus`: `DRAFT`, `PENDING_APPROVAL`, `SENT`, `RESPONDED`, `CANCELLED`, `FAILED`

2. **Extend the existing `Job` model** (no new queue table). Add these nullable columns:
   - `entityType String?` (`Lead` | `Patient` | `TreatmentPlan` | `PatientArrival` | `PaymentDue` | `Payment` | `PartnerLedgerEntry` | `Feedback` | `System`)
   - `entityId String?`
   - `ruleId String?` (FK `AutomationRule`, `onDelete: SetNull`)
   - `cancelReason String?`

   Add `@@index([entityType, entityId, status])`. Add `cancelQueuedJobsForEntity(entityType, entityId, reason, db, types?)` next to `cancelQueuedJobsForPatient`.

3. **New models**
   - `AutomationRule`:
     - columns: `id`, `key String @unique` (built-in rules), `name`, `description?`, `trigger AutomationTrigger`, `isSystem Boolean @default(false)`, `isActive Boolean @default(true)`, `priority Int @default(100)`
     - `conditions Json`: declarative AND/OR predicates such as `channel`, `sourceId`, `treatmentCategory`, `statusFrom`/`statusTo`, `patientCountry`, `minEstimatedValueInr`, `ratingRange`, `insideOfficeHours`, `hasPhone`, `consent`
     - `actions Json`: an ordered array of `SEND_TEMPLATE`, `CREATE_TASK`, `SET_PRIORITY`, `ASSIGN_OWNER`, `NOTIFY_STAFF`, `SCHEDULE_JOB`, `CANCEL_JOBS`, `AI_EXTRACT`, `AI_SCORE`, `CREATE_CHECKLIST`, `HOSPITAL_REQUEST`, `ISSUE_INVOICE`, `SEND_FEEDBACK_REQUEST`, `GENERATE_REFERRAL`
     - `delayMinutes Int @default(0)`, `requireApproval Boolean @default(false)`, `createdById?`, `createdAt`, `updatedAt`
     - `@@index([trigger, isActive, priority])`
   - `AutomationRun`: `id`, `idempotencyKey String? @unique`, `ruleId?` (FK, `SetNull`), `jobId String?`, `trigger String`, `entityType?`, `entityId?`, `leadId String?`, `status AutomationRunStatus`, `reason String?` (machine code from invariant 1), `summary String`, `details Json?` (sanitised), `error String?`, `durationMs Int?`, `dryRun Boolean @default(false)`, `costUsd Decimal @default(0) @db.Decimal(12,6)`, `createdAt @default(now())`. Indexes: `[createdAt]`, `[status, createdAt]`, `[entityType, entityId]`, `[leadId, createdAt]`, `[ruleId, createdAt]`.
   - `AutomationApproval`: `id`, `kind String` (`PAYMENT_SUGGESTION` | `PASSPORT_SUGGESTION` | `ARRIVAL_SUGGESTION` | `PATIENT_MERGE` | `HOSPITAL_REQUEST` | `INVOICE_ISSUE` | `BROADCAST` | `LEAD_FIELDS`), `entityType`, `entityId`, `leadId String?`, `title`, `payload Json` (sanitised), `secretPayload String?` (`encryptJson`, never returned by the API), `status ApprovalStatus @default(PENDING)`, `requestedByRunId String?`, `reviewedById String?`, `reviewedAt DateTime?`, `note String?`, `expiresAt DateTime?`, `createdAt`. Indexes: `[status, createdAt]`, `[leadId]`. **Patient replies stay in `AiDraft`**, not here.
   - `AutomationSettings` (single row, `id @default("default")`): `config Json`, validated and filled with defaults by a Zod schema in `automation-settings.service.ts`, plus `updatedById?`, `updatedAt`. See §5 for the shape.
   - `HospitalRequest`: `id`, `leadId` (FK, Cascade), `hospitalId` (FK, Restrict), `kind HospitalRequestKind`, `status HospitalRequestStatus @default(DRAFT)`, `conversationId String?`, `documentIds String[]`, `requestedAt?`, `respondedAt?`, `requestedById?`, `error?`, `createdAt`, `updatedAt`. Indexes: `[leadId]`, `[hospitalId, status]`.
   - `Feedback` (Phase 4): `id`, `leadId` (FK), `patientId`, `tokenHash String @unique`, `rating Int?` (1–5), `comment String?`, `submittedAt?`, `externalReviewSentAt?`, `escalatedAt?`, `referralCode String? @unique`, `referralSentAt?`, `expiresAt`, `createdAt`. Index: `[leadId]`.
   - Accounts (Phase 3):
     - `PaymentDue`: `id`, `leadId` (FK), `label`, `payee Payee`, `currency String @default("INR")`, `amount Decimal @db.Decimal(14,2)`, `dueDate DateTime @db.Date`, `status PaymentDueStatus @default(OPEN)`, `createdById?`, timestamps. Index: `[status, dueDate]`.
     - `Payment`: `id`, `leadId` (FK), `dueId String?` (FK), `direction PaymentDirection`, `status PaymentStatus @default(PROCESSED)` (refunds start `PENDING`), `currency`, `amount Decimal @db.Decimal(14,2)`, `method PaymentMethod`, `reference String?` (UTR/SWIFT/txn id), `receivedAt DateTime`, `receiptNo String? @unique` (from `Sequence`, e.g. `RC-000123`), `receiptDocumentId String?`, `recordedById?`, `notes?`, timestamps. Index: `[leadId, receivedAt]`.
     - `Invoice`: `id`, `leadId`, `invoiceNo String @unique` (`INV-000045`), `currency`, `subtotal`, `taxLabel String?`, `taxRatePercent Decimal @db.Decimal(5,2) @default(0)`, `taxAmount`, `total`, `status InvoiceStatus`, `issuedAt?`, `documentId?`, `createdById?`, timestamps.
     - `PartnerLedgerEntry`: `id`, `kind PartnerEntryKind`, `leadId String?`, `hospitalId String?`, `vendorName String?`, `description`, `currency`, `amount`, `dueDate DateTime @db.Date`, `status PartnerEntryStatus @default(OPEN)`, `settledAt?`, `reference?`, timestamps. Index: `[status, dueDate]`.

4. **Additive fields on existing models**
   - `Lead`: `leadScore Int?`, `leadTier LeadTier?`, `leadScoreReason String?`, `leadScoredAt DateTime?`, `aiExtracted Json?` (sanitised extraction + per-field provenance `{ field: { value, source: "AI" | "HUMAN", at } }`), `aiExtractedAt DateTime?`, `contactRequestedAt DateTime?`, `sensitiveCase Boolean @default(false)`, `referredByLeadId String?`, `referralCode String?`. Add `@@index([leadTier])`.
   - `TreatmentPlan`: `validUntil DateTime?`, `publicTokenHash String? @unique`, `firstViewedAt DateTime?`, `viewCount Int @default(0)`, `tier String?` (`STANDARD` | `PREMIUM` | `SUPER_SPECIALTY`), `aiGenerated Boolean @default(false)`, `costBreakdown Json?`.
   - `PatientArrival`: `checklistCreatedAt DateTime?`, `pickupDriverName String?`, `pickupDriverPhone String?`, `pickupVehicleNumber String?`, `pickupPoint String?`, `pickupTime DateTime?`, `flightNumber String?`.
   - `VisaInvitationLetter`: `requestedAt DateTime?` (set by the hospital request).
   - `MessageTemplate`: `automationKey String?` with `@@index([automationKey, channel, language])`. `pickTemplate` gains an optional `automationKey` lookup that falls back to `purpose`.
   - `Message`: `automationSource String?` (`"auto:<ruleKey>"`, `"fu"`, `"ai"`), used by the per-patient rate cap and the digest. Set it in every automated send path, including the existing `fu.send` and `ai.send`.
   - `Hospital`: `tier String?` (`STANDARD` | `PREMIUM` | `SUPER_SPECIALTY`), used by the 3-tier plan draft.

5. **Template variables** (`template.service.ts`): extend `TEMPLATE_VARIABLES` with `hospital`, `doctor`, `city`, `arrivalDate`, `admissionDate`, `coordinatorName`, `coordinatorPhone`, `pickupTime`, `pickupPoint`, `driverName`, `driverPhone`, `vehicleNumber`, `flightNumber`, `planLink`, `planExpiry`, `amount`, `currency`, `paid`, `balance`, `dueDate`, `receiptNo`, `refundReference`, `feedbackLink`, `reviewLink`, `referralCode`, `advisory`, `missingDocuments`, `officeOpensAt`. Teach `renderMessage` to fill them from a context object, and keep the WhatsApp order `{{1}}, {{2}}…` by appearance. A template whose variable resolves to empty is **not sent**: skip with `MISSING_DATA:<var>`.

6. **Permissions** (`backend/src/config/permissions.ts`): add the following. SUPER_ADMIN and ADMIN get them automatically through `ALL`. `syncNewPermissions` adds them to existing databases.
   - `automation.read`: "View automations, queue and logs". Grant to SALES_DIRECTOR, SALES_MANAGER and PATIENT_COORDINATOR.
   - `automation.manage`: "Configure automation rules, settings and broadcasts". Grant to SALES_DIRECTOR.
   - `automation.approve`: "Approve or reject automation suggestions". Grant to SALES_DIRECTOR, SALES_MANAGER and PATIENT_COORDINATOR (coordinators approve arrival and passport suggestions; payment suggestions need `accounts.manage` in addition).
   - `automation.broadcast`: "Send patient advisories". Grant to SALES_DIRECTOR and PATIENT_COORDINATOR.
   - `accounts.read`: "View payments, invoices and partner ledger". Grant to SALES_DIRECTOR and SALES_MANAGER.
   - `accounts.manage`: "Record payments and refunds, issue invoices". Grant to SALES_DIRECTOR.

7. **Seeded data** (`backend/prisma/seed.ts`, idempotent `upsert`, never overwriting a template or rule a user has edited):
   - **Templates** (one row per `automationKey` × channel; GMAIL rows `active`; WHATSAPP rows `metaStatus: NOT_SUBMITTED` so they are never sent until an admin marks them `APPROVED` with a `metaTemplateName`; INSTAGRAM/FACEBOOK rows for use inside the 24h window), in English. Staff add other languages through the existing `generateTemplate`. Keys:
     - `welcome_lead`, `off_hours_reply`, `ask_whatsapp_number`
     - `tp_followup_d1`, `tp_followup_d3`, `tp_followup_d7`, `tp_viewed_prompt`, `tp_expiry_reminder`
     - `pre_visit_t7`, `pre_visit_t3`, `pre_visit_t1`, `in_treatment_checkin`, `post_discharge_checkin`
     - `payment_reminder`, `payment_receipt`, `refund_processed`
     - `feedback_request`, `review_invite`, `low_rating_apology`, `referral_offer`
     - `wish_birthday`, `treatment_anniversary`, `festival_greeting`, `patient_advisory`

     Every body is short, warm and professional, uses `{placeholders}`, contains **no medical claims and no prices**, and ends with an opt-out hint ("Reply STOP to stop messages") on outreach templates.
   - **System `AutomationRule`s** for every built-in automation (`isSystem: true`), seeded by `services/automation/seedDefaults.ts` at boot (like `ensureDefaultRules`) without overwriting `isActive` or edited conditions.

---

### 5. Backend Module Design (`backend/src/services/automation/`)

Build small, cohesive, unit-testable modules:

- `automation-settings.service.ts`: Zod schema + defaults; `getAutomationSettings()` with a 30 s in-memory cache, invalidated on update; `updateAutomationSettings(patch, actorId)` (audit-logged). Pause, dry-run and the send window are **read from `automationState()`** and not duplicated. Default `config`:
  ```ts
  {
    enabled: true,                       // automation-only switch; AiSettings.globalPause still stops everything
    officeHours: { timezone: "Asia/Kolkata", days: [1,2,3,4,5,6], start: "09:30", end: "19:00", holidays: [] as string[] /* YYYY-MM-DD */ },
    rateLimits: { maxAutomatedPerPatientPer24h: 3, maxGlobalWhatsAppPerHour: 120 },
    welcome: { enabled: true, channels: ["WHATSAPP","INSTAGRAM","FACEBOOK","GMAIL","WEBSITE"], delaySeconds: 30 },
    offHours: { enabled: true, createMorningTask: true },
    statusTasks: { enabled: true, map: { REPORTS_PENDING: ["COLLECT_REPORTS"], REPORTS_RECEIVED: ["ASSIGN_HOSPITAL","SEND_QUOTE"], TP_SHARED: ["CALL_PATIENT"], VIL_PENDING: ["VISA_LETTER","COLLECT_PASSPORT"], VIL_SHARED: ["TRAVEL_DETAILS"] } },
    planFollowUp: { enabled: true, days: [1, 3, 7], expiryReminderHours: 24, defaultValidityDays: 30, publicLinkEnabled: true, viewedPromptEnabled: false },
    escalation: { enabled: true, untouchedOfficeHours: 4, autoReassign: false },
    seasonalReEngagement: { enabled: false },
    ai: { autoExtract: true, autoScore: true, suggestionsEnabled: true, contactAskEnabled: true, planDraftEnabled: true, documentParsing: false },
    arrivals: { checklistEnabled: true, checklistByCategory: {} as Record<string, string[]>, t7: true, t3: true, t1: true, inTreatmentCheckinDay: 2, postDischargeDays: [1, 7, 30] },
    hospitalRequests: { enabled: true, requireApproval: true, autoSend: false },
    accounts: { reminderDaysBefore: [7, 3, 1], autoReceipt: true, invoiceMode: "APPROVAL" as "OFF" | "APPROVAL" | "AUTO", taxLabel: "", taxRatePercent: 0, taxRegistrationNo: "", companyLegalName: "", companyAddress: "", partnerAlertDaysBefore: 2, commissionOverdueDays: 30, autoRefundNotification: true },
    feedback: { enabled: false, sendDaysAfterDischarge: 3, googleReviewUrl: "", trustpilotUrl: "", otherReviewUrl: "", lowRatingApology: true },
    referral: { enabled: false, delayDays: 10, codePrefix: "LWEREF", offerText: "" },
    wishes: { birthday: false, treatmentAnniversary: false, festivals: false, festivalCalendar: [] as { date: string; name: string; countries: string[]; templateKey: string }[] },
    digest: { morningEnabled: true, morningTime: "09:00", eveningEnabled: true, eveningTime: "20:00", recipientUserIds: [] as string[], channels: ["EMAIL"] as ("EMAIL" | "WHATSAPP")[] },
  }
  ```
- `events.ts`: a typed `emitAutomationEvent(trigger, ctx)`. It runs after commit, never throws to the caller, and logs failures to `AutomationRun`.
- `conditions.ts`: a **pure** predicate evaluator (no DB) for rule conditions, plus IST office-hours, holiday and next-opening math using `Intl.DateTimeFormat` (reuse `localTime` from `utils/timezone.ts`). Do not rely on the host's time zone. Must have 100% unit coverage.
- `guardrails.ts`: one `checkOutbound({ lead, patient, conversation, purpose, channel, urgent })` returning `{ ok: true, sendAt, mode: "FREE_TEXT" | "TEMPLATE" } | { ok: false, reason, defer?: Date }`. It checks, in order:
  1. `automationState()` (pause/dry-run)
  2. `settings.enabled`
  3. consent (`messagingDecision` + the new `TRANSACTIONAL` purpose)
  4. `lead.sensitiveCase` for outreach
  5. `aiMode === "OFF"` / `aiPausedAt` (automation off for this lead)
  6. channel connected
  7. 24h window vs approved template
  8. send window (patient time zone)
  9. per-patient and global caps

  Pure parts are unit-tested; DB reads are injected.
- `queue.ts`: thin helpers over `job-queue.service.ts`: `scheduleAutomation(type, payload, { key, runAt, entity, ruleId })`, `cancelForEntity(...)`, `withAdvisoryLock(name, fn)`. Handlers are registered with `registerJobHandler("auto.<name>", { crashSafe })`, with `crashSafe: false` for anything that sends.
- `rulesEngine.ts`: loads active rules per trigger (60 s cache, invalidated on CRUD), evaluates conditions, then executes or enqueues actions in order, writing one `AutomationRun` per action. With `requireApproval`, it creates an `AutomationApproval` instead of acting.
- `run-log.ts`: `recordRun()` with redaction (`redact()` strips tokens, emails→masked, phone→last 4, passport/ID patterns→masked).
- `ai.ts`: Claude features, using `callClaude` + `zodOutputFormat` + `z4` schemas, `effort: "low"` for extraction and scoring, `SAFETY_RULES` in every system prompt. Every output is validated with `safeParse`. It returns `{ ok: false, reason }` on a missing key, `AiRefusalError`, a schema mismatch or an API error (`describeAiError`), and never throws unhandled. Functions:
  - `extractLeadRequirements(leadId)`: merges into `Lead.aiExtracted` and fills empty `treatmentId` / `Patient.country` / `city` / `preferredLanguage` only where the provenance is not `HUMAN`.
  - `scoreLead(leadId)`: combines rule features (has reports, budget stated, treatment wanted within 60 days, responsiveness, channel) with the AI reason. The score is deterministic code plus an AI adjustment capped at ±15.
  - `suggestReplies(conversationId, language: "patient" | "en")`: 2–3 options, nothing persisted unless the staff member picks one and sends it through the normal composer.
  - `draftTreatmentPlans(leadId, tiers)` → `DRAFT` `TreatmentPlan` rows. Costs come from `plan-pricing.ts`.
  - `parseDocument(messageId | documentId, hint)` → typed suggestion + `AutomationApproval`. Uses Claude image/PDF input, enforces a size limit, and supports images and PDFs only.
- `plan-pricing.ts`: **pure** cost-range math from `Treatment.avgCostInr`, approved `PRICE` knowledge items, `durationDays`, hospital tier multipliers (from settings) and attendant/accommodation extras. Returns `{ lines, totalMinInr, totalMaxInr, assumptions }`. Unit-tested. If no approved price exists, it returns `null` and the draft says "Estimate to be confirmed by the hospital".
- `workflows/`:
  - `sales.ts`: welcome, off-hours, status tasks, plan follow-up sequence (and the `planFollowUps` skip for leads with an active plan sequence), plan viewed, plan expiry, contact ask + phone detection, untouched escalation, seasonal re-engagement.
  - `care.ts`: arrival checklist, hospital requests (+ the inbound-hospital-email guard in `processInboundMessage`), T-7/T-3/T-1, in-treatment check-in, post-discharge check-ins, advisory broadcast.
  - `accounts.ts`: due reminders, receipt PDF + confirmation, payment-status recalculation, invoice issue/approval + PDF, refund notification, partner ledger alerts. Uses `pdfkit`, and stores PDFs as `PatientDocument` (`RECEIPT` → use `INVOICE`/`OTHER` types or add `RECEIPT` to `DocumentType`).
  - `retention.ts`: feedback request, rating routing, `sensitiveCase` auto-flag, referral code + offer, birthday / treatment anniversary / festival greetings.
  - `digest.ts`: morning and evening digest data builder, an HTML email formatter and a plain-text WhatsApp formatter (WhatsApp only inside the recipient's 24h window or through an approved template).
- `seedDefaults.ts`: idempotent built-in rules.

**Scheduler integration.** Keep `startReminderScheduler` and `startJobWorker` exactly as they are, and add `startAutomationScanners()` in `server.ts` (cleared on shutdown). Each scanner runs under `withAdvisoryLock` and enqueues jobs with idempotency keys:
- `scanPlanExpiry`: every 15 min.
- `scanUntouchedLeads`: every 15 min, office-hours aware.
- `scanArrivals`: every 1 h. Covers T-7/T-3/T-1 by the arrival date in the **patient's** time zone, the in-treatment check-in and post-discharge check-ins.
- `scanPaymentsAndLedger`: every 1 h.
- `scanRetention`: daily. Feedback due, referral due, birthdays, treatment anniversaries and festivals, keyed per patient per year or per date.
- `scanDigest`: every 5 min. It fires once per IST date after `morningTime`/`eveningTime`, with key `auto:digest:${kind}:${YYYY-MM-DD}`.

**Never** decide "once a day" from in-memory timestamps. Always use a PostgreSQL idempotency key with the relevant local date, so restarts, redeploys and Hostinger idle wake-ups never skip or duplicate a run. Apply the same grace rule as `SEND_GRACE_MS`: a T-minus message that is more than 1 day late is skipped with `STALE`, never sent late in a burst.

**Event hooks (minimal, non-breaking edits):**
- `lead.service.ts` `createLead` (and the inbound paths `processInboundLead`, `handleWebsiteLead`, `importFormLeadEmail`, `ensureOpenLead` in `integration.service.ts`) → `LEAD_CREATED`. **Skip historical imports** (`silent: true`, `m.historical`), because imported old chats must never get a welcome message.
- `changeStatus`, `systemChangeStatus`, `advanceStatusIfBehind` → `LEAD_STATUS_CHANGED` (cancels stale jobs, creates status tasks).
- `processInboundMessage` (after the existing `onPatientReply`) → `MESSAGE_RECEIVED`: phone detection for the contact ask, plan-sequence cancellation, queueing AI extract/score (debounced per lead with key `auto:extract:${leadId}:${hourBucket}`), and the hospital-email guard.
- `arrival.controller.ts` treatment-plan create/update → `PLAN_SHARED` (status → `SHARED`; schedules the sequence and expiry reminder; cancels the previous plan's jobs) and `PLAN_DECIDED`. Arrival create/update → `ARRIVAL_CONFIRMED` / `ARRIVAL_STATUS_CHANGED` (date change → cancel and re-plan T-N jobs). Visa letter `ISSUED` → optional patient notice.
- New accounts controllers → `PAYMENT_RECEIVED`, `REFUND_PROCESSED`.
- New public routes → `PLAN_VIEWED`, `FEEDBACK_SUBMITTED`.
- `followup-engine.service.ts` `planFollowUps`: skip leads that have a queued `auto.tp_followup` job, and set `Message.automationSource = "fu"`.
- `ai-assistant.service.ts` `sendDraft`: set `automationSource = "ai"` when `autoSent`, and count it toward the rate cap.

---

### 6. API Endpoints

Responses use the existing envelope (`utils/response.ts`). Bodies, queries and params are validated with `validate({ ... })` and Zod. Mount `/api/automations` after `authenticate`:

- `GET /automations/overview` (`automation.read`): runs today by status, queued/deferred/`NEEDS_REVIEW` `auto.*` jobs, pending approvals, Claude status (from `checkAiConnection`, **never the key**), pause/dry-run state from `automationState()`, automation `enabled`, and the last tick time of each scanner.
- `GET /automations/settings` (`automation.read`) · `PATCH /automations/settings` (`automation.manage`).
- `GET /automations/rules` (`automation.read`) · `POST` · `PATCH /:id` · `DELETE /:id` (`automation.manage`; `isSystem` rules can be toggled and edited but not deleted → 409) · `POST /automations/rules/:id/test` (dry-run evaluation against a given `leadId`; returns the decision trace and sends nothing).
- `GET /automations/runs` (filters: `status`, `trigger`, `reason`, `entityType`, `entityId`, `leadId`, `from`, `to`, pagination) · `POST /automations/runs/:id/retry` (`automation.manage`; re-enqueues with a new key suffix `:retry:<n>`).
- `GET /automations/queue` (`auto.*` jobs filtered by `status`, `type`, `entityType`, `entityId`, `leadId`) · `POST /automations/queue/:id/cancel` · `POST /automations/queue/:id/run-now` (`automation.manage`; only `QUEUED` jobs; `NEEDS_REVIEW`/`FAILED` keep using the existing `POST /ai/jobs/:id/resolve`).
- `GET /automations/approvals` (`automation.read`) · `POST /automations/approvals/:id/approve` (body may edit the suggested fields) · `POST /automations/approvals/:id/reject` (`automation.approve`; payment kinds also need `accounts.manage`).
- `POST /automations/broadcast` (`automation.broadcast`): `{ filters, templateId | text, urgent, dryRun }`. `dryRun: true` returns the recipient count, the counts that would be skipped by reason, and 3 sample rendered messages. `dryRun: false` creates one idempotent job per recipient (`auto:broadcast:${broadcastId}:${leadId}`), spread across the rate cap. More than 50 recipients requires an approval from a second user.
- `POST /automations/digest/send-now` (`automation.manage`): `{ kind: "morning" | "evening", toSelf?: boolean }`.

CRM Assistant chat (existing router `/api/copilot`, permission `ai.chat`, always scoped to the signed-in user):
- `GET /copilot/chats?cursor=&limit=`: the user's chats, newest first (`{ id, title, updatedAt }`), with `meta.nextCursor`.
- `GET /copilot/chats/:id` (existing): one chat.
- `DELETE /copilot/chats/:id` (existing): delete one chat.
- `DELETE /copilot/chats` (new): clear all of the user's chats → `{ deleted: n }`.

Contextual endpoints on existing routers (existing permissions):
- `POST /leads/:id/ai-analyze` (`ai.review`): re-runs extraction and scoring. `PATCH /leads/:id/sensitive-case` (`leads.update`).
- `GET /leads/:id/automations` (lead read scope): queued `auto.*` jobs, recent runs and pending approvals for the lead.
- `POST /conversations/:id/ai-suggestions` (`inbox.reply` + `ai.review`): `{ language: "patient" | "en" }` → `{ suggestions: [{ text, tone }] }`.
- `POST /conversations/:id/messages/:messageId/ai-parse` (`inbox.reply`) and `POST /documents/:id/ai-parse` (`documents.read`) → suggestion + approval id.
- `POST /leads/:id/treatment-plans/ai-draft` (`leads.update` + `ai.review`): `{ tiers?: ["STANDARD","PREMIUM","SUPER_SPECIALTY"], hospitalIds?: string[] }` → created `DRAFT` plans.
- `POST /treatment-plans/:id/public-link` (`leads.update`): creates or rotates the token. The response contains the URL once; only `tokenHash` is stored.
- `POST /leads/:id/hospital-requests` · `POST /hospital-requests/:id/send` · `GET /leads/:id/hospital-requests` (`leads.update`).
- Accounts (`accounts.read` / `accounts.manage`): `GET|POST /leads/:id/payment-dues`, `PATCH /payment-dues/:id`, `GET|POST /leads/:id/payments`, `PATCH /payments/:id` (refund status), `GET /payments/:id/receipt` (PDF), `GET|POST /leads/:id/invoices`, `POST /invoices/:id/issue`, `GET /invoices/:id/pdf`, `GET|POST|PATCH /partner-ledger`.
- Public (above `authenticate`, `publicLinkLimiter`, token in the URL path, compared by hash with `safeEqual`; returns only non-sensitive fields; `noindex`): `GET /public/plans/:token` (plan summary, hospital and validity; **no** medical reports and no other patient data), `GET /public/feedback/:token`, `POST /public/feedback/:token` (`{ rating, comment }`, single submission).

Document every new route in `backend/src/docs/openapi.ts`, and describe the automation system in a new `docs/AUTOMATIONS.md`, covering what each automation does, its consent purpose, its template key and its settings.

---

### 7. Frontend UI Specifications

Follow the existing JSX conventions, the `components/ui` kit, the `useApi` + `api.js` patterns, `useAuth().can(perm)` gating, toast feedback and the indigo/slate styling. Every screen must work on mobile (the layout already supports it).

1. **Automations page** (`/automations`, nav item in the AI group of `AppLayout.jsx`, guarded by `automation.read`; also a link from Settings › AI Assistant):
   - **Header controls**: an automation On/Off switch; a read-only badge for AI pause and dry-run that links to Settings › AI Assistant, where they live; a Claude status badge; and a warning banner when dry-run is forced by `AI_DRY_RUN`.
   - **KPI cards** (`StatCard`): Run today, Queued, Skipped (top reason), Failed / Needs review, Pending approvals.
   - **Rules tab**: built-in and custom rules with an instant toggle and a plain-language summary ("When a treatment plan is shared → send *tp_followup_d1* after 1 day unless the patient replies"). Add/Edit modal with a declarative form for trigger, conditions and actions, an optional advanced JSON view, and "Test against lead…".
   - **Settings tab**: grouped form for office hours and holidays, rate caps, welcome and off-hours, status tasks, plan follow-up days and validity, escalation, AI toggles, visit messages, the checklist-by-treatment-category editor, hospital request approval, accounts and tax settings, feedback and review links, referral, greetings and festival calendar, and digest times and recipients.
   - **Approvals tab**: cards per kind with sanitised preview (masked passport, amount and currency, merge comparison), editable suggested fields, Approve / Reject.
   - **Queue tab**: upcoming `auto.*` jobs (type, lead, run at in IST + patient local time, status, defer reason) with Run now / Cancel.
   - **Logs tab**: searchable and filterable `AutomationRun` table with status and reason pills, expandable sanitised details, error text and a Retry button.
   - A note for Hostinger users: idle sleep pauses timers, so set up a 5-minute uptime ping to `/api/health`.
2. **Inbox** (`InboxPage.jsx` / `ChannelPage.jsx` composer):
   - **"Suggest replies"** button with a *Patient's language / English* toggle. Suggestions appear as chips, and clicking one inserts it into the composer. It **never auto-sends**.
   - **"Read with AI"** action on image/PDF attachments → preview of the extracted fields → "Create approval".
   - A clear banner when a WhatsApp/Instagram/Messenger conversation is outside the 24h window ("Only an approved template can be sent. Last patient message: 2 days ago").
3. **Lead detail** (`LeadDetailPage.jsx`, `LeadAiPanel.jsx`) and the **Leads list** (`LeadsPage.jsx`):
   - Lead tier badge (`HOT` / `WARM` / `COLD` + score, with the reason in a tooltip) on the detail page, plus a list column and filter.
   - An "AI-extracted details" card showing values and provenance, with "Apply to empty fields" and "Re-analyse".
   - An "Automations" strip: queued jobs for this lead (with Cancel), recent runs and pending approvals.
   - A "Sensitive case" toggle with an explanation of what it suppresses.
   - A Payments section (with `accounts.read`): dues, payments, refunds, invoices, and buttons to record, download a receipt or issue an invoice.
4. **Treatment plans** (the plan UI in lead detail):
   - **"AI draft plan"** button (single, or 3 tiers) → `DRAFT` plans shown with their cost breakdown and assumptions, which staff edit before sharing.
   - "Valid until" field, "Copy patient link", and a "Viewed n times / first viewed" indicator.
   - Hospital requests panel: create, preview the email and attachments, send (or "Awaiting approval"), and show status `SENT` → `RESPONDED`.
5. **Arrivals** (`ArrivalsPage.jsx`):
   - Pickup fields (driver, phone, vehicle, pickup point/time, flight number) on the arrival form, with a warning badge when T-1 is near and they are empty.
   - A checklist progress indicator per arrival.
   - **"Send advisory"** modal (`automation.broadcast`): filters for hospital, city, country, status and date range; template or custom text; urgent flag; **Preview count** (with skipped-by-reason breakdown and samples); then Confirm dispatch.
6. **CRM Assistant chat** (`components/CopilotChat.jsx`): header buttons **New chat** and **History**; a history panel with the chat list, per-chat delete and **Clear history** (with `ConfirmDialog`); the current chat highlighted; loading, empty and error states; a toast after clearing ("Chat history cleared"). Works at phone width inside the chat window.
7. **Public pages** (outside `AppLayout`, like `ConnectWhatsAppPage`): `/p/plan/:token` (read-only plan summary) and `/p/feedback/:token` (1–5 star rating + comment, then a thank-you that shows the review links for 4–5★ only). Minimal, accessible, mobile-first, `noindex`.

---

### 8. Deployment and Reliability Notes

- **Hostinger single-app hosting**: `prestart.js` runs `prisma migrate deploy` on boot, so keep migrations additive and fast. Idle sleep pauses `setInterval`. The idempotency keys and grace windows make catch-up safe, but recommend a 5-minute external uptime ping to `/api/health`, or a VPS or Docker setup.
- **Environment**: no new mandatory env vars. The Claude key stays in Settings › AI Assistant (encrypted) or `ANTHROPIC_API_KEY`. `AI_DRY_RUN=true` must force dry-run for automations too. The optional speech-to-text provider is configured in automation settings and stored encrypted with `encryptJson`.
- **Time zones**: store UTC. Staff-facing logic (office hours, escalation, digest, festival dates) runs in **`Asia/Kolkata`**. Patient-facing send timing (send window, T-N arrival days, birthdays) runs in the **patient's** time zone through `patientTimeZone`. Use `Intl.DateTimeFormat` only, never the host's local time.
- **Cost control**: AI extraction and scoring run once per lead per hour at most (debounced), use the `classify` model, and record `costUsd` on `AutomationRun`. Show AI cost today on the overview.

---

### 9. Mandatory Verification and Testing

Write the tests before you claim completion. Add every new DB-free unit test file to `backend/vitest.unit.config.ts`.

- **Unit tests** (`backend/tests/`, no DB):
  - `automation-conditions.test.ts`: predicates, IST office hours, holidays, next opening across weekends and holidays, and DST-free IST math.
  - `automation-guardrails.test.ts`: opt-out blocks everything; outreach needs `OPTED_IN`; transactional allowed with `UNKNOWN`; sensitive case blocks outreach; 24h window → template required; IG/FB skip outside 24h; send-window deferral in the patient's time zone; per-patient and global caps; dry-run.
  - `automation-ai.test.ts`: mocked `callClaude` returns; schema-mismatch handling; missing key → `{ ok: false }`; refusal handling; redaction of passport numbers, emails, phones and tokens; human-provenance fields never overwritten.
  - `automation-queue.test.ts`: idempotency-key construction (arrival-date-sensitive keys), grace/stale logic, cancel-on-state-change selection.
  - `plan-pricing.test.ts`: tier multipliers, missing approved price → `null`, decimal-safe INR math.
  - `template-variables.test.ts`: new variables, WhatsApp parameter order, an empty variable blocks the send.
- **Integration tests** (`backend/tests/automations.test.ts`, Supertest + test DB, dry-run on):
  - Rule CRUD + RBAC: `SALES_EXECUTIVE` gets 403 on `automation.manage`, `ADMIN` / `SUPER_ADMIN` are allowed, and deleting a system rule returns 409.
  - Creating a lead (API and inbound WhatsApp webhook) queues the welcome or off-hours job and logs a `DRY_RUN` `AutomationRun`. A historical import queues nothing.
  - Sharing a treatment plan queues the Day 1/3/7 jobs and the expiry reminder. An inbound reply cancels them. `planFollowUps` does not double-queue while the sequence is active.
  - An opted-out patient gets nothing. STOP cancels every queued `auto.*` job.
  - Arrival confirmation creates checklist tasks once. Changing `expectedArrivalDate` re-plans T-7/T-3/T-1. Missing pickup details at T-1 creates an urgent task instead of a message.
  - Feedback: rating 5 routes to the review link (dry-run); rating 2 flags `sensitiveCase` and notifies the manager.
  - Recording a payment creates a receipt number and PDF document. A refund reaching `PROCESSED` queues a notification.
  - Broadcast preview returns accurate counts without sending. Live dispatch creates idempotent jobs, and a second call creates no duplicates.
  - AI document parse creates a `PENDING` approval with a masked passport. Approving applies the fields; rejecting changes nothing.
  - Public plan and feedback tokens: an invalid token returns 404, and no sensitive fields are present in the response.
- **CRM Assistant chat tests** (extend `backend/tests/copilot.test.ts`): `DELETE /copilot/chats` deletes only the caller's chats and returns the count; another user's chats are untouched; deleting or opening another user's chat id returns 404; the history list is paginated and newest first; a user without `ai.chat` gets 403. Frontend test: New chat clears the window without deleting the old chat, and Clear history asks for confirmation.
- **Build checks (must pass with zero errors):**
  - `cd backend && npm run typecheck && npm run test:unit && npm test`
  - `cd frontend && npm run lint && npm test && npm run build`

---

### 10. Execution Protocol (follow strictly)

1. **Inspect first.** Read the files you will change. Check exact model, enum, function and route names against the real code; this prompt was written from it, but the code may have moved.
2. **Plan and report.** Before you edit anything in a phase, list the files you will touch in that phase.
3. **Implement phase by phase:** **Phase 0** (foundation: schema, settings, guardrails, queue helpers, rules engine, run log, approvals, Automations page shell) → verify → **Phase 1** → verify → **Phase 2** → verify → **Phase 3** → verify → **Phase 4** → verify. No half-wired stubs and no `TODO` placeholders. Every toggle in settings must actually control its feature.
4. **Do not regress existing behaviour.** The existing tests (`ai-foundation`, `ai-assistant`, `copilot`, `leads`, `webhooks`, `integrations`, etc.) must stay green after every phase.
5. **Update the docs**: `backend/src/docs/openapi.ts`, a new `docs/AUTOMATIONS.md`, and a short "Automations" section in `README.md`.
6. **Final summary.** Report:
   - the exact migrations added
   - the files created and modified
   - the test and build results, with output
   - any skipped item and why
   - the **manual setup checklist for the business owner**:
     - Claude API key, then turn dry-run off when ready
     - which WhatsApp templates to submit to Meta and mark `APPROVED`, with `metaTemplateName`
     - office hours and holidays
     - patient-language templates
     - Google / Trustpilot review URLs
     - referral offer
     - tax settings confirmed by Accounts
     - digest recipients
     - festival calendar
     - checklist-by-treatment-category map
     - the uptime ping
