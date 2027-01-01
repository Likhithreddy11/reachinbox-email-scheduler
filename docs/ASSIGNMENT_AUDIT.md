# Assignment Audit

Honest verification status against every requirement in the prompt and Reference Guide PDF.
Legend: `PASS`, `FAIL`, `PARTIAL`, `NOT VERIFIED`.

| Requirement | Implementation File | Test Evidence | Status | Remaining Issue |
|---|---|---|---|---|
| No cron / agenda / OS crontab / timer primary scheduler | `backend/src/queue/queue.ts`, `backend/src/queue/worker.ts` | Code audit (`node-cron`, `agenda`, `cron` absent from `package.json`) | PASS | None |
| Monorepo structure & root npm scripts | `package.json`, `backend/`, `frontend/`, `docs/`, `scripts/`, `samples/` | `npm.cmd install`, `lint`, `typecheck`, `test:unit`, `build` all exited 0 | PASS | None |
| Docker Compose (Postgres + Redis AOF + `noeviction` + persistent volumes) | `docker-compose.yml`, `scripts/init-test-db.sql` | Config written | NOT VERIFIED | Docker is not installed on this Windows machine yet |
| Relational Prisma schema + migrations | `backend/prisma/schema.prisma`, `backend/prisma/migrations/20270101000000_init/migration.sql` | Schema & SQL written | NOT VERIFIED | Pending running PostgreSQL to execute `prisma migrate deploy` |
| Transactional outbox (`FOR UPDATE SKIP LOCKED`) + deterministic BullMQ `jobId` | `backend/src/queue/outboxDispatcher.ts`, `backend/src/services/emailService.ts` | Integration test written in `backend/tests/integration/scheduler.integration.test.ts` | NOT VERIFIED | Requires live PostgreSQL + Redis to execute |
| Startup reconciliation (excludes `SENT`, `FAILED`, `DELIVERY_UNCERTAIN`) | `backend/src/queue/reconciliation.ts` | Integration test written | NOT VERIFIED | Requires live PostgreSQL + Redis to execute |
| Idempotency key + request hash + exclusive atomic claim + stable `Message-ID` | `backend/src/services/emailService.ts`, `backend/src/queue/worker.ts`, `backend/src/utils/crypto.ts` | Unit tests passed (crypto/hash/messageId); integration test written | PARTIAL | Integration test requires live PostgreSQL + Redis |
| Distributed rate limiting (global, per-sender, campaign, min delay) via Redis Lua | `backend/src/rateLimiter/hourlyLimiter.ts` | Unit test passed (hour window formatter); integration test written | PARTIAL | Multi-process 2-worker live test requires Redis + PostgreSQL |
| Safe SMTP failure classification & `DELIVERY_UNCERTAIN` handling | `backend/src/services/smtpService.ts`, `backend/src/queue/worker.ts` | Unit tests passed (permanent, transient, ambiguous classification); integration test written | PARTIAL | Live worker + Redis integration test not yet executed |
| Real Ethereal SMTP (2 senders) + setup script | `backend/src/services/smtpService.ts`, `scripts/setup-ethereal.ts` | Script created | NOT VERIFIED | Needs network run of `npm run ethereal:setup` + live Ethereal test |
| Real Google OAuth 2.0 (PKCE, state, PG sessions, CSRF) | `backend/src/auth/googleOAuth.ts`, `backend/src/auth/sessionStore.ts`, `backend/src/controllers/auth.controller.ts` | Code implemented | NOT VERIFIED | Requires user's real `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` |
| REST API endpoints + Swagger/OpenAPI + Postman collection | `backend/src/api/`, `backend/src/app.ts`, `docs/ReachInbox-Scheduler.postman_collection.json` | Files created | NOT VERIFIED | Pending live server + build check |
| Frontend matches provided Figma design | `frontend/src/` | None | NOT VERIFIED | **BLOCKED**: Chrome remote debugging was unavailable (`DevToolsActivePort` missing). Clean baseline UI built; awaiting Figma access or screenshots to match exact frames. |
| Frontend CSV/TXT parsing (Papa Parse), counts, validation, UX states | `frontend/src/lib/recipientsParser.ts`, `frontend/src/components/ComposeModal.tsx`, `frontend/src/components/EmailTable.tsx` | `2/2` Vitest unit tests passed; Vite production build passed; Playwright E2E spec written | PARTIAL | Playwright E2E browser run not yet executed |
| 1000+ job isolated load test script | `scripts/load-test.ts` | Script created | NOT VERIFIED | Requires running PostgreSQL + Redis to execute & record real numbers |
| GitHub Actions CI workflow | `.github/workflows/ci.yml` | File created | NOT VERIFIED | Not yet pushed to GitHub |
| Demo script (`<= 5 min`) | `docs/DEMO_SCRIPT.md` | File created | PASS | Ready for user recording |
| Security hygiene (Helmet, CORS, CSRF, rate limit, Zod, redacted logs, `.gitignore`) | `backend/src/app.ts`, `backend/src/config/logger.ts`, `.gitignore` | ESLint clean, strict TS clean, `.env` excluded in `.gitignore`, no secrets committed | PASS | Run `npm audit` and review runtime HTTPS/cookie config before production deployment |
