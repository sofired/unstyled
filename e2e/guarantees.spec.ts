import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { test, expect, request as playwrightRequest, type APIRequestContext, type APIResponse } from "@playwright/test";
import {
  AUTH_ENDPOINT,
  BASE_URL,
  CLIENT_ID,
  KEYCLOAK_URL,
  REALM,
  RP_CALLBACK,
  TOKEN_ENDPOINT,
  adminToken,
  cookies,
  keycloakLog,
  lines,
  authQuery,
  createTestUser,
  accountConsoleResetLink,
  useMailCatcher,
  useRealmPatch,
} from "./helpers.js";
import { newClient, pageOf, sendToIdp, signIn, spLogoutRequest } from "./saml-logout.js";

// What Unstyled's own response handling owns, end to end through Keycloak, the
// provider's filters and the nginx edge (docs/architecture/responsibilities.md, "The
// boundary"): a path-only hand-off, no X-Unstyled-* header, no-store on what it
// translates or hands off, every spelling of the action-token path, and a
// realm's own SPA URL. Keycloak's and the deployer's duties are not tested here.
// Guarantee 5, fail open, needs an injected fault: it is fail-open.spec.ts.

const NAVIGATE = { Accept: "text/html", "Sec-Fetch-Mode": "navigate" };
const JSON_ACCEPT = { Accept: "application/json" };
const TOKEN_PATH = `/realms/${REALM}/login-actions/action-token`;

let client: APIRequestContext;
// Every response the tests below receive, so the marker check covers all of them.
let seen: Array<{ what: string; res: APIResponse }> = [];

test.beforeEach(async () => {
  client = await playwrightRequest.newContext({ baseURL: BASE_URL });
  seen = [];
});
test.afterEach(async () => {
  for (const { what, res } of seen) {
    expect(headerLines(res).filter((h) => /^x-unstyled-/i.test(h.name)), `${what}: an X-Unstyled-* header`).toEqual([]);
  }
  await client.dispose();
});

/** The raw header lines, one entry per line: a merged header would hide a second Cache-Control. */
function headerLines(res: APIResponse): Array<{ name: string; value: string }> {
  return res.headersArray();
}

/**
 * A GET with the path exactly as given, after BASE_URL's own path (BASE_URL is an origin with an
 * optional path). Playwright's request context parses the URL first, which decodes and drops `%2E`
 * and `%2E%2E` segments before they are sent.
 */
function rawGet(
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; location?: string; rawHeaders: string[] }> {
  const base = new URL(BASE_URL);
  if (base.search || base.hash) throw new Error(`BASE_URL has a query or fragment: ${BASE_URL}`);
  const { port, protocol, pathname } = base;
  // An IPv6 host comes back in brackets, which the socket layer does not take.
  const hostname = base.hostname.replace(/^\[(.*)\]$/, "$1");
  const open = protocol === "https:" ? httpsRequest : httpRequest;
  const target = pathname.replace(/\/$/, "") + path;
  return new Promise((resolve, reject) => {
    const req = open({ hostname, port, path: target, method: "GET", headers, timeout: 15_000 }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0, location: res.headers.location, rawHeaders: res.rawHeaders });
    });
    req.on("timeout", () => req.destroy(new Error(`GET ${target} timed out`)));
    req.on("error", reject);
    req.end();
  });
}

/** Make a request without following redirects and keep the response for the marker check. */
async function send(
  who: APIRequestContext,
  method: "get" | "head" | "post",
  url: string,
  options: { headers?: Record<string, string>; form?: Record<string, string> } = {},
): Promise<APIResponse> {
  const res = await who[method](url, { maxRedirects: 0, ...options });
  seen.push({ what: `${method.toUpperCase()} ${url.replace(/\?.*/, "")}`, res });
  return res;
}

function expectOneNoStore(res: APIResponse, what: string): void {
  const cacheControl = lines(res, "cache-control");
  expect(cacheControl, `${what}: Cache-Control lines`).toHaveLength(1);
  expect(cacheControl[0], what).toContain("no-store");
}

/** A hand-off Location is a path and query that starts with one slash, never an origin. */
function expectPathOnly(location: string | undefined, what: string): URL {
  expect(location, `${what}: Location`).toBeTruthy();
  expect(location, what).toMatch(/^\/(?![/\\])/);
  const url = new URL(location!, "http://not-the-origin.invalid");
  expect(url.origin, what).toBe("http://not-the-origin.invalid");
  return url;
}

/** A browser navigation to the auth endpoint, handed to the SPA. */
function navigate(who: APIRequestContext, base = BASE_URL, headers: Record<string, string> = {}) {
  return send(who, "get", `${base}${AUTH_ENDPOINT}?${authQuery()}`, { headers: { ...NAVIGATE, ...headers } });
}

/**
 * Sets a realm attribute and returns a function that puts back the previous value. An attribute
 * that was unset is put back as "", which the provider treats as unset (LoginUiSettings: a blank
 * value is unset), as global-setup's reset does.
 */
function setRealmAttribute(name: string, value: string): Promise<() => Promise<void>> {
  return useRealmPatch({ attributes: { [name]: value } });
}

/** A logged-in redirect, as a JSON client gets it: log in to the auth endpoint and return the POST response. */
async function loginWith(who: APIRequestContext, accept: string, query: Record<string, string> = {}) {
  const user = await createTestUser();
  try {
    const page = await (await send(who, "get", `${AUTH_ENDPOINT}?${authQuery(query)}`, { headers: JSON_ACCEPT })).json();
    const res = await send(who, "post", page.actionUrl, {
      headers: { Accept: accept },
      form: { username: user.username, password: user.password },
    });
    // Read now: the caller may dispose the client, which disposes the response.
    return { res, text: await res.text() };
  } finally {
    await user.remove();
  }
}

test.describe("Guarantee 1: the hand-off passes a path only", () => {
  test("a browser hand-off is a path to the SPA, and its flow carries no session_code or execution", async () => {
    const res = await navigate(client);
    expect(res.status()).toBe(303);
    const location = res.headers()["location"];
    const url = expectPathOnly(location, "browser hand-off");
    expect(url.pathname).toBe("/login");
    const flow = url.searchParams.get("flow")!;
    expectPathOnly(flow, "flow");
    expect(flow).toMatch(new RegExp(`^/realms/${REALM}/login-actions/authenticate\\?`));
    expect(location).not.toMatch(/session_code|execution/);
    expect(flow).not.toMatch(/session_code|execution/);
  });

  test("a hand-off from a client that already holds an auth session still carries no session_code or execution", async () => {
    const first = await navigate(client);
    expect(first.status()).toBe(303);
    // The second navigation is a re-entry only if the client really sends Keycloak's auth session cookie back.
    expect((await client.storageState()).cookies.map((c) => c.name), "the cookie the re-entry rests on").toContain("AUTH_SESSION_ID");
    const second = await navigate(client);
    expect(second.status()).toBe(303);
    const location = second.headers()["location"];
    const url = expectPathOnly(location, "re-entry hand-off");
    expect(url.pathname).toBe("/login");
    const flow = url.searchParams.get("flow")!;
    expectPathOnly(flow, "re-entry flow");
    expect(location).not.toMatch(/session_code|execution/);
    expect(flow).not.toMatch(/session_code|execution/);
  });

  // With a fixed KC_HOSTNAME no Host or forwarded header may move the target. Through the edge,
  // nginx sets X-Forwarded-Host from the Host it was sent and drops the client's own, so a forged
  // X-Forwarded-Host reaches Keycloak only on its direct port, where Keycloak does not trust it.
  for (const [route, base] of [["through the edge", BASE_URL], ["on Keycloak's own port", KEYCLOAK_URL]] as const) {
    const forgeries: Array<Record<string, string>> = [
      { Host: "evil.example" },
      { "X-Forwarded-Host": "evil.example" },
      { Host: "evil.example:9999", "X-Forwarded-Host": "evil.example", "X-Forwarded-Proto": "https", "X-Forwarded-Port": "9999" },
    ];
    for (const forged of forgeries) {
      test(`forged ${Object.keys(forged).join(" and ")} ${route} do not change either hand-off`, async () => {
        const browser = await navigate(client, base, forged);
        expect(browser.status()).toBe(303);
        const browserLocation = browser.headers()["location"];
        expectPathOnly(browserLocation, "browser hand-off");
        expect(decodeURIComponent(browserLocation)).not.toContain("evil.example");

        const spelled = `${TOKEN_PATH}?key=k-1&execution=e-1&client_id=c-1&tab_id=t-1`;
        const reference = await send(client, "get", `${base}${spelled}`, { headers: NAVIGATE });
        const token = await send(client, "get", `${base}${spelled}`, { headers: { ...NAVIGATE, ...forged } });
        expect(token.status()).toBe(303);
        expect(token.headers()["location"]).toBe(reference.headers()["location"]);
        expect(token.headers()["location"]).toBe(`/login?flow=${encodeURIComponent(spelled)}`);
      });
    }
  }
});

test.describe("Guarantee 2: X-Unstyled-* markers never reach a client", () => {
  // Each response class the suite sees, translated and not. afterEach checks every response
  // this file receives; this table makes sure the classes the filter does not touch are among them.
  test("no response class carries one, translated or not", async () => {
    const upstream = (accept: string) =>
      send(client, "get", `${BASE_URL}/realms/upstream/protocol/openid-connect/auth?${new URLSearchParams({
        client_id: "test-realm-broker",
        redirect_uri: `${BASE_URL}/realms/test-realm/broker/upstream/endpoint`,
        response_type: "code",
        scope: "openid",
      })}`, { headers: { Accept: accept } });

    const jsonPage = await send(client, "get", `${AUTH_ENDPOINT}?${authQuery()}`, { headers: JSON_ACCEPT });
    expect(jsonPage.headers()["content-type"]).toContain("application/json");
    const htmlPage = await upstream("text/html");
    expect(htmlPage.headers()["content-type"]).toContain("text/html");
    expect((await upstream("application/json")).status()).toBe(200);
    expect((await send(client, "get", `${AUTH_ENDPOINT}?${authQuery({ client_id: "no-such-client" })}`, { headers: JSON_ACCEPT })).status()).toBe(400);
    expect((await send(client, "get", `/realms/${REALM}/.well-known/openid-configuration`)).status()).toBe(200);
    expect((await send(client, "post", `/realms/${REALM}/protocol/openid-connect/token`, { form: { grant_type: "authorization_code" } })).status()).toBeGreaterThanOrEqual(400);
    expect((await navigate(client)).status()).toBe(303);
    expect((await send(client, "get", `${TOKEN_PATH}?key=k`, { headers: NAVIGATE })).status()).toBe(303);
    const redirect = (await loginWith(client, "application/json")).res;
    expect(Object.keys(await redirect.json())).toEqual(["redirect"]);
  });
});

test.describe("Guarantee 3: what Unstyled translates or hands off is no-store, in one line", () => {
  test("the hand-off 303s (browser, action-token, and its trailing-slash spelling) carry one no-store line", async () => {
    expectOneNoStore(await navigate(client), "browser hand-off");
    for (const path of [TOKEN_PATH, `${TOKEN_PATH}/`]) {
      expectOneNoStore(await send(client, "get", `${path}?key=k`, { headers: NAVIGATE }), `action-token ${path}`);
    }
  });

  test("a {redirect} from a finished login carries one no-store line", async () => {
    const { res } = await loginWith(client, "application/json");
    expect(Object.keys(await res.json())).toEqual(["redirect"]);
    expectOneNoStore(res, "login redirect");
  });

  test("a {redirect} from prompt=none without a session carries one no-store line", async () => {
    const res = await send(client, "get", `${AUTH_ENDPOINT}?${authQuery({ prompt: "none" })}`, { headers: JSON_ACCEPT });
    expect(new URL((await res.json()).redirect).searchParams.get("error")).toBe("login_required");
    expectOneNoStore(res, "prompt=none redirect");
  });

  test("a {formPost} carries one no-store line", async () => {
    const { res } = await loginWith(client, "application/json", { redirect_uri: RP_CALLBACK, response_mode: "form_post" });
    expect(Object.keys(await res.json())).toEqual(["formPost"]);
    expectOneNoStore(res, "formPost");
  });

  test("the redirect-binding SAML logout reply, a {redirect}, carries one no-store line", async () => {
    const saml = await newClient();
    try {
      await signIn(saml, "saml-redirect");
      const res = await sendToIdp(saml, await spLogoutRequest("saml-redirect-client", "REDIRECT", { relayState: "rr" }));
      seen.push({ what: "SAML redirect-binding logout", res });
      expect(Object.keys(await pageOf(res))).toEqual(["redirect"]);
      expectOneNoStore(res, "SAML redirect-binding logout");
    } finally {
      await saml.dispose();
    }
  });
});

test.describe("Guarantee 3, OIDC logout", () => {
  // The fixture SPA's client: public, with the logged-out view as its post-logout redirect.
  test("an RP-initiated logout with an id_token_hint ends in a {redirect} with one no-store line", async () => {
    const user = await createTestUser();
    try {
      const login = await (await send(client, "get", `${AUTH_ENDPOINT}?${authQuery({ client_id: "spa-logout-app" })}`, { headers: JSON_ACCEPT })).json();
      const signedIn = await (await send(client, "post", login.actionUrl, { headers: JSON_ACCEPT, form: { username: user.username, password: user.password } })).json();
      const code = new URL(signedIn.redirect).searchParams.get("code")!;
      const tokens = await (await send(client, "post", TOKEN_ENDPOINT, {
        form: { grant_type: "authorization_code", client_id: "spa-logout-app", code, redirect_uri: `${BASE_URL}/auth/callback` },
      })).json();

      const loggedOut = `${BASE_URL}/login?loggedout=1`;
      const res = await send(client, "get", `/realms/${REALM}/protocol/openid-connect/logout?${new URLSearchParams({
        id_token_hint: tokens.id_token, post_logout_redirect_uri: loggedOut, state: "s-1",
      })}`, { headers: JSON_ACCEPT });
      expect(Object.keys(await res.json())).toEqual(["redirect"]);
      expectOneNoStore(res, "OIDC logout redirect");
    } finally {
      await user.remove();
    }
  });
});

test.describe("Guarantee 4: a mailed action-token link is handed off in every spelling Keycloak routes", () => {
  test("a real mailed reset link is handed off plain, with a trailing slash and by HEAD, and the hand-off keeps the token from Keycloak until the SPA's JSON fetch", async () => {
    const restoreSmtp = await useMailCatcher();
    let user: Awaited<ReturnType<typeof createTestUser>> | undefined;
    try {
      user = await createTestUser();
      const link = new URL(await accountConsoleResetLink(user));
      expect(link.origin).toBe(BASE_URL);
      expect(link.pathname).toBe(TOKEN_PATH);
      const query = link.search;
      const flow = `/login?flow=${encodeURIComponent(`${TOKEN_PATH}${query}`)}`;

      // The raw route reaches the same filter as the Playwright route below: the mailed spelling is handed off.
      const handedOff = await rawGet(`${TOKEN_PATH}${query}`, NAVIGATE);
      expect(handedOff.status, "raw GET of the mailed link").toBe(303);
      expect(handedOff.location, "raw GET of the mailed link").toBe(flow);

      // A spelling Keycloak rejects is not handed off and does not reach the token as a 200 or a 302.
      // This runs first, before the token has been fetched: a spelling Keycloak routed and served would
      // give a 200 or a 302 here, where a token already acted on could hide it behind an error page.
      for (const path of [
        `${TOKEN_PATH};x=y`,
        `/realms/${REALM}/login-actions/%61ction-token`,
        `${TOKEN_PATH}%2f`,
        `/realms/${REALM}/login-actions//action-token`,
        `/realms/${REALM};x=1/login-actions/action-token`,
        `/%72ealms/${REALM}/login-actions/action-token`,
        `/realms/${REALM}/login-actions/%2E/action-token`,
        `/realms/${REALM}/login-actions/%2E%2E/action-token`,
      ]) {
        const res = await rawGet(`${path}${query}`, NAVIGATE);
        expect([303, 400, 404], path).toContain(res.status);
        // rawHeaders alternates names and values; the afterEach marker check cannot see this response.
        const names = res.rawHeaders.filter((_, i) => i % 2 === 0);
        expect(names.filter((n) => /^x-unstyled-/i.test(n)), `${path}: an X-Unstyled-* header`).toEqual([]);
        if (res.status === 303) expect(res.location, path).toBe(flow);
      }

      // Accept: empty (Playwright sends the header, empty; the absent header is the unit test
      // ActionTokenRequestFilterTest), */*, text/html; GET and HEAD; plain and one trailing slash.
      // None of these reaches the token.
      for (const method of ["get", "head"] as const) {
        for (const path of [TOKEN_PATH, `${TOKEN_PATH}/`]) {
          for (const headers of [{ Accept: "" }, { Accept: "*/*" }, { Accept: "text/html" }]) {
            const what = `${method.toUpperCase()} ${path} Accept "${headers.Accept}"`;
            const res = await send(client, method, `${path}${query}`, { headers });
            expect(res.status(), what).toBe(303);
            // The mailed link's own query, key and execution included, unchanged, on the path without the slash.
            expect(res.headers()["location"], what).toBe(flow);
            expectOneNoStore(res, what);
          }
        }
      }

      // The SPA's fetch is the first time Keycloak sees the token: the reset form, not an error.
      const spa = await playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: JSON_ACCEPT });
      try {
        const step = await spa.get(`${TOKEN_PATH}${query}`);
        seen.push({ what: "the SPA's token fetch", res: step });
        expect(step.status()).toBe(200);
        expect((await step.json()).page).toBe("update-password");
      } finally {
        await spa.dispose();
      }

      // What Keycloak routed and what the path matcher says agreed throughout (it logs once, if they differ).
      expect(
        keycloakLog().includes("what Keycloak routed to the action-token endpoint and what the path matcher says differ"),
        "the filter logged that Keycloak's route and its path matcher disagree",
      ).toBe(false);
    } finally {
      await user?.remove();
      await restoreSmtp();
    }
  });

  // Translations.wantsJson decides, for a GET or HEAD: any application/json (or +json) range with q > 0,
  // in any case and any position, is a JSON client and goes to Keycloak untouched. Anything else,
  // application/* included, is a browser. A key that is not a real token keeps these from reaching a real one.
  const accepts: Array<[string, boolean]> = [
    ["text/html, application/json", false],
    ["application/json;q=0.1, text/html", false],
    ["Application/JSON", false],
    ["application/*", true],
  ];
  for (const [accept, handedOff] of accepts) {
    test(`Accept "${accept}" on the action-token path is ${handedOff ? "handed off" : "left to Keycloak"}`, async () => {
      const spelled = `${TOKEN_PATH}?key=k-accept&execution=e-1`;
      const res = await send(client, "get", spelled, { headers: { Accept: accept } });
      if (handedOff) {
        expect(res.status()).toBe(303);
        expect(res.headers()["location"]).toBe(`/login?flow=${encodeURIComponent(spelled)}`);
        expectOneNoStore(res, `Accept ${accept}`);
      } else {
        expect(res.status()).not.toBe(303);
        expect(res.headers()["location"]).toBeUndefined();
      }
    });
  }

  // The hand-off reflects the link's raw query into `flow`, as one percent-encoded value. Whatever a
  // hostile link puts there must stay inside it: one Location, a path, no header or cookie of ours.
  const hostile: Array<[string, string]> = [
    ["a CRLF", "key=k%0d%0aX-Injected:%201&execution=e"],
    ["a protocol-relative URL", "key=k&next=//evil.example/x"],
    ["an escaped backslash", "key=k&next=%5Cevil.example"],
    ["an escaped fragment", "key=k%23frag&execution=e"],
    ["a repeated parameter", "key=a&key=b&execution=e"],
    ["an empty query", ""],
  ];
  for (const [what, raw] of hostile) {
    test(`a query with ${what} is carried inside flow and nothing more`, async () => {
      const plain = await send(client, "get", `${TOKEN_PATH}?key=k`, { headers: NAVIGATE });
      const res = await send(client, "get", `${TOKEN_PATH}?${raw}`, { headers: NAVIGATE });
      expect(res.status()).toBe(303);
      expect(lines(res, "location"), "Location lines").toHaveLength(1);
      expect(headerLines(res).map((h) => h.name.toLowerCase())).not.toContain("x-injected");
      const url = expectPathOnly(res.headers()["location"], what);
      expect(url.pathname).toBe("/login");
      expect([...url.searchParams.keys()]).toEqual(["flow"]);
      expect(url.searchParams.get("flow")).toBe(`${TOKEN_PATH}${raw === "" ? "" : `?${raw}`}`);
      // The hand-off sets no cookie of its own: it matches what a plain request gets.
      expect(cookies(res)).toEqual(cookies(plain));
      expectOneNoStore(res, what);
    });
  }
});

test.describe("A realm's own login UI URL", () => {
  const spelled = `${TOKEN_PATH}?key=k-1&execution=e-1`;

  test("hands off there, as a path, whether it was set as a path or as an absolute URL on the origin", async () => {
    for (const value of ["/spa-two", `${BASE_URL}/spa-two`]) {
      const restore = await setRealmAttribute("unstyled.loginUiUrl", value);
      try {
        const browser = await navigate(client);
        expect(browser.status(), value).toBe(303);
        expect(expectPathOnly(browser.headers()["location"], value).pathname).toBe("/spa-two");
        const token = await send(client, "get", spelled, { headers: NAVIGATE });
        expect(token.headers()["location"], value).toBe(`/spa-two?flow=${encodeURIComponent(spelled)}`);
      } finally {
        await restore();
      }
    }
  });

  // Keycloak logs each refusal message once per JVM, and three of these values share one message. The
  // log check proves a refusal only for the first value whose message was not already in the log; every
  // other test is annotated (log-check-shared or log-check-skipped), never passed silently. The refusal
  // itself is asserted for every value. The value, which carries a spa-leak marker, must never be logged.
  const origin = new URL(BASE_URL);
  const otherScheme = origin.protocol === "https:" ? "http:" : "https:";
  const refused: Array<{ what: string; value: string; message: string }> = [
    { what: "another host", value: "https://evil.example/spa-leak-1", message: "is not on Keycloak's frontend origin" },
    { what: "our host on the other scheme (a scheme downgrade where the origin is https)", value: `${otherScheme}//${origin.host}/spa-leak-2`, message: "is not on Keycloak's frontend origin" },
    { what: "a host that starts with our origin", value: `${BASE_URL}.evil.example/spa-leak-3`, message: "is not on Keycloak's frontend origin" },
    { what: "a protocol-relative URL", value: "//evil.example/spa-leak-4", message: "does not start with a single /" },
  ];
  const provenThisRun = new Set<string>();
  for (const { what, value, message } of refused) {
    test(`${what} is refused, logged without its value, and Keycloak's own response goes out`, async () => {
      const refusal = new RegExp(
        `SEVERE \\[io\\.sofired\\.unstyled\\.loginjson\\.filters\\].*The login UI URL from the realm attribute unstyled\\.loginUiUrl ${message}`,
      );
      const alreadyLogged = refusal.test(keycloakLog());
      const restore = await setRealmAttribute("unstyled.loginUiUrl", value);
      try {
        const browser = await navigate(client);
        expect(browser.status()).toBe(200);
        expect(browser.headers()["content-type"]).toContain("text/html");
        expect(browser.headers()["location"]).toBeUndefined();
        const token = await send(client, "get", spelled, { headers: NAVIGATE });
        expect(token.headers()["location"]).toBeUndefined();
        expect(token.status()).not.toBe(303);
      } finally {
        await restore();
      }
      if (!alreadyLogged) {
        await expect.poll(() => refusal.test(keycloakLog()), { message: "the refusal in Keycloak's log", timeout: 10_000 }).toBe(true);
        provenThisRun.add(message);
      } else if (provenThisRun.has(message)) {
        test.info().annotations.push({
          type: "log-check-shared",
          description: `This value's refusal logs the same message an earlier test proved ("${message}"), and Keycloak logs it once, so this test proves the refusal, not its own log line.`,
        });
      } else {
        const note = `The refusal was already in Keycloak's log before this test, so the log check cannot show this run logged it. Recreate keycloak before rerunning on one stack.`;
        test.info().annotations.push({ type: "log-check-skipped", description: note });
        console.warn(`! ${note}`);
      }
      const log = keycloakLog();
      // The spa-leak marker is unique to these values, so no other test's forged host can trip this.
      expect(log.includes("spa-leak-"), "the rejected value is in Keycloak's log").toBe(false);
    });
  }
});

test.describe("Cookies are unchanged on a translated response", () => {
  for (const [name, query] of [["a {redirect}", {}], ["a {formPost}", { redirect_uri: RP_CALLBACK, response_mode: "form_post" }]] as const) {
    test(`${name} sets the cookies Keycloak's own answer to the same request sets`, async () => {
      // Keycloak's own answer is the reference: the same login without the JSON Accept.
      const [first, second] = [await playwrightRequest.newContext({ baseURL: BASE_URL }), await playwrightRequest.newContext({ baseURL: BASE_URL })];
      let own, translated;
      try {
        own = await loginWith(first, "text/html", query);
        translated = await loginWith(second, "application/json", query);
      } finally {
        await Promise.all([first.dispose(), second.dispose()]);
      }
      expect(own.res.status()).toBeLessThan(400);
      expect(Object.keys(JSON.parse(translated.text))).toEqual([name === "a {redirect}" ? "redirect" : "formPost"]);
      expect(cookies(translated.res)).toEqual(cookies(own.res));
      expect(cookies(translated.res).length).toBeGreaterThan(0);
    });
  }
});

test.describe("/resources/* passes through untouched", () => {
  // The admin console's stylesheet is a resource Keycloak answers with an ETag. Only what our filters
  // could alter is compared, edge against Keycloak's own port for the same request: the Cache-Control
  // lines (none added), Location, and the body. Status, framing and ranges are Keycloak's and the edge's.
  test("GET, HEAD, If-None-Match and Range reach the client as Keycloak's own port sends them, with no no-store added", async () => {
    const console = await (await send(client, "get", "/admin/master/console/", { headers: { Accept: "text/html" } })).text();
    const resource = /\/resources\/[^"']*\/admin\/keycloak\.v2\/assets\/[^"']*\.css/.exec(console)![0];

    const both = async (method: "get" | "head", headers: Record<string, string> = {}) => {
      const viaEdge = await send(client, method, resource, { headers });
      const direct = await send(client, method, `${KEYCLOAK_URL}${resource}`, { headers });
      for (const name of ["cache-control", "location"]) {
        expect(lines(viaEdge, name), name).toEqual(lines(direct, name));
      }
      expect(lines(viaEdge, "cache-control").join(), "cache-control").not.toContain("no-store");
      expect(await viaEdge.body()).toEqual(await direct.body());
      return viaEdge;
    };
    const full = await both("get");
    expect((await full.body()).length).toBeGreaterThan(0);
    const etag = lines(full, "etag")[0];
    expect(etag, "the stylesheet's ETag, for the conditional request").toBeTruthy();

    expect(await (await both("head")).body()).toHaveLength(0);
    await both("get", { "If-None-Match": etag });
    await both("get", { Range: "bytes=0-9" });
  });
});

test.describe("The admin console and kcadm-style REST calls never get a {redirect}", () => {
  const bodyOf = async (res: APIResponse) => (res.headers()["content-type"]?.includes("json") ? await res.json() : null);
  const redirectKey = (body: unknown) => (body !== null && typeof body === "object" ? Object.keys(body) : []).filter((key) => key === "redirect");

  test("an Accept: application/json request to the console's paths keeps Keycloak's own redirect", async () => {
    for (const path of ["/admin", "/admin/", "/admin/master/console", `/admin/${REALM}/console`]) {
      const res = await send(client, "get", path, { headers: JSON_ACCEPT });
      expect(res.status(), path).toBe(302);
      expect(res.headers()["location"], path).toContain("/admin/");
      expect(await bodyOf(res), path).toBeNull();
    }
  });

  test("a kcadm-style session of REST calls, with a token or without, is never answered with a {redirect}", async () => {
    // Raw requests through the edge, not admin(): what the edge answers is the subject.
    const bearer = { ...JSON_ACCEPT, Authorization: `Bearer ${await adminToken()}` };
    for (const path of [`/admin/realms/${REALM}`, `/admin/realms/${REALM}/clients?clientId=${CLIENT_ID}`, "/admin/serverinfo"]) {
      expect(redirectKey(await bodyOf(await send(client, "get", path, { headers: bearer }))), path).toEqual([]);
    }
    expect(redirectKey(await bodyOf(await send(client, "get", `/admin/realms/${REALM}`, { headers: JSON_ACCEPT }))), "no token").toEqual([]);
  });
});
