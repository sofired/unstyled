// The URL checks: the contract's "URLs a SPA acts on" table
// (docs/contracts/json-login-v1.md), as code.

/** The value a check refused, named as the contract names it. `response.url` is where a fetch ended after redirects. */
export type CheckedValue = "flow" | "actionUrl" | "browserUrl" | "response.url" | "redirect" | "formPost.url" | "link";

/** Thrown by the checks below; `readStep` turns it into a `refused` step. */
export class RefusedValueError extends Error {
  override readonly name = "RefusedValueError";

  constructor(
    readonly value: CheckedValue,
    readonly reason: string,
  ) {
    super(`${value} refused: ${reason}`);
  }
}

// Keycloak serves its realms under /realms/, or under /auth/realms/ when it
// runs with --http-relative-path=/auth.
const REALMS_PATH = /^(?:\/auth)?\/realms\//;

// An email action-token link, spelled as Keycloak routes it: with or without
// one trailing slash.
const ACTION_TOKEN_PATH = /\/login-actions\/action-token\/?$/;

// A percent-encoded slash or backslash. The URL parser keeps them inside one
// segment, so they can hide a path from a check that a server reads otherwise.
const ENCODED_SEPARATOR = /%(?:2f|5c)/i;

/** The schemes a terminal URL may not have. Every other scheme is allowed. */
export const REFUSED_SCHEMES: readonly string[] = ["javascript:", "data:", "vbscript:", "blob:", "file:"];

/** The URL `raw` parses to on its own, if it is absolute. */
function parse(raw: string): URL | undefined {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

/** The SPA's origin, or a refusal when it has none (a `file:` page or a sandboxed frame reports `"null"`). */
function spaOrigin(origin: string, value: CheckedValue): string {
  if (parse(origin)?.origin !== origin) {
    throw new RefusedValueError(value, "the SPA has no origin to check against");
  }
  return origin;
}

/**
 * An absolute URL on `origin` under the realms path, or throw. The check for
 * `actionUrl` and `browserUrl`, and the second check of a resolved `flow`.
 */
export function checkRealmUrl(raw: unknown, value: CheckedValue, origin: string): URL {
  spaOrigin(origin, value);
  if (typeof raw !== "string" || raw === "") throw new RefusedValueError(value, "missing");
  const url = parse(raw);
  if (!url) throw new RefusedValueError(value, "not an absolute URL");
  if (url.origin !== origin) throw new RefusedValueError(value, "not on the SPA's origin");
  if (url.username || url.password) throw new RefusedValueError(value, "carries user information");
  if (!REALMS_PATH.test(url.pathname)) throw new RefusedValueError(value, "not under the realms path");
  if (ENCODED_SEPARATOR.test(url.pathname)) throw new RefusedValueError(value, "has an encoded slash or backslash");
  return url;
}

/**
 * The `flow` query parameter: a path under the realms path, resolved against
 * `origin` and checked again. Anything that could name another server or
 * hide a path (an absolute or protocol-relative URL, a backslash, `//`, an
 * encoded separator, a `;` parameter) is refused, and so is any action-token
 * spelling but the two Keycloak routes, which Keycloak rejects anyway.
 */
export function resolveFlow(raw: unknown, origin: string): URL {
  spaOrigin(origin, "flow");
  if (typeof raw !== "string" || raw === "") throw new RefusedValueError("flow", "missing");
  const path = raw.split(/[?#]/, 1)[0]!;
  if (!REALMS_PATH.test(raw) || raw.includes("\\")) {
    throw new RefusedValueError("flow", "not a path under the realms path");
  }
  if (path.includes("//") || path.includes(";")) {
    throw new RefusedValueError("flow", "has an empty segment or a ; parameter");
  }
  // The parser drops tabs and newlines, so the resolved path is checked again.
  const url = checkRealmUrl(new URL(raw, origin).href, "flow", origin);
  if (url.pathname.includes("//") || url.pathname.includes(";")) {
    throw new RefusedValueError("flow", "has an empty segment or a ; parameter");
  }
  if (isActionToken(url) && !ACTION_TOKEN_PATH.test(url.pathname)) {
    throw new RefusedValueError("flow", "an action-token path Keycloak does not route");
  }
  return url;
}

/**
 * Whether a URL is an email action-token link, which carries a credential.
 * Escaped and mixed-case spellings count too, and so does a path with a
 * malformed escape, which could hide one.
 */
export function isActionToken(url: URL): boolean {
  let path = url.pathname;
  // Undo up to three rounds of escaping (%2561 -> %61 -> a).
  for (let round = 0; round < 3 && path.includes("%"); round++) {
    try {
      path = decodeURIComponent(path);
    } catch {
      return true;
    }
  }
  return /\/login-actions\/action-token(?:[/;]|$)/i.test(path);
}

/**
 * A `{"redirect"}` or `{"formPost"}` target: an absolute URL whose scheme is
 * not refused. The URL parser drops tabs and newlines inside a scheme, so
 * `java\tscript:` is caught too. Navigate to the returned URL's `href`.
 */
export function checkTerminalUrl(raw: unknown, value: "redirect" | "formPost.url"): URL {
  if (typeof raw !== "string" || raw === "") throw new RefusedValueError(value, "missing");
  const url = parse(raw);
  if (!url) throw new RefusedValueError(value, "not an absolute URL");
  if (REFUSED_SCHEMES.includes(url.protocol)) {
    throw new RefusedValueError(value, `the ${url.protocol} scheme is refused`);
  }
  return url;
}

/**
 * An absolute `http:` or `https:` URL, on any origin. The check for a
 * `back-to-application` link, which leaves for the application.
 */
export function checkHttpUrl(raw: unknown, value: CheckedValue): URL {
  if (typeof raw !== "string" || raw === "") throw new RefusedValueError(value, "missing");
  const url = parse(raw);
  if (!url) throw new RefusedValueError(value, "not an absolute URL");
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new RefusedValueError(value, "not an http(s) URL");
  if (url.username || url.password) throw new RefusedValueError(value, "carries user information");
  return url;
}
