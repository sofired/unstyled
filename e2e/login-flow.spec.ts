import { test, expect } from "@playwright/test";
import {
  BASE_URL,
  CLIENT_ID,
  CLIENT_SECRET,
  TEST_USER,
  AUTH_ENDPOINT,
  TOKEN_ENDPOINT,
  authQuery,
} from "./helpers.js";
import { assertValidLoginPayload, errorTexts } from "./contract.js";

// The browserless-client recipe: a JSON client (SPA or native app) drives the
// entire Authorization Code flow with fetch-style requests — JSON login pages
// from the SPI, cookies handled by the HTTP stack, and the terminal redirect
// delivered as {"redirect": ...} data.
test.describe("JSON login flow", () => {
  test("full authorization code flow as a JSON client", async ({ request }) => {
    // 1. Authorization request — SPI renders the login page as JSON
    const authRes = await request.get(`${AUTH_ENDPOINT}?${authQuery()}`, {
      maxRedirects: 0,
    });
    expect(authRes.status()).toBe(200);
    expect(authRes.headers()["content-type"]).toContain("application/json");

    const loginPage = await authRes.json();
    assertValidLoginPayload(loginPage);
    expect(loginPage.page).toBe("login");

    // The action URL must already point at the public origin: Keycloak
    // builds it from its fixed KC_HOSTNAME.
    const actionUrl = loginPage.actionUrl as string;
    expect(new URL(actionUrl).origin).toBe(BASE_URL);

    // 2. Wrong credentials — re-rendered login page with an error, not a 500
    const failedRes = await request.post(actionUrl, {
      form: { username: TEST_USER.username, password: "wrong-password" },
      maxRedirects: 0,
    });
    expect(failedRes.status()).toBe(200);
    expect(failedRes.headers()["content-type"]).toContain("application/json");
    const failedPage = await failedRes.json();
    assertValidLoginPayload(failedPage);
    expect(failedPage.page).toBe("login");
    expect(failedPage.messages).toEqual([]);
    expect(failedPage.fieldErrors).toEqual({
      password: [{ text: "Invalid username or password.", key: "invalidUserMessage" }],
    });
    // The submitted password must never be echoed back
    expect(JSON.stringify(failedPage)).not.toContain("wrong-password");
    const passwordField = (failedPage.form as { fields: Array<Record<string, unknown>> }).fields.find(
      (f) => f.name === "password",
    );
    expect(passwordField?.value).toBeUndefined();

    // 3. Correct credentials — terminal redirect translated to JSON data
    const retryPage = await (
      await request.get(`${AUTH_ENDPOINT}?${authQuery()}`, { maxRedirects: 0 })
    ).json();
    assertValidLoginPayload(retryPage);
    const submitRes = await request.post(retryPage.actionUrl as string, {
      form: { username: TEST_USER.username, password: TEST_USER.password },
      maxRedirects: 0,
    });
    expect(submitRes.status()).toBe(200);
    expect(submitRes.headers()["cache-control"]).toContain("no-store");

    const terminal = await submitRes.json();
    const redirect = new URL(terminal.redirect as string);
    expect(`${redirect.origin}${redirect.pathname}`).toBe(`${BASE_URL}/auth/callback`);
    const code = redirect.searchParams.get("code");
    expect(code).toBeTruthy();

    // 4. The code is a real authorization code — exchange it for tokens
    const tokenRes = await request.post(TOKEN_ENDPOINT, {
      form: {
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uri: `${BASE_URL}/auth/callback`,
        code: code!,
      },
    });
    expect(tokenRes.status()).toBe(200);
    const tokens = await tokenRes.json();
    expect(tokens.access_token).toBeTruthy();
    expect(tokens.id_token).toBeTruthy();
  });

  test("stale session_code restarts the step as a fresh JSON login page", async ({ request }) => {
    const authRes = await request.get(`${AUTH_ENDPOINT}?${authQuery()}`, {
      maxRedirects: 0,
    });
    const loginPage = await authRes.json();
    assertValidLoginPayload(loginPage);
    const actionUrl = new URL(loginPage.actionUrl as string);
    actionUrl.searchParams.set("session_code", "stale-session-code");

    // Keycloak answers a stale action code with a redirect that
    // restarts the same step for the same tab, on the public origin, without
    // the stale code.
    const res = await request.get(actionUrl.toString(), { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    const restart = new URL(res.headers()["location"]);
    expect(restart.origin).toBe(BASE_URL);
    expect(restart.pathname).toBe("/realms/test-realm/login-actions/authenticate");
    expect(restart.searchParams.get("session_code")).toBeNull();
    expect(restart.searchParams.get("tab_id")).toBe(actionUrl.searchParams.get("tab_id"));

    // Following it as a JSON client yields the login step again, renderable
    // by the SPA, with Keycloak's expiry message and a fresh session code.
    const restarted = await request.get(restart.toString(), { maxRedirects: 0 });
    expect(restarted.headers()["content-type"]).toContain("application/json");
    const payload = await restarted.json();
    assertValidLoginPayload(payload);
    expect(payload.page).toBe("login");
    expect(payload.handoff).toBe("spa");
    expect(errorTexts(payload)).toContain("Action expired. Please continue with login now.");
    const fresh = new URL(payload.actionUrl as string).searchParams.get("session_code");
    expect(fresh).toBeTruthy();
    expect(fresh).not.toBe("stale-session-code");
  });
});
