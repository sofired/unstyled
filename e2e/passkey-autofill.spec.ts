import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { BASE_URL, AUTH_ENDPOINT, authQuery, contractFormData, createTestUser, realmHasPasskeyMediation, useRealmPasskeys } from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// A realm that enables passkeys (the WebAuthn passwordless policy's switch)
// has Keycloak offer them on its ordinary sign-in page, through the username
// field's autofill. The contract carries that as the login page's
// passkey block; a password sign-in keeps working alongside it.

async function jsonClient(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
}

async function loginPage(client: APIRequestContext) {
  const login = await (await client.get(`${AUTH_ENDPOINT}?${authQuery()}`)).json();
  assertValidLoginPayload(login);
  expect(login.page).toBe("login");
  return login;
}

function usernameField(login: { form: { fields: Array<{ name: string; autocomplete?: string }> } }) {
  return login.form.fields.find((field) => field.name === "username");
}

test.describe("Passkeys on the sign-in page (JSON client)", () => {
  test("a realm with passkeys enabled offers them in the login payload", async () => {
    let restore: (() => Promise<void>) | undefined;
    let client: APIRequestContext | undefined;
    try {
      restore = await useRealmPasskeys(true);
      client = await jsonClient();
      const login = await loginPage(client);
      expect(usernameField(login)?.autocomplete).toBe("username webauthn");
      expect(login.passkey).toBeDefined();
      expect(login.passkey.mediation).toBe("conditional");
      expect(login.passkey.webauthn.ceremony).toBe("get");
      expect(login.passkey.webauthn.isUserIdentified).toBe(false);
      expect(login.passkey.webauthn.publicKey.challenge).toMatch(/^[A-Za-z0-9_-]{16,}$/);
      // No user yet, so no credentials to narrow the request to.
      expect(login.passkey.webauthn.publicKey.allowCredentials ?? []).toEqual([]);
      expect(login.passkey.form.fields.map((field: { name: string }) => field.name)).toEqual([
        "clientDataJSON",
        "authenticatorData",
        "signature",
        "credentialId",
        "userHandle",
        "error",
      ]);
      // The page's own form is unchanged.
      expect(login.form.fields.map((field: { name: string }) => field.name)).toEqual(["username", "password"]);
    } finally {
      await client?.dispose();
      await restore?.();
    }
  });

  test("a password sign-in on a page that offers passkeys still works", async () => {
    const user = await createTestUser();
    let restore: (() => Promise<void>) | undefined;
    let client: APIRequestContext | undefined;
    try {
      restore = await useRealmPasskeys(true);
      client = await jsonClient();
      const login = await loginPage(client);
      expect(login.passkey).toBeDefined();
      const done = await (
        await client.post(login.actionUrl, { form: contractFormData(login, { username: user.username, password: user.password }) })
      ).json();
      expect(new URL(done.redirect).searchParams.get("code"), JSON.stringify(done)).toBeTruthy();
    } finally {
      await client?.dispose();
      await user.remove();
      await restore?.();
    }
  });

  test("a realm's passkey mediation is in the login payload (26.7+)", async () => {
    test.skip(!(await realmHasPasskeyMediation()), "the passkey mediation setting arrived in Keycloak 26.7");
    let restore: (() => Promise<void>) | undefined;
    let client: APIRequestContext | undefined;
    try {
      restore = await useRealmPasskeys(true, "optional");
      client = await jsonClient();
      const login = await loginPage(client);
      expect(login.passkey.mediation).toBe("optional");
    } finally {
      await client?.dispose();
      await restore?.();
    }
  });

  test("without passkeys (Keycloak's default), the login payload has no passkey block", async () => {
    let restore: (() => Promise<void>) | undefined;
    let client: APIRequestContext | undefined;
    try {
      restore = await useRealmPasskeys(false);
      client = await jsonClient();
      const login = await loginPage(client);
      expect(login.passkey).toBeUndefined();
      expect(usernameField(login)?.autocomplete).toBe("username");
    } finally {
      await client?.dispose();
      await restore?.();
    }
  });
});
