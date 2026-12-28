import { test, expect, request as playwrightRequest, type APIRequestContext, type APIResponse } from "@playwright/test";
import { BASE_URL, REALM, lines } from "./helpers.js";
import { SP_URL, SAML_ENDPOINT, inflateQuery, xmlAttr, xmlText, type SpMessage } from "./saml-logout.js";

// An SP-initiated SAML sign-in, the way a browser starts it: the SP sends an
// AuthnRequest to the realm's SAML endpoint, and the realm opts in to the
// unstyled theme, so the browser is handed to the login SPA with a 303. The
// hand-off keeps the guarantees of docs/architecture/threat-model.md: a path
// only, no X-Unstyled-* header, and one no-store Cache-Control line, on every
// supported Keycloak minor.

const NAVIGATE = { Accept: "text/html", "Sec-Fetch-Mode": "navigate" };
const CLIENT = "saml-test-client";
const REALM_URL = `${BASE_URL}/realms/${REALM}`;

// An AuthnRequest from the fixture SP for the client, as the SP sends it.
async function authnRequest(binding: "POST" | "REDIRECT", relayState?: string): Promise<SpMessage> {
  const params = new URLSearchParams({ client: CLIENT, idp: REALM_URL, binding });
  if (relayState) params.set("relayState", relayState);
  const sp = await playwrightRequest.newContext({ extraHTTPHeaders: { Accept: "application/json" } });
  try {
    const res = await sp.get(`${SP_URL}/sso-initiate?${params}`);
    expect(res.status()).toBe(200);
    return (await res.json()) as SpMessage;
  } finally {
    await sp.dispose();
  }
}

/** The message as a browser delivers it: a GET of the redirect URL or a form POST, with a navigation's headers. */
function deliver(browser: APIRequestContext, message: SpMessage): Promise<APIResponse> {
  if (message.binding === "REDIRECT") return browser.get(message.url, { maxRedirects: 0, headers: NAVIGATE });
  const form: Record<string, string> = { SAMLRequest: message.SAMLRequest! };
  if (message.relayState) form.RelayState = message.relayState;
  return browser.post(message.url, { form, maxRedirects: 0, headers: NAVIGATE });
}

/** The 303 to the login UI: a path, one no-store line, and no marker header. */
function expectHandoff(res: APIResponse, what: string): void {
  expect(res.status(), what).toBe(303);
  const location = res.headers()["location"];
  expect(location, what).toMatch(/^\/(?![/\\])/);
  const url = new URL(location, "http://not-the-origin.invalid");
  expect(url.origin, what).toBe("http://not-the-origin.invalid");
  expect(url.pathname, what).toBe("/login");
  // The flow is the path of the login action on the realm, with no origin and
  // no session_code or execution.
  const flow = url.searchParams.get("flow")!;
  expect(flow, what).toMatch(new RegExp(`^/realms/${REALM}/login-actions/authenticate\\?`));
  expect(location, what).not.toMatch(/session_code|execution/);
  const cacheControl = lines(res, "cache-control");
  expect(cacheControl, `${what}: Cache-Control lines`).toHaveLength(1);
  expect(cacheControl[0], what).toContain("no-store");
  expect(res.headersArray().filter((h) => /^x-unstyled-/i.test(h.name)), `${what}: an X-Unstyled-* header`).toEqual([]);
}

let browser: APIRequestContext;
test.beforeEach(async () => {
  browser = await playwrightRequest.newContext({ baseURL: BASE_URL });
});
test.afterEach(async () => {
  await browser.dispose();
});

test.describe("The SP-initiated SAML hand-off", () => {
  test("the fixture SP's redirect-binding AuthnRequest is a well-formed request for the client", async () => {
    const message = await authnRequest("REDIRECT", "back");
    expect(message.url).toContain(`${SAML_ENDPOINT}?`);
    const xml = inflateQuery(message.url, "SAMLRequest");
    expect(xml).toMatch(/^<samlp:AuthnRequest\b/);
    expect(xmlAttr(xml, "AuthnRequest", "Destination")).toBe(`${REALM_URL}/protocol/saml`);
    expect(xmlAttr(xml, "AuthnRequest", "AssertionConsumerServiceURL")).toBe("http://localhost:4001/acs");
    expect(xmlAttr(xml, "AuthnRequest", "ID")).toMatch(/^ID_/);
    const issued = Date.parse(xmlAttr(xml, "AuthnRequest", "IssueInstant"));
    expect(Math.abs(Date.now() - issued)).toBeLessThan(60_000);
    expect(xmlText(xml, "Issuer")).toBe(CLIENT);
    expect(new URL(message.url).searchParams.get("RelayState")).toBe("back");
  });

  test("a redirect-binding AuthnRequest is handed to the login UI with a path-only Location, one no-store line and no X-Unstyled-* header", async () => {
    const res = await deliver(browser, await authnRequest("REDIRECT", "after-login"));
    expectHandoff(res, "redirect-binding hand-off");
  });

  test("a POST-binding AuthnRequest ends in the same hand-off, one hop later", async () => {
    // Keycloak answers the POST with its own redirect to the login action, which
    // the browser follows with a navigation; the hand-off is that response.
    const first = await deliver(browser, await authnRequest("POST", "after-login"));
    expect(first.status()).toBe(302);
    const next = new URL(first.headers()["location"], BASE_URL);
    const res = await browser.get(`${next.pathname}${next.search}`, { maxRedirects: 0, headers: NAVIGATE });
    expectHandoff(res, "POST-binding hand-off");
  });

  test("the fixture SP refuses an IdP on a host the specs do not use", async () => {
    const sp = await playwrightRequest.newContext({ extraHTTPHeaders: { Accept: "application/json" } });
    try {
      const res = await sp.get(`${SP_URL}/sso-initiate?${new URLSearchParams({ client: CLIENT, idp: "http://attacker.example/realms/x", binding: "REDIRECT" })}`);
      expect(res.status()).toBe(400);
    } finally {
      await sp.dispose();
    }
  });

  test("a client that asks for JSON gets the login page, not a hand-off", async () => {
    const message = await authnRequest("REDIRECT");
    const res = await browser.get(message.url, { maxRedirects: 0, headers: { Accept: "application/json" } });
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("application/json");
    expect((await res.json()).page).toBe("login");
    expect(res.headersArray().filter((h) => /^x-unstyled-/i.test(h.name))).toEqual([]);
  });
});
