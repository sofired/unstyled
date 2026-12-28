import { describe, expect, expectTypeOf, it } from "vitest";
import { readStep, type PageOf, type SpaPage, type Step } from "./steps.js";

const ORIGIN = "https://login.example.com";
const ACTION = `${ORIGIN}/realms/app/login-actions/authenticate?session_code=s&execution=e&client_id=app&tab_id=t`;
// The contract's refused schemes, written out (urls.test.ts checks the export against them).
const SCHEMES = ["blob:", "data:", "file:", "javascript:", "vbscript:"];
const schemeCases = (): Array<[string, string]> => SCHEMES.map((scheme) => [`the ${scheme} scheme`, `${scheme}alert(1)`]);

function page(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    page: "login",
    contractVersion: "json-login-v1",
    handoff: "spa",
    actionUrl: ACTION,
    messages: [],
    fieldErrors: {},
    detachedAuthSession: false,
    form: { method: "POST", submitLabel: "Sign in", fields: [] },
    ...extra,
  };
}

function json(body: unknown, status = 200, contentType: string | null = "application/json"): Response {
  return new Response(JSON.stringify(body), { status, headers: contentType ? { "content-type": contentType } : {} });
}

describe("readStep", () => {
  const read = (response: Response): Promise<Step> => readStep(response, ORIGIN);

  it("refuses where fetch's redirects ended off the realms path", async () => {
    const response = json(page());
    Object.defineProperty(response, "url", { value: "https://evil.example/realms/app/login-actions/authenticate" });
    expect(await read(response)).toMatchObject({ kind: "refused", value: "response.url" });
  });

  it("accepts a response from the realms path", async () => {
    const response = json(page());
    Object.defineProperty(response, "url", { value: `${ORIGIN}/realms/app/login-actions/required-action` });
    expect(await read(response)).toMatchObject({ kind: "page" });
  });

  describe("a page's actionUrl", () => {
    const bad: Array<[string, string]> = [
      ["another origin", "https://evil.example/realms/app/login-actions/authenticate"],
      ["a path outside the realms", `${ORIGIN}/admin/master/console/`],
      ["an encoded separator", `${ORIGIN}/realms/app%2Flogin-actions/authenticate`],
      ["a javascript: URL", "javascript:alert(1)"],
    ];

    it.each(bad)("is refused on %s", async (_what, actionUrl) => {
      expect(await read(json(page({ actionUrl })))).toMatchObject({ kind: "refused", value: "actionUrl" });
    });

    it.each(bad)("is refused on %s on a browser or unavailable page too", async (_what, actionUrl) => {
      expect(await read(json(page({ handoff: "browser", actionUrl })))).toMatchObject({ kind: "refused", value: "actionUrl" });
      const unavailable = page({ page: "unavailable", error: "incomplete_page", pageAlias: "login", actionUrl });
      expect(await read(json(unavailable))).toMatchObject({ kind: "refused", value: "actionUrl" });
    });

    it("is accepted on the realms path", async () => {
      expect(await read(json(page()))).toMatchObject({ kind: "page", page: { actionUrl: ACTION } });
    });
  });

  it("returns an spa page", async () => {
    expect(await read(json(page()))).toMatchObject({ kind: "page", page: { page: "login" } });
  });

  it("reads a page without contractVersion as json-login-v1", async () => {
    const { contractVersion: _, ...old } = page();
    expect(await read(json(old))).toMatchObject({ kind: "page" });
  });

  it("returns a browser page with its checked browserUrl", async () => {
    const browserUrl = `${ORIGIN}/realms/app/login-actions/authenticate?session_code=s`;
    const step = await read(json(page({ handoff: "browser", browserUrl })));
    expect(step).toMatchObject({ kind: "browser" });
    expect(step.kind === "browser" && step.browserUrl?.href).toBe(browserUrl);
  });

  it("returns a browser page without browserUrl", async () => {
    const step = await read(json(page({ handoff: "browser" })));
    expect(step).toMatchObject({ kind: "browser" });
    expect(step).not.toHaveProperty("browserUrl");
  });

  it.each([
    "https://evil.example/realms/app/login-actions/authenticate",
    "//evil.example/realms/app",
    `${ORIGIN}/admin/master/console/`,
    "javascript:alert(1)",
  ])("refuses the browserUrl %s", async (browserUrl) => {
    expect(await read(json(page({ handoff: "browser", browserUrl })))).toMatchObject({ kind: "refused", value: "browserUrl" });
  });

  it.each([
    ["unsupported_page", 200],
    ["incomplete_page", 200],
    ["render_failed", 500],
  ])("returns the unavailable page for %s, whatever the status", async (error, status) => {
    const body = page({ page: "unavailable", error, pageAlias: "login", actionUrl: undefined });
    expect(await read(json(body, status))).toMatchObject({ kind: "unavailable", status, page: { error } });
  });

  it("returns a checked redirect", async () => {
    const step = await read(json({ redirect: "https://app.example/cb?code=c&state=s" }));
    expect(step.kind === "redirect" && step.url.href).toBe("https://app.example/cb?code=c&state=s");
  });

  it("returns a checked form post with its fields", async () => {
    const step = await read(json({ formPost: { url: "https://app.example/cb", fields: { code: "c" } } }));
    expect(step).toMatchObject({ kind: "form-post", fields: { code: "c" } });
  });

  it.each([
    ...schemeCases(),
    ["vbscript", "vbscript:msgbox(1)"],
    ["a tab inside the scheme", "java\tscript:alert(1)"],
    ["an upper-case scheme", "JavaScript:alert(1)"],
    ["a relative path", "/callback?code=c"],
    ["a protocol-relative URL", "//evil.example/cb"],
    ["a backslash URL", "/\\evil.example/cb"],
    ["an encoded scheme separator", "javascript%3Aalert(1)"],
  ])("refuses a redirect or form post to %s", async (_what, url) => {
    expect(await read(json({ redirect: url }))).toMatchObject({ kind: "refused", value: "redirect" });
    expect(await read(json({ formPost: { url, fields: {} } }))).toMatchObject({ kind: "refused", value: "formPost.url" });
  });

  it("reads a page that carries a redirect field as a page, not a terminal step", async () => {
    expect(await read(json(page({ redirect: "https://evil.example/" })))).toMatchObject({ kind: "page" });
  });

  it("reads a page that carries a formPost field as a page", async () => {
    const formPost = { url: "https://evil.example/", fields: {} };
    expect(await read(json(page({ formPost })))).toMatchObject({ kind: "page" });
  });

  it("needs a form post's fields, which the schema requires", async () => {
    const step = await read(json({ formPost: { url: "https://app.example/cb" } }));
    expect(step).toMatchObject({ kind: "failure", reason: "invalid-body" });
  });

  it("refuses a form post whose fields are not all text", async () => {
    const step = await read(json({ formPost: { url: "https://app.example/cb", fields: { code: 1 } } }));
    expect(step).toMatchObject({ kind: "failure", reason: "invalid-body" });
  });

  it("returns Keycloak's bare error with its status", async () => {
    expect(await read(json({ error: "Action expired." }, 400))).toEqual({
      kind: "keycloak-error",
      status: 400,
      message: "Action expired.",
    });
  });

  describe("an unknown contract version", () => {
    it.each([null, 1, ""])("treats the version %j as unknown", async (contractVersion) => {
      expect(await read(json(page({ contractVersion })))).toEqual({ kind: "unsupported-contract", version: contractVersion });
    });

    it("interprets nothing in the payload", async () => {
      const step = await read(json({ ...page({ contractVersion: "json-login-v2" }), redirect: "https://evil.example/" }));
      expect(step).toEqual({ kind: "unsupported-contract", version: "json-login-v2" });
    });

    it("keeps a checked browserUrl", async () => {
      const browserUrl = `${ORIGIN}/realms/app/login-actions/authenticate?session_code=s`;
      const step = await read(json(page({ contractVersion: "json-login-v2", browserUrl })));
      expect(step.kind === "unsupported-contract" && step.browserUrl?.href).toBe(browserUrl);
    });

    it("refuses a browserUrl off the origin", async () => {
      const step = await read(json(page({ contractVersion: "json-login-v2", browserUrl: "https://evil.example/realms/x" })));
      expect(step).toMatchObject({ kind: "refused", value: "browserUrl" });
    });
  });

  it.each([
    ["HTML on a success status", new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }), "not-json"],
    ["HTML on an error status", new Response("<html>", { status: 502, headers: { "content-type": "text/html" } }), "http-status"],
    ["an empty error answer", new Response(null, { status: 431 }), "http-status"],
    ["broken JSON", new Response("{", { status: 200, headers: { "content-type": "application/json" } }), "invalid-body"],
    ["a JSON array", json([]), "invalid-body"],
    ["a JSON object that is no step", json({ hello: "world" }), "invalid-body"],
    ["a page with an unknown hand-off", json(page({ handoff: "elsewhere" })), "invalid-body"],
    ["an unknown JSON object on an error status", json({ message: "Bad gateway" }, 502), "http-status"],
  ])("fails on %s", async (_what, response, reason) => {
    expect(await read(response)).toMatchObject({ kind: "failure", reason, status: response.status });
  });

  it.each(["application/json; charset=utf-8", "application/problem+json", "Application/JSON"])(
    "accepts the content type %s",
    async (contentType) => {
      expect(await read(json(page(), 200, contentType))).toMatchObject({ kind: "page" });
    },
  );

  it.each(["text/json", "application/jsonx", "application/json-seq", null])("refuses the content type %s", async (contentType) => {
    expect(await read(json(page(), 200, contentType))).toMatchObject({ kind: "failure", reason: "not-json" });
  });
});

describe("the page types", () => {
  it("leave out the browser variants and the unavailable page", () => {
    expectTypeOf<SpaPage["handoff"]>().toEqualTypeOf<"spa">();
    expectTypeOf<Extract<SpaPage, { page: "unavailable" }>>().toBeNever();
    expectTypeOf<PageOf<"webauthn">["handoff"]>().toEqualTypeOf<"spa">();
    expectTypeOf<PageOf<"otp">["page"]>().toEqualTypeOf<"otp">();
  });
});
