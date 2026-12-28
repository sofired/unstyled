import { test, expect } from "@playwright/test";
import * as client from "openid-client";
import {
  BASE_URL,
  CLIENT_ID,
  CLIENT_SECRET,
  TEST_USER,
} from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// What of ours this proves: the filters leave Keycloak's protocol responses
// alone. An unmodified OIDC client library (openid-client) completes an
// Authorization Code + PKCE flow with strict issuer and token validation, so
// the JSON login's redirect carries a code the client can redeem, and the
// /token and userinfo responses that pass the filters are still valid. Keycloak's
// own OIDC conformance is Keycloak's.
test.describe("openid-client interoperability", () => {
  test("discovery, PKCE authorization code grant, and token validation", async ({ request }) => {
    // Strict discovery — openid-client verifies the document's issuer matches
    // the URL it was asked to discover.
    const config = await client.discovery(
      new URL(`${BASE_URL}/realms/test-realm`),
      CLIENT_ID,
      CLIENT_SECRET,
      undefined,
      // The test harness runs over http://localhost; production is HTTPS.
      BASE_URL.startsWith("https:") ? undefined : { execute: [client.allowInsecureRequests] },
    );
    expect(config.serverMetadata().issuer).toBe(`${BASE_URL}/realms/test-realm`);

    const codeVerifier = client.randomPKCECodeVerifier();
    const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
    const state = client.randomState();
    const redirectUri = `${BASE_URL}/auth/callback`;

    const authorizationUrl = client.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri,
      scope: "openid profile email",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state,
    });
    expect(authorizationUrl.origin).toBe(BASE_URL);

    // Drive the login as a JSON client to obtain the authorization code.
    // (A browser user would do this via the login SPA; the resulting code is
    // identical.) The Playwright request context supplies the cookie jar.
    const authRes = await request.get(
      `${authorizationUrl.pathname}${authorizationUrl.search}`,
      { maxRedirects: 0 },
    );
    expect(authRes.status()).toBe(200);
    const loginPage = await authRes.json();
    assertValidLoginPayload(loginPage);

    const submitRes = await request.post(loginPage.actionUrl as string, {
      form: { username: TEST_USER.username, password: TEST_USER.password },
      maxRedirects: 0,
    });
    expect(submitRes.status(), await submitRes.text()).toBe(200);
    const terminal = await submitRes.json();
    expect(terminal.redirect, JSON.stringify(terminal)).toEqual(expect.any(String));
    const callbackUrl = new URL(terminal.redirect as string);
    expect(callbackUrl.searchParams.get("state")).toBe(state);

    // openid-client performs the token exchange itself (client auth + PKCE
    // verifier) and validates the returned tokens against the discovered
    // JWKS and issuer.
    const tokens = await client.authorizationCodeGrant(config, callbackUrl, {
      pkceCodeVerifier: codeVerifier,
      expectedState: state,
    });

    expect(tokens.access_token).toBeTruthy();
    const claims = tokens.claims();
    expect(claims?.iss).toBe(`${BASE_URL}/realms/test-realm`);
    expect(claims?.aud).toBeTruthy();

    // The validated userinfo endpoint (also on the public origin) round-trips.
    const userinfo = await client.fetchUserInfo(config, tokens.access_token, claims!.sub);
    expect(userinfo.preferred_username).toBe(TEST_USER.username);
  });
});
