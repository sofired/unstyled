import { test, expect, REDIRECTED_HANDOFF } from "./test.js";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  CUSTOM_TEMPLATE_ACTION,
  authQuery,
  createTestUser,
  runCleanups,
  useCustomTemplateAction,
  useRealmPageFallback,
} from "./helpers.js";

// The page fallback policy in the browser: a realm's own required action
// renders a template the JSON contract has no form for.

test.describe("Page fallback (browser)", () => {
  for (const fallback of ["", "keycloak-html"] as const) {
    const title = fallback ? "falls back to Keycloak's page with unstyled.pageFallback=keycloak-html" : "shows the unavailable error in the SPA by default";
    test(title, fallback ? REDIRECTED_HANDOFF : {}, async ({ page }) => {
      const cleanups: Array<() => Promise<unknown>> = [];
      try {
        cleanups.push(await useRealmPageFallback(fallback));
        cleanups.push(await useCustomTemplateAction());
        const user = await createTestUser([CUSTOM_TEMPLATE_ACTION]);
        cleanups.push(user.remove);

        await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
        await page.getByTestId("field-username").fill(user.username);
        await page.getByTestId("field-password").fill(user.password);
        await page.getByTestId("submit").click();

        if (fallback === "keycloak-html") {
          // The SPA sends the browser to Keycloak, which renders the realm's page.
          await page.waitForURL(/\/login-actions\/required-action/);
          await page.locator("#unstyled-e2e-confirm").click();
          await page.waitForURL(/\/auth\/callback\?/);
          expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
        } else {
          await expect(page.getByTestId("status")).toHaveText("Unavailable: custom-form");
          await expect(page.getByTestId("errors")).toHaveAttribute("data-code", "step-unavailable");
          await expect(page.getByTestId("errors")).toContainText("This step can't be completed here.");
        }
      } finally {
        await runCleanups(cleanups, "the page fallback test");
      }
    });
  }
});
