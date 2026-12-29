import type { Page } from "@playwright/test";
import { test, expect } from "./test.js";
import { BASE_URL, AUTH_ENDPOINT, OTP_DEVICE_SECRET, TEST_USER, admin, authQuery, createTestUser, deleteUserByUsername, mailedLink, totpCode, useRealmPatch } from "./helpers.js";

// Sign-in through the React example (examples/react-login), which the edge
// serves at /login in place of the fixture SPA.
//
// UNSTYLED_E2E_REACT_LOGIN=1 says the stack runs that way
// (compose/docker-compose.react-login.yml, which CI starts for this spec alone, as
// `--grep @react-login`). Without it the spec skips: every other spec drives
// the fixture. With it, the global setup fails the run when /login is not the
// example, and CI fails the step when any of these tests skip.
const REACT_LOGIN = process.env.UNSTYLED_E2E_REACT_LOGIN === "1";
const DEMO_REALM = "fieldwork-demo";
const DEMO_AUTH_ENDPOINT = `/realms/${DEMO_REALM}/protocol/openid-connect/auth`;
const DEMO_EMAIL = "testuser@example.com";
const FIELDWORK_LOGIN = `${BASE_URL}/login`;
const APP_PAGE = `${BASE_URL}/fieldwork-history-test`;

async function startFromApp(page: Page) {
  await page.route(APP_PAGE, (route) => route.fulfill({
    contentType: "text/html",
    body: '<a href="/login">Open Fieldwork</a>',
  }));
  await page.goto(APP_PAGE);
  await page.getByRole("link", { name: "Open Fieldwork" }).click();
}

// A POST to a login action: the contract's answer to a submitted form.
const isActionPost = (res: { request(): { method(): string }; url(): string }) =>
  res.request().method() === "POST" && res.url().includes("/login-actions/");

test.describe("React example login (browser)", { tag: "@react-login" }, () => {
  // Restores the realm even when a test times out.
  let restoreRealm: (() => Promise<void>) | undefined;
  test.afterEach(async () => {
    const restore = restoreRealm;
    restoreRealm = undefined;
    await restore?.();
  });

  test.beforeEach(() => {
    test.skip(!REACT_LOGIN, "needs a stack serving the example (compose/docker-compose.react-login.yml) and UNSTYLED_E2E_REACT_LOGIN=1");
  });

  test("signs in with email and password and ends at the callback", async ({ page }) => {
    const authorization = `${BASE_URL}${DEMO_AUTH_ENDPOINT}?${authQuery({ state: "round-trip-1" })}`;
    const initialStep = `**/realms/${DEMO_REALM}/login-actions/authenticate?*`;
    let flowRequests = 0;
    let releaseInitialStep!: () => void;
    const initialStepReady = new Promise<void>((resolve) => (releaseInitialStep = resolve));
    await page.route(initialStep, async (route) => {
      if (route.request().resourceType() === "fetch") {
        flowRequests++;
        await initialStepReady;
      }
      await route.continue();
    });
    const screen = page.getByRole("main");
    try {
      await startFromApp(page);
      await expect(screen.getByRole("status")).toHaveText("Loading…");
    } finally {
      releaseInitialStep();
    }
    await expect(page).toHaveURL(/\/login\?flow=/);
    const email = screen.getByLabel("Email", { exact: true });
    await expect(email).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Sign up", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(email).toBeFocused();
    await screen.getByRole("button", { name: "Sign In", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(screen.getByText("Demo sign-in credentials", { exact: true })).toBeFocused();
    expect(flowRequests).toBe(1);
    await page.unroute(initialStep);
    await expect(email).toHaveAttribute("type", "email");
    await expect(page).toHaveTitle("Sign in to your account | Fieldwork");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await screen.getByText("Demo sign-in credentials", { exact: true }).click();
    for (const credential of [DEMO_EMAIL, TEST_USER.password]) {
      await screen.getByText(credential, { exact: true }).click();
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(credential);
    }
    const initialSignInUrl = page.url();
    const fillDemo = screen.getByRole("button", { name: "Fill demo credentials" });
    const signIn = screen.getByRole("button", { name: "Sign In", exact: true });
    const fillStatus = screen.getByRole("status").filter({ hasText: "Demo credentials filled." });
    const passwordInput = screen.locator('input[name="password"]');
    await fillDemo.click();
    await expect(email).toHaveValue(DEMO_EMAIL);
    await expect(signIn).toBeFocused();
    await expect(fillStatus).toHaveText("Demo credentials filled. You can sign in now.");
    await expect(passwordInput).toHaveValue(TEST_USER.password);
    await expect(page).toHaveURL(initialSignInUrl);
    const demoSummary = screen.getByText("Demo sign-in credentials", { exact: true });
    await demoSummary.click();
    await email.fill("other@example.com");
    await passwordInput.fill("other-password");
    await expect(fillStatus).toHaveCount(0);
    await fillDemo.click();
    const replaceDemo = screen.getByRole("button", { name: "Replace with demo credentials" });
    await expect(replaceDemo).toHaveAccessibleDescription("This replaces any email or password you’ve entered.");
    await expect(email).toHaveValue("other@example.com");
    await expect(passwordInput).toHaveValue("other-password");
    await replaceDemo.click();
    await expect(email).toHaveValue(DEMO_EMAIL);
    await expect(passwordInput).toHaveValue(TEST_USER.password);
    await expect(signIn).toBeFocused();
    await expect(fillStatus).toBeVisible();
    await expect(page).toHaveURL(initialSignInUrl);
    await demoSummary.click();
    await expect(screen.getByRole("link", { name: "Sign up", exact: true })).toHaveCount(0);
    await expect(page.getByRole("banner").getByRole("link", { name: "Sign up", exact: true })).toBeVisible();
    await page.setViewportSize({ width: 320, height: 568 });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
    const demoGuide = screen.locator("details.demo-guide");
    for (const [label, credential] of [["Email", DEMO_EMAIL], ["Password", TEST_USER.password]]) {
      await demoGuide.getByRole("button", { name: `Copy ${label.toLowerCase()}`, exact: true }).click();
      await expect(demoGuide.getByText(`${label} copied.`, { exact: true })).toHaveCount(1);
      await expect(demoGuide).toHaveAttribute("open", "");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(credential);
    }
    const announcement = demoGuide.locator('[aria-live="polite"]');
    await announcement.evaluate((region) => {
      const updates: string[] = [];
      const observer = new MutationObserver(() => {
        updates.push(region.textContent ?? "");
        region.dataset.copyUpdates = JSON.stringify(updates);
      });
      observer.observe(region, { childList: true, characterData: true, subtree: true });
    });
    const copyPassword = demoGuide.getByRole("button", { name: "Copy password" });
    await copyPassword.click();
    await expect(copyPassword).toHaveText("Copy");
    await expect(announcement).toHaveAttribute("data-copy-updates", /^\["","Password copied\."\]/);
    await demoSummary.click();
    await expect(announcement).toBeEmpty();
    await demoSummary.click();
    await expect(demoGuide.getByText("Copied", { exact: true })).toHaveCount(0);
    const firstSignIn = page.url();
    await screen.getByRole("link", { name: "Forgot Password?", exact: true }).click();
    await expect(screen.getByRole("heading", { level: 1 })).toHaveText("Forgot Your Password?");
    await expect(email).toHaveAttribute("type", "email");
    await expect(email).toHaveAttribute("name", "username");
    await expect(email).toHaveValue(DEMO_EMAIL);
    await expect(screen.getByRole("button", { name: "Submit", exact: true })).toBeVisible();
    await expect(page).toHaveTitle("Forgot Your Password? | Fieldwork");
    await page.goBack();
    await expect(page).toHaveURL(firstSignIn);
    await expect(screen.getByRole("button", { name: "Sign In", exact: true })).toBeVisible();
    await page.goForward();
    await page.getByRole("link", { name: "Back to sign in" }).click();
    await expect(screen.getByRole("button", { name: "Sign In", exact: true })).toBeVisible();
    const resumedSignIn = page.url();
    await page.reload();
    await expect(page).toHaveURL(resumedSignIn);
    await expect(email).toBeVisible();
    await page.goBack();
    await expect(screen.getByRole("heading")).toHaveText("Forgot Your Password?");
    await page.goBack();
    await expect(page).toHaveURL(firstSignIn);
    await expect(screen.getByRole("button", { name: "Sign In", exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(APP_PAGE);

    await page.goto(authorization);
    const originalSignIn = page.url();
    await page.getByRole("link", { name: "Sign up", exact: true }).click();
    await expect(screen.getByRole("heading")).toHaveText("Register");
    await page.getByRole("link", { name: "Back to sign in" }).click();
    await page.getByLabel("Email", { exact: true }).fill(DEMO_EMAIL);
    await screen.getByText("Demo sign-in credentials", { exact: true }).click();
    await page.locator('input[name="password"]').fill("incorrect-password");
    await screen.getByRole("button", { name: "Sign In", exact: true }).click();
    const rejection = screen.getByText("The email or password is incorrect. Try again or reset your password.", { exact: true });
    await expect(rejection).toBeVisible();
    await expect(rejection).toHaveCount(1);
    const recoveryLink = screen.getByRole("link", { name: "Forgot Password?" });
    await expect(recoveryLink).toBeInViewport({ ratio: 1 });
    await page.locator('input[name="password"]').fill(TEST_USER.password);
    // Hold the response so the pending feedback is observable on a fast stack.
    let release!: () => void;
    const pending = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/login-actions/**", async (route) => {
      await pending;
      await route.continue();
    }, { times: 1 });
    const submit = page.locator("form button.primary");
    try {
      await submit.click();
      await expect(submit).toHaveText("Signing in…");
      await expect(submit).toBeInViewport({ ratio: 1 });
      await expect(screen.getByRole("status").filter({ hasText: "Signing in…" })).toHaveCount(1);
      await expect(submit).toBeDisabled();
      await expect(recoveryLink).toBeInViewport({ ratio: 1 });
    } finally {
      release();
    }

    await page.waitForURL(/\/auth\/callback\?/);
    const callback = new URL(page.url()).searchParams;
    expect(callback.get("code")).toBeTruthy();
    expect(callback.get("state")).toBe("round-trip-1");
    await expect(page.getByRole("heading", { name: "End of the Fieldwork sign-in demo" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Start another sign-in" })).toHaveAttribute("href", "/login");
    await page.goBack();
    await expect(screen.getByRole("heading")).toHaveText("Sign-in complete");
    await expect(page.locator("form")).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(originalSignIn);
    await expect(screen.getByRole("heading")).toHaveText("Sign-in complete");
    await page.goBack();
    await expect(page).toHaveURL(APP_PAGE);
    await page.reload();
    await expect(page.getByRole("link", { name: "Open Fieldwork" })).toBeVisible();
    await expect(page.locator("form")).toHaveCount(0);
  });

  test("keeps the sign-in action in place when a touch browser denies clipboard access", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });
    try {
      await context.addInitScript(() => {
        Object.defineProperty(navigator.clipboard, "writeText", {
          value: async () => { throw new DOMException("Clipboard access denied", "NotAllowedError"); },
        });
      });
      const page = await context.newPage();
      await page.goto(FIELDWORK_LOGIN);
      const submit = page.getByRole("button", { name: "Sign In", exact: true });
      await expect(submit).toBeInViewport({ ratio: 1 });
      const top = await submit.evaluate((button) => button.getBoundingClientRect().top + window.scrollY);
      await page.getByText("Demo sign-in credentials", { exact: true }).click();
      await page.getByRole("button", { name: "Copy email" }).click();
      const emailRow = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: "Copy email" }) });
      await expect(emailRow.locator(".demo-guide-feedback"))
        .toHaveText("Touch and hold the email. Choose Copy in the device menu.");
      expect(await submit.evaluate((button) => button.getBoundingClientRect().top + window.scrollY)).toBe(top);
    } finally {
      await context.close();
    }
  });

  test("shows the contract's error for a wrong password, then accepts the right one", async ({ page }) => {
    const user = await createTestUser();
    try {
      await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
      const screen = page.getByRole("main", { name: "Sign in to your account", exact: true });
      await expect(screen.getByRole("link", { name: /forgot password/i })).toBeVisible();
      await expect(screen.getByText("Demo sign-in credentials")).toHaveCount(0);
      await expect(screen.getByRole("link", { name: "Register", exact: true })).toHaveCount(0);
      await expect(screen.getByRole("link", { name: "Sign in with Upstream IdP" })).toHaveCount(0);
      await page.locator('input[name="username"]').fill(user.username);
      await page.locator('input[name="password"]').fill("not-the-password");
      const answer = page.waitForResponse(isActionPost);
      await page.locator("form button.primary").click();

      // Keycloak's wording is its own: the password field shows the text
      // the contract's answer carries, the form is new (the wrong password
      // is gone), and the login did not finish.
      const { messages, fieldErrors } = await (await answer).json();
      expect(messages).toEqual([]);
      const [{ text }] = fieldErrors.password;
      await expect(screen.getByText(text, { exact: true })).toHaveCount(1);
      const password = page.locator('input[name="password"]');
      await expect(password).toHaveAccessibleDescription(text);
      await expect(password).toBeFocused();
      await expect(password).toHaveValue("");
      expect(page.url()).not.toContain("/auth/callback");

      await page.locator('input[name="password"]').fill(user.password);
      await page.locator("form button.primary").click();
      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
    } finally {
      await user.remove();
    }
  });

  test("can restart sign-in after opening an expired entry", async ({ page, browser }) => {
    await startFromApp(page);
    await expect(page.getByRole("button", { name: "Sign In", exact: true })).toBeVisible();
    const unrelated = await browser.newContext();
    try {
      const stale = await unrelated.newPage();
      await stale.goto(page.url());
      await expect(stale.getByRole("heading", { name: "Sign-in session ended" })).toBeFocused();
      await expect(stale.getByText("Start a new Fieldwork sign-in to continue.", { exact: true })).toBeVisible();
      await stale.getByRole("link", { name: "Start a new Fieldwork sign-in" }).click();
      await expect(stale.getByRole("button", { name: "Sign In", exact: true })).toBeVisible();

      for (const realm of [DEMO_REALM, "test-realm"]) {
        const otherFlow = `/realms/${realm}/login-actions/authenticate?client_id=another-app`;
        const otherEntry = new URL(FIELDWORK_LOGIN);
        otherEntry.searchParams.set("flow", otherFlow);
        await stale.route(new URL(otherFlow, BASE_URL).href, (route) =>
          route.fulfill({ status: 400, json: { error: "Session expired." } }));
        await stale.goto(otherEntry.href);
        await expect(stale.getByRole("heading", { name: "Sign-in session ended" })).toBeFocused();
        await expect(stale.getByRole("link", { name: "Start a new Fieldwork sign-in" })).toHaveCount(0);
      }
    } finally {
      await unrelated.close();
    }

    await page.route(`**/realms/${DEMO_REALM}/login-actions/authenticate?*`, (route) => {
      if (route.request().method() !== "POST") return route.continue();
      return route.fulfill({ json: {
        contractVersion: "json-login-v1", handoff: "spa", page: "expired", title: "Page has expired",
        messages: [], fieldErrors: {},
        links: [
          { type: "restart", url: `${BASE_URL}/realms/${DEMO_REALM}/login-actions/restart`, label: "Restart" },
          { type: "continue", url: `${BASE_URL}/realms/${DEMO_REALM}/login-actions/authenticate`, label: "Continue" },
        ],
      } });
    });
    await page.getByLabel("Email", { exact: true }).fill(DEMO_EMAIL);
    await page.locator('input[name="password"]').fill(TEST_USER.password);
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Page has expired" })).toBeFocused();
    await expect(page.getByRole("link", { name: "Continue", exact: true }))
      .toHaveAttribute("href", new RegExp(`/realms/${DEMO_REALM}/login-actions/authenticate$`));
    await expect(page.getByRole("link", { name: "Restart", exact: true })).toBeVisible();
  });

  test("shows the titles and labels Keycloak sends, in any language", async ({ page }) => {
    // Every label replaced with one that matches no language.
    await page.route(`**/realms/${DEMO_REALM}/login-actions/**`, async (route) => {
      if (route.request().resourceType() !== "fetch") return route.continue();
      const response = await route.fetch();
      const body = await response.json();
      return route.fulfill({ response, json: {
        ...body,
        title: `Xx ${body.page}`,
        form: body.form && {
          ...body.form,
          submitLabel: "Xx Submit",
          fields: body.form.fields.map((field: { name: string; type: string }) => ({
            ...field,
            label: `Xx ${field.name}`,
            ...(field.type === "password" && { showLabel: "Xx Show", hideLabel: "Xx Hide" }),
          })),
        },
        links: body.links?.map((link: { type: string }) => ({ ...link, label: `Xx ${link.type}` })),
      } });
    });
    await startFromApp(page);
    await expect(page.locator("form button.primary")).toHaveText("Xx Submit");
    await expect(page.getByRole("link", { name: "Xx reset-credentials", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Xx login");
    const show = page.getByRole("button", { name: "Xx Show", exact: true });
    await expect(show).toHaveAccessibleDescription("Xx password");
    await show.click();
    await expect(page.locator('input[name="password"]')).toHaveAttribute("type", "text");
    await page.getByRole("button", { name: "Xx Hide", exact: true }).click();
    await expect(page.locator('input[name="password"]')).toHaveAttribute("type", "password");

    await page.getByRole("banner").getByRole("link", { name: "Sign up", exact: true }).click();
    await page.getByRole("textbox", { name: "Xx email", exact: true }).fill("labels@example.com");
    await page.getByRole("textbox", { name: "Xx firstName", exact: true }).fill("Label");
    await page.getByRole("textbox", { name: "Xx lastName", exact: true }).fill("Check");
    await page.getByRole("button", { name: "Continue to password" }).click();
    await expect(page.getByRole("button", { name: "Xx Submit", exact: true })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Xx Show", exact: true })).toBeVisible();
  });

  test("shows sign-in, registration and password reset in the realm's language", async ({ page }) => {
    restoreRealm = await useRealmPatch({
      settings: { internationalizationEnabled: true, supportedLocales: ["en", "de"], defaultLocale: "de" },
      unsetSettings: { supportedLocales: [], defaultLocale: "" },
    }, DEMO_REALM);
    // Without a language of its own, the browser gets the realm's.
    await page.setExtraHTTPHeaders({ "Accept-Language": "" });

    /** Take `step`, and compare the page with the payload it was drawn from. */
    async function expectInGerman(name: string, step: () => Promise<unknown>) {
      const loaded = page.waitForResponse((response) => response.ok() &&
        response.request().resourceType() === "fetch" && response.url().includes("/login-actions/"));
      await step();
      const payload = await (await loaded).json();
      expect(payload).toMatchObject({ page: name, locale: { current: "de" } });
      await expect(page.locator("html")).toHaveAttribute("lang", "de");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(payload.title);
      const form = page.locator("form");
      for (const field of payload.form.fields.filter(({ type }: { type: string }) => type !== "hidden")) {
        const id = await form.locator(`[name="${field.name}"]`).getAttribute("id");
        await expect(form.locator(`label[for="${id}"]`)).toContainText(field.label);
      }
      if (name !== "register") await expect(form.locator("button.primary")).toHaveText(payload.form.submitLabel);
      return payload;
    }

    const login = await expectInGerman("login", () => page.goto(FIELDWORK_LOGIN));
    const { showLabel } = login.form.fields.find(({ name }: { name: string }) => name === "password");
    await expect(page.getByRole("button", { name: showLabel, exact: true })).toBeVisible();
    const signInUrl = page.url();

    const registration = await expectInGerman("register", () => page.getByRole("link", { name: "Sign up" }).click());
    await page.locator('[name="firstName"]').fill("Erika");
    await page.locator('[name="lastName"]').fill("Beispiel");
    await page.locator('[name="email"]').fill("erika@example.com");
    await page.getByRole("button", { name: "Continue to password" }).click();
    await expect(page.getByRole("button", { name: registration.form.submitLabel, exact: true })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: showLabel, exact: true })).toBeVisible();

    await page.goto(signInUrl);
    const recovery = login.links.find(({ type }: { type: string }) => type === "reset-credentials");
    const recoveryLink = page.getByRole("link", { name: recovery.label, exact: true });
    // Until sign-in is back, the next answer is its own and not the reset page's.
    await expect(recoveryLink).toBeVisible();
    await expectInGerman("reset-password", () => recoveryLink.click());
  });

  test("follows the page's language and direction, and returns to English for its own notices", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    const html = page.locator("html");
    const heading = page.getByRole("heading", { level: 1 });
    const locale = { current: "ar", rtl: true, supported: [] };
    const title = "Donaudampfschifffahrtsgesellschaftskonto";
    const steps = `**/realms/${DEMO_REALM}/login-actions/**`;
    await page.route(steps, async (route) => {
      if (route.request().resourceType() !== "fetch" || route.request().method() === "POST") return route.continue();
      const response = await route.fetch();
      const body = await response.json();
      const form = body.form && { ...body.form, submitLabel: title,
        fields: body.form.fields.map((field: object) => ({ ...field, label: title })) };
      return route.fulfill({ response, json: { ...body, title, form, locale } });
    });

    // The heading keeps its text and language while the browser leaves for the app.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/auth/callback?*", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(FIELDWORK_LOGIN);
    await expect(heading).toHaveText(title);
    await expect(html).toHaveAttribute("lang", "ar");
    await expect(html).toHaveAttribute("dir", "rtl");
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.locator('[name="username"]').fill(DEMO_EMAIL);
    await page.locator('[name="password"]').fill(TEST_USER.password);
    // The page reports its own changes: reading it would wait for the navigation held here.
    const seen: unknown[] = [];
    await page.exposeFunction("reportChange", (change: unknown) => void seen.push(change));
    await page.evaluate(() => new MutationObserver(() => {
      const status = document.querySelector("p.status");
      (window as unknown as { reportChange(change: unknown): void }).reportChange([status?.textContent,
        status?.getAttribute("lang"), document.querySelector("h1")?.textContent, document.documentElement.lang]);
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true }));
    try {
      await page.locator("form button.primary").click({ noWaitAfter: true });
      await expect.poll(() => seen.at(-1)).toEqual(["Signing you in…", "en", title, "ar"]);
    } finally {
      release();
    }
    await expect(page).toHaveURL(/\/auth\/callback\?/);

    // An information page titled with its own messages shows them once.
    await page.context().clearCookies();
    const texts = ["First message.", "Second message."];
    await page.route(steps, (route) => route.request().resourceType() !== "fetch" ? route.fallback() : route.fulfill({ json: {
      contractVersion: "json-login-v1", handoff: "spa", page: "info", title: texts.join(" "), titleFromMessages: true, locale,
      messages: texts.map((text) => ({ type: "info", text })), fieldErrors: {}, links: [],
    } }), { times: 1 });
    await page.goto(FIELDWORK_LOGIN);
    await expect(heading).toHaveText(texts.join(" "));
    await expect(heading).toBeFocused();
    await expect(page.getByText(texts[0])).toHaveCount(1);
    await expect(html).toHaveAttribute("dir", "rtl");

    // Fieldwork's own notice replaces the page, in English.
    await page.goto(FIELDWORK_LOGIN);
    await expect(heading).toHaveText(title);
    await page.route(steps, (route) => route.request().method() === "POST"
      ? route.fulfill({ status: 400, json: { error: "Session expired." } }) : route.fallback());
    await page.locator('[name="username"]').fill(DEMO_EMAIL);
    await page.locator('[name="password"]').fill(TEST_USER.password);
    await page.locator("form button.primary").click();
    await expect(heading).toHaveText("Sign-in session ended");
    await expect(html).toHaveAttribute("lang", "en");
    await expect(html).toHaveAttribute("dir", "ltr");
  });

  test("focuses Retry after a network failure and keeps the sign-in form", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await startFromApp(page);
    await page.getByLabel("Email", { exact: true }).fill(DEMO_EMAIL);
    const password = page.locator('input[name="password"]');
    await password.fill(TEST_USER.password);
    await page.route("**/login-actions/**", (route) => route.abort("internetdisconnected"), { times: 1 });
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    const retry = page.getByRole("button", { name: "Retry" });
    await expect(retry).toBeFocused();
    await expect(retry).toBeInViewport({ ratio: 1 });
    await expect(password).toHaveValue(TEST_USER.password);
    await retry.click();
    await expect(page).toHaveURL(/\/auth\/callback\?/);
  });

  test("preserves registration entries between panels and recovers from a validation error", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await startFromApp(page);
    const signup = page.getByRole("banner").getByRole("link", { name: "Sign up" });
    await expect(signup).toBeVisible();
    const signInUrl = page.url();
    await signup.click();
    const registration = page.getByRole("main", { name: "Register", exact: true });
    await expect(registration).toBeVisible();
    const registrationUrl = page.url();
    await page.goBack();
    await expect(page).toHaveURL(signInUrl);
    await expect(signup).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(registrationUrl);
    await expect(registration).toBeVisible();
    await page.reload();
    await expect(page).toHaveTitle("Register | Fieldwork");
    const form = page.locator("form");
    await expect(form.locator('[name="username"]')).toHaveCount(0);
    const username = `fieldwork-${Date.now()}`;
    const entries = {
      firstName: "Fieldwork",
      lastName: "Example",
      email: `${username}@example.com`,
      password: "Example-password-1!",
      "password-confirm": "Different-password-1!",
    };
    const profile = form.getByRole("group", { name: "Step 1 of 2 Profile" });
    const account = form.getByRole("group", { name: "Step 2 of 2 Password" });
    const email = profile.getByLabel("Email");
    const next = form.getByRole("button", { name: "Continue to password" });
    await expect(next).toBeInViewport({ ratio: 1 });
    await expect(registration.getByRole("heading", { level: 1 })).toBeInViewport({ ratio: 1 });
    for (const [width, height] of [[320, 480], [390, 608], [390, 609]]) {
      await page.setViewportSize({ width, height });
      await expect(next).toBeInViewport({ ratio: 1 });
    }
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(profile.getByLabel("First name")).toHaveAttribute("autocomplete", "given-name");
    await expect(profile.getByLabel("Last name")).toHaveAttribute("autocomplete", "family-name");
    await expect(profile.getByText("Required", { exact: true })).toHaveCount(3);
    await next.click();
    await expect(email).toBeFocused();
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(email).toHaveAccessibleDescription(/.+/);
    await profile.getByLabel("First name").focus();
    await expect(email).toHaveAccessibleDescription(/.+/);
    await profile.getByLabel("First name").fill(entries.firstName);
    await profile.getByLabel("Last name").fill(entries.lastName);
    await email.fill(DEMO_EMAIL);
    await expect(email).not.toHaveAttribute("aria-invalid");
    await next.click();
    await expect(account).toBeVisible();
    await page.reload();
    await expect(profile.getByText("Refreshing clears unsent details. Enter them again to continue.")).toBeVisible();
    await expect(email).toHaveValue("");
    await page.goBack();
    await expect(profile).toBeVisible();
    await page.goForward();
    await expect(profile).toBeVisible();
    await expect(account).toBeHidden();
    let posts = 0;
    page.on("response", (response) => {
      if (isActionPost(response)) posts++;
    });
    await expect(account).toBeHidden();
    await profile.getByLabel("First name").fill(entries.firstName);
    await profile.getByLabel("Last name").fill(entries.lastName);
    await email.fill("example");
    await next.click();
    await expect(email).toBeFocused();
    await expect(profile).toBeVisible();
    await email.fill(DEMO_EMAIL);
    await email.press("Enter");
    await expect(account).toBeVisible();
    await account.locator('[name="password"]').fill(entries.password);
    await account.locator('[name="password-confirm"]').fill(entries["password-confirm"]);
    await page.goBack();
    await expect(profile).toBeVisible();
    await expect(email).toHaveValue(DEMO_EMAIL);
    await page.goForward();
    await expect(account).toBeVisible();
    await expect(account.locator('[name="password"]')).toHaveValue(entries.password);
    await page.goBack();
    await email.fill("example");
    await page.goForward();
    await expect(profile).toBeVisible();
    await expect(account).toBeHidden();
    await email.fill(DEMO_EMAIL);
    await next.click();
    await account.getByRole("button", { name: "Back to profile" }).click();
    await expect(email).toHaveValue(DEMO_EMAIL);
    await expect(page).toHaveURL(registrationUrl);
    expect(posts).toBe(0);

    try {
      await next.click();
      const password = account.locator('[name="password"]');
      const confirmation = account.locator('[name="password-confirm"]');
      await expect(account.getByText("Required", { exact: true })).toHaveCount(2);
      await expect(password).toHaveValue(entries.password);
      await expect(confirmation).toHaveValue(entries["password-confirm"]);
      await page.setViewportSize({ width: 1440, height: 900 });
      const passwordBox = await password.boundingBox();
      const confirmationBox = await confirmation.boundingBox();
      expect(passwordBox?.x).toBe(confirmationBox?.x);
      expect(confirmationBox?.y ?? 0).toBeGreaterThan((passwordBox?.y ?? 0) + (passwordBox?.height ?? 0));
      const showPasswords = account.getByRole("checkbox", { name: "Show password", exact: true });
      await expect(showPasswords).not.toBeChecked();
      await showPasswords.check();
      await expect(password).toHaveAttribute("type", "text");
      await expect(confirmation).toHaveAttribute("type", "text");
      await showPasswords.uncheck();
      await expect(password).toHaveAttribute("type", "password");
      await expect(confirmation).toHaveAttribute("type", "password");
      await page.setViewportSize({ width: 320, height: 568 });
      const createAccount = account.getByRole("button", { name: "Register", exact: true });
      const backToProfile = account.getByRole("button", { name: "Back to profile" });
      const primaryBox = await createAccount.boundingBox();
      const secondaryBox = await backToProfile.boundingBox();
      expect(primaryBox!.y).toBe(secondaryBox!.y);
      expect(primaryBox!.width).toBeGreaterThan(secondaryBox!.width);
      await createAccount.click();
      await expect(confirmation).toBeFocused();
      await expect(account.getByText("Passwords do not match. Re-enter your confirmation.")).toBeVisible();
      await expect(confirmation).toHaveValue(entries["password-confirm"]);
      expect(posts).toBe(0);
      await confirmation.fill(entries.password);
      const answer = page.waitForResponse(isActionPost);
      await account.getByRole("button", { name: "Register", exact: true }).click();
      expect((await (await answer).json()).page).toBe("register");
      await expect(profile.locator(".field-error")).toBeVisible();
      await expect(registration.locator("p.alert")).toHaveCount(0);
      await page.goBack();
      await expect(profile.locator(".field-error")).toBeVisible();
      await page.goForward();
      await expect(profile.locator(".field-error")).toBeVisible();
      await email.fill(entries.email);
      await expect(email).not.toHaveAttribute("aria-invalid");
      await next.click();
      await expect(account.getByText("Re-enter your password and confirmation to finish registering.")).toBeVisible();
      await account.locator('[name="password"]').fill(entries.password);
      await account.locator('[name="password-confirm"]').fill(entries.password);
      await account.getByRole("button", { name: "Register", exact: true }).click();
      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
      const users = await admin("Reading the registered Fieldwork account", (c) =>
        c.users.find({ realm: DEMO_REALM, email: entries.email, exact: true }));
      expect(users.map((user) => user.username)).toEqual([entries.email]);
      await page.goBack();
      await expect(page).toHaveURL(registrationUrl);
      await expect(page.getByRole("heading", { name: "Sign-in complete" })).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(signInUrl);
      await expect(page.getByRole("heading", { name: "Sign-in complete" })).toBeVisible();
      await page.reload();
      await expect(page.getByRole("heading", { name: "Sign-in complete" })).toBeVisible();
      await expect(page.locator("form")).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(APP_PAGE);
      await expect(page.getByRole("link", { name: "Open Fieldwork" })).toBeVisible();
    } finally {
      await deleteUserByUsername(entries.email, DEMO_REALM);
    }
  });

  test("shows ordinary sign-in if a reset request returns an unrelated notice", async ({ page }) => {
    const signIn = page.waitForResponse((response) => response.request().resourceType() === "fetch" &&
      new URL(response.url()).pathname === `/realms/${DEMO_REALM}/login-actions/authenticate`);
    await page.goto(FIELDWORK_LOGIN);
    const login = page.getByRole("button", { name: "Sign In", exact: true });
    await expect(login).toBeVisible();
    const body = await (await signIn).json();
    await page.getByRole("link", { name: "Forgot Password?" }).click();
    await page.getByLabel("Email", { exact: true }).fill("unrelated@example.com");
    await page.route(`**/realms/${DEMO_REALM}/login-actions/reset-credentials?*`, (route) =>
      route.fulfill({ json: { ...body, messages: [{ text: "An unrelated sign-in notice.", type: "info" }] } }), { times: 1 });
    await page.getByRole("button", { name: "Submit", exact: true }).click();
    await expect(page.getByText("An unrelated sign-in notice.", { exact: true })).toBeVisible();
    await expect(login).toBeVisible();
    await expect(page.getByRole("heading", { name: "Check your email" })).toHaveCount(0);
  });

  test("resumes an emailed password reset after refresh in the original browser", async ({ page, browser }) => {
    const user = await createTestUser([], { realm: DEMO_REALM });
    const email = `${user.username}@example.com`;
    const password = "Changed-password-2!";
    const mailBrowser = await browser.newContext();
    const otherBrowser = await browser.newContext();
    try {
      await page.goto(FIELDWORK_LOGIN);
      await page.getByRole("link", { name: "Forgot Password?" }).click();
      await page.getByRole("textbox", { name: "Email", exact: true }).fill(email);
      await page.getByRole("button", { name: "Submit", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Check your email" })).toBeFocused();
      await expect(page.getByRole("button", { name: "Sign In", exact: true })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Back to sign in" })).toBeVisible();
      const emailedLink = await mailedLink(email);
      const recovery = await mailBrowser.newPage();
      let tokenFetches = 0;
      recovery.on("request", (request) => {
        if (request.resourceType() === "fetch" && new URL(request.url()).pathname.endsWith("/login-actions/action-token")) {
          tokenFetches++;
        }
      });
      await recovery.goto(emailedLink);
      const update = recovery.getByRole("heading", { name: "Update password" });
      await expect(update).toBeVisible();
      await expect(recovery.getByRole("button", { name: "Submit", exact: true })).toBeVisible();
      await expect(recovery.getByRole("link", { name: "Back to sign in" })).toBeVisible();
      await expect(recovery).toHaveURL((url) => {
        const flow = url.searchParams.get("flow");
        if (!flow) return false;
        const step = new URL(flow, url.origin);
        const allowed = new Set(["client_id", "tab_id", "client_data"]);
        return step.origin === url.origin && step.pathname === `/realms/${DEMO_REALM}/login-actions/required-action` &&
          [...step.searchParams.keys()].every((name) => allowed.has(name));
      });
      const resume = recovery.url();

      const unrelated = await otherBrowser.newPage();
      await unrelated.goto(resume);
      await expect(unrelated.getByRole("heading", { name: "Password reset interrupted" })).toBeVisible();
      await expect(unrelated.locator("form")).toHaveCount(0);
      await unrelated.getByRole("link", { name: "Back to sign in" }).click();
      await expect(unrelated.getByRole("button", { name: "Sign In", exact: true })).toBeVisible();
      await unrelated.goto(resume);
      await unrelated.getByRole("link", { name: "Request another reset link" }).click();
      await expect(unrelated.getByRole("heading", { level: 1 })).toHaveText("Forgot Your Password?");
      await expect(unrelated.getByRole("button", { name: "Submit", exact: true })).toBeVisible();

      const newPassword = recovery.locator('input[name="password-new"]');
      await newPassword.fill(password);
      await recovery.reload();
      await expect(update).toBeVisible();
      await expect(newPassword).toHaveValue("");
      expect(tokenFetches).toBe(1);
      await newPassword.fill(password);
      const confirmation = recovery.locator('input[name="password-confirm"]');
      await confirmation.fill("Different-password-2!");
      await recovery.locator("form button.primary").click();
      await expect(confirmation).toBeFocused();
      await expect(recovery.getByText("Passwords do not match. Re-enter your confirmation.")).toBeVisible();
      await confirmation.fill(password);
      await recovery.locator("form button.primary").click();
      await expect(recovery.getByRole("heading", { name: "Account updated", exact: true })).toBeFocused();
      await expect(recovery.getByText("Your account has been updated.", { exact: true })).toBeVisible();

      await page.goto(FIELDWORK_LOGIN);
      await page.getByRole("textbox", { name: "Email", exact: true }).fill(email);
      await page.locator('input[name="password"]').fill(password);
      await page.getByRole("button", { name: "Sign In", exact: true }).click();
      await expect(page).toHaveURL(/\/auth\/callback\?/);
    } finally {
      await mailBrowser.close();
      await otherBrowser.close();
      await user.remove();
    }
  });

  test("signs in with a one-time code from another authenticator", async ({ page }) => {
    const tabletSecret = "e2e-tablet-secret-001";
    const user = await createTestUser([], { realm: DEMO_REALM, otpDevices: [
      { label: "phone", secret: OTP_DEVICE_SECRET },
      { label: "tablet", secret: tabletSecret },
    ] });
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      const otpScreen = page.getByRole("main", { name: "Sign In", exact: true });
      await page.goto(FIELDWORK_LOGIN);
      async function enterPassword() {
        await page.locator('input[name="username"]').fill(`${user.username}@example.com`);
        await page.locator('input[name="password"]').fill(user.password);
        const answer = page.waitForResponse(isActionPost);
        await page.locator("form button.primary").click();
        return (await answer).json();
      }
      await enterPassword();
      await page.getByRole("link", { name: "Back to sign in" }).click();
      await expect(otpScreen).toBeHidden();
      await expect(page).toHaveTitle("Sign in to your account | Fieldwork");

      // The second step is another page of fields, drawn by the same code.
      const step = await enterPassword();
      expect(step.page).toBe("otp");
      await expect(otpScreen).toBeVisible();
      const device = otpScreen.getByRole("combobox", { name: "Credential" });
      const code = otpScreen.getByLabel("One-time code", { exact: true });
      await expect(device).toBeFocused();
      await device.press("Tab");
      await expect(code).toBeFocused();
      await expect(code).toHaveAttribute("inputmode", "numeric");
      await expect(code).toHaveAttribute("autocomplete", "one-time-code");
      await expect(code).toHaveAccessibleDescription("Open your authenticator app on the selected device and enter the code it shows.");
      const initial = step.form.fields.find((field: { name: string }) => field.name === "selectedCredentialId").value;
      await expect(device).toHaveValue(initial);
      const alternate = step.credentialOptions.find((option: { id: string }) => option.id !== initial);
      await device.selectOption({ label: alternate.label });
      await code.fill("letters");
      await otpScreen.getByRole("button", { name: "Sign In", exact: true }).click();
      await expect(code).toBeFocused();
      expect(await code.evaluate((input: HTMLInputElement) => input.validity.patternMismatch)).toBe(true);
      await code.fill(totpCode(alternate.label === "tablet" ? tabletSecret : OTP_DEVICE_SECRET));
      await otpScreen.getByRole("button", { name: "Sign In", exact: true }).click();

      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
    } finally {
      await user.remove();
    }
  });

  test("says it can't set up an authenticator instead of showing a form without the key", async ({ page }) => {
    const user = await createTestUser(["CONFIGURE_TOTP"], { realm: DEMO_REALM });
    try {
      await startFromApp(page);
      await page.locator('input[name="username"]').fill(`${user.username}@example.com`);
      await page.locator('input[name="password"]').fill(user.password);
      // The password's POST redirects to the required action, which answers with the setup page.
      const setup = page.waitForResponse((response) => response.ok() &&
        new URL(response.url()).pathname.endsWith("/login-actions/required-action"));
      await page.locator("form button.primary").click();
      expect(await (await setup).json()).toMatchObject({ page: "otp", pageId: "LOGIN_CONFIG_TOTP" });

      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Continue sign-in in your app");
      await expect(page.getByText("This example can’t complete this step.")).toBeVisible();
      await expect(page.locator("form")).toHaveCount(0);
    } finally {
      await user.remove();
    }
  });

  test("signs in from the demo app, with the demo credentials shown", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    // The demo app (compose/docker-compose.override.yml), which this stack points at the
    // Fieldwork demo realm. Its port must match its client's redirect URIs.
    const demoApp = `http://localhost:${process.env.DEMO_APP_HOST_PORT || "4000"}`;
    await page.goto(demoApp);
    await page.getByTestId("demo-sign-in").click();

    const screen = page.getByRole("main");
    await expect(page).toHaveTitle("Sign in to your account | Fieldwork");
    await expect(screen.getByText("Demo sign-in credentials", { exact: true })).toBeVisible();
    await page.getByLabel("Email", { exact: true }).fill(DEMO_EMAIL);
    await page.locator('input[name="password"]').fill(TEST_USER.password);
    await page.locator("form button.primary").click();

    await expect(page.getByTestId("demo-username")).toHaveText(DEMO_EMAIL);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    expect(new URL(page.url()).origin).toBe(demoApp);
    await page.getByTestId("demo-sign-out").click();
    await expect(page.getByTestId("demo-sign-in")).toBeVisible();
  });
});
