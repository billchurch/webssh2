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
if [ -e "${CERT}" ] || [ -e "${KEY}" ]; then
  echo "gen-cert: only one of ${CERT} and ${KEY} exists (or one is empty);" \
    "add the missing file or remove both to generate a new pair" >&2
  exit 1
fi

mkdir -p "${CERT_DIR}"
umask 077
# A private temp dir per run: no fixed names to collide with a concurrent run
# or to be pre-planted as symlinks.
TMP_DIR="$(mktemp -d "${CERT_DIR}/.gen-cert.XXXXXX")"
trap 'rm -rf "${TMP_DIR}"' EXIT

# A leaf certificate, not a CA: trusting it lets it vouch only for itself.
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 365 \
  -subj "/CN=localhost/O=WebSSH2 example" \
  -addext "basicConstraints=critical,CA:FALSE" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
  -addext "keyUsage=critical,digitalSignature,keyEncipherment" \
  -addext "extendedKeyUsage=serverAuth" \
  -keyout "${TMP_DIR}/privkey.pem" -out "${TMP_DIR}/fullchain.pem"
chmod 600 "${TMP_DIR}/privkey.pem"
chmod 644 "${TMP_DIR}/fullchain.pem"
mv "${TMP_DIR}/privkey.pem" "${KEY}"
mv "${TMP_DIR}/fullchain.pem" "${CERT}"
echo "gen-cert: wrote a new self-signed pair for localhost to ${CERT_DIR}"
