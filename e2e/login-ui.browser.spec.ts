import { test, expect } from "./test.js";
import { BASE_URL, AUTH_ENDPOINT, TEST_USER, authQuery } from "./helpers.js";

// Real-browser login through the fixture SPA. A navigation to Keycloak's
// login page is answered by the provider with a hand-off to the SPA (served
// first-party at /login), which drives the JSON contract to completion.
//
// The security checks below run twice: against the fixture SPA, which is
// built on the client helper, and against the raw contract page
// (/login/raw.html), which drives the contract by hand. The helper's checks
// are proven by the first; the contract, without the helper, by the second.
// Each page marks an error with data-error, data-code (what went wrong) and,
// for a refused value, data-value (which value).
const UIS = [
  { name: "fixture SPA", path: "/login" },
  { name: "raw contract page", path: "/login/raw.html" },
] as const;
type Ui = (typeof UIS)[number];

test.describe("Fixture SPA login (browser)", () => {
  test("completes an OIDC login end to end", async ({ page }) => {
    // The first payload the SPA fetches carries the contract version it reads.
    const firstPayload = page.waitForResponse(
      (res) => res.request().resourceType() === "fetch" && res.url().includes("/login-actions/"),
    );
    // Navigate to the authorization endpoint as a browser would.
    await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
    expect((await (await firstPayload).json()).contractVersion).toBe("json-login-v1");

    // The provider redirected us to the login SPA with a ?flow= handoff.
    await expect(page).toHaveURL(/\/login\?flow=/);
    // The hand-off is a path, never a full URL, so nothing in it
    // can choose the server the SPA talks to.
    const flow = new URL(page.url()).searchParams.get("flow")!;
    expect(flow).toMatch(/^\/realms\/test-realm\/login-actions\//);

    // The SPA rendered the login form from the JSON contract.
    await expect(page.getByTestId("field-username")).toBeVisible();
    await page.getByTestId("field-username").fill(TEST_USER.username);
    await page.getByTestId("field-password").fill(TEST_USER.password);
    await page.getByTestId("submit").click();

    // The SPA followed the translated terminal redirect to the client
    // callback carrying the authorization code.
    await page.waitForURL(/\/auth\/callback\?/);
    const callback = new URL(page.url());
    expect(callback.searchParams.get("code")).toBeTruthy();
  });

  test("the raw contract page completes an OIDC login end to end", async ({ page }) => {
    // The hand-off goes to /login. Keep the fixture SPA's script from
    // loading there, so nothing fetches the step, and open the raw page with
    // the same flow.
    await page.route(`${BASE_URL}/login/app.js`, (route) => route.abort());
    await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
    await expect(page).toHaveURL(/\/login\?flow=/);
    await page.goto(`${BASE_URL}/login/raw.html${new URL(page.url()).search}`);

    await page.getByTestId("field-username").fill(TEST_USER.username);
    await page.getByTestId("field-password").fill(TEST_USER.password);
    await page.getByTestId("submit").click();

    await page.waitForURL(/\/auth\/callback\?/);
    expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
  });

  test("the helper's Retry resends the same form after a server error", async ({ page }) => {
    // The first submit meets a 502 from the edge: the fixture SPA keeps the
    // form and what was typed, and the helper's Retry sends it again. Only the
    // helper retries; the raw page shows the same 502 as not-json.
    const flow = "/realms/test-realm/login-actions/authenticate";
    const posts: string[] = [];
    await page.route(`${BASE_URL}${flow}**`, (route) => {
      if (route.request().method() !== "POST") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            page: "login",
            handoff: "spa",
            actionUrl: `${BASE_URL}${flow}?session_code=abc`,
            messages: [],
            fieldErrors: {},
            form: { method: "POST", submitLabel: "Sign in", fields: [{ name: "username", type: "text", label: "Username" }] },
          }),
        });
      }
      posts.push(route.request().postData() ?? "");
      return posts.length === 1
        ? route.fulfill({ status: 502, contentType: "text/html", body: "<p>Bad gateway</p>" })
        : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ redirect: "http://localhost:4001/callback?code=x" }) });
    });
    await page.route("http://localhost:4001/**", (route) => route.fulfill({ status: 204 }));

    await page.goto(`${BASE_URL}/login?flow=${encodeURIComponent(flow)}`);
    await page.getByTestId("field-username").fill("someone");
    await page.getByTestId("submit").click();

    await expect(page.getByTestId("errors")).toHaveAttribute("data-code", "server");
    await expect(page.getByTestId("retry")).toBeVisible();
    await expect(page.getByTestId("field-username")).toHaveValue("someone");
    await page.getByTestId("retry").click();

    await expect(page.getByTestId("status")).toHaveText("Login complete");
    expect(posts).toEqual(["username=someone", "username=someone"]);
  });

  test("the signed-out view at /login?loggedout=1 needs no state, a bare /login still errors, and a flow takes the flow path", async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (req) => requests.push(req.url()));

    await page.goto(`${BASE_URL}/login?loggedout=1`);
    await expect(page.getByTestId("logged-out")).toHaveText("Signed out");
    await expect(page).toHaveTitle("Signed out");
    await expect(page.getByTestId("messages")).toHaveText("");
    // Nothing to fetch: no contract request leaves the page.
    expect(requests.filter((url) => url.includes("/realms/"))).toEqual([]);

    await page.goto(`${BASE_URL}/login`);
    await expect(page.getByTestId("errors")).toHaveAttribute("data-code", "no-login");
    await expect(page.getByTestId("logged-out")).toHaveCount(0);

    // A flow wins: the view is for a page that has none.
    const flow = "/realms/test-realm/login-actions/authenticate";
    await page.route(`${BASE_URL}${flow}**`, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ contractVersion: "json-login-v2", page: "login" }) }),
    );
    await page.goto(`${BASE_URL}/login?loggedout=1&flow=${encodeURIComponent(flow)}`);
    await expect(page.getByTestId("errors")).toHaveAttribute("data-code", "unsupported-version");
    await expect(page.getByTestId("logged-out")).toHaveCount(0);
  });

  test("the signed-out view shows state as plain text, capped at 200 characters", async ({ page }) => {
    // The echo is only there for the tests: a real SPA never renders state.
    await page.goto(`${BASE_URL}/login?loggedout=1&state=${encodeURIComponent("st &=/1")}`);
    await expect(page.getByTestId("messages")).toHaveText("st &=/1");

    const long = "a".repeat(250);
    await page.goto(`${BASE_URL}/login?loggedout=1&state=${long}`);
    await expect(page.getByTestId("messages")).toHaveText(long.slice(0, 200));

    const dialogs: string[] = [];
    page.on("dialog", async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.dismiss();
    });
    const markup = '<img src=x onerror="alert(1)"><b data-testid="injected">x</b>';
    await page.goto(`${BASE_URL}/login?loggedout=1&state=${encodeURIComponent(markup)}`);
    await expect(page.getByTestId("messages")).toHaveText(markup);
    await expect(page.getByTestId("injected")).toHaveCount(0);
    await expect(page.locator("[data-testid=messages] img")).toHaveCount(0);
    expect(dialogs).toEqual([]);
  });
});

for (const ui of UIS) {
  test.describe(`Login SPA security checks: ${ui.name} (browser)`, () => securityChecks(ui));
}

function securityChecks(ui: Ui) {
  for (const evilFlow of [
    "https://evil.example.com/realms/test/login-actions/authenticate",
    "//evil.example.com/realms/test/login-actions/authenticate",
    "/realms/\\evil.example.com/login-actions/authenticate",
    `${BASE_URL}/realms/test-realm/login-actions/authenticate`,
  ]) {
    test(`rejects a flow parameter that is not a /realms/ path: ${evilFlow}`, async ({ page }) => {
      const requests: string[] = [];
      page.on("request", (req) => requests.push(req.url()));
      await page.goto(`${BASE_URL}${ui.path}?flow=${encodeURIComponent(evilFlow)}`);

      // The SPA must refuse to fetch it and surface an error instead of a form.
      await expect(page.locator('[data-error="1"]')).toBeVisible();
      await expect(page.getByTestId("field-password")).toHaveCount(0);
      expect(requests.filter((url) => !url.startsWith(`${BASE_URL}/login`))).toEqual([]);
    });
  }

  for (const [label, payload] of [
    ["redirect", { redirect: "javascript:alert(document.domain)" }],
    ["formPost.url", { formPost: { url: "javascript:alert(document.domain)", fields: { code: "x" } } }],
  ] as const) {
    test(`refuses a terminal ${label} that is not http(s)`, async ({ page }) => {
      // The terminal target is legitimately on the app's origin, but a forged
      // payload must not be able to navigate or auto-submit the SPA to a
      // javascript: or data: URL, which would run in the SPA's origin.
      const dialogs: string[] = [];
      page.on("dialog", async (dialog) => {
        dialogs.push(dialog.message());
        await dialog.dismiss();
      });
      await page.route(`${BASE_URL}/realms/**`, (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payload) }),
      );

      await page.goto(`${BASE_URL}${ui.path}?flow=${encodeURIComponent("/realms/test-realm/login-actions/authenticate")}`);

      await expect(page.locator('[data-error="1"]')).toBeVisible();
      await expect(page.getByTestId("errors")).toHaveAttribute("data-value", label);
      await expect(page.locator("form[action^='javascript']")).toHaveCount(0);
      expect(dialogs).toEqual([]);
    });
  }

  test("refuses a payload of an unknown contract version and shows an error", async ({ page }) => {
    // A new major version may have changed what any field means, so the SPA
    // renders nothing from it. With no browserUrl there is nowhere to go.
    const flow = "/realms/test-realm/login-actions/authenticate";
    await page.route(`${BASE_URL}${flow}**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          contractVersion: "json-login-v2",
          page: "login",
          handoff: "spa",
          actionUrl: `${BASE_URL}${flow}?session_code=abc`,
          messages: [{ text: "from the payload", type: "error" }],
          fieldErrors: {},
          form: { method: "POST", submitLabel: "Sign in", fields: [{ name: "username", type: "text" }] },
        }),
      }),
    );

    await page.goto(`${BASE_URL}${ui.path}?flow=${encodeURIComponent(flow)}`);

    await expect(page.locator('[data-error="1"]')).toBeVisible();
    await expect(page.getByTestId("errors")).toHaveAttribute("data-code", "unsupported-version");
    await expect(page.getByTestId("field-username")).toHaveCount(0);
    await expect(page.locator("#login-form")).toBeHidden();
  });

  test("hands a payload of an unknown contract version to Keycloak via browserUrl", async ({ page }) => {
    // Keycloak can still render the step as HTML, so the SPA sends the
    // top-level browser there instead of interpreting the payload.
    const flow = "/realms/test-realm/login-actions/authenticate";
    const browserUrl = `${BASE_URL}${flow}?client_id=reference-spa&tab_id=t1`;
    await page.route(`${BASE_URL}${flow}**`, (route) =>
      route.request().resourceType() === "document"
        ? route.fulfill({ status: 200, contentType: "text/html", body: "<p data-testid=\"keycloak-html\">Keycloak</p>" })
        : route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              contractVersion: "json-login-v2",
              page: "login",
              handoff: "spa",
              browserUrl,
              actionUrl: `${BASE_URL}${flow}?session_code=abc`,
              messages: [],
              fieldErrors: {},
              form: { method: "POST", submitLabel: "Sign in", fields: [{ name: "username", type: "text" }] },
            }),
          }),
    );

    await page.goto(`${BASE_URL}${ui.path}?flow=${encodeURIComponent(flow)}`);

    await page.waitForURL(browserUrl);
    await expect(page.getByTestId("keycloak-html")).toBeVisible();
  });

  test("shows errors, a field's included, apart from other messages", async ({ page }) => {
    const flow = "/realms/test-realm/login-actions/authenticate";
    await page.route(`${BASE_URL}${flow}**`, (route) =>
      route.fulfill({ json: {
        page: "login",
        handoff: "spa",
        actionUrl: `${BASE_URL}${flow}?session_code=abc`,
        messages: [{ text: "Try again.", type: "error" }, { text: "Check your mail.", type: "info" }],
        fieldErrors: { username: [{ text: "Unknown user." }] },
        form: {
          method: "POST",
          submitLabel: "Sign in",
          fields: [{ name: "username", type: "text", label: "Username", required: true }],
        },
      } }));

    await page.goto(`${BASE_URL}${ui.path}?flow=${encodeURIComponent(flow)}`);

    await expect(page.getByTestId("errors")).toHaveText("Try again. Unknown user.");
    // The raw page shows only errors.
    if (ui.path === "/login") await expect(page.getByTestId("messages")).toHaveText("Check your mail.");
  });

  test("submits a step once, however many times the button is clicked", async ({ page }) => {
    // A second POST with the same session_code races the first and can
    // consume or expire the step, so the SPA holds the form while one is in
    // flight. The contract and the slow submit are forged: the submit stays
    // unanswered until the test has seen the form held, then it is released.
    const flow = "/realms/test-realm/login-actions/authenticate";
    const loginPage = {
      page: "login",
      handoff: "spa",
      actionUrl: `${BASE_URL}${flow}?session_code=abc`,
      messages: [],
      fieldErrors: {},
      form: {
        method: "POST",
        submitLabel: "Sign in",
        fields: [{ name: "username", type: "text", label: "Username", required: true }],
      },
    };
    let posts = 0;
    let answerSubmit!: () => void;
    const submitMayAnswer = new Promise<void>((resolve) => (answerSubmit = resolve));
    await page.route(`${BASE_URL}${flow}**`, async (route) => {
      if (route.request().method() === "POST") {
        posts += 1;
        await submitMayAnswer;
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...loginPage, messages: [{ text: "Invalid", type: "error" }] }) });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(loginPage) });
    });

    await page.goto(`${BASE_URL}${ui.path}?flow=${encodeURIComponent(flow)}`);
    await page.getByTestId("field-username").fill("someone");
    await page.getByTestId("submit").dblclick();

    // While the first submit is unanswered the form is held.
    try {
      await expect(page.getByTestId("submit")).toBeDisabled();
    } finally {
      answerSubmit();
    }

    // The response re-renders the step, which is usable again.
    await expect(page.getByTestId("errors")).toContainText("Invalid");
    await expect(page.getByTestId("submit")).toBeEnabled();
    expect(posts).toBe(1);
  });

  test("keeps the form locked once a terminal step has started navigating", async ({ page }) => {
    // After the final step the SPA navigates to the client's redirect URI;
    // until the page unloads, a click must not resubmit the spent step. The
    // redirect target answers 204, so the browser stays on the SPA page.
    const flow = "/realms/test-realm/login-actions/authenticate";
    const target = "http://localhost:4001/callback?code=x";
    await page.route(`${BASE_URL}${flow}**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          route.request().method() === "POST"
            ? { redirect: target }
            : {
                page: "login",
                handoff: "spa",
                actionUrl: `${BASE_URL}${flow}?session_code=abc`,
                messages: [],
                fieldErrors: {},
                form: { method: "POST", submitLabel: "Sign in", fields: [] },
              },
        ),
      }),
    );
    let targetHit!: () => void;
    const targetRequested = new Promise<void>((resolve) => (targetHit = resolve));
    await page.route("http://localhost:4001/**", async (route) => {
      targetHit();
      await route.fulfill({ status: 204 });
    });

    await page.goto(`${BASE_URL}${ui.path}?flow=${encodeURIComponent(flow)}`);
    await page.getByTestId("submit").click();
    await targetRequested;

    await expect(page.getByTestId("status")).toHaveText("Login complete");
    await expect(page.getByTestId("submit")).toBeDisabled();
  });

  test("refuses a page whose actionUrl is off-origin, before drawing its fields", async ({ page }) => {
    // Defence in depth: even a contract payload must not be able to send the
    // password to another server. The page is refused when it arrives, so no
    // field is drawn for credentials that would go elsewhere. The payload is
    // forged by intercepting the SPA's contract fetch.
    const offOrigin: string[] = [];
    page.on("request", (req) => {
      if (!req.url().startsWith(BASE_URL)) offOrigin.push(req.url());
    });
    await page.route(`${BASE_URL}/realms/**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          page: "login",
          handoff: "spa",
          actionUrl: "https://evil.example.com/realms/test-realm/login-actions/authenticate",
          messages: [],
          fieldErrors: {},
          form: {
            method: "POST",
            fields: [
              { name: "username", type: "text", label: "Username", required: true },
              { name: "password", type: "password", label: "Password", required: true },
            ],
          },
        }),
      }),
    );
    await page.route("https://evil.example.com/**", (route) => route.abort());

    await page.goto(`${BASE_URL}${ui.path}?flow=${encodeURIComponent("/realms/test-realm/login-actions/authenticate")}`);

    await expect(page.locator('[data-error="1"]')).toBeVisible();
    await expect(page.getByTestId("errors")).toHaveAttribute("data-value", "actionUrl");
    await expect(page.getByTestId("field-password")).toHaveCount(0);
    expect(offOrigin).toEqual([]);
  });

  for (const spelling of ["action-token", "action-token/"]) {
    test(`takes an action-token flow out of the address bar before fetching it: ${spelling}`, async ({ page }) => {
      // The flow carries a credential: the page must drop it from the
      // address bar before its first request reaches Keycloak.
      let urlAtFetch: string | undefined;
      await page.route(`${BASE_URL}/realms/**`, (route) => {
        urlAtFetch ??= page.url();
        return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "Action expired." }) });
      });
      const flow = `/realms/test-realm/login-actions/${spelling}?key=secret-token&client_id=reference-spa`;
      await page.goto(`${BASE_URL}${ui.path}?flow=${encodeURIComponent(flow)}`);

      await expect(page.getByTestId("errors")).toHaveAttribute("data-code", "expired-or-invalid");
      expect(urlAtFetch).toBeDefined();
      const address = new URL(urlAtFetch!);
      expect(address.searchParams.has("flow")).toBe(false);
      expect(urlAtFetch).not.toContain("secret-token");
    });
  }

  test("refuses an action-token path Keycloak does not route, without fetching it", async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (req) => requests.push(req.url()));
    const flow = "/realms/test-realm/login-actions/%61ction-token?key=secret-token";
    await page.goto(`${BASE_URL}${ui.path}?flow=${encodeURIComponent(flow)}`);

    await expect(page.getByTestId("errors")).toHaveAttribute("data-value", "flow");
    expect(requests.filter((url) => url.includes("/realms/"))).toEqual([]);
  });

  for (const [label, payload] of [
    ["an unknown contract version", { contractVersion: "json-login-v2", page: "login", browserUrl: "https://evil.example.com/realms/x" }],
    [
      "a browser hand-off",
      { page: "login", handoff: "browser", browserUrl: "https://evil.example.com/realms/x", messages: [], fieldErrors: {} },
    ],
  ] as const) {
    test(`refuses an off-origin browserUrl on ${label}`, async ({ page }) => {
      const leaving: string[] = [];
      page.on("request", (req) => {
        if (!req.url().startsWith(BASE_URL)) leaving.push(req.url());
      });
      await page.route(`${BASE_URL}/realms/**`, (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payload) }),
      );
      await page.route("https://evil.example.com/**", (route) => route.abort());
      const at = `${BASE_URL}${ui.path}?flow=${encodeURIComponent("/realms/test-realm/login-actions/authenticate")}`;
      await page.goto(at);

      await expect(page.locator('[data-error="1"]')).toBeVisible();
      await expect(page.getByTestId("errors")).toHaveAttribute("data-value", "browserUrl");
      expect(page.url()).toBe(at);
      expect(leaving).toEqual([]);
    });
  }

  test("refuses to render inside a frame", async ({ page }) => {
    // Control: the same page renders normally at the top level.
    await page.goto(`${BASE_URL}${ui.path}`);
    await expect(page.getByTestId("status")).toBeVisible();

    // Clickjacking: another page embeds the credential form in an iframe.
    // setContent resolves on the parent's load event, which waits for the
    // iframe to finish loading (or be blocked).
    const framed = page.waitForResponse((res) => res.url() === `${BASE_URL}${ui.path}`);
    await page.setContent(`<iframe id="victim" src="${BASE_URL}${ui.path}"></iframe>`);

    // The framed request did reach the edge and got the page, with the
    // anti-framing headers; the browser then refused to render it.
    const res = await framed;
    expect(res.status()).toBe(200);
    expect(res.headers()["x-frame-options"]).toBe("DENY");
    expect(res.headers()["content-security-policy"]).toBe("frame-ancestors 'none'");
    await expect(page.frameLocator("#victim").getByTestId("status")).toHaveCount(0);
  });
}
