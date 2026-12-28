import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { request as playwrightRequest, type APIResponse } from "@playwright/test";
import { createAdminSession, createRealmAdminApi, parseKeycloakVersion, type AdminUse } from "./admin-api.js";
import type FederatedIdentityRepresentation from "@keycloak/keycloak-admin-client/lib/defs/federatedIdentityRepresentation.js";
import type RealmRepresentation from "@keycloak/keycloak-admin-client/lib/defs/realmRepresentation.js";
import type UserRepresentation from "@keycloak/keycloak-admin-client/lib/defs/userRepresentation.js";
import { runCleanups } from "./cleanups.js";
import { patchRealm, type RealmAdminApi, type RealmPatch } from "./realm-patch.js";

export { runCleanups } from "./cleanups.js";
export type { RealmPatch } from "./realm-patch.js";
export const BASE_URL = process.env.BASE_URL || "http://localhost:3000";
export const KEYCLOAK_URL = process.env.KEYCLOAK_URL || "http://localhost:8080";
export const REALM = "test-realm";
export const CLIENT_ID = "reference-spa";
export const CLIENT_SECRET = "test-client-secret";
export const TEST_USER = { username: "testuser", password: "testpassword" };

export const AUTH_ENDPOINT = `/realms/${REALM}/protocol/openid-connect/auth`;
export const TOKEN_ENDPOINT = `/realms/${REALM}/protocol/openid-connect/token`;

export function authQuery(overrides: Record<string, string> = {}): string {
  return new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: `${BASE_URL}/auth/callback`,
    response_type: "code",
    scope: "openid profile email",
    ...overrides,
  }).toString();
}

// ── Admin fixtures ──────────────────────────────────────────────────
// Talk to Keycloak directly, on its published port (not through the edge), to
// create per-test users. Required actions and consent are
// one-shot per user, so every test that exercises them gets a fresh user.

export const CONSENT_CLIENT_ID = "consent-app";
export const RP_CALLBACK = "http://localhost:4001/callback";

const session = createAdminSession({
  keycloakUrl: KEYCLOAK_URL,
  realm: REALM,
  username: process.env.KEYCLOAK_ADMIN_USER || "admin",
  password: process.env.KEYCLOAK_ADMIN_PASSWORD || "admin",
});

/**
 * The master admin's access token, as the Admin API client sends it. A spec
 * that sends its own Admin API request through the edge (guarantees.spec.ts)
 * takes it from here.
 */
export const adminToken = (): Promise<string> => session.token();

/**
 * Make one Admin API call with the suite's client (Keycloak's own
 * `@keycloak/keycloak-admin-client`), on the test realm unless the call names
 * another with `realm`: `admin("Reading the realm", (c) => c.realms.findOne({ realm }))`.
 * A failure names the step and what Keycloak answered. The client exists
 * only inside these callbacks (admin-api.ts), so every call gets that error
 * handling, which also drops a token Keycloak answered 401 to.
 */
export const admin = <T>(what: string, use: AdminUse<T>): Promise<T> => session.call(what, use);

/** As `admin`, for a delete: a 404 means already gone, which is what cleanup wants. */
export const adminDelete = (what: string, use: AdminUse<unknown>): Promise<void> => session.callAllowingGone(what, use);

/** A value the client returns as null or undefined for a 404, as an error. */
function found<T>(what: string, value: T | null | undefined): T {
  if (value == null) throw new Error(`${what} failed: not found`);
  return value;
}

/** realm-patch.ts's slice of the Admin API, for one realm. */
export const realmAdminApi = (realm: string = REALM): RealmAdminApi => createRealmAdminApi(session, realm);

export interface TestUser {
  id: string;
  username: string;
  password: string;
  remove: () => Promise<void>;
}

/** A user as the admin API returns it (names, email and attributes). */
export async function userRepresentation(user: TestUser): Promise<UserRepresentation> {
  return found(`Reading user ${user.username}`, await admin(`Reading user ${user.username}`, (c) => c.users.findOne({ id: user.id })));
}

/** A user looked up by exact username, for users created through registration. */
export async function userByUsername(username: string): Promise<UserRepresentation & { id: string }> {
  const users = await admin(`Looking up user ${username}`, (c) => c.users.find({ username, exact: true }));
  if (users.length !== 1) {
    throw new Error(`Expected one user named ${username}, found ${users.length}`);
  }
  return users[0] as UserRepresentation & { id: string };
}

/** A user's stored credentials of one type, with their ids and labels. */
export async function credentialsOf(user: TestUser, type: string): Promise<Array<{ id: string; userLabel: string }>> {
  const credentials = await admin(`Reading credentials of ${user.username}`, (c) => c.users.getCredentials({ id: user.id }));
  return credentials
    .filter((credential) => credential.type === type)
    .map((credential) => ({ id: credential.id!, userLabel: credential.userLabel ?? "" }));
}

/** Give a user the account client's delete-account role, which the delete_account action requires. */
export async function grantDeleteAccountRole(user: TestUser): Promise<void> {
  const [account] = await admin("Looking up the account client", (c) => c.clients.find({ clientId: "account" }));
  const role = found(
    "Reading the delete-account role",
    await admin("Reading the delete-account role", (c) => c.clients.findRole({ id: account.id!, roleName: "delete-account" })),
  );
  await admin(
    "Granting delete-account",
    (c) => c.users.addClientRoleMappings({ id: user.id, clientUniqueId: account.id!, roles: [{ id: role.id!, name: role.name! }] }),
  );
}

/** Whether a user still exists. */
export async function userExists(user: TestUser): Promise<boolean> {
  return (await admin(`Reading user ${user.username}`, (c) => c.users.findOne({ id: user.id }))) != null;
}

/** The secret of the OTP device tests give a user with `createTestUser(..., { otpDevices })`. */
export const OTP_DEVICE_SECRET = "e2e-phone-secret-0001";

/**
 * Turn on organizations in the test realm (which also makes its browser flow
 * identity-first: username, then password), add an `organization` client
 * scope as optional on reference-spa, and make the user a member of two new
 * organizations. Returns their aliases and a function that undoes all of it,
 * last change first.
 */
export async function useOrganizations(user: TestUser): Promise<{ aliases: string[]; restore: () => Promise<void> }> {
  const undo: Array<() => Promise<unknown>> = [];
  const restore = () => runCleanups(undo.splice(0), "the realm's organizations");
  try {
    await admin("Turning on organizations", (c) => c.realms.update({ realm: REALM }, { organizationsEnabled: true }));
    undo.push(() => admin("Turning off organizations", (c) => c.realms.update({ realm: REALM }, { organizationsEnabled: false })));
    const { id: scopeId } = await admin(
      "Creating the organization client scope",
      (c) => c.clientScopes.create({
        name: "organization",
        protocol: "openid-connect",
        attributes: { "include.in.token.scope": "true", "display.on.consent.screen": "true" },
        protocolMappers: [
          {
            name: "organization",
            protocol: "openid-connect",
            protocolMapper: "oidc-organization-membership-mapper",
            config: { "id.token.claim": "true", "access.token.claim": "true", "claim.name": "organization", multivalued: "true" },
          },
        ],
      }),
    );
    undo.push(() => admin("Deleting the organization client scope", (c) => c.clientScopes.del({ id: scopeId })));
    const [client] = await admin(`Looking up ${CLIENT_ID}`, (c) => c.clients.find({ clientId: CLIENT_ID }));
    await admin("Adding the optional client scope", (c) => c.clients.addOptionalClientScope({ id: client.id!, clientScopeId: scopeId }));
    undo.push(() => admin("Removing the optional client scope", (c) => c.clients.delOptionalClientScope({ id: client.id!, clientScopeId: scopeId })));
    const aliases: string[] = [];
    for (const name of ["acme", "globex"]) {
      const alias = `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const { id } = await admin(
        `Creating organization ${alias}`,
        (c) => c.organizations.create({ name: alias, alias, domains: [{ name: `${alias}.example` }] }),
      );
      undo.push(() => admin(`Deleting organization ${alias}`, (c) => c.organizations.delById({ id })));
      await admin(`Adding ${user.username} to ${alias}`, (c) => c.organizations.addMember({ orgId: id, userId: user.id }));
      aliases.push(alias);
    }
    return { aliases, restore };
  } catch (error) {
    // Undo what was set up, but report the setup failure itself; a cleanup
    // failure on top of it is attached rather than allowed to replace it.
    try {
      await restore();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Setting up organizations failed, and so did undoing it");
    }
    throw error;
  }
}

/** The e2e fixtures' custom required action: renders a template the JSON contract has no form for. */
export const CUSTOM_TEMPLATE_ACTION = "unstyled-e2e-custom-action";

/**
 * Register the e2e fixtures' custom required action in the test realm, as an
 * administrator registers a custom provider. Returns a function that removes
 * it again.
 */
export async function useCustomTemplateAction(): Promise<() => Promise<void>> {
  const existing = await admin(`Reading ${CUSTOM_TEMPLATE_ACTION}`, (c) => c.authenticationManagement.getRequiredActionForAlias({ alias: CUSTOM_TEMPLATE_ACTION }));
  if (existing == null) {
    await admin(
      `Registering ${CUSTOM_TEMPLATE_ACTION}`,
      (c) => c.authenticationManagement.registerRequiredAction({ providerId: CUSTOM_TEMPLATE_ACTION, name: "Unstyled e2e custom step" }),
    );
  }
  return () => adminDelete(`Removing ${CUSTOM_TEMPLATE_ACTION}`, (c) => c.authenticationManagement.deleteRequiredAction({ alias: CUSTOM_TEMPLATE_ACTION }));
}

/**
 * Set the test realm's page fallback (the `unstyled.pageFallback` attribute):
 * `none`, `keycloak-html`, `""` for unset, or any other value, which the
 * provider ignores. Returns a function that restores the previous value.
 */
export function useRealmPageFallback(value: string): Promise<() => Promise<void>> {
  return useRealmPatch({ attributes: { "unstyled.pageFallback": value } });
}

/** The labels of a user's stored credentials of one type (for example "webauthn"). */
export async function credentialLabels(user: TestUser, type: string): Promise<string[]> {
  return (await credentialsOf(user, type)).map((credential) => credential.userLabel);
}

/** Create a uniquely named user in the test realm (or options.realm), optionally with required actions. */
export async function createTestUser(
  requiredActions: string[] = [],
  options: { emailVerified?: boolean; otpDevices?: Array<{ label: string; secret: string }>; realm?: string } = {},
): Promise<TestUser> {
  const username = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const password = "Initial-pass-1";
  const realm = options.realm ?? REALM;

  const { id } = await admin(
    "User creation",
    (c) => c.users.create({
      realm,
      username,
      enabled: true,
      email: `${username}@example.com`,
      emailVerified: options.emailVerified ?? true,
      firstName: "E2E",
      lastName: "User",
      requiredActions,
      credentials: [
        { type: "password", value: password, temporary: false },
        // Stored TOTP devices with Keycloak's default policy, as the admin
        // API imports them.
        ...(options.otpDevices ?? []).map((device) => ({
          type: "otp",
          userLabel: device.label,
          secretData: JSON.stringify({ value: device.secret }),
          credentialData: JSON.stringify({ subType: "totp", digits: 6, counter: 0, period: 30, algorithm: "HmacSHA1" }),
        })),
      ],
    }),
  );

  return {
    id,
    username,
    password,
    remove: () => adminDelete(`Deleting test user ${username}`, (c) => c.users.del({ realm, id })),
  };
}

/** Whether Keycloak has marked the user's email address verified. */
export async function isEmailVerified(userId: string): Promise<boolean> {
  const user = found(`Reading user ${userId}`, await admin(`Reading user ${userId}`, (c) => c.users.findOne({ id: userId })));
  return user.emailVerified === true;
}

// Defaults to the port compose/docker-compose.override.yml publishes Mailpit on.
const MAILPIT_URL = process.env.MAILPIT_URL || `http://localhost:${process.env.MAILPIT_HOST_PORT || "8025"}`;

/**
 * Patch a realm (the test realm unless told otherwise) for one test, through
 * the Admin API, and return a function that puts back what the patch changed,
 * whether the test passes or fails. Say what the test needs: realm
 * attributes, settings, or clients and identity providers to add. See
 * realm-patch.ts for what each part restores and for the rule that tests
 * sharing a realm do not run in parallel.
 */
export async function useRealmPatch(patch: RealmPatch, realm: string = REALM): Promise<() => Promise<void>> {
  return patchRealm(realmAdminApi(realm), patch);
}

/**
 * Turn the test realm's "verify email" setting on or off, and return a
 * function that puts the previous setting back and checks it took.
 */
export function useRealmVerifyEmail(enabled: boolean): Promise<() => Promise<void>> {
  return useRealmPatch({ settings: { verifyEmail: enabled } });
}

/**
 * The realm representation with the passwordless policy's mediation setting
 * (Keycloak 26.7+), which the admin client's type does not list yet.
 */
export type RealmWithMediation = RealmRepresentation & { webAuthnPolicyPasswordlessMediation?: string | null };

/**
 * Turn passkeys on or off for the test realm: the WebAuthn passwordless
 * policy's "passkeys" switch, which has Keycloak offer them on its username
 * form. Returns a function that restores the previous value.
 */
export async function useRealmPasskeys(enabled: boolean, mediation?: string): Promise<() => Promise<void>> {
  type Policy = Pick<RealmWithMediation, "webAuthnPolicyPasswordlessPasskeysEnabled" | "webAuthnPolicyPasswordlessMediation">;
  const read = async (): Promise<RealmWithMediation> =>
    found("Reading realm settings", await admin("Reading realm settings", (c) => c.realms.findOne({ realm: REALM })));
  // Keycloak applies the passwordless WebAuthn policy only from a whole realm
  // representation, as the admin console sends it: a partial update leaves
  // the passkeys switch unchanged.
  const write = async (policy: Policy) => {
    const representation = { ...(await read()), ...policy };
    await admin("Setting the passkeys policy", (c) => c.realms.update({ realm: REALM }, representation));
    const after = await read();
    if ((after.webAuthnPolicyPasswordlessPasskeysEnabled ?? false) !== (policy.webAuthnPolicyPasswordlessPasskeysEnabled ?? false)) {
      throw new Error(`Setting passkeys to ${policy.webAuthnPolicyPasswordlessPasskeysEnabled} did not take`);
    }
    // An unset mediation reads as absent; null clears it.
    if ("webAuthnPolicyPasswordlessMediation" in policy &&
      (after.webAuthnPolicyPasswordlessMediation ?? null) !== (policy.webAuthnPolicyPasswordlessMediation ?? null)) {
      throw new Error(`Setting the passkey mediation to ${policy.webAuthnPolicyPasswordlessMediation} did not take`);
    }
  };
  const before = await read();
  const previous: Policy = {
    webAuthnPolicyPasswordlessPasskeysEnabled: before.webAuthnPolicyPasswordlessPasskeysEnabled ?? false,
    // Keycloak 26.7+ only. The realm leaves it out while unset, and a null
    // clears it again.
    ...(mediation ? { webAuthnPolicyPasswordlessMediation: before.webAuthnPolicyPasswordlessMediation ?? null } : {}),
  };
  await write({ webAuthnPolicyPasswordlessPasskeysEnabled: enabled, ...(mediation ? { webAuthnPolicyPasswordlessMediation: mediation } : {}) });
  return () => write(previous);
}

/**
 * Whether this Keycloak has the passwordless policy's mediation setting
 * (26.7+). The realm leaves the field out while it is unset, so ask the
 * server for its version instead.
 */
export async function realmHasPasskeyMediation(): Promise<boolean> {
  const { major, minor } = await keycloakVersion();
  return major > 26 || (major === 26 && minor >= 7);
}

/** The running Keycloak's version, from server info: `{ major, minor }`. */
export async function keycloakVersion(): Promise<{ major: number; minor: number }> {
  const info = await admin("Reading server info", (c) => c.serverInfo.find());
  return parseKeycloakVersion(info.systemInfo?.version);
}

/**
 * Enable or disable one of the test realm's required actions (as the admin
 * console's Required actions tab does). Returns a function that restores the
 * previous state; call it when the test ends.
 */
export async function useRequiredActionEnabled(alias: string, enabled: boolean): Promise<() => Promise<void>> {
  const what = `Reading required action ${alias}`;
  const previous = found(what, await admin(what, (c) => c.authenticationManagement.getRequiredActionForAlias({ alias })));
  const write = (value: boolean) =>
    admin(`Setting required action ${alias} to ${value}`, (c) => c.authenticationManagement.updateRequiredAction({ alias }, { ...previous, enabled: value }));
  await write(enabled);
  return () => write(previous.enabled ?? false);
}

/**
 * Set a realm required action's configuration (for example VERIFY_EMAIL's
 * emailResendCooldownSeconds) for one test; the returned function restores
 * what was there, or clears it when there was none.
 */
export async function useRequiredActionConfig(alias: string, config: Record<string, string>): Promise<() => Promise<void>> {
  const read = await admin(`Reading required action ${alias}'s config`, (c) => c.authenticationManagement.getRequiredActionConfig({ alias }));
  const previous: Record<string, string> = read.config ?? {};
  const write = (value: Record<string, string>) =>
    admin(
      `Setting required action ${alias}'s config`,
      Object.keys(value).length === 0
        ? (c) => c.authenticationManagement.removeRequiredActionConfig({ alias })
        : (c) => c.authenticationManagement.updateRequiredActionConfig({ alias }, { config: value }),
    );
  await write({ ...previous, ...config });
  return () => write(previous);
}

/**
 * Configure the built-in reset-credentials flow's Reset OTP step (its
 * "Action on OTP reset": "Remove none", "Remove one" or "Remove all"). With
 * no configuration Keycloak removes no device, as "Remove none" does.
 * Returns a function that removes the configuration again.
 */
export async function useResetOtpAction(action: "Remove none" | "Remove one" | "Remove all"): Promise<() => Promise<void>> {
  const executions = await admin("Reading the reset-credentials flow", (c) => c.authenticationManagement.getExecutions({ flow: "reset credentials" }));
  const resetOtp = executions.find((execution) => execution.providerId === "reset-otp");
  if (!resetOtp) throw new Error("The reset-credentials flow has no Reset OTP step");
  if (resetOtp.authenticationConfig) throw new Error("Reset OTP is already configured; refusing to overwrite it");
  const { id } = await admin(
    "Configuring Reset OTP",
    (c) => c.authenticationManagement.createConfig({ id: resetOtp.id!, alias: `e2e-reset-otp-${Date.now()}`, config: { action_on_otp_reset_flag: action } }),
  );
  return () => adminDelete("Removing the Reset OTP configuration", (c) => c.authenticationManagement.delConfig({ id: id! }));
}

/**
 * Point a realm's SMTP settings (the test realm's by default) at the dev stack's Mailpit and clear
 * its inbox. Keycloak reaches Mailpit on the internal network; the suite
 * reads mail through Mailpit's published API port. Returns a function that
 * restores the realm's previous SMTP settings; call it when the test ends.
 */
export async function useMailCatcher(realm: string = REALM): Promise<() => Promise<void>> {
  // The Admin API masks the SMTP password, so a patch refuses a realm that
  // has one rather than lose it; the e2e realms have none.
  const restore = await useRealmPatch(
    { settings: { smtpServer: { host: "mailpit", port: "1025", from: "keycloak@example.com" } } },
    realm,
  );

  // From here on the realm points at Mailpit; restore it if anything fails.
  try {
    let cleared: Response;
    try {
      cleared = await fetch(`${MAILPIT_URL}/api/v1/messages`, { method: "DELETE" });
    } catch (error) {
      throw new Error(`Mailpit is not reachable at ${MAILPIT_URL}: ${String(error)}`);
    }
    if (!cleared.ok) {
      throw new Error(`Clearing the Mailpit inbox failed (${cleared.status}): ${await cleared.text()}`);
    }
  } catch (error) {
    // Report the original failure even if restoring also fails.
    try {
      await restore();
    } catch (restoreError) {
      throw new Error(`${String(error)}; restoring SMTP settings also failed: ${String(restoreError)}`, { cause: error });
    }
    throw error;
  }

  return restore;
}

/** Thrown for Mailpit failures worth retrying: network errors and 5xx. */
class TransientMailpitError extends Error {}

/**
 * GET a Mailpit API path as JSON. A 4xx is a real failure and throws a
 * descriptive error; a network error or 5xx throws TransientMailpitError so
 * the caller can retry until its deadline.
 */
async function mailpitJson<T>(path: string, label: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${MAILPIT_URL}${path}`);
  } catch (err) {
    throw new TransientMailpitError(`Mailpit ${label} failed: ${(err as Error).message}`);
  }
  if (res.status >= 500) {
    throw new TransientMailpitError(`Mailpit ${label} returned ${res.status}`);
  }
  if (!res.ok) {
    throw new Error(`Mailpit ${label} returned ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as T;
}

/**
 * The link a Keycloak mail asks the user to open: its action-token URL when
 * there is one, otherwise the first URL. Sentence punctuation that follows a
 * URL in running text is not part of it.
 */
function mailLink(text: string): string | undefined {
  const urls = (text.match(/https?:\/\/[^\s<>"']+/g) ?? []).map((url) => url.replace(/[.,;:!?)\]]+$/, ""));
  return urls.find((url) => url.includes("/login-actions/action-token")) ?? urls[0];
}

/** The link in the newest message to `to` (see mailLink), polling until it arrives. */
export async function mailedLink(to: string, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let lastTransient: Error | undefined;
  while (Date.now() < deadline) {
    try {
      const { messages } = await mailpitJson<{ messages: Array<{ ID: string }> }>(
        `/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`,
        "search",
      );
      if (messages.length > 0) {
        const message = await mailpitJson<{ Text: string }>(`/api/v1/message/${messages[0].ID}`, "message");
        const link = mailLink(message.Text);
        if (link) {
          return link;
        }
      }
    } catch (err) {
      if (!(err instanceof TransientMailpitError)) {
        throw err;
      }
      lastTransient = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `No mail with a link arrived for ${to}` + (lastTransient ? ` (last Mailpit error: ${lastTransient.message})` : ""),
  );
}

/** Wait until `count` messages to `to` have arrived (Mailpit keeps every one). */
export async function waitForMailCount(to: string, count: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let seen = 0;
  while (Date.now() < deadline) {
    try {
      const { messages_count: total } = await mailpitJson<{ messages_count: number }>(
        `/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`,
        "search",
      );
      seen = total;
      if (seen >= count) {
        return;
      }
    } catch (err) {
      if (!(err instanceof TransientMailpitError)) {
        throw err;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Expected ${count} mails to ${to}, saw ${seen}`);
}

/**
 * Ask for a password-reset mail as a user of the realm's account console,
 * through the edge (so the link is at the public origin), and return the
 * mailed link. The account client is Keycloak's system client: when such a
 * flow ends on an info page, Keycloak sets skipLink and shows no link, even
 * though the client has a base URL.
 */
export async function accountConsoleResetLink(user: TestUser): Promise<string> {
  const context = await playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
  try {
    const query = authQuery({ client_id: "account", redirect_uri: `${BASE_URL}/realms/${REALM}/account/`, scope: "openid" });
    const login = await (await context.get(`${AUTH_ENDPOINT}?${query}`)).json();
    const resetLink = (login.links as Array<{ type: string; url: string }>).find(
      (link) => link.type === "reset-credentials",
    );
    if (!resetLink) throw new Error(`No reset-credentials link on the account console's login page: ${JSON.stringify(login)}`);
    const reset = await (await context.get(resetLink.url)).json();
    await context.post(reset.actionUrl, { form: { username: user.username } });
    return await mailedLink(`${user.username}@example.com`);
  } finally {
    await context.dispose();
  }
}

/**
 * Have Keycloak mail a test-realm user an execute-actions link for `actions`,
 * as an admin's "Send email" does, and return the mailed link. Needs
 * useMailCatcher.
 */
export async function executeActionsLink(user: TestUser, actions: string[]): Promise<string> {
  await admin(`Sending ${user.username} the ${actions.join(", ")} mail`, (c) => c.users.executeActionsEmail({ id: user.id, actions }));
  return mailedLink(`${user.username}@example.com`);
}

// The OAuth 2.0 device authorization grant, from the device's side. The
// device-app client has the grant enabled.

const DEVICE_CLIENT_ID = "device-app";
const DEVICE_AUTHORIZATION_ENDPOINT = `/realms/${REALM}/protocol/openid-connect/auth/device`;

interface DeviceAuthorization {
  device_code: string;
  user_code: string;
  verification_uri: string;
  interval: number;
}

/** The device's side: start the grant. */
export async function startDeviceAuthorization(): Promise<DeviceAuthorization> {
  const res = await fetch(`${BASE_URL}${DEVICE_AUTHORIZATION_ENDPOINT}`, {
    method: "POST",
    body: new URLSearchParams({ client_id: DEVICE_CLIENT_ID, scope: "openid" }),
  });
  if (!res.ok) {
    throw new Error(`Device authorization request failed (${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as DeviceAuthorization;
}

/** The device's side: one token request for the device code. */
export async function pollToken(device: DeviceAuthorization): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${BASE_URL}${TOKEN_ENDPOINT}`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
      client_id: DEVICE_CLIENT_ID,
    }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/**
 * The device's side: poll as RFC 8628 asks, waiting `interval` seconds
 * between requests (5 more after a slow_down), until the grant is decided.
 */
export async function pollUntilDecided(
  device: DeviceAuthorization,
  timeoutMs = 30_000,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const deadline = Date.now() + timeoutMs;
  let interval = device.interval;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, interval * 1000));
    const result = await pollToken(device);
    const error = result.body.error;
    if (error === "slow_down") {
      interval += 5;
    } else if (error !== "authorization_pending") {
      return result;
    }
    if (Date.now() > deadline) {
      throw new Error(`The device grant was not decided in time: ${JSON.stringify(result.body)}`);
    }
  }
}

/**
 * RFC 6238 TOTP for the e2e suite. Keycloak keys the HMAC with the UTF-8
 * bytes of the raw secret (the `totpSecret` hidden field), which is what its
 * base32 `secretEncoded` encodes.
 */
export function totpCode(
  secret: string,
  policy: { digits?: number; period?: number; algorithm?: string } = {},
  at: number = Date.now(),
): string {
  const digits = policy.digits ?? 6;
  const period = policy.period ?? 30;
  const hash = { HmacSHA1: "sha1", HmacSHA256: "sha256", HmacSHA512: "sha512" }[policy.algorithm ?? "HmacSHA1"];
  if (!hash) {
    throw new Error(`Unsupported OTP algorithm: ${policy.algorithm}`);
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / period)));
  const mac = createHmac(hash, Buffer.from(secret, "utf8")).update(counter).digest();
  const offset = mac[mac.length - 1] & 0xf;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

interface ContractField {
  name: string;
  type?: string;
  value?: string;
  values?: string[];
  multivalued?: boolean;
  checked?: boolean;
  readOnly?: boolean;
}

/**
 * The form a contract-following client would submit: every field's value as
 * the payload gives it (hidden fields included, checkboxes only when
 * checked, read-only fields left out), then the user's input on top. A
 * multivalued field can carry at most one value here.
 */
export function contractFormData(
  payload: { form?: { fields?: ContractField[] } },
  input: Record<string, string>,
): Record<string, string> {
  const data: Record<string, string> = {};
  for (const field of payload.form?.fields ?? []) {
    if (field.readOnly) {
      // Display only: Keycloak's page renders it disabled, so it is never posted.
      continue;
    }
    if (field.multivalued) {
      // A form here maps each name to one value, so it can carry a single
      // value of a multivalued field but not several; fail rather than drop data.
      const values = field.values ?? [];
      if (values.length > 1) {
        throw new Error(`contractFormData cannot submit the ${values.length} values of multivalued field ${field.name}`);
      }
      if (values.length === 1) data[field.name] = values[0];
      continue;
    }
    if (field.type === "checkbox") {
      if (field.checked) data[field.name] = field.value ?? "on";
    } else if (field.value !== undefined) {
      data[field.name] = field.value;
    }
  }
  return { ...data, ...input };
}

/** Delete a user by username (cleanup for users created through registration). */
export async function deleteUserByUsername(username: string, realm = REALM): Promise<void> {
  const users = await admin(`Looking up test user ${username}`, (c) => c.users.find({ realm, username, exact: true }));
  for (const user of users) {
    await adminDelete(`Deleting test user ${username}`, (c) => c.users.del({ realm, id: user.id! }));
  }
}

// ── Brokered login (identity provider "upstream") ───────────────────
// test-realm brokers to the upstream realm (upstream-realm.json) as an OIDC
// identity provider. The upstream realm is a plain Keycloak realm, so its
// sign-in page is Keycloak's HTML, served through the edge.

const UPSTREAM_REALM = "upstream";
export const IDP_ALIAS = "upstream";

const readUpstreamIdp = async () =>
  found(`Reading the ${IDP_ALIAS} identity provider`, await admin(`Reading the ${IDP_ALIAS} identity provider`, (c) => c.identityProviders.findOne({ alias: IDP_ALIAS })));

/**
 * Point the upstream provider's authorization URL at the edge the suite runs
 * against. The browser follows it, so it must be the public origin, which the
 * realm import cannot know (CI publishes the edge on another port).
 * Idempotent; the global setup runs it once.
 */
export async function alignUpstreamWithEdge(): Promise<void> {
  const idp = await readUpstreamIdp();
  const authorizationUrl = `${BASE_URL}/realms/${UPSTREAM_REALM}/protocol/openid-connect/auth`;
  if (idp.config?.authorizationUrl === authorizationUrl) {
    return;
  }
  await admin(
    `Updating the ${IDP_ALIAS} identity provider`,
    (c) => c.identityProviders.update({ alias: IDP_ALIAS }, { ...idp, config: { ...idp.config, authorizationUrl } }),
  );
}

/** Create a user in the upstream realm with the given email (the account a brokered login signs in with). */
export async function createUpstreamUser(email: string): Promise<TestUser> {
  const username = `up-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const password = "Upstream-pass-1";
  const { id } = await admin(
    "Upstream user creation",
    (c) => c.users.create({
      realm: UPSTREAM_REALM,
      username,
      enabled: true,
      email,
      emailVerified: true,
      firstName: "Upstream",
      lastName: "User",
      credentials: [{ type: "password", value: password, temporary: false }],
    }),
  );
  return {
    id,
    username,
    password,
    remove: () => adminDelete(`Deleting upstream user ${username}`, (c) => c.users.del({ realm: UPSTREAM_REALM, id })),
  };
}

/**
 * The upstream realm's Keycloak HTML sign-in form action, from the page a
 * brokered login lands on. HTML entities in the attribute are decoded.
 */
export function upstreamLoginAction(html: string): string {
  const match = html.match(/<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/);
  if (!match) {
    throw new Error(`No upstream sign-in form in: ${html.slice(0, 300)}`);
  }
  return match[1].replace(/&amp;/g, "&");
}

/** The test-realm user's links to identity providers, as the admin API lists them. */
export function federatedIdentities(user: TestUser): Promise<FederatedIdentityRepresentation[]> {
  return admin(`Reading the identity links of ${user.username}`, (c) => c.users.listFederatedIdentities({ id: user.id }));
}

/** Link a test-realm user to an account at the upstream provider, as an earlier brokered login would have. */
export function linkToUpstream(user: TestUser, upstreamUserId: string, upstreamUserName: string): Promise<void> {
  return admin(
    `Linking ${user.username} to ${IDP_ALIAS}`,
    (c) => c.users.addToFederatedIdentity({
      id: user.id,
      federatedIdentityId: IDP_ALIAS,
      federatedIdentity: { identityProvider: IDP_ALIAS, userId: upstreamUserId, userName: upstreamUserName },
    }),
  );
}

/**
 * Make the upstream provider's first broker login a flow that offers to
 * replace an existing link: detect the account with the same email, ask the
 * user to confirm overriding its link to another upstream account (Keycloak's
 * "Confirm override existing link"), then sign in as that account.
 * Keycloak's default first broker login has no such step. Returns a function
 * that restores the provider's flow and deletes this one.
 */
export async function useOverrideLinkFlow(): Promise<() => Promise<void>> {
  const alias = `e2e override link ${Date.now()}`;

  const idp = await readUpstreamIdp();
  const { id: flowId } = await admin(
    "Creating the first broker login flow",
    (c) => c.authenticationManagement.createFlow({ alias, providerId: "basic-flow", topLevel: true, builtIn: false, description: "e2e: confirm overriding an existing link" }),
  );
  const deleteFlow = () => adminDelete(`Deleting flow ${alias}`, (c) => c.authenticationManagement.deleteFlow({ flowId: flowId! }));

  try {
    for (const provider of ["idp-detect-existing-broker-user", "idp-confirm-override-link", "idp-auto-link"]) {
      await admin(`Adding ${provider}`, (c) => c.authenticationManagement.addExecutionToFlow({ flow: alias, provider }));
    }
    for (const execution of await admin("Reading the executions", (c) => c.authenticationManagement.getExecutions({ flow: alias }))) {
      await admin(`Requiring ${execution.providerId}`, (c) => c.authenticationManagement.updateExecution({ flow: alias }, { ...execution, requirement: "REQUIRED" }));
    }
    await admin(
      "Setting the first broker login flow",
      (c) => c.identityProviders.update({ alias: IDP_ALIAS }, { ...idp, firstBrokerLoginFlowAlias: alias }),
    );
  } catch (error) {
    await deleteFlow();
    throw error;
  }

  return async () => {
    await admin("Restoring the identity provider", (c) => c.identityProviders.update({ alias: IDP_ALIAS }, idp));
    await deleteFlow();
  };
}

// ── Shared by the specs that read what Keycloak logged or compare raw headers ──

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The values of every header line called `name`, one entry per line: a merged header would hide a second Cache-Control. */
export function lines(res: APIResponse, name: string): string[] {
  return res.headersArray().filter((h) => h.name.toLowerCase() === name).map((h) => h.value);
}

/**
 * Keycloak's server log for this stack, through `docker compose logs` (the compose project comes from
 * the environment). It throws, naming the variables to set, when the call fails or the log is empty.
 */
export function keycloakLog(): string {
  const where =
    `Set COMPOSE_PROJECT_NAME and COMPOSE_FILE to the project and files this stack runs under ` +
    `(now COMPOSE_PROJECT_NAME=${process.env.COMPOSE_PROJECT_NAME ?? "(unset)"}, COMPOSE_FILE=${process.env.COMPOSE_FILE ?? "(unset)"}).`;
  let log: string;
  try {
    log = execFileSync("docker", ["compose", "logs", "--no-color", "keycloak"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      timeout: 20_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    throw new Error(`Could not read Keycloak's log with \`docker compose logs keycloak\`. ${where} ${String(error)}`);
  }
  if (log.trim() === "") throw new Error(`Keycloak's log is empty. ${where}`);
  return log;
}

/** Name and attributes of each Set-Cookie line, in order; the values are random and Expires is relative. */
export function cookies(res: APIResponse): string[][] {
  return lines(res, "set-cookie").map((line) => {
    const [pair, ...attributes] = line.split(";").map((part) => part.trim());
    return [pair.split("=")[0], ...attributes.map((a) => a.replace(/^(Expires)=.*/i, "$1"))];
  });
}
