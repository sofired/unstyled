import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { BASE_URL, AUTH_ENDPOINT, REALM, authQuery } from "./helpers.js";
import { assertValidLoginPayload, errorTexts } from "./contract.js";

// The SPA's first fetch after a hand-off must render the step, not submit it.
// A browser navigation that lands on a login page is answered with a 303 to
// the SPA carrying ?flow=<resume URL>, and the SPA GETs that URL as JSON.
// When the resume URL kept session_code and execution, Keycloak treated the
// GET as an empty submission, so every step arrived with errors before the
// user typed anything.

const NAVIGATION = { Accept: "text/html", "Sec-Fetch-Mode": "navigate" };

/** Navigate like a browser until the provider hands the step to the SPA; return the flow. */
async function handOff(client: APIRequestContext, url: string): Promise<string> {
  let res = await client.get(url, { headers: NAVIGATION, maxRedirects: 0 });
  let location = res.headers()["location"];
  for (let hop = 0; hop < 5 && location && !location.includes("/login?flow="); hop++) {
    res = await client.get(location, { headers: NAVIGATION, maxRedirects: 0 });
    location = res.headers()["location"];
  }
  expect(res.status(), "the step is handed to the SPA").toBe(303);
  const flow = new URL(location, BASE_URL).searchParams.get("flow")!;
  expect(flow).not.toContain("session_code=");
  expect(flow).not.toContain("execution=");
  return flow;
}

async function resumeAsSpa(client: APIRequestContext, flow: string) {
  const step = await (await client.get(flow, { headers: { Accept: "application/json" } })).json();
  assertValidLoginPayload(step);
  return step;
}

test.describe("SPA hand-off resumes without submitting the step", () => {
  let client: APIRequestContext;
  test.beforeEach(async () => {
    client = await playwrightRequest.newContext({ baseURL: BASE_URL });
  });
  test.afterEach(async () => {
    await client.dispose();
  });

  test("the login page arrives without a credentials error", async () => {
    // Before the fix: "Invalid username or password." on first render, and a
    // LOGIN_ERROR event for every hand-off.
    const step = await resumeAsSpa(client, await handOff(client, `${AUTH_ENDPOINT}?${authQuery()}`));
    expect(step.page).toBe("login");
    expect(errorTexts(step)).toEqual([]);
    expect(step.fieldErrors).toEqual({});
  });

  test("the reset-password page arrives without a missing-username error", async () => {
    // Start a login so there is an auth session, then follow the reset link.
    const login = await (
      await client.get(`${AUTH_ENDPOINT}?${authQuery()}`, { headers: { Accept: "application/json" } })
    ).json();
    const tabId = new URL(login.actionUrl).searchParams.get("tab_id")!;
    const reset = `/realms/${REALM}/login-actions/reset-credentials?${new URLSearchParams({
      client_id: "reference-spa",
      tab_id: tabId,
    })}`;

    // Before the fix: "Please specify username." on first render.
    const step = await resumeAsSpa(client, await handOff(client, reset));
    expect(step.page).toBe("reset-password");
    expect(errorTexts(step)).toEqual([]);
    expect(step.fieldErrors).toEqual({});
  });
});
