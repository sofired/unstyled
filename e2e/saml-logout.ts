import { expect, request as playwrightRequest, type APIRequestContext, type APIResponse } from "@playwright/test";
import { inflateRawSync } from "node:zlib";
import { BASE_URL, REALM, TEST_USER, contractFormData } from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// Shared by the SAML single logout specs: the relying-party fixture is the SP
// (it builds LogoutRequests, answers them, and records what it receives), and
// these helpers drive a JSON client through Keycloak's side of the exchange.

/** The SP fixture the e2e run starts on the host: SAML ACS and SLO endpoints. */
export const SP_URL = "http://localhost:4001";
/**
 * The same fixture in the compose stack (compose/docker-compose.e2e.yml). Keycloak
 * sends back-channel LogoutRequests from its container, which reaches only
 * this one; the test reads what arrived through the published port.
 */
export const BACKCHANNEL_SP_URL = `http://localhost:${process.env.SAML_SP_HOST_PORT || "4002"}`;

export const SAML_ENDPOINT = `/realms/${REALM}/protocol/saml`;

export type Payload = Record<string, any>;

/** A message the fixture SP sends to the IdP: a form to POST or a URL to GET. */
export interface SpMessage {
  binding: "POST" | "REDIRECT";
  url: string;
  SAMLRequest?: string;
  SAMLResponse?: string;
  relayState?: string;
}

export interface LogEntry {
  client: string;
  binding: "POST" | "REDIRECT" | "BACKCHANNEL";
  kind: "LogoutRequest" | "LogoutResponse";
  id?: string;
  issuer?: string;
  destination?: string;
  nameId?: string;
  sessionIndex?: string;
  inResponseTo?: string;
  status?: string;
  relayState: string;
}

/** A client with its own cookie jar, asking for JSON like a programmatic client. */
export function newClient(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
}

export function xmlAttr(xml: string, tag: string, name: string): string {
  return new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*\\b${name}="([^"]*)"`).exec(xml)?.[1] ?? "";
}

export function xmlText(xml: string, tag: string): string {
  return new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>([^<]*)<`).exec(xml)?.[1] ?? "";
}

export const decode = (base64: string): string => Buffer.from(base64, "base64").toString("utf8");

/** A redirect-binding message: its query's SAMLRequest or SAMLResponse, inflated. */
export function inflateQuery(url: string, field: "SAMLRequest" | "SAMLResponse"): string {
  const value = new URL(url).searchParams.get(field);
  expect(value, `${field} in ${url}`).toBeTruthy();
  return inflateRawSync(Buffer.from(value!, "base64")).toString("utf8");
}

// Validate without narrowing the payload's type.
function checkPayload(payload: Payload): void {
  assertValidLoginPayload(payload);
}

export const SUCCESS = "urn:oasis:names:tc:SAML:2.0:status:Success";

/**
 * Sign the user in to a SAML client through IdP-initiated SSO and deliver the
 * SAMLResponse to the fixture's ACS, so the fixture knows the session (its
 * NameID and SessionIndex) and can send a LogoutRequest for it. Returns the
 * assertion's session index.
 */
export async function signIn(client: APIRequestContext, ssoName: string, relayState?: string): Promise<string> {
  const query = relayState === undefined ? "" : `?RelayState=${encodeURIComponent(relayState)}`;
  let page: Payload = await (await client.get(`/realms/${REALM}/protocol/saml/clients/${ssoName}${query}`, { maxRedirects: 0 })).json();
  checkPayload(page);
  if (page.page === "login") {
    page = await (
      await client.post(page.actionUrl, { form: { username: TEST_USER.username, password: TEST_USER.password }, maxRedirects: 0 })
    ).json();
    checkPayload(page);
  }
  // With an SSO session already in place (a second client), the first page is
  // the SAML POST page itself.
  expect(page.page).toBe("saml-post-form");
  const { url, SAMLResponse } = page.samlPost;
  const acs = await playwrightRequest.newContext();
  try {
    const res = await acs.post(url, { form: { SAMLResponse } });
    expect(await res.text()).toContain('<div data-testid="saml-ok">true</div>');
  } finally {
    await acs.dispose();
  }
  return xmlAttr(decode(SAMLResponse), "AuthnStatement", "SessionIndex");
}

/** Ask the fixture SP for the LogoutRequest it sends for the client's last sign-in. */
export async function spLogoutRequest(
  clientId: string,
  binding: "POST" | "REDIRECT",
  options: { relayState?: string } = {},
): Promise<SpMessage> {
  const params = new URLSearchParams({ client: clientId, binding });
  if (options.relayState) params.set("relayState", options.relayState);
  const sp = await playwrightRequest.newContext({ extraHTTPHeaders: { Accept: "application/json" } });
  try {
    const res = await sp.get(`${SP_URL}/slo-initiate?${params}`);
    expect(res.status()).toBe(200);
    return (await res.json()) as SpMessage;
  } finally {
    await sp.dispose();
  }
}

/** Deliver an SP message to the IdP through the edge, as the user's browser would. */
export function sendToIdp(client: APIRequestContext, message: SpMessage): Promise<APIResponse> {
  if (message.binding === "REDIRECT") return client.get(message.url, { maxRedirects: 0 });
  const form: Record<string, string> = {};
  if (message.SAMLRequest) form.SAMLRequest = message.SAMLRequest;
  if (message.SAMLResponse) form.SAMLResponse = message.SAMLResponse;
  if (message.relayState) form.RelayState = message.relayState;
  return client.post(message.url, { form, maxRedirects: 0 });
}

/** A contract page (or an out-of-scope redirect) from a response. */
export async function pageOf(response: APIResponse): Promise<Payload> {
  expect(response.status()).toBe(200);
  const payload = await response.json();
  if (!("redirect" in payload)) checkPayload(payload);
  return payload as Payload;
}

/**
 * Answer the LogoutRequest a saml-post-form page carries, as the fixture SP
 * does: POST it to the SP's SLO URL and get back the LogoutResponse for the IdP.
 */
export async function answerLogoutRequest(page: Payload): Promise<SpMessage> {
  const { url, SAMLRequest, relayState } = page.samlPost;
  const sp = await playwrightRequest.newContext({ extraHTTPHeaders: { Accept: "application/json" } });
  try {
    const form: Record<string, string> = { SAMLRequest };
    if (relayState) form.RelayState = relayState;
    const res = await sp.post(url, { form });
    expect(res.status()).toBe(200);
    return (await res.json()) as SpMessage;
  } finally {
    await sp.dispose();
  }
}

export async function spLog(baseUrl: string = SP_URL): Promise<LogEntry[]> {
  return (await (await fetch(`${baseUrl}/slo-log`)).json()) as LogEntry[];
}

export async function clearSpLog(baseUrl: string = SP_URL): Promise<void> {
  await fetch(`${baseUrl}/slo-log`, { method: "DELETE" });
}

/** True while the client's browser holds an SSO session for the SAML client. */
export async function hasSsoSession(client: APIRequestContext, ssoName: string): Promise<boolean> {
  // The Accept header is explicit so a browser context's cookies can be used too.
  const page = await (
    await client.get(`${BASE_URL}/realms/${REALM}/protocol/saml/clients/${ssoName}`, {
      maxRedirects: 0,
      headers: { Accept: "application/json" },
    })
  ).json();
  return page.page === "saml-post-form";
}

/**
 * Start a logout at the realm's logout endpoint, then confirm it. `query` is
 * what an application sends with it (`client_id`, `post_logout_redirect_uri`,
 * `state`); with none, the logout is the IdP-initiated one.
 */
export async function confirmLogout(client: APIRequestContext, query?: Record<string, string>): Promise<Payload> {
  const params = new URLSearchParams(query).toString();
  const search = params ? `?${params}` : "";
  const confirm = await pageOf(await client.get(`/realms/${REALM}/protocol/openid-connect/logout${search}`, { maxRedirects: 0 }));
  expect(confirm.page).toBe("logout-confirm");
  const form = { ...contractFormData(confirm, {}), [confirm.form.submitName]: confirm.form.submitValue };
  return pageOf(await client.post(confirm.actionUrl, { form, maxRedirects: 0 }));
}
