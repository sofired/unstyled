import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  authQuery,
  contractFormData,
  createTestUser,
  totpCode,
  type TestUser,
} from "./helpers.js";
import { assertValidLoginPayload, errorTexts } from "./contract.js";

// OTP enrolment and sign-in as a JSON client following the json-login-v1
// contract. The client submits exactly the fields the
// payload describes; nothing here knows Keycloak's template field names.

async function jsonClient(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { Accept: "application/json" },
  });
}

async function signIn(request: APIRequestContext, user: TestUser) {
  const login = await (await request.get(`${AUTH_ENDPOINT}?${authQuery()}`)).json();
  assertValidLoginPayload(login);
  expect(login.page).toBe("login");
  const res = await request.post(login.actionUrl, {
    form: contractFormData(login, { username: user.username, password: user.password }),
  });
  expect(res.headers()["content-type"]).toContain("application/json");
  return res.json();
}

function codeFrom(payload: { redirect?: string }): string | null {
  return payload.redirect ? new URL(payload.redirect).searchParams.get("code") : null;
}

test.describe("OTP (JSON client)", () => {
  test("enrols a TOTP device, then signs in with a one-time code", async () => {
    const user = await createTestUser(["CONFIGURE_TOTP"]);
    const first = await jsonClient();
    const second = await jsonClient();
    try {
      // Enrolment: the CONFIGURE_TOTP required action as an SPA step.
      const setup = await signIn(first, user);
      assertValidLoginPayload(setup);
      expect(setup.page).toBe("otp");
      expect(setup.pageId).toBe("LOGIN_CONFIG_TOTP");
      expect(setup.handoff).toBe("spa");
      const fields = setup.form.fields as Array<{ name: string; type: string; value?: string }>;
      const secret = fields.find((field) => field.name === "totpSecret");
      expect(secret?.type).toBe("hidden");
      expect(secret?.value).toBeTruthy();
      const policy = setup.setup.policy;

      const enrolled = await (
        await first.post(setup.actionUrl, {
          form: contractFormData(setup, { totp: totpCode(secret!.value!, policy), userLabel: "e2e phone" }),
        })
      ).json();
      expect(codeFrom(enrolled), JSON.stringify(enrolled)).toBeTruthy();

      // Sign-in from a fresh client: password, then the OTP challenge. Use the
      // next time step's code so it cannot collide with the enrolment code
      // (Keycloak rejects reused codes; its look-ahead window accepts it).
      const challenge = await signIn(second, user);
      assertValidLoginPayload(challenge);
      expect(challenge.page).toBe("otp");
      expect(challenge.pageId).toBe("LOGIN_TOTP");
      expect(challenge.handoff).toBe("spa");
      const codeField = (challenge.form.fields as Array<{ name: string; autocomplete?: string }>).find(
        (field) => field.autocomplete === "one-time-code",
      );
      expect(codeField?.name).toBe("otp");

      const nextStep = totpCode(secret!.value!, policy, Date.now() + policy.period * 1000);
      const wrongCode = nextStep === "000000" ? "111111" : "000000";
      const wrong = await (
        await second.post(challenge.actionUrl, {
          form: contractFormData(challenge, { [codeField!.name]: wrongCode }),
        })
      ).json();
      expect(wrong.page).toBe("otp");
      // Keycloak reports the error on `totp`; the form's field is `otp`.
      expect(wrong.messages).toEqual([]);
      expect(wrong.fieldErrors).toEqual({ otp: [expect.objectContaining({ key: "invalidTotpMessage" })] });
      expect(JSON.stringify(wrong)).not.toContain(wrongCode);

      const signedIn = await (
        await second.post(wrong.actionUrl, {
          form: contractFormData(wrong, { [codeField!.name]: nextStep }),
        })
      ).json();
      expect(codeFrom(signedIn), JSON.stringify(signedIn)).toBeTruthy();
    } finally {
      await first.dispose();
      await second.dispose();
      await user.remove();
    }
  });

  test("a required action reached by browser navigation resumes in the SPA without being submitted", async () => {
    // A user can land on a required action through a top-level navigation
    // (a redirect after login, an IdP, a reload). The provider then hands the
    // page to the SPA with ?flow=<resume URL>, and the SPA GETs that URL.
    // With session_code and execution in it, Keycloak ran the action on an
    // empty form: TOTP setup came back as "Please specify authenticator
    // code" before the user typed anything.
    const user = await createTestUser(["CONFIGURE_TOTP"]);
    const client = await playwrightRequest.newContext({ baseURL: BASE_URL });
    const navigation = { Accept: "text/html", "Sec-Fetch-Mode": "navigate" };
    try {
      const login = await (
        await client.get(`${AUTH_ENDPOINT}?${authQuery()}`, { headers: { Accept: "application/json" } })
      ).json();
      let res = await client.post(login.actionUrl, {
        form: contractFormData(login, { username: user.username, password: user.password }),
        headers: navigation,
        maxRedirects: 0,
      });
      // Follow Keycloak's redirects as the browser would, until the provider
      // hands the step to the SPA.
      let location = res.headers()["location"];
      for (let hop = 0; hop < 5 && location && !location.includes("/login?flow="); hop++) {
        res = await client.get(location, { headers: navigation, maxRedirects: 0 });
        location = res.headers()["location"];
      }
      expect(res.status(), "the step is handed to the SPA").toBe(303);
      const flow = new URL(location, BASE_URL).searchParams.get("flow")!;
      expect(flow).not.toContain("execution=");

      const step = await (await client.get(flow, { headers: { Accept: "application/json" } })).json();
      assertValidLoginPayload(step);
      expect(step.page).toBe("otp");
      expect(errorTexts(step)).toEqual([]);
      expect(step.fieldErrors).toEqual({});
    } finally {
      await client.dispose();
      await user.remove();
    }
  });

  test("passwordless registration renders the same page, told apart by execution", async () => {
    // Keycloak renders webauthn-register.ftl for both actions.
    const user = await createTestUser(["webauthn-register-passwordless"]);
    const client = await jsonClient();
    try {
      const step = await signIn(client, user);
      assertValidLoginPayload(step);
      expect(step.page).toBe("webauthn-register");
      expect(step.execution).toBe("webauthn-register-passwordless");
      expect(step.webauthn.ceremony).toBe("create");
      expect(step.webauthn.publicKey.authenticatorSelection).toMatchObject({ residentKey: "required" });
    } finally {
      await client.dispose();
      await user.remove();
    }
  });

  test("WebAuthn registration carries the creation options and Keycloak's fields", async () => {
    // The SPA can drive navigator.credentials.create() from the payload
    // alone, so the step is offered to it.
    const user = await createTestUser(["webauthn-register"]);
    const client = await jsonClient();
    try {
      const step = await signIn(client, user);
      assertValidLoginPayload(step);
      expect(step.page).toBe("webauthn-register");
      expect(step.handoff).toBe("spa");
      expect(step).not.toHaveProperty("browserUrl");
      // execution names the required action, so an SPA can word a passkey
      // and a second-factor key differently.
      expect(step.execution).toBe("webauthn-register");

      const { ceremony, publicKey } = step.webauthn;
      expect(ceremony).toBe("create");
      expect(publicKey.challenge).toMatch(/^[A-Za-z0-9_-]{16,}$/);
      expect(publicKey.rp.id).toBe("localhost");
      expect(publicKey.user.name).toBe(user.username);
      expect(publicKey.user.id).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(publicKey.pubKeyCredParams).toContainEqual({ type: "public-key", alg: -7 });
      expect(publicKey.excludeCredentials).toEqual([]);

      const fields = step.form.fields as Array<{ name: string; type: string; value?: string }>;
      expect(fields.map((field) => field.name)).toEqual([
        "clientDataJSON",
        "attestationObject",
        "publicKeyCredentialId",
        "transports",
        "error",
        "authenticatorLabel",
        "logout-sessions",
      ]);
      expect(fields.find((field) => field.name === "authenticatorLabel")?.type).toBe("text");
    } finally {
      await client.dispose();
      await user.remove();
    }
  });

  test("a failed WebAuthn registration reaches webauthn-error, and its retry returns to registration", async () => {
    // The browser reports a cancelled or failed create() through the error
    // field; Keycloak answers with its WebAuthn error page.
    const user = await createTestUser(["webauthn-register"]);
    const client = await jsonClient();
    try {
      const step = await signIn(client, user);
      const failed = await (
        await client.post(step.actionUrl, {
          form: contractFormData(step, { error: "NotAllowedError: The operation was cancelled." }),
        })
      ).json();
      assertValidLoginPayload(failed);
      expect(failed.page).toBe("webauthn-error");
      expect(failed.handoff).toBe("spa");
      expect(errorTexts(failed).length).toBeGreaterThan(0);
      expect((failed.form.fields as Array<{ name: string }>).map((field) => field.name)).toEqual([
        "authenticationExecution",
        "isSetRetry",
      ]);

      const retried = await (await client.post(failed.actionUrl, { form: contractFormData(failed, {}) })).json();
      assertValidLoginPayload(retried);
      expect(retried.page).toBe("webauthn-register");
      expect(retried.webauthn.publicKey.challenge).not.toBe(step.webauthn.publicKey.challenge);
    } finally {
      await client.dispose();
      await user.remove();
    }
  });
});
