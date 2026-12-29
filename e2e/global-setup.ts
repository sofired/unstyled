import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AdminUse } from "./admin-api.js";
import {
  AUTH_ENDPOINT,
  REALM,
  admin,
  alignUpstreamWithEdge,
  authQuery,
  type RealmWithMediation,
} from "./helpers.js";

const BASE_URL = process.env.BASE_URL || "http://localhost:3000";
const KEYCLOAK_URL = process.env.KEYCLOAK_URL || "http://localhost:8080";
const KEYCLOAK_DISCOVERY_URL =
  process.env.KEYCLOAK_DISCOVERY_URL ||
  `${KEYCLOAK_URL}/realms/test-realm/.well-known/openid-configuration`;
const TIMEOUT_MS = 120_000;
const POLL_MS = 2_000;

async function waitForService(url: string, name: string) {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        console.log(`  ✓ ${name} ready`);
        return;
      }
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  throw new Error(`${name} at ${url} did not become ready within ${TIMEOUT_MS / 1000}s`);
}

/**
 * A Keycloak without the login-json provider serves its stock HTML login page,
 * and the suite then fails test by test in ways that look like contract bugs.
 * Say so once, up front: the first login payload must be JSON with `handoff`.
 */
async function assertProviderInstalled() {
  const url = `${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`;
  const hint =
    "The login-json provider does not look installed in Keycloak. Compose builds it into the " +
    "image (see the Compose commands in docs/development/testing.md); if Keycloak runs elsewhere, put the provider JAR in its " +
    "providers/ directory and rebuild (kc.sh build, or a start-dev restart).";
  const res = await fetch(url, { redirect: "manual", headers: { Accept: "application/json" } });
  const type = res.headers.get("content-type") ?? "";
  const text = await res.text();
  let body: unknown;
  try {
    body = type.includes("application/json") ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (typeof body !== "object" || body === null || !("handoff" in body)) {
    throw new Error(
      `The first login response from ${url} (HTTP ${res.status}, ${type || "no content type"}) is not a ` +
        `JSON login page with a "handoff" field (body starts: ${text.slice(0, 200).replace(/\s+/g, " ")}). ${hint}`,
    );
  }
  console.log("  ✓ login-json provider installed");
}

const RP_HEALTH_URL = "http://localhost:4001/health";
const RP_SERVICE = "unstyled-e2e-relying-party";

/**
 * Port 4001 must be this suite's own relying-party fixture. Playwright starts
 * it before this runs and, unless UNSTYLED_E2E_REUSE_RP=1, refuses to start
 * when the port already answers. This check covers what remains: a reused
 * fixture that is something else, or a different server that answered.
 */
async function assertRelyingPartyFixture() {
  const hint =
    "Stop whatever uses port 4001 (a leftover run, or another run on the same machine). To reuse a " +
    "relying-party fixture you started yourself, set UNSTYLED_E2E_REUSE_RP=1.";
  let body: { service?: string } | undefined;
  try {
    const res = await fetch(RP_HEALTH_URL, { signal: AbortSignal.timeout(5_000) });
    body = res.ok ? ((await res.json()) as { service?: string }) : undefined;
  } catch {
    body = undefined;
  }
  if (body?.service !== RP_SERVICE) {
    throw new Error(`${RP_HEALTH_URL} is not answering as the e2e relying-party fixture. ${hint}`);
  }
  console.log("  ✓ relying-party fixture on port 4001");
}

/**
 * Put test-realm back to the settings the suite starts from. Helpers change
 * these for one test and restore them in a cleanup, but a killed run skips the
 * cleanup and leaves the realm changed for the next run, which then fails far
 * from the cause. Writing the baseline each run is simpler than detecting
 * drift, and idempotent. What it covers, and why:
 *  - verifyEmail off: a leftover "on" sends every new user to the email step.
 *  - smtpServer empty: useMailCatcher points it at Mailpit.
 *  - passkeys off, mediation unset: useRealmPasskeys changes the username form.
 *  - loginTheme unstyled: the label-keys spec switches to Keycloak's, and a leftover one answers every fetch with HTML.
 *  - unstyled.pageFallback unset: useRealmPageFallback changes what an error page returns.
 *  - unstyled.loginUiUrl unset: the guarantees spec points it elsewhere, and a leftover value sends every hand-off there.
 *  - VERIFY_EMAIL has no config: the cooldown override from the result-page specs.
 *  - TERMS_AND_CONDITIONS, delete_account, UPDATE_EMAIL disabled: the template-page and
 *    profile specs enable them, and an enabled one adds a step to every login.
 *  - no leftover e2e Reset OTP config: useResetOtpAction refuses to run over one.
 *  - brute-force protection off, at Keycloak's defaults: the failed-login spec locks an account after
 *    one failure, and a leftover setting locks the shared user at its first wrong password.
 *  - internationalization off: the locale spec turns it on, and every other spec reads English.
 *  - no locale attribute in the user profile: the locale spec refuses to run over one, and a required one
 *    fails every profile form that leaves it out.
 *  - no leftover e2e message overrides (texts starting "e2e-"): the locale spec refuses to run over one.
 * A realm attribute a test sets through useRealmPatch belongs in this list too:
 * its restore puts back blank, but a killed run skips it.
 * Settings the suite never changes are left alone.
 */
async function reassertRealmBaseline() {
  const step = <T>(what: string, use: AdminUse<T>) => admin(`Re-asserting the ${REALM} baseline at ${what}`, use);
  // A reset is not an error, but say so: a drifted realm usually means a killed run.
  const drifted = (keys: string[]) => {
    if (keys.length > 0) console.warn(`  ! ${REALM} had drifted (${keys.join(", ")}); reset to baseline`);
  };

  // Keycloak applies the passwordless WebAuthn policy only from a whole realm
  // representation (see useRealmPasskeys), so send the whole one back.
  const realm: RealmWithMediation | undefined = await step("reading the realm", (c) => c.realms.findOne({ realm: REALM }));
  if (!realm) throw new Error(`Realm ${REALM} does not exist`);
  drifted(
    [
      realm.loginTheme !== "unstyled" ? "loginTheme" : "",
      realm.verifyEmail ? "verifyEmail" : "",
      Object.keys(realm.smtpServer ?? {}).length > 0 ? "smtpServer" : "",
      realm.webAuthnPolicyPasswordlessPasskeysEnabled ? "passkeys" : "",
      realm.webAuthnPolicyPasswordlessMediation ? "passkey mediation" : "",
      realm.attributes?.["unstyled.pageFallback"] ? "unstyled.pageFallback" : "",
      realm.attributes?.["unstyled.loginUiUrl"] ? "unstyled.loginUiUrl" : "",
      realm.internationalizationEnabled ? "internationalization" : "",
      realm.bruteForceProtected ? "brute-force protection" : "",
    ].filter(Boolean),
  );
  const baseline: RealmWithMediation = {
    ...realm,
    loginTheme: "unstyled",
    verifyEmail: false,
    smtpServer: {},
    internationalizationEnabled: false,
    bruteForceProtected: false,
    permanentLockout: false,
    failureFactor: 30,
    webAuthnPolicyPasswordlessPasskeysEnabled: false,
    // A newer Keycloak field (26.7+): clear it only where the realm has it,
    // since an older one may reject the key.
    ...("webAuthnPolicyPasswordlessMediation" in realm ? { webAuthnPolicyPasswordlessMediation: null } : {}),
    attributes: { ...realm.attributes, "unstyled.pageFallback": "", "unstyled.loginUiUrl": "" },
  };
  await step("writing the realm settings", (c) => c.realms.update({ realm: REALM }, baseline));

  const config = await step("reading VERIFY_EMAIL", (c) => c.authenticationManagement.getRequiredActionConfig({ alias: "VERIFY_EMAIL" }));
  if (Object.keys(config.config ?? {}).length > 0) {
    drifted(["VERIFY_EMAIL config"]);
    await step("clearing the VERIFY_EMAIL config", (c) => c.authenticationManagement.removeRequiredActionConfig({ alias: "VERIFY_EMAIL" }));
  }

  for (const alias of ["TERMS_AND_CONDITIONS", "delete_account", "UPDATE_EMAIL"]) {
    const action = await step(`reading ${alias}`, (c) => c.authenticationManagement.getRequiredActionForAlias({ alias }));
    if (!action) continue; // not registered on this Keycloak, so nothing to drift
    if (action.enabled) {
      drifted([`${alias} enabled`]);
      await step(`disabling ${alias}`, (c) => c.authenticationManagement.updateRequiredAction({ alias }, { ...action, enabled: false }));
    }
  }

  const executions = await step("reading the reset-credentials flow", (c) => c.authenticationManagement.getExecutions({ flow: "reset credentials" }));
  for (const execution of executions) {
    const configId = execution.authenticationConfig;
    if (execution.providerId !== "reset-otp" || !configId) continue;
    const current = await step("reading the Reset OTP config", (c) => c.authenticationManagement.getConfig({ id: configId }));
    // Only a config the e2e helper made; one that was there before is not ours to remove.
    if (current.alias?.startsWith("e2e-reset-otp-")) {
      drifted(["Reset OTP config"]);
      await step("removing the Reset OTP config", (c) => c.authenticationManagement.delConfig({ id: configId }));
    }
  }
  for (const locale of await step("reading the overridden locales", (c) => c.realms.getRealmSpecificLocales({ realm: REALM }))) {
    const texts = await step(`reading the ${locale} overrides`, (c) => c.realms.getRealmLocalizationTexts({ realm: REALM, selectedLocale: locale }));
    // Only texts the e2e suite stored; any other override is not ours to remove.
    for (const [key, value] of Object.entries(texts)) {
      if (!value.startsWith("e2e-")) continue;
      drifted([`${locale} message ${key}`]);
      await step(`deleting the ${locale} message ${key}`, (c) => c.realms.deleteRealmLocalizationTexts({ realm: REALM, selectedLocale: locale, key }));
    }
  }
  const profile = await step("reading the user profile", (c) => c.users.getProfile({ realm: REALM }));
  const attributes = profile.attributes?.filter(({ name }) => name !== "locale");
  if (attributes?.length !== profile.attributes?.length) {
    drifted(["locale in the user profile"]);
    await step("removing locale from the user profile", (c) => c.users.updateProfile({ ...profile, realm: REALM, attributes }));
  }
  console.log(`  ✓ ${REALM} baseline re-asserted`);
}

/**
 * The fixture SPA loads the client helper from /login/client/, which only
 * `npm run build:login-ui` writes (`npm run test:e2e` runs it first). Without
 * it, or with a build older than the helper's source, the browser specs fail
 * or test stale code, so say so once, up front. The served files prove the
 * edge has them; the timestamps are compared on this machine.
 */
async function assertLoginClientBuilt() {
  const hint =
    "Build it into the fixture with `npm run build:login-ui --workspace @sofired/unstyled-e2e`.";
  for (const name of ["index.js", "checks.js"]) {
    const url = `${BASE_URL}/login/client/${name}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`The fixture SPA's client helper is not served at ${url} (HTTP ${res.status}). ${hint}`);
  }
  const root = fileURLToPath(new URL("..", import.meta.url));
  const built = join(root, "e2e/fixtures/login-ui/client/index.js");
  const sources = [join(root, "packages/client/package.json"), ...listFiles(join(root, "packages/client/src")).filter((file) => !file.endsWith(".test.ts"))];
  const newest = Math.max(...sources.map((file) => statSync(file).mtimeMs));
  if (!existsSync(built) || statSync(built).mtimeMs < newest) {
    throw new Error(`The fixture SPA's client helper is older than packages/client. ${hint}`);
  }
  console.log("  ✓ fixture SPA's client helper built");
}

/**
 * With UNSTYLED_E2E_REACT_LOGIN=1 the edge is the image built from
 * examples/react-login/Dockerfile (compose/docker-compose.react-login.yml), which
 * serves the example at /login. Check that it does, so a stack still on the
 * fixture fails the run instead of testing the wrong page.
 */
async function assertReactExampleServed() {
  const html = await (await fetch(`${BASE_URL}/login`)).text();
  if (!html.includes('<div id="root">')) {
    throw new Error(
      `UNSTYLED_E2E_REACT_LOGIN=1, but ${BASE_URL}/login is not the React example. Start the stack with compose/docker-compose.react-login.yml listed before compose/docker-compose.e2e.yml, and rebuild so the edge is not a stale image: docker compose up -d --build --wait.`,
    );
  }
  console.log("  ✓ React example served at /login");
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

export default async function globalSetup() {
  // Payloads recorded for the full-schema check belong to this run only.
  if (process.env.UNSTYLED_PAYLOAD_DIR) {
    rmSync(process.env.UNSTYLED_PAYLOAD_DIR, { recursive: true, force: true });
  }
  console.log("Waiting for services…");
  await Promise.all([
    waitForService(KEYCLOAK_DISCOVERY_URL, "Keycloak"),
    waitForService(`${BASE_URL}/realms/test-realm/.well-known/openid-configuration`, "Edge"),
  ]);
  await assertRelyingPartyFixture();
  // Before the provider check: a killed run can leave the realm on Keycloak's own theme, which answers with HTML.
  await reassertRealmBaseline();
  await assertProviderInstalled();
  // With the React example served in place of the fixture (UNSTYLED_E2E_REACT_LOGIN=1) there is no fixture helper to check.
  if (process.env.UNSTYLED_E2E_REACT_LOGIN === "1") await assertReactExampleServed();
  else await assertLoginClientBuilt();
  // Brokered logins send the browser to the upstream realm through the edge.
  await alignUpstreamWithEdge();
  console.log("All services ready — running tests\n");
}
