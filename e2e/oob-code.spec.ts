import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { BASE_URL, AUTH_ENDPOINT, TOKEN_ENDPOINT, authQuery, contractFormData, createTestUser } from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// The out-of-band code page: an installed application signs in with the
// redirect URI urn:ietf:wg:oauth:2.0:oob, and Keycloak shows the
// authorization code for the user to copy into it.

const OOB = { client_id: "installed-app", redirect_uri: "urn:ietf:wg:oauth:2.0:oob" };

// Contract payloads, read loosely once the contract check has passed.
type Payload = Record<string, any>;

async function page(response: Promise<{ json(): Promise<unknown> }>): Promise<Payload> {
  const payload = await (await response).json();
  assertValidLoginPayload(payload);
  return payload as Payload;
}

async function jsonClient(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
}

test.describe("Out-of-band code page (JSON client)", () => {
  test("shows the authorization code, which the application exchanges for tokens", async () => {
    const user = await createTestUser();
    const client = await jsonClient();
    try {
      const login = await page(client.get(`${AUTH_ENDPOINT}?${authQuery(OOB)}`));
      const result = await page(
        client.post(login.actionUrl, { form: contractFormData(login, { username: user.username, password: user.password }) }),
      );
      expect(result.page).toBe("code");
      expect(result.pageId).toBe("CODE");
      expect(result.handoff).toBe("spa");
      expect(result.code.success).toBe(true);
      expect(result.links).toEqual([]);

      // The user pastes the code into the application, which redeems it.
      const res = await fetch(`${BASE_URL}${TOKEN_ENDPOINT}`, {
        method: "POST",
        body: new URLSearchParams({ grant_type: "authorization_code", code: result.code.code, ...OOB }),
      });
      const tokens = (await res.json()) as Record<string, unknown>;
      expect(res.status, JSON.stringify(tokens)).toBe(200);
      expect(tokens.access_token).toBeTruthy();
    } finally {
      await client.dispose();
      await user.remove();
    }
  });

  test("shows Keycloak's error instead of a code", async () => {
    const client = await jsonClient();
    try {
      const result = await page(client.get(`${AUTH_ENDPOINT}?${authQuery({ ...OOB, scope: "openid not-a-scope" })}`));
      expect(result.page).toBe("code");
      expect(result.code).toEqual({ success: false, error: "invalid_scope" });
      expect(result.links).toEqual([]);
    } finally {
      await client.dispose();
    }
  });
});
