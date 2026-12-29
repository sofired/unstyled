import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  IDP_ALIAS,
  authQuery,
  contractFormData,
  createTestUser,
  createUpstreamUser,
  deleteUserByUsername,
  federatedIdentities,
  linkToUpstream,
  mailedLink,
  upstreamLoginAction,
  useMailCatcher,
  useOverrideLinkFlow,
  userByUsername,
  waitForMailCount,
  type TestUser,
} from "./helpers.js";
import { assertValidLoginPayload, errorTexts } from "./contract.js";

// IdP linking: a brokered login through the "upstream" provider whose email
// matches an existing test-realm account. Keycloak's first broker login asks
// whether to link the two (idp-link-confirm), then verifies the existing
// account by mail (idp-link-email) when the realm can send mail, otherwise by
// signing in again. A flow with "Confirm override existing link" asks before
// replacing a link to another upstream account (idp-link-override).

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

/** Start a sign-in, choose the upstream provider and sign in there (Keycloak HTML); return test-realm's next page. */
async function brokeredLogin(client: APIRequestContext, upstream: TestUser, scope?: string): Promise<Payload> {
  const login = await page(client.get(`${AUTH_ENDPOINT}?${authQuery(scope ? { scope } : {})}`));
  const provider = (login.socialProviders as Array<{ alias: string; loginUrl: string }>).find((candidate) => candidate.alias === IDP_ALIAS)!;
  expect(provider, JSON.stringify(login.socialProviders)).toBeTruthy();
  const upstreamPage = await client.get(new URL(provider.loginUrl, BASE_URL).toString(), { headers: { Accept: "text/html" } });
  const action = upstreamLoginAction(await upstreamPage.text());
  return page(client.post(action, { form: { username: upstream.username, password: upstream.password, credentialId: "" } }));
}

/** Post the page's form with its submit button (submitName=submitValue). */
function submit(client: APIRequestContext, step: Payload, input: Record<string, string> = {}): Promise<Payload> {
  return page(
    client.post(step.actionUrl, { form: { ...contractFormData(step, input), [step.form.submitName]: step.form.submitValue } }),
  );
}

function expectSignedIn(step: Payload): void {
  expect(step.redirect, JSON.stringify(step)).toBeTruthy();
  expect(new URL(step.redirect).searchParams.get("code")).toBeTruthy();
}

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

/** A test-realm user and an upstream account with the same email. */
async function accounts(cleanups: Array<() => Promise<unknown>>): Promise<{ user: TestUser; upstream: TestUser }> {
  const user = await createTestUser();
  cleanups.push(user.remove);
  const upstream = await createUpstreamUser(`${user.username}@example.com`);
  cleanups.push(upstream.remove);
  return { user, upstream };
}

test.describe("IdP linking (JSON client)", () => {
  test("an existing account is linked after signing in to it again", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      const { user, upstream } = await accounts(cleanups);
      const client = await jsonClient();
      cleanups.push(() => client.dispose());

      const confirm = await brokeredLogin(client, upstream);
      expect(confirm.page).toBe("idp-link-confirm");
      expect(confirm.pageId).toBe("LOGIN_IDP_LINK_CONFIRM");
      expect(confirm.handoff).toBe("spa");
      expect(confirm.identityProvider).toEqual({ alias: IDP_ALIAS, displayName: "Upstream IdP" });
      expect(confirm.title).toBe("Account already exists");
      expect(errorTexts(confirm).join(" ")).toContain(`${user.username}@example.com already exists`);
      expect(confirm.form).toMatchObject({
        method: "POST",
        submitName: "submitAction",
        submitValue: "linkAccount",
        submitLabel: "Add to existing account",
        fields: [],
      });
      expect(confirm.secondaryActions).toEqual([
        { name: "submitAction", type: "submit", label: "Review profile", labelKey: "confirmLinkIdpReviewProfile", value: "updateProfile" },
      ]);

      // The resume URL (the step without session_code and execution)
      // renders the page again rather than submitting it.
      const resumeUrl = new URL(confirm.actionUrl);
      resumeUrl.searchParams.delete("session_code");
      resumeUrl.searchParams.delete("execution");
      const resumed = await page(client.get(resumeUrl.toString()));
      expect(resumed.page).toBe("idp-link-confirm");

      // Without mail, Keycloak verifies the existing account by signing in to it.
      const reauth = await submit(client, resumed);
      expect(reauth.page).toBe("login");
      expect(reauth.handoff).toBe("spa");
      expectSignedIn(await submit(client, reauth, { username: user.username, password: user.password }));
      expect(await federatedIdentities(user)).toEqual([
        { identityProvider: IDP_ALIAS, userId: upstream.id, userName: upstream.username },
      ]);
    } finally {
      await cleanUp(cleanups, "the IdP link confirmation test");
    }
  });

  test("Review profile goes back to the brokered profile", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      const { upstream } = await accounts(cleanups);
      const client = await jsonClient();
      cleanups.push(() => client.dispose());

      const confirm = await brokeredLogin(client, upstream);
      expect(confirm.page).toBe("idp-link-confirm");
      const [review] = confirm.secondaryActions;
      const profile = await page(client.post(confirm.actionUrl, { form: { [review.name]: review.value } }));
      expect(profile.page).toBe("update-profile");
      expect(profile.pageId).toBe("IDP_REVIEW_USER_PROFILE");
      expect(profile.handoff).toBe("spa");
    } finally {
      await cleanUp(cleanups, "the review-profile test");
    }
  });

  test("the existing account is verified by mail: resend, then continue once the link is opened elsewhere", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useMailCatcher());
      const { user, upstream } = await accounts(cleanups);
      const email = `${user.username}@example.com`;
      const client = await jsonClient();
      cleanups.push(() => client.dispose());

      const confirm = await brokeredLogin(client, upstream);
      expect(confirm.page).toBe("idp-link-confirm");
      const sent = await submit(client, confirm);
      expect(sent.page).toBe("idp-link-email");
      expect(sent.pageId).toBe("LOGIN_IDP_LINK_EMAIL");
      expect(sent.handoff).toBe("spa");
      expect(sent.identityProvider).toEqual({ alias: IDP_ALIAS, displayName: "Upstream IdP" });
      expect(sent.title).toBe("Link Upstream IdP");
      expect(sent.instruction).toContain(upstream.username);
      expect(sent.links.map((link: { type: string }) => link.type)).toEqual(["resend", "continue"]);
      const resend = sent.links[0];
      const proceed = sent.links[1];
      expect(new URL(resend.url).searchParams.get("session_code")).toBeTruthy();
      expect(new URL(proceed.url).searchParams.has("session_code")).toBe(false);
      expect(new URL(proceed.url).searchParams.has("execution")).toBe(false);
      await waitForMailCount(email, 1);

      // Resend: a GET of the step's action mails again and shows the page anew.
      const again = await page(client.get(resend.url));
      expect(again.page).toBe("idp-link-email");
      await waitForMailCount(email, 2);

      // Continue before the link is opened: the same page, and no new mail.
      const notYet = await page(client.get(again.links[1].url));
      expect(notYet.page).toBe("idp-link-email");
      await expect(waitForMailCount(email, 3, 1_500)).rejects.toThrow("Expected 3 mails");

      // The link opened in another browser asks to confirm the link there
      // ("proceed"), and confirming it marks this sign-in's step as done...
      const elsewhere = await jsonClient();
      cleanups.push(() => elsewhere.dispose());
      const opened = await page(elsewhere.get(await mailedLink(email)));
      expect(opened.page).toBe("info");
      expect(opened.links.map((link: { type: string }) => link.type)).toEqual(["proceed"]);
      const confirmed = await page(elsewhere.get(opened.links[0].url));
      expect(confirmed.page, JSON.stringify(confirmed)).toBe("info");

      // ...and continue finishes the sign-in here.
      expectSignedIn(await page(client.get(notYet.links[1].url)));
      expect((await federatedIdentities(user)).map((link) => link.userId)).toEqual([upstream.id]);
    } finally {
      await cleanUp(cleanups, "the IdP link email test");
    }
  });

  test("a link to another upstream account is replaced once the user confirms", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useOverrideLinkFlow());
      const { user, upstream } = await accounts(cleanups);
      await linkToUpstream(user, "earlier-upstream-id", "earlier-upstream-account");
      const client = await jsonClient();
      cleanups.push(() => client.dispose());

      const override = await brokeredLogin(client, upstream);
      expect(override.page).toBe("idp-link-override");
      expect(override.pageId).toBe("LOGIN_IDP_LINK_CONFIRM_OVERRIDE");
      expect(override.handoff).toBe("spa");
      expect(override.identityProvider).toEqual({ alias: IDP_ALIAS, displayName: "Upstream IdP" });
      expect(override.title).toBe("Broker link already exists");
      expect(errorTexts(override).join(" ")).toContain("earlier-upstream-account");
      expect(override.form).toMatchObject({ submitName: "submitAction", submitValue: "confirmOverride", fields: [] });
      expect(override.links.map((link: { type: string }) => link.type)).toEqual(["restart"]);
      expect(new URL(override.links[0].url).pathname).toBe("/realms/test-realm/login-actions/restart");

      expectSignedIn(await submit(client, override));
      expect(await federatedIdentities(user)).toEqual([
        { identityProvider: IDP_ALIAS, userId: upstream.id, userName: upstream.username },
      ]);
    } finally {
      await cleanUp(cleanups, "the IdP link override test");
    }
  });
});
test.describe("IdP review (JSON client)", () => {
  test("a first brokered login reviews the profile for what the client requires, with a validation round trip", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      // A new upstream account. The profile-extra scope makes test-realm's
      // department attribute required, and the upstream has none, so the
      // first broker login asks the user to review the profile.
      const upstream = await createUpstreamUser(`review-${Date.now()}@example.com`);
      cleanups.push(upstream.remove);
      cleanups.push(() => deleteUserByUsername(upstream.username));
      const client = await jsonClient();
      cleanups.push(() => client.dispose());

      const review = await brokeredLogin(client, upstream, "openid profile email profile-extra");
      expect(review.page).toBe("update-profile");
      expect(review.pageId).toBe("IDP_REVIEW_USER_PROFILE");
      expect(review.handoff).toBe("spa");
      const fields = Object.fromEntries(
        (review.form.fields as Array<{ name: string; type: string; required: boolean; value?: string }>).map((field) => [field.name, field]),
      );
      // The profile from the upstream, plus the attribute it lacks.
      expect(fields.firstName).toMatchObject({ required: true, value: "Upstream" });
      expect(fields.department).toMatchObject({ type: "select", required: true });
      // As idp-review-user-profile.ftl, no cancel.
      expect(review.secondaryActions).toBeUndefined();

      const invalid = await page(client.post(review.actionUrl, { form: contractFormData(review, {}) }));
      expect(invalid.pageId).toBe("IDP_REVIEW_USER_PROFILE");
      expect(invalid.fieldErrors.department?.length).toBeGreaterThan(0);

      const done = await page(client.post(invalid.actionUrl, { form: contractFormData(invalid, { department: "operations" }) }));
      expectSignedIn(done);
      expect((await userByUsername(upstream.username)).attributes?.department).toEqual(["operations"]);
    } finally {
      await cleanUp(cleanups, "the IdP review test");
    }
  });
});
