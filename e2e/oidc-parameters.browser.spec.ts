import { test, expect, type Page } from "./test.js";
import { AUTH_ENDPOINT, BASE_URL, authQuery } from "./helpers.js";

// The authorization request parameters that change what Unstyled returns, in
// a real browser: the JSON client's side is oidc-parameters.spec.ts.

const CALLBACK = `${BASE_URL}/auth/callback`;

/** The spellings of a value a URL or header could carry it in: as is, percent-encoded and form-encoded. */
function spellings(value: string): string[] {
  return [...new Set([value, encodeURIComponent(value), new URLSearchParams({ v: value }).toString().slice(2)])];
}

/**
 * Record every request the page makes after the authorization request itself
 * (which carries the hint as its parameter) whose URL or Referer carries the
 * hint in any spelling.
 */
function watchForHint(page: Page, authorize: string, hint: string): string[] {
  const leaks: string[] = [];
  page.on("request", (request) => {
    if (request.url() === authorize) return;
    const referer = request.headers()["referer"] ?? "";
    for (const spelling of spellings(hint)) {
      if (request.url().includes(spelling)) leaks.push(`URL ${request.url()}`);
      if (referer.includes(spelling)) leaks.push(`Referer ${referer} of ${request.url()}`);
    }
  });
  return leaks;
}

test.describe("OIDC request parameters (browser)", () => {
  test("prompt=none without a session: the browser follows Keycloak's 302 to the redirect URI", async ({ page }) => {
    const landed = await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ prompt: "none", state: "s-none" })}`);
    const callback = new URL(page.url());
    expect(`${callback.origin}${callback.pathname}`).toBe(CALLBACK);
    expect(callback.searchParams.get("error")).toBe("login_required");
    expect(callback.searchParams.get("state")).toBe("s-none");

    // The authorization request itself was answered with the 302, not handed to the SPA.
    const authorize = landed?.request().redirectedFrom();
    expect(authorize?.url()).toContain(AUTH_ENDPOINT);
    expect((await authorize?.response())?.status()).toBe(302);
  });

  test("prompt=create: the SPA renders registration", async ({ page }) => {
    await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ prompt: "create" })}`);
    await expect(page).toHaveURL(/\/login\?flow=/);
    await expect(page.getByTestId("status")).toHaveText("Rendering: register");
    await expect(page.getByTestId("field-username")).toBeVisible();
  });

  const hints = [
    ["a plain", () => `hint-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`],
    // Characters that mean something in a query, a fragment and HTML, and markup that would run if rendered as HTML.
    ["a metacharacter", () => `a+b&c=d#e"<img src=x onerror=window.__hintRan=1>-${Math.random().toString(36).slice(2, 8)}@example.com`],
  ] as const;
  for (const [kind, hint] of hints) {
    test(`login_hint, ${kind} hint: the SPA's username field is prefilled, and no request after the authorization request carries the hint`, async ({ page }) => {
      const loginHint = hint();
      const authorize = `${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ login_hint: loginHint })}`;
      const leaks = watchForHint(page, authorize, loginHint);
      const dialogs: string[] = [];
      page.on("dialog", (dialog) => {
        dialogs.push(dialog.message());
        void dialog.dismiss();
      });

      await page.goto(authorize);
      await expect(page).toHaveURL(/\/login\?flow=/);
      await expect(page.getByTestId("status")).toHaveText("Rendering: login");
      await expect(page.getByTestId("field-username")).toHaveValue(loginHint);

      // The value is text in the input, never markup in the page.
      expect(await page.evaluate(() => (window as unknown as { __hintRan?: number }).__hintRan)).toBeUndefined();
      await expect(page.locator("img[src=x]")).toHaveCount(0);
      expect(dialogs).toEqual([]);
      expect(leaks).toEqual([]);
    });
  }
});
