import { test, expect, request as playwrightRequest } from "@playwright/test";
import { BASE_URL, AUTH_ENDPOINT, TOKEN_ENDPOINT, CLIENT_ID, CLIENT_SECRET, authQuery, contractFormData, createTestUser, useOrganizations } from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// Organization selection: a user who belongs to two organizations signs in
// with the organization scope and picks one (select-organization.ftl).

type Payload = Record<string, any>;

async function page(response: Promise<{ json(): Promise<unknown> }>): Promise<Payload> {
  const payload = await (await response).json();
  if (!(payload && typeof payload === "object" && "redirect" in payload)) assertValidLoginPayload(payload);
  return payload as Payload;
}

test.describe("Organization selection (JSON client)", () => {
  test("picks one of the user's organizations and signs in to it", async () => {
    const user = await createTestUser();
    const { aliases, restore } = await useOrganizations(user);
    const client = await playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
    try {
      // With organizations on, the realm's login is identity-first.
      let step = await page(client.get(`${AUTH_ENDPOINT}?${authQuery({ scope: "openid organization" })}`));
      step = await page(client.post(step.actionUrl, { form: contractFormData(step, { username: user.username }) }));
      expect(step.page).toBe("select-organization");
      expect(step.template).toBe("select-organization.ftl");
      expect(step.handoff).toBe("spa");
      expect((step.organizations as Array<{ alias: string }>).map((organization) => organization.alias).sort()).toEqual([...aliases].sort());
      const field = step.form.fields[0];
      expect(field).toMatchObject({ name: "kc.org", type: "radio", required: true });

      const chosen = aliases[1];
      for (let i = 0; i < 3 && !step.redirect; i++) {
        const input: Record<string, string> =
          step.page === "select-organization" ? { "kc.org": chosen } : { username: user.username, password: user.password };
        step = await page(client.post(step.actionUrl, { form: contractFormData(step, input) }));
      }
      const code = new URL(step.redirect).searchParams.get("code");
      expect(code, JSON.stringify(step)).toBeTruthy();

      // The token names the organization the user picked.
      const tokens = (await (
        await fetch(`${BASE_URL}${TOKEN_ENDPOINT}`, {
          method: "POST",
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code: code!,
            redirect_uri: `${BASE_URL}/auth/callback`,
            client_id: CLIENT_ID,
            client_secret: CLIENT_SECRET,
          }),
        })
      ).json()) as { access_token: string };
      const claims = JSON.parse(Buffer.from(tokens.access_token.split(".")[1], "base64url").toString());
      expect(claims.organization).toEqual([chosen]);
    } finally {
      // Every cleanup runs, even if an earlier one fails; all failures are reported.
      const errors: unknown[] = [];
      for (const cleanup of [() => client.dispose(), restore, user.remove]) {
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "Cleaning up after the organization test failed");
    }
  });
});
