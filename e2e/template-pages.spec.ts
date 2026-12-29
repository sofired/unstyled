import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  authQuery,
  contractFormData,
  OTP_DEVICE_SECRET,
  createTestUser,
  credentialsOf,
  grantDeleteAccountRole,
  runCleanups,
  totpCode,
  useRequiredActionEnabled,
  userExists,
  type TestUser,
} from "./helpers.js";
import { assertValidLoginPayload, noticeTexts } from "./contract.js";

// Pages Keycloak renders by template (createForm): Terms and
// Conditions, and the application-initiated delete_credential and
// delete_account actions, as a JSON client.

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

/** Submit a page's main button (submitName=submitValue, when it has one). */
function submit(client: APIRequestContext, step: Payload): Promise<Payload> {
  const button = step.form.submitName ? { [step.form.submitName]: step.form.submitValue } : {};
  return page(client.post(step.actionUrl, { form: { ...contractFormData(step, {}), ...button } }));
}

/** Submit a page's secondary action by name. */
function secondary(client: APIRequestContext, step: Payload, name: string): Promise<Payload> {
  const action = (step.secondaryActions as Array<{ name: string; value: string }>).find((candidate) => candidate.name === name)!;
  return page(client.post(step.actionUrl, { form: { ...contractFormData(step, {}), [action.name]: action.value } }));
}

/** Sign in (with the OTP device the user has) so an application-initiated action can follow. */
async function signIn(client: APIRequestContext, user: TestUser): Promise<void> {
  const login = await page(client.get(`${AUTH_ENDPOINT}?${authQuery()}`));
  let step = await page(client.post(login.actionUrl, { form: contractFormData(login, { username: user.username, password: user.password }) }));
  if (step.page === "otp") {
    step = await page(client.post(step.actionUrl, { form: contractFormData(step, { otp: totpCode(OTP_DEVICE_SECRET) }) }));
  }
  expect(step.redirect, JSON.stringify(step)).toBeTruthy();
}

/** Keycloak may ask the user to sign in again before an irreversible action; do so if it does. */
async function reauthenticated(client: APIRequestContext, user: TestUser, step: Payload): Promise<Payload> {
  if (step.page !== "login") return step;
  return page(client.post(step.actionUrl, { form: contractFormData(step, { username: user.username, password: user.password }) }));
}

function callback(step: Payload): URLSearchParams {
  expect(step.redirect, JSON.stringify(step)).toBeTruthy();
  return new URL(step.redirect).searchParams;
}


test.describe("Template pages (JSON client)", () => {
  for (const decision of ["accept", "decline"] as const) {
    test(`Terms and Conditions: ${decision}`, async () => {
      const cleanups: Array<() => Promise<unknown>> = [];
      try {
        // The realm ships the required action disabled, so the test turns it on.
        cleanups.push(await useRequiredActionEnabled("TERMS_AND_CONDITIONS", true));
        const user = await createTestUser(["TERMS_AND_CONDITIONS"]);
        cleanups.push(user.remove);
        const client = await jsonClient();
        cleanups.push(() => client.dispose());

        const login = await page(client.get(`${AUTH_ENDPOINT}?${authQuery()}`));
        const terms = await page(
          client.post(login.actionUrl, { form: contractFormData(login, { username: user.username, password: user.password }) }),
        );
        expect(terms.page).toBe("terms");
        expect(terms.template).toBe("terms.ftl");
        expect(terms.handoff).toBe("spa");
        expect(terms.terms.title).toBe("Terms and Conditions");
        expect(terms.form).toMatchObject({ submitName: "accept", submitLabel: "Accept", fields: [] });

        if (decision === "accept") {
          expect(callback(await submit(client, terms)).get("code")).toBeTruthy();
        } else {
          // Declining fails the required action: the application gets access_denied.
          expect(callback(await secondary(client, terms, "cancel")).get("error")).toBe("access_denied");
        }
      } finally {
        await runCleanups(cleanups, "a template-page test");
      }
    });
  }

  test("delete_credential deletes the named credential, or is cancelled", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      const user = await createTestUser([], { otpDevices: [{ label: "phone", secret: OTP_DEVICE_SECRET }] });
      cleanups.push(user.remove);
      const client = await jsonClient();
      cleanups.push(() => client.dispose());
      await signIn(client, user);
      const [device] = await credentialsOf(user, "otp");
      const action = `${AUTH_ENDPOINT}?${authQuery({ kc_action: `delete_credential:${device.id}` })}`;

      const cancelled = await page(client.get(action));
      expect(cancelled.page).toBe("delete-credential");
      expect(cancelled.handoff).toBe("spa");
      expect(cancelled.credentialLabel).toBe("phone");
      expect(cancelled.title).toBe("Delete phone");
      expect(callback(await secondary(client, cancelled, "cancel-aia")).get("kc_action_status")).toBe("cancelled");
      expect(await credentialsOf(user, "otp")).toHaveLength(1);

      const confirm = await page(client.get(action));
      expect(callback(await submit(client, confirm)).get("kc_action_status")).toBe("success");
      expect(await credentialsOf(user, "otp")).toHaveLength(0);
    } finally {
      await runCleanups(cleanups, "a template-page test");
    }
  });

  test("delete_account deletes the account after confirmation, or is cancelled", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useRequiredActionEnabled("delete_account", true));
      const user = await createTestUser();
      cleanups.push(user.remove);
      await grantDeleteAccountRole(user);
      const client = await jsonClient();
      cleanups.push(() => client.dispose());
      await signIn(client, user);
      const action = `${AUTH_ENDPOINT}?${authQuery({ kc_action: "delete_account" })}`;

      const cancelled = await reauthenticated(client, user, await page(client.get(action)));
      expect(cancelled.page).toBe("delete-account-confirm");
      expect(cancelled.handoff).toBe("spa");
      expect(cancelled.title).toBe("Delete account confirmation");
      expect(callback(await secondary(client, cancelled, "cancel-aia")).get("kc_action_status")).toBe("cancelled");
      expect(await userExists(user)).toBe(true);

      const confirm = await reauthenticated(client, user, await page(client.get(action)));
      const deleted = await submit(client, confirm);
      expect(deleted.page).toBe("info");
      // Keycloak gives this page no header, so its title is its message.
      expect(noticeTexts(deleted)).toEqual(["User deleted successfully"]);
      expect(deleted.title).toBe("User deleted successfully");
      expect(deleted.titleFromMessages).toBe(true);
      expect(await userExists(user)).toBe(false);
    } finally {
      await runCleanups(cleanups, "a template-page test");
    }
  });
});
