import { test, expect, type APIRequestContext, type APIResponse } from "@playwright/test";
import { REALM, BASE_URL, keycloakVersion } from "./helpers.js";
import {
  BACKCHANNEL_SP_URL,
  SAML_ENDPOINT,
  SP_URL,
  SUCCESS,
  answerLogoutRequest,
  clearSpLog,
  confirmLogout,
  decode,
  hasSsoSession,
  inflateQuery,
  newClient,
  pageOf,
  sendToIdp,
  signIn,
  spLog,
  spLogoutRequest,
  xmlAttr,
  xmlText,
} from "./saml-logout.js";

// SAML single logout is ordinary traffic under /realms/*/protocol/saml;
// Unstyled adds no routes. What these tests prove is that the exchange works
// through the provider and its filters: Keycloak's POST pages reach a JSON client as saml-post-form
// (carrying SAMLRequest for a LogoutRequest to another SP, SAMLResponse for the
// LogoutResponse back to the initiating one), RelayState survives, a redirect-
// binding reply is handed over as {redirect}, and Keycloak's back-channel
// request reaches an SP behind it.
//
// The SP is the relying-party fixture. Each test signs in with a cookie jar of
// its own, so an SSO session never leaks from one test to the next.

const IDP = `${BASE_URL}/realms/${REALM}`;
const RELAY = "https://app.example.com/signed-out?tab=2&x=a b";

let client: APIRequestContext;

test.beforeEach(async () => {
  client = await newClient();
  await clearSpLog();
  await clearSpLog(BACKCHANNEL_SP_URL);
});

test.afterEach(async () => {
  await client.dispose();
});

test.describe("SP-initiated single logout", () => {
  for (const binding of ["POST", "REDIRECT"] as const) {
    test(`${binding}-binding LogoutRequest: the LogoutResponse comes back as saml-post-form with RelayState`, async () => {
      const sessionIndex = await signIn(client, "saml-test");
      const request = await spLogoutRequest("saml-test-client", binding, { relayState: RELAY });
      // The fixture builds the LogoutRequest the way the binding requires.
      expect(request.binding).toBe(binding);
      const requestXml = binding === "POST" ? decode(request.SAMLRequest!) : inflateQuery(request.url, "SAMLRequest");
      expect(xmlText(requestXml, "SessionIndex")).toBe(sessionIndex);
      // No signature: saml-test-client has saml.client.signature=false.
      expect(requestXml).not.toContain("Signature");

      const page = await pageOf(await sendToIdp(client, request));

      expect(page).toMatchObject({ page: "saml-post-form", handoff: "spa", realm: REALM, clientId: "saml-test-client" });
      // saml-test-client has saml.force.post.binding and a POST SLO URL, so
      // Keycloak answers by POST whatever binding the request used.
      expect(page.samlPost).toMatchObject({ url: `${SP_URL}/slo/saml-test-client`, binding: "POST", relayState: RELAY });
      expect(page.samlPost.SAMLRequest).toBeUndefined();
      const responseXml = decode(page.samlPost.SAMLResponse);
      expect(responseXml).toMatch(/^(<\?xml[^>]*>)?\s*<samlp:LogoutResponse\b/);
      expect(xmlAttr(responseXml, "StatusCode", "Value")).toBe(SUCCESS);
      expect(xmlAttr(responseXml, "LogoutResponse", "InResponseTo")).toBe(xmlAttr(requestXml, "LogoutRequest", "ID"));
      expect(xmlAttr(responseXml, "LogoutResponse", "Destination")).toBe(`${SP_URL}/slo/saml-test-client`);
      // Keycloak signs its answer.
      expect(responseXml).toContain("Signature");

      // The SSO session is gone.
      expect(await hasSsoSession(client, "saml-test")).toBe(false);
    });
  }

  test("a LogoutRequest without a RelayState is accepted, and the LogoutResponse carries none", async () => {
    await signIn(client, "saml-test");

    const page = await pageOf(await sendToIdp(client, await spLogoutRequest("saml-test-client", "POST")));

    expect(page.page).toBe("saml-post-form");
    expect(page.samlPost.SAMLResponse).toBeTruthy();
    expect(page.samlPost).not.toHaveProperty("relayState");
  });

  test("a client that takes the redirect binding gets its LogoutResponse as a redirect", async () => {
    await signIn(client, "saml-redirect");

    const result = await pageOf(await sendToIdp(client, await spLogoutRequest("saml-redirect-client", "REDIRECT", { relayState: "rr" })));

    // A terminal redirect reaches a JSON client as data.
    expect(Object.keys(result)).toEqual(["redirect"]);
    const target = new URL(result.redirect);
    expect(`${target.origin}${target.pathname}`).toBe(`${SP_URL}/slo/saml-redirect-client`);
    expect(target.searchParams.get("RelayState")).toBe("rr");
    expect(xmlAttr(inflateQuery(result.redirect, "SAMLResponse"), "StatusCode", "Value")).toBe(SUCCESS);
    expect(await hasSsoSession(client, "saml-redirect")).toBe(false);
  });

  test("with another SAML client signed in, the LogoutRequest to it reaches the SPA as saml-post-form carrying SAMLRequest", async () => {
    await signIn(client, "saml-test");
    const peerSession = await signIn(client, "saml-peer");

    const toPeer = await pageOf(await sendToIdp(client, await spLogoutRequest("saml-test-client", "POST", { relayState: RELAY })));

    // Keycloak asks the peer to log out first, through the browser.
    expect(toPeer).toMatchObject({ page: "saml-post-form", handoff: "spa" });
    expect(toPeer.samlPost).toMatchObject({ url: `${SP_URL}/slo/saml-peer-client`, binding: "POST" });
    expect(toPeer.samlPost.SAMLResponse).toBeUndefined();
    const requestXml = decode(toPeer.samlPost.SAMLRequest);
    expect(requestXml).toMatch(/^(<\?xml[^>]*>)?\s*<samlp:LogoutRequest\b/);
    expect(xmlAttr(requestXml, "LogoutRequest", "Destination")).toBe(`${SP_URL}/slo/saml-peer-client`);
    // The public origin, not Keycloak's internal address, names the IdP.
    expect(xmlText(requestXml, "Issuer")).toBe(IDP);
    expect(xmlText(requestXml, "NameID")).toBe("testuser");
    expect(xmlText(requestXml, "SessionIndex")).toBe(peerSession);

    // The peer answers; Keycloak then answers the SP that started the logout.
    const fromPeer = await answerLogoutRequest(toPeer);
    expect(fromPeer.url).toBe(`${IDP}/protocol/saml`);
    const done = await pageOf(await sendToIdp(client, fromPeer));

    expect(done).toMatchObject({ page: "saml-post-form", handoff: "spa", clientId: "saml-peer-client" });
    expect(done.samlPost).toMatchObject({ url: `${SP_URL}/slo/saml-test-client`, relayState: RELAY });
    expect(xmlAttr(decode(done.samlPost.SAMLResponse), "StatusCode", "Value")).toBe(SUCCESS);
    expect(await spLog()).toEqual([expect.objectContaining({ client: "saml-peer-client", kind: "LogoutRequest", nameId: "testuser", sessionIndex: peerSession })]);
    expect(await hasSsoSession(client, "saml-test")).toBe(false);
    expect(await hasSsoSession(client, "saml-peer")).toBe(false);
  });
});

test.describe("IdP-initiated single logout", () => {
  test("ending the SSO session sends each SAML client a LogoutRequest as saml-post-form carrying SAMLRequest", async () => {
    const sessions = new Map([
      ["saml-test-client", await signIn(client, "saml-test")],
      ["saml-peer-client", await signIn(client, "saml-peer")],
    ]);

    let page = await confirmLogout(client);
    const asked: string[] = [];
    // One LogoutRequest per SAML client, each answered before the next.
    while (page.page === "saml-post-form" && page.samlPost.SAMLRequest) {
      const requestXml = decode(page.samlPost.SAMLRequest);
      const spClient = new URL(page.samlPost.url).pathname.split("/").pop()!;
      asked.push(spClient);
      expect(page.handoff).toBe("spa");
      // No RelayState in either direction: the SP's LogoutResponse below goes
      // back without one, and the logout still completes.
      expect(page.samlPost).not.toHaveProperty("relayState");
      expect(xmlAttr(requestXml, "LogoutRequest", "Destination")).toBe(page.samlPost.url);
      expect(xmlText(requestXml, "Issuer")).toBe(IDP);
      expect(xmlText(requestXml, "SessionIndex")).toBe(sessions.get(spClient));
      page = await pageOf(await sendToIdp(client, await answerLogoutRequest(page)));
    }

    expect(asked.sort()).toEqual(["saml-peer-client", "saml-test-client"]);
    // Both SPs answered; the logout ends on Keycloak's "You are logged out"
    // page, not another SAML message.
    expect(page).toMatchObject({ page: "info", handoff: "spa", messages: [{ text: "You are logged out", type: "success" }] });
    expect(await hasSsoSession(client, "saml-test")).toBe(false);
    expect(await hasSsoSession(client, "saml-peer")).toBe(false);
  });
});

test.describe("RP-initiated single logout", () => {
  // The OIDC client's post-logout redirect URI is the fixture SPA's logged-out
  // view. It has no front-channel URL and no logout confirmation, so the
  // chain is SAML hops only.
  const LOGGED_OUT = `${BASE_URL}/login?loggedout=1`;
  const STATE = "st &=/1";

  test("client_id, post_logout_redirect_uri and state: after the last SAML client answers, the JSON client gets {redirect} to the logged-out view with state", async () => {
    await signIn(client, "saml-test");
    await signIn(client, "saml-peer");

    let page = await confirmLogout(client, { client_id: "spa-logout-app", post_logout_redirect_uri: LOGGED_OUT, state: STATE });
    const asked: string[] = [];
    // At most one hop per SAML client, and a spare, so a chain that never ends fails here.
    for (let hop = 0; hop < 5 && page.page === "saml-post-form" && page.samlPost.SAMLRequest; hop++) {
      asked.push(new URL(page.samlPost.url).pathname.split("/").pop()!);
      page = await pageOf(await sendToIdp(client, await answerLogoutRequest(page)));
    }

    expect(asked.sort()).toEqual(["saml-peer-client", "saml-test-client"]);
    // Not the info page: the final payload is only the redirect.
    expect(Object.keys(page)).toEqual(["redirect"]);
    const target = new URL(page.redirect);
    expect(`${target.origin}${target.pathname}`).toBe(`${BASE_URL}/login`);
    expect(target.searchParams.get("loggedout")).toBe("1");
    expect(target.searchParams.get("state")).toBe(STATE);
    expect(await hasSsoSession(client, "saml-test")).toBe(false);
    expect(await hasSsoSession(client, "saml-peer")).toBe(false);
  });
});

test.describe("Back-channel single logout", () => {
  test("Keycloak sends the LogoutRequest to a back-channel client's SLO URL during an IdP-initiated logout", async () => {
    const sessionIndex = await signIn(client, "saml-backchannel");

    const result = await confirmLogout(client);

    // Nothing for the browser to relay: the SP was told server to server.
    expect(result.page).not.toBe("saml-post-form");
    await expect.poll(() => spLog(BACKCHANNEL_SP_URL)).toEqual([
      expect.objectContaining({
        client: "saml-backchannel-client",
        binding: "BACKCHANNEL",
        kind: "LogoutRequest",
        nameId: "testuser",
        sessionIndex,
        issuer: expect.stringMatching(/^http:\/\/[^/]+\/realms\/test-realm$/),
      }),
    ]);
    expect(await hasSsoSession(client, "saml-backchannel")).toBe(false);
  });

  test("an SP-initiated logout also notifies the back-channel client, then answers the initiating SP", async () => {
    await signIn(client, "saml-test");
    const sessionIndex = await signIn(client, "saml-backchannel");

    const page = await pageOf(await sendToIdp(client, await spLogoutRequest("saml-test-client", "POST", { relayState: RELAY })));

    // No browser hop for the back-channel client: the answer is already the
    // LogoutResponse for the initiating SP.
    expect(page.samlPost).toMatchObject({ url: `${SP_URL}/slo/saml-test-client`, relayState: RELAY });
    expect(xmlAttr(decode(page.samlPost.SAMLResponse), "StatusCode", "Value")).toBe(SUCCESS);
    await expect.poll(() => spLog(BACKCHANNEL_SP_URL)).toEqual([expect.objectContaining({ client: "saml-backchannel-client", sessionIndex })]);
    expect(await hasSsoSession(client, "saml-backchannel")).toBe(false);
  });
});

test.describe("single logout failures", () => {
  const rejected = async (response: APIResponse) => {
    // Keycloak answers 400 and the provider leaves it alone; it is not a contract page.
    const seen = { status: response.status(), body: await response.text() };
    if (seen.status !== 400 || seen.body !== '{"error":"Invalid Request"}') {
      throw new Error(`expected 400 Invalid Request, got ${JSON.stringify(seen).slice(0, 600)}`);
    }
  };

  test("the artifact binding is rejected", async () => {
    await signIn(client, "saml-test");

    // saml-test-client has saml.artifact.binding=false; Unstyled does not widen it.
    await rejected(await client.post(SAML_ENDPOINT, { form: { SAMLart: "AAQAAA==" }, maxRedirects: 0 }));
    await rejected(await client.get(`${SAML_ENDPOINT}?SAMLart=AAQAAA%3D%3D`, { maxRedirects: 0 }));
    expect(await hasSsoSession(client, "saml-test")).toBe(true);
  });

  test("a redirect-binding LogoutRequest that is not deflated is rejected and ends nothing", async () => {
    await signIn(client, "saml-test");
    const request = await spLogoutRequest("saml-test-client", "POST");
    // The POST binding's base64 XML, sent where the redirect binding wants it deflated.
    const query = new URLSearchParams({ SAMLRequest: request.SAMLRequest! });

    await rejected(await client.get(`${SAML_ENDPOINT}?${query}`, { maxRedirects: 0 }));

    expect(await hasSsoSession(client, "saml-test")).toBe(true);
  });

  test("a request with no SAML message is rejected", async () => {
    await rejected(await client.get(SAML_ENDPOINT, { maxRedirects: 0 }));
    await rejected(await client.post(SAML_ENDPOINT, { form: { RelayState: "x" }, maxRedirects: 0 }));
  });

  test("a LogoutRequest without the user's SSO cookie, for a client with saml.client.signature off: refused on 26.8, ends the SessionIndex's session on 26.6", async () => {
    // Keycloak's own behaviour, pinned per minor so a change shows up here.
    // 26.7 is not recorded: either outcome passes.
    const { major, minor } = await keycloakVersion();
    await signIn(client, "saml-test");
    const request = await spLogoutRequest("saml-test-client", "POST");
    const stranger = await newClient();
    let refused: boolean;
    try {
      const response = await sendToIdp(stranger, request);
      refused = response.status() === 400;
      if (refused) {
        await rejected(response);
      } else {
        const page = await pageOf(response);
        expect(page.page).toBe("saml-post-form");
        expect(xmlAttr(decode(page.samlPost.SAMLResponse), "StatusCode", "Value")).toBe(SUCCESS);
      }
    } finally {
      await stranger.dispose();
    }
    // Pinned on the recorded minors; a later major is taken to keep 26.8's refusal.
    if (major > 26 || (major === 26 && minor >= 8)) expect(refused, "26.8 and later refuse").toBe(true);
    if (major === 26 && minor <= 6) expect(refused, "26.6 answers success").toBe(false);
    // Whichever it was, the user's session is in the state the answer implies.
    expect(await hasSsoSession(client, "saml-test")).toBe(refused);
  });

  test("a LogoutResponse when no logout is in progress is rejected, whether or not it carries a RelayState", async () => {
    await signIn(client, "saml-test");
    // Any LogoutResponse: Keycloak finds nothing to resume.
    const logoutResponse = Buffer.from(
      `<samlp:LogoutResponse xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="ID_1" Version="2.0" IssueInstant="2026-01-01T00:00:00Z" InResponseTo="ID_2"><saml:Issuer>saml-test-client</saml:Issuer><samlp:Status><samlp:StatusCode Value="${SUCCESS}"/></samlp:Status></samlp:LogoutResponse>`,
    ).toString("base64");

    await rejected(await client.post(SAML_ENDPOINT, { form: { SAMLResponse: logoutResponse }, maxRedirects: 0 }));
    await rejected(await client.post(SAML_ENDPOINT, { form: { SAMLResponse: logoutResponse, RelayState: "not-a-logout" }, maxRedirects: 0 }));
    expect(await hasSsoSession(client, "saml-test")).toBe(true);
  });
});
