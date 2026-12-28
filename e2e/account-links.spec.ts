import { test, expect, request as playwrightRequest } from "@playwright/test";
import { BASE_URL, AUTH_ENDPOINT, authQuery, contractFormData, deleteUserByUsername, useMailCatcher } from "./helpers.js";
import { assertValidLoginPayload, noticeTexts } from "./contract.js";

// The login page's register and reset-credentials links, followed as a JSON
// client: no Keycloak URL is built by hand.

interface Link {
  type: string;
  url: string;
  label: string;
}

function linkOf(page: unknown, type: string): Link {
  const links = (page as { links?: Link[] }).links ?? [];
  const link = links.find((candidate) => candidate.type === type);
  if (!link) throw new Error(`No ${type} link in ${JSON.stringify(links)}`);
  return link;
}

test.describe("Sign-in page links (JSON client)", () => {
  test("registers a new user from the login page's register link", async ({ request }) => {
    const username = `reg-link-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      const login = await (await request.get(`${AUTH_ENDPOINT}?${authQuery()}`)).json();
      assertValidLoginPayload(login);
      const register = linkOf(login, "register");
      expect(register.label).toBe("Register");
      expect(new URL(register.url).origin).toBe(BASE_URL);

      const page = await (await request.get(register.url)).json();
      assertValidLoginPayload(page);
      expect(page.page).toBe("register");
      expect(page.handoff).toBe("spa");

      const done = await (
        await request.post(String(page.actionUrl), {
          form: contractFormData(page, {
            username,
            password: "Register-pass-1",
            "password-confirm": "Register-pass-1",
            email: `${username}@example.com`,
            firstName: "Reg",
            lastName: "Link",
          }),
        })
      ).json();
      // The registration belongs to the sign-in the link came from.
      expect(new URL(done.redirect).searchParams.get("code"), JSON.stringify(done)).toBeTruthy();
    } finally {
      await deleteUserByUsername(username);
    }
  });

  test("asks for a password-reset mail from the login page's reset-credentials link", async () => {
    const restoreSmtp = await useMailCatcher();
    const client = await playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
    try {
      const login = await (await client.get(`${AUTH_ENDPOINT}?${authQuery()}`)).json();
      const reset = linkOf(login, "reset-credentials");
      expect(reset.label).toBe("Forgot Password?");

      const page = await (await client.get(reset.url)).json();
      assertValidLoginPayload(page);
      expect(page.page).toBe("reset-password");
      expect(page.handoff).toBe("spa");
      const sent = await (await client.post(String(page.actionUrl), { form: { username: "nobody-at-all" } })).json();
      expect(noticeTexts(sent)).toContain("You should receive an email shortly with further instructions.");
    } finally {
      await client.dispose();
      await restoreSmtp();
    }
  });
});
