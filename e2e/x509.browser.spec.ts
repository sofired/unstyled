import { test, expect } from "./test.js";
import { BASE_URL } from "./helpers.js";
import { X509_AUTH_ENDPOINT, X509_USER, claimsForCode, clientCertHeader, x509AuthQuery } from "./x509.js";

// X.509 sign-in in the fixture SPA.
//
// What of ours this proves: the x509-confirm payload reaches the SPA and its
// Continue and Cancel actions work, and the certificate's subject, which the
// certificate's issuer chooses, is data to the SPA, never markup.
//
// The browser context sends
// Client-Cert on every request, as the TLS terminator in front of Keycloak
// would for a client whose certificate it verified.

test.describe("X.509 sign-in (browser)", () => {
  test.use({ extraHTTPHeaders: { "Client-Cert": clientCertHeader("x509user") } });

  test("shows the certificate's identity in the SPA and signs in with Continue", async ({ page }) => {
    await page.goto(`${BASE_URL}${X509_AUTH_ENDPOINT}?${x509AuthQuery()}`);
    await expect(page.getByTestId("status")).toHaveText("Rendering: x509-confirm");
    await expect(page.getByTestId("x509-subject")).toContainText("CN=x509user");
    await expect(page.getByTestId("x509-username")).toHaveText(X509_USER.username);
    await expect(page.getByTestId("action-cancel")).toBeVisible();

    await page.getByTestId("submit").click();
    await page.waitForURL(/\/auth\/callback\?/);
    const code = new URL(page.url()).searchParams.get("code");
    expect(code).toBeTruthy();
    expect((await claimsForCode(code!)).preferred_username).toBe(X509_USER.username);
  });

  test("Cancel in the SPA moves on to the password form", async ({ page }) => {
    await page.goto(`${BASE_URL}${X509_AUTH_ENDPOINT}?${x509AuthQuery()}`);
    await expect(page.getByTestId("status")).toHaveText("Rendering: x509-confirm");

    await page.getByTestId("action-cancel").click();
    await expect(page.getByTestId("status")).toHaveText("Rendering: login");
    await expect(page.getByTestId("x509")).toBeHidden();
    await page.getByTestId("field-username").fill(X509_USER.username);
    await page.getByTestId("field-password").fill(X509_USER.password);
    await page.getByTestId("submit").click();
    await page.waitForURL(/\/auth\/callback\?/);
    expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
  });
});

test.describe("X.509 sign-in (browser, markup in the subject)", () => {
  // Signed by the trusted CA and mapped by its CN, with an <img onerror> in its O.
  test.use({ extraHTTPHeaders: { "Client-Cert": clientCertHeader("markup-x509user") } });

  test("the subject is shown as text, never as markup", async ({ page }) => {
    await page.goto(`${BASE_URL}${X509_AUTH_ENDPOINT}?${x509AuthQuery()}`);
    await expect(page.getByTestId("status")).toHaveText("Rendering: x509-confirm");
    const subject = page.getByTestId("x509-subject");
    // Keycloak sends the DN RFC 2253-escaped (O=\<img src\=x ...), still literal markup.
    await expect(subject).toContainText("<img src");
    await expect(subject).toContainText("onerror");
    expect(await subject.evaluate((element) => element.children.length)).toBe(0);
    expect(await page.evaluate(() => (window as { __x509Injected?: number }).__x509Injected)).toBeUndefined();
  });
});
