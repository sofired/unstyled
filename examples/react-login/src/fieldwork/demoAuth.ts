export const demoRealm = "fieldwork-demo";
const demoClient = "reference-spa";

const entry = new URL(location.href);
const initialFlow = entry.searchParams.get("flow");
export const hasLoginFlow = entry.searchParams.has("flow");

function readFlow() {
  if (!initialFlow?.startsWith("/")) return;
  try {
    const flow = new URL(initialFlow, entry.origin);
    if (flow.origin === entry.origin && !flow.username && !flow.password && !flow.hash) return flow;
  } catch {
    // The client reports invalid flow URLs.
  }
}

const flow = readFlow();
const demoPath = flow?.pathname.match(/^(\/(?:auth\/)?realms\/fieldwork-demo)\/login-actions\//)?.[1];
const demoRealmPath = demoPath ?? `/realms/${demoRealm}`;
export const directDemoEntry = Boolean(demoPath && flow?.searchParams.get("client_id") === demoClient);
export const recoveryEntry = Boolean(
  (demoPath && flow?.pathname.replace(/\/$/, "") === `${demoRealmPath}/login-actions/action-token`) ||
  ((!hasLoginFlow || demoPath) && entry.searchParams.get("recovery") === "1"),
);

export function markRecoveryEntry() {
  if (recoveryEntry && !entry.searchParams.has("recovery")) {
    // The login client removes the flow before spending the email token.
    entry.searchParams.set("recovery", "1");
    history.replaceState(history.state, "", entry);
  }
}

export function rememberPasswordStep(resumeUrl: string) {
  let target: URL;
  try {
    target = new URL(resumeUrl);
  } catch {
    return;
  }
  const routingParams = new Set(["client_id", "tab_id", "client_data"]);
  if (target.origin !== entry.origin || target.username || target.password || target.hash ||
    target.pathname !== `${demoRealmPath}/login-actions/required-action` ||
    !target.searchParams.has("client_id") || !target.searchParams.has("tab_id") ||
    [...target.searchParams.keys()].some((name) => !routingParams.has(name))) return;

  const address = new URL(location.href);
  address.searchParams.set("flow", target.pathname + target.search);
  history.replaceState(history.state, "", address);
}

export function demoAuthorizationUrl(endpoint: "auth" | "forgot-credentials" = "auth") {
  const query = new URLSearchParams({
    client_id: demoClient,
    redirect_uri: `${location.origin}/auth/callback`,
    response_type: "code",
    scope: "openid",
    prompt: "login",
  });
  return `${demoRealmPath}/protocol/openid-connect/${endpoint}?${query}`;
}
