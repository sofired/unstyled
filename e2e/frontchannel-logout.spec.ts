import { test, expect, request as playwrightRequest } from "@playwright/test";
import { BASE_URL, AUTH_ENDPOINT, authQuery, contractFormData, createTestUser } from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// Front-channel logout: ending the SSO session logs out every client with a
// front-channel logout URL, each loaded by the browser. frontchannel-app's
// URL is the relying-party fixture, which records each sid it is sent.

const APP = { client_id: "frontchannel-app", redirect_uri: "http://localhost:4001/callback" };
const LOGOUT_PATH =
  "/realms/test-realm/protocol/openid-connect/logout?" +
  new URLSearchParams({ client_id: APP.client_id, post_logout_redirect_uri: APP.redirect_uri }).toString();

type Payload = Record<string, any>;

async function page(response: Promise<{ json(): Promise<unknown> }>): Promise<Payload> {
  const payload = await (await response).json();
  if (!(payload && typeof payload === "object" && "redirect" in payload)) assertValidLoginPayload(payload);
  return payload as Payload;
}

test.describe("Front-channel logout (JSON client)", () => {
  test("logging out lists each client's front-channel URL and the post-logout redirect", async () => {
    const user = await createTestUser();
    const client = await playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
    try {
      const login = await page(client.get(`${AUTH_ENDPOINT}?${authQuery(APP)}`));
      const signedIn = await page(
        client.post(login.actionUrl, { form: contractFormData(login, { username: user.username, password: user.password }) }),
      );
      const sid = new URL(signedIn.redirect).searchParams.get("session_state");
      expect(sid).toBeTruthy();

      const confirm = await page(client.get(LOGOUT_PATH));
      expect(confirm.page).toBe("logout-confirm");
      const result = await page(
        client.post(confirm.actionUrl, {
          form: { ...contractFormData(confirm, {}), [confirm.form.submitName]: confirm.form.submitValue },
        }),
      );
      expect(result.page).toBe("frontchannel-logout");
      expect(result.handoff).toBe("spa");
      expect(result.frontChannelLogout).toHaveLength(1);
      const logoutUrl = new URL(result.frontChannelLogout[0].url);
      expect(`${logoutUrl.origin}${logoutUrl.pathname}`).toBe("http://localhost:4001/frontchannel-logout");
      expect(logoutUrl.searchParams.get("sid")).toBe(sid);
      expect(result.links).toEqual([{ type: "back-to-application", url: APP.redirect_uri, label: "Continue", labelKey: "doContinue" }]);

      // The SSO session is gone.
      expect((await page(client.get(`${AUTH_ENDPOINT}?${authQuery(APP)}`))).page).toBe("login");
    } finally {
      await client.dispose();
      await user.remove();
    }
  });
});
