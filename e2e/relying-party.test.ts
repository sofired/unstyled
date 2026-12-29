import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Which IdP URLs the relying-party fixture sends a browser to. The realm URL
// comes from unsigned messages, so the fixture checks it. The SAML specs cover
// the real exchange with Keycloak.
const REALM_URL = "http://localhost:3000/realms/test-realm";
const REFUSED = [
  "javascript:alert(1)//",
  // An allowed host with another scheme.
  "javascript://localhost/%0aalert(1)//",
  "ftp://localhost/realms/x",
  "http://attacker.example/realms/x",
  "http://localhost@attacker.example/realms/x",
  "http://localhost.attacker.example/realms/x",
  "not a url",
];

let fixture: ChildProcess;
let base: string;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

beforeAll(async () => {
  const port = await freePort();
  base = `http://localhost:${port}`;
  fixture = spawn(process.execPath, [fileURLToPath(new URL("./fixtures/relying-party/server.mjs", import.meta.url))], {
    env: { ...process.env, RP_PORT: String(port), DEMO_IDP_URL: "" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  // Its first output is the line that says it is listening.
  await new Promise<void>((resolve, reject) => {
    fixture.stdout!.once("data", () => resolve());
    fixture.once("error", reject);
    fixture.once("exit", (code) => reject(new Error(`the fixture exited with ${code}`)));
  });
});

afterAll(() => {
  fixture?.kill();
});

const logoutRequest = (issuer: string) =>
  `<samlp:LogoutRequest ID="ID_1"><saml:Issuer>${issuer}</saml:Issuer></samlp:LogoutRequest>`;

const signInResponse = (issuer: string, audience: string) =>
  `<samlp:Response><saml:Issuer>${issuer}</saml:Issuer>` +
  `<samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/>` +
  `<saml:Assertion><saml:Audience>${audience}</saml:Audience></saml:Assertion></samlp:Response>`;

const post = (path: string, fields: Record<string, string>) =>
  fetch(`${base}${path}`, { method: "POST", body: new URLSearchParams(fields) });

/** What the fixture does with a realm URL on each route that sends the browser to the IdP. */
const routes: Record<string, (realmUrl: string) => Promise<Response>> = {
  "a LogoutRequest by POST": (realmUrl) =>
    post("/slo/client", { SAMLRequest: Buffer.from(logoutRequest(realmUrl)).toString("base64") }),
  "a LogoutRequest by redirect": (realmUrl) => {
    const query = new URLSearchParams({ SAMLRequest: deflateRawSync(logoutRequest(realmUrl)).toString("base64") });
    return fetch(`${base}/slo/client?${query}`, { redirect: "manual" });
  },
  "a logout started after a sign-in": async (realmUrl) => {
    await post("/acs", { SAMLResponse: Buffer.from(signInResponse(realmUrl, "client")).toString("base64") });
    return fetch(`${base}/slo-initiate?client=client&binding=POST`);
  },
  "a sign-in": (realmUrl) =>
    fetch(`${base}/sso-initiate?${new URLSearchParams({ client: "client", idp: realmUrl, binding: "POST" })}`),
};

describe.each(Object.entries(routes))("the relying-party fixture, given %s", (_name, send) => {
  it("sends the browser to the realm's SAML endpoint", async () => {
    const res = await send(REALM_URL);
    const target = res.headers.get("location") ?? /action="([^"]*)"/.exec(await res.text())?.[1];
    expect(target?.split("?")[0]).toBe(`${REALM_URL}/protocol/saml`);
  });

  it.each(REFUSED)("refuses %s", async (realmUrl) => {
    const res = await send(realmUrl);
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("<form");
  });
});
