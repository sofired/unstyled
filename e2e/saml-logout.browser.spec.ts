import { test, expect, type Page } from "./test.js";
import { AUTH_ENDPOINT, BASE_URL, REALM, TOKEN_ENDPOINT, authQuery } from "./helpers.js";
import { SP_URL, SUCCESS, clearSpLog, hasSsoSession, spLog } from "./saml-logout.js";

// SAML single logout driven by a real browser, with the relying-party fixture
// as every SP. What reaches the fixture SPA as saml-post-form is only
// what the SPA fetches as JSON: a browser that posts a LogoutResponse to
// Keycloak top-level gets Keycloak's own HTML auto-submit page back, so after
// the first hop the chain finishes outside the SPA (see the matrix's known
// limitation). These tests pin that, and that the logout completes. A logout
// that names a post-logout redirect URI is the exception at the end: Keycloak
// redirects to it once the chain is done, so the last page is the SPA's.

const RELAY = "https://app.example.com/signed-out?tab=2";

// An OIDC client whose post-logout redirect URI is the fixture SPA's
// logged-out view, with no front-channel logout URL and no logout confirmation
// setting, so no OIDC hop mixes into the SAML chain.
const SPA_APP = "spa-logout-app";
const LOGGED_OUT = `${BASE_URL}/login?loggedout=1`;
// Characters that need encoding, so a state that survives is one that was
// encoded and decoded correctly on the way.
const STATE = "st &=/1";

test.beforeEach(async () => {
  await clearSpLog();
});

// Leave nothing in flight: a POST the SPA is still making would land in the
// next test's log.
test.afterEach(async ({ page }) => {
  await page.goto("about:blank");
});

async function signInTo(page: import("@playwright/test").Page, ssoName: string, loginFirst: boolean) {
  await page.goto(`${BASE_URL}/realms/${REALM}/protocol/saml/clients/${ssoName}`);
  if (loginFirst) {
    await expect(page).toHaveURL(/\/login\?flow=/);
    await page.getByTestId("field-username").fill("testuser");
    await page.getByTestId("field-password").fill("testpassword");
    await page.getByTestId("submit").click();
  }
  await page.waitForURL(`${SP_URL}/acs`);
  await expect(page.getByTestId("saml-ok")).toHaveText("true");
}

/**
 * Record, from now on, each main-frame POST to Keycloak's SAML endpoint that
 * answered text/html: the page Keycloak renders for a LogoutResponse. One with
 * a form is a hop (an auto-submit page); one without is Keycloak's own info
 * page, as the IdP-initiated test below defines it, so the check does not
 * depend on its wording or language. A page whose body cannot be read counts
 * as an info page only when it was the last of these responses.
 */
function recordSamlPosts(page: Page) {
  type Post = { status: number; kind: "hop" | "info" | "unreadable" | "other" };
  const pending: Promise<Post>[] = [];
  page.on("response", (response) => {
    const request = response.request();
    if (request.method() !== "POST" || response.frame() !== page.mainFrame()) return;
    if (new URL(response.url()).pathname !== `/realms/${REALM}/protocol/saml`) return;
    const status = response.status();
    // A redirect has no page to read.
    if (status >= 300 && status < 400) {
      pending.push(Promise.resolve({ status, kind: "other" }));
      return;
    }
    if (!(response.headers()["content-type"] ?? "").includes("text/html")) return;
    pending.push(
      response.text().then(
        (body): Post => ({ status, kind: /<form\b/i.test(body) ? "hop" : "info" }),
        // An auto-submit hop can navigate away before its body is read, so an
        // unreadable page is not an info page unless nothing came after it.
        (): Post => ({ status, kind: "unreadable" }),
      ),
    );
  });
  return {
    async settle() {
      const posts = await Promise.all(pending);
      const last = posts[posts.length - 1];
      return {
        // An unreadable page that something followed was a hop too.
        hops: posts.filter((post, i) => post.kind === "hop" || (post.kind === "unreadable" && i < posts.length - 1)).length,
        infoPages: posts.filter((post) => post.kind === "info").length + (last?.kind === "unreadable" ? 1 : 0),
        lastStatus: last?.status,
      };
    },
  };
}

/** The assertions both variants share, once the browser is on the SPA's logged-out view. */
async function expectLoggedOutInSpa(page: Page, state: string, posts: ReturnType<typeof recordSamlPosts>) {
  await page.waitForURL(`${LOGGED_OUT}&state=**`);
  const landed = new URL(page.url());
  expect(`${landed.origin}${landed.pathname}`).toBe(`${BASE_URL}/login`);
  expect(landed.searchParams.get("loggedout")).toBe("1");
  expect(landed.searchParams.get("state")).toBe(state);
  await expect(page.getByTestId("logged-out")).toHaveText("Signed out");
  await expect(page.getByTestId("messages")).toHaveText(state);

  // Keycloak's info page never showed: of the POSTs it answered with HTML, each
  // carried a form (an auto-submit hop), and the last answer was a redirect.
  const { hops, infoPages, lastStatus } = await posts.settle();
  expect(infoPages).toBe(0);
  expect(lastStatus).toBe(302);
  // Not vacuous: the second SAML client's LogoutRequest and the first
  // LogoutResponse went through Keycloak's own pages.
  expect(hops).toBeGreaterThan(0);

  await expect.poll(() => hasSsoSession(page.context().request, "saml-test")).toBe(false);
  await expect.poll(() => hasSsoSession(page.context().request, "saml-peer")).toBe(false);
  await expect
    .poll(async () => (await spLog()).filter((entry) => entry.kind === "LogoutRequest").map((entry) => entry.client).sort())
    .toEqual(["saml-peer-client", "saml-test-client"]);
}

test.describe("SAML single logout (browser)", () => {
  test("SP-initiated logout with another SAML client signed in: Keycloak's own pages carry the browser through the chain", async ({ page }) => {
    await signInTo(page, "saml-test", true);
    await signInTo(page, "saml-peer", false);

    // The SP posts the LogoutRequest top-level; Keycloak answers with its HTML
    // auto-submit page for the peer, the peer's LogoutResponse is posted back
    // top-level, and Keycloak's HTML page posts the answer to the SP. The SPA
    // is not involved: the page never navigates to the login SPA.
    const visited: string[] = [];
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname);
    });
    await page.goto(`${SP_URL}/slo-initiate?client=saml-test-client&binding=POST&relayState=${encodeURIComponent(RELAY)}`);

    await page.waitForURL(`${SP_URL}/slo/saml-test-client`);
    await expect(page.getByTestId("slo-title")).toHaveText("Logged out");
    await expect(page.getByTestId("slo-status")).toHaveText(SUCCESS);
    await expect(page.getByTestId("slo-relay-state")).toHaveText(RELAY);
    expect(visited).not.toContain("/login");
    expect(await hasSsoSession(page.context().request, "saml-test")).toBe(false);
    expect(await hasSsoSession(page.context().request, "saml-peer")).toBe(false);
    const log = await spLog();
    expect(log.map((entry) => `${entry.client} ${entry.kind}`)).toEqual([
      "saml-peer-client LogoutRequest",
      "saml-test-client LogoutResponse",
    ]);
  });

  test("SP-initiated logout with the redirect binding ends on the SP's SLO URL", async ({ page }) => {
    await signInTo(page, "saml-redirect", true);

    await page.goto(`${SP_URL}/slo-initiate?client=saml-redirect-client&binding=REDIRECT&relayState=rr`);

    // Keycloak answers by redirect, so no SPA page is involved.
    await page.waitForURL(`${SP_URL}/slo/saml-redirect-client?**`);
    await expect(page.getByTestId("slo-status")).toHaveText(SUCCESS);
    await expect(page.getByTestId("slo-relay-state")).toHaveText("rr");
  });

  test("IdP-initiated logout: the SPA gets the first LogoutRequest as saml-post-form, Keycloak's pages carry the rest", async ({ page }) => {
    await signInTo(page, "saml-test", true);
    await signInTo(page, "saml-peer", false);

    const logout = `/realms/${REALM}/protocol/openid-connect/logout`;
    await page.goto(`${BASE_URL}/login?flow=${encodeURIComponent(logout)}`);
    await expect(page.getByTestId("status")).toHaveText("Rendering: logout-confirm");
    // The confirmation is the SPA's own fetch, so its answer is the first
    // hop the SPA sees: the first SAML client's LogoutRequest, as JSON.
    const hops: Array<{ page: string; hasSamlRequest: boolean }> = [];
    await page.route(`${BASE_URL}/realms/${REALM}/protocol/openid-connect/logout/logout-confirm**`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      hops.push({ page: body.page, hasSamlRequest: Boolean(body.samlPost?.SAMLRequest) });
      await route.fulfill({ response, json: body });
    });
    // Every SP's LogoutResponse is POSTed to the same Keycloak path, and all but
    // the last answer is an auto-submit form. The last answer has no form: it
    // is the end of the chain.
    const finalPage = page.waitForResponse(async (response) => {
      const request = response.request();
      if (request.method() !== "POST" || new URL(response.url()).pathname !== `/realms/${REALM}/protocol/saml`) return false;
      if (!(response.headers()["content-type"] ?? "").includes("text/html")) return false;
      try {
        return !/<form\b/i.test(await response.text());
      } catch {
        return false; // the page navigated away before the body was read
      }
    });
    // Awaited below; this only keeps an earlier failure from also reporting it unhandled.
    finalPage.catch(() => {});
    await page.getByTestId("submit").click();

    await expect
      .poll(async () => (await spLog()).filter((entry) => entry.kind === "LogoutRequest").map((entry) => entry.client).sort())
      .toEqual(["saml-peer-client", "saml-test-client"]);
    expect(hops).toEqual([{ page: "saml-post-form", hasSamlRequest: true }]);
    // Each SP's LogoutResponse is a top-level POST, which cannot
    // be resumed in the SPA, so the logout ends on Keycloak's own page.
    await finalPage;
    await page.waitForLoadState("load");
    expect(new URL(page.url()).pathname).toBe(`/realms/${REALM}/protocol/saml`);
    await expect.poll(() => hasSsoSession(page.context().request, "saml-test")).toBe(false);
    await expect.poll(() => hasSsoSession(page.context().request, "saml-peer")).toBe(false);
  });

  test("logout with client_id and post_logout_redirect_uri: the chain runs, then Keycloak redirects to the SPA's logged-out view with state", async ({ page }) => {
    const posts = recordSamlPosts(page);
    await signInTo(page, "saml-test", true);
    await signInTo(page, "saml-peer", false);

    // The SPA renders Keycloak's confirmation from the logout endpoint as its
    // flow, as in the test above.
    const logout =
      `/realms/${REALM}/protocol/openid-connect/logout?` +
      new URLSearchParams({ client_id: SPA_APP, post_logout_redirect_uri: LOGGED_OUT, state: STATE });
    await page.goto(`${BASE_URL}/login?flow=${encodeURIComponent(logout)}`);
    await expect(page.getByTestId("status")).toHaveText("Rendering: logout-confirm");
    // The confirmation is the SPA's own fetch, so its answer is the first hop
    // the SPA sees: the first SAML client's LogoutRequest, as JSON.
    const hops: Array<{ page: string; hasSamlRequest: boolean }> = [];
    await page.route(`${BASE_URL}/realms/${REALM}/protocol/openid-connect/logout/logout-confirm**`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      hops.push({ page: body.page, hasSamlRequest: Boolean(body.samlPost?.SAMLRequest) });
      await route.fulfill({ response, json: body });
    });
    await page.getByTestId("submit").click();

    await expectLoggedOutInSpa(page, STATE, posts);
    expect(hops).toEqual([{ page: "saml-post-form", hasSamlRequest: true }]);
  });

  test("logout with id_token_hint, started by a top-level navigation: Keycloak's pages run the chain, then redirect to the SPA's logged-out view with state", async ({ page }) => {
    const posts = recordSamlPosts(page);
    // Sign in through the OIDC client, take the ID token of this session, and
    // join both SAML clients to the same SSO session.
    await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ client_id: SPA_APP })}`);
    await page.getByTestId("field-username").fill("testuser");
    await page.getByTestId("field-password").fill("testpassword");
    await page.getByTestId("submit").click();
    // The edge has no Keycloak route there; the code in the address bar is the result.
    await page.waitForURL(`${BASE_URL}/auth/callback?**`);
    const code = new URL(page.url()).searchParams.get("code")!;
    const tokens = await page.context().request.post(`${BASE_URL}${TOKEN_ENDPOINT}`, {
      form: { grant_type: "authorization_code", client_id: SPA_APP, redirect_uri: `${BASE_URL}/auth/callback`, code },
    });
    expect(tokens.status()).toBe(200);
    const idToken: string = (await tokens.json()).id_token;
    await signInTo(page, "saml-test", false);
    await signInTo(page, "saml-peer", false);

    // The token's session is the live one, so there is no confirmation.
    await page.goto(
      `${BASE_URL}/realms/${REALM}/protocol/openid-connect/logout?` +
        new URLSearchParams({ id_token_hint: idToken, post_logout_redirect_uri: LOGGED_OUT, state: STATE }),
    );

    await expectLoggedOutInSpa(page, STATE, posts);
  });
});
