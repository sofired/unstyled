import { test, expect } from "@playwright/test";
import { authQuery, contractFormData, deleteUserByUsername, userByUsername } from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// Registration starts at the registrations endpoint. Keycloak also accepts
// prompt=create on the authorization endpoint, which oidc-parameters.spec.ts
// and oidc-parameters.browser.spec.ts cover.
const REGISTRATIONS_ENDPOINT = "/realms/test-realm/protocol/openid-connect/registrations";

// Self-registration as a JSON client following the contract.
test.describe("Registration (JSON client)", () => {
  test("registers a new user from the contract and receives an authorization code", async ({ request }) => {
    const username = `reg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      const page = await (await request.get(`${REGISTRATIONS_ENDPOINT}?${authQuery()}`)).json();
      assertValidLoginPayload(page);
      expect(page.page).toBe("register");
      expect(page.handoff).toBe("spa");

      const input: Record<string, string> = {
        firstName: "Reg",
        lastName: "User",
        email: `${username}@example.com`,
        username,
        password: "Register-pass-1",
        "password-confirm": "Register-pass-1",
      };
      // Every field the contract lists is one Keycloak accepts, and every
      // value this user supplies has a field to go in.
      const names = (page.form.fields as Array<{ name: string }>).map((field) => field.name);
      expect(names.sort()).toEqual(Object.keys(input).sort());

      // A mismatched confirmation is rejected with a field error.
      const mismatch = await (
        await request.post(page.actionUrl, {
          form: contractFormData(page, { ...input, "password-confirm": "Different-pass-1" }),
        })
      ).json();
      expect(mismatch.page).toBe("register");
      expect(Object.keys(mismatch.fieldErrors)).toContain("password-confirm");

      const done = await (
        await request.post(mismatch.actionUrl, { form: contractFormData(mismatch, input) })
      ).json();
      expect(new URL(done.redirect).searchParams.get("code"), JSON.stringify(done)).toBeTruthy();
    } finally {
      await deleteUserByUsername(username);
    }
  });

  test("renders the realm's user profile, including an attribute required at registration", async ({ request }) => {
    // The department select applies only with the profile-extra scope; the
    // register form must come from the realm's configuration, not a fixed list.
    const username = `reg-dept-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      const page = await (
        await request.get(`${REGISTRATIONS_ENDPOINT}?${authQuery({ scope: "openid profile email profile-extra" })}`)
      ).json();
      assertValidLoginPayload(page);
      expect(page.handoff).toBe("spa");
      const fields = page.form.fields as Array<{ name: string; type: string; required: boolean; options?: unknown[] }>;
      // As register.ftl: the password fields follow the username.
      expect(fields.map((field) => field.name)).toEqual([
        "username",
        "password",
        "password-confirm",
        "email",
        "firstName",
        "lastName",
        "department",
      ]);
      expect(fields.find((field) => field.name === "department")).toMatchObject({ type: "select", required: true });

      const input: Record<string, string> = {
        username,
        password: "Register-pass-1",
        "password-confirm": "Register-pass-1",
        email: `${username}@example.com`,
        firstName: "Dept",
        lastName: "User",
      };
      const missing = await (await request.post(page.actionUrl, { form: contractFormData(page, input) })).json();
      expect(missing.page).toBe("register");
      expect(Object.keys(missing.fieldErrors)).toContain("department");

      const done = await (
        await request.post(missing.actionUrl, { form: contractFormData(missing, { ...input, department: "engineering" }) })
      ).json();
      expect(new URL(done.redirect).searchParams.get("code"), JSON.stringify(done)).toBeTruthy();

      expect((await userByUsername(username)).attributes?.department).toEqual(["engineering"]);
    } finally {
      await deleteUserByUsername(username);
    }
  });
});
