import { test, expect } from "./test.js";
import { BASE_URL, REALM, TEST_USER } from "./helpers.js";

// The realm import pins the saml-test client's ACS to this origin, and the
// Playwright config starts the mock ACS on it.
const ACS_ORIGIN = "http://localhost:4001";

// A real browser drives a SAML login all the way to the SP's ACS. The
// IdP-initiated SSO URL triggers a login (intercepted to the SPA), and after
// authentication Keycloak emits the SAML POST-binding page — which the provider
// hands to the SPA as the saml-post-form JSON contract. The SPA builds and
// submits the POST, landing the SAMLResponse on the fixture ACS.
test.describe("SAML POST binding (browser)", () => {
  test("delivers the SAMLResponse to the SP ACS via the login SPA", async ({ page }) => {
    await page.goto(
      `${BASE_URL}/realms/${REALM}/protocol/saml/clients/saml-test`,
    );

    // Intercepted to the login SPA.
    await expect(page).toHaveURL(/\/login\?flow=/);
    await page.getByTestId("field-username").fill(TEST_USER.username);
    await page.getByTestId("field-password").fill(TEST_USER.password);
    await page.getByTestId("submit").click();

    // The SPA auto-submitted the SAML POST form to the SP ACS.
    await page.waitForURL(`${ACS_ORIGIN}/acs`);
    await expect(page.getByTestId("acs-title")).toHaveText("ACS received");
    await expect(page.getByTestId("saml-ok")).toHaveText("true");
  });

  test("the SPA refuses a samlPost target that is not http(s)", async ({ page }) => {
    // The ACS is off-origin by design, but a forged payload must not point
    // the auto-submitted form at a javascript: or data: URL.
    // Forge only the flow request the SPA fetches first; anything else under
    // /realms/ still reaches Keycloak.
    const flow = `/realms/${REALM}/login-actions/authenticate`;
    await page.route(`${BASE_URL}${flow}`, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          page: "saml-post-form",
          handoff: "spa",
          messages: [],
          samlPost: { url: "javascript:alert(document.domain)", binding: "POST", SAMLResponse: "eA==" },
        }),
      }),
    );

    await page.goto(`${BASE_URL}/login?flow=${encodeURIComponent(flow)}`);

    await expect(page.locator('[data-error="1"]')).toBeVisible();
    await expect(page.getByTestId("errors")).toHaveAttribute("data-value", "samlPost.url");
    await expect(page.getByTestId("saml-post-form")).toHaveCount(0);
  });
});
