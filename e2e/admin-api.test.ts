import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAdminSession, createRealmAdminApi, describeAdminError, parseKeycloakVersion } from "./admin-api.js";

// A stand-in Keycloak on a local port: each test sets the answer for a
// "METHOD path" key, and every request is recorded with its body.
type Answer = { status: number; body?: unknown; headers?: Record<string, string> };
let answers: Map<string, Answer>;
let requests: Array<{ key: string; authorization?: string; body: string }>;
let tokenRequests: number;
// The token endpoint's expires_in, and whether it answers at all.
let tokenLifetime: number;
let tokenHangs: boolean;
let server: Server;
let url: string;

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(data));
  });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const key = `${req.method} ${req.url}`;
    const body = await readBody(req);
    if (req.url === "/realms/master/protocol/openid-connect/token") {
      tokenRequests++;
      if (tokenHangs) return;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: `token-${tokenRequests}`, expires_in: tokenLifetime }));
      return;
    }
    requests.push({ key, authorization: req.headers.authorization, body });
    const answer = answers.get(key) ?? { status: 599, body: { error: `unexpected ${key}` } };
    res.writeHead(answer.status, { "content-type": "application/json", ...answer.headers });
    res.end(answer.body === undefined ? undefined : JSON.stringify(answer.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(
  () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
);

beforeEach(() => {
  answers = new Map();
  requests = [];
  tokenRequests = 0;
  tokenLifetime = 300;
  tokenHangs = false;
});

const session = () => createAdminSession({ keycloakUrl: url, realm: "default-realm", username: "admin", password: "admin" });
const api = () => createRealmAdminApi(session(), "r");

describe("createRealmAdminApi", () => {
  it("treats a 404 on delete as already gone", async () => {
    answers.set("DELETE /admin/realms/r/clients/c1", { status: 404, body: { error: "Could not find client" } });
    answers.set("DELETE /admin/realms/r/identity-provider/instances/i", { status: 404, body: { error: "not found" } });
    await expect(api().deleteClient("c1")).resolves.toBeUndefined();
    await expect(api().deleteIdentityProvider("i")).resolves.toBeUndefined();
  });

  it("rejects a 500 on delete with what Keycloak answered", async () => {
    answers.set("DELETE /admin/realms/r/clients/c1", { status: 500, body: { error: "boom" } });
    await expect(api().deleteClient("c1")).rejects.toThrow(/^HTTP 500: \{"error":"boom"\}$/);
  });

  it("answers undefined for an identity provider the realm does not have", async () => {
    answers.set("GET /admin/realms/r/identity-provider/instances/i", { status: 404, body: { error: "not found" } });
    await expect(api().findIdentityProvider("i")).resolves.toBeUndefined();
  });

  it("throws when the realm does not exist", async () => {
    answers.set("GET /admin/realms/r", { status: 404, body: { error: "Realm not found." } });
    await expect(api().readRealm()).rejects.toThrow(/Realm r does not exist/);
  });

  it("creates a client in the named realm, with no realm key in the body", async () => {
    answers.set("POST /admin/realms/r/clients/", { status: 201, headers: { location: `${url}/admin/realms/r/clients/new-id` } });
    await api().createClient({ clientId: "c", publicClient: true });
    expect(requests.map((r) => r.key)).toEqual(["POST /admin/realms/r/clients/"]);
    expect(JSON.parse(requests[0].body)).toEqual({ clientId: "c", publicClient: true });
  });

  it("sends a realm update as given", async () => {
    answers.set("PUT /admin/realms/r", { status: 204 });
    await api().updateRealm({ attributes: { x: "1" } });
    expect(JSON.parse(requests[0].body)).toEqual({ attributes: { x: "1" } });
  });
});

describe("parseKeycloakVersion", () => {
  it("reads MAJOR.MINOR from a release version", () => {
    expect(parseKeycloakVersion("26.8.2")).toEqual({ major: 26, minor: 8 });
    expect(parseKeycloakVersion("27.0")).toEqual({ major: 27, minor: 0 });
  });

  it("throws on a missing or unreadable version", () => {
    expect(() => parseKeycloakVersion(undefined)).toThrow(/no MAJOR.MINOR version/);
    expect(() => parseKeycloakVersion("")).toThrow(/no MAJOR.MINOR version/);
    expect(() => parseKeycloakVersion("nightly")).toThrow(/"nightly"/);
  });
});

describe("createAdminSession", () => {
  it("reuses the token, and signs in again after a 401", async () => {
    const admin = session();
    answers.set("GET /admin/realms/r", { status: 200, body: { realm: "r" } });
    const read = () => admin.call("Reading r", (c) => c.realms.findOne({ realm: "r" }));
    await read();
    await read();
    expect(tokenRequests).toBe(1);

    answers.set("GET /admin/realms/r", { status: 401, body: { error: "HTTP 401 Unauthorized" } });
    await expect(read()).rejects.toThrow(/^Reading r failed: HTTP 401/);
    answers.set("GET /admin/realms/r", { status: 200, body: { realm: "r" } });
    await read();
    expect(tokenRequests).toBe(2);
    expect(requests.at(-1)?.authorization).toBe("Bearer token-2");
  });

  it("drops the token after a 401 from any kind of call: a delete, and the realm adapter's", async () => {
    const admin = session();
    answers.set("DELETE /admin/realms/r/clients/c1", { status: 401, body: { error: "HTTP 401 Unauthorized" } });
    await expect(admin.callAllowingGone("Deleting c1", (c) => c.clients.del({ realm: "r", id: "c1" }))).rejects.toThrow(/HTTP 401/);
    expect(tokenRequests).toBe(1);

    answers.set("PUT /admin/realms/r", { status: 401, body: { error: "HTTP 401 Unauthorized" } });
    await expect(createRealmAdminApi(admin, "r").updateRealm({ verifyEmail: true })).rejects.toThrow(/HTTP 401/);
    expect(tokenRequests).toBe(2);

    answers.set("PUT /admin/realms/r", { status: 204 });
    await createRealmAdminApi(admin, "r").updateRealm({ verifyEmail: true });
    expect(tokenRequests).toBe(3);
    expect(requests.at(-1)?.authorization).toBe("Bearer token-3");
  });

  it("fetches a new token when the last one expires within 15 s", async () => {
    tokenLifetime = 15;
    const admin = session();
    expect(await admin.token()).toBe("token-1");
    expect(await admin.token()).toBe("token-2");
  });

  it("gives up on a token endpoint that does not answer", async () => {
    tokenHangs = true;
    const admin = createAdminSession({ keycloakUrl: url, realm: "r", username: "admin", password: "admin", timeoutMs: 200 });
    const started = Date.now();
    await expect(admin.token()).rejects.toThrow(/timeout|abort/i);
    expect(Date.now() - started).toBeLessThan(2_000);
  }, 3_000);

  it("names the step and the cause of an error that is not an HTTP answer", () => {
    const error = new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
    expect(describeAdminError(error)).toBe("TypeError: fetch failed (cause: Error: connect ECONNREFUSED)");
  });
});
