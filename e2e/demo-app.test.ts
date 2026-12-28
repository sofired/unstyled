import { afterEach, describe, expect, it, vi } from "vitest";
import { createDemoApp } from "./fixtures/relying-party/demo.mjs";

// The demo app's sign-in and sign-out, against a stubbed token endpoint. The
// browser spec (demo-app.browser.spec.ts) covers the real flow through Keycloak.
const IDP = "http://idp.test/realms/test-realm";
const APP = "http://localhost:4000";
const env = { DEMO_IDP_URL: IDP, DEMO_IDP_INTERNAL_URL: "http://keycloak:8080/realms/test-realm", DEMO_APP_URL: APP };

type Reply = { status: number; headers: Record<string, string>; body: string };

function call(handle: NonNullable<ReturnType<typeof createDemoApp>>, method: string, url: string, cookie = "") {
  return new Promise<Reply>((resolve) => {
    const headers: Record<string, string> = {};
    const res = {
      headersSent: false,
      setHeader(name: string, value: string) {
        headers[name.toLowerCase()] = value;
      },
      writeHead(status: number, more: Record<string, string> = {}) {
        this.headersSent = true;
        for (const [k, v] of Object.entries(more)) headers[k.toLowerCase()] = v;
        (this as unknown as { status: number }).status = status;
      },
      end(body = "") {
        resolve({ status: (this as unknown as { status: number }).status, headers, body });
      },
    };
    const req = { method, url, headers: cookie ? { cookie } : {}, resume() {} };
    expect(handle(req as never, res as never)).toBe(true);
  });
}

const cookieOf = (reply: Reply) => reply.headers["set-cookie"].split(";")[0];

function idToken(claims: Record<string, unknown>) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part(claims)}.`;
}

function stubTokenEndpoint(answer: (body: URLSearchParams) => { status: number; json: unknown }) {
  const fetchMock = vi.fn(async (_url: string, init: { body: URLSearchParams }) => {
    const { status, json } = answer(init.body);
    return new Response(JSON.stringify(json), { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

// Starts a sign-in and returns its cookie and the parameters sent to the IdP.
async function startSignIn(handle: NonNullable<ReturnType<typeof createDemoApp>>) {
  const reply = await call(handle, "GET", "/sign-in");
  return { cookie: cookieOf(reply), params: new URL(reply.headers.location).searchParams, reply };
}

const validClaims = (nonce: string) => ({
  sub: "1",
  preferred_username: "testuser",
  iss: IDP,
  aud: "demo-app",
  exp: Math.floor(Date.now() / 1000) + 300,
  nonce,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("demo app", () => {
  it("is off without DEMO_IDP_URL", () => {
    expect(createDemoApp({ port: 4001, env: {} })).toBeNull();
  });

  it("starts an authorization code flow with PKCE", async () => {
    const handle = createDemoApp({ port: 4000, env })!;
    const { reply, params } = await startSignIn(handle);
    expect(reply.status).toBe(303);
    expect(reply.headers.location.startsWith(`${IDP}/protocol/openid-connect/auth?`)).toBe(true);
    expect(params.get("client_id")).toBe("demo-app");
    expect(params.get("redirect_uri")).toBe(`${APP}/signed-in`);
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("state")).toBeTruthy();
    expect(params.get("nonce")).toBeTruthy();
    expect(reply.headers["set-cookie"]).toMatch(/^demo_session=[\w-]+; Path=\/; HttpOnly; SameSite=Lax$/);
  });

  it("signs in, shows the user escaped, and gives the session a new id", async () => {
    const handle = createDemoApp({ port: 4000, env })!;
    const { cookie, params } = await startSignIn(handle);
    const fetchMock = stubTokenEndpoint(() => ({
      status: 200,
      json: { id_token: idToken({ ...validClaims(params.get("nonce")!), preferred_username: "<img src=x>" }) },
    }));
    const back = await call(handle, "GET", `/signed-in?code=c&state=${params.get("state")}`, cookie);
    expect(back.status).toBe(303);
    expect(back.headers.location).toBe("/");
    expect(cookieOf(back)).not.toBe(cookie);
    const sent = fetchMock.mock.calls[0][1].body;
    expect(fetchMock.mock.calls[0][0]).toBe("http://keycloak:8080/realms/test-realm/protocol/openid-connect/token");
    expect(sent.get("code_verifier")).toBeTruthy();

    const home = await call(handle, "GET", "/", cookieOf(back));
    expect(home.body).toContain('data-testid="demo-username">&lt;img src=x&gt;<');
    // The pre-login id no longer names a session, and the callback cannot be replayed.
    expect((await call(handle, "GET", "/", cookie)).body).toContain('data-testid="demo-sign-in"');
    const replay = await call(handle, "GET", `/signed-in?code=c&state=${params.get("state")}`, cookie);
    expect(replay.status).toBe(400);
  });

  it.each([
    ["an error from the IdP", (state: string) => `error=access_denied&state=${state}`, true, 400, "access_denied", true],
    ["a wrong state", () => "code=c&state=other", true, 400, "unknown sign-in", false],
    ["no session cookie", (state: string) => `code=c&state=${state}`, false, 400, "unknown sign-in", false],
  ])("refuses a callback with %s", async (_name, query, withCookie, status, message, answered) => {
    const handle = createDemoApp({ port: 4000, env })!;
    const { cookie, params } = await startSignIn(handle);
    const reply = await call(handle, "GET", `/signed-in?${query(params.get("state")!)}`, withCookie ? cookie : "");
    expect(reply.status).toBe(status);
    expect(reply.body).toContain(`data-testid="demo-error">${message}<`);
    // An answered sign-in is gone; a stray callback leaves it pending.
    stubTokenEndpoint(() => ({ status: 200, json: { id_token: idToken(validClaims(params.get("nonce")!)) } }));
    const again = await call(handle, "GET", `/signed-in?code=c&state=${params.get("state")}`, cookie);
    expect(again.status).toBe(answered ? 400 : 303);
  });

  it("starts each sign-in under a new session id", async () => {
    const handle = createDemoApp({ port: 4000, env })!;
    const first = await startSignIn(handle);
    const second = await call(handle, "GET", "/sign-in", first.cookie);
    expect(cookieOf(second)).not.toBe(first.cookie);
    // The first sign-in's id names nothing now.
    const back = await call(handle, "GET", `/signed-in?code=c&state=${first.params.get("state")}`, first.cookie);
    expect(back.status).toBe(400);
  });

  it.each([
    ["the token endpoint refuses the code", () => ({ status: 400, json: { error: "invalid_grant" } }), 502, "invalid_grant"],
    ["the nonce differs", () => ({ status: 200, json: { id_token: idToken(validClaims("other")) } }), 400, "not valid"],
    [
      "the token is for another client",
      (nonce: string) => ({ status: 200, json: { id_token: idToken({ ...validClaims(nonce), aud: "other" }) } }),
      400,
      "not valid",
    ],
    [
      "the token has expired",
      (nonce: string) => ({ status: 200, json: { id_token: idToken({ ...validClaims(nonce), exp: 1 }) } }),
      400,
      "not valid",
    ],
    [
      "another issuer made the token",
      (nonce: string) => ({ status: 200, json: { id_token: idToken({ ...validClaims(nonce), iss: "http://other.test/realms/x" }) } }),
      400,
      "not valid",
    ],
    [
      "the token has no expiry",
      (nonce: string) => ({ status: 200, json: { id_token: idToken({ ...validClaims(nonce), exp: undefined }) } }),
      400,
      "not valid",
    ],
    ["the answer has no ID token", () => ({ status: 200, json: { access_token: "a" } }), 400, "not valid"],
    [
      "the token names this client among others",
      (nonce: string) => ({ status: 200, json: { id_token: idToken({ ...validClaims(nonce), aud: ["other", "demo-app"] }) } }),
      303,
      "",
    ],
  ])("fails the sign-in when %s", async (_name, answer, status, message) => {
    const handle = createDemoApp({ port: 4000, env })!;
    const { cookie, params } = await startSignIn(handle);
    stubTokenEndpoint(() => answer(params.get("nonce")!));
    const reply = await call(handle, "GET", `/signed-in?code=c&state=${params.get("state")}`, cookie);
    expect(reply.status).toBe(status);
    expect(reply.body).toContain(message);
  });

  it("fails the sign-in when the token endpoint is unreachable", async () => {
    const handle = createDemoApp({ port: 4000, env })!;
    const { cookie, params } = await startSignIn(handle);
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("connect ECONNREFUSED"))));
    const reply = await call(handle, "GET", `/signed-in?code=c&state=${params.get("state")}`, cookie);
    expect(reply.status).toBe(502);
  });

  it("signs out through the IdP, and straight home without a session", async () => {
    const handle = createDemoApp({ port: 4000, env })!;
    expect((await call(handle, "POST", "/sign-out")).headers.location).toBe("/");

    const { cookie, params } = await startSignIn(handle);
    const token = idToken(validClaims(params.get("nonce")!));
    stubTokenEndpoint(() => ({ status: 200, json: { id_token: token } }));
    const back = await call(handle, "GET", `/signed-in?code=c&state=${params.get("state")}`, cookie);
    const out = await call(handle, "POST", "/sign-out", cookieOf(back));
    const logout = new URL(out.headers.location);
    expect(`${logout.origin}${logout.pathname}`).toBe(`${IDP}/protocol/openid-connect/logout`);
    expect(logout.searchParams.get("id_token_hint")).toBe(token);
    expect(logout.searchParams.get("post_logout_redirect_uri")).toBe(`${APP}/`);
  });

  it("leaves other routes to the fixture", () => {
    const handle = createDemoApp({ port: 4000, env })!;
    expect(handle({ method: "GET", url: "/health", headers: {} } as never, {} as never)).toBe(false);
    expect(handle({ method: "GET", url: "/sign-out", headers: {} } as never, {} as never)).toBe(false);
  });
});
