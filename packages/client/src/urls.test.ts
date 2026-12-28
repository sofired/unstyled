import { describe, expect, it } from "vitest";
import { checkHttpUrl, checkRealmUrl, checkTerminalUrl, isActionToken, REFUSED_SCHEMES, RefusedValueError, resolveFlow } from "./urls.js";

const ORIGIN = "https://login.example.com";

// The contract's list, written out so a change to the export fails a test.
const SCHEMES = ["blob:", "data:", "file:", "javascript:", "vbscript:"];
const schemeCases = (): Array<[string, string]> => SCHEMES.map((scheme) => [`the ${scheme} scheme`, `${scheme}alert(1)`]);

// Schemes dressed up: none is a path under the realms path or on the origin.
const DISGUISED_SCHEMES: Array<[string, string]> = [
  ["a mixed-case scheme", "JaVaScRiPt:alert(1)"],
  ["a scheme after whitespace", "  javascript:alert(1)"],
  ["a tab inside the scheme", "java\tscript:alert(1)"],
  ["a control character before the scheme", "\u0001javascript:alert(1)"],
  ["vbscript", "vbscript:msgbox(1)"],
];

it("refuses exactly the contract's schemes", () => {
  expect([...REFUSED_SCHEMES].sort()).toEqual(SCHEMES);
});

describe("resolveFlow", () => {
  it.each([
    "/realms/app/login-actions/authenticate?client_id=app&tab_id=t1",
    "/auth/realms/app/login-actions/authenticate?client_id=app&tab_id=t1",
    "/realms/app/login-actions/action-token?key=k&client_id=app",
    "/auth/realms/app/login-actions/action-token/?key=k",
    "/realms/my%20realm/login-actions/authenticate?redirect_uri=https%3A%2F%2Fapp.example%2Fcb",
  ])("accepts %s", (flow) => {
    const url = resolveFlow(flow, ORIGIN);
    expect(url.origin).toBe(ORIGIN);
    expect(`${url.pathname}${url.search}`).toBe(flow);
  });

  it.each([
    ["nothing", null],
    ["an empty value", ""],
    ["an absolute URL", "https://evil.example/realms/app/login-actions/authenticate"],
    ["an absolute URL on the SPA's own origin", `${ORIGIN}/realms/app/login-actions/authenticate`],
    ["a protocol-relative URL", "//evil.example/realms/app/login-actions/authenticate"],
    ["a backslash after the slash", "/\\evil.example/realms/app"],
    ["a backslash in the path", "/realms/app\\..\\..\\admin"],
    // The URL parser would read this one as /realms/app/login-actions/...
    ["a backslash that stays under the realms", "/realms/app\\login-actions/authenticate"],
    ["a tab before the second slash", "/\t/evil.example/realms/app"],
    ["a tab that hides an empty segment", "/realms/app/\t/login-actions/authenticate"],
    ["a newline that hides an empty segment", "/realms/app/\r\n/login-actions/authenticate"],
    ["a malformed escape", "/realms/app/login-actions/action%2-token?key=k"],
    ["an encoded protocol-relative URL", "%2F%2Fevil.example/realms/app"],
    ["an encoded backslash", "/%5Cevil.example/realms/app"],
    ["an encoded slash in a realms segment", "/realms/%2e%2e%2fadmin"],
    ["an encoded backslash in a realms segment", "/realms/app%5clogin-actions/authenticate"],
    ["an upper-case encoded slash", "/realms/app%2Flogin-actions/authenticate"],
    ["an empty segment", "/realms//app/login-actions/authenticate"],
    ["a matrix parameter", "/realms/app;x=1/login-actions/authenticate"],
    ["a path outside the realms", "/admin/master/console/"],
    ["another base path", "/other/realms/app/login-actions/authenticate"],
    ["a base path that only looks like /auth", "/authx/realms/app/login-actions/authenticate"],
    ["the realms path without its slash", "/realms"],
    ["a dot segment out of /realms/", "/realms/../admin/master/console/"],
    ["a dot segment out of /auth/realms/", "/auth/realms/../../admin/master/console/"],
    ["a percent-encoded dot segment", "/realms/%2e%2e/admin"],
    ["a mixed-case encoded dot segment", "/realms/%2E./admin"],
    ["an encoded hyphen in action-token", "/realms/app/login-actions/action%2Dtoken?key=k"],
    ["an encoded letter in action-token", "/realms/app/login-actions/%61ction-token?key=k"],
    ["a double-encoded letter in action-token", "/realms/app/login-actions/%2561ction-token?key=k"],
    ["an encoded login-actions", "/realms/app/%6Cogin-actions/action-token?key=k"],
    ["an upper-case action-token", "/realms/app/login-actions/Action-Token?key=k"],
    ["two trailing slashes on action-token", "/realms/app/login-actions/action-token//?key=k"],
    ["a matrix parameter on action-token", "/realms/app/login-actions/action-token;x=1?key=k"],
    ...schemeCases(),
    ...DISGUISED_SCHEMES,
  ])("refuses %s", (_what, flow) => {
    expect(() => resolveFlow(flow, ORIGIN)).toThrow(RefusedValueError);
  });

  it("names the refused value", () => {
    expect(() => resolveFlow("//evil.example/realms/app", ORIGIN)).toThrow(
      expect.objectContaining({ value: "flow", reason: "not a path under the realms path" }),
    );
  });

  it.each(["null", "", "file://"])("refuses everything when the SPA's origin is %j", (origin) => {
    expect(() => resolveFlow("/realms/app/login-actions/authenticate", origin)).toThrow(
      expect.objectContaining({ value: "flow", reason: "the SPA has no origin to check against" }),
    );
  });
});

describe("checkRealmUrl", () => {
  it.each([
    `${ORIGIN}/realms/app/login-actions/authenticate?session_code=abc`,
    `${ORIGIN}/auth/realms/app/login-actions/authenticate?session_code=abc`,
  ])("accepts %s", (raw) => {
    expect(checkRealmUrl(raw, "actionUrl", ORIGIN).href).toBe(raw);
  });

  it.each([
    ["nothing", undefined],
    ["a number", 42],
    ["a relative path", "/realms/app/login-actions/authenticate"],
    ["a protocol-relative URL", "//evil.example/realms/app"],
    ["a backslash URL", "/\\evil.example/realms/app"],
    ["another origin", "https://evil.example/realms/app/login-actions/authenticate"],
    ["another port", "https://login.example.com:8443/realms/app/login-actions/authenticate"],
    ["another scheme", "http://login.example.com/realms/app/login-actions/authenticate"],
    ["a look-alike host", "https://login.example.com.evil.example/realms/app"],
    ["the origin as user information", `${ORIGIN}@evil.example/realms/app`],
    ["user information on the right host", "https://evil.example%2F@login.example.com/realms/app"],
    ["an encoded host separator", `${ORIGIN}%2F@evil.example/realms/app`],
    ["a backslash host trick", `${ORIGIN}\\@evil.example/realms/app`],
    ["a path outside the realms", `${ORIGIN}/admin/master/console/`],
    ["another base path", `${ORIGIN}/other/realms/app/`],
    ["a dot segment out of the realms", `${ORIGIN}/realms/%2e%2e/admin`],
    ["an encoded slash", `${ORIGIN}/realms/app%2Flogin-actions/authenticate`],
    ["an encoded backslash", `${ORIGIN}/realms/app%5clogin-actions/authenticate`],
    ...schemeCases(),
    ...DISGUISED_SCHEMES,
  ])("refuses %s", (_what, raw) => {
    expect(() => checkRealmUrl(raw, "actionUrl", ORIGIN)).toThrow(RefusedValueError);
  });

  it("refuses everything when the SPA's origin is opaque", () => {
    expect(() => checkRealmUrl(`${ORIGIN}/realms/app`, "actionUrl", "null")).toThrow(RefusedValueError);
  });
});

describe("checkTerminalUrl", () => {
  it.each([
    ["the application's https redirect URI", "https://app.example/callback?code=c&state=s"],
    ["an http redirect URI", "http://localhost:8080/callback?code=c"],
    ["a native application's custom scheme", "com.example.app:/callback?code=c"],
    ["a custom scheme with an authority", "myapp://callback?code=c"],
  ])("allows %s", (_what, raw) => {
    expect(checkTerminalUrl(raw, "redirect").href).toBe(new URL(raw).href);
  });

  it.each([
    ...schemeCases(),
    ...DISGUISED_SCHEMES,
    ["an upper-case scheme", "JAVASCRIPT:alert(1)"],
    ["a newline inside the scheme", "java\nscript:alert(1)"],
    ["a data URL", "data:text/html,<script>alert(1)</script>"],
    ["a blob URL", "blob:https://app.example/0c1e"],
    ["a file URL", "file:///etc/passwd"],
    ["an encoded scheme separator", "javascript%3Aalert(1)"],
    ["a relative path", "/callback?code=c"],
    ["a protocol-relative URL", "//evil.example/callback"],
    ["nothing", ""],
    ["not text", { href: "https://app.example/" }],
  ])("refuses %s", (_what, raw) => {
    expect(() => checkTerminalUrl(raw, "redirect")).toThrow(RefusedValueError);
  });

  it("returns the parsed URL, not the raw string", () => {
    expect(checkTerminalUrl("HTTPS://App.Example/cb", "redirect").href).toBe("https://app.example/cb");
  });
});

describe("checkHttpUrl", () => {
  it.each(["https://app.example/", "http://localhost:8080/signed-out?state=s"])("accepts %s", (raw) => {
    expect(checkHttpUrl(raw, "link").href).toBe(raw);
  });

  it.each([
    ...schemeCases(),
    ...DISGUISED_SCHEMES,
    ["a custom scheme", "com.example.app:/callback"],
    ["a relative path", "/signed-out"],
    ["a protocol-relative URL", "//evil.example/"],
    ["user information", "https://user:pass@app.example/"],
    ["nothing", ""],
  ])("refuses %s", (_what, raw) => {
    expect(() => checkHttpUrl(raw, "link")).toThrow(expect.objectContaining({ value: "link" }));
  });
});

describe("isActionToken", () => {
  it.each([
    ["/realms/app/login-actions/action-token?key=k", true],
    ["/auth/realms/app/login-actions/action-token/?key=k", true],
    ["/realms/app/login-actions/action%2Dtoken?key=k", true],
    ["/realms/app/login-actions/%61ction-token?key=k", true],
    ["/realms/app/login-actions/%2561ction-token?key=k", true],
    ["/realms/app/login-actions/ACTION-TOKEN?key=k", true],
    ["/realms/app/login-actions/action-token;x=1?key=k", true],
    ["/realms/app/login-actions/%zz/action-token?key=k", true],
    ["/realms/app/login-actions/authenticate?key=k", false],
    ["/realms/app/login-actions/action-token-extra?key=k", false],
  ])("%s is %s", (path, expected) => {
    expect(isActionToken(new URL(path, ORIGIN))).toBe(expected);
  });
});
