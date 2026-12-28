import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { BASE_URL, contractFormData } from "./helpers.js";
import { assertValidLoginPayload, errorTexts } from "./contract.js";
import {
  X509_AUTH_ENDPOINT,
  X509_USER,
  claimsForCode,
  clientCertHeader,
  x509AuthQuery,
  type TestCertificate,
} from "./x509.js";

// X.509 client-certificate sign-in through the confirmation page.
//
// What of ours this proves: the provider's x509-confirm page (the certificate's
// subject and mapped user, the Continue and Cancel actions, no raw certificate
// bytes), that Continue and Cancel carry the flow on, and that a failure
// message from a challenge-then-attempted step reaches the next step. Whether
// Keycloak accepts a certificate, maps it to a user or trusts its CA is
// Keycloak's, and who may send Client-Cert is the deployer's: see
// docs/architecture/threat-model.md.
//
// The suite stands in for the TLS terminator: the e2e edge forwards a
// Client-Cert header a request sends, so it is what a terminator that verified
// the certificate would send.

type Payload = Record<string, any>;

async function page(response: Promise<{ json(): Promise<unknown> }>): Promise<Payload> {
  const payload = await (await response).json();
  if (!(payload && typeof payload === "object" && "redirect" in payload)) assertValidLoginPayload(payload);
  return payload as Payload;
}

/** A JSON client behind the stand-in terminator that verified `certificate`. */
async function clientBehindTerminator(certificate: TestCertificate): Promise<APIRequestContext> {
  return playwrightRequest.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { Accept: "application/json", "Client-Cert": clientCertHeader(certificate) },
  });
}

function codeOf(step: Payload): string {
  const code = new URL(step.redirect).searchParams.get("code");
  expect(code, JSON.stringify(step)).toBeTruthy();
  return code!;
}

test.describe("X.509 sign-in (JSON client)", () => {
  test("a certificate the trusted hop forwards reaches the confirmation page, and Continue signs the user in", async () => {
    const client = await clientBehindTerminator("x509user");
    try {
      let step = await page(client.get(`${X509_AUTH_ENDPOINT}?${x509AuthQuery()}`));
      expect(step.page).toBe("x509-confirm");
      expect(step.pageId).toBe("X509_CONFIRM");
      expect(step.handoff).toBe("spa");
      expect(step.x509.subjectDN).toContain("CN=x509user");
      expect(step.x509).toMatchObject({ username: X509_USER.username, userEnabled: true });
      expect(errorTexts(step)).toEqual([]);
      // login-x509-info.ftl: no fields; Continue posts `login`, Ignore posts `cancel`.
      expect(step.form.fields).toEqual([]);
      expect(step.form).toMatchObject({ method: "POST", submitName: "login" });
      expect(step.secondaryActions).toEqual([expect.objectContaining({ name: "cancel", type: "submit" })]);
      // Nothing of the certificate's raw bytes is echoed.
      expect(JSON.stringify(step)).not.toContain(clientCertHeader("x509user").slice(1, 40));

      step = await page(client.post(step.actionUrl, { form: { [step.form.submitName]: step.form.submitValue } }));
      const claims = await claimsForCode(codeOf(step));
      expect(claims.preferred_username).toBe(X509_USER.username);
    } finally {
      await client.dispose();
    }
  });

  test("Cancel drops the certificate identity and offers the password form", async () => {
    const client = await clientBehindTerminator("x509user");
    try {
      let step = await page(client.get(`${X509_AUTH_ENDPOINT}?${x509AuthQuery()}`));
      expect(step.page).toBe("x509-confirm");
      const cancel = step.secondaryActions[0];

      step = await page(client.post(step.actionUrl, { form: { [cancel.name]: cancel.value } }));
      expect(step.page).toBe("login");
      expect(step.handoff).toBe("spa");

      step = await page(
        client.post(step.actionUrl, { form: contractFormData(step, { username: X509_USER.username, password: X509_USER.password }) }),
      );
      expect((await claimsForCode(codeOf(step))).preferred_username).toBe(X509_USER.username);
    } finally {
      await client.dispose();
    }
  });

  test("the step after a challenge-then-attempted one has its failure message", async () => {
    // What of ours this proves: the X.509 authenticator answers a failure with its page and then
    // moves on (`challenge` followed by `attempted`), so the SPA never gets that page. Keycloak keeps
    // the message for the next page it renders in the request, and the payload has it there. That
    // Keycloak rejects a certificate that maps to no user is Keycloak's.
    const client = await clientBehindTerminator("nobody");
    try {
      const step = await page(client.get(`${X509_AUTH_ENDPOINT}?${x509AuthQuery()}`));
      expect(step.page).toBe("login");
      expect(step.x509).toBeUndefined();
      expect(errorTexts(step).length).toBeGreaterThan(0);
    } finally {
      await client.dispose();
    }
  });
});
