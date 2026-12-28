import type { JsonLoginPayload, UnavailablePage } from "@sofired/unstyled-keycloak-contract";
import { checkRealmUrl, checkTerminalUrl, RefusedValueError, type CheckedValue } from "./urls.js";

/** A page the SPA renders: every page but the `handoff: "browser"` variants and `unavailable`. */
export type SpaPage = Exclude<JsonLoginPayload, { handoff: "browser" } | { page: "unavailable" }> & { handoff: "spa" };

/** The SPA page with the alias `P`, such as `PageOf<"otp">`. */
export type PageOf<P extends SpaPage["page"]> = Extract<SpaPage, { page: P }>;

/** The contract versions this helper reads. A payload without `contractVersion` is `json-login-v1`. */
export const SUPPORTED_CONTRACT_VERSIONS: readonly string[] = ["json-login-v1"];

/** Why a response could not be read as a step. */
export type FailureReason =
  /** An error status with no JSON body: an edge, CDN or proxy answered. Retry or start again. */
  | "http-status"
  /** A success status that is not JSON, such as Keycloak's HTML: the realm's login theme does not enable the contract. */
  | "not-json"
  /** JSON that is neither a page, a terminal step nor Keycloak's `{ "error" }`. */
  | "invalid-body";

/** What a fetch of a login step came to. Branch on `kind`. */
export type Step =
  /** A page the SPA renders (`handoff: "spa"`). Its `actionUrl` is checked; its `links` are the SPA's to check. */
  | { kind: "page"; page: SpaPage }
  /**
   * A page Keycloak renders itself (`handoff: "browser"`). Navigate the top
   * level to `browserUrl`, which is checked; without one, show the page's
   * `messages` and let the user start again.
   */
  | { kind: "browser"; page: JsonLoginPayload; browserUrl?: URL }
  /** The provider could not give a complete page: show why. `status` is 5xx for `render_failed`. */
  | { kind: "unavailable"; page: UnavailablePage; status: number }
  /** The login is over: send the top level to `url`. */
  | { kind: "redirect"; url: URL }
  /** The login is over: post `fields` to `url` from the top level. */
  | { kind: "form-post"; url: URL; fields: Record<string, string> }
  /** Keycloak's own `{ "error": message }`: nothing to continue from. */
  | { kind: "keycloak-error"; status: number; message: string }
  /**
   * A contract version this helper does not read. Nothing in the payload is
   * interpreted. Navigate to `browserUrl` if there is one (it is checked),
   * otherwise show an error that names `version`.
   */
  | { kind: "unsupported-contract"; version: unknown; browserUrl?: URL }
  /** A URL failed its check (`value` names it); the helper does not fetch, post to or navigate to it. */
  | { kind: "refused"; value: CheckedValue; reason: string }
  /** No step could be read from the answer. */
  | { kind: "failure"; reason: FailureReason; status?: number; cause?: unknown };

type Body = Record<string, unknown>;

function isObject(value: unknown): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Turns a step's response into a `Step`. It checks a page's `actionUrl` and
 * `browserUrl`, the terminal URLs and where the fetch's redirects ended. A
 * page's `links` are not checked: check each with `checkRealmUrl` before
 * following it.
 */
export async function readStep(response: Response, origin: string): Promise<Step> {
  // fetch follows redirects; where it ended must still be Keycloak's realms path.
  if (response.url !== "") {
    try {
      checkRealmUrl(response.url, "response.url", origin);
    } catch (err) {
      return refused(err);
    }
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!/^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(contentType.trim())) {
    return { kind: "failure", reason: response.ok ? "not-json" : "http-status", status: response.status };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (cause) {
    return { kind: "failure", reason: response.ok ? "invalid-body" : "http-status", status: response.status, cause };
  }
  try {
    return interpret(body, response.status, origin);
  } catch (err) {
    return refused(err);
  }
}

/** A `refused` step for a failed check; anything else is rethrown. */
export function refused(err: unknown): Step {
  if (err instanceof RefusedValueError) return { kind: "refused", value: err.value, reason: err.reason };
  throw err;
}

function interpret(body: unknown, status: number, origin: string): Step {
  const invalid: Step = { kind: "failure", reason: failureFor(status), status };
  if (!isObject(body)) return invalid;

  // An unknown version is not interpreted: only its browserUrl is used.
  if ("contractVersion" in body && !SUPPORTED_CONTRACT_VERSIONS.includes(body.contractVersion as string)) {
    const browserUrl = optionalRealmUrl(body.browserUrl, origin);
    return { kind: "unsupported-contract", version: body.contractVersion, ...(browserUrl && { browserUrl }) };
  }

  // The bodies that are not pages carry neither page nor contractVersion.
  const notAPage = !("contractVersion" in body) && !("page" in body);

  // Keycloak's error handler: a bare { "error": message }.
  if (notAPage && typeof body.error === "string") {
    return { kind: "keycloak-error", status, message: body.error };
  }

  // The terminal steps.
  if (notAPage && "redirect" in body) {
    return { kind: "redirect", url: checkTerminalUrl(body.redirect, "redirect") };
  }
  if (notAPage && "formPost" in body) {
    const formPost = body.formPost;
    if (!isObject(formPost)) return invalid;
    const url = checkTerminalUrl(formPost.url, "formPost.url");
    const fields = formPost.fields;
    if (!isObject(fields) || !Object.values(fields).every((v) => typeof v === "string")) return invalid;
    return { kind: "form-post", url, fields: { ...(fields as Record<string, string>) } };
  }

  if (typeof body.page !== "string") return invalid;
  const page = body as JsonLoginPayload;
  // Every page's actionUrl, whatever its kind: a SPA posts credentials to it.
  if (page.actionUrl !== undefined) checkRealmUrl(page.actionUrl, "actionUrl", origin);
  if (page.page === "unavailable") return { kind: "unavailable", page, status };
  if (page.handoff === "browser") {
    const browserUrl = optionalRealmUrl(page.browserUrl, origin);
    return { kind: "browser", page, ...(browserUrl && { browserUrl }) };
  }
  if (page.handoff === "spa") return { kind: "page", page: page as SpaPage };
  return invalid;
}

function failureFor(status: number): FailureReason {
  return status >= 400 ? "http-status" : "invalid-body";
}

function optionalRealmUrl(raw: unknown, origin: string): URL | undefined {
  return raw === undefined ? undefined : checkRealmUrl(raw, "browserUrl", origin);
}
