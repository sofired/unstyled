import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  authQuery,
  contractFormData,
  createTestUser,
  mailedLink,
  useMailCatcher,
  useRealmVerifyEmail,
  userRepresentation,
  type TestUser,
  useRequiredActionEnabled,
} from "./helpers.js";
import { assertValidLoginPayload, noticeTexts } from "./contract.js";

// The user-profile pages as a JSON client following the contract. The fields
// come from the realm's user-profile configuration: the realm import adds a
// "department" select that is required only when a client requests the
// profile-extra scope, so no other test meets it.

interface ProfileField {
  name: string;
  type: string;
  label: string;
  required: boolean;
  value?: string;
  readOnly?: boolean;
  group?: string;
  options?: Array<{ value: string; label: string }>;
}

async function jsonClient(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
}

async function signIn(client: APIRequestContext, user: TestUser, scope = "openid profile email") {
  const login = await (await client.get(`${AUTH_ENDPOINT}?${authQuery({ scope })}`)).json();
  const step = await (
    await client.post(login.actionUrl, {
      form: contractFormData(login, { username: user.username, password: user.password }),
    })
  ).json();
  assertValidLoginPayload(step);
  return step;
}

function fieldsOf(step: { form: { fields: ProfileField[] } }): Record<string, ProfileField> {
  return Object.fromEntries(step.form.fields.map((field) => [field.name, field]));
}

function callbackCode(payload: { redirect?: string }): string | null {
  return payload.redirect ? new URL(payload.redirect).searchParams.get("code") : null;
}

test.describe("User profile (JSON client)", () => {
  test("update-profile renders the profile's fields and round-trips a validation error", async () => {
    const user = await createTestUser(["UPDATE_PROFILE"]);
    const client = await jsonClient();
    try {
      const step = await signIn(client, user);
      expect(step.page).toBe("update-profile");
      expect(step.pageId).toBe("LOGIN_UPDATE_PROFILE");
      expect(step.handoff).toBe("spa");
      const fields = fieldsOf(step);
      // Email is edited through update-email while that feature is on (a
      // default feature on every supported Keycloak), so Keycloak leaves it
      // out here.
      expect(Object.keys(fields)).toEqual(expect.arrayContaining(["firstName", "lastName"]));
      expect(fields.lastName).toMatchObject({ type: "text", label: "Last name", required: true });
      // The scoped department attribute does not apply without its scope.
      expect(fields.department).toBeUndefined();

      // Keycloak validates on submit and reports the error under the attribute's name.
      const invalid = await (
        await client.post(step.actionUrl, { form: contractFormData(step, { lastName: "" }) })
      ).json();
      assertValidLoginPayload(invalid);
      expect(invalid.page).toBe("update-profile");
      expect(invalid.fieldErrors.lastName?.length).toBeGreaterThan(0);

      const done = await (
        await client.post(invalid.actionUrl, { form: contractFormData(invalid, { lastName: "Updated" }) })
      ).json();
      expect(callbackCode(done), JSON.stringify(done)).toBeTruthy();
      expect((await userRepresentation(user)).lastName).toBe("Updated");
    } finally {
      await client.dispose();
      await user.remove();
    }
  });

  test("a realm's custom required attribute arrives as a select from its configuration", async () => {
    // No required action: Keycloak's verify-profile step asks for the
    // department because the requested scope makes it required.
    const user = await createTestUser();
    const client = await jsonClient();
    try {
      const step = await signIn(client, user, "openid profile email profile-extra");
      expect(step.page).toBe("update-profile");
      expect(step.handoff).toBe("spa");
      const department = fieldsOf(step).department;
      expect(department).toMatchObject({
        type: "select",
        label: "Department",
        required: true,
        group: "user-metadata",
        options: [
          { value: "engineering", label: "Engineering" },
          { value: "operations", label: "Operations" },
        ],
      });
      expect(step.groups).toContainEqual(expect.objectContaining({ name: "user-metadata", displayHeader: "User metadata" }));

      // A value outside the configured options is rejected by Keycloak.
      const invalid = await (
        await client.post(step.actionUrl, { form: contractFormData(step, { department: "marketing" }) })
      ).json();
      expect(invalid.page).toBe("update-profile");
      expect(invalid.fieldErrors.department?.length).toBeGreaterThan(0);

      const done = await (
        await client.post(invalid.actionUrl, { form: contractFormData(invalid, { department: "operations" }) })
      ).json();
      expect(callbackCode(done), JSON.stringify(done)).toBeTruthy();
      expect((await userRepresentation(user)).attributes?.department).toEqual(["operations"]);
    } finally {
      await client.dispose();
      await user.remove();
    }
  });

  test("update-email updates the address when the realm does not verify email", async () => {
    // UPDATE_EMAIL is a supported feature on every supported Keycloak, but a
    // newly imported realm registers its required action disabled.
    const restore = await useRequiredActionEnabled("UPDATE_EMAIL", true);
    try {
      const user = await createTestUser(["UPDATE_EMAIL"]);
      const client = await jsonClient();
      try {
        const step = await signIn(client, user);
        expect(step.page).toBe("update-profile");
        expect(step.pageId).toBe("UPDATE_EMAIL");
        expect(step.handoff).toBe("spa");
        expect(step.form.fields.map((field: ProfileField) => field.name)).toEqual(["email", "logout-sessions"]);

        const email = `new-${user.username}@example.com`;
        const done = await (await client.post(step.actionUrl, { form: contractFormData(step, { email }) })).json();
        expect(callbackCode(done), JSON.stringify(done)).toBeTruthy();
        expect((await userRepresentation(user)).email).toBe(email);
      } finally {
        await client.dispose();
        await user.remove();
      }
    } finally {
      await restore();
    }
  });

  test("update-email with email verification mails a confirmation that applies the new address", async () => {
    // Every piece of shared realm state is changed inside the try, so the
    // finally restores whatever was set even if a later step fails.
    const cleanups: Array<() => Promise<void>> = [];
    try {
      cleanups.push(await useRequiredActionEnabled("UPDATE_EMAIL", true));
      cleanups.push(await useMailCatcher());
      cleanups.push(await useRealmVerifyEmail(true));
      const user = await createTestUser(["UPDATE_EMAIL"]);
      cleanups.push(user.remove);
      const client = await jsonClient();
      cleanups.push(() => client.dispose());

      const step = await signIn(client, user);
      expect(step.pageId).toBe("UPDATE_EMAIL");
      const email = `confirmed-${user.username}@example.com`;
      const sent = await (await client.post(step.actionUrl, { form: contractFormData(step, { email }) })).json();
      assertValidLoginPayload(sent);
      // Keycloak's info page, by template (createForm("info.ftl")): the
      // confirmation went to the new address.
      expect(sent.page).toBe("info");
      expect(sent.template).toBe("info.ftl");
      expect(sent.handoff).toBe("spa");
      expect(noticeTexts(sent).join(" ")).toContain(email);
      expect((await userRepresentation(user)).email).not.toBe(email);

      // Following the mailed link applies the change. A JSON client's fetch
      // reaches Keycloak with it (a browser navigation would be handed to the
      // login UI first); Keycloak confirms on an info page.
      const link = await mailedLink(email);
      const confirmed = await client.get(link);
      expect(confirmed.status()).toBe(200);
      const info = await confirmed.json();
      assertValidLoginPayload(info);
      expect(info.page).toBe("info");
      expect((await userRepresentation(user)).email).toBe(email);
    } finally {
      // Last in, first out; every restore runs, and all failures are reported.
      const errors: unknown[] = [];
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "Cleaning up after the update-email test failed");
    }
  });

});
