// The URL checks of the raw contract page (raw.js), in a file of their own so
// a unit test can run them without a page (e2e/scripts/login-ui-urls.test.ts).
// raw.js passes in the page's origin.

// Keycloak serves its realms under /realms/, or under /auth/realms/ when it
// runs with --http-relative-path=/auth (the base path the filters' hand-off
// then carries). Any other prefix is not Keycloak's realm path as far as this
// SPA knows.
const REALM_PATH = /^(?:\/auth)?\/realms\//;

/** Same-origin URL under the realms path, or throw. The trust decision for every Keycloak URL. */
export function validateRealmUrl(raw, label, origin) {
  if (!raw) throw new Error(`Missing ${label}`);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${label} is not a valid URL`);
  }
  if (url.origin !== origin) {
    throw new Error(`${label} must be same-origin`);
  }
  if (!REALM_PATH.test(url.pathname)) {
    throw new Error(`${label} must target a /realms/ path`);
  }
  return url;
}

/**
 * The `flow` hand-off value: a path under the realms path (/realms/... or
 * /auth/realms/...), resolved against this page's origin. Absolute and
 * protocol-relative URLs, and backslashes, are refused outright, so no value
 * in the link can choose the server this UI talks to.
 */
export function resolveFlowPath(raw, origin) {
  if (!raw) throw new Error("Missing flow parameter");
  if (!REALM_PATH.test(raw) || raw.includes("\\")) {
    throw new Error("flow parameter must be a /realms/ path");
  }
  return validateRealmUrl(new URL(raw, origin).toString(), "flow parameter", origin);
}
