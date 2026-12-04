#!/bin/sh
# Generate self-signed TLS pairs for the nginx example, for localhost only.
# Each checkout gets its own keys; nothing here is ever committed (see .gitignore).
# Runs on the host (`./gen-cert.sh`) or as the compose `certgen` init service.
#
# Three pairs, each written only when both of its files are missing:
#   fullchain.pem / privkey.pem                       RSA 2048 (nginx.conf)
#   ecdsa-p384-fullchain.pem / ecdsa-p384-privkey.pem ECDSA P-384 (CNSA 2.0 transition)
#   mldsa87-fullchain.pem / mldsa87-privkey.pem       ML-DSA-87 (nginx-cnsa2.conf)
set -eu

CERT_DIR="${1:-$(dirname "$0")/certs}"
SUBJ="/CN=localhost/O=WebSSH2 example"

mkdir -p "${CERT_DIR}"
umask 077
# A private temp dir per run: no fixed names to collide with a concurrent run
# or to be pre-planted as symlinks.
TMP_DIR="$(mktemp -d "${CERT_DIR}/.gen-cert.XXXXXX")"
trap 'rm -rf "${TMP_DIR}"' EXIT

# gen_pair <name prefix> <keyUsage> <openssl req key options...>
# Writes <prefix>fullchain.pem and <prefix>privkey.pem unless both exist.
gen_pair() {
  prefix="$1"
  usage="$2"
  shift 2
  cert="${CERT_DIR}/${prefix}fullchain.pem"
  key="${CERT_DIR}/${prefix}privkey.pem"

  if [ -s "${cert}" ] && [ -s "${key}" ]; then
    echo "gen-cert: ${cert} and ${key} exist; leaving them alone"
    return 0
  fi
  if [ -e "${cert}" ] || [ -e "${key}" ]; then
    echo "gen-cert: only one of ${cert} and ${key} exists (or one is empty);" \
      "add the missing file or remove both to generate a new pair" >&2
    exit 1
  fi

  # A leaf certificate, not a CA: trusting it lets it vouch only for itself.
  openssl req -x509 "$@" -nodes -days 365 \
    -subj "${SUBJ}" \
    -addext "basicConstraints=critical,CA:FALSE" \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
    -addext "keyUsage=critical,${usage}" \
    -addext "extendedKeyUsage=serverAuth" \
    -keyout "${TMP_DIR}/${prefix}privkey.pem" -out "${TMP_DIR}/${prefix}fullchain.pem"
  chmod 600 "${TMP_DIR}/${prefix}privkey.pem"
  chmod 644 "${TMP_DIR}/${prefix}fullchain.pem"
  mv "${TMP_DIR}/${prefix}privkey.pem" "${key}"
  mv "${TMP_DIR}/${prefix}fullchain.pem" "${cert}"
  # The RSA pair keeps the original, unprefixed file names.
  label="${prefix%-}"
  echo "gen-cert: wrote a new self-signed ${label:-rsa} pair for localhost to ${CERT_DIR}"
}

gen_pair "" "digitalSignature,keyEncipherment" -newkey rsa:2048 -sha256
gen_pair "ecdsa-p384-" "digitalSignature" \
  -newkey ec -pkeyopt ec_paramgen_curve:P-384 -sha384

# ML-DSA-87 needs OpenSSL 3.5 or later (the nginx image has it). An older
# openssl on the host skips this pair; only nginx-cnsa2.conf needs it.
if openssl list -signature-algorithms 2>/dev/null | grep -q 'ML-DSA-87'; then
  gen_pair "mldsa87-" "digitalSignature" -newkey mldsa87
else
  echo "gen-cert: this openssl has no ML-DSA-87 (needs OpenSSL 3.5+);" \
    "skipping the mldsa87- pair that nginx-cnsa2.conf uses" >&2
fi
