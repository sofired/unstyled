import { randomUUID } from "node:crypto";
import { test, expect, request as playwrightRequest, type APIRequestContext, type APIResponse } from "@playwright/test";
import {
  AUTH_ENDPOINT,
  BASE_URL,
  REALM,
  TEST_USER,
  admin,
  adminDelete,
  authQuery,
  contractFormData,
  createTestUser,
  deleteUserByUsername,
  executeActionsLink,
  lines,
  mailedLink,
  realmAdminApi,
  runCleanups,
  useMailCatcher,
  userByUsername,
  userRepresentation,
  type RealmPatch,
  type TestUser,
} from "./helpers.js";
import type { UserProfileAttribute } from "@keycloak/keycloak-admin-client/lib/defs/userProfileMetadata.js";
import { assertValidLoginPayload, errorTexts } from "./contract.js";
import { withRealmPatch, type RealmSettings } from "./realm-patch.js";

// The payload's `locale` block and Keycloak's language choice, as a JSON
// client sees them (docs/contracts/json-login-v1.md#locale). The test realm
// gets two locales for each test. German texts come from the realm itself:
// it overrides two German messages, so a German page is recognised by those
// texts and by its other labels differing from the English page's, without
// spelling out Keycloak's translations.

interface SupportedLocale {
  languageTag: string;
  label: string;
  url?: string;
}

interface LocaleBlock {
  current: string;
  rtl: boolean;
  supported: SupportedLocale[];
}

// Contract payloads, read loosely once the contract check has passed.
type Payload = Record<string, any>;

const TWO_LOCALES: RealmPatch = {
  settings: { internationalizationEnabled: true, supportedLocales: ["en", "de"], defaultLocale: "en" },
  unsetSettings: { supportedLocales: [], defaultLocale: "" },
};

// The realm's German texts for the login button and the failed-sign-in error.
// They start with "e2e-", so the global setup deletes them after a killed run.
const GERMAN = {
  doLogIn: "e2e-de: doLogIn",
  invalidUserMessage: "e2e-de: invalidUserMessage",
};

/**
 * Store realm message overrides for one locale and return a function that
 * deletes them again. A key the realm already overrides is an error, so the
 * cleanup never deletes a text it did not add.
 */
async function useRealmMessages(locale: string, texts: Record<string, string>): Promise<() => Promise<void>> {
  const stored = () => admin(`Reading the realm's ${locale} messages`, (c) => c.realms.getRealmLocalizationTexts({ realm: REALM, selectedLocale: locale }));
  const before = await stored();
  const clash = Object.keys(texts).filter((key) => key in before);
  if (clash.length > 0) throw new Error(`The realm already overrides ${locale} ${clash.join(", ")}`);
  const added: string[] = [];
  const restore = async () => {
    await runCleanups(
      added.splice(0).map((key) => () =>
        adminDelete(`Deleting the realm's ${locale} ${key}`, (c) => c.realms.deleteRealmLocalizationTexts({ realm: REALM, selectedLocale: locale, key })),
      ),
      `the realm's ${locale} messages`,
    );
    const after = await stored();
    const remaining = Object.keys(texts).filter((key) => key in after);
    if (remaining.length > 0) throw new Error(`The realm still overrides ${locale} ${remaining.join(", ")}`);
  };
  try {
    for (const [key, value] of Object.entries(texts)) {
      await admin(`Storing the realm's ${locale} ${key}`, (c) => c.realms.addLocalization({ realm: REALM, selectedLocale: locale, key }, value));
      added.push(key);
    }
  } catch (error) {
    await restore();
    throw error;
  }
  return restore;
}

/**
 * Declare the `locale` attribute in the realm's user profile, editable by the
 * user, and return a function that puts the profile back.
 */
async function useLocaleInUserProfile(extra: UserProfileAttribute = {}): Promise<() => Promise<void>> {
  const stored = () => admin("Reading the user profile", (c) => c.users.getProfile({ realm: REALM }));
  const before = await stored();
  if (before.attributes?.some(({ name }) => name === "locale")) throw new Error("The realm's user profile already declares locale");
  const locale = { name: "locale", permissions: { view: ["admin", "user"], edit: ["admin", "user"] }, ...extra };
  await admin("Adding locale to the user profile", (c) =>
    c.users.updateProfile({ ...before, realm: REALM, attributes: [...(before.attributes ?? []), locale] }),
  );
  return async () => {
    await admin("Restoring the user profile", (c) => c.users.updateProfile({ ...before, realm: REALM }));
    expect(await stored(), "the restored user profile").toEqual(before);
  };
}

/** The contract's form for `payload`, with the hidden `locale` field left out. */
function withoutLocale(payload: Payload, input: Record<string, string>): Record<string, string> {
  const { locale, ...form } = contractFormData(payload, input);
  expect(locale, `the locale field on ${payload.page}`).toBe("de");
  return form;
}

/** Sign in a user who has the update-profile action pending, and return that page. */
async function signInToUpdateProfile(jsonClient: APIRequestContext, user: TestUser): Promise<Payload> {
  const login = await page(jsonClient.get(`${AUTH_ENDPOINT}?${authQuery()}`));
  const update = await page(jsonClient.post(login.actionUrl, { form: contractFormData(login, { username: user.username, password: user.password }) }));
  expect(update.page).toBe("update-profile");
  return update;
}

/** A value a request carries as key or token, which no switch URL may repeat. */
const SECRET = "e2e-not-an-action-token";

/**
 * A page of an email action link: the block is there in `current` with both
 * of the realm's locales, but no entry has a url, and nothing in the block
 * has a key or token parameter or repeats the mailed token.
 */
function expectNoSwitchUrls(payload: Payload, mailed: string, current: string): void {
  const token = new URL(mailed).searchParams.get("key");
  expect(token, mailed).toBeTruthy();
  const locale = localeOf(payload);
  expect(locale.current).toBe(current);
  expect(locale.supported.map((entry) => entry.languageTag).sort()).toEqual(["de", "en"]);
  expect(locale.supported.filter((entry) => "url" in entry), payload.page).toEqual([]);
  const serialized = JSON.stringify(locale);
  expect(serialized).not.toMatch(/[?&](key|token)=/);
  expect(serialized).not.toContain(token!);
}

/** A JSON client that asks for `language` in Accept-Language, with its own cookie jar. */
function client(language: string): Promise<APIRequestContext> {
  return playwrightRequest.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { Accept: "application/json", "Accept-Language": language },
  });
}

async function page(response: Promise<APIResponse> | APIResponse): Promise<Payload> {
  const res = await response;
  expect(res.status(), await res.text()).toBe(200);
  const payload = await res.json();
  assertValidLoginPayload(payload);
  return payload as Payload;
}

function localeOf(payload: Payload): LocaleBlock {
  expect(payload.locale, `no locale block on ${payload.page}`).toBeDefined();
  return payload.locale as LocaleBlock;
}

function fieldLabel(payload: Payload, name: string): string {
  const field = (payload.form.fields as Array<{ name: string; label: string }>).find((candidate) => candidate.name === name);
  if (!field) throw new Error(`No ${name} field on ${payload.page}`);
  return field.label;
}

function link(payload: Payload, type: string): string {
  const found = (payload.links as Array<{ type: string; url: string }>).find((candidate) => candidate.type === type);
  if (!found) throw new Error(`No ${type} link on ${payload.page}`);
  return found.url;
}

/** The `supported` entry for `tag`, its url checked as a SPA checks an actionUrl. */
function switchUrl(payload: Payload, tag: string): string {
  const entry = localeOf(payload).supported.find((candidate) => candidate.languageTag === tag);
  expect(entry?.url, `no url for ${tag} on ${payload.page}`).toBeTruthy();
  const url = new URL(entry!.url!);
  expect(url.origin).toBe(BASE_URL);
  expect(url.pathname.startsWith(`/realms/${REALM}/`)).toBe(true);
  expect(url.searchParams.get("kc_locale")).toBe(tag);
  return url.toString();
}

/** The sign-in page in English and in German, to compare other pages against. */
async function referencePages(): Promise<{ en: Payload; de: Payload }> {
  const pages: Payload[] = [];
  for (const language of ["en", "de"]) {
    const jsonClient = await client(language);
    try {
      pages.push(await page(jsonClient.get(`${AUTH_ENDPOINT}?${authQuery()}`)));
    } finally {
      await jsonClient.dispose();
    }
  }
  const [en, de] = pages;
  expect(localeOf(en).current).toBe("en");
  expect(localeOf(de).current).toBe("de");
  return { en, de };
}

/**
 * Run `body` with the test realm on English and German (or on `settings`
 * over that) and the realm's German texts stored.
 */
async function withTwoLocales(body: () => Promise<void>, settings: RealmSettings = {}): Promise<void> {
  const patch: RealmPatch = { ...TWO_LOCALES, settings: { ...TWO_LOCALES.settings, ...settings } };
  await withRealmPatch(realmAdminApi(), patch, async () => {
    const restore = await useRealmMessages("de", GERMAN);
    let failure: unknown;
    try {
      await body();
    } catch (error) {
      failure = error;
    }
    try {
      await restore();
    } catch (restoreError) {
      if (failure) throw new AggregateError([failure, restoreError], "The test failed and the realm's messages could not be deleted");
      throw restoreError;
    }
    if (failure) throw failure;
  });
}

test.describe("Locale (JSON client)", () => {
  test("Accept-Language picks the page's language: labels, errors and locale.current, but not an error's key", async () => {
    await withTwoLocales(async () => {
      const { en, de } = await referencePages();
      expect(de.page).toBe("login");
      expect(de.form.submitLabel).toBe(GERMAN.doLogIn);
      expect(en.form.submitLabel).not.toBe(GERMAN.doLogIn);
      for (const name of ["username", "password"]) expect(fieldLabel(de, name)).not.toBe(fieldLabel(en, name));

      const wrongPassword = async (language: string) => {
        const browser = await client(language);
        try {
          const login = await page(browser.get(`${AUTH_ENDPOINT}?${authQuery()}`));
          const failed = await page(browser.post(login.actionUrl, { form: { username: TEST_USER.username, password: "wrong-password" } }));
          expect(failed.page).toBe("login");
          expect(localeOf(failed).current).toBe(language);
          return failed.fieldErrors.password;
        } finally {
          await browser.dispose();
        }
      };
      expect(await wrongPassword("de")).toEqual([{ text: GERMAN.invalidUserMessage, key: "invalidUserMessage" }]);
      const [english] = await wrongPassword("en");
      expect(english.key).toBe("invalidUserMessage");
      expect(english.text).not.toBe(GERMAN.invalidUserMessage);
    });
  });

  test("ui_locales picks the language over Accept-Language", async () => {
    await withTwoLocales(async () => {
      const { de } = await referencePages();
      const english = await client("en");
      try {
        const login = await page(english.get(`${AUTH_ENDPOINT}?${authQuery({ ui_locales: "de" })}`));
        expect(localeOf(login).current).toBe("de");
        expect(login.form.submitLabel).toBe(GERMAN.doLogIn);
        expect(fieldLabel(login, "username")).toBe(fieldLabel(de, "username"));
      } finally {
        await english.dispose();
      }
    });
  });

  test("a language the realm lacks falls back to the realm's default without an error", async () => {
    await withTwoLocales(async () => {
      const { en } = await referencePages();
      const french = await client("fr");
      try {
        for (const query of [authQuery(), authQuery({ ui_locales: "fr" })]) {
          const login = await page(french.get(`${AUTH_ENDPOINT}?${query}`));
          expect(login.page).toBe("login");
          expect(errorTexts(login)).toEqual([]);
          expect(login.fieldErrors).toEqual({});
          expect(localeOf(login).current).toBe("en");
          expect(login.form.submitLabel).toBe(en.form.submitLabel);
        }
      } finally {
        await french.dispose();
      }
    });
  });

  test("kc_locale on the authorization request is ignored", async () => {
    // Keycloak reads kc_locale on its login-actions URLs, not when a sign-in
    // starts; the contract tells SPAs to send ui_locales instead.
    await withTwoLocales(async () => {
      const { en } = await referencePages();
      const english = await client("en");
      try {
        const login = await page(english.get(`${AUTH_ENDPOINT}?${authQuery({ kc_locale: "de" })}`));
        expect(localeOf(login).current).toBe("en");
        expect(login.form.submitLabel).toBe(en.form.submitLabel);
      } finally {
        await english.dispose();
      }
    });
  });

  test("locale.supported lists only the realm's locales, each with a label and a switch URL", async () => {
    await withTwoLocales(async () => {
      const { en, de } = await referencePages();
      for (const payload of [en, de]) {
        const { supported, rtl } = localeOf(payload);
        expect(rtl).toBe(false);
        expect(supported.map((entry) => entry.languageTag).sort()).toEqual(["de", "en"]);
        for (const entry of supported) {
          expect(entry.label.trim()).not.toBe("");
          expect(entry.label).not.toBe(entry.languageTag);
          switchUrl(payload, entry.languageTag);
        }
      }
    });
  });

  test("without internationalization there is no locale block", async () => {
    await withRealmPatch(
      realmAdminApi(),
      { settings: { internationalizationEnabled: false, supportedLocales: ["en", "de"] }, unsetSettings: { supportedLocales: [] } },
      async () => {
        const german = await client("de");
        try {
          const login = await page(german.get(`${AUTH_ENDPOINT}?${authQuery({ ui_locales: "de" })}`));
          expect(login.page).toBe("login");
          expect(login).not.toHaveProperty("locale");
        } finally {
          await german.dispose();
        }
      },
    );
  });

  test("a supported[].url re-renders the step in that language, and the next steps keep it", async () => {
    await withTwoLocales(async () => {
      const { de } = await referencePages();
      const english = await client("en");
      try {
        const login = await page(english.get(`${AUTH_ENDPOINT}?${authQuery()}`));
        expect(localeOf(login).current).toBe("en");

        const res = await english.get(switchUrl(login, "de"), { maxRedirects: 0 });
        const switched = await page(res);
        expect(switched.page).toBe("login");
        expect(localeOf(switched).current).toBe("de");
        expect(switched.form.submitLabel).toBe(GERMAN.doLogIn);
        expect(fieldLabel(switched, "username")).toBe(fieldLabel(de, "username"));
        expect(lines(res, "set-cookie").some((line) => /^KEYCLOAK_LOCALE=de(;|$)/.test(line)), JSON.stringify(lines(res, "set-cookie"))).toBe(true);

        // The next step of the same sign-in, with Accept-Language still English.
        const reset = await page(english.get(link(switched, "reset-credentials")));
        expect(reset.page).toBe("reset-password");
        expect(localeOf(reset).current).toBe("de");

        // A new sign-in from the same browser, through the KEYCLOAK_LOCALE cookie.
        const again = await page(english.get(`${AUTH_ENDPOINT}?${authQuery()}`));
        expect(localeOf(again).current).toBe("de");
        expect(again.form.submitLabel).toBe(GERMAN.doLogIn);
      } finally {
        await english.dispose();
      }
    });
  });

  test("a language the realm lacks falls back to a German realm default", async () => {
    await withTwoLocales(
      async () => {
        const french = await client("fr");
        try {
          for (const query of [authQuery(), authQuery({ ui_locales: "fr" })]) {
            const login = await page(french.get(`${AUTH_ENDPOINT}?${query}`));
            expect(errorTexts(login)).toEqual([]);
            expect(login.fieldErrors).toEqual({});
            expect(localeOf(login).current).toBe("de");
            expect(login.form.submitLabel).toBe(GERMAN.doLogIn);
          }
        } finally {
          await french.dispose();
        }
      },
      { defaultLocale: "de" },
    );
  });

  test("registration sends the page's language in a hidden field, and Keycloak saves it for the user", async () => {
    await withTwoLocales(async () => {
      const username = `reg-locale-${randomUUID()}`;
      const german = await client("de");
      try {
        const register = await page(german.get(`/realms/${REALM}/protocol/openid-connect/registrations?${authQuery()}`));
        expect(register.page).toBe("register");
        const field = (register.form.fields as Array<{ name: string }>).find(({ name }) => name === "locale");
        expect(field).toMatchObject({ type: "hidden", value: "de" });

        const input = {
          username,
          password: "Register-pass-1",
          "password-confirm": "Register-pass-1",
          email: `${username}@example.com`,
          firstName: "Erika",
          lastName: "Muster",
        };
        const done = await (await german.post(register.actionUrl, { form: contractFormData(register, input) })).json();
        expect(new URL(done.redirect).searchParams.get("code"), JSON.stringify(done)).toBeTruthy();
        expect((await userByUsername(username)).attributes?.locale).toEqual(["de"]);
      } finally {
        await runCleanups([() => german.dispose(), () => deleteUserByUsername(username)], "the registration locale test");
      }
    });
  });

  test("registration without the locale field succeeds, and Keycloak saves no language", async () => {
    await withTwoLocales(async () => {
      const username = `reg-no-locale-${randomUUID()}`;
      const german = await client("de");
      try {
        const register = await page(german.get(`/realms/${REALM}/protocol/openid-connect/registrations?${authQuery()}`));
        const input = {
          username,
          password: "Register-pass-1",
          "password-confirm": "Register-pass-1",
          email: `${username}@example.com`,
          firstName: "Erika",
          lastName: "Muster",
        };
        const done = await (await german.post(register.actionUrl, { form: withoutLocale(register, input) })).json();
        expect(new URL(done.redirect).searchParams.get("code"), JSON.stringify(done)).toBeTruthy();
        expect((await userByUsername(username)).attributes?.locale).toBeUndefined();
      } finally {
        await runCleanups([() => german.dispose(), () => deleteUserByUsername(username)], "the registration without locale test");
      }
    });
  });

  test("a profile update saves the locale field, and removes the saved language when the field is left out", async () => {
    await withTwoLocales(async () => {
      const cleanups: Array<() => Promise<unknown>> = [];
      try {
        cleanups.push(await useLocaleInUserProfile());
        const user = await createTestUser(["UPDATE_PROFILE"]);
        cleanups.push(user.remove);
        const savedLanguage = async () => (await userRepresentation(user)).attributes?.locale;

        const first = await client("de");
        cleanups.push(() => first.dispose());
        const update = await signInToUpdateProfile(first, user);
        const field = (update.form.fields as Array<{ name: string }>).find(({ name }) => name === "locale");
        expect(field).toMatchObject({ type: "hidden", value: "de" });
        const saved = await (await first.post(update.actionUrl, { form: contractFormData(update, {}) })).json();
        expect(new URL(saved.redirect).searchParams.get("code"), JSON.stringify(saved)).toBeTruthy();
        expect(await savedLanguage()).toEqual(["de"]);

        await admin("Requiring a second profile update", (c) => c.users.update({ id: user.id }, { requiredActions: ["UPDATE_PROFILE"] }));
        const second = await client("de");
        cleanups.push(() => second.dispose());
        const again = await signInToUpdateProfile(second, user);
        expect(await savedLanguage(), "the language before the second update").toEqual(["de"]);
        const removed = await (await second.post(again.actionUrl, { form: withoutLocale(again, {}) })).json();
        expect(new URL(removed.redirect).searchParams.get("code"), JSON.stringify(removed)).toBeTruthy();
        expect(await savedLanguage()).toBeUndefined();
      } finally {
        await runCleanups(cleanups, "the profile update locale test");
      }
    });
  });

  test("a user profile that requires locale rejects a form without it", async () => {
    await withTwoLocales(async () => {
      const cleanups: Array<() => Promise<unknown>> = [];
      try {
        cleanups.push(await useLocaleInUserProfile({ required: { roles: ["user"] } }));
        const user = await createTestUser(["UPDATE_PROFILE"]);
        cleanups.push(user.remove);
        const german = await client("de");
        cleanups.push(() => german.dispose());

        const update = await signInToUpdateProfile(german, user);
        const rejected = await page(german.post(update.actionUrl, { form: withoutLocale(update, {}) }));
        expect(rejected.page).toBe("update-profile");
        expect(rejected.messages).toEqual([expect.objectContaining({ type: "error", key: "error-user-attribute-required" })]);

        const done = await (await german.post(rejected.actionUrl, { form: contractFormData(rejected, {}) })).json();
        expect(new URL(done.redirect).searchParams.get("code"), JSON.stringify(done)).toBeTruthy();
      } finally {
        await runCleanups(cleanups, "the required locale test");
      }
    });
  });

  test("ui_locales takes the first language of its list the realm has", async () => {
    await withTwoLocales(async () => {
      const english = await client("en");
      try {
        const login = await page(english.get(`${AUTH_ENDPOINT}?${authQuery({ ui_locales: "fr de" })}`));
        expect(localeOf(login).current).toBe("de");
        expect(login.form.submitLabel).toBe(GERMAN.doLogIn);
      } finally {
        await english.dispose();
      }
    });
  });

  test("rtl is true for a right-to-left language", async () => {
    await withTwoLocales(
      async () => {
        for (const [language, rtl] of [["ar", true], ["en", false]] as const) {
          const jsonClient = await client(language);
          try {
            const { current, rtl: isRtl, supported } = localeOf(await page(jsonClient.get(`${AUTH_ENDPOINT}?${authQuery()}`)));
            expect(current).toBe(language);
            expect(isRtl).toBe(rtl);
            expect(supported.map((entry) => entry.languageTag).sort()).toEqual(["ar", "en"]);
          } finally {
            await jsonClient.dispose();
          }
        }
      },
      { supportedLocales: ["en", "ar"] },
    );
  });

  test("a key or token on the page's own request never reaches a supported[].url", async () => {
    // Keycloak builds its language-menu links from the request and copies a
    // token parameter into them; a link with key or token is left out of the
    // payload.
    await withTwoLocales(async () => {
      const english = await client("en");
      try {
        const login = await page(english.get(`${AUTH_ENDPOINT}?${authQuery()}`));
        const requests = [
          ...["key", "token"].map((name) => `${AUTH_ENDPOINT}?${authQuery()}&${name}=${SECRET}`),
          ...["key", "token"].map((name) => `${switchUrl(login, "en")}&${name}=${SECRET}`),
        ];
        for (const request of requests) {
          const rendered = await page(english.get(request));
          expect(rendered.page, request).toBe("login");
          for (const entry of localeOf(rendered).supported) expect(entry.url ?? "", request).not.toContain(SECRET);
        }
      } finally {
        await english.dispose();
      }
    });
  });

  // Keycloak copies an action token into its language-menu links, as key or
  // token, on the pages of an email action link; the payload leaves those
  // links out.
  for (const opened of ["the same session", "a fresh session"] as const) {
    test(`after a mailed reset link opened in ${opened}, no supported[].url repeats the action token`, async () => {
      await withTwoLocales(async () => {
        const cleanups: Array<() => Promise<unknown>> = [];
        try {
          cleanups.push(await useMailCatcher());
          const user = await createTestUser();
          cleanups.push(user.remove);
          const german = await client("de");
          cleanups.push(() => german.dispose());

          const login = await page(german.get(`${AUTH_ENDPOINT}?${authQuery()}`));
          const reset = await page(german.get(link(login, "reset-credentials")));
          expect(reset.page).toBe("reset-password");
          await page(german.post(reset.actionUrl, { form: { username: user.username } }));
          const mailed = await mailedLink(`${user.username}@example.com`);

          let reader = german;
          if (opened === "a fresh session") {
            reader = await client("de");
            cleanups.push(() => reader.dispose());
          }
          const update = await page(reader.get(mailed));
          expect(update.page).toBe("update-password");
          expectNoSwitchUrls(update, mailed, "de");
        } finally {
          await runCleanups(cleanups, `the reset-link locale test (${opened})`);
        }
      });
    });
  }

  test("after an execute-actions link, the next required action carries no supported[].url", async () => {
    // The second action is rendered on login-actions/required-action, past the
    // action-token request, while the auth session still holds the token.
    await withTwoLocales(async () => {
      const cleanups: Array<() => Promise<unknown>> = [];
      try {
        cleanups.push(await useMailCatcher());
        const user = await createTestUser();
        cleanups.push(user.remove);
        const mailed = await executeActionsLink(user, ["UPDATE_PASSWORD", "UPDATE_PROFILE"]);
        const german = await client("de");
        cleanups.push(() => german.dispose());

        // Opened from the mail client: Keycloak first asks to confirm the actions.
        const confirm = await page(german.get(mailed));
        expect(confirm.page).toBe("info");
        expectNoSwitchUrls(confirm, mailed, "de");
        // Keycloak picks the order of the two actions.
        const input: Record<string, Record<string, string>> = {
          "update-password": { "password-new": "Changed-pass-2", "password-confirm": "Changed-pass-2" },
          "update-profile": { email: `${user.username}@example.com`, firstName: "Erika", lastName: "Muster" },
        };
        const first = await page(german.get(link(confirm, "proceed")));
        expect(Object.keys(input)).toContain(first.page);
        expectNoSwitchUrls(first, mailed, "de");
        expect(new URL(first.actionUrl).pathname).toBe(`/realms/${REALM}/login-actions/required-action`);

        const second = await page(german.post(first.actionUrl, { form: contractFormData(first, input[first.page]) }));
        expect(second.page).toBe(Object.keys(input).find((alias) => alias !== first.page));
        expectNoSwitchUrls(second, mailed, "de");
      } finally {
        await runCleanups(cleanups, "the execute-actions locale test");
      }
    });
  });
});
