// Minimal relying-party endpoints for e2e. Not a real SP or OIDC client — no
// signature validation — just enough to prove a protocol response landed:
//   POST /acs       SAML POST-binding submission (decodes the SAMLResponse)
//   GET|POST /callback  OIDC redirect_uri (query or response_mode=form_post)
//   GET /frontchannel-logout  OIDC front-channel logout URL (records each sid)
//   GET /frontchannel-logouts  the sids logged out so far, as JSON
//   GET|POST /slo/<client>  SAML single logout (front-channel): accepts a
//       LogoutRequest and answers with a LogoutResponse to the IdP; also takes
//       the LogoutResponse that ends an SP-initiated logout
//   POST /slo-backchannel/<client>  SAML back-channel logout: records the
//       LogoutRequest and answers with a LogoutResponse body
//   GET /slo-initiate  an SP-initiated LogoutRequest for a client that
//       signed in through /acs, as a form (POST) or a redirect
//   GET /slo-log  every SAML logout message seen so far, as JSON
//   GET /sso-initiate  an SP-initiated AuthnRequest for a client, as a form
//       (POST) or a redirect; the realm URL is a parameter, since the fixture
//       does not know the edge it is reached through
// With DEMO_IDP_URL set it also serves the demo app (demo.mjs) at /.
import { createServer } from "node:http";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import { createDemoApp } from "./demo.mjs";

const PORT = Number(process.env.RP_PORT || 4001);
const demoApp = createDemoApp({ port: PORT });

function page(body) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Relying party</title></head><body>${body}</body></html>`;
}

// Escape any value that is echoed back into HTML. Callback parameters are
// attacker-influenceable in principle, and although this is a test-only mock,
// echoing them unescaped would be a reflected-XSS pattern nobody should copy.
function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Where the fixture may send a browser with a SAML message: the hosts the e2e
// specs reach the realm on. A BASE_URL on another host needs that host here too.
const IDP_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "edge", "keycloak"]);

// The SAML endpoint of a realm URL. The URL comes from a parameter or an
// unsigned message, and esc() does not make it safe to submit a form to (a
// javascript: URL has nothing to escape), so any other scheme or host throws.
function samlEndpoint(realmUrl) {
  const idp = new URL(realmUrl);
  if (!/^https?:$/.test(idp.protocol) || !IDP_HOSTS.has(idp.hostname)) throw new Error("not an allowed IdP");
  return `${idp.origin}${idp.pathname.replace(/\/$/, "")}/protocol/saml`;
}

const frontChannelLogouts = [];

// SAML single logout. Not a real SP: no signature check, and the XML is read
// with patterns, enough for the messages Keycloak sends.
const NS =
  'xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"';
const SUCCESS = "urn:oasis:names:tc:SAML:2.0:status:Success";

// Values are read out of the XML unescaped; esc() escapes them again where
// they go back into XML or HTML.
function unesc(value) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

function xmlText(xml, tag) {
  const m = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>([^<]*)<`).exec(xml);
  return m ? unesc(m[1]) : "";
}

function xmlAttr(xml, tag, name) {
  const m = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*\\b${name}="([^"]*)"`).exec(xml);
  return m ? unesc(m[1]) : "";
}

// The most recent sign-in per client, from the SAMLResponse posted to /acs.
const acsSessions = new Map();
// Every logout message seen, oldest first.
const sloLog = [];

function logoutRequestXml({ id, destination, issuer, nameId, sessionIndex }) {
  return (
    `<samlp:LogoutRequest ${NS} ID="${id}" Version="2.0" IssueInstant="${new Date().toISOString()}"` +
    ` Destination="${esc(destination)}"><saml:Issuer>${esc(issuer)}</saml:Issuer>` +
    `<saml:NameID>${esc(nameId)}</saml:NameID><samlp:SessionIndex>${esc(sessionIndex)}</samlp:SessionIndex>` +
    `</samlp:LogoutRequest>`
  );
}

function authnRequestXml({ id, destination, issuer, acs }) {
  return (
    `<samlp:AuthnRequest ${NS} ID="${id}" Version="2.0" IssueInstant="${new Date().toISOString()}"` +
    ` Destination="${esc(destination)}" AssertionConsumerServiceURL="${esc(acs)}"` +
    ` ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST">` +
    `<saml:Issuer>${esc(issuer)}</saml:Issuer></samlp:AuthnRequest>`
  );
}

function logoutResponseXml({ inResponseTo, destination, issuer, status }) {
  return (
    `<samlp:LogoutResponse ${NS} ID="ID_${randomUUID()}" Version="2.0" IssueInstant="${new Date().toISOString()}"` +
    ` InResponseTo="${esc(inResponseTo)}" Destination="${esc(destination)}">` +
    `<saml:Issuer>${esc(issuer)}</saml:Issuer><samlp:Status><samlp:StatusCode Value="${status}"/></samlp:Status>` +
    `</samlp:LogoutResponse>`
  );
}

const b64 = (xml) => Buffer.from(xml, "utf8").toString("base64");
const deflated = (xml) => deflateRawSync(Buffer.from(xml, "utf8")).toString("base64");

// Read a SAML message from the form (POST binding) or the query (redirect
// binding, which deflates it).
function samlMessage(params, binding) {
  const field = params.get("SAMLRequest") !== null ? "SAMLRequest" : "SAMLResponse";
  const raw = params.get(field);
  if (raw === null) return null;
  const bytes = Buffer.from(raw, "base64");
  let xml;
  try {
    xml = (binding === "REDIRECT" ? inflateRawSync(bytes) : bytes).toString("utf8");
  } catch {
    return null; // not deflated: no message
  }
  return { field, xml, relayState: params.get("RelayState") || "" };
}

// The message as the SP sends it to the IdP: an auto-submitting form, or a
// redirect. A JSON client (Accept: application/json) gets the same thing as
// data.
function sendToIdp(req, res, { binding, url, field, xml, relayState }) {
  const wantsJson = (req.headers.accept || "").includes("application/json");
  if (binding === "REDIRECT") {
    const target = new URL(url);
    target.searchParams.set(field, deflated(xml));
    if (relayState) target.searchParams.set("RelayState", relayState);
    if (wantsJson) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ binding, url: target.toString() }));
    } else {
      res.writeHead(302, { location: target.toString() });
      res.end();
    }
    return;
  }
  if (wantsJson) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ binding, url, [field]: b64(xml), relayState }));
    return;
  }
  const relay = relayState ? `<input type="hidden" name="RelayState" value="${esc(relayState)}">` : "";
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(
    `<!doctype html><html><body onload="document.forms[0].submit()">` +
      `<form method="post" action="${esc(url)}" data-testid="slo-form">` +
      `<input type="hidden" name="${field}" value="${b64(xml)}">${relay}` +
      `<noscript><button type="submit">Continue</button></noscript></form></body></html>`,
  );
}

function handleSlo(req, res, client, params, binding) {
  // A malformed message answers 400; it must not take the shared fixture down.
  try {
    handleSloUnsafe(req, res, client, params, binding);
  } catch {
    if (!res.headersSent) res.writeHead(400, { "content-type": "text/plain" });
    res.end("bad SAML message, or an IdP that is not allowed (IDP_HOSTS)");
  }
}

function handleSloUnsafe(req, res, client, params, binding) {
  const message = samlMessage(params, binding);
  if (!message) {
    res.writeHead(400, { "content-type": "text/plain" });
    res.end("no SAMLRequest or SAMLResponse");
    return;
  }
  const { field, xml, relayState } = message;
  if (field === "SAMLResponse") {
    // The IdP's answer to a LogoutRequest this SP sent: the end of an
    // SP-initiated logout.
    sloLog.push({
      client,
      binding,
      kind: "LogoutResponse",
      inResponseTo: xmlAttr(xml, "LogoutResponse", "InResponseTo"),
      status: xmlAttr(xml, "StatusCode", "Value"),
      relayState,
    });
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      page(
        `<h1 data-testid="slo-title">Logged out</h1>` +
          `<div data-testid="slo-status">${esc(xmlAttr(xml, "StatusCode", "Value"))}</div>` +
          `<div data-testid="slo-relay-state">${esc(relayState)}</div>`,
      ),
    );
    return;
  }
  const id = xmlAttr(xml, "LogoutRequest", "ID");
  const issuer = xmlText(xml, "Issuer");
  // The IdP's single logout endpoint: the request's issuer is the realm URL.
  const url = samlEndpoint(issuer);
  sloLog.push({
    client,
    binding,
    kind: "LogoutRequest",
    id,
    issuer,
    destination: xmlAttr(xml, "LogoutRequest", "Destination"),
    nameId: xmlText(xml, "NameID"),
    sessionIndex: xmlText(xml, "SessionIndex"),
    relayState,
  });
  const answer = logoutResponseXml({
    inResponseTo: id,
    destination: url,
    issuer: client,
    status: SUCCESS,
  });
  sendToIdp(req, res, {
    binding,
    url,
    field: "SAMLResponse",
    xml: answer,
    relayState,
  });
}

// Reads a request body as text: at most 1 MB, and an aborted or failed request
// only answers 400 rather than throwing in the shared fixture.
const MAX_BODY = 1024 * 1024;
function readBody(req, res, onBody) {
  let raw = "";
  let done = false;
  const fail = (status, text) => {
    if (done) return;
    done = true;
    if (!res.headersSent) res.writeHead(status, { "content-type": "text/plain" });
    res.end(text);
    req.resume();
  };
  req.on("error", () => fail(400, "request error"));
  req.on("data", (chunk) => {
    if (done) return;
    raw += chunk;
    if (raw.length > MAX_BODY) fail(413, "body too large");
  });
  req.on("end", () => {
    if (done) return;
    done = true;
    try {
      onBody(raw);
    } catch {
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
      res.end("fixture error");
    }
  });
}

const server = createServer((req, res) => {
  if (demoApp?.(req, res)) return;
  if (req.method === "POST" && req.url === "/acs") {
    readBody(req, res, (raw) => {
      const params = new URLSearchParams(raw);
      const samlResponse = params.get("SAMLResponse") || "";
      const relayState = params.get("RelayState") || "";
      // Not a real SP: no signature check. It does require the shape of a
      // successful SAML response, the same checks saml.spec.ts makes.
      const decoded = Buffer.from(samlResponse, "base64").toString("utf8");
      const ok =
        /^(<\?xml[^>]*>)?\s*<samlp:Response\b/.test(decoded) &&
        /<samlp:StatusCode\b[^>]*\bValue="urn:oasis:names:tc:SAML:2\.0:status:Success"/.test(decoded) &&
        /<saml:Assertion\b/.test(decoded);
      const audience = xmlText(decoded, "Audience");
      const nameId = xmlText(decoded, "NameID");
      const sessionIndex = xmlAttr(decoded, "AuthnStatement", "SessionIndex");
      if (ok && audience) {
        acsSessions.set(audience, {
          idp: xmlText(decoded, "Issuer"),
          nameId,
          sessionIndex,
          binding: "POST",
        });
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        page(
          `<h1 data-testid="acs-title">ACS received</h1>` +
            `<div data-testid="saml-ok">${ok}</div>` +
            `<div data-testid="acs-audience">${esc(audience)}</div>` +
            `<div data-testid="relay-state">${esc(relayState)}</div>` +
            `<pre data-testid="saml-response" hidden>${esc(samlResponse.slice(0, 64))}</pre>`,
        ),
      );
    });
    return;
  }
  if (req.url && req.url.split("?")[0] === "/callback") {
    readBody(req, res, (raw) => {
      const query = new URL(req.url, "http://localhost").searchParams;
      const params = req.method === "POST" ? new URLSearchParams(raw) : query;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        page(
          `<h1 data-testid="callback-title">Callback received</h1>` +
            `<div data-testid="callback-method">${esc(req.method)}</div>` +
            `<div data-testid="callback-code">${esc(params.get("code") || "")}</div>` +
            `<div data-testid="callback-state">${esc(params.get("state") || "")}</div>` +
            `<div data-testid="callback-error">${esc(params.get("error") || "")}</div>`,
        ),
      );
    });
    return;
  }
  if (req.method === "GET" && req.url && req.url.split("?")[0] === "/frontchannel-logout") {
    // Keycloak loads this in a hidden iframe with iss and sid.
    const query = new URL(req.url, "http://localhost").searchParams;
    frontChannelLogouts.push({ iss: query.get("iss") || "", sid: query.get("sid") || "" });
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(page(`<h1>Logged out</h1>`));
    return;
  }
  if (req.method === "GET" && req.url === "/frontchannel-logouts") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(frontChannelLogouts));
    return;
  }
  const sloPath = (req.url || "").split("?")[0];
  const sloMatch = /^\/slo\/([\w-]+)$/.exec(sloPath);
  if (sloMatch && req.method === "GET") {
    handleSlo(req, res, sloMatch[1], new URL(req.url, "http://localhost").searchParams, "REDIRECT");
    return;
  }
  if (sloMatch && req.method === "POST") {
    readBody(req, res, (raw) => handleSlo(req, res, sloMatch[1], new URLSearchParams(raw), "POST"));
    return;
  }
  const backchannel = /^\/slo-backchannel\/([\w-]+)$/.exec(sloPath);
  if (backchannel && req.method === "POST") {
    readBody(req, res, (raw) => {
      const message = samlMessage(new URLSearchParams(raw), "POST");
      if (!message || message.field !== "SAMLRequest") {
        res.writeHead(400, { "content-type": "text/plain" });
        res.end("no SAMLRequest");
        return;
      }
      const id = xmlAttr(message.xml, "LogoutRequest", "ID");
      const issuer = xmlText(message.xml, "Issuer");
      sloLog.push({
        client: backchannel[1],
        binding: "BACKCHANNEL",
        kind: "LogoutRequest",
        id,
        issuer,
        destination: xmlAttr(message.xml, "LogoutRequest", "Destination"),
        nameId: xmlText(message.xml, "NameID"),
        sessionIndex: xmlText(message.xml, "SessionIndex"),
        relayState: message.relayState,
      });
      res.writeHead(200, { "content-type": "application/xml" });
      res.end(
        logoutResponseXml({
          inResponseTo: id,
          destination: `${issuer}/protocol/saml`,
          issuer: backchannel[1],
          status: SUCCESS,
        }),
      );
    });
    return;
  }
  if (req.method === "GET" && sloPath === "/slo-initiate") {
    // ?client=<id>&binding=POST|REDIRECT[&relayState=...][&sessionIndex=...]:
    // the LogoutRequest an SP sends the IdP for the user it signed in last.
    const query = new URL(req.url, "http://localhost").searchParams;
    const client = query.get("client") || "";
    const session = acsSessions.get(client);
    if (!session) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end(`no sign-in recorded for ${client}`);
      return;
    }
    const binding = query.get("binding") === "REDIRECT" ? "REDIRECT" : "POST";
    try {
      const url = samlEndpoint(session.idp);
      const xml = logoutRequestXml({
        id: `ID_${randomUUID()}`,
        destination: url,
        issuer: client,
        nameId: session.nameId,
        sessionIndex: query.get("sessionIndex") ?? session.sessionIndex,
      });
      sendToIdp(req, res, { binding, url, field: "SAMLRequest", xml, relayState: query.get("relayState") || "" });
    } catch {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("the recorded IdP URL is not usable");
    }
    return;
  }
  if (req.method === "GET" && sloPath === "/sso-initiate") {
    // ?client=<id>&idp=<realm URL>&binding=POST|REDIRECT[&relayState=...]: the
    // AuthnRequest an SP sends the IdP to start a sign-in. Its assertion
    // consumer URL is this fixture's /acs, which the realm import allows.
    const query = new URL(req.url, "http://localhost").searchParams;
    try {
      const url = samlEndpoint(query.get("idp") || "");
      const xml = authnRequestXml({
        id: `ID_${randomUUID()}`,
        destination: url,
        issuer: query.get("client") || "",
        acs: `http://localhost:${PORT}/acs`,
      });
      const binding = query.get("binding") === "POST" ? "POST" : "REDIRECT";
      sendToIdp(req, res, { binding, url, field: "SAMLRequest", xml, relayState: query.get("relayState") || "" });
    } catch {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("idp must be the realm's http(s) URL on an allowed host (IDP_HOSTS)");
    }
    return;
  }
  if (req.method === "GET" && sloPath === "/slo-log") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(sloLog));
    return;
  }
  if (req.method === "DELETE" && sloPath === "/slo-log") {
    sloLog.length = 0;
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    // "service" lets the e2e global setup tell this fixture from anything else on
    // the port; it checks the string (e2e/global-setup.ts, RP_SERVICE).
    res.end(JSON.stringify({ status: "ok", service: "unstyled-e2e-relying-party" }));
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});

server.listen(PORT, () => {
  console.log(`Relying-party fixture (SAML ACS, OIDC callback${demoApp ? ", demo app" : ""}) listening on http://localhost:${PORT}`);
});
