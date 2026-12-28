import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  accountConsoleResetLink,
  authQuery,
  contractFormData,
  createTestUser,
  mailedLink,
  useMailCatcher,
  waitForMailCount,
  type TestUser,
  useRequiredActionConfig,
} from "./helpers.js";
import { assertValidLoginPayload, errorTexts, noticeTexts } from "./contract.js";

// Verify-email and Keycloak's result pages (info, error, page-expired) as a
// JSON client: each carries typed links to continue, or none at all when the
// flow is over.

interface Link {
  type: string;
  url: string;
  label: string;
}

async function jsonClient(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
}

/** A payload's links; the schema check has already validated their shape. */
function linksOf(page: unknown): Link[] {
  return (page as { links: Link[] }).links;
}

function linkOf(page: unknown, type: string): Link {
  const link = linksOf(page).find((candidate) => candidate.type === type);
  if (!link) throw new Error(`No ${type} link in ${JSON.stringify(linksOf(page))}`);
  return link;
}

/** Run every cleanup, last in first out, and report all failures. */
async function cleanUp(cleanups: Array<() => Promise<unknown>>): Promise<void> {
  const errors: unknown[] = [];
  for (const cleanup of cleanups.reverse()) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "Cleaning up after a result-page test failed");
}

// The verify-email resend cooldown the tests configure.
const RESEND_COOLDOWN_SECONDS = 2;

test.describe("Verify-email and result pages (JSON client)", () => {
  test("verify-email names the address and resends the mail from its resend link", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useMailCatcher());
      // Keycloak 26.6+ refuses a resend within a cooldown (30 s by default,
      // configurable per realm); a short one keeps the test quick.
      cleanups.push(await useRequiredActionConfig("VERIFY_EMAIL", { emailResendCooldownSeconds: String(RESEND_COOLDOWN_SECONDS) }));
      const user: TestUser = await createTestUser(["VERIFY_EMAIL"], { emailVerified: false });
      cleanups.push(user.remove);
      const client = await jsonClient();
      cleanups.push(() => client.dispose());
      const email = `${user.username}@example.com`;

      const login = await (await client.get(`${AUTH_ENDPOINT}?${authQuery()}`)).json();
      const step = await (
        await client.post(login.actionUrl, { form: contractFormData(login, { username: user.username, password: user.password }) })
      ).json();
      assertValidLoginPayload(step);
      expect(step.page).toBe("verify-email");
      expect(step.handoff).toBe("spa");
      expect(step.email).toBe(email);
      expect(step.instruction).toContain(email);
      const resend = linkOf(step, "resend");
      expect(resend.label).toBe("Click here to re-send the email.");
      await waitForMailCount(email, 1);

      // Keycloak's resend link: a GET of the step's action. Within the
      // cooldown it sends nothing and the page carries Keycloak's error.
      const tooSoon = await (await client.get(resend.url)).json();
      assertValidLoginPayload(tooSoon);
      expect(tooSoon.page).toBe("verify-email");
      expect(errorTexts(tooSoon).join(" ")).toMatch(/wait \d+ seconds before resending/);

      // After it, the same link sends the mail again. The cooldown is
      // Keycloak's own clock, so there is no event to wait for: follow the
      // link until the page stops reporting the cooldown, within a deadline.
      let again = tooSoon;
      await expect(async () => {
        again = await (await client.get(linkOf(again, "resend").url)).json();
        assertValidLoginPayload(again);
        expect(errorTexts(again)).toEqual([]);
      }).toPass({ timeout: (RESEND_COOLDOWN_SECONDS + 10) * 1000, intervals: [250] });
      expect(again.page).toBe("verify-email");
      await waitForMailCount(email, 2);

      // Opened in the same browser, the newest link verifies the address and
      // finishes the sign-in.
      const done = await (await client.get(await mailedLink(email))).json();
      expect(new URL(done.redirect).searchParams.get("code"), JSON.stringify(done)).toBeTruthy();
    } finally {
      await cleanUp(cleanups);
    }
  });

  test("page-expired offers continue and restart links that both lead back into the flow", async () => {
    const user = await createTestUser(["UPDATE_PASSWORD"]);
    const client = await jsonClient();
    try {
      const login = await (await client.get(`${AUTH_ENDPOINT}?${authQuery()}`)).json();
      const credentials = contractFormData(login, { username: user.username, password: user.password });
      const step = await (await client.post(login.actionUrl, { form: credentials })).json();
      expect(step.page).toBe("update-password");

      // The sign-in form again, after the flow moved on: Keycloak's page-expired.
      const expired = await (await client.post(login.actionUrl, { form: credentials })).json();
      assertValidLoginPayload(expired);
      expect(expired.page).toBe("expired");
      expect(expired.handoff).toBe("spa");
      expect(linksOf(expired).map((link) => link.type)).toEqual(["restart", "continue"]);
      // Neither link submits a step on a GET.
      for (const link of linksOf(expired)) {
        expect(new URL(link.url).searchParams.has("session_code"), link.url).toBe(false);
      }
      expect(expired.restartPath).toBe(linkOf(expired, "restart").url);

      const continued = await (await client.get(linkOf(expired, "continue").url)).json();
      expect(continued.page).toBe("update-password");

      const restarted = await (await client.get(linkOf(expired, "restart").url)).json();
      assertValidLoginPayload(restarted);
      expect(restarted.page).toBe("login");
    } finally {
      await client.dispose();
      await user.remove();
    }
  });

  test("a flow of Keycloak's system client ends on an info page with no link (skipLink)", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useMailCatcher());
      const user = await createTestUser();
      cleanups.push(user.remove);
      const link = await accountConsoleResetLink(user);
      // Opened from the mail client: a fresh session.
      const client = await jsonClient();
      cleanups.push(() => client.dispose());

      const step = await (await client.get(link)).json();
      assertValidLoginPayload(step);
      expect(step.page).toBe("update-password");
      const info = await (
        await client.post(String(step.actionUrl), {
          form: contractFormData(step, { "password-new": "Changed-pass-2", "password-confirm": "Changed-pass-2" }),
        })
      ).json();
      assertValidLoginPayload(info);
      expect(info.page).toBe("info");
      expect(info.clientId).toBe("account");
      expect(info.handoff).toBe("spa");
      expect(noticeTexts(info)).toContain("Your account has been updated.");
      // A defined terminal state: the account client has a base URL, but
      // with skipLink there is nowhere to continue to.
      expect(linksOf(info)).toEqual([]);
    } finally {
      await cleanUp(cleanups);
    }
  });

  test("Keycloak answers a rejected link with its bare error, not a contract page", async () => {
    const client = await jsonClient();
    try {
      const res = await client.get("/realms/test-realm/login-actions/action-token?key=not-a-token&client_id=reference-spa");
      expect(res.status()).toBe(400);
      const body = await res.json();
      expect(body).toEqual({ error: "An error occurred, please login again through your application." });
    } finally {
      await client.dispose();
    }
  });
});
