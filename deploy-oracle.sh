#!/usr/bin/env bash
set -euo pipefail

# Idempotent deployment script for ReachInbox Email Scheduler on Oracle Cloud Always Free (Ubuntu ARM64)
# Usage: ./deploy-oracle.sh

COMPOSE_FILE="docker-compose.production.yml"
ENV_FILE=".env.production"

echo "==> ReachInbox Oracle Cloud Deployment"
echo "    Architecture: $(uname -m)"

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: Docker is not installed. See docs/ORACLE_DEPLOYMENT.md for installation steps."
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "ERROR: Docker Compose v2 plugin ('docker compose') is not installed."
  exit 1
fi

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "ERROR: ${ENV_FILE} not found."
  echo "Copy .env.production.example to .env.production and fill in all required values first."
  exit 1
fi

# Ensure strict permissions on production secrets file
chmod 600 "${ENV_FILE}"

# Refuse to deploy if placeholder values or localhost URLs remain
if grep -q "REPLACE_WITH_" "${ENV_FILE}"; then
  echo "ERROR: ${ENV_FILE} still contains REPLACE_WITH_ placeholder values:"
  grep -n "REPLACE_WITH_" "${ENV_FILE}" || true
  exit 1
fi

if grep -E "^(APP_DOMAIN|FRONTEND_URL|API_PUBLIC_URL|CORS_ORIGIN|GOOGLE_CALLBACK_URL)=.*(localhost|127\.0\.0\.1)" "${ENV_FILE}"; then
  echo "ERROR: ${ENV_FILE} contains localhost/127.0.0.1 in a production URL."
  exit 1
fi

# Source APP_DOMAIN safely without printing secrets
APP_DOMAIN="$(grep -E '^APP_DOMAIN=' "${ENV_FILE}" | head -n1 | cut -d'=' -f2- | tr -d '\r" ')"
if [[ -z "${APP_DOMAIN}" ]]; then
  echo "ERROR: APP_DOMAIN is empty in ${ENV_FILE}."
  exit 1
fi

echo "==> Validating docker-compose.production.yml..."
docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" config >/dev/null

echo "==> Building ARM64/host-native Docker images..."
docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" build

echo "==> Starting PostgreSQL, Redis, Migrations, API, Worker, and Caddy..."
docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" up -d

echo "==> Waiting for API readiness inside container..."
for i in $(seq 1 30); do
  if docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T api \
      wget -qO- http://127.0.0.1:4000/api/ready >/dev/null 2>&1; then
    echo "    API is ready!"
    break
  fi
  if [[ "$i" -eq 30 ]]; then
    echo "ERROR: API failed readiness check. Inspect logs with:"
    echo "  docker compose -f ${COMPOSE_FILE} --env-file ${ENV_FILE} logs api migrate postgres redis"
    exit 1
  fi
  sleep 2
done

echo "==> Verifying Redis persistence (AOF + noeviction)..."
REDIS_PW="$(grep -E '^REDIS_PASSWORD=' "${ENV_FILE}" | head -n1 | cut -d'=' -f2- | tr -d '\r" ')"
docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T -e REDISCLI_AUTH="${REDIS_PW}" redis \
  redis-cli CONFIG GET appendonly appendfsync maxmemory-policy

echo "==> Verifying migration exit status and independent worker state..."
docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" ps --all

echo "==> Verifying no internal ports (4000/5432/6379) are published on host..."
if docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" ps --format '{{.Name}}: {{.Ports}}' | grep -E ':(4000|5432|6379)->'; then
  echo "ERROR: Internal service port is unexpectedly published!"
  exit 1
fi
echo "    OK — only Caddy ports (80/443) are published."

echo ""
echo "==> Verifying public HTTPS endpoints (may take 15-30s on first run for Let's Encrypt)..."
curl -sf "https://${APP_DOMAIN}/api/health" && echo "" || echo "WARN: https://${APP_DOMAIN}/api/health not reachable yet — check DNS/VCN ports 80 & 443 and Caddy logs."
curl -sf "https://${APP_DOMAIN}/api/ready" && echo "" || echo "WARN: https://${APP_DOMAIN}/api/ready not reachable yet."

echo ""
echo "Deployment finished."
echo "  Frontend URL : https://${APP_DOMAIN}"
echo "  API Base URL : https://${APP_DOMAIN}/api"
echo "  Health Check : https://${APP_DOMAIN}/api/health"
echo "  Ready Check  : https://${APP_DOMAIN}/api/ready"
echo "  Swagger Docs : https://${APP_DOMAIN}/api/docs"
echo ""
echo "Logs: docker compose -f ${COMPOSE_FILE} --env-file ${ENV_FILE} logs -f"
