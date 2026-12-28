// The demo app: an ordinary OIDC client that signs in through Keycloak, so
// the quick start shows a login handled by the fixture SPA without anyone
// typing an authorization URL. It knows nothing about Unstyled.
//   GET /            start page, or who is signed in
//   GET /sign-in     starts an authorization code flow with PKCE
//   GET /signed-in   the redirect_uri: exchanges the code for tokens
//   POST /sign-out   RP-initiated logout, back to /
//
// It runs only when DEMO_IDP_URL is set (the dev stack's demo-app service):
//   DEMO_IDP_URL           the realm URL the browser is sent to
//   DEMO_IDP_INTERNAL_URL  the realm URL this server calls for tokens
//                          (default: DEMO_IDP_URL)
//   DEMO_APP_URL           this app's public origin (default: http://localhost:<port>)
//   DEMO_CLIENT_SECRET     the demo-app client's secret (default: test-realm's)
//
// Not a production client: sessions live in memory, and the ID token's
// signature is not checked. The token comes straight from the token endpoint
// over the back channel, which OIDC Core (3.1.3.7) allows for a confidential
// client; its issuer, audience, expiry and nonce are checked.
import { createHash, randomBytes } from "node:crypto";

const CLIENT_ID = "demo-app";
const COOKIE = "demo_session";
const MAX_SESSIONS = 1000;

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const newId = () => b64url(randomBytes(16));

function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function page(title, body) {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<style>pre { white-space: pre-wrap; overflow-wrap: anywhere; }</style>` +
    `<title>${esc(title)}</title></head><body><main>${body}</main></body></html>`
  );
}

// The ID token's claims, if the realm issued it for this client, it is
// unexpired and it carries the nonce this sign-in sent; null otherwise.
function verifiedClaims(idToken, { issuer, nonce }, now = Date.now()) {
  let claims;
  try {
    claims = JSON.parse(Buffer.from(String(idToken).split(".")[1] || "", "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (claims?.iss !== issuer) return null;
  const audience = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
  if (!audience.includes(CLIENT_ID)) return null;
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= now) return null;
  if (claims.nonce !== nonce) return null;
  return claims;
}

export function createDemoApp({ port, env = process.env }) {
  if (!env.DEMO_IDP_URL) return null;
  // Parsed once here, so a bad value stops the fixture at start-up rather
  // than on a request.
  const idp = new URL(env.DEMO_IDP_URL).href.replace(/\/$/, "");
  const idpInternal = new URL(env.DEMO_IDP_INTERNAL_URL || idp).href.replace(/\/$/, "");
  const app = new URL(env.DEMO_APP_URL || `http://localhost:${port}`).origin;
  const clientSecret = env.DEMO_CLIENT_SECRET || "demo-app-secret";
  const redirectUri = `${app}/signed-in`;

  // session id -> { state, verifier, nonce } while signing in, then
  // { idToken, claims } once signed in.
  const sessions = new Map();

  function sessionId(req) {
    const match = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(req.headers.cookie || "");
    return match ? match[1] : null;
  }

  // Stores the session under a new id and sets the cookie to it.
  function save(res, value) {
    const id = newId();
    sessions.set(id, value);
    // Drop the oldest, so the map cannot grow without bound.
    if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    res.setHeader("set-cookie", `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax`);
  }

  function html(res, status, title, body) {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(page(title, body));
  }

  function failed(res, status, message) {
    html(
      res,
      status,
      "Demo app: sign-in failed",
      `<h1>Sign-in failed</h1><p role="alert" data-testid="demo-error">${esc(message)}</p>` +
        `<p><a href="/" data-testid="demo-start">Back to the start page</a></p>`,
    );
  }

  function redirect(res, location) {
    res.writeHead(303, { location, "cache-control": "no-store" });
    res.end();
  }

  function start(req, res) {
    const session = sessions.get(sessionId(req));
    if (session?.claims) {
      const { claims } = session;
      html(
        res,
        200,
        "Demo app: signed in",
        `<h1>Demo app</h1>` +
          `<p>Signed in as <strong data-testid="demo-username">${esc(claims.preferred_username || claims.sub)}</strong>.</p>` +
          `<p>Your ID token's claims:</p><pre data-testid="demo-claims">${esc(JSON.stringify(claims, null, 2))}</pre>` +
          `<form method="post" action="/sign-out"><button type="submit" data-testid="demo-sign-out">Sign out</button></form>`,
      );
      return;
    }
    html(
      res,
      200,
      "Demo app",
      `<h1>Demo app</h1>` +
        `<p>An ordinary OIDC client. Signing in sends you to Keycloak, which hands the login to the stack's login UI.</p>` +
        `<p><a href="/sign-in" data-testid="demo-sign-in">Sign in</a></p>`,
    );
  }

  function signIn(req, res) {
    const state = newId();
    const nonce = newId();
    const verifier = b64url(randomBytes(32));
    sessions.delete(sessionId(req));
    save(res, { state, nonce, verifier });
    const url = new URL(`${idp}/protocol/openid-connect/auth`);
    url.search = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid profile email",
      state,
      nonce,
      code_challenge: b64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
    }).toString();
    redirect(res, url.toString());
  }

  async function signedIn(req, res) {
    const query = new URL(req.url, app).searchParams;
    const id = sessionId(req);
    const pending = sessions.get(id);
    if (!pending?.state || query.get("state") !== pending.state) {
      failed(res, 400, "unknown sign-in");
      return;
    }
    // This sign-in is answered once, whatever the outcome.
    sessions.delete(id);
    if (query.get("error")) {
      failed(res, 400, query.get("error"));
      return;
    }
    let tokens;
    try {
      const response = await fetch(`${idpInternal}/protocol/openid-connect/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: query.get("code") || "",
          redirect_uri: redirectUri,
          client_id: CLIENT_ID,
          client_secret: clientSecret,
          code_verifier: pending.verifier,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      tokens = await response.json();
      if (!response.ok) throw new Error(tokens?.error || `token endpoint answered ${response.status}`);
    } catch (err) {
      failed(res, 502, err.message);
      return;
    }
    const claims = verifiedClaims(tokens.id_token, { issuer: idp, nonce: pending.nonce });
    if (!claims) {
      failed(res, 400, "the ID token is not valid for this sign-in");
      return;
    }
    save(res, { idToken: tokens.id_token, claims });
    redirect(res, "/");
  }

  function signOut(req, res) {
    req.resume(); // the form posts no fields
    const id = sessionId(req);
    const session = sessions.get(id);
    sessions.delete(id);
    if (!session?.idToken) {
      redirect(res, "/");
      return;
    }
    const url = new URL(`${idp}/protocol/openid-connect/logout`);
    url.search = new URLSearchParams({
      id_token_hint: session.idToken,
      post_logout_redirect_uri: `${app}/`,
    }).toString();
    redirect(res, url.toString());
  }

  const routes = {
    "GET /": start,
    "GET /sign-in": signIn,
    "GET /signed-in": signedIn,
    "POST /sign-out": signOut,
  };

  // Answers the request and returns true if it is one of the demo's routes.
  return function handle(req, res) {
    const route = routes[`${req.method} ${(req.url || "").split("?")[0]}`];
    if (!route) return false;
    const fail = () => {
      if (!res.headersSent) failed(res, 500, "the demo app failed");
      else res.end();
    };
    try {
      Promise.resolve(route(req, res)).catch(fail);
    } catch {
      fail();
    }
    return true;
  };
}
