import { request as httpRequest } from "node:http";
import { test, expect, request as playwrightRequest, type APIResponse } from "@playwright/test";
import { BASE_URL, KEYCLOAK_URL, REALM, CLIENT_ID, CLIENT_SECRET, AUTH_ENDPOINT, authQuery } from "./helpers.js";

test.describe("Cookies on the hand-off", () => {
  test("the hand-off keeps every auth-session cookie", async ({ request }) => {
    // A browser navigation is handed to the login UI (303); the auth-session
    // cookies Keycloak set must ride along on that hand-off.
    const res = await request.get(`${AUTH_ENDPOINT}?${authQuery()}`, {
      headers: { Accept: "text/html" },
      maxRedirects: 0,
    });
    expect(res.status()).toBe(303);

    const setCookies = res.headersArray().filter((h) => h.name.toLowerCase() === "set-cookie");
    const cookieNames = setCookies.map((h) => h.value.split("=")[0]);
    expect(cookieNames).toContain("AUTH_SESSION_ID");
    expect(cookieNames).toContain("KC_RESTART");
  });

  // The hand-off 303 must not drop or rewrite what Keycloak sets with its page:
  // cookie attributes (Path, Secure, HttpOnly, SameSite, Max-Age, Expires). The
  // JSON contract page for the same request is the reference, and both come
  // from the provider. Only the cookie values are random, so they are cut off
  // and everything after them is compared whole and in order.
  function cookieAttributes(res: APIResponse): Record<string, string[]> {
    const cookies: Record<string, string[]> = {};
    for (const { name, value } of res.headersArray()) {
      if (name.toLowerCase() !== "set-cookie") continue;
      const [pair, ...attributes] = value.split(";").map((part) => part.trim());
      cookies[pair.split("=")[0]] = attributes;
    }
    return cookies;
  }

  // A fresh client per request: a shared one would send the AUTH_SESSION_ID it
  // was just given, and Keycloak would not set it again.
  async function authRequest(accept: string): Promise<APIResponse> {
    const client = await playwrightRequest.newContext({ baseURL: BASE_URL });
    try {
      return await client.get(`${AUTH_ENDPOINT}?${authQuery()}`, { headers: { Accept: accept }, maxRedirects: 0 });
    } finally {
      await client.dispose();
    }
  }

  test("the hand-off 303 keeps every attribute of the auth-session cookies Keycloak sets with its page", async () => {
    const page = await authRequest("application/json");
    expect(page.status()).toBe(200);
    const expected = cookieAttributes(page);

    // Guard against comparing nothing: Keycloak scopes these to the realm and
    // keeps them away from scripts.
    for (const name of ["AUTH_SESSION_ID", "KC_RESTART"]) {
      expect(expected[name], `${name} from the JSON page`).toBeDefined();
      expect(expected[name]).toContain("Path=/realms/test-realm/");
      expect(expected[name].map((a) => a.toLowerCase())).toContain("httponly");
      expect(expected[name].some((a) => /^samesite=/i.test(a)), `${name} SameSite`).toBe(true);
    }

    const handoff = await authRequest("text/html");
    expect(handoff.status()).toBe(303);
    const relayed = cookieAttributes(handoff);
    for (const name of ["AUTH_SESSION_ID", "KC_RESTART"]) {
      expect(relayed[name], `hand-off: ${name}`).toEqual(expected[name]);
    }
  });
});

// ── Responses the filters leave alone ───────────────────────────────
// The terminal filter looks at every response under /realms/. These endpoints
// are none of its business, so what a client receives must be what Keycloak
// sends. The baseline is a second, stock Keycloak: the same version, database,
// realms and signing keys, with no Unstyled provider
// (compose/docker-compose.stock-keycloak.yml). Each request goes to both, directly
// (the edge is not part of what is compared), and the status, every header
// line in order, and the body must match; Date is the one header that differs
// by request. A `/token` success carries fresh tokens each time, so its body is
// compared by shape and by what the tokens say.

const STOCK_URL = process.env.KEYCLOAK_STOCK_URL;
const STOCK_REQUIRED = process.env.UNSTYLED_E2E_STOCK === "1";
const REALM_URL = `/realms/${REALM}`;
const OIDC = `${REALM_URL}/protocol/openid-connect`;
const CREDENTIALS = { client_id: CLIENT_ID, client_secret: CLIENT_SECRET };
const JSON_ACCEPT = "application/json";

interface Raw {
  status: number;
  /** Every header line as sent, in order, with the name lowercased. */
  headers: Array<[string, string]>;
  body: Buffer;
}

/** One request with the response's header lines and bytes untouched: a client library would merge repeated headers. */
function raw(origin: string, path: string, init: { method?: string; headers?: Record<string, string>; form?: Record<string, string> } = {}): Promise<Raw> {
  const body = init.form ? new URLSearchParams(init.form).toString() : undefined;
  const headers: Record<string, string> = { ...init.headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    headers["Content-Length"] = String(Buffer.byteLength(body));
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest(new URL(path, origin), { method: init.method ?? "GET", headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const pairs: Array<[string, string]> = [];
        for (let i = 0; i < res.rawHeaders.length; i += 2) pairs.push([res.rawHeaders[i].toLowerCase(), res.rawHeaders[i + 1]]);
        resolve({ status: res.statusCode ?? 0, headers: pairs, body: Buffer.concat(chunks) });
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

const PER_REQUEST_HEADERS = new Set(["date"]);
const withoutPerRequest = (headers: Raw["headers"], extra: string[] = []) =>
  headers.filter(([name]) => !PER_REQUEST_HEADERS.has(name) && !extra.includes(name));

/** What holds of any response, with or without a baseline. */
function expectUntouched(what: string, res: Raw): void {
  expect(res.headers.filter(([name]) => name.startsWith("x-unstyled-")), `${what}: an X-Unstyled-* header`).toEqual([]);
  const length = res.headers.find(([name]) => name === "content-length");
  if (length) expect(Number(length[1]), `${what}: Content-Length`).toBe(res.body.length);
}

/** Send the same request to both Keycloaks and require identical answers. Returns the provider's. */
async function expectSame(what: string, path: string, init: Parameters<typeof raw>[2], status: number): Promise<Raw> {
  const [provider, stock] = await Promise.all([raw(KEYCLOAK_URL, path, init), raw(STOCK_URL!, path, init)]);
  expect(provider.status, `${what}: status`).toBe(status);
  expect(stock.status, `${what}: the baseline's status`).toBe(status);
  expectUntouched(what, provider);
  expect(withoutPerRequest(provider.headers), `${what}: headers`).toEqual(withoutPerRequest(stock.headers));
  expect(provider.body.equals(stock.body), `${what}: the body is byte-identical (${provider.body.length} and ${stock.body.length} bytes)`).toBe(true);
  return provider;
}

/** A JWT's header. */
function jwtHeader(jwt: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(jwt.split(".")[0], "base64url").toString("utf8")) as Record<string, unknown>;
}

/** A JWT's payload, read without verifying it: only what it says is compared. */
function claims(jwt: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8")) as Record<string, unknown>;
}

test.describe("Keycloak's own responses pass through the filters untouched", () => {
  test.skip(!STOCK_URL && !STOCK_REQUIRED, "needs the stock Keycloak (compose/docker-compose.stock-keycloak.yml) and KEYCLOAK_STOCK_URL");

  test("the baseline is a Keycloak without Unstyled", async () => {
    // UNSTYLED_E2E_STOCK=1 says the stack is meant to have it, so a missing one fails instead of skipping.
    expect(STOCK_URL, "KEYCLOAK_STOCK_URL").toBeTruthy();
    expect(STOCK_URL).not.toBe(KEYCLOAK_URL);
    // The stock Keycloak has no json-login-v1 page: its login page is HTML whatever Accept says.
    const auth = `${OIDC}/auth?${authQuery()}`;
    const stock = await raw(STOCK_URL!, auth, { headers: { Accept: JSON_ACCEPT } });
    expect(stock.status).toBe(200);
    expect(stock.headers.find(([name]) => name === "content-type")?.[1]).toMatch(/^text\/html/);
    // The provider side treats test-realm as themed: the filters would otherwise
    // return early for that reason, and every comparison below would pass for it.
    const provider = await raw(KEYCLOAK_URL, auth, { headers: { Accept: JSON_ACCEPT } });
    expect(provider.headers.find(([name]) => name === "content-type")?.[1]).toMatch(/^application\/json/);
  });

  test("discovery", async () => {
    for (const accept of [JSON_ACCEPT, "*/*"]) {
      const res = await expectSame(`discovery (Accept: ${accept})`, `${REALM_URL}/.well-known/openid-configuration`, { headers: { Accept: accept } }, 200);
      expect(JSON.parse(res.body.toString("utf8")).token_endpoint).toContain(OIDC);
    }
  });

  test("certs", async () => {
    const res = await expectSame("certs", `${OIDC}/certs`, { headers: { Accept: JSON_ACCEPT } }, 200);
    expect(JSON.parse(res.body.toString("utf8")).keys.length).toBeGreaterThan(0);
  });

  test("token errors", async () => {
    const accept = { Accept: JSON_ACCEPT };
    const cases: Array<[string, Record<string, string>, number, string]> = [
      ["an unknown grant type", { ...CREDENTIALS, grant_type: "unstyled-e2e" }, 400, "unsupported_grant_type"],
      ["a code that was never issued", { ...CREDENTIALS, grant_type: "authorization_code", code: "not-a-code", redirect_uri: `${BASE_URL}/auth/callback` }, 400, "invalid_grant"],
      ["a wrong client secret", { client_id: CLIENT_ID, client_secret: "wrong", grant_type: "client_credentials" }, 401, "unauthorized_client"],
    ];
    for (const [what, form, status, error] of cases) {
      const res = await expectSame(`token, ${what}`, `${OIDC}/token`, { method: "POST", headers: accept, form }, status);
      expect(JSON.parse(res.body.toString("utf8")).error).toBe(error);
    }
  });

  test("token, userinfo and their answer to a missing token", async () => {
    const accept = { Accept: JSON_ACCEPT };
    const grant = { ...CREDENTIALS, grant_type: "client_credentials", scope: "openid" };
    const [provider, stock] = await Promise.all([
      raw(KEYCLOAK_URL, `${OIDC}/token`, { method: "POST", headers: accept, form: grant }),
      raw(STOCK_URL!, `${OIDC}/token`, { method: "POST", headers: accept, form: grant }),
    ]);
    for (const res of [provider, stock]) {
      expect(res.status).toBe(200);
      expectUntouched("token", res);
    }
    // Fresh tokens make the bodies, and so Content-Length, differ: compare everything else.
    const sameHeaders = (res: Raw) => withoutPerRequest(res.headers).filter(([name]) => name !== "content-length");
    expect(sameHeaders(provider)).toEqual(sameHeaders(stock));
    const tokens = [provider, stock].map((res) => JSON.parse(res.body.toString("utf8")) as Record<string, unknown>);
    expect(Object.keys(tokens[0])).toEqual(Object.keys(tokens[1]));
    for (const key of Object.keys(tokens[0])) {
      if (!/token$/.test(key) && key !== "session_state" && key !== "expires_in") expect(tokens[0][key], key).toEqual(tokens[1][key]);
    }
    // A lifetime counts down to the second the token was made in, so the two may be a second apart.
    expect(Math.abs((tokens[0].expires_in as number) - (tokens[1].expires_in as number)), "expires_in").toBeLessThanOrEqual(1);
    const [a, b] = tokens.map((t) => claims(t.access_token as string));
    for (const claim of ["iss", "azp", "typ", "preferred_username", "sub"]) expect(a[claim], claim).toEqual(b[claim]);
    expect(Object.keys(a).sort(), "the access token's claims").toEqual(Object.keys(b).sort());
    const [headerA, headerB] = tokens.map((t) => jwtHeader(t.access_token as string));
    for (const field of ["alg", "typ"]) expect(headerA[field], field).toEqual(headerB[field]);
    // The same realm keys sign both, so the key id is the same too.
    expect(headerA.kid, "kid").toEqual(headerB.kid);
    expect(a.iss).toBe(`${BASE_URL}${REALM_URL}`);

    // Each Keycloak's own token, to the same endpoint of each.
    const bearer = (t: Record<string, unknown>) => ({ Accept: JSON_ACCEPT, Authorization: `Bearer ${t.access_token as string}` });
    const [userinfo, userinfoStock] = await Promise.all([
      raw(KEYCLOAK_URL, `${OIDC}/userinfo`, { headers: bearer(tokens[0]) }),
      raw(STOCK_URL!, `${OIDC}/userinfo`, { headers: bearer(tokens[1]) }),
    ]);
    expect(userinfo.status).toBe(200);
    expectUntouched("userinfo", userinfo);
    expect(withoutPerRequest(userinfo.headers)).toEqual(withoutPerRequest(userinfoStock.headers));
    expect(userinfo.body.equals(userinfoStock.body), "userinfo: the body is byte-identical").toBe(true);
    expect(JSON.parse(userinfo.body.toString("utf8")).preferred_username).toBe(a.preferred_username);

    await expectSame("userinfo without a token", `${OIDC}/userinfo`, { headers: accept }, 401);
  });

  // The terminal filter reads a 200 HTML page under /realms/ to look for a
  // form_post, up to 64 KiB. The filler here is not shaped like a form_post, so
  // this proves that plain HTML, and JSON, pass through untouched at every size,
  // on both sides of the limit. The limit itself (a form_post page just under
  // and over 64 KiB) is covered by the unit tests only.
  test("a large response under /realms/", async () => {
    const sizes = { html: [40_000, 65_535, 65_536, 65_537, 70_000, 1_048_576], json: [1_048_576] };
    for (const [kind, bytes] of Object.entries(sizes)) {
      for (const size of bytes) {
        for (const accept of [JSON_ACCEPT, "text/html"]) {
          const res = await expectSame(`${kind} of ${size} bytes (Accept: ${accept})`, `${REALM_URL}/unstyled-e2e-large/${kind}/${size}`, { headers: { Accept: accept } }, 200);
          expect(res.body.length).toBe(size);
        }
      }
    }
  });
});
