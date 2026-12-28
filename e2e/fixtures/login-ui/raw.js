// The json-login-v1 contract driven by hand, without the client helper. The
// e2e suite runs the same security checks against this page and the
// fixture SPA (app.js), so it proves the contract as well as the helper.
// It does only what those checks need: load a step, draw its fields, submit
// it, and finish the login. Every page it cannot draw goes to Keycloak
// through `browserUrl`.
//
// The rules it applies are the integrator guide's security contract:
//   * `flow` is untrusted: accept only a path under the realms path, resolve
//     it against this page's origin and check the result again (urls.js).
//   * Read `contractVersion` first; interpret no version this page does not know.
//   * `actionUrl` and `browserUrl` come only from a response body, and must be
//     same-origin under the realms path before anything is sent to them.
//   * A terminal `redirect` or `formPost.url` must be http(s) here, which is
//     stricter than the contract: an app with a custom-scheme redirect needs
//     the contract's rule instead.
//   * Remove an action-token `flow` from the address bar before fetching it.
//   * Let fetch follow redirects; send one submission at a time.

import { resolveFlowPath, validateRealmUrl } from "./urls.js";

const statusEl = document.getElementById("status");
const errorsEl = document.getElementById("errors");
const formEl = document.getElementById("login-form");
const fieldsEl = document.getElementById("fields");
const submitEl = formEl.querySelector('[data-testid="submit"]');
const origin = window.location.origin;

/** A refusal: `value` names what was refused, as the helper's error does. */
class Refused extends Error {
  constructor(code, value, message) {
    super(message);
    this.code = code;
    this.value = value;
  }
}

/** Runs a check; its failure becomes a refusal of `value`. */
function check(value, run) {
  try {
    return run();
  } catch (err) {
    throw new Refused("blocked-url", value, err.message);
  }
}

function httpUrl(raw, value) {
  return check(value, () => {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`${value} must be an http(s) URL`);
    return url;
  });
}

async function fetchStep(url, init = {}) {
  const res = await fetch(url, { ...init, headers: { Accept: "application/json" }, credentials: "same-origin" });
  if (!(res.headers.get("content-type") || "").includes("application/json")) {
    throw new Refused("not-json", undefined, "Expected a JSON login step");
  }
  return res.json();
}

/** Leaves the page: the step is spent, so the form stays locked. */
function leave(reason) {
  statusEl.textContent = reason;
  submitEl.disabled = true;
}

async function drive(step) {
  if ("contractVersion" in step && step.contractVersion !== "json-login-v1") {
    if (!step.browserUrl) throw new Refused("unsupported-version", undefined, `Unsupported contract version ${JSON.stringify(step.contractVersion)}`);
    const url = check("browserUrl", () => validateRealmUrl(step.browserUrl, "browserUrl", origin));
    leave("Continuing in Keycloak");
    window.location.assign(url.href);
    return;
  }
  if (!("contractVersion" in step) && typeof step.error === "string") {
    throw new Refused("expired-or-invalid", undefined, step.error);
  }
  if ("redirect" in step) {
    const url = httpUrl(step.redirect, "redirect");
    leave("Login complete");
    window.location.assign(url.href);
    return;
  }
  if ("formPost" in step) {
    const url = httpUrl(step.formPost && step.formPost.url, "formPost.url");
    leave("Login complete");
    const form = document.createElement("form");
    form.method = "POST";
    form.action = url.href;
    for (const [name, value] of Object.entries(step.formPost.fields || {})) {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = value;
      form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
    return;
  }
  // Checked before the page is drawn: no field is shown for a step whose
  // credentials would go elsewhere.
  const actionUrl = step.actionUrl === undefined ? undefined : check("actionUrl", () => validateRealmUrl(step.actionUrl, "actionUrl", origin));
  if (step.handoff !== "spa" || !actionUrl || !step.form) {
    if (!step.browserUrl) throw new Refused("step-unavailable", undefined, `This step can't be completed here: ${step.page}`);
    const url = check("browserUrl", () => validateRealmUrl(step.browserUrl, "browserUrl", origin));
    leave("Continuing in Keycloak");
    window.location.assign(url.href);
    return;
  }
  render(step, actionUrl);
}

function render(step, actionUrl) {
  statusEl.textContent = `Rendering: ${step.page}`;
  const errors = [...(step.messages || []).filter(({ type }) => type === "error"), ...Object.values(step.fieldErrors || {}).flat()];
  errorsEl.textContent = errors.map(({ text }) => text).join(" ");
  fieldsEl.textContent = "";
  for (const field of step.form.fields || []) {
    const input = document.createElement("input");
    input.name = field.name;
    input.type = field.type === "password" || field.type === "hidden" ? field.type : "text";
    input.value = field.value ?? "";
    input.setAttribute("data-testid", `field-${field.name}`);
    const label = document.createElement("label");
    label.append(field.label || field.name, input);
    fieldsEl.appendChild(field.type === "hidden" ? input : label);
  }
  submitEl.textContent = step.form.submitLabel || "Submit";
  submitEl.disabled = false;
  formEl.hidden = false;
  let inFlight = false;
  formEl.onsubmit = async (event) => {
    event.preventDefault();
    if (inFlight) return;
    inFlight = true;
    submitEl.disabled = true;
    const body = new URLSearchParams(new FormData(formEl));
    if (step.form.submitName) body.set(step.form.submitName, step.form.submitValue ?? "");
    try {
      await drive(await fetchStep(actionUrl.href, { method: "POST", body }));
    } catch (err) {
      fail(err);
      inFlight = false;
      submitEl.disabled = false;
    }
  };
}

function fail(err) {
  statusEl.textContent = "Error";
  errorsEl.textContent = String(err.message || err);
  errorsEl.setAttribute("data-error", "1");
  errorsEl.setAttribute("data-code", err.code || "network");
  if (err.value) errorsEl.setAttribute("data-value", err.value);
  // A network failure leaves the drawn step usable; anything else ends here.
  if (err.code !== undefined) formEl.hidden = true;
}

async function main() {
  const raw = new URLSearchParams(window.location.search).get("flow");
  if (!raw) throw new Refused("no-login", "flow", "Missing flow parameter");
  const flow = check("flow", () => resolveFlowPath(raw, origin));
  // Keycloak routes two spellings of the action-token path. Any other path
  // that names it, however escaped, is refused: it might still reach the
  // token handler, and the token would stay in the address bar.
  const isToken = /\/login-actions\/action-token\/?$/i.test(flow.pathname);
  check("flow", () => {
    let path = flow.pathname;
    for (let round = 0; round < 3 && path.includes("%"); round++) path = decodeURIComponent(path);
    if (!isToken && /action-token/i.test(path)) throw new Error("an action-token path Keycloak does not route");
  });
  if (isToken) {
    const url = new URL(window.location.href);
    url.searchParams.delete("flow");
    window.history.replaceState(null, "", url.href);
  }
  await drive(await fetchStep(flow.href));
}

main().catch(fail);
