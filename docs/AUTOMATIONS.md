# Automations

LWE CRM can do routine follow-up work by itself: reply to new enquiries, create the next task, remind patients, send receipts, ask for feedback and more. This page explains what each automation does, the safety rules every automation follows, and how to set it up.

Everything is managed in **Automations** in the sidebar. You need the `automation.read` permission to see it and `automation.manage` to change it.

## Safety rules (apply to every automation)

- **Company layout on every email.** Emails to patients and hospitals carry the logo, a footer with the details from **Automations › Settings › Email design**, and, where it applies, a summary box, button and list of attached files. Replies in a running conversation use a light version with a small signature. The logo files are `backend/assets/email-logo.png` and `email-icon.png`; restart the server after replacing them. Staff reports keep their own layout.
- **CRM Assistant and patient details.** The assistant can add or correct a patient's phone, email, name, city and similar details (`update_patient`, permission `patients.write`). Every change waits for Confirm on a card that shows the name and phone. When several patients share a name, it is told to list them and ask which one.
- **One switch for everything.** **Settings › AI Assistant** holds *Pause all*, *Dry run* and the patient send window. Pausing there stops every automated message, including automations. *Automations › Settings › General* has a second switch that only turns automations off.
- **Dry run.** While dry run is on, every automated message is written to the activity log and the lead timeline as "recorded in dry-run (not sent)". Nothing reaches a patient. Use it to check wording before going live.
- **Consent.**
  - Patients who replied STOP are never messaged again.
  - Marketing messages (plan follow-ups, greetings, referral offers, review invitations) need the patient's opt-in.
  - Care, visit and payment messages go to anyone who has not opted out.
- **Sensitive case.** Use the switch on the lead page after a complaint, a difficult outcome or a bereavement. It stops feedback requests, greetings and marketing. Care, visit and payment messages continue. A rating of 1–3 stars turns it on automatically.
- **WhatsApp 24-hour rule.** Outside 24 hours since the patient's last message, WhatsApp only allows Meta-approved templates. Automation templates are seeded as *not submitted*. Until an admin submits them in **Templates** and marks them approved, those messages are skipped with the reason shown.
- **Rate limits.** By default an automation sends at most 3 messages per patient per 24 hours, and at most 120 WhatsApp messages per hour overall. Urgent messages are exempt.
- **No medical advice.**
  - Automations never diagnose or interpret reports.
  - Automations never promise outcomes, and never quote a price that is not in the approved knowledge base or the treatment catalogue.
  - A worrying reply ("pain", "fever", "unhappy"…) becomes an urgent task for the coordinator and is never given an automatic medical answer; in Auto mode the patient only gets a short acknowledgement.
- **People approve.** These wait in *Automations › Approvals* and change nothing until someone approves them:
  - everything the AI reads from a document;
  - patient merges;
  - medical reports going to a hospital;
  - invoices (in approval mode);
  - advisories to more than 50 patients, which need a second person.
- **Everything is logged.** *Automations › Activity log* has one row per action, with the reason when something was skipped. Phone numbers, emails and ID numbers are masked in the log.

## What each automation does

Each automation is a built-in rule in *Automations › Rules*. You can switch it off there, or narrow it with conditions such as channel, country, treatment or lead tier. Built-in rules cannot be deleted.

### New enquiries and sales

| Rule | What happens |
| --- | --- |
| Instant first response | A new enquiry from WhatsApp, Instagram, Messenger, email or the website gets a welcome within seconds, unless the AI has already answered. Leads created by staff are not messaged. |
| Off-hours morning task | A message outside office hours creates a call task for the next office morning. The patient is not told the team is offline; the AI answers as usual. |
| Tasks on status change | Moving a lead to a new stage creates the next task for the owner. For example, *Reports Pending* creates "Collect the patient's medical reports". |
| Treatment plan follow-ups | Follow-ups go out on day 1, 3 and 7 after a plan is shared. They stop when the patient replies or the plan is accepted or rejected. |
| Treatment plan viewed / expiry | The owner is told when the patient opens the plan link. A reminder goes out before the hospital estimate expires. |
| Untouched lead escalation | Managers are alerted when nobody answers a new lead within the office-hours limit. Reassigning it automatically is optional. |

### AI (Claude)

| Rule | What happens |
| --- | --- |
| AI enquiry details | Claude reads incoming messages and fills empty lead and patient fields: treatment, age, country, city and others. It never overwrites something staff typed. |
| Lead scoring | Leads are scored Hot, Warm or Cold. Hot leads are raised to high priority, unless staff set the priority themselves. |
| Ask for WhatsApp number | Instagram, Messenger, email and website leads are asked for a WhatsApp number. A number they reply with is saved. If it belongs to another patient, a merge waits for approval. |
| Reply suggestions | In the Inbox, Claude suggests 2–3 replies. Nothing is sent until a person sends it. |
| Draft plans with AI | On the lead's *Treatment Plans* tab, Claude drafts Standard, Premium and Super-specialty plans as DRAFT. Prices come only from approved knowledge or the treatment catalogue. |
| Read with AI | Off until an admin turns on *Document reading*, because the file is sent to Claude. Claude reads an image or PDF and proposes details for approval: payment, passport or ID, visit, insurance and document type. Medical reports are only filed, never interpreted. Voice notes are not transcribed. |

### Visits and care

| Rule | What happens |
| --- | --- |
| Visit checklist | When a visit is marked *Confirmed*, the coordinator gets tasks. The list depends on the patient: doctor appointment, admission slot, tests, ID, reports and payment for everyone; visa letter, passport, travel, pickup and accommodation for travellers; fitness reports for cardiac or cancer cases; donor documents for transplants. You can add your own items per treatment category in settings. It is created once per visit. |
| Visit reminders | Sent 7, 3 and 1 day before a **confirmed** visit. The day before, pickup details are sent only when all five are filled in: driver, phone, vehicle, point and time. If they are missing, the coordinator gets an urgent task instead. |
| Care check-in during the stay | Sent on day 2 of the hospital stay by default. |
| Post-discharge check-ins | Sent 1, 7 and 30 days after discharge. |
| Hospital requests | On the lead's *Hospital requests* tab, you email a hospital for an opinion and estimate, an invitation letter or an admission slot. The request waits for approval when medical reports are attached. Replies from the hospital's or doctor's email address are linked to the request and never create a patient or lead. |
| Patient advisories | The *Patient advisory* button on Patient Arrivals messages upcoming and current visits, for example about an OPD closure or changed visiting hours. You always see a preview first. More than 50 recipients needs a second person's approval. |

### Accounts

These are on the lead's *Payments* tab and on **Accounts** in the sidebar. They need the `accounts.read` or `accounts.manage` permission.

| Rule | What happens |
| --- | --- |
| Payment reminders | Sent 7, 3 and 1 day before a due date, with the total, the amount paid and the balance. |
| Payment receipt | Every received payment gets a receipt number (RC-000001…) and a PDF receipt filed in the patient's documents. The patient gets a confirmation. |
| Invoice on full payment | When all of a patient's LWE dues are paid, an invoice is drafted. It then waits for approval, is issued automatically, or is not created, depending on *invoice mode*. Invoice numbers (INV-000001…) are given only when the invoice is issued. Amounts include tax. The tax label, rate and registration number come only from settings. |
| Refund processed notice | When a refund is marked *processed*, the patient gets the amount, method and reference. |
| Partner ledger alerts | Accounts is alerted before vendor payments are due and when hospital commissions are overdue. |

### Retention and team

| Rule | What happens |
| --- | --- |
| Feedback after discharge | Sent some days after discharge, with a link to a 1–5 star page. A 4–5 star rating gets the review links you configured. A 1–3 star rating makes the case sensitive, creates an urgent call task, alerts managers and can send an apology. |
| Referral offer | Some days after a 5-star rating, the patient gets a personal code, such as LWEREF-7K2QX. A new enquiry that mentions the code is linked to them. |
| Greetings | Treatment anniversary and festival greetings, from the festival calendar by country. Only for patients who opted in, and never for sensitive cases. All are off by default. |
| New-lead alert | Every new lead is emailed and sent on WhatsApp to the owner as it arrives. Set the addresses, numbers and the approved WhatsApp template in *Automations › Settings › Owner updates*, then use *Send test*. The template needs five values: name, phone, source, message, lead number. Without a template, WhatsApp delivers only within 24 hours of the owner's last message to the business number. |
| Daily digest | A morning and evening summary for managers, in-app and by email through the connected Gmail account: new and unanswered leads, follow-ups, visits, approvals, payments and failures. *Send now* is in the settings. |

## Setting up (owner checklist)

1. **Run the database migrations** (`npx prisma migrate deploy`), then the seed. The seed adds the built-in rules and the automation templates without changing anything you edited.
2. **Keep dry run on** for the first days and read *Automations › Activity log*.
3. **Set office hours, holidays and the time zone** in *Automations › Settings*.
4. **Review the automation templates** in **Templates**. Every message has its own copy for WhatsApp, Instagram, Facebook and email. Edit the English wording; other languages are translated by the AI when a patient writes in them, and can be corrected there. To send WhatsApp templates outside 24 hours, submit them to Meta, then mark them approved.
5. **Accounts:** enter the company legal name, address, tax label, tax rate and registration number from your accounts team. Choose the invoice mode.
6. **Feedback:** add your Google, Trustpilot or other review link (https only) and switch feedback on. For referrals, set the code prefix and the offer text.
7. **Pickup details:** fill in driver, phone, vehicle, point and time on each arrival.
8. **Hospital emails:** make sure each hospital has an email address and a contact person. Doctors' emails help match their replies.
9. **Document reading:** switch it on only after you agree that patient documents may be sent to Claude.
10. **Permissions:** give `accounts.read` / `accounts.manage` to your accounts team, and `automation.broadcast` to people who may send advisories.
11. When the wording is right, **turn dry run off** in Settings › AI Assistant.

## For developers

- Code: `backend/src/services/automation/`.
  - `send.ts` — every guardrail.
  - `queue.ts` — idempotent jobs on the existing job queue.
  - `approvals.ts`
  - `run-log.ts` — redaction.
  - `workflows/*.ts`: `sales`, `ai`, `care`, `accounts`, `retention`, `documents`.
- Every automation runs as an `auto.*` job with a unique idempotency key, such as `auto:previsit:<arrival>:<date>:t1`. Overlapping scans, restarts or two servers create one job and send one message. Scanners hold a Postgres advisory lock.
- Patient links (plan and feedback) are built from the first `https` entry in `CORS_ORIGINS`. No new environment variable is needed.
- The only new dependency is `pdfkit`, for receipts and invoices.
- Known limitation: `Patient.passportNumber` is stored as plain text (existing behaviour). The document reader masks it everywhere except that field. Encrypting the column is recommended as a follow-up.
- Tests:
  - `backend/tests/automations.test.ts`, `automation-ai.test.ts`, `automation-care.test.ts`, `automation-retention.test.ts` and `automation-unit.test.ts`;
  - frontend tests next to the components.
  - Frontend tests need Node ≥ 22.19 (jsdom 31). On an older Node, run `npx -y node@24 node_modules/vitest/vitest.mjs run` in `frontend/`.
