import { test, expect } from "./test.js";
import { BASE_URL, AUTH_ENDPOINT, authQuery, createTestUser } from "./helpers.js";

// Front-channel logout driven by the fixture SPA, which an application
// reaches by sending the user to the SPA with the logout endpoint as its flow
// (a plain navigation to the endpoint is handed there too: logout-handoff.browser.spec.ts).

const APP = { client_id: "frontchannel-app", redirect_uri: "http://localhost:4001/callback" };
const LOGOUT_PATH =
  "/realms/test-realm/protocol/openid-connect/logout?" +
  new URLSearchParams({ client_id: APP.client_id, post_logout_redirect_uri: APP.redirect_uri }).toString();

async function frontChannelLogouts(): Promise<Array<{ sid: string }>> {
  return (await (await fetch("http://localhost:4001/frontchannel-logouts")).json()) as Array<{ sid: string }>;
}

test.describe("Front-channel logout (browser)", () => {
  test("the SPA loads each client's logout URL, then returns to the application", async ({ page }) => {
    const user = await createTestUser();
    try {
      await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery(APP)}`);
      await page.getByTestId("field-username").fill(user.username);
      await page.getByTestId("field-password").fill(user.password);
      await page.getByTestId("submit").click();
      await page.waitForURL(`${APP.redirect_uri}?**`);
      const sid = new URL(page.url()).searchParams.get("session_state")!;

      await page.goto(`${BASE_URL}/login?flow=${encodeURIComponent(LOGOUT_PATH)}`);
      await expect(page.getByTestId("status")).toHaveText("Rendering: logout-confirm");
      await page.getByTestId("submit").click();

      // The client's front-channel URL was loaded with this session's sid,
      // and then the browser went back to the application.
      await page.waitForURL(APP.redirect_uri);
      expect((await frontChannelLogouts()).map((entry) => entry.sid)).toContain(sid);
    } finally {
      await user.remove();
    }
  });
});
