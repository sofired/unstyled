import { test, expect, type APIRequestContext } from "@playwright/test";
import { REALM, TEST_USER } from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// The realm import pins the saml-test client's ACS to this origin, and the
// Playwright config starts the mock ACS on it.
const ACS_ORIGIN = "http://localhost:4001";

// The saml-post-form contract as seen by a JSON client: driving the
// IdP-initiated SAML flow yields a saml-post-form payload whose samlPost
// block carries everything needed to POST the SAMLResponse to the SP ACS.
async function samlPostAfterLogin(
  request: APIRequestContext,
  relayState?: string,
): Promise<Record<string, string>> {
  const query = relayState === undefined ? "" : `?RelayState=${encodeURIComponent(relayState)}`;
  const authRes = await request.get(`/realms/${REALM}/protocol/saml/clients/saml-test${query}`, {
    maxRedirects: 0,
  });
  const loginPage = await authRes.json();
  assertValidLoginPayload(loginPage);
  expect(loginPage.page).toBe("login");

  const submitRes = await request.post(loginPage.actionUrl as string, {
    form: { username: TEST_USER.username, password: TEST_USER.password },
    maxRedirects: 0,
  });
  const samlPage = await submitRes.json();
  assertValidLoginPayload(samlPage);
  // The envelope docs/architecture/saml-support-matrix.md documents.
  expect(samlPage).toMatchObject({
    page: "saml-post-form",
    handoff: "spa",
    realm: REALM,
    clientId: "saml-test-client",
    messages: [],
    fieldErrors: {},
    detachedAuthSession: true,
  });
  expect(samlPage.samlPost.binding).toBe("POST");
  return samlPage.samlPost as Record<string, string>;
}

test.describe("SAML post-form contract", () => {
  test("exposes the POST binding payload after authentication", async ({ request }) => {
    const samlPost = await samlPostAfterLogin(request);

    expect(samlPost.binding).toBe("POST");
    expect(samlPost.url).toBe(`${ACS_ORIGIN}/acs`);
    expect(samlPost.SAMLResponse).toBeTruthy();
    // No RelayState was sent, so none comes back.
    expect(samlPost).not.toHaveProperty("relayState");
    // A decoded SAMLResponse is a successful SAML 2.0 Response addressed to
    // the ACS, carrying an assertion.
    const decoded = Buffer.from(samlPost.SAMLResponse, "base64").toString("utf8");
    expect(decoded).toMatch(/^(<\?xml[^>]*>)?\s*<samlp:Response\b/);
    expect(decoded).toMatch(/<samlp:Response\b[^>]*\bDestination="http:\/\/localhost:4001\/acs"/);
    expect(decoded).toMatch(/<samlp:StatusCode\b[^>]*\bValue="urn:oasis:names:tc:SAML:2\.0:status:Success"/);
    expect(decoded).toMatch(/<saml:Assertion\b/);
  });

  test("returns the RelayState the SP sent, unchanged", async ({ request }) => {
    const relayState = "https://app.example.com/after-login?tab=2&x=a b";

    const samlPost = await samlPostAfterLogin(request, relayState);

    expect(samlPost.relayState).toBe(relayState);
  });

  test("the mock ACS accepts only a successful SAML response, not text that mentions one", async ({ request }) => {
    // The browser spec relies on the fixture's verdict, so the verdict must
    // not be fooled by a body that merely contains the right words.
    const fake = Buffer.from("<html>Response without an Assertion</html>").toString("base64");
    const res = await request.post(`${ACS_ORIGIN}/acs`, { form: { SAMLResponse: fake } });
    expect(res.status()).toBe(200);
    expect(await res.text()).toContain('<div data-testid="saml-ok">false</div>');
  });
});
