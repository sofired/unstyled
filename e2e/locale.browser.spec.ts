import { test, expect, type Page } from "./test.js";
import { BASE_URL, AUTH_ENDPOINT, authQuery, useRealmPatch } from "./helpers.js";
import type { RealmSettings } from "./realm-patch.js";

// The fixture SPA's use of the payload's `locale` block: `lang` and `dir` on
// the document, and a language switcher with a link per entry that has a
// checked url (docs/contracts/json-login-v1.md#locale). The JSON-level rules
// of the block are locale.spec.ts's. Pages and attributes are matched, not
// Keycloak's texts: a switch re-renders the same page with another label.

// The realm patch of the running test, restored after it even when the test
// times out.
let restoreRealm: (() => Promise<void>) | undefined;

test.afterEach(async () => {
  const restore = restoreRealm;
  restoreRealm = undefined;
  await restore?.();
});

/** Put the test realm on the given locales (and `settings` over that) for the test. */
async function useLocales(supportedLocales: string[], settings: RealmSettings = {}): Promise<void> {
  restoreRealm = await useRealmPatch({
    settings: { internationalizationEnabled: true, supportedLocales, defaultLocale: "en", ...settings },
    unsetSettings: { supportedLocales: [], defaultLocale: "" },
  });
}

const SIGN_IN = `${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`;

// Contract payloads, read loosely.
type Payload = Record<string, any>;
type Entry = { languageTag: string; label?: string; url?: string };

/** What a route fake changed, so a test can tell the fake ran. */
interface Fake {
  /** Contract responses the fake edited. */
  responses: number;
  /** Entries (or blocks) `edit` reported as changed. */
  changed: number;
}

/**
 * Edit the contract payloads the SPA fetches (GET and POST): `edit` gets each
 * payload and the request method and returns how many things it changed.
 */
async function fakePayloads(page: Page, edit: (payload: Payload, method: string) => number): Promise<Fake> {
  const fake: Fake = { responses: 0, changed: 0 };
  await page.route(`${BASE_URL}/realms/**`, async (route) => {
    const request = route.request();
    if (request.resourceType() !== "fetch") return route.fallback();
    const response = await route.fetch();
    const payload = await response.json();
    fake.responses += 1;
    fake.changed += edit(payload, request.method());
    await route.fulfill({ response, json: payload });
  });
  return fake;
}

/** Edit the entries of the sign-in page's block; `edit` returns whether it changed one. */
function fakeEntries(page: Page, edit: (entry: Entry, locale: Payload) => boolean): Promise<Fake> {
  return fakePayloads(page, (payload, method) => {
    if (method !== "GET" || !payload.locale) return 0;
    return payload.locale.supported.filter((entry: Entry) => edit(entry, payload.locale)).length;
  });
}

const link = (page: Page, tag: string) => page.getByTestId(`language-${tag}`).getByRole("link");

async function expectSignIn(page: Page): Promise<void> {
  await page.goto(SIGN_IN);
  await expect(page.getByTestId("status")).toHaveText("Rendering: login");
}

test.describe("Fixture SPA language switcher (browser)", () => {
  test("lists the realm's locales with their labels, marks the current one and sets lang", async ({ page }) => {
    await useLocales(["en", "de"]);
    const loaded = page.waitForResponse((res) => res.request().resourceType() === "fetch" && res.url().includes("/login-actions/"));
    await expectSignIn(page);
    const supported = (await (await loaded).json()).locale.supported as Entry[];
    expect(supported.map((entry) => entry.languageTag).sort()).toEqual(["de", "en"]);

    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("html")).not.toHaveAttribute("dir", /./);
    await expect(page.getByTestId("languages").getByRole("listitem")).toHaveCount(2);
    for (const entry of supported) {
      // The text is the realm's label for the language, not the tag.
      expect(entry.label).toBeTruthy();
      expect(entry.label).not.toBe(entry.languageTag);
      await expect(page.getByTestId(`language-${entry.languageTag}`)).toHaveText(entry.label!);
      await expect(link(page, entry.languageTag)).toHaveAttribute("hreflang", entry.languageTag);
      const url = new URL((await link(page, entry.languageTag).getAttribute("href"))!, BASE_URL);
      expect(url.origin).toBe(BASE_URL);
      expect(url.searchParams.get("kc_locale")).toBe(entry.languageTag);
    }
    await expect(link(page, "en")).toHaveAttribute("aria-current", "true");
    await expect(link(page, "de")).not.toHaveAttribute("aria-current", /./);
  });

  test("following a switch link re-renders the step in that language", async ({ page }) => {
    await useLocales(["en", "de"]);
    await expectSignIn(page);
    const before = await page.getByTestId("submit").textContent();
    const headingBefore = await page.getByTestId("heading").textContent();

    // A plain anchor: a top-level navigation to Keycloak, which sets
    // KEYCLOAK_LOCALE and hands the browser back to the SPA with a new flow.
    const navigation = page.waitForRequest((req) => req.isNavigationRequest() && new URL(req.url()).searchParams.get("kc_locale") === "de");
    await link(page, "de").click();
    await navigation;
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    await expect(page.getByTestId("status")).toHaveText("Rendering: login");
    await expect(page.getByTestId("heading")).not.toHaveText(headingBefore!);
    await expect(page.getByTestId("submit")).not.toHaveText(before!);
    await expect(link(page, "de")).toHaveAttribute("aria-current", "true");
    await expect(link(page, "en")).not.toHaveAttribute("aria-current", /./);

    // The next step of the same sign-in keeps the language.
    await page.getByTestId("link-reset-credentials").click();
    await expect(page.getByTestId("status")).toHaveText("Rendering: reset-password");
    await expect(page.locator("html")).toHaveAttribute("lang", "de");

    // And back.
    await link(page, "en").click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByTestId("status")).toHaveText("Rendering: reset-password");
  });

  test("a right-to-left language sets dir, and a left-to-right one takes it off", async ({ page }) => {
    await useLocales(["en", "ar"]);
    await expectSignIn(page);
    await expect(page.locator("html")).not.toHaveAttribute("dir", /./);

    await link(page, "ar").click();
    await expect(page.locator("html")).toHaveAttribute("lang", "ar");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");

    await link(page, "en").click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("html")).not.toHaveAttribute("dir", /./);
  });

  // Each case turns the de entry's url, which is a real same-origin switch
  // url, into one the SPA must not follow. The en entry keeps its link.
  const UNSAFE: Array<{ name: string; url: (real: URL) => string | undefined }> = [
    { name: "an action-token path", url: (u) => `${u.origin}/realms/test-realm/login-actions/action-token?kc_locale=de` },
    { name: "an escaped action-token path", url: (u) => `${u.origin}/realms/test-realm/login-actions/action%2Dtoken?kc_locale=de` },
    { name: "a token parameter", url: (u) => withUrl(u, (x) => x.searchParams.set("token", "e2e-not-an-action-token")) },
    { name: "a key parameter", url: (u) => withUrl(u, (x) => x.searchParams.set("key", "e2e-not-an-action-token")) },
    { name: "an upper-case KEY parameter", url: (u) => withUrl(u, (x) => x.searchParams.set("KEY", "e2e-not-an-action-token")) },
    { name: "user information", url: (u) => withUrl(u, (x) => { x.username = "user"; }) },
    { name: "a path outside the realms path", url: (u) => withUrl(u, (x) => { x.pathname = "/admin/master/console/"; }) },
    { name: "another origin", url: (u) => `https://attacker.example${u.pathname}${u.search}` },
    { name: "an empty url", url: () => "" },
    { name: "no url", url: () => undefined },
  ];

  function withUrl(url: URL, change: (copy: URL) => void): string {
    const copy = new URL(url.href);
    change(copy);
    return copy.href;
  }

  for (const { name, url } of UNSAFE) {
    test(`an entry with ${name} is shown, but not as a link`, async ({ page }) => {
      await useLocales(["en", "de"]);
      const fake = await fakeEntries(page, (entry) => {
        if (entry.languageTag !== "de") return false;
        const real = new URL(entry.url!);
        const fabricated = url(real);
        if (fabricated === undefined) delete entry.url;
        else entry.url = fabricated;
        return true;
      });
      await expectSignIn(page);

      expect(fake.responses).toBeGreaterThan(0);
      expect(fake.changed).toBe(fake.responses);
      await expect(page.getByTestId("languages").getByRole("listitem")).toHaveCount(2);
      await expect(link(page, "en")).toBeVisible();
      await expect(page.getByTestId("language-de")).toBeVisible();
      await expect(link(page, "de")).toHaveCount(0);
    });
  }

  test("a label that is missing falls back to the tag, and a label with markup is shown as text", async ({ page }) => {
    await useLocales(["en", "de"]);
    const markup = '<img src="x" alt="e2e-injected"><b>bold</b>';
    const fake = await fakeEntries(page, (entry) => {
      if (entry.languageTag === "de") delete entry.label;
      else entry.label = markup;
      return true;
    });
    await expectSignIn(page);

    expect(fake.changed).toBe(2 * fake.responses);
    await expect(page.getByTestId("language-de")).toHaveText("de");
    await expect(page.getByTestId("language-en")).toHaveText(markup);
    await expect(page.getByTestId("languages").locator("img, b")).toHaveCount(0);
  });

  test("current matches a supported tag ignoring case, and need not be in supported", async ({ page }) => {
    await useLocales(["en", "de"]);
    const fake = await fakeEntries(page, (entry, locale) => {
      if (entry.languageTag !== "de") return false;
      entry.languageTag = "pt-br";
      locale.current = "pt-BR";
      return true;
    });
    await expectSignIn(page);

    expect(fake.changed).toBe(fake.responses);
    await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
    await expect(link(page, "pt-br")).toHaveAttribute("aria-current", "true");
    await expect(link(page, "en")).not.toHaveAttribute("aria-current", /./);
  });

  test("a current language outside supported marks no entry", async ({ page }) => {
    await useLocales(["en", "de"]);
    const fake = await fakeEntries(page, (_entry, locale) => {
      locale.current = "fr";
      return true;
    });
    await expectSignIn(page);

    expect(fake.responses).toBeGreaterThan(0);
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    await expect(page.getByTestId("languages").getByRole("listitem")).toHaveCount(2);
    await expect(page.getByTestId("languages").locator("[aria-current]")).toHaveCount(0);
  });

  test("a page without a block resets lang and dir and hides the switcher in the same session", async ({ page }) => {
    await useLocales(["en", "ar"]);
    // The sign-in page is as Keycloak sent it, in Arabic and right to left;
    // the page a failed sign-in answers with has no block.
    const fake = await fakePayloads(page, (payload, method) => {
      if (method === "GET" && payload.locale) {
        payload.locale.current = "ar";
        payload.locale.rtl = true;
        return 1;
      }
      if (method === "POST" && payload.locale) {
        delete payload.locale;
        return 1;
      }
      return 0;
    });
    await expectSignIn(page);
    await expect(page.locator("html")).toHaveAttribute("lang", "ar");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.getByTestId("languages")).toBeVisible();

    await page.getByTestId("field-username").fill("e2e-unknown-user");
    await page.getByTestId("field-password").fill("e2e-wrong-password");
    await page.getByTestId("submit").click();

    await expect(page.getByTestId("errors")).not.toBeEmpty();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("html")).not.toHaveAttribute("dir", /./);
    await expect(page.getByTestId("languages")).toBeHidden();
    await expect(page.getByTestId("languages").getByRole("listitem")).toHaveCount(0);
    expect(fake.changed).toBe(2);
  });

  test("without internationalization there is no switcher and lang stays as in index.html", async ({ page }) => {
    restoreRealm = await useRealmPatch({
      settings: { internationalizationEnabled: false, supportedLocales: ["en", "de"] },
      unsetSettings: { supportedLocales: [] },
    });
    await expectSignIn(page);
    await expect(page.getByTestId("languages")).toBeHidden();
    await expect(page.getByTestId("languages").getByRole("listitem")).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("html")).not.toHaveAttribute("dir", /./);
  });
});
