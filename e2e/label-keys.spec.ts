import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import {
  AUTH_ENDPOINT,
  BASE_URL,
  authQuery,
  contractFormData,
  createTestUser,
  realmAdminApi,
  runCleanups,
  type RealmPatch,
} from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";
import { withRealmPatch } from "./realm-patch.js";

// The keys and titles of a page, as a JSON client sees them
// (docs/contracts/json-login-v1.md#message-keys-for-labels-and-titles). Each
// step is read in English and in German through its own locale URLs, then the
// realm switches to Keycloak's own theme and the same URLs are read as HTML.
// The provider's unit tests compare every page's title key with Keycloak's
// template; this checks the text of the most used ones on a running server.

// Contract payloads, read loosely once the contract check has passed.
type Payload = Record<string, any>;
type Client = APIRequestContext;
type Cleanups = Array<() => Promise<unknown>>;

const LANGUAGES = ["en", "de"] as const;
const TWO_LOCALES: RealmPatch = {
  settings: { internationalizationEnabled: true, supportedLocales: [...LANGUAGES], defaultLocale: "en" },
  unsetSettings: { supportedLocales: [], defaultLocale: "" },
};

async function payloadFrom(response: ReturnType<Client["get"]>): Promise<Payload> {
  const res = await response;
  expect(res.status(), await res.text()).toBe(200);
  const payload = await res.json();
  assertValidLoginPayload(payload);
  return payload;
}

const signInPage = (client: Client) => payloadFrom(client.get(`${AUTH_ENDPOINT}?${authQuery()}`));

async function followLink(client: Client, type: string): Promise<Payload> {
  const login = await signInPage(client);
  const link = login.links.find((candidate: Payload) => candidate.type === type);
  expect(link, `no ${type} link`).toBeDefined();
  return payloadFrom(client.get(link.url));
}

async function requiredAction(client: Client, action: string, cleanups: Cleanups): Promise<Payload> {
  const user = await createTestUser([action]);
  cleanups.push(user.remove);
  const login = await signInPage(client);
  return payloadFrom(client.post(login.actionUrl, { form: contractFormData(login, { username: user.username, password: user.password }) }));
}

/** Every message key in the payload, by its place: `form.fields.0.labelKey` and so on. */
function keysOf(value: unknown, path = ""): Record<string, unknown> {
  if (value === null || typeof value !== "object") return {};
  return Object.assign(
    {},
    ...Object.entries(value).map(([name, child]) => (/Keys?$/.test(name) ? { [path + name]: child } : keysOf(child, `${path}${name}.`))),
  );
}

/** The heading of a page Keycloak rendered with its own theme. */
function keycloakTitle(html: string): string {
  const heading = /<h1[^>]*id="kc-page-title"[^>]*>([\s\S]*?)<\/h1>/.exec(html);
  expect(heading, "no #kc-page-title in Keycloak's page").not.toBeNull();
  return heading![1]
    // Keycloak's template marks where the title comes from: <!-- template: login.ftl -->
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/&#(\d+);/g, (_entity, code: string) => String.fromCodePoint(Number(code)))
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .trim();
}

const STEPS: Array<{ name: string; page: string; titleKey: string; open: (client: Client, cleanups: Cleanups) => Promise<Payload> }> = [
  { name: "sign-in", page: "login", titleKey: "loginAccountTitle", open: signInPage },
  { name: "registration", page: "register", titleKey: "registerTitle", open: (client) => followLink(client, "register") },
  { name: "password reset", page: "reset-password", titleKey: "emailForgotTitle", open: (client) => followLink(client, "reset-credentials") },
  { name: "password update", page: "update-password", titleKey: "updatePasswordTitle", open: (client, cleanups) => requiredAction(client, "UPDATE_PASSWORD", cleanups) },
  { name: "OTP setup", page: "otp", titleKey: "loginTotpTitle", open: (client, cleanups) => requiredAction(client, "CONFIGURE_TOTP", cleanups) },
  { name: "profile update", page: "update-profile", titleKey: "loginProfileTitle", open: (client, cleanups) => requiredAction(client, "UPDATE_PROFILE", cleanups) },
];

test.describe("Message keys for labels and titles (JSON client)", () => {
  for (const { name, page, titleKey, open } of STEPS) {
    test(`${name}: the keys are the same in two languages, and the title is the one Keycloak's theme shows`, async () => {
      await withRealmPatch(realmAdminApi(), TWO_LOCALES, async () => {
        const client = await playwrightRequest.newContext({
          baseURL: BASE_URL,
          extraHTTPHeaders: { Accept: "application/json", "Accept-Language": "en" },
        });
        const cleanups: Cleanups = [client.dispose.bind(client)];
        try {
          const opened = await open(client, cleanups);
          expect(opened.page).toBe(page);
          const urls = LANGUAGES.map((language) => opened.locale.supported.find((entry: Payload) => entry.languageTag === language).url as string);

          const pages: Payload[] = [];
          for (const url of urls) pages.push(await payloadFrom(client.get(url)));
          const [en, de] = pages;
          expect(en.titleKey).toBe(titleKey);
          expect(en.form.submitLabelKey).toBeTruthy();
          expect(keysOf(de)).toEqual(keysOf(en));
          expect(de.title).not.toBe(en.title);
          expect(de.form.submitLabel).not.toBe(en.form.submitLabel);

          await withRealmPatch(realmAdminApi(), { settings: { loginTheme: "keycloak.v2" } }, async () => {
            for (const [index, url] of urls.entries()) {
              const html = await (await client.get(url, { headers: { Accept: "text/html" } })).text();
              expect(keycloakTitle(html)).toBe(pages[index].title);
            }
          });
        } finally {
          await runCleanups(cleanups, "a label-keys test");
        }
      });
    });
  }
});
