import { describe, expect, it } from "vitest";
import { resolveFlowPath, validateRealmUrl } from "../fixtures/login-ui/urls.js";

const ORIGIN = "http://localhost:3000";

describe("the raw contract page's flow check", () => {
  it.each([
    "/realms/test-realm/login-actions/authenticate?client_id=app&tab_id=t1",
    "/auth/realms/test-realm/login-actions/authenticate?client_id=app&tab_id=t1",
    "/realms/test-realm/login-actions/action-token?key=k&execution=e",
    "/auth/realms/test-realm/login-actions/action-token/?key=k",
  ])("accepts %s", (flow) => {
    const url = resolveFlowPath(flow, ORIGIN);
    expect(url.origin).toBe(ORIGIN);
    expect(`${url.pathname}${url.search}`).toBe(flow);
  });

  it.each([
    ["nothing", ""],
    ["an absolute URL", "http://evil.example/realms/test-realm/login-actions/authenticate"],
    ["a protocol-relative URL", "//evil.example/realms/test-realm/login-actions/authenticate"],
    ["a backslash after the slash", "/\\evil.example/realms/test-realm"],
    ["a backslash in the path", "/realms/test-realm\\..\\admin"],
    ["a path outside the realms", "/admin/master/console/"],
    ["another base path", "/other/realms/test-realm/login-actions/authenticate"],
    ["a base path that only looks like /auth", "/authx/realms/test-realm/login-actions/authenticate"],
    ["the realms path without its slash", "/realms"],
    ["a dot segment out of /realms/", "/realms/../admin/master/console/"],
    ["a dot segment out of /auth/realms/", "/auth/realms/../../admin/master/console/"],
    ["a scheme", "javascript:alert(1)"],
    // WHATWG URL parsing treats %2e%2e as a dot segment, so the second check sees /admin.
    ["a percent-encoded dot segment out of /realms/", "/realms/%2e%2e/admin"],
  ])("refuses %s", (_what, flow) => {
    expect(() => resolveFlowPath(flow, ORIGIN)).toThrow();
  });

  // %2f is not a separator to the URL parser, so this stays one segment under /realms/. It is accepted,
  // which is harmless: the result is same-origin, under /realms/, and Keycloak answers it with a 404.
  it("accepts an encoded slash inside a realms segment, which stays same-origin", () => {
    const url = resolveFlowPath("/realms/%2e%2e%2fadmin", ORIGIN);
    expect(url.origin).toBe(ORIGIN);
    expect(url.pathname).toBe("/realms/%2e%2e%2fadmin");
  });
});

describe("the raw contract page's Keycloak URL check", () => {
  it.each([
    `${ORIGIN}/realms/test-realm/login-actions/authenticate?session_code=abc`,
    `${ORIGIN}/auth/realms/test-realm/login-actions/authenticate?session_code=abc`,
  ])("accepts %s", (raw) => {
    expect(validateRealmUrl(raw, "actionUrl", ORIGIN).href).toBe(raw);
  });

  it.each([
    ["nothing", ""],
    ["not a URL", "/realms/test-realm"],
    ["another origin", "http://evil.example/realms/test-realm/login-actions/authenticate"],
    ["another port", "http://localhost:3001/realms/test-realm/login-actions/authenticate"],
    ["another scheme", "https://localhost:3000/realms/test-realm/login-actions/authenticate"],
    ["a path outside the realms", `${ORIGIN}/admin/master/console/`],
    ["another base path", `${ORIGIN}/other/realms/test-realm/`],
    ["a backslash host trick", `${ORIGIN}\\@evil.example/realms/test-realm/`],
  ])("refuses %s", (_what, raw) => {
    expect(() => validateRealmUrl(raw, "actionUrl", ORIGIN)).toThrow();
  });
});
