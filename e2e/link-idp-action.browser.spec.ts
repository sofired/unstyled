import { test, expect } from "./test.js";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  IDP_ALIAS,
  authQuery,
  createTestUser,
  createUpstreamUser,
  federatedIdentities,
  runCleanups,
  type TestUser,
} from "./helpers.js";
import type { Page } from "@playwright/test";

// The application-initiated idp_link action in the fixture SPA: the SPA shows
// the page, continue goes to the provider's own sign-in (Keycloak HTML in the
// upstream realm) and back, cancel-aia returns to the application.

/** Sign in through the SPA, then start the idp_link action for the upstream provider. */
async function startLinking(page: Page, user: TestUser): Promise<void> {
  await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
  await expect(page).toHaveURL(/\/login\?flow=/);
  await page.getByTestId("field-username").fill(user.username);
  await page.getByTestId("field-password").fill(user.password);
  await page.getByTestId("submit").click();
  await page.waitForURL(/\/auth\/callback\?/);

  await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ kc_action: `idp_link:${IDP_ALIAS}` })}`);
  await expect(page.getByTestId("status")).toHaveText("Rendering: link-idp-action");
  await expect(page.getByTestId("messages")).toContainText("Upstream IdP");
  await expect(page.getByTestId("action-cancel-aia")).toBeVisible();
}

test.describe("Link identity provider action (browser)", () => {
  test("continue signs in at the provider and links the account", async ({ page }) => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      const user = await createTestUser();
      cleanups.push(user.remove);
      const upstream = await createUpstreamUser(`link-${Date.now()}@example.com`);
      cleanups.push(upstream.remove);
      await startLinking(page, user);

      await page.getByTestId("submit").click();
      // The provider's sign-in is Keycloak's own HTML in the upstream realm.
      await page.locator("#username").fill(upstream.username);
      await page.locator("#password").fill(upstream.password);
      await page.locator("#kc-login").click();

      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("kc_action_status")).toBe("success");
      expect(await federatedIdentities(user)).toEqual([
        { identityProvider: IDP_ALIAS, userId: upstream.id, userName: upstream.username },
      ]);
    } finally {
      await runCleanups(cleanups, "the link-idp-action continue browser test");
    }
  });

  test("cancel-aia returns to the application and links nothing", async ({ page }) => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      const user = await createTestUser();
      cleanups.push(user.remove);
      await startLinking(page, user);

      await page.getByTestId("action-cancel-aia").click();
      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("kc_action_status")).toBe("cancelled");
      expect(await federatedIdentities(user)).toEqual([]);
    } finally {
      await runCleanups(cleanups, "the link-idp-action cancel browser test");
    }
  });
});
