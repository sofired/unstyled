import { test, expect, REDIRECTED_HANDOFF, type Browser, type Page } from "./test.js";
import { NetworkError } from "@keycloak/keycloak-admin-client";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  CUSTOM_TEMPLATE_ACTION,
  REALM,
  admin,
  adminDelete,
  authQuery,
  createTestUser,
  runCleanups,
  useCustomTemplateAction,
  useRealmPageFallback,
} from "./helpers.js";

// The "Unstyled" tab in the admin console's realm settings,
// which edits the unstyled.pageFallback realm attribute. It exists only with
// Keycloak's `declarative-ui` feature, which is off by default and off for the
// rest of this suite.
//
// UNSTYLED_E2E_DECLARATIVE_UI=1 says the stack runs with the feature
// (compose/docker-compose.declarative-ui.yml, which CI starts for this spec alone, as
// `--grep @declarative-ui`). Then the tab must be registered, and the
// feature-off test (@no-declarative-ui) fails if it runs. Without it (the
// plain stack), the feature-off test checks that no tab is registered and the
// tab tests skip. The variable, not the server's answer, decides, so a CI run
// whose overlay did not take effect fails instead of skipping every tab test.
const DECLARATIVE_UI = process.env.UNSTYLED_E2E_DECLARATIVE_UI === "1";

const TAB_PROVIDER = "org.keycloak.services.ui.extend.UiTabProvider";
const TAB_ID = "Unstyled";
const ATTRIBUTE = "unstyled.pageFallback";
// The realm compose/docker-compose.declarative-ui.yml sets UNSTYLED_PAGE_FALLBACK_UNSTYLED_CONSOLE_OVERRIDE for.
const OVERRIDE_REALM = "unstyled-console-override";

async function tabIsRegistered(): Promise<boolean> {
  const info = await admin("Reading the server info", (c) => c.serverInfo.find());
  return (info.componentTypes?.[TAB_PROVIDER] ?? []).some((type) => type.id === TAB_ID);
}

async function realmAttribute(realm: string): Promise<string | undefined> {
  const read = await admin(`Reading realm ${realm}`, (c) => c.realms.findOne({ realm }));
  if (!read) throw new Error(`Realm ${realm} does not exist`);
  return read.attributes?.[ATTRIBUTE];
}

/** Remove the tab's stored component, so a test starts from, and leaves, a realm that never used the tab. */
async function removeTabComponent(realm: string): Promise<void> {
  const components = await admin("Listing the tab components", (c) => c.components.find({ realm, type: TAB_PROVIDER }));
  for (const component of components) {
    if (component.providerId !== TAB_ID) continue;
    await admin("Removing the tab component", (c) => c.components.del({ realm, id: component.id! }));
  }
}

/**
 * Open the tab, signing in as the admin first when the browser has no session yet.
 * The console is opened on the public origin, through the edge: with a fixed
 * KC_HOSTNAME Keycloak sends the console to log in there, whatever port it was opened on.
 */
async function openTab(page: Page, realm: string): Promise<void> {
  const tab = page.getByRole("tab", { name: TAB_ID, selected: true });
  await page.goto(`${BASE_URL}/admin/master/console/#/${realm}/realm-settings/unstyled`);
  await page.locator("#username").or(tab).first().waitFor({ timeout: 30_000 });
  if (await page.locator("#username").isVisible()) {
    await page.locator("#username").fill(process.env.KEYCLOAK_ADMIN_USER || "admin");
    await page.locator("#password").fill(process.env.KEYCLOAK_ADMIN_PASSWORD || "admin");
    await page.locator("#kc-login").click();
  }
  await expect(tab).toBeVisible({ timeout: 30_000 });
}

/**
 * Load the console afresh on the tab. The console does not re-read a tab's
 * component after a save, so the Effective setting field shows what the
 * provider wrote only after a reload.
 */
async function reopenTab(page: Page, realm: string): Promise<void> {
  await page.goto("about:blank");
  await openTab(page, realm);
}

/** The tab's "Effective setting" field, which the provider fills in. */
function status(page: Page) {
  return page.getByRole("textbox", { name: "Effective setting" });
}

/**
 * Save the tab and wait for the console's confirmation to come and go, so the
 * next save's toast is not confused with this one's.
 */
async function save(page: Page): Promise<void> {
  await page.getByTestId("save").click();
  const toast = page.getByText("Saved successfully").first();
  await expect(toast).toBeVisible();
  await expect(toast).toBeHidden({ timeout: 20_000 });
}

async function chooseFallback(page: Page, option: string): Promise<void> {
  await page.locator("#pageFallback").click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await save(page);
}

/** Log in through the edge as a user with the custom-template required action, in a browser context of its own. */
async function loginWithCustomAction(
  browser: Browser,
  user: { username: string; password: string },
  cleanups: Array<() => Promise<unknown>>,
): Promise<Page> {
  const context = await browser.newContext();
  cleanups.push(() => context.close());
  const login = await context.newPage();
  await login.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
  await login.getByTestId("field-username").fill(user.username);
  await login.getByTestId("field-password").fill(user.password);
  await login.getByTestId("submit").click();
  return login;
}

test.describe("Admin console tab (declarative-ui)", () => {
  // The admin console is a large app: loading it (up to three times in one test), and waiting out each save's
  // confirmation, takes longer than the suite's 30 s.
  test.setTimeout(120_000);

  test("without the declarative-ui feature the provider registers no tab", { tag: "@no-declarative-ui" }, async () => {
    expect(DECLARATIVE_UI, "UNSTYLED_E2E_DECLARATIVE_UI=1 says this stack runs with declarative-ui").toBe(false);
    const info = await admin("Reading the server info", (c) => c.serverInfo.find());
    expect(info.componentTypes?.[TAB_PROVIDER]).toBeUndefined();
  });

  test.describe("with the feature", { tag: "@declarative-ui" }, () => {
    test.beforeEach(async () => {
      test.skip(!DECLARATIVE_UI, "needs a stack with declarative-ui (compose/docker-compose.declarative-ui.yml) and UNSTYLED_E2E_DECLARATIVE_UI=1");
      expect(await tabIsRegistered(), "UNSTYLED_E2E_DECLARATIVE_UI=1, but Keycloak registers no Unstyled tab").toBe(true);
    });

    test("an administrator sets the page fallback in the console and the provider applies it", REDIRECTED_HANDOFF, async ({ page, browser }) => {
      const cleanups: Array<() => Promise<unknown>> = [];
      try {
        cleanups.push(await useRealmPageFallback(""));
        cleanups.push(() => removeTabComponent(REALM));
        await removeTabComponent(REALM);

        await openTab(page, REALM);
        await expect(page.locator("#pageFallback")).toContainText("unset");
        await chooseFallback(page, "keycloak-html");
        await expect.poll(() => realmAttribute(REALM)).toBe("keycloak-html");
        await reopenTab(page, REALM);
        await expect(page.locator("#pageFallback")).toContainText("keycloak-html");
        await expect(status(page)).toHaveValue(/In force: keycloak-html, from the realm setting/);

        // The next login render: a page the contract has no form for goes to Keycloak's HTML.
        cleanups.push(await useCustomTemplateAction());
        const user = await createTestUser([CUSTOM_TEMPLATE_ACTION]);
        cleanups.push(user.remove);
        const html = await loginWithCustomAction(browser, user, cleanups);
        await html.waitForURL(/\/login-actions\/required-action/);

        // Back to unset in the console removes the attribute, and the fallback is off again.
        await chooseFallback(page, "unset");
        await expect.poll(() => realmAttribute(REALM)).toBeUndefined();
        await reopenTab(page, REALM);
        await expect(status(page)).toHaveValue(/In force: none \(the default; nothing is set\)/);
        const spa = await loginWithCustomAction(browser, user, cleanups);
        await expect(spa.getByTestId("status")).toHaveText("Unavailable: custom-form");
        await expect(spa.getByTestId("errors")).toHaveAttribute("data-code", "step-unavailable");
        expect(spa.url()).not.toMatch(/\/login-actions\/required-action/);
      } finally {
        await runCleanups(cleanups, "the admin console tab test");
      }
    });

    test("a change made through the admin REST API shows in the tab", async ({ page }) => {
      const cleanups: Array<() => Promise<unknown>> = [];
      try {
        cleanups.push(await useRealmPageFallback(""));
        cleanups.push(() => removeTabComponent(REALM));
        await removeTabComponent(REALM);

        cleanups.push(await useRealmPageFallback("keycloak-html"));
        await openTab(page, REALM);
        await expect(page.locator("#pageFallback")).toContainText("keycloak-html");
        await expect(status(page)).toHaveValue(/In force: keycloak-html, from the realm setting/);
      } finally {
        await runCleanups(cleanups, "the admin console tab test");
      }
    });

    test("an unrecognised value survives a REST update and is removed by saving unset", async ({ page }) => {
      const cleanups: Array<() => Promise<unknown>> = [];
      try {
        cleanups.push(await useRealmPageFallback(""));
        cleanups.push(() => removeTabComponent(REALM));
        await removeTabComponent(REALM);

        // The REST update fills in the tab from the attribute, which must not write back.
        cleanups.push(await useRealmPageFallback("yes please"));
        expect(await realmAttribute(REALM)).toBe("yes please");
        await openTab(page, REALM);
        await expect(page.locator("#pageFallback")).toContainText("unset");
        await expect(status(page)).toHaveValue(/not recognised.*Save unset to remove it/);

        await save(page);
        await expect.poll(() => realmAttribute(REALM)).toBeUndefined();
      } finally {
        await runCleanups(cleanups, "the admin console tab test");
      }
    });

    test("the tab says when an environment variable overrides the realm setting", async ({ page }) => {
      const cleanups: Array<() => Promise<unknown>> = [];
      try {
        // 409: left over from an earlier run, which this test removes again.
        await admin("Creating the realm", (c) => c.realms.create({ realm: OVERRIDE_REALM, enabled: true })).catch((error: Error) => {
          if (!(error.cause instanceof NetworkError && error.cause.response.status === 409)) throw error;
        });
        cleanups.push(() => adminDelete("Removing the realm", (c) => c.realms.del({ realm: OVERRIDE_REALM })));

        await openTab(page, OVERRIDE_REALM);
        await expect(status(page)).toHaveValue(/In force: none, set by the environment variable UNSTYLED_PAGE_FALLBACK_UNSTYLED_CONSOLE_OVERRIDE/);

        await chooseFallback(page, "keycloak-html");
        await expect.poll(() => realmAttribute(OVERRIDE_REALM)).toBe("keycloak-html");
        await reopenTab(page, OVERRIDE_REALM);
        await expect(status(page)).toHaveValue(/In force: none\. The environment variable UNSTYLED_PAGE_FALLBACK_UNSTYLED_CONSOLE_OVERRIDE overrides the realm setting/);
      } finally {
        await runCleanups(cleanups, "the environment override test");
      }
    });
  });
});
