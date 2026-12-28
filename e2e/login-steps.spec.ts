import { test, expect, type APIRequestContext } from "@playwright/test";
import {
  BASE_URL,
  CLIENT_ID,
  CLIENT_SECRET,
  AUTH_ENDPOINT,
  TOKEN_ENDPOINT,
  CONSENT_CLIENT_ID,
  RP_CALLBACK,
  authQuery,
  createTestUser,
  type TestUser,
} from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// Multi-step logins as a JSON client sees them: in-scope redirects between
// steps (a pending required action), a step the SPA cannot render and that
// must fall back to Keycloak's page, OAuth consent (accept and decline), and
// response_mode=form_post.

async function startLogin(request: APIRequestContext, query: Record<string, string> = {}) {
  const res = await request.get(`${AUTH_ENDPOINT}?${authQuery(query)}`, { maxRedirects: 0 });
  expect(res.status()).toBe(200);
  const page = await res.json();
  assertValidLoginPayload(page);
  expect(page.page).toBe("login");
  expect(page.handoff).toBe("spa");
  return page;
}

/** Submit credentials, following in-scope redirects the way fetch does. */
async function signIn(request: APIRequestContext, loginPage: { actionUrl: string }, user: TestUser) {
  const res = await request.post(loginPage.actionUrl, {
    form: { username: user.username, password: user.password },
  });
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/json");
  return res.json();
}

test.describe("Multi-step logins (JSON client)", () => {
  test("required action after an in-scope redirect is an SPA step", async ({ request }) => {
    const user = await createTestUser(["UPDATE_PASSWORD"]);
    try {
      const login = await startLogin(request);

      // Keycloak answers the credential POST with a 302 to
      // /login-actions/required-action; following it yields the next step.
      const step = await signIn(request, login, user);
      assertValidLoginPayload(step);
      expect(step.page).toBe("update-password");
      expect(step.handoff).toBe("spa");
      expect(step.form.fields.map((field: { name: string }) => field.name)).toEqual([
        "password-new",
        "password-confirm",
        "logout-sessions",
      ]);

      const done = await request.post(step.actionUrl, {
        form: { "password-new": "Changed-pass-2", "password-confirm": "Changed-pass-2", "logout-sessions": "on" },
      });
      const terminal = await done.json();
      const redirect = new URL(terminal.redirect);
      expect(`${redirect.origin}${redirect.pathname}`).toBe(`${BASE_URL}/auth/callback`);
      expect(redirect.searchParams.get("code")).toBeTruthy();
    } finally {
      await user.remove();
    }
  });

  test("OAuth consent renders as an SPA step and grants on accept", async ({ request }) => {
    const user = await createTestUser();
    try {
      const login = await startLogin(request, { client_id: CONSENT_CLIENT_ID, redirect_uri: RP_CALLBACK });
      const consent = await signIn(request, login, user);
      assertValidLoginPayload(consent);
      expect(consent.page).toBe("oauth-grant");
      expect(consent.handoff).toBe("spa");
      expect(new URL(consent.actionUrl).pathname).toMatch(/\/login-actions\/consent$/);
      expect(consent.scopes.length).toBeGreaterThan(0);
      const code = consent.form.fields.find((field: { name: string }) => field.name === "session_code");
      expect(code.type).toBe("hidden");

      const granted = await request.post(consent.actionUrl, {
        form: { session_code: code.value, [consent.form.submitName]: consent.form.submitValue },
      });
      const redirect = new URL((await granted.json()).redirect);
      expect(`${redirect.origin}${redirect.pathname}`).toBe(RP_CALLBACK);
      const authCode = redirect.searchParams.get("code");
      expect(authCode).toBeTruthy();

      // The code is real: a public client exchanges it without a secret.
      const tokens = await request.post(TOKEN_ENDPOINT, {
        form: { grant_type: "authorization_code", client_id: CONSENT_CLIENT_ID, redirect_uri: RP_CALLBACK, code: authCode! },
      });
      expect(tokens.status()).toBe(200);
    } finally {
      await user.remove();
    }
  });

  test("OAuth consent with a wrong session_code is not granted", async ({ request }) => {
    const user = await createTestUser();
    try {
      const login = await startLogin(request, { client_id: CONSENT_CLIENT_ID, redirect_uri: RP_CALLBACK });
      const consent = await signIn(request, login, user);
      expect(consent.page).toBe("oauth-grant");

      const refused = await request.post(consent.actionUrl, {
        form: { session_code: "wrong-code", [consent.form.submitName]: consent.form.submitValue },
      });
      const expired = await refused.json();
      assertValidLoginPayload(expired);
      expect(expired.page).toBe("expired");

      // Nothing was granted: continuing the login asks for consent again.
      const link = expired.links.find((entry: { type: string }) => entry.type === "continue");
      const again = await (await request.get(link.url)).json();
      assertValidLoginPayload(again);
      expect(again.page).toBe("oauth-grant");
    } finally {
      await user.remove();
    }
  });

  test("declining OAuth consent returns access_denied to the client", async ({ request }) => {
    const user = await createTestUser();
    try {
      const login = await startLogin(request, { client_id: CONSENT_CLIENT_ID, redirect_uri: RP_CALLBACK });
      const consent = await signIn(request, login, user);
      const code = consent.form.fields.find((field: { name: string }) => field.name === "session_code");
      const cancel = consent.secondaryActions.find((action: { name: string }) => action.name === "cancel");

      const declined = await request.post(consent.actionUrl, {
        form: { session_code: code.value, [cancel.name]: cancel.value },
      });
      expect(declined.status()).toBe(200);
      const redirect = new URL((await declined.json()).redirect);
      expect(`${redirect.origin}${redirect.pathname}`).toBe(RP_CALLBACK);
      expect(redirect.searchParams.get("error")).toBe("access_denied");
    } finally {
      await user.remove();
    }
  });

  test("response_mode=form_post completes as a formPost payload", async ({ request }) => {
    const user = await createTestUser();
    try {
      const login = await startLogin(request, {
        redirect_uri: RP_CALLBACK,
        response_mode: "form_post",
        state: "state-&<1",
      });
      const res = await request.post(login.actionUrl, {
        form: { username: user.username, password: user.password },
      });
      expect(res.status()).toBe(200);
      expect(res.headers()["cache-control"]).toContain("no-store");
      const { formPost } = await res.json();
      expect(formPost.url).toBe(RP_CALLBACK);
      // Values come back decoded from Keycloak's HTML attribute escaping.
      expect(formPost.fields.state).toBe("state-&<1");
      expect(formPost.fields.code).toBeTruthy();

      const tokens = await request.post(TOKEN_ENDPOINT, {
        form: {
          grant_type: "authorization_code",
          client_id: CLIENT_ID,
          client_secret: CLIENT_SECRET,
          redirect_uri: RP_CALLBACK,
          code: formPost.fields.code,
        },
      });
      expect(tokens.status()).toBe(200);
    } finally {
      await user.remove();
    }
  });
});
