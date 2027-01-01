# ReachInbox Email Scheduler

A production-oriented full-stack email job scheduler built for the **ReachInbox.ai (Outbox Labs) Software Development Intern** assignment.

> **No cron is used anywhere.** All email timing is driven by **BullMQ delayed jobs** backed by **Redis (AOF + `noeviction`)** with **PostgreSQL** as the durable source of truth and a **transactional outbox** dispatcher.

---

## Key Features

- **Durable Scheduling (BullMQ + Redis)** — Future emails use BullMQ delayed jobs with deterministic `jobId = email.id` (UUID). Zero `node-cron`, `crontab`, `agenda`, or in-memory scheduling timers.
- **Transactional Outbox Pattern** — `POST /api/emails/schedule` writes `Campaign`, `Email`, `OutboxEvent`, and `IdempotencyRequest` inside a single PostgreSQL transaction. A concurrent-safe dispatcher claims outbox events using `FOR UPDATE SKIP LOCKED` and dispatches them to BullMQ in bounded batches.
- **Idempotency & Duplicate-Send Protection** — API-level `Idempotency-Key` with canonical SHA-256 request hashing, DB unique constraints, deterministic BullMQ `jobId`s, atomic `PROCESSING` claim with UUID ownership token, stable RFC 5322 `Message-ID`, and conservative `DELIVERY_UNCERTAIN` handling for ambiguous SMTP outcomes.
- **Distributed Rate Limiting (Redis Lua)** — Atomic Lua script using Redis server `TIME` enforces:
  1. Global hourly cap (`MAX_EMAILS_PER_HOUR`)
  2. Per-sender hourly cap (`MAX_EMAILS_PER_HOUR_PER_SENDER`)
  3. Per-campaign hourly cap (`campaign.hourlyLimit`, capped by server policy)
  4. Minimum send-start interval across all workers (`MIN_EMAIL_DELAY_MS` and `campaign.delayBetweenEmails`)
- **Non-destructive Deferral** — Rate-limited jobs are moved back to delayed state via BullMQ `moveToDelayed(nextMs, token)` + `DelayedError()` without dropping, failing, or consuming retry attempts.
- **Real Ethereal SMTP (Multiple Senders)** — Uses Nodemailer pooled SMTP transports to two separately configured Ethereal accounts, persisting message IDs and preview URLs.
- **Real Google OAuth 2.0** — Server-side authorization-code flow with PKCE (`S256`), `state` validation, PostgreSQL-backed sessions, HTTP-only cookies, CSRF protection, and per-user data isolation.
- **React + Vite + TypeScript Dashboard** — Login, Scheduled Emails, Sent Emails, Email Detail modal, Compose modal with Papa Parse CSV/TXT upload, search, pagination, loading/empty/error states, and auto-refresh.

---

## Architecture

```mermaid
flowchart LR
  User["Browser (React + Vite + TS)"] -->|HTTPS / Session + CSRF| API["Express API Server"]
  API -->|Google OAuth 2.0 + PKCE| Google["Google Identity"]
  API -->|Transaction: Campaign + Email + Outbox| PG[("PostgreSQL 16")]
  API -->|Event Nudge| Outbox["Outbox Dispatcher (SKIP LOCKED)"]
  Outbox -->|Deterministic jobId| Redis[("Redis 7 (AOF + noeviction)")]
  Redis -->|Delayed Jobs| W1["BullMQ Worker 1"]
  Redis -->|Delayed Jobs| W2["BullMQ Worker N"]
  W1 & W2 -->|Atomic Lua Permit Check| Redis
  W1 & W2 -->|Atomic Claim & Status Updates| PG
  W1 & W2 -->|Nodemailer SMTP| Ethereal["Ethereal Email SMTP"]
```

---

## Prerequisites

- **Node.js** 20+ (tested on Node `v22.19.0`)
- **npm** 10+ (note: on Windows PowerShell with restricted script policies, use `npm.cmd`)
- **Docker Desktop** (for PostgreSQL 16 + Redis 7 with persistent volumes)
- A **Google Cloud Console** OAuth 2.0 Web Client ID & Secret
- Two **Ethereal Email** SMTP accounts (generated once via `npm run ethereal:setup`)

---

## Quick Start (Windows PowerShell)

```powershell
# 1. Enter repository
cd reachinbox-email-scheduler

# 2. Install workspace dependencies (use npm.cmd if PowerShell blocks npm.ps1)
npm.cmd install

# 3. Create environment files from examples
Copy-Item backend\.env.example backend\.env
Copy-Item frontend\.env.example frontend\.env

# 4. Generate secrets for backend/.env
node -e "console.log('SESSION_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"

# 5. Generate two persistent Ethereal SMTP accounts (run once, copy output into backend/.env)
npm.cmd run ethereal:setup

# 6. Start PostgreSQL and Redis (persistent volumes, Redis AOF + noeviction)
npm.cmd run infra:up

# 7. Generate Prisma client and run migrations
npm.cmd run db:generate
npm.cmd run db:migrate:deploy

# 8. Start API + Frontend (Terminal 1) and BullMQ Worker (Terminal 2)
npm.cmd run dev
npm.cmd run worker
```

Open:
- Frontend: `http://localhost:5173`
- API Health: `http://localhost:4000/api/health`
- API Readiness: `http://localhost:4000/api/ready`
- Swagger/OpenAPI Docs: `http://localhost:4000/api/docs`

---

## Google OAuth 2.0 Setup

1. Open [Google Cloud Console](https://console.cloud.google.com/) and select or create a project.
2. Configure **OAuth consent screen** (External, Testing mode) and add your Gmail address under **Test users**.
3. Go to **Credentials → Create Credentials → OAuth client ID → Web application**.
4. Configure:
   - **Authorized JavaScript origins**: `http://localhost:5173`
   - **Authorized redirect URIs**: `http://localhost:4000/api/auth/google/callback`
5. Copy **Client ID** and **Client Secret** into `backend/.env`:
   ```env
   GOOGLE_CLIENT_ID=...apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=...
   GOOGLE_CALLBACK_URL=http://localhost:4000/api/auth/google/callback
   ```
6. **Never** commit `backend/.env` or place the client secret in frontend code.

---

## Environment Variables (`backend/.env`)

| Variable | Description | Default |
|---|---|---|
| `PORT` | API HTTP port | `4000` |
| `FRONTEND_URL` | Frontend redirect origin | `http://localhost:5173` |
| `CORS_ORIGIN` | Allowed CORS origin(s) | `http://localhost:5173` |
| `DATABASE_URL` | PostgreSQL connection URL | required |
| `REDIS_URL` | Redis connection URL | required |
| `SESSION_SECRET` | Session signing secret (min 32 chars) | required |
| `ENCRYPTION_KEY` | 64-hex-char AES-256-GCM key for DB SMTP secrets | required |
| `GOOGLE_CLIENT_ID` | Google OAuth Client ID | required |
| `GOOGLE_CLIENT_SECRET` | Google OAuth Client Secret | required |
| `GOOGLE_CALLBACK_URL` | Google OAuth redirect URI | required |
| `WORKER_CONCURRENCY` | Parallel jobs per worker process | `5` |
| `MIN_EMAIL_DELAY_MS` | Minimum send-start interval across all workers | `2000` |
| `MAX_EMAILS_PER_HOUR` | Global hourly cap across all senders/users | `200` |
| `MAX_EMAILS_PER_HOUR_PER_SENDER` | Per-sender hourly cap | `100` |
| `MAX_RECIPIENTS_PER_CAMPAIGN` | Max recipients accepted per campaign | `10000` |
| `MAX_RETRY_ATTEMPTS` | Max attempts for transient pre-delivery errors | `3` |
| `SMTP_TRANSPORT_MODE` | `ethereal` (real SMTP) or `json-test` (tests only; blocked in prod) | `ethereal` |
| `ETHEREAL_SENDER_1_*` / `ETHEREAL_SENDER_2_*` | Persistent Ethereal sender credentials | empty |

---

## REST API Overview

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` | Public | Liveness check |
| `GET` | `/api/ready` | Public | Readiness check (PostgreSQL + Redis) |
| `GET` | `/api/docs` | Public | Swagger UI OpenAPI documentation |
| `GET` | `/api/auth/google` | Public | Starts Google OAuth 2.0 flow with PKCE |
| `GET` | `/api/auth/google/callback` | Public | OAuth callback; creates session |
| `GET` | `/api/auth/me` | Session | Returns authenticated user + CSRF token |
| `POST` | `/api/auth/logout` | Session + CSRF | Destroys session & clears cookie |
| `GET` | `/api/senders` | Session | Lists user's authorized active senders |
| `POST` | `/api/emails/schedule` | Session + CSRF | Schedules campaign (`Idempotency-Key` supported) |
| `GET` | `/api/emails/scheduled` | Session | Paginated scheduled/processing/retrying/rate-limited list |
| `GET` | `/api/emails/sent` | Session | Paginated sent/failed/delivery-uncertain list |
| `GET` | `/api/emails/:id` | Session | Single email details (owner-scoped) |
| `GET` | `/api/campaigns/:id` | Session | Campaign details + status counts (owner-scoped) |
| `GET` | `/api/dashboard/stats` | Session | Aggregate counts by status |

Postman collection: [`docs/ReachInbox-Scheduler.postman_collection.json`](docs/ReachInbox-Scheduler.postman_collection.json)

---

## Design Decisions & Trade-offs

### 1. Transactional Outbox & Restart Persistence
- **API restart**: Existing BullMQ delayed jobs remain in Redis; sessions remain in PostgreSQL. No campaigns restart.
- **Worker restart**: Future jobs stay delayed until due; overdue jobs resume under rate limits; completed jobs stay `SENT`.
- **Redis persistence**: Configured with `--appendonly yes --appendfsync everysec --maxmemory-policy noeviction`. Under abrupt power loss, up to ~1 second of AOF writes could be lost; startup reconciliation (`src/queue/reconciliation.ts`) detects pending outbox rows and genuinely missing queue jobs for `SCHEDULED`/`RETRYING`/`RATE_LIMITED` records without touching `SENT`, `FAILED`, or `DELIVERY_UNCERTAIN`.

### 2. Idempotency & SMTP Exactly-Once Limitation
- Generic SMTP does **not** guarantee exactly-once delivery or provider-side deduplication on `Message-ID`.
- Before calling `sendMail()`, the worker atomically claims ownership (`processingToken`), increments `attempts`, persists `sendAttemptStartedAt`, and sets a stable deterministic `Message-ID`.
- If a crash or ambiguous socket failure occurs **after** `DATA` starts (`AMBIGUOUS_DELIVERY`), the record is marked **`DELIVERY_UNCERTAIN`** and is **never automatically retried** (manual reconciliation required).
- Trade-off: we prefer avoiding duplicate emails over silently retrying ambiguous outcomes.

### 3. Distributed Rate Limiting & Conservative Accounting
- Fixed UTC hour buckets (`YYYYMMDDHH`) derived from Redis server `TIME` inside an atomic Lua script ensure consistency across multiple worker processes.
- Permits are consumed atomically **before** SMTP send starts (conservative accounting) so uncertain outcomes cannot cause hourly limits to be exceeded.
- **Boundary behavior**: Under fixed-hour windows, up to `limit` emails can send near the end of hour `H` and another `limit` near the start of hour `H+1`.
- **Ordering**: When a job is deferred, small jitter is added on hourly rollovers to prevent thundering herds; strict FIFO order is traded off for fairness and queue stability.

### 4. Handling 1000+ Simultaneous Jobs
- `POST /api/emails/schedule` bulk-inserts `Email` and `OutboxEvent` rows in chunks of 500 inside a transaction, then wakes the outbox dispatcher asynchronously (never blocking HTTP responses on Redis or SMTP).
- Outbox dispatcher enqueues BullMQ jobs in chunks of 250 using `addBulk`.
- Use `npm run test:load` (isolated `json-test` transport) to benchmark 1000+ jobs without hitting Ethereal.

---

## Testing Commands

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build
npm.cmd run test:unit
npm.cmd run test:integration   # Requires running PostgreSQL (reachinbox_test) + Redis
npm.cmd run test:e2e           # Playwright UI tests
npm.cmd run test:load          # 1000-job synthetic load test (isolated transport)
```

---

## Free Local Public Hosting (ngrok HTTPS + Caddy, ₹0 / No Credit Card)

When cloud hosting is unavailable (no credit card / zero budget), the complete app can be hosted directly from Windows behind **Caddy** (single local reverse proxy on `127.0.0.1:8080`) + **ngrok** free HTTPS static domain:

```
Internet (HTTPS)
   │
   ▼
ngrok (free static dev domain: https://<your-domain>.ngrok-free.dev)
   │
   ▼
Caddy reverse proxy (127.0.0.1:8080, admin off)
   ├── /api/*  ──► Express API (127.0.0.1:4000, TRUST_PROXY=1, SameSite=Lax; Secure)
   └── /*      ──► frontend/dist (built React + Vite SPA with router fallback)

Strictly local only (never exposed through ngrok):
   ├── PostgreSQL 16 (127.0.0.1:5432, persistent data directory)
   ├── Redis 7.4 (127.0.0.1:6379, appendonly yes, everysec, noeviction, password auth)
   └── Independent BullMQ Worker (node backend/dist/worker.js)
```

### Quick Commands
```powershell
# 1. Start reverse proxy (from repo root)
caddy run --config Caddyfile.local

# 2. Authenticate ngrok once (free account, no credit card) and expose ONLY port 8080
ngrok config add-authtoken <YOUR_NGROK_AUTHTOKEN>
ngrok http --domain=<your-domain>.ngrok-free.dev 8080
```

### Google OAuth for External Recruiter Access
1. **OAuth consent screen**: choose **External** and set publishing status to **In Production** (for basic `openid email profile` scopes so any recruiter Gmail can sign in), *or* add specific recruiter Gmail addresses under **Test users** while in Testing mode.
2. **Authorized JavaScript origins**: `https://<your-domain>.ngrok-free.dev`
3. **Authorized redirect URIs**: `https://<your-domain>.ngrok-free.dev/api/auth/google/callback`

### Availability & Free-Tier Limitations
- **Laptop availability**: The public URL stays live only while this machine is powered on, awake (disable sleep), connected to the internet, and PostgreSQL, Redis, API, Worker, Caddy, and ngrok are running.
- **ngrok free tier**: First-time visitors in a browser see ngrok's standard one-click `"Visit Site"` interstitial page before loading the app. After clicking through, same-origin API requests and HTTP-only cookies work normally.
- **No public DB/Redis exposure**: PostgreSQL (`5432`), Redis (`6379`), and Express API (`4000`) bind strictly to `127.0.0.1` and are never tunneled.

---

## Demo Video

- Placeholder: `[Add Loom/Drive Demo Video Link Here]`
- Script & exact commands: [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md)
- Honest requirement audit: [`docs/ASSIGNMENT_AUDIT.md`](docs/ASSIGNMENT_AUDIT.md)

---

## Submission Checklist

- [ ] Private GitHub repository (never public)
- [ ] Reviewers invited: `Mitrajit`, `Yadav036`
- [ ] Real Google OAuth & Ethereal SMTP verified locally with valid credentials
- [ ] Figma frames inspected and UI parity verified
- [ ] `.env` files excluded from Git (verify with `git status`)
- [ ] Demo video (<= 5 min) recorded and linked above
