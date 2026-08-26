#!/usr/bin/env bash
# Self-signed cert so the phone gets a secure context (mic access) over LAN.
# Usage: ./gen-cert.sh 192.168.1.23     (your computer's LAN IP)
set -euo pipefail

IP="${1:-}"
if [[ -z "$IP" ]]; then
  echo "usage: $0 <lan-ip>   e.g. $0 192.168.1.23" >&2
  exit 1
fi

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/certs"
mkdir -p "$DIR"

openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$DIR/key.pem" -out "$DIR/cert.pem" -days 825 \
  -subj "/CN=$IP" \
  -addext "subjectAltName=IP:$IP,DNS:localhost,IP:127.0.0.1"

echo
echo "wrote $DIR/cert.pem + key.pem"
echo "run:  FLIP_HUD_TLS_CERT=$DIR/cert.pem FLIP_HUD_TLS_KEY=$DIR/key.pem bun run flip-hud"
echo "then open https://$IP:8787 on the phone and accept the warning once."
