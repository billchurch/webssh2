#!/bin/sh
# Generate a self-signed TLS pair for the nginx example, for localhost only.
# Each checkout gets its own key; nothing here is ever committed (see .gitignore).
# Runs on the host (`./gen-cert.sh`) or as the compose `certgen` init service.
set -eu

CERT_DIR="${1:-$(dirname "$0")/certs}"
CERT="${CERT_DIR}/fullchain.pem"
KEY="${CERT_DIR}/privkey.pem"

if [ -s "${CERT}" ] && [ -s "${KEY}" ]; then
  echo "gen-cert: ${CERT} and ${KEY} exist; leaving them alone"
  exit 0
fi

mkdir -p "${CERT_DIR}"
umask 077
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 365 \
  -subj "/CN=localhost/O=WebSSH2 example" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
  -addext "keyUsage=critical,digitalSignature,keyEncipherment" \
  -addext "extendedKeyUsage=serverAuth" \
  -keyout "${KEY}.tmp" -out "${CERT}.tmp"
chmod 600 "${KEY}.tmp"
chmod 644 "${CERT}.tmp"
mv "${KEY}.tmp" "${KEY}"
mv "${CERT}.tmp" "${CERT}"
echo "gen-cert: wrote a new self-signed pair for localhost to ${CERT_DIR}"
