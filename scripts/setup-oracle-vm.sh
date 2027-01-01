#!/usr/bin/env bash
set -euo pipefail

# Idempotent Ubuntu 24.04 ARM64 provisioning script for Oracle Cloud Always Free VM.
# Installs security updates, Docker Engine + Compose v2, and safely opens ONLY ports 22, 80, and 443.
# Never exposes PostgreSQL (5432), Redis (6379), or Express API (4000) publicly.
#
# Usage: sudo bash scripts/setup-oracle-vm.sh

if [[ "${EUID}" -ne 0 ]]; then
  echo "Please run as root (e.g. sudo bash scripts/setup-oracle-vm.sh)."
  exit 1
fi

ARCH="$(uname -m)"
echo "==> Provisioning ReachInbox Oracle VM (arch: ${ARCH})"

export DEBIAN_FRONTEND=noninteractive

echo "==> Installing system updates and base utilities..."
apt-get update -y
apt-get upgrade -y
apt-get install -y --no-install-recommends \
  ca-certificates \
  curl \
  git \
  gnupg \
  jq \
  lsb-release \
  openssl \
  ufw \
  unattended-upgrades \
  iptables-persistent

echo "==> Enabling automatic security updates..."
dpkg-reconfigure -f noninteractive unattended-upgrades || true

if ! command -v docker >/dev/null 2>&1; then
  echo "==> Installing Docker Engine & Compose v2 from official Docker repo..."
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo \
    "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
    $(. /etc/os-release && echo "${VERSION_CODENAME}") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  systemctl enable --now docker
else
  echo "==> Docker already installed: $(docker --version)"
fi

if id "ubuntu" >/dev/null 2>&1; then
  usermod -aG docker ubuntu
fi

echo "==> Configuring UFW firewall (22/tcp, 80/tcp, 443/tcp, 443/udp only)..."
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

echo "==> Ensuring OCI default iptables rules permit HTTP/HTTPS before any REJECT rule..."
allow_iptables_port() {
  local proto="$1"
  local port="$2"
  if iptables -C INPUT -p "${proto}" -m state --state NEW --dport "${port}" -j ACCEPT >/dev/null 2>&1; then
    echo "    iptables already allows ${port}/${proto}"
    return 0
  fi
  local reject_line
  reject_line="$(iptables -L INPUT --line-numbers -n | awk '/REJECT/ {print $1; exit}')"
  if [[ -n "${reject_line}" ]]; then
    iptables -I INPUT "${reject_line}" -m state --state NEW -p "${proto}" --dport "${port}" -j ACCEPT
  else
    iptables -I INPUT 1 -m state --state NEW -p "${proto}" --dport "${port}" -j ACCEPT
  fi
  echo "    Added iptables rule for ${port}/${proto}"
}

allow_iptables_port tcp 80
allow_iptables_port tcp 443
allow_iptables_port udp 443
netfilter-persistent save >/dev/null 2>&1 || true

echo "==> Provisioning complete!"
docker --version
docker compose version
ufw status numbered
