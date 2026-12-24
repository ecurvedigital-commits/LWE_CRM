# LWE CRM – Omnichannel Medical Tourism CRM

LWE CRM captures patient enquiries from **WhatsApp, Instagram, Meta Ads / Facebook, Gmail and phone** and follows every patient from first message through reports, treatment plan, visa invitation letter, arrival and treatment.

| Part | Stack | Folder |
| --- | --- | --- |
| Frontend | React 19, Vite 8, Tailwind CSS 4, React Router 7, Recharts, Lucide, Socket.IO client | `frontend/` |
| Backend | Node.js 22+, Express 5, TypeScript, PostgreSQL, Prisma 6, Zod, JWT, Socket.IO, Swagger | `backend/` |

The React app lives in `frontend/` and the API in `backend/`, each with its own package. For a combined Hostinger deployment, the repository-root package builds both and serves the React app and API from one Node.js app.

```
LWE_CRM/
├── package.json              # combined Hostinger Node app entry/build
├── scripts/build-hostinger.js
├── frontend/                # React app (Vite)
│   ├── src/
│   │   ├── components/          # UI kit (ui/index.jsx), ChannelIcon, StatusBadge, Brand
│   │   ├── layouts/AppLayout    # collapsible sidebar + top bar (search, quick add, notifications)
│   │   ├── pages/               # dashboard, inbox, channels, leads, pipeline, followups, arrivals, hospitals, reports, settings
│   │   ├── contexts/            # Auth, Toast, Realtime (Socket.IO)
│   │   ├── services/            # api.js (fetch client + token refresh), socket.js
│   │   ├── hooks/ utils/ constants/ routes/
│   │   └── __tests__/
│   ├── public/_redirects        # SPA routing
│   ├── index.html, vite.config.js, eslint.config.js, package.json
│   ├── .env.example
│   └── Dockerfile, nginx.conf   # static build served by nginx
├── backend/
│   ├── prisma/              # schema.prisma, migrations/, seed.ts, seed-demo.ts, purge-demo.ts
│   ├── src/
│   │   ├── config/          # env (validated), prisma, logger, permissions (role matrix)
│   │   ├── controllers/ routes/ services/ validators/ middleware/
│   │   ├── integrations/    # whatsapp, instagram, facebook (Lead Ads), gmail, phone adapters
│   │   ├── realtime/        # Socket.IO rooms + events
│   │   ├── docs/openapi.ts  # Swagger / OpenAPI 3.1
│   │   ├── app.ts / server.ts
│   └── tests/               # Vitest + Supertest integration tests
├── docs/                    # DEPLOYMENT.md, screenshots/
├── docker-compose.yml       # PostgreSQL + API + frontend on one server
├── netlify.toml             # Netlify builds frontend/
└── .github/workflows/ci.yml
```

## Run locally

Requirements: Node.js 22+ and PostgreSQL 14+.

```bash
cd backend
cp .env.example .env        # fill DATABASE_URL, JWT secrets, CREDENTIALS_ENCRYPTION_KEY, SEED_ADMIN_*
npm install
npx prisma migrate deploy    # or: npm run db:migrate (development)
npm run db:seed              # roles, permissions, lead sources, treatments, first Super Admin
npm run db:seed:demo         # OPTIONAL – fictitious demo data (flagged isDemo, shown with a banner)
npm run dev                  # API on http://localhost:4000 (docs: /api/docs)
```

In a second terminal:

```bash
cd frontend
npm install
cp .env.example .env.local   # VITE_API_URL=http://localhost:4000/api
npm run dev                  # http://localhost:5173
```

Generate secrets with `openssl rand -hex 32` (one each for `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` and `CREDENTIALS_ENCRYPTION_KEY`).

**Demo data** (only after `db:seed:demo`): sign in as `admin@demo.lwecrm.local`, `director@…`, `manager@…`, `sushmita@…`, `exec1@…`, `coordinator@…` with password `Demo@12345`. Remove all demo records with `npm run db:purge-demo`.

## Tests

```bash
cd backend && npm test       # integration tests against the lwe_crm_test database (TEST_DATABASE_URL)
cd frontend && npm test      # frontend unit tests
cd frontend && npm run lint
```

The backend test setup applies migrations to the test database and empties it first. It refuses to run against any database whose name doesn't contain `test`.

## Roles & permissions

Permissions are enforced in the API (`requirePermission` + record scoping), not only hidden in the UI. See `backend/src/config/permissions.ts`.

| Role | Highlights |
| --- | --- |
| Super Admin / Admin | everything, incl. users, channels, audit log |
| Sales Director | all leads, assign, delete, export, reports, catalogues, audit |
| Sales Manager | all leads, assign, export, reports |
| Sales Executive | **own leads only**, inbox, follow-ups |
| Patient Coordinator | all leads (update), arrivals, hospitals & doctors |

## Channel integrations

Each channel has an adapter in `backend/src/integrations`. Credentials are entered in **Settings › Channels**, where they are encrypted with AES-256-GCM, or supplied through env vars. A channel shows **Connected** only after a live call to the provider API succeeds. Without credentials it shows *Not connected*: replies through it are refused with a clear message, and internal notes and call logs still work.

| Channel | Webhook | Verification |
| --- | --- | --- |
| WhatsApp Cloud API | `POST /api/webhooks/whatsapp` (+ GET handshake) | `X-Hub-Signature-256` with `META_APP_SECRET` |
| Instagram Messaging | `POST /api/webhooks/instagram` | same |
| Facebook Messenger + Lead Ads | `POST /api/webhooks/facebook` | same; lead details fetched from Graph API |
| Gmail (Pub/Sub push) | `POST /api/webhooks/gmail?token=…` | `GMAIL_PUBSUB_VERIFY_TOKEN`; history fetched via Gmail API |
| Phone / IVR | `POST /api/webhooks/phone` | `X-LWE-Signature` HMAC with the phone webhook secret |

Inbound events are logged in `IntegrationLog`, de-duplicated on `(channel, eventId)` and matched to existing patients by phone or email. A lead is created automatically when the patient has no open lead. Failed events can be retried from Settings › Channels, and outbound calls retry on 429/5xx.

Sending file attachments through WhatsApp, Instagram, Facebook or Gmail isn't implemented yet. Files can be attached to internal notes and call logs, and they're saved to the patient's documents.

## Automations

The CRM can do routine follow-up work by itself. Every automation is a built-in rule you can switch off or narrow in **Automations**. Automations cover:

- **Enquiries:** instant first response, off-hours reply, tasks on status change, treatment plan follow-ups, escalation of unanswered leads.
- **AI:** enquiry details, Hot/Warm/Cold scoring, reply suggestions, 3-tier plan drafts, reading documents for approval.
- **Visits and care:** visit checklist, 7/3/1-day reminders with pickup details, care check-ins, hospital request emails, patient advisories.
- **Accounts:** payment reminders, numbered PDF receipts, invoices, refund notices, partner ledger alerts.
- **Retention:** feedback with review links, referral codes, greetings, morning and evening digest.

Safety rules that always apply:

- One pause switch and dry run for everything.
- Consent and STOP are respected.
- Sensitive cases get no marketing.
- WhatsApp's 24-hour rule is followed, with rate limits.
- Nothing gives medical advice.
- Human approval is needed for documents, merges, reports sent to hospitals, invoices and large advisories.

Each action is logged with its reason. To keep spam out of website-form leads, route forms through n8n first; see [docs/N8N.md](docs/N8N.md).

See [docs/AUTOMATIONS.md](docs/AUTOMATIONS.md) for what each one does and the setup checklist.

## API

Swagger UI: `GET /api/docs` · OpenAPI JSON: `GET /api/openapi.json` · Health: `GET /api/health`.
Responses are `{ success: true, data, meta? }` or `{ success: false, error: { code, message, details? } }`.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for production hosting.
