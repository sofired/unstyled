import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CLIENT_ID, CLIENT_SECRET, BASE_URL } from "./helpers.js";

// Support for the X.509 client-certificate tests.
//
// The suite stands in for the TLS terminator in front of Keycloak: the e2e
// edge (compose/docker-compose.e2e.yml) forwards a request's `Client-Cert` header, and
// Keycloak believes it because it comes from the edge, so a request that sends
// it is what a terminator would send for a client whose certificate it verified. The
// certificates are the test-only fixtures in fixtures/x509/ (see generate.sh);
// only the public certificates are ever sent, so no private key exists.

const X509_REALM = "x509-realm";
export const X509_AUTH_ENDPOINT = `/realms/${X509_REALM}/protocol/openid-connect/auth`;
const X509_TOKEN_ENDPOINT = `/realms/${X509_REALM}/protocol/openid-connect/token`;
export const X509_USER = { username: "x509user", password: "x509-password" };

export type TestCertificate = "x509user" | "nobody" | "markup-x509user";

/**
 * A fixture certificate as RFC 9440 sends it in `Client-Cert`: the DER
 * certificate, base64-encoded, between colons (a structured-field byte sequence).
 */
export function clientCertHeader(name: TestCertificate): string {
  const pem = readFileSync(fileURLToPath(new URL(`./fixtures/x509/${name}.pem`, import.meta.url)), "utf8");
  const body = pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, "").replace(/\s+/g, "");
  return `:${body}:`;
}

export function x509AuthQuery(overrides: Record<string, string> = {}): string {
  return new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: `${BASE_URL}/auth/callback`,
    response_type: "code",
    scope: "openid profile email",
    ...overrides,
  }).toString();
}

/** Exchange an authorization code at the x509 realm's token endpoint; returns the access token's claims. */
export async function claimsForCode(code: string): Promise<Record<string, any>> {
  const res = await fetch(`${BASE_URL}${X509_TOKEN_ENDPOINT}`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: `${BASE_URL}/auth/callback`,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    }),
  });
  const tokens = (await res.json()) as { access_token?: string };
  if (!tokens.access_token) throw new Error(`Token exchange failed (${res.status}): ${JSON.stringify(tokens)}`);
  return JSON.parse(Buffer.from(tokens.access_token.split(".")[1], "base64url").toString());
}
