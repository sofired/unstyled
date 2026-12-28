import { test, expect, request as playwrightRequest } from "@playwright/test";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  CUSTOM_TEMPLATE_ACTION,
  authQuery,
  contractFormData,
  admin,
  createUpstreamUser,
  createTestUser,
  mailedLink,
  runCleanups,
  useMailCatcher,
  useCustomTemplateAction,
  useRealmPageFallback,
} from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// The page fallback policy, as a JSON client: a realm's own required
// action renders a template the JSON contract has no form for. By default the
// client gets a structured error; with unstyled.pageFallback=keycloak-html it is
// handed to Keycloak's HTML.

type Payload = Record<string, any>;

async function reachCustomPage(cleanups: Array<() => Promise<unknown>>): Promise<Payload> {
  cleanups.push(await useCustomTemplateAction());
  const user = await createTestUser([CUSTOM_TEMPLATE_ACTION]);
  cleanups.push(user.remove);
  const client = await playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
  cleanups.push(() => client.dispose());
  const login = await (await client.get(`${AUTH_ENDPOINT}?${authQuery()}`)).json();
  const page = await (
    await client.post(login.actionUrl, { form: contractFormData(login, { username: user.username, password: user.password }) })
  ).json();
  assertValidLoginPayload(page);
  return page as Payload;
}

test.describe("Page fallback (JSON client)", () => {
  test("fails closed by default: a page with no contract form is an unavailable error", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useRealmPageFallback(""));
      const page = await reachCustomPage(cleanups);
      expect(page.page).toBe("unavailable");
      expect(page.error).toBe("unsupported_page");
      expect(page.pageAlias).toBe("custom-form");
      expect(page.template).toBe("unstyled-e2e-custom.ftl");
      expect(page.handoff).toBe("spa");
      expect(page.browserUrl).toBeUndefined();
      expect(page.form).toBeUndefined();
    } finally {
      await runCleanups(cleanups, "the page fallback test");
    }
  });

  test("with unstyled.pageFallback=keycloak-html the realm falls back to Keycloak's page", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useRealmPageFallback("keycloak-html"));
      const page = await reachCustomPage(cleanups);
      expect(page.page).toBe("custom-form");
      expect(page.handoff).toBe("browser");
      expect(new URL(page.browserUrl).pathname).toBe("/realms/test-realm/login-actions/required-action");
    } finally {
      await runCleanups(cleanups, "the page fallback test");
    }
  });

  test("a realm without the unstyled theme is left to Keycloak's own pages", async () => {
    // The upstream realm (the brokering fixture) uses Keycloak's own login
    // theme, which is the off switch: neither a JSON client nor a browser is
    // handed anything of ours.
    for (const accept of ["application/json", "text/html"]) {
      const res = await fetch(
        `${BASE_URL}/realms/upstream/protocol/openid-connect/auth?${new URLSearchParams({
          client_id: "test-realm-broker",
          redirect_uri: `${BASE_URL}/realms/test-realm/broker/upstream/endpoint`,
          response_type: "code",
          scope: "openid",
        })}`,
        { headers: { Accept: accept }, redirect: "manual" },
      );
      expect(res.status, accept).toBe(200);
      expect(res.headers.get("content-type"), accept).toContain("text/html");
      expect(await res.text(), accept).toContain("<html");
    }
  });

  test("a mailed action-token link in a realm without the unstyled theme is answered by Keycloak itself", async () => {
    // The upstream realm uses Keycloak's own login theme. An administrator's
    // "update password" mail carries a real action-token link; a browser opening
    // it must get Keycloak's response, not a hand-off to the SPA's login UI.
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useMailCatcher("upstream"));
      const email = `theme-off-${Date.now()}@example.com`;
      const user = await createUpstreamUser(email);
      cleanups.push(user.remove);
      await admin(
        "Sending the update-password mail",
        (c) => c.users.executeActionsEmail({ realm: "upstream", id: user.id, actions: ["UPDATE_PASSWORD"] }),
      );

      const link = await mailedLink(email);
      expect(new URL(link).origin).toBe(BASE_URL);
      expect(new URL(link).pathname).toBe("/realms/upstream/login-actions/action-token");

      // Opened from the mail client: a browser navigation with no cookies.
      // Keycloak answers it with its own confirmation page for the mailed
      // actions (200 HTML, served in place), not a hand-off to the SPA.
      const res = await fetch(link, { headers: { Accept: "text/html" }, redirect: "manual" });
      expect(res.status, "status").toBe(200);
      expect(res.headers.get("content-type"), "Content-Type").toContain("text/html");
      const body = await res.text();
      expect(body, "Keycloak's page").toContain("<html");
      expect(body, "the mailed action").toContain("Update Password");
      const markers = [...res.headers.keys()].filter((name) => /^x-unstyled-/i.test(name));
      expect(markers, "X-Unstyled-* headers").toEqual([]);
    } finally {
      await runCleanups(cleanups, "the theme off-switch action-token test");
    }
  });
});
