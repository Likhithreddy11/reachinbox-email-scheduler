# Oracle Cloud Always Free Deployment Guide (Zero Monthly Cost)

Deploy the complete **ReachInbox Email Job Scheduler** on a single **Oracle Cloud Infrastructure (OCI) Always Free Ampere A1 VM (Ubuntu ARM64)** using **Docker Compose + Caddy HTTPS** for **\$0/month**.

> **Zero-cost safety:** Never upgrade your account to Pay As You Go (PAYG), never select paid shapes/storage, and never purchase a domain unless you choose to. Using `<vm-ip-dashed>.sslip.io` gives you a free hostname with automatic **Let's Encrypt HTTPS** via Caddy.

---

## Architecture on One VM

```
Internet (HTTPS :443 / HTTP :80 redirect)
    │
    ▼
┌───────────────────────────────────────────────────────┐
│  Caddy (TLS reverse proxy, ports 80/443 ONLY)         │
│   ├── /api/*  ──► api:4000 (Express)                  │
│   └── /*      ──► frontend:80 (Nginx + React/Vite)    │
│                                                       │
│  Internal Docker network (NO public ports exposed):   │
│   ├── migrate  (one-shot prisma migrate deploy)       │
│   ├── worker   (independent BullMQ worker, NO cron)   │
│   ├── postgres (Postgres 16 + postgres_data volume)   │
│   └── redis    (Redis 7 AOF + noeviction + auth)      │
└───────────────────────────────────────────────────────┘
```

Because frontend and API share **one origin** (`https://<domain>`), HTTP-only session cookies use **`SameSite=Lax; Secure`** and work reliably across Chrome, Edge, Firefox, Safari, and Incognito.

---

## Step 1: Create Oracle Cloud Always Free Account & VM

> **Card verification notice:** Oracle requires a valid credit/international debit card during sign-up strictly for identity verification. They place a small temporary authorization hold that is automatically reversed. **Stay on the Always Free tier — do NOT click Upgrade to Pay As You Go.**

1. Sign up at https://www.oracle.com/cloud/free/ and choose your **Home Region** (Ampere A1 Always Free VMs must be created in your home region).
2. Go to **Compute → Instances → Create Instance**:
   - **Name:** `reachinbox-vm`
   - **Image:** **Canonical Ubuntu 24.04 Minimal / Standard (ARM64 / aarch64)**
   - **Shape:** **Ampere** → **`VM.Standard.A1.Flex`**
     - **OCPUs:** `2` (Always Free-only tenancy cap: max 2 OCPUs total)
     - **Memory:** `12 GB` (Always Free-only tenancy cap: max 12 GB total)
     - Confirm the UI shows the **`Always Free-eligible`** badge!
   - **Boot Volume:** `50 GB` (well within the 200 GB Always Free block storage limit)
   - **Networking:** Public subnet + **Assign a public IPv4 address**
   - **SSH Keys:** Upload your public key or download the generated private `.key` file (keep it safe, never commit it to Git)
3. Click **Create** and note the VM's **Public IPv4 address** (e.g., `129.154.12.34`).
   - Your free HTTPS hostname is: **`129-154-12-34.sslip.io`** (replace dots with dashes).

---

## Step 2: Open Only Ports 22, 80, and 443

### A. Oracle VCN Security List (Ingress Rules)
In OCI Console → **Networking → Virtual Cloud Networks → your VCN → Subnet → Security List → Add Ingress Rules**:
- Port **22** (TCP): Restrict Source CIDR to **your IP** (`<my-ip>/32`) if possible
- Port **80** (TCP): `0.0.0.0/0` (required for Let's Encrypt HTTP-01 challenge + HTTPS redirect)
- Port **443** (TCP & UDP): `0.0.0.0/0` (HTTPS / HTTP/3)

**Do NOT open ports 4000, 5432, or 6379.**

---

## Step 3: SSH In & Install Docker (Ubuntu ARM64)

```bash
ssh -i /path/to/oracle.key ubuntu@<YOUR_VM_PUBLIC_IP>

# Update packages & install Docker Engine + Compose v2
sudo apt-get update && sudo apt-get upgrade -y
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu

# Open OS firewall (Ubuntu images on OCI have restrictive default iptables rules!)
sudo apt-get install -y ufw
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw --force enable

# Also allow 80/443 in OCI default iptables if netfilter-persistent is active
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p udp --dport 443 -j ACCEPT
sudo netfilter-persistent save 2>/dev/null || true

# Re-login so the `docker` group applies
exit
```

---

## Step 4: Clone Your Private Repo & Configure `.env.production`

```bash
ssh -i /path/to/oracle.key ubuntu@<YOUR_VM_PUBLIC_IP>

# Clone using a fine-grained read-only GitHub PAT or deploy key (never commit the token!)
git clone https://github.com/Likhithreddy11/reachinbox-email-scheduler.git
cd reachinbox-email-scheduler

# Create production env file
cp .env.production.example .env.production
chmod 600 .env.production

# Generate 4 separate strong random secrets:
echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
echo "REDIS_PASSWORD=$(openssl rand -hex 24)"
echo "SESSION_SECRET=$(openssl rand -hex 32)"
echo "ENCRYPTION_KEY=$(openssl rand -hex 32)"

# Edit .env.production with your APP_DOMAIN, generated secrets, Google OAuth, and Ethereal SMTP
nano .env.production
```

---

## Step 5: Configure Google Cloud Console OAuth 2.0

In **Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Web Client**:
- **Authorized JavaScript origins:**
  `https://<YOUR_VM_IP_DASHED>.sslip.io`
- **Authorized redirect URIs:**
  `https://<YOUR_VM_IP_DASHED>.sslip.io/api/auth/google/callback`

Add the matching `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_CALLBACK_URL` to `.env.production`.

---

## Step 6: Deploy with One Script

```bash
chmod +x deploy-oracle.sh
./deploy-oracle.sh
```

What it does safely & idempotently:
1. Checks Docker, Compose v2, and `.env.production` (blocks deploy if any `REPLACE_WITH_` placeholder or `localhost` URL remains).
2. Builds ARM64-native images (`Dockerfile.backend` with OpenSSL 3 for Prisma, `Dockerfile.frontend` served by Nginx).
3. Starts `postgres` & `redis` (AOF + `everysec` + `noeviction` + password auth).
4. Runs one-shot `migrate` (`npx prisma migrate deploy`) **before** starting `api` and `worker`.
5. Starts `api`, independent `worker`, `frontend`, and `caddy` (automatic Let's Encrypt HTTPS).
6. Checks `/api/ready`, Redis persistence settings, and public HTTPS endpoints.

---

## Step 7: Restart Persistence & Scheduler Verification

Run these checks after scheduling test emails in the web UI (e.g., scheduled 2–3 minutes in the future):

```bash
# 1. Verify Redis AOF & noeviction
docker compose -f docker-compose.production.yml --env-file .env.production exec redis \
  sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli CONFIG GET appendonly appendfsync maxmemory-policy'

# 2. Restart API & confirm delayed jobs are untouched
docker compose -f docker-compose.production.yml --env-file .env.production restart api
curl -sf https://<APP_DOMAIN>/api/ready

# 3. Restart Worker & confirm future delayed jobs still fire on time
docker compose -f docker-compose.production.yml --env-file .env.production restart worker

# 4. Restart Redis & confirm AOF restores queued BullMQ jobs
docker compose -f docker-compose.production.yml --env-file .env.production restart redis
docker compose -f docker-compose.production.yml --env-file .env.production logs -f worker
```

---

## Step 8: Backup & Restore (PostgreSQL & Redis)

### PostgreSQL Backup
```bash
mkdir -p ~/backups
docker compose -f docker-compose.production.yml --env-file .env.production exec -T postgres \
  sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' \
  | gzip > ~/backups/reachinbox-pg-$(date +%Y%m%d-%H%M%S).sql.gz
```

### PostgreSQL Restore
```bash
gunzip -c ~/backups/<backup-file>.sql.gz | \
  docker compose -f docker-compose.production.yml --env-file .env.production exec -T postgres \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

### Redis AOF / RDB Backup
```bash
# Trigger a synchronous RDB save, then copy the snapshot from the container
docker compose -f docker-compose.production.yml --env-file .env.production exec -T redis \
  sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli BGSAVE'
sleep 3
docker cp reachinbox-redis:/data/dump.rdb ~/backups/reachinbox-redis-$(date +%Y%m%d-%H%M%S).rdb
```

---

## Confirming \$0.00/Month Cost

In OCI Console → **Billing & Cost Management → Cost Analysis**:
- Confirm **Month-to-date cost** is **`$0.00`**.
- Keep **only**: 1× `VM.Standard.A1.Flex` (`2 OCPU`, `12 GB RAM`, `50 GB` boot volume) marked **Always Free-eligible**, on an **Always Free** account (not upgraded to PAYG).
