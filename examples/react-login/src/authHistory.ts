// Sign-in, registration, and recovery share a Keycloak tab ID. Record
// the outcome against that ID in this browser tab so old history entries can
// retire without storing an action URL, credentials, or a callback.
function attemptKey() {
  const flow = new URLSearchParams(location.search).get("flow");
  if (!flow?.startsWith("/")) return;
  try {
    const url = new URL(flow, location.origin);
    const realm = url.pathname.match(/^\/(?:auth\/)?realms\/([^/]+)\/login-actions\/(?:authenticate|registration|reset-credentials)\/?$/)?.[1];
    const tab = url.searchParams.get("tab_id");
    if (url.origin === location.origin && realm && tab && /^[\w-]{1,128}$/.test(tab)) {
      return `${realm}:${tab}`;
    }
  } catch {
    // The login client handles malformed flow URLs.
  }
}

const attempt = attemptKey();
const completedKey = attempt && `unstyled:fieldwork:ended:${attempt}`;
const recoveryEmailKey = "unstyled:fieldwork:recovery-email";

export function completedAttempt(): boolean {
  if (!completedKey) return false;
  try {
    return sessionStorage.getItem(completedKey) === "complete";
  } catch {
    // Keycloak still decides whether the attempt is valid if storage is unavailable.
    return false;
  }
}

export function completeAttempt() {
  if (!completedKey) return;
  try {
    sessionStorage.setItem(completedKey, "complete");
  } catch {
    // Storage is optional and must never block the callback.
  }
}

export function handOffRecoveryEmail(email: string) {
  if (!attempt) return;
  try {
    if (email) sessionStorage.setItem(recoveryEmailKey, JSON.stringify({ attempt, email }));
    else sessionStorage.removeItem(recoveryEmailKey);
  } catch {
    // Recovery still works when the browser blocks session storage.
  }
}

function takeRecoveryEmail(): string | undefined {
  try {
    const value = sessionStorage.getItem(recoveryEmailKey);
    if (!value) return;
    sessionStorage.removeItem(recoveryEmailKey);
    const flow = new URLSearchParams(location.search).get("flow");
    const saved = JSON.parse(value);
    if (attempt && saved?.attempt === attempt && typeof saved.email === "string" &&
      /\/login-actions\/reset-credentials\/?$/.test(new URL(flow ?? "/", location.origin).pathname)) {
      return saved.email;
    }
  } catch {
    // Prefilling is optional.
  }
}

export const recoveryEmail = takeRecoveryEmail();
