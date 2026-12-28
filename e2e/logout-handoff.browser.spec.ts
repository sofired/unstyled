import { test, expect, type Page } from "./test.js";
import { AUTH_ENDPOINT, BASE_URL, REALM, admin, authQuery, createTestUser, type TestUser } from "./helpers.js";

// A browser that navigates to the realm's RP-initiated logout endpoint with
// only a client_id reaches Keycloak's logout confirmation. The provider hands
// it to the SPA like a login page, so Keycloak's own confirmation page never
// shows; the SPA's JSON fetch renders the confirmation and the user's button
// press completes the logout.

const LOGOUT = `/realms/${REALM}/protocol/openid-connect/logout`;
const SPA_APP = "spa-logout-app";
const LOGGED_OUT = `${BASE_URL}/login?loggedout=1`;

async function signIn(page: Page, user: { username: string; password: string }, clientId: string) {
  await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ client_id: clientId })}`);
  await page.getByTestId("field-username").fill(user.username);
  await page.getByTestId("field-password").fill(user.password);
  await page.getByTestId("submit").click();
  await page.waitForURL(`${BASE_URL}/auth/callback?**`);
}

/** A new authorization request asks for credentials only when the SSO session is gone. */
async function expectSignedOut(page: Page, clientId: string) {
  await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ client_id: clientId })}`);
  await expect(page.getByTestId("field-username")).toBeVisible();
}

/**
 * The user's SSO session is alive, asked of Keycloak's admin API. An authorization request in the browser's
 * context would answer it too, but it ends the auth session the page's logout confirmation is bound to.
 */
async function expectSignedIn(user: TestUser, clientId: string) {
  const sessions = await admin(`Listing the sessions of ${user.username}`, (c) => c.users.listSessions({ id: user.id }));
  expect(sessions.some((session) => Object.values(session.clients ?? {}).includes(clientId))).toBe(true);
}

test.describe("Logout confirmation hand-off (browser)", () => {
  test("a navigation to the logout endpoint is a path-only 303 with one no-store line and no markers", async ({ page }) => {
    const user = await createTestUser();
    try {
      await signIn(page, user, SPA_APP);

      const res = await page.context().request.get(`${BASE_URL}${LOGOUT}?client_id=${SPA_APP}`, {
        headers: { Accept: "text/html", "Sec-Fetch-Mode": "navigate" },
        maxRedirects: 0,
      });
      expect(res.status()).toBe(303);
      const location = res.headers()["location"];
      expect(location.startsWith("/login?flow=")).toBe(true);
      expect(new URL(location, "http://unused.invalid").searchParams.get("flow")).toBe(`${LOGOUT}?client_id=${SPA_APP}`);

      const names = res.headersArray().map((header) => header.name.toLowerCase());
      expect(names.filter((name) => name === "cache-control")).toHaveLength(1);
      expect(res.headers()["cache-control"]).toContain("no-store");
      expect(names.filter((name) => name.startsWith("x-unstyled-"))).toEqual([]);
    } finally {
      await user.remove();
    }
  });

  test("with only a client_id, the SPA renders the confirmation and the button completes the logout", async ({ page }) => {
    const user = await createTestUser();
    try {
      await signIn(page, user, SPA_APP);

      await page.goto(`${BASE_URL}${LOGOUT}?client_id=${SPA_APP}`);
      await expect(page).toHaveURL(/\/login\?flow=/);
      await expect(page.getByTestId("status")).toHaveText("Rendering: logout-confirm");
      // The confirmation is not submitted on load: the session is still there.
      await expectSignedIn(user, SPA_APP);
      await page.getByTestId("submit").click();
      // The logout ended without a post-logout redirect: Keycloak's info page, as JSON, in the SPA.
      await expect(page.getByTestId("status")).toHaveText("Finished: info");

      await expectSignedOut(page, SPA_APP);
    } finally {
      await user.remove();
    }
  });

  test("with a post-logout redirect and state, the logout ends on the SPA's logged-out view", async ({ page }) => {
    const user = await createTestUser();
    try {
      await signIn(page, user, SPA_APP);

      const state = "st &=/1";
      await page.goto(`${BASE_URL}${LOGOUT}?${new URLSearchParams({ client_id: SPA_APP, post_logout_redirect_uri: LOGGED_OUT, state })}`);
      await expect(page.getByTestId("status")).toHaveText("Rendering: logout-confirm");
      await expectSignedIn(user, SPA_APP);
      await page.getByTestId("submit").click();

      await page.waitForURL(`${LOGGED_OUT}&state=**`);
      await expect(page.getByTestId("logged-out")).toHaveText("Signed out");
      await expect(page.getByTestId("messages")).toHaveText(state);

      await expectSignedOut(page, SPA_APP);
    } finally {
      await user.remove();
    }
  });
});
