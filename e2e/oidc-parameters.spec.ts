import { test, expect, request as playwrightRequest, type APIRequestContext, type APIResponse } from "@playwright/test";
import { AUTH_ENDPOINT, BASE_URL, TEST_USER, authQuery, lines } from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// The authorization request parameters that change what Unstyled returns, as
// a JSON client and as a browser navigation sees them. Keycloak's own
// enforcement of the others (PKCE, nonce, max_age, prompt=login, acr_values,
// claims) is Keycloak's to test.
// prompt=none, response_mode=fragment, prompt=create and login_hint behave
// the same on Keycloak 26.6 to 26.8, so nothing here is pinned per minor.

const NAVIGATE = { Accept: "text/html", "Sec-Fetch-Mode": "navigate" };
const JSON_ACCEPT = { Accept: "application/json" };
const CALLBACK = `${BASE_URL}/auth/callback`;

let client: APIRequestContext;
test.beforeEach(async () => {
  client = await playwrightRequest.newContext({ baseURL: BASE_URL });
});
test.afterEach(async () => {
  await client.dispose();
});

/** A JSON client's authorization request, with no redirects followed. */
const asJson = (params: Record<string, string>) =>
  client.get(`${AUTH_ENDPOINT}?${authQuery(params)}`, { headers: JSON_ACCEPT, maxRedirects: 0 });

/** A browser's navigation to the authorization endpoint, with no redirects followed. */
const asNavigation = (params: Record<string, string>) =>
  client.get(`${AUTH_ENDPOINT}?${authQuery(params)}`, { headers: NAVIGATE, maxRedirects: 0 });

/** The fields of a contract page these tests read. */
interface Step {
  page: string;
  handoff: string;
  actionUrl: string;
  form: { fields: Array<{ name: string; value?: string }> };
}

/** A response's contract payload, checked against the schema. */
async function contractPage(res: APIResponse): Promise<Step> {
  const payload: unknown = await res.json();
  assertValidLoginPayload(payload);
  return payload as unknown as Step;
}

/** The `{"redirect"}` body of a translated terminal response, after checking its shape and its one no-store line. */
async function translatedRedirect(res: APIResponse): Promise<string> {
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/json");
  const body = await res.json();
  // The keys only: the body can carry an authorization code, which a failure message would print.
  expect(Object.keys(body).join(","), "the translated body's keys").toBe("redirect");
  const cacheControl = lines(res, "cache-control");
  expect(cacheControl, "one Cache-Control line").toHaveLength(1);
  expect(cacheControl[0]).toContain("no-store");
  return body.redirect;
}

/** Sign the test user in as a JSON client, so the client's cookies carry an SSO session. */
async function signInAsJson(): Promise<void> {
  const login = await contractPage(await asJson({}));
  const done = await client.post(login.actionUrl, {
    headers: JSON_ACCEPT,
    form: { username: TEST_USER.username, password: TEST_USER.password },
    maxRedirects: 0,
  });
  expect(new URL(await translatedRedirect(done)).searchParams.get("code")).toBeTruthy();
}

/**
 * Follow a navigation's redirects until the provider hands the step to the
 * SPA. Returns every response on the way, the hand-off 303 last.
 */
async function handOff(params: Record<string, string>): Promise<APIResponse[]> {
  const hops = [await asNavigation(params)];
  while (hops.length < 6 && hops[hops.length - 1].status() === 302) {
    hops.push(await client.get(hops[hops.length - 1].headers()["location"], { headers: NAVIGATE, maxRedirects: 0 }));
  }
  const handoff = hops[hops.length - 1];
  expect(handoff.status(), "the step is handed to the SPA").toBe(303);
  expect(handoff.headers()["location"]).toContain("/login?flow=");
  return hops;
}

/** The step the SPA fetches after a hand-off: the response, and its contract payload. */
async function resumeAsSpa(handoff: APIResponse): Promise<{ res: APIResponse; step: Step }> {
  const flow = new URL(handoff.headers()["location"], BASE_URL).searchParams.get("flow")!;
  const res = await client.get(flow, { headers: JSON_ACCEPT });
  return { res, step: await contractPage(res) };
}

/** The spellings of a value a response could carry it in: as is, percent-encoded, form-encoded and HTML-escaped. */
function spellings(value: string): string[] {
  const html = value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const form = new URLSearchParams({ v: value }).toString().slice(2);
  return [...new Set([value, encodeURIComponent(value), form, html])];
}

/** What assertNoHint reads of a response. */
type Scanned = Pick<APIResponse, "url" | "headersArray" | "text">;

/**
 * Check that a response carries the login hint in no header line (Location
 * and Set-Cookie included) and, unless `body` is false, not in its body, in
 * any spelling.
 */
async function assertNoHint(res: Scanned, hint: string, { body = true } = {}): Promise<void> {
  for (const spelling of spellings(hint)) {
    for (const { name, value } of res.headersArray()) {
      expect(value.includes(spelling), `the hint (${spelling}) in the ${name} header of ${res.url()}`).toBe(false);
    }
    if (body) expect((await res.text()).includes(spelling), `the hint (${spelling}) in the body of ${res.url()}`).toBe(false);
  }
}

/** Occurrences of a string value in a payload, both as JSON serializes them. */
function occurrences(payload: unknown, value: string): number {
  return JSON.stringify(payload).split(JSON.stringify(value).slice(1, -1)).length - 1;
}

test.describe("prompt=none", () => {
  test("without a session, a JSON client gets {redirect} with error=login_required and one no-store line", async () => {
    const params = { prompt: "none", state: "s-none" };
    const raw = await translatedRedirect(await asJson(params));
    const redirect = new URL(raw);
    expect(`${redirect.origin}${redirect.pathname}`).toBe(CALLBACK);
    expect(redirect.searchParams.get("error")).toBe("login_required");
    expect(redirect.searchParams.get("state")).toBe("s-none");
    // Exactly the browser's Location: the error redirect carries no code, so both are the same each time.
    expect(raw).toBe((await asNavigation(params)).headers()["location"]);
  });

  test("without a session, a browser navigation gets Keycloak's 302 to the redirect URI", async () => {
    const res = await asNavigation({ prompt: "none", state: "s-none" });
    expect(res.status()).toBe(302);
    expect(res.headers()["content-type"] ?? "").not.toContain("application/json");
    const location = new URL(res.headers()["location"]);
    expect(`${location.origin}${location.pathname}`).toBe(CALLBACK);
    expect(location.searchParams.get("error")).toBe("login_required");
    expect(location.searchParams.get("state")).toBe("s-none");
  });

  test("with a session, a JSON client gets {redirect} with a code and no login page", async () => {
    await signInAsJson();
    const redirect = new URL(await translatedRedirect(await asJson({ prompt: "none", state: "s-sso" })));
    expect(`${redirect.origin}${redirect.pathname}`).toBe(CALLBACK);
    expect(redirect.searchParams.get("code")).toBeTruthy();
    expect(redirect.searchParams.get("error")).toBeNull();
    expect(redirect.searchParams.get("state")).toBe("s-sso");
  });
});

test.describe("response_mode=fragment", () => {
  test("a JSON client's {redirect} keeps the error in the fragment", async () => {
    const params = { prompt: "none", response_mode: "fragment", state: "s-frag" };
    const raw = await translatedRedirect(await asJson(params));
    const redirect = new URL(raw);
    expect(`${redirect.origin}${redirect.pathname}`).toBe(CALLBACK);
    expect(redirect.search.length, "the query's length").toBe(0);
    const fragment = new URLSearchParams(redirect.hash.slice(1));
    expect(fragment.get("error")).toBe("login_required");
    expect(fragment.get("state")).toBe("s-frag");

    // Exactly the browser's Location, which has the fragment and no query too.
    const navigation = await asNavigation(params);
    expect(navigation.status()).toBe(302);
    const location = navigation.headers()["location"];
    expect(new URL(location).hash).not.toBe("");
    expect(new URL(location).search.length, "the query's length").toBe(0);
    expect(raw).toBe(location);
  });

  test("a JSON client's {redirect} after sign-in keeps the code in the fragment", async () => {
    const login = await contractPage(await asJson({ response_mode: "fragment", state: "s-frag" }));
    const redirect = new URL(await translatedRedirect(
      await client.post(login.actionUrl, {
        headers: JSON_ACCEPT,
        form: { username: TEST_USER.username, password: TEST_USER.password },
        maxRedirects: 0,
      }),
    ));
    expect(`${redirect.origin}${redirect.pathname}`).toBe(CALLBACK);
    expect(redirect.search.length, "the query's length").toBe(0);
    const fragment = new URLSearchParams(redirect.hash.slice(1));
    expect(fragment.get("code")).toBeTruthy();
    expect(fragment.get("state")).toBe("s-frag");
  });
});


test.describe("prompt=create", () => {
  test("a JSON client gets the register page", async () => {
    const page = await contractPage(await asJson({ prompt: "create" }));
    expect(page.page).toBe("register");
    expect(page.handoff).toBe("spa");
    expect(page.form.fields.map((field) => field.name)).toContain("username");
  });

  test("a browser navigation is handed to the SPA at the register page", async () => {
    const hops = await handOff({ prompt: "create" });
    const { step } = await resumeAsSpa(hops[hops.length - 1]);
    expect(step.page).toBe("register");
  });
});

test.describe("login_hint", () => {
  const PLAIN = () => `hint-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  // Characters that mean something in a query, a fragment, JSON and HTML.
  const METACHARACTERS = () => `a+b&c=d#e"<x>-${Math.random().toString(36).slice(2, 8)}@example.com`;

  /** The payload prefills username with the hint, exactly, and carries it nowhere else and in no other spelling. */
  function expectPrefilledOnce(step: Step, hint: string): void {
    expect(step.page).toBe("login");
    expect(step.form.fields.find((field) => field.name === "username")?.value).toBe(hint);
    expect(occurrences(step, hint), "occurrences of the hint in the payload").toBe(1);
    for (const spelling of spellings(hint).filter((s) => s !== hint)) {
      expect(JSON.stringify(step).includes(spelling), `the hint spelled ${spelling} in the payload`).toBe(false);
    }
  }

  for (const [kind, hint] of [["a plain", PLAIN], ["a metacharacter", METACHARACTERS]] as const) {
    test(`${kind} hint prefills username in a JSON client's login page, and nowhere else in the response`, async () => {
      const loginHint = hint();
      const res = await asJson({ login_hint: loginHint });
      await assertNoHint(res, loginHint, { body: false });
      expectPrefilledOnce(await contractPage(res), loginHint);
    });

    test(`${kind} hint stays out of every hop of the browser's hand-off and arrives only in the payload the SPA fetches`, async () => {
      const loginHint = hint();
      const hops = await handOff({ login_hint: loginHint });
      for (const hop of hops) await assertNoHint(hop, loginHint);

      const { res, step } = await resumeAsSpa(hops[hops.length - 1]);
      await assertNoHint(res, loginHint, { body: false });
      expectPrefilledOnce(step, loginHint);
    });
  }
});
