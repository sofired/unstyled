import { randomUUID } from "node:crypto";
import { test, expect, request as playwrightRequest, type APIRequestContext, type APIResponse } from "@playwright/test";
import { AUTH_ENDPOINT, BASE_URL, REALM, authQuery, cookies, createTestUser, keycloakLog, lines } from "./helpers.js";

// Guarantee 5, fail open, on a running Keycloak (docs/architecture/threat-model.md): when one of
// Unstyled's filters breaks, Keycloak's own response goes out, headers included, and the failure is
// logged once.
//
// The e2e stack mounts a fixture (keycloak/providers/e2e-fixtures, FilterFailure) that makes a
// filter fail for a request carrying X-E2E-Fail-Filter. It hands the action-token filter a realm,
// and the terminal filter the session's HttpResponse, whose methods throw a NoSuchMethodError when
// that filter calls them. The provider JAR has no such switch.
//
// Unstyled logs a failure once per distinct message per Keycloak run. The header carries a run marker
// (`terminal;run=<uuid>`) that the fixture puts into the failure's logged frame, so each test's
// failure is a message of its own: it logs once even on a Keycloak that logged earlier runs, and the
// test counts only the lines with its marker. Each run takes up to two of the 100 distinct messages
// Unstyled logs per Keycloak run, so a long-lived stack needs a restart after about 50 runs; the test
// says so when the log is full.

const FAIL = "X-E2E-Fail-Filter";
/** The header that fails `filter` for this run. */
const failing = (filter: string, run: string) => ({ [FAIL]: `${filter};run=${run}` });
const TOKEN_PATH = `/realms/${REALM}/login-actions/action-token`;
const TERMINAL_JOB = "The terminal redirect and form_post translation";
const ACTION_TOKEN_JOB = "The action-token hand-off";

let client: APIRequestContext;
test.beforeEach(async () => {
  client = await playwrightRequest.newContext({ baseURL: BASE_URL });
});
test.afterEach(async () => {
  await client.dispose();
});

/** BoundedLog::FULL: once Keycloak has logged it, the filters log nothing more until Keycloak restarts. */
const LOG_FULL = "distinct messages; no more will be logged.";

/** The log lines saying this filter failed with this run's marker, as the failure the fixture causes. */
function failureLines(job: string, run: string): string[] {
  return keycloakLog()
    .split("\n")
    .filter((line) => line.includes(`${job} failed (java.lang.NoSuchMethodError at io.sofired.unstyled.e2e.FilterFailure.failed-run-${run}:`));
}

/** The failure is logged, and stays one line however often it repeats. */
async function expectLoggedOnce(job: string, run: string): Promise<void> {
  try {
    await expect.poll(() => failureLines(job, run).length, { message: `the ${job} failure in Keycloak's log`, timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  } catch (error) {
    if (keycloakLog().includes(LOG_FULL)) throw new Error("The Unstyled filter log is full, so this run's failure was not logged: restart Keycloak.");
    throw error;
  }
  // A second line, if one is coming, is written within moments of the first.
  await new Promise((done) => setTimeout(done, 500));
  expect(failureLines(job, run), "failure log lines").toHaveLength(1);
}

function expectNoMarkers(res: APIResponse, what: string): void {
  expect(res.headersArray().filter((h) => /^x-unstyled-/i.test(h.name)), `${what}: an X-Unstyled-* header`).toEqual([]);
}

/** What a Location says apart from the values that differ per login: its path and the names of its parameters. */
function shape(location: string): { path: string; parameters: string[] } {
  const url = new URL(location);
  return { path: `${url.origin}${url.pathname}`, parameters: [...url.searchParams.keys()].sort() };
}

/** Signs in on the auth endpoint: the form's POST, answered as `accept` asks, with extra request headers. */
async function signInAs(who: APIRequestContext, accept: string, headers: Record<string, string> = {}): Promise<APIResponse> {
  const user = await createTestUser();
  try {
    const page = await (await who.get(`${AUTH_ENDPOINT}?${authQuery()}`, { headers: { Accept: "application/json" }, maxRedirects: 0 })).json();
    return await who.post(page.actionUrl, {
      headers: { Accept: accept, ...headers },
      form: { username: user.username, password: user.password },
      maxRedirects: 0,
    });
  } finally {
    await user.remove();
  }
}

test.describe("Guarantee 5: fail open on a running Keycloak", () => {
  test("a failing terminal filter leaves Keycloak's own login redirect, with its own Cache-Control, and logs once", async () => {
    const run = randomUUID();

    // With the filter working, a JSON client gets the {redirect} body, not Keycloak's 302.
    const translated = await signInAs(client, "application/json");
    expect(translated.status(), "the translation the filter makes").toBe(200);
    expect(Object.keys(await translated.json())).toEqual(["redirect"]);

    // What Keycloak itself answers a finished login with: a browser's navigation, which the filter leaves alone.
    const own = await signInAs(client, "text/html");
    expect(own.status(), "Keycloak's own answer").toBe(302);

    const failed = await signInAs(client, "application/json", failing("terminal", run));
    // The 302, not a 200 with a JSON body, is the evidence that the restore ran: the filter had already
    // rewritten the status, entity and headers when it failed.
    expect(failed.status()).toBe(own.status());
    expect(failed.headers()["content-type"] ?? "", "no JSON body").not.toContain("json");
    expect(shape(failed.headers()["location"]!)).toEqual(shape(own.headers()["location"]!));
    expect(new URL(failed.headers()["location"]!).searchParams.get("code"), "the login's code").toBeTruthy();
    expect(lines(failed, "cache-control"), "one Cache-Control line").toHaveLength(1);
    expect(lines(failed, "cache-control"), "Keycloak's own Cache-Control").toEqual(lines(own, "cache-control"));
    expect(cookies(failed), "Keycloak's own cookies").toEqual(cookies(own));
    expectNoMarkers(failed, "terminal filter failure");

    // A second failure, a different redirect (prompt=none with no session), is the same message: logged once.
    const fresh = await playwrightRequest.newContext({ baseURL: BASE_URL });
    try {
      const second = await fresh.get(`${AUTH_ENDPOINT}?${authQuery({ prompt: "none" })}`, {
        headers: { Accept: "application/json", ...failing("terminal", run) },
        maxRedirects: 0,
      });
      expect(second.status()).toBe(302);
      expect(new URL(second.headers()["location"]!).searchParams.get("error")).toBe("login_required");
      expectNoMarkers(second, "terminal filter failure, prompt=none");
    } finally {
      await fresh.dispose();
    }

    await expectLoggedOnce(TERMINAL_JOB, run);
  });

  test("a failing action-token filter leaves Keycloak's own answer to the link, with its own Cache-Control, and logs once", async () => {
    const run = randomUUID();
    const navigate = { Accept: "text/html", "Sec-Fetch-Mode": "navigate" };

    // With the filter working, a browser gets the hand-off.
    const handedOff = await client.get(`${TOKEN_PATH}?key=k`, { headers: navigate, maxRedirects: 0 });
    expect(handedOff.status(), "the hand-off the filter makes").toBe(303);

    // What Keycloak itself answers a link with a token it rejects: the realm without the unstyled theme,
    // where the filter does nothing, gives its page for the same link.
    const own = await client.get(`/realms/upstream/login-actions/action-token?key=k`, { headers: navigate, maxRedirects: 0 });
    expect(own.status(), "Keycloak's own answer").toBe(400);

    const failed = await client.get(`${TOKEN_PATH}?key=k`, { headers: { ...navigate, ...failing("action-token", run) }, maxRedirects: 0 });
    expect(failed.status()).toBe(own.status());
    expect(failed.headers()["location"], "no hand-off").toBeUndefined();
    expect(failed.headers()["content-type"]).toBe(own.headers()["content-type"]);
    expect(await failed.text()).toContain("<html");
    expect(lines(failed, "cache-control"), "one Cache-Control line").toHaveLength(1);
    expect(lines(failed, "cache-control"), "Keycloak's own Cache-Control").toEqual(lines(own, "cache-control"));
    expectNoMarkers(failed, "action-token filter failure");

    // The same failure again: logged once.
    const again = await client.get(`${TOKEN_PATH}?key=k2`, { headers: { ...navigate, ...failing("action-token", run) }, maxRedirects: 0 });
    expect(again.status()).toBe(own.status());

    await expectLoggedOnce(ACTION_TOKEN_JOB, run);
  });
});
