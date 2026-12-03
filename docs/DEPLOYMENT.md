# Deploying LWE CRM

The frontend is a static SPA (`dist/`), and the backend is a Node service that needs PostgreSQL and a writable folder for patient documents.

Recommended layout, one domain with a reverse proxy:

- CRM frontend: `https://your-domain.com`
- CRM API: `https://your-domain.com/api`
- API health: `https://your-domain.com/api/health`
- Socket.IO: `https://your-domain.com/socket.io`

## 1. Database

Create a PostgreSQL 14+ database and user, then set `DATABASE_URL`. Use managed backups. The database holds patient health information.

## 2. Backend

```bash
cd backend
npm ci
npm run build                 # prisma generate + tsc → dist/
npx prisma migrate deploy     # apply migrations (run on every release)
npm run db:seed               # idempotent: roles, permissions, catalogues, first Super Admin
NODE_ENV=production npm start # node dist/server.js
```

Required environment (see `backend/.env.example`):

| Variable | Notes |
| --- | --- |
| `NODE_ENV=production` | enables secure cookies |
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | 32+ random chars each |
| `CREDENTIALS_ENCRYPTION_KEY` | 64 hex chars; **keep it stable**, because rotating it makes stored channel credentials unreadable |
| `CORS_ORIGINS` | e.g. `https://your-domain.com` |
| `PUBLIC_API_URL` | e.g. `https://your-domain.com` (used to display webhook URLs) |
| `TRUST_PROXY=1` | when behind nginx / a load balancer (correct client IPs for rate limits and audit) |
| `UPLOAD_DIR` | persistent volume for patient documents (not web-served) |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | first Super Admin (remove after first seed) |
| `COOKIE_SAMESITE` | leave unset (`lax`) on one domain; set `none` if the API is on a different site |

Never run `npm run db:seed:demo` in production. It refuses to run with `NODE_ENV=production` unless forced.

Run the API under a process manager (systemd, PM2, Docker, Render, Railway…). Keep a **single instance**, or add a Socket.IO Redis adapter before scaling horizontally, because the reminder scheduler runs in-process.

### Hostinger Node.js Web App

Configure the app in hPanel with:

- Root directory: repository root (`.`)
- Node.js version: `22.x`
- Package manager: `npm`
- Build command: `none` (`npm install` runs the root postinstall script to build both apps)
- Entry file: `backend/dist/server.js`

The frontend is built into `backend/public/`; Express serves it at `/` and keeps the API at `/api`. Build output is generated during installation and is intentionally not committed. Add production environment variables in hPanel rather than uploading a `.env` file. Before the first start, run `npx prisma migrate deploy` from the backend directory and run `npm run db:seed` once for a new database.

## 3. Frontend

```bash
cd frontend
npm ci
VITE_API_URL=/api npm run build    # same domain; or https://api.your-domain.com/api
```

For a separate frontend deployment, `npm run build` writes `frontend/dist/`. On Netlify, `netlify.toml` (base directory `frontend`) and `frontend/public/_redirects` already do this. For the combined Hostinger app, the root install script builds the frontend into `backend/public/` instead.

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
| WhatsApp | Meta app (`META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`), WhatsApp Business phone number ID, permanent System User access token |
| Instagram | Instagram business account ID + access token with messaging permission (same Meta app) |
| Facebook / Lead Ads | Page ID + Page access token with `leads_retrieval`, `pages_messaging`; subscribe the page to `leadgen` and `messages` |
| Gmail | Google Cloud OAuth client ID/secret, refresh token (`gmail.modify`), Pub/Sub topic + push subscription to `/api/webhooks/gmail?token=<GMAIL_PUBSUB_VERIFY_TOKEN>`, and a `users.watch` call |
| Phone | Webhook signing secret shared with your telephony provider (or a small relay) |

After saving credentials in **Settings › Channels**, use **Save & verify**. A channel shows Connected only when the provider confirms the credentials.

## 6. Ready-made deployment configs

| File | Purpose |
| --- | --- |
| `netlify.toml` | Frontend on Netlify (base directory `frontend/`: build, SPA fallback, security headers). Set `VITE_API_URL` in Netlify env vars. |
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
