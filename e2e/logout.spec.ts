import { test, expect } from "@playwright/test";
import { AUTH_ENDPOINT, TEST_USER, authQuery, contractFormData } from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// RP-initiated logout without an id_token_hint shows Keycloak's logout
// confirmation. As a JSON client it must be completable from the contract
// alone.
test.describe("Logout confirmation (JSON client)", () => {
  test("confirms logout through the contract and ends the SSO session", async ({ request }) => {
    const login = await (await request.get(`${AUTH_ENDPOINT}?${authQuery()}`)).json();
    assertValidLoginPayload(login);
    const signedIn = await (
      await request.post(login.actionUrl, {
        form: contractFormData(login, { username: TEST_USER.username, password: TEST_USER.password }),
      })
    ).json();
    expect(new URL(signedIn.redirect).searchParams.get("code")).toBeTruthy();

    // With an SSO session, a new authorization request completes silently.
    const silent = await (await request.get(`${AUTH_ENDPOINT}?${authQuery()}`)).json();
    expect(silent.redirect).toBeTruthy();

    const confirm = await (await request.get("/realms/test-realm/protocol/openid-connect/logout")).json();
    assertValidLoginPayload(confirm);
    expect(confirm.page).toBe("logout-confirm");
    expect(confirm.handoff).toBe("spa");
    expect(confirm.actionUrl).toBeTruthy();

    const form = confirm.form as { submitName?: string; submitValue?: string };
    const data = contractFormData(confirm, form.submitName ? { [form.submitName]: form.submitValue ?? "" } : {});
    const done = await request.post(confirm.actionUrl, { form: data });
    expect(done.status()).toBeLessThan(400);

    // The SSO session is gone: the next authorization request asks to log in.
    const after = await (await request.get(`${AUTH_ENDPOINT}?${authQuery()}`)).json();
    expect(after.page).toBe("login");
  });
});
