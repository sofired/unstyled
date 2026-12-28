import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  IDP_ALIAS,
  authQuery,
  contractFormData,
  createTestUser,
  createUpstreamUser,
  federatedIdentities,
  runCleanups,
  upstreamLoginAction,
  type TestUser,
} from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// The application-initiated idp_link action (link-idp-action.ftl): a signed-in
// user is asked to link their account to an identity provider, as a JSON
// client. Continue goes to the provider's own sign-in (Keycloak HTML in the
// upstream realm) and back; cancel-aia returns to the application.

// Contract payloads, read loosely once the contract check has passed.
type Payload = Record<string, any>;

async function page(response: Promise<{ json(): Promise<unknown> }>): Promise<Payload> {
  const payload = await (await response).json();
  if (!(payload && typeof payload === "object" && "redirect" in payload)) assertValidLoginPayload(payload);
  return payload as Payload;
}

async function jsonClient(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
}

async function signIn(client: APIRequestContext, user: TestUser): Promise<void> {
  const login = await page(client.get(`${AUTH_ENDPOINT}?${authQuery()}`));
  const step = await page(client.post(login.actionUrl, { form: contractFormData(login, { username: user.username, password: user.password }) }));
  expect(step.redirect, JSON.stringify(step)).toBeTruthy();
}

const linkAction = `${AUTH_ENDPOINT}?${authQuery({ kc_action: `idp_link:${IDP_ALIAS}` })}`;

/** Post one of the page's buttons (submitName=submitValue, or a secondary action by name). */
function press(client: APIRequestContext, step: Payload, name: string, options: { maxRedirects?: number } = {}) {
  const action = (step.secondaryActions as Array<{ name: string; value: string }> | undefined)?.find((candidate) => candidate.name === name);
  const button = name === step.form.submitName ? { [name]: step.form.submitValue } : { [action!.name]: action!.value };
  return client.post(step.actionUrl, { form: { ...contractFormData(step, {}), ...button }, ...options });
}

test.describe("Link identity provider action (JSON client)", () => {
  test("renders the page for the provider, with continue and cancel-aia", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      const user = await createTestUser();
      cleanups.push(user.remove);
      const client = await jsonClient();
      cleanups.push(() => client.dispose());
      await signIn(client, user);

      const link = await page(client.get(linkAction));
      expect(link.page).toBe("link-idp-action");
      expect(link.template).toBe("link-idp-action.ftl");
      expect(link.handoff).toBe("spa");
      expect(link.identityProvider).toEqual({ alias: IDP_ALIAS, displayName: "Upstream IdP" });
      expect(link.form).toMatchObject({ method: "POST", submitName: "continue", fields: [] });
      expect((link.secondaryActions as Array<{ name: string }>).map((action) => action.name)).toEqual(["cancel-aia"]);
    } finally {
      await runCleanups(cleanups, "the link-idp-action render test");
    }
  });

  test("continue signs in at the provider and links the account", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      const user = await createTestUser();
      cleanups.push(user.remove);
      const upstream = await createUpstreamUser(`link-${Date.now()}@example.com`);
      cleanups.push(upstream.remove);
      const client = await jsonClient();
      cleanups.push(() => client.dispose());
      await signIn(client, user);
      expect(await federatedIdentities(user)).toEqual([]);

      const link = await page(client.get(linkAction));
      expect(link.page).toBe("link-idp-action");

      // Continue goes on to the provider's sign-in. The upstream realm is on the
      // same Keycloak, and it is another realm, so the answer is {"redirect"}.
      const next = await page(press(client, link, "continue"));
      expect(next.redirect, JSON.stringify(next)).toBeTruthy();
      const location = new URL(next.redirect);
      expect(location.origin).toBe(new URL(BASE_URL).origin);
      expect(location.pathname).toBe("/realms/upstream/protocol/openid-connect/auth");
      const signInPage = await client.get(location.toString(), { headers: { Accept: "text/html" } });
      const action = upstreamLoginAction(await signInPage.text());
      const done = await page(client.post(action, { form: { username: upstream.username, password: upstream.password, credentialId: "" } }));

      expect(done.redirect, JSON.stringify(done)).toBeTruthy();
      expect(new URL(done.redirect).searchParams.get("kc_action_status")).toBe("success");
      expect(await federatedIdentities(user)).toEqual([
        { identityProvider: IDP_ALIAS, userId: upstream.id, userName: upstream.username },
      ]);
    } finally {
      await runCleanups(cleanups, "the link-idp-action continue test");
    }
  });

  test("cancel-aia returns to the application and links nothing", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      const user = await createTestUser();
      cleanups.push(user.remove);
      const client = await jsonClient();
      cleanups.push(() => client.dispose());
      await signIn(client, user);

      const link = await page(client.get(linkAction));
      expect(link.page).toBe("link-idp-action");
      const cancelled = await page(press(client, link, "cancel-aia"));
      expect(cancelled.redirect, JSON.stringify(cancelled)).toBeTruthy();
      const back = new URL(cancelled.redirect);
      expect(back.pathname).toBe("/auth/callback");
      expect(back.searchParams.get("kc_action_status")).toBe("cancelled");
      expect(await federatedIdentities(user)).toEqual([]);
    } finally {
      await runCleanups(cleanups, "the link-idp-action cancel test");
    }
  });
});
