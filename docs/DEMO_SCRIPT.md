# Demo Video Script (Max 5 Minutes)

Keep the recording focused, live, and unedited so evaluators can verify real scheduling, persistence, and rate limiting.

## Pre-Demo Setup

1. Ensure `docker-compose` services are running:
   ```powershell
   npm.cmd run infra:up
   ```
2. Ensure `backend/.env` contains valid `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and two Ethereal accounts (`ETHEREAL_SENDER_1_*`, `ETHEREAL_SENDER_2_*`).
3. Ensure migrations are applied:
   ```powershell
   npm.cmd run db:migrate:deploy
   ```
4. For the rate-limit segment (3:40–4:25), have a second worker `.env` or shell command ready with a small limit (e.g., `MAX_EMAILS_PER_HOUR_PER_SENDER=2`).
5. Start Terminal 1 (`npm.cmd run dev`) and Terminal 2 (`npm.cmd run worker`).

---

## Timeline

### 0:00–0:25 — Project Introduction & Real Google Login
- Show `http://localhost:5173/login`.
- Briefly introduce: TypeScript monorepo, Express + BullMQ + Redis (AOF) + PostgreSQL + Prisma, zero cron.
- Click **Continue with Google**, complete real Google OAuth consent, and land on `/dashboard` showing your actual Google name, email, and avatar.

### 0:25–1:20 — Compose Email, Upload Leads, Configure Scheduling
- Click **Compose New Email**.
- Select **Sender 1** from the authorized Ethereal senders dropdown.
- Enter Subject and Body.
- Upload `samples/leads.csv` — call out the detected **valid**, **duplicate removed**, and **invalid skipped** counts parsed via Papa Parse.
- Set start time **2 minutes in the future**, delay **2 seconds**, hourly limit **50**.
- Click **Schedule Emails** and show the success toast.

### 1:20–2:00 — Scheduled Emails & Persisted Database Records
- Show the **Scheduled Emails** tab with real database rows and `Scheduled` badges.
- Run a quick DB check in PowerShell/psql to prove PostgreSQL holds the durable state:
  ```powershell
  docker exec -it reachinbox-postgres psql -U reachinbox -d reachinbox -c "SELECT recipient, status, scheduled_at FROM emails ORDER BY scheduled_at ASC LIMIT 5;"
  ```

### 2:00–3:00 — Restart Survival (API + Worker)
- While emails are still in the future, press `Ctrl+C` in both **Terminal 1 (API)** and **Terminal 2 (Worker)**.
- Refresh the page (or check `curl http://localhost:4000/api/health`) to confirm the servers are stopped.
- Restart both:
  ```powershell
  npm.cmd run dev
  npm.cmd run worker
  ```
- Show the worker startup log (`Startup reconciliation completed`), confirm scheduled emails remain intact on the dashboard, and wait for their scheduled time to pass so they transition to `SENT` without duplicates.

### 3:00–3:40 — Sent Emails & Real Ethereal Previews
- Switch to the **Sent Emails** tab.
- Click a row to open **Email Delivery Details** (show `Message-ID`, `Attempts: 1 / 3`, local `Sent time`).
- Click **View in Ethereal** to open the real Ethereal webmail preview.

### 3:40–4:25 — Distributed Rate Limiting Demo
- Restart worker with a small limit in PowerShell:
  ```powershell
  $env:MAX_EMAILS_PER_HOUR_PER_SENDER="2"
  $env:MIN_EMAIL_DELAY_MS="2000"
  npm.cmd run worker
  ```
- Schedule 4 emails for "now" using the same sender.
- Show the first 2 succeed (`SENT`) and the next 2 move to **`Rate limited`** (deferred to next hour window via `moveToDelayed`, NOT failed, attempts not incremented).

### 4:25–5:00 — Architecture, Idempotency & Trade-offs
- Summarize:
  - Transactional Outbox (`FOR UPDATE SKIP LOCKED`) + deterministic BullMQ `jobId`s.
  - Atomic Redis Lua rate limiter using server `TIME` across workers.
  - Honest SMTP trade-off: `DELIVERY_UNCERTAIN` stops auto-retry when delivery outcome is ambiguous instead of risking duplicate sends.
