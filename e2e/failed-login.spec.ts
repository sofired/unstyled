import { test, expect, type APIRequestContext } from "@playwright/test";
import {
  AUTH_ENDPOINT,
  OTP_DEVICE_SECRET,
  admin,
  authQuery,
  contractFormData,
  createTestUser,
  runCleanups,
  totpCode,
  useRealmPatch,
  type TestUser,
} from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// Keycloak's own pages answer an unknown username, a wrong password and a
// locked account alike, so a caller can't tell which accounts exist. The
// messages behind them differ in key and field, which the payload must not show.

const WRONG_PASSWORD = { password: [{ text: "Invalid username or password.", key: "invalidUserMessage" }] };
const WRONG_CODE = { otp: [{ text: "Invalid authenticator code.", key: "invalidTotpMessage" }] };

const cleanups: Array<() => Promise<unknown>> = [];
test.afterEach(() => runCleanups(cleanups.splice(0), "a failed login test"));

async function testUser(options: Parameters<typeof createTestUser>[1] = {}): Promise<TestUser> {
  const user = await createTestUser([], options);
  cleanups.push(user.remove);
  return user;
}

/** Have the realm lock an account after one failed attempt. */
async function lockAfterOneFailure(permanentLockout: boolean): Promise<void> {
  cleanups.push(await useRealmPatch({ settings: { bruteForceProtected: true, permanentLockout, failureFactor: 1 } }));
}

/** Keycloak counts a failure after it has answered the request. */
const waitUntilLocked = (user: TestUser) =>
  expect
    .poll(async () => (await admin(`Reading the lockout of ${user.username}`, (c) => c.attackDetection.findOne({ id: user.id })))?.disabled)
    .toBe(true);

/** Submit a page and return the answer. */
async function submit(request: APIRequestContext, page: Record<string, any>, values: Record<string, string>): Promise<Record<string, any>> {
  const res = await request.post(page.actionUrl, { form: contractFormData(page, values) });
  expect(res.status()).toBe(200);
  const payload = await res.json();
  assertValidLoginPayload(payload);
  return payload;
}

/** Submit a username and password to a new login page. */
async function signIn(request: APIRequestContext, username: string, password: string): Promise<Record<string, any>> {
  const login = await (await request.get(`${AUTH_ENDPOINT}?${authQuery()}`)).json();
  assertValidLoginPayload(login);
  return submit(request, login, { username, password });
}

/** An answer without what differs between any two logins: the session's own codes and the username typed. */
function comparable(payload: Record<string, any>, username: string): unknown {
  const text = JSON.stringify(payload).replaceAll(username, "<username>");
  return JSON.parse(text, (key, value) => {
    if (typeof value !== "string") return value;
    return key === "accessCode" ? "<code>" : value.replace(/\b(session_code|client_data|tab_id)=[^&#]*/g, "$1=");
  });
}

test.describe("a failed login (JSON client)", () => {
  test("answers an unknown username like a wrong password", async ({ request }) => {
    const user = await testUser();
    const wrong = await signIn(request, user.username, "wrong-password");
    expect(wrong.messages).toEqual([]);
    expect(wrong.fieldErrors).toEqual(WRONG_PASSWORD);

    const nobody = `${user.username}-nobody`;
    const unknown = await signIn(request, nobody, "wrong-password");
    expect(comparable(unknown, nobody)).toEqual(comparable(wrong, user.username));
  });

  for (const [lockout, permanent] of [["temporarily", false], ["permanently", true]] as const) {
    test(`answers a ${lockout} locked account's right password like a wrong one`, async ({ request }) => {
      await lockAfterOneFailure(permanent);
      const user = await testUser();
      const wrong = await signIn(request, user.username, "wrong-password");
      expect(wrong.fieldErrors).toEqual(WRONG_PASSWORD);
      await waitUntilLocked(user);

      const locked = await signIn(request, user.username, user.password);
      expect(comparable(locked, user.username)).toEqual(comparable(wrong, user.username));
    });
  }

  // Temporarily only: a permanent lockout disables the account, and Keycloak then
  // ends a login that is past the password with an error page.
  test("answers a temporarily locked account's right authenticator code like a wrong one", async ({ request }) => {
    await lockAfterOneFailure(false);
    const user = await testUser({ otpDevices: [{ label: "phone", secret: OTP_DEVICE_SECRET }] });
    const challenge = await signIn(request, user.username, user.password);
    expect(challenge.page).toBe("otp");
    const wrong = await submit(request, challenge, { otp: "not-a-code" });
    expect(wrong.fieldErrors).toEqual(WRONG_CODE);
    await waitUntilLocked(user);

    const locked = await submit(request, wrong, { otp: totpCode(OTP_DEVICE_SECRET) });
    expect(comparable(locked, user.username)).toEqual(comparable(wrong, user.username));
  });
});
