import { test, expect, type Page } from "@playwright/test";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  IDP_ALIAS,
  authQuery,
  createTestUser,
  createUpstreamUser,
  deleteUserByUsername,
  federatedIdentities,
  linkToUpstream,
  mailedLink,
  useMailCatcher,
  useOverrideLinkFlow,
  type TestUser,
} from "./helpers.js";

// IdP linking in the fixture SPA: a brokered login through the "upstream"
// provider whose email matches an existing test-realm account. The upstream
// realm's sign-in is Keycloak's own HTML; back in test-realm, the provider hands
// each linking step to the SPA.

async function cleanUp(cleanups: Array<() => Promise<unknown>>, what: string): Promise<void> {
  const errors: unknown[] = [];
  for (const cleanup of cleanups.reverse()) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, `Cleaning up after ${what} failed`);
}

async function accounts(cleanups: Array<() => Promise<unknown>>): Promise<{ user: TestUser; upstream: TestUser }> {
  const user = await createTestUser();
  cleanups.push(user.remove);
  const upstream = await createUpstreamUser(`${user.username}@example.com`);
  cleanups.push(upstream.remove);
  return { user, upstream };
}

/** Sign in with the upstream provider from the SPA's login page. */
async function brokeredLogin(page: Page, upstream: TestUser, scope?: string): Promise<void> {
  await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery(scope ? { scope } : {})}`);
  await expect(page.getByTestId("status")).toHaveText("Rendering: login");
  await page.getByTestId(`link-idp-${IDP_ALIAS}`).click();
  await page.locator("#username").fill(upstream.username);
  await page.locator("#password").fill(upstream.password);
  await page.locator("#kc-login").click();
}

test.describe("IdP linking (browser)", () => {
  test("offers only identity providers whose loginUrl is a same-origin /realms/ path", async ({ page }) => {
    const login = {
      page: "login",
      contractVersion: "json-login-v1",
      handoff: "spa",
      actionUrl: `${BASE_URL}/realms/test-realm/login-actions/authenticate`,
      messages: [],
      fieldErrors: {},
      detachedAuthSession: false,
      capabilities: {},
      form: { method: "POST", submitLabel: "Sign In", fields: [{ name: "username", type: "text", label: "Username" }] },
      links: [],
      socialProviders: [
        { alias: "good", providerId: "oidc", displayName: "Good", loginUrl: "/realms/test-realm/broker/good/login", iconClasses: null },
        { alias: "evil", providerId: "oidc", displayName: "Evil", loginUrl: "https://evil.example/realms/test-realm/broker/evil/login", iconClasses: null },
        { alias: "admin", providerId: "oidc", displayName: "Admin", loginUrl: "/admin/master/console", iconClasses: null },
      ],
    };
    await page.route(`${BASE_URL}/realms/**`, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(login) }),
    );
    await page.goto(`${BASE_URL}/login?flow=${encodeURIComponent("/realms/test-realm/login-actions/authenticate")}`);

    await expect(page.getByTestId("status")).toHaveText("Rendering: login");
    await expect(page.getByTestId("field-username")).toBeVisible();
    await expect(page.getByTestId("link-idp-good")).toHaveAttribute("href", `${BASE_URL}/realms/test-realm/broker/good/login`);
    await expect(page.getByTestId("link-idp-evil")).toHaveCount(0);
    await expect(page.getByTestId("link-idp-admin")).toHaveCount(0);
  });

  test("links the existing account after signing in to it again", async ({ page }) => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      const { user, upstream } = await accounts(cleanups);
      await brokeredLogin(page, upstream);

      await expect(page.getByTestId("status")).toHaveText("Rendering: idp-link-confirm");
      await expect(page).toHaveURL(/\/login\?flow=/);
      await expect(page.getByTestId("errors")).toContainText("already exists");
      await expect(page.getByTestId("action-submitAction")).toHaveText("Review profile");
      await expect(page.getByTestId("submit")).toHaveText("Add to existing account");
      await page.getByTestId("submit").click();

      // Without mail, Keycloak asks for the existing account's password.
      await expect(page.getByTestId("status")).toHaveText("Rendering: login");
      await page.getByTestId("field-password").fill(user.password);
      await page.getByTestId("submit").click();
      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
      expect((await federatedIdentities(user)).map((link) => link.userId)).toEqual([upstream.id]);
    } finally {
      await cleanUp(cleanups, "the IdP link confirmation browser test");
    }
  });

  test("continues once the mailed link is confirmed in another browser", async ({ page, browser }) => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useMailCatcher());
      const { user, upstream } = await accounts(cleanups);
      await brokeredLogin(page, upstream);

      await expect(page.getByTestId("status")).toHaveText("Rendering: idp-link-confirm");
      await page.getByTestId("submit").click();
      await expect(page.getByTestId("status")).toHaveText("Rendering: idp-link-email");
      await expect(page.getByTestId("messages")).toContainText("Link Upstream IdP");
      await expect(page.getByTestId("link-resend")).toBeVisible();
      await expect(page.getByTestId("link-continue")).toBeVisible();

      // Another browser opens the mailed link and confirms the link there.
      const elsewhere = await browser.newContext();
      cleanups.push(() => elsewhere.close());
      const other = await elsewhere.newPage();
      await other.goto(await mailedLink(`${user.username}@example.com`));
      await other.locator('a[href*="/login-actions/action-token"]').click();
      await expect(other.locator("body")).toContainText("go back to your original browser");

      await page.getByTestId("link-continue").click();
      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
      expect((await federatedIdentities(user)).map((link) => link.userId)).toEqual([upstream.id]);
    } finally {
      await cleanUp(cleanups, "the IdP link email browser test");
    }
  });

  test("replaces a link to another upstream account once confirmed", async ({ page }) => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useOverrideLinkFlow());
      const { user, upstream } = await accounts(cleanups);
      await linkToUpstream(user, "earlier-upstream-id", "earlier-upstream-account");
      await brokeredLogin(page, upstream);

      await expect(page.getByTestId("status")).toHaveText("Rendering: idp-link-override");
      await expect(page.getByTestId("errors")).toContainText("earlier-upstream-account");
      await expect(page.getByTestId("link-restart")).toBeVisible();
      await expect(page.getByTestId("submit")).toHaveText("Yes, override link with current account");
      await page.getByTestId("submit").click();
      await page.waitForURL(/\/auth\/callback\?/);
      expect(await federatedIdentities(user)).toEqual([
        { identityProvider: IDP_ALIAS, userId: upstream.id, userName: upstream.username },
      ]);
    } finally {
      await cleanUp(cleanups, "the IdP link override browser test");
    }
  });
});
test.describe("IdP review (browser)", () => {
  test("reviews the brokered profile in the SPA on first login", async ({ page }) => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      // The profile-extra scope makes the department required; the upstream has none.
      const upstream = await createUpstreamUser(`review-${Date.now()}@example.com`);
      cleanups.push(upstream.remove);
      cleanups.push(() => deleteUserByUsername(upstream.username));

      await brokeredLogin(page, upstream, "openid profile email profile-extra");
      // Back from the upstream, Keycloak's review step is handed to the SPA.
      await expect(page).toHaveURL(/\/login\?flow=/);
      await expect(page.getByTestId("status")).toHaveText("Rendering: update-profile");
      await expect(page.getByTestId("field-firstName")).toHaveValue("Upstream");
      await page.getByTestId("submit").click();
      await expect(page.getByTestId("errors")).not.toBeEmpty();

      await page.getByTestId("field-department").selectOption("operations");
      await page.getByTestId("submit").click();
      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
    } finally {
      const errors: unknown[] = [];
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "Cleaning up after the IdP review test failed");
    }
  });
});

