# Deploying LWE CRM

The frontend is a static SPA (`dist/`), and the backend is a Node service that needs PostgreSQL and a writable folder for patient documents.

Recommended layout, one domain with a reverse proxy:

- CRM frontend: `https://your-domain.com`
- CRM API: `https://your-domain.com/api`
- API health: `https://your-domain.com/api/health`
- Socket.IO: `https://your-domain.com/socket.io`

## 1. Database

The backend uses Prisma with PostgreSQL, so Supabase is the database only; it does not host this Node.js API or CRM frontend. The production project is `LWE_CRM_Prod` (`ahcbraiwhlnlsbyqhggb`) in `ap-southeast-1` (Singapore). The separate `Postgres_New` project is unchanged.

In Supabase, open **Connect** and copy the PostgreSQL connection URI for this project. The direct host is `db.ahcbraiwhlnlsbyqhggb.supabase.co`; prefer the direct connection when the backend host supports it, otherwise use the session-mode pooler, not transaction mode, for Prisma migrations. Keep the password URL-encoded if it contains special characters, and require SSL. Add the URI as `DATABASE_URL` in the Hostinger backend environment settings. Do not put it in a `VITE_*` variable, frontend code, or source control. The browser talks only to the CRM API; it does not need a Supabase anon or service-role key.

The existing Prisma migration creates the CRM tables, relation tables, indexes, constraints, and enums. Apply it against the Supabase project from the backend directory:

```bash
cd backend
npx prisma migrate deploy
npm run db:seed
```

Apply migrations before the API serves traffic. `db:seed` is needed for a new database to add roles, permissions, catalogues, and the first Super Admin; set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` privately before running it. Do not run the demo seed in production. Use managed backups; the database contains patient health information. Keep database credentials backend-only and do not expose CRM tables through Supabase's Data API to browser clients.

## 2. Backend

```bash
cd backend
npm ci
npm run build                 # prisma generate + tsc → dist/
npm run db:release            # apply migrations, then seed roles/catalogues and create the first Super Admin
NODE_ENV=production npm start # node dist/server.js
```

Required environment (see `backend/.env.example`):

| Variable | Notes |
| --- | --- |
| `NODE_ENV=production` | enables secure cookies |
| `DATABASE_URL` | PostgreSQL connection string (Supabase URI when using Supabase); backend secret only |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | 32+ random chars each |
| `CREDENTIALS_ENCRYPTION_KEY` | 64 hex chars; **keep it stable**, because rotating it makes stored channel credentials unreadable |
| `CORS_ORIGINS` | e.g. `https://your-domain.com` |
| `PUBLIC_API_URL` | e.g. `https://your-domain.com` (used to display webhook URLs) |
| `TRUST_PROXY=1` | when behind nginx / a load balancer (correct client IPs for rate limits and audit) |
| `UPLOAD_DIR` | persistent volume for patient documents (not web-served) |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | bootstrap Super Admin; existing passwords are unchanged unless reset is explicitly enabled |
| `SEED_ADMIN_RESET_PASSWORD` | set to `true` only for a one-time intentional password reset |
| `COOKIE_SAMESITE` | leave unset (`lax`) on one domain; set `none` if the API is on a different site |

`npm start` applies pending Prisma migrations before starting the API. For a first production setup, set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in the backend environment, then run `npm run db:release` once from the backend directory. This creates the Super Admin if it does not exist. To intentionally reset an existing admin password, temporarily set `SEED_ADMIN_RESET_PASSWORD=true` in the backend environment and redeploy; startup runs the seed after migrations. Once the deploy succeeds, remove the flag and redeploy again. Existing passwords are otherwise left unchanged.

Never run `npm run db:seed:demo` in production. It refuses to run with `NODE_ENV=production` unless forced.

Run the API under a process manager (systemd, PM2, Docker, Render, Railway…). Keep a **single instance**, or add a Socket.IO Redis adapter before scaling horizontally, because the reminder scheduler runs in-process.

### Render API with Netlify frontend (recommended setup)

The API runs on Render; the frontend is on Netlify. Netlify proxies `/api/*` to Render, so the browser only talks to the Netlify domain: the login (refresh-token) cookie is first-party and is not blocked by Safari or Chrome third-party-cookie rules. Socket.IO cannot pass through Netlify's proxy, so it connects to Render directly with the access token.

**Render (API)** – use `render.yaml` (Render › New › Blueprint) or set the same values on an existing web service:

- Root directory `backend`, Node 22, region Singapore (same as Supabase)
- Build command `npm ci --include=dev && npm run build` (TypeScript is a dev dependency and Render sets `NODE_ENV=production`)
- Start command `npm start` (applies pending migrations first), health check path `/api/health`
- A paid instance with a **persistent disk** mounted at `/var/data` and `UPLOAD_DIR=/var/data/uploads`. Patient documents are stored on disk, and Render's normal filesystem is wiped on every deploy. The free plan also sleeps after inactivity, which delays Meta webhooks and stops the in-process reminder scheduler.
- Environment:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `PUBLIC_API_URL` | `https://<service>.onrender.com` (webhooks and OAuth callbacks go straight to Render) |
| `CORS_ORIGINS` | `https://<site>.netlify.app`, plus any custom domain; the first HTTPS origin is where Gmail OAuth returns |
| `COOKIE_SAMESITE` | `lax` |
| `TRUST_PROXY` | `2` (Netlify proxy + Render proxy) |
| `UPLOAD_DIR` | `/var/data/uploads` |
| `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CREDENTIALS_ENCRYPTION_KEY` | as before; keep `CREDENTIALS_ENCRYPTION_KEY` unchanged or saved channel credentials cannot be decrypted |

**Netlify (frontend)** – `netlify.toml` already builds `frontend/`. Set one environment variable and redeploy:

| Variable | Value |
| --- | --- |
| `API_ORIGIN` | `https://<service>.onrender.com` (no `/api`, no trailing slash) |

The build (`frontend/scripts/netlify-build.mjs`) sets `VITE_API_URL=/api`, points Socket.IO at `API_ORIGIN`, and writes the `/api/*` proxy rule. It fails with a clear message if `API_ORIGIN` is missing or malformed. Remove any old `VITE_API_URL` variable from Netlify.

*Alternative without the proxy:* leave `API_ORIGIN` unset, set `VITE_API_URL=https://<service>.onrender.com/api`, and on Render set `COOKIE_SAMESITE=none` and `TRUST_PROXY=1`. Logins then depend on third-party cookies and may not survive a page refresh in Safari.

**After deploying:** open `https://<site>.netlify.app/api/health` (through the proxy) and `https://<service>.onrender.com/api/health`; both should return `{"status":"ok","db":"ok"}`. Then log in on the Netlify site and refresh the page to confirm the session persists.

Provider URLs use the Render address (`PUBLIC_API_URL`): Meta webhook `https://<service>.onrender.com/api/webhooks/whatsapp`, Gmail OAuth redirect `https://<service>.onrender.com/api/channels/gmail/oauth/callback`, Twilio voice `https://<service>.onrender.com/api/webhooks/phone/twilio/voice`. The WhatsApp Embedded Signup JavaScript SDK domain and client links use the Netlify domain.

### Hostinger Node.js Web App (frontend and API)

Configure the app in hPanel with:

- Root directory: repository root (`.`), not `backend/`
- Node.js version: `22.x`
- Package manager: `npm`
- Build command: `none` (`npm install` runs the root postinstall script to build both apps)
- Entry file: `backend/dist/server.js` (if the application root is `backend/`, Hostinger will show `dist/server.js`; that skips the root install script that builds both frontend and backend)

The frontend is built into `backend/public/`; Express serves it at `/` and keeps the API at `/api`. Build output is generated during installation and is intentionally not committed. Add production environment variables in hPanel rather than uploading a `.env` file. Required at runtime: `DATABASE_URL` (Supabase), `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and `CREDENTIALS_ENCRYPTION_KEY`; also set `NODE_ENV=production`, `CORS_ORIGINS` to the Hostinger site origin, and `PUBLIC_API_URL` to the site URL. Before the first start, run `npx prisma migrate deploy` from the backend directory and run `npm run db:seed` once for a new database.

If Hostinger shows **503 Service Unavailable** for both `/` and `/api/health`, the Node process is not serving requests. Check the hPanel application/startup logs first; verify the app root, Node 22, entry file, and required environment variables above. A local `backend/.env` does not set Hostinger's runtime variables. After changing environment values or deploying a build, restart/redeploy the Node app and confirm `/api/health` returns `{"status":"ok","db":"ok"}`. If it still fails, use the first startup error in hPanel logs to identify the missing setting or database connection failure.

## 3. Frontend

```bash
cd frontend
npm ci
VITE_API_URL=/api npm run build    # same domain; or https://api.your-domain.com/api
```

For the Hostinger deployment described above, the built frontend and API are served on the same origin. The frontend defaults to `/api`; no Supabase browser key is needed.

## 4. nginx example (single domain)

```nginx
server {
  server_name your-domain.com;
  root /var/www/lwe-crm/dist;
  client_max_body_size 20m;

  location /api/      { proxy_pass http://127.0.0.1:4000; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme; }
  location /socket.io/ { proxy_pass http://127.0.0.1:4000; proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade"; proxy_set_header Host $host; }
  location /          { try_files $uri /index.html; }
}
```

## 5. Channel credentials still required

| Channel | What you need |
| --- | --- |
| WhatsApp | Meta app (`META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`) and either **Connect with Meta** (`META_APP_ID`, `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID`; see below) or a manually entered phone number ID + permanent System User access token |
| Instagram | Instagram business account ID + access token with messaging permission (same Meta app) |
| Facebook / Lead Ads | Page ID + Page access token with `leads_retrieval`, `pages_messaging`; subscribe the page to `leadgen` and `messages` |
| Gmail | Google Cloud OAuth client ID/secret, refresh token (`gmail.modify`), Pub/Sub topic + push subscription to `/api/webhooks/gmail?token=<GMAIL_PUBSUB_VERIFY_TOKEN>`, and a `users.watch` call |
| Phone | Webhook signing secret shared with your telephony provider (or a small relay) |

After saving credentials in **Settings › Channels**, use **Save & verify**. A channel shows Connected only when the provider confirms the credentials.

### WhatsApp: Connect with Meta (Embedded Signup with WhatsApp Business app coexistence)

This connects a number that is already in the WhatsApp Business app. The business keeps using the app on its phone (no logout, chats kept) while the CRM sends and receives through the Cloud API on the same number. The number owner completes Meta's popup and scans a QR code from the phone, so they can do it remotely from a one-time link.

One-time setup in the Meta app (developers.facebook.com):

1. The app must be a **Business** app with the WhatsApp product, onboarded as a **Tech Provider** (or Solution Partner), with Advanced Access to `whatsapp_business_management` and `whatsapp_business_messaging`. Embedded Signup for other businesses needs this.
2. **Facebook Login for Business › Configurations:** create a configuration for WhatsApp Embedded Signup and copy its **Configuration ID**.
3. **Facebook Login for Business › Settings:** add the CRM frontend's domain (for example the Netlify site) to **Allowed domains for the JavaScript SDK** and turn on Login with the JavaScript SDK. HTTPS is required.
4. **WhatsApp › Configuration › Webhooks:** callback URL `<PUBLIC_API_URL>/api/webhooks/whatsapp` with the verify token, then subscribe to the fields `messages`, `smb_message_echoes` (messages sent from the phone app), `history` (shared chat history) `smb_app_state_sync` (names saved in the phone's contacts) and `account_update` (the number was disconnected or reconnected).

In the CRM, open **Settings › Channels › WhatsApp** and save the **Meta App ID**, **Embedded Signup configuration ID**, **Meta App Secret** and **webhook verify token** (or set `META_APP_ID`, `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`). Then either:

- click **Connect WhatsApp Business app** when the number owner is with you, or
- click **Create link for client** and send the link. It opens `/connect/whatsapp` on the CRM frontend, needs no CRM login, works once and expires after 72 hours; creating a new link cancels the previous one.

On completion the backend exchanges Meta's code for a business token, checks that the phone number belongs to the selected WhatsApp Business account, subscribes the app to that account's webhooks, saves the phone number ID, token and account ID, verifies the connection and requests chat-history sync (Meta allows this only within 24 hours of onboarding). Shared history is stored in the inbox without creating leads, unread counts or notifications; threads that only have history are filed as Resolved until the contact writes again. Messages the business sends from the phone app are recorded as outbound messages.

**Test with a spare number first.** The CRM holds one WhatsApp number, and connecting another replaces it. Numbers in `WHATSAPP_PROTECTED_NUMBERS` (default: the clinic's main number, +91 99533 71400) can be neither connected nor replaced by Connect with Meta. This lock works in the CRM only: Meta's popup finishes its own onboarding before the CRM sees the number, so never enter or scan a protected number there. If the live CRM already uses the main number, test on a separate copy of the CRM with its own database. After the test, set the variable to an empty value to unlock the number. Any other connected number is replaced only when an admin ticks the box in Settings.

Test checklist (spare number on WhatsApp Business app 2.24.17 or newer):

1. Connect it, choose to share chats, and check that Settings shows the spare number as Connected.
2. Send a message to it from another phone: it appears in the CRM inbox.
3. Reply from the CRM: it arrives, and also shows in the phone app.
4. Reply from the phone app: it appears in the CRM as an outgoing message.
5. Check that old chats arrive.
6. On the phone, use **Settings › Account › Business Platform › Disconnect Account**: the CRM shows the channel as disconnected and notifies admins.

**Test copy that shares the Meta app with the live CRM.** Give it its own HTTPS address, database and secrets, and set `WHATSAPP_WEBHOOK_OVERRIDE=true`. Do not copy the live `.env`: with the live Gmail, Facebook or WhatsApp values the copy would act on live accounts. When a number is connected, the copy registers its own URL as the callback of that WhatsApp Business account; the app's callback URL and other accounts stay as they are.

- The test number needs its own WhatsApp Business account. The override covers a whole account, so the copy refuses one that also holds a protected number.
- Meta overrides `messages`, `smb_message_echoes`, `history` and `smb_app_state_sync`, but always sends `account_update` to the app's main callback URL. A disconnect from the phone therefore does not show by itself on the test copy: press **Save & verify** there, or try to send a message, to see that access has ended.
- Fields are subscribed for the whole app. Adding a missing field in the Meta app also applies to the live CRM.

Webhook events for numbers other than the connected one are ignored and listed in the integration log as `other_number`.

Limits set by Meta: the business must open WhatsApp Business on the phone at least every 14 days; group chats, disappearing and view-once messages are not available through the API; some linked devices may need re-linking. Check Meta's current coexistence documentation for country availability.

## 6. Ready-made deployment configs

| File | Purpose |
| --- | --- |
| `backend/Dockerfile` | API image; runs `prisma migrate deploy` then starts; health check on `/api/health`; documents on `/data/uploads` |
| `frontend/Dockerfile` + `frontend/nginx.conf` | Static frontend served by nginx, proxying `/api` and `/socket.io` to the API |
| `docker-compose.yml` + `.env.docker.example` | Whole stack (PostgreSQL + API + frontend) on one server |
| `.github/workflows/ci.yml` | CI: lint, tests and builds for frontend and backend (with a PostgreSQL service) |

Single-server Docker deployment:

```bash
cp .env.docker.example .env.docker      # fill secrets (openssl rand -hex 32)
docker compose --env-file .env.docker up -d --build
docker compose --env-file .env.docker exec api npm run db:seed   # first run only
curl http://localhost:8080/api/health
```

Put HTTPS in front (Caddy, Cloudflare, or certbot on the host nginx) before exposing it publicly.

## 7. Release checklist

- [ ] `npm run build` succeeds for frontend and backend
- [ ] `npx prisma migrate deploy` applied
- [ ] `GET /api/health` returns `{"status":"ok","db":"ok"}`
- [ ] Sign in from the deployed frontend works (refresh cookie survives a page reload)
- [ ] Live Stream badge on the dashboard is green (Socket.IO through the proxy)
- [ ] Demo data purged (`npm run db:purge-demo`) if it was ever loaded
- [ ] Backups configured for PostgreSQL and `UPLOAD_DIR`
