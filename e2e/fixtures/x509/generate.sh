#!/usr/bin/env bash
# Regenerates the X.509 TEST-ONLY certificates the e2e suite uses.
#
#   ca.pem              the test CA; mounted into Keycloak's truststore
#   x509user.pem        CN=x509user, signed by the CA: maps to the realm's user
#   nobody.pem          CN=nobody, signed by the CA: maps to no user
#   markup-x509user.pem CN=x509user with markup in its O, signed by the CA: the
#                       SPA must show its subject as text
#
# None of this is a secret or a model for a deployment: the suite only ever
# sends the public certificates (as a trusted hop would send a verified one),
# so every private key, the CA's included, is thrown away when the script
# ends. The certificates are valid for 100 years so the suite never expires.
# Run it again only to change what they say; commit the result.
set -euo pipefail

dir="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
days=36500

new_ca() { # name subject
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days "$days" \
    -subj "$2" -keyout "$work/$1.key" -out "$work/$1.pem" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
}

new_client() { # ca subject outfile
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj "$2" \
    -keyout "$work/client.key" -out "$work/client.csr" 2>/dev/null
  printf 'basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=clientAuth\n' > "$work/ext.cnf"
  openssl x509 -req -in "$work/client.csr" -CA "$work/$1.pem" -CAkey "$work/$1.key" -CAcreateserial \
    -days "$days" -extfile "$work/ext.cnf" -out "$dir/$3" 2>/dev/null
}

new_ca ca "/O=Unstyled e2e (test only)/CN=Unstyled Test CA"
cp "$work/ca.pem" "$dir/ca.pem"
new_client ca "/O=Unstyled e2e (test only)/CN=x509user" x509user.pem
new_client ca "/O=Unstyled e2e (test only)/CN=nobody" nobody.pem
new_client ca "/O=<img src=x onerror=window.__x509Injected=1>/CN=x509user" markup-x509user.pem
