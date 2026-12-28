import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { BASE_URL, AUTH_ENDPOINT, authQuery, contractFormData, createTestUser, totpCode, type TestUser } from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// Recovery codes (a default feature in every supported Keycloak) and
// choosing between second factors, as a JSON client. The
// second-factor-app client signs in with a password, then asks users who have
// an OTP device or recovery codes for one of them.

const CLIENT = "second-factor-app";

// Contract payloads, read loosely; the schema check validates their shape.
interface Field {
  name: string;
  type: string;
  value?: string;
  required?: boolean;
  checked?: boolean;
  options?: Array<{ value: string; label: string }>;
}
interface Payload {
  page: string;
  handoff?: string;
  actionUrl: string;
  redirect?: string;
  form: { fields: Field[] };
  setup?: { policy: Record<string, unknown> };
  recoveryCodes?: string[];
  remainingCodeCount?: number;
  showTryAnotherWayLink?: boolean;
  secondaryActions?: Array<{ name: string; value: string }>;
  options?: Array<{ executionId: string; label: string }>;
}

async function jsonClient(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
}

async function post(client: APIRequestContext, page: Payload, input: Record<string, string>): Promise<Payload> {
  const next = await (await client.post(page.actionUrl, { form: contractFormData(page, input) })).json();
  // The flow's last step answers with the filter's {"redirect"} translation.
  if (!("redirect" in next)) assertValidLoginPayload(next);
  return next as Payload;
}

async function signIn(client: APIRequestContext, user: TestUser): Promise<Payload> {
  const login = await (await client.get(`${AUTH_ENDPOINT}?${authQuery({ client_id: CLIENT })}`)).json();
  return post(client, login, { username: user.username, password: user.password });
}

function field(page: Payload, name: string): Field {
  const found = page.form.fields.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`No ${name} field in ${JSON.stringify(page.form.fields)}`);
  return found;
}

/** Complete recovery-code setup and return the codes Keycloak stored. */
async function setUpRecoveryCodes(client: APIRequestContext, setup: Payload): Promise<{ codes: string[]; next: Payload }> {
  expect(setup.page).toBe("recovery-codes-config");
  expect(setup.handoff).toBe("spa");
  const codes = setup.recoveryCodes ?? [];
  expect(codes.length).toBeGreaterThan(0);
  expect(field(setup, "generatedRecoveryAuthnCodes")).toMatchObject({ type: "hidden", value: codes.join(",") });
  expect(field(setup, "kcRecoveryCodesConfirmationCheck")).toMatchObject({ type: "checkbox", required: true });
  // The user confirms they saved the codes.
  const next = await post(client, setup, { kcRecoveryCodesConfirmationCheck: "on" });
  return { codes, next };
}

function codeFrom(payload: Payload): string | null {
  return payload.redirect ? new URL(payload.redirect).searchParams.get("code") : null;
}

test.describe("Recovery codes and select-authenticator (JSON client)", () => {
  test("sets up recovery codes, then signs in with one", async () => {
    const user = await createTestUser(["CONFIGURE_RECOVERY_AUTHN_CODES"]);
    const first = await jsonClient();
    const second = await jsonClient();
    try {
      const { codes, next } = await setUpRecoveryCodes(first, await signIn(first, user));
      expect(codeFrom(next), JSON.stringify(next)).toBeTruthy();

      // A fresh session: recovery codes are the user's only second factor.
      const challenge = await signIn(second, user);
      expect(challenge.page).toBe("recovery-codes");
      expect(challenge.handoff).toBe("spa");
      const wrong = await post(second, challenge, { recoveryCodeInput: "not-a-code" });
      expect(wrong.page).toBe("recovery-codes");
      const done = await post(second, wrong, { recoveryCodeInput: codes[0] });
      expect(codeFrom(done), JSON.stringify(done)).toBeTruthy();
    } finally {
      await first.dispose();
      await second.dispose();
      await user.remove();
    }
  });

  test("tries another way from the OTP challenge and signs in with a recovery code", async () => {
    const user = await createTestUser(["CONFIGURE_TOTP", "CONFIGURE_RECOVERY_AUTHN_CODES"]);
    const first = await jsonClient();
    const second = await jsonClient();
    try {
      // Enrol both second factors, in whatever order Keycloak asks.
      let step = await signIn(first, user);
      let codes: string[] = [];
      while (!step.redirect) {
        if (step.page === "otp" && step.setup) {
          const secret = field(step, "totpSecret").value!;
          step = await post(first, step, { totp: totpCode(secret, step.setup.policy), userLabel: "e2e phone" });
        } else {
          const result = await setUpRecoveryCodes(first, step);
          codes = result.codes;
          step = result.next;
        }
      }
      expect(codes.length).toBeGreaterThan(0);

      // A fresh session: OTP comes first, and Keycloak offers another way.
      const otp = await signIn(second, user);
      expect(otp.page).toBe("otp");
      expect(otp.showTryAnotherWayLink).toBe(true);
      const another = otp.secondaryActions?.find((action) => action.name === "tryAnotherWay");
      expect(another).toBeTruthy();
      const select = await post(second, otp, { [another!.name]: another!.value });
      expect(select.page).toBe("select-authenticator");
      expect(select.handoff).toBe("spa");
      const choice = field(select, "authenticationExecution");
      expect(choice.options?.length).toBe(2);
      const recovery = choice.options!.find((option) => /recovery/i.test(option.label));
      expect(recovery, JSON.stringify(choice.options)).toBeTruthy();

      const challenge = await post(second, select, { authenticationExecution: recovery!.value });
      expect(challenge.page).toBe("recovery-codes");
      const done = await post(second, challenge, { recoveryCodeInput: codes[0] });
      expect(codeFrom(done), JSON.stringify(done)).toBeTruthy();
    } finally {
      await first.dispose();
      await second.dispose();
      await user.remove();
    }
  });
});
