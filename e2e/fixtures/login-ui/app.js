// Fixture login SPA for Unstyled, built on the client helper
// (@sofired/unstyled-keycloak-client, packages/client). The helper loads each
// step, submits forms, finishes the login and checks every URL it acts on;
// this file draws what the helper's state holds. The e2e suite drives it in
// Chromium.
//
// What the helper does not do, this file does with the helper's exported
// checks (`/checks`):
//
//   * The SAML POST-binding hand-off (`saml-post-form`): post the SAML message
//     to the service provider from the top level. The target is off-origin by
//     design; it must still be an http(s) URL.
//   * Front-channel logout: load each client's logout URL in a hidden iframe,
//     then follow the `back-to-application` link.
//   * The WebAuthn ceremony and the sign-in page's passkey request: run the
//     browser API, then submit its result through the helper.
//   * The page's `locale` block: `lang` and `dir` on the document, and a
//     language switcher. The helper checks `links`, not
//     `locale.supported[].url`, so each of those is checked here.
//   * The signed-out view (`/login?loggedout=1`), which loads no step.
//
// Every text from a payload is shown as text, never as markup.
//
// raw.js is the same contract driven by hand, without the helper: the e2e
// suite runs its security checks against both pages.

import { createLoginClient } from "@sofired/unstyled-keycloak-client";
import { checkHttpUrl, checkRealmUrl, isActionToken } from "@sofired/unstyled-keycloak-client/checks";

const login = createLoginClient();
const headingEl = document.querySelector("h1");
const statusEl = document.getElementById("status");
// A passkey dialog (optional/required/silent mediation) opens on its own at
// most once per page load.
let passkeyDialogOffered = false;
// The rendered page's pending passkey request, if any. Every render
// aborts it, so a new page always cancels the previous page's request.
let passkeyRequest = new AbortController();
const errorsEl = document.getElementById("errors");
const messagesEl = document.getElementById("messages");
const formEl = document.getElementById("login-form");
const fieldsEl = document.getElementById("fields");
const resultEl = document.getElementById("result");
const linksEl = document.getElementById("links");
const languagesEl = document.getElementById("languages");
// The document's own `lang` and `dir`, which a page without a locale block gets.
const defaultLang = document.documentElement.getAttribute("lang");
const defaultDir = document.documentElement.getAttribute("dir");
const recoveryCodesEl = document.getElementById("recovery-codes");
const oobCodeEl = document.getElementById("oob-code");
const submitEl = formEl.querySelector('[data-testid="submit"]');
// X.509 confirmation (x509-confirm): the certificate's identity, shown above the form.
const x509El = document.createElement("div");
x509El.setAttribute("data-testid", "x509");
x509El.setAttribute("role", "group");
x509El.setAttribute("aria-label", "Client certificate");
x509El.hidden = true;
formEl.before(x509El);
const retryEl = document.createElement("button");
retryEl.type = "button";
retryEl.textContent = "Try again";
retryEl.setAttribute("data-testid", "retry");
retryEl.hidden = true;
errorsEl.after(retryEl);
// The page last drawn. A state that carries the same page (submitting, or a
// retryable error) keeps the form and what the user typed in it.
let shownPage;
// Set while the WebAuthn ceremony runs, before the helper is asked to submit.
let ceremonyRunning = false;
// Set once the SAML hand-off has posted or front-channel logout moves on:
// the page is leaving.
let navigatingAway = false;
// Back from a page this SPA posted to (the SAML SP, the identity provider)
// restores it from the bfcache: it must not stay locked.
window.addEventListener("pageshow", (event) => {
  if (!event.persisted) return;
  navigatingAway = false;
  if (!busy()) setButtonsDisabled(false);
});
// The drawn page's passkey request on load, started again when a submission
// fails before a new page arrives. Replaced for each page with a passkey block.
let restartPasskey = () => {};

/** A submission is under way or the page is leaving: nothing else may start. */
function busy() {
  const { status } = login.getState();
  return ceremonyRunning || navigatingAway || status === "submitting" || status === "navigating";
}

/** The texts of a page's general messages, its errors or everything else, unless the heading already says them. */
function messageTexts(page, errors) {
  const messages = page.messages || [];
  if (page.page === "info" && messages.map(({ text }) => text).join(" ") === page.title) return [];
  return messages.filter(({ type }) => (type === "error") === errors).map(({ text }) => text);
}

function renderErrors(payload) {
  const onFields = Object.values(payload.fieldErrors || {}).flat().map(({ text }) => text);
  errorsEl.textContent = [...messageTexts(payload, true), ...onFields].join(" ");
}

function renderField(field) {
  // Read-only profile attributes are shown but never posted, as Keycloak's
  // own page renders them disabled.
  const control = createControl(field);
  if (field.type === "hidden") {
    fieldsEl.appendChild(control);
    return;
  }
  const label = document.createElement("label");
  label.textContent = field.label || field.name;
  if (field.helpTextBefore) label.appendChild(helpText(field.helpTextBefore));
  label.appendChild(control);
  if (field.helpTextAfter) label.appendChild(helpText(field.helpTextAfter));
  fieldsEl.appendChild(label);
}

function helpText(text) {
  const help = document.createElement("small");
  help.textContent = text;
  return help;
}

/** The input for a field: a select, a group of radios or checkboxes, a textarea, or an input. */
function createControl(field) {
  const values = field.multivalued ? field.values || [] : [field.value ?? ""];
  const testId = `field-${field.name}`;
  if (field.type === "select" || field.type === "multiselect") {
    const select = document.createElement("select");
    select.name = field.name;
    select.multiple = field.type === "multiselect";
    if (!select.multiple) select.appendChild(new Option("", ""));
    for (const option of field.options || []) {
      select.appendChild(new Option(option.label, option.value, false, values.includes(option.value)));
    }
    return finishControl(select, field, testId);
  }
  if (field.type === "radio" || field.type === "checkboxes") {
    const group = document.createElement("span");
    group.setAttribute("data-testid", testId);
    for (const option of field.options || []) {
      const choice = document.createElement("label");
      const input = document.createElement("input");
      input.type = field.type === "radio" ? "radio" : "checkbox";
      input.name = field.name;
      input.value = option.value;
      input.checked = values.includes(option.value);
      input.disabled = Boolean(field.readOnly);
      input.setAttribute("data-testid", `${testId}-${option.value}`);
      choice.append(input, ` ${option.label}`);
      group.appendChild(choice);
    }
    return group;
  }
  if (field.multivalued && field.type !== "hidden") {
    // One input per current value, all under the attribute's name, as
    // Keycloak's page renders a multivalued attribute.
    const group = document.createElement("span");
    group.setAttribute("data-testid", testId);
    for (const [index, value] of (values.length ? values : [""]).entries()) {
      group.appendChild(finishControl(singleInput({ ...field, value }), field, `${testId}-${index}`));
    }
    return group;
  }
  if (field.type === "textarea") {
    const textarea = document.createElement("textarea");
    textarea.name = field.name;
    textarea.value = field.value ?? "";
    return finishControl(textarea, field, testId);
  }
  return finishControl(singleInput(field), field, testId);
}

function singleInput(field) {
  const input = document.createElement("input");
  input.name = field.name;
  input.type = field.type || "text";
  if (field.value) input.value = field.value;
  if (field.type === "checkbox") input.checked = Boolean(field.checked);
  if (field.placeholder) input.placeholder = field.placeholder;
  const constraints = field.constraints || {};
  for (const [name, attribute] of [
    ["pattern", "pattern"],
    ["minLength", "minlength"],
    ["maxLength", "maxlength"],
    ["min", "min"],
    ["max", "max"],
    ["step", "step"],
  ]) {
    if (constraints[name] !== undefined) input.setAttribute(attribute, constraints[name]);
  }
  return input;
}

function finishControl(control, field, testId) {
  if (field.autocomplete) control.autocomplete = field.autocomplete;
  if (field.readOnly) control.disabled = true;
  control.setAttribute("data-testid", testId);
  return control;
}

/**
 * The page's buttons from the helper's `state.actions`, primary first. A
 * button carries only its name: the helper sends the page's own value for it.
 */
function renderButtons(actions) {
  formEl.querySelectorAll("[data-secondary]").forEach((button) => button.remove());
  const primary = actions.find((action) => action.primary);
  submitEl.textContent = (primary && primary.label) || "Submit";
  submitEl.name = (primary && primary.name) || "";
  for (const action of actions.filter((candidate) => !candidate.primary)) {
    const button = document.createElement("button");
    button.type = "submit";
    button.name = action.name;
    button.textContent = action.label;
    button.setAttribute("data-secondary", "1");
    button.setAttribute("data-testid", `action-${action.name}`);
    formEl.appendChild(button);
  }
}

function setButtonsDisabled(disabled) {
  formEl.querySelectorAll('button[type="submit"], [data-testid="submit"], [data-testid="passkey"]').forEach((button) => {
    button.disabled = disabled;
  });
}

/**
 * The certificate Keycloak read and the user it identified, as a labelled
 * list of plain text: the subject DN comes from the certificate, so it is
 * never injected as markup. The labels are this SPA's own wording; the
 * payload sends no text for them.
 */
function renderX509(payload) {
  x509El.textContent = "";
  x509El.hidden = !payload.x509;
  if (!payload.x509) return;
  const list = document.createElement("dl");
  x509El.append(list);
  const entry = (label, value, testId) => {
    const term = document.createElement("dt");
    term.textContent = label;
    const detail = document.createElement("dd");
    detail.setAttribute("data-testid", testId);
    detail.textContent = value;
    list.append(term, detail);
  };
  entry("Certificate", payload.x509.subjectDN ?? "No certificate", "x509-subject");
  if (payload.x509.username !== undefined) {
    entry("Signs in as", payload.x509.username, "x509-username");
  }
  // userEnabled false marks Keycloak's failure pages (rejected certificate, no
  // matching or disabled user). Keycloak 26.6 to 26.8 move past them, so the
  // failure arrives as errors on the next step; if one is ever rendered, say
  // so instead of presenting it like a sign-in. The errors render as usual.
  if (payload.x509.userEnabled === false) {
    const note = document.createElement("p");
    note.setAttribute("data-testid", "x509-unusable");
    note.textContent = "This certificate does not sign you in.";
    x509El.append(note);
  }
}

function renderForm(payload, actions) {
  // Recovery-code setup: the user must see the generated codes to keep them.
  recoveryCodesEl.textContent = "";
  for (const code of payload.recoveryCodes || []) {
    const item = document.createElement("li");
    item.textContent = code;
    recoveryCodesEl.appendChild(item);
  }
  recoveryCodesEl.hidden = !(payload.recoveryCodes && payload.recoveryCodes.length);
  renderX509(payload);
  // What the page asks the user to agree to or confirm (terms, deletions).
  const text = messageTexts(payload, false);
  // terms.text is the realm's message and may contain HTML. This SPA shows it
  // as plain text: parsed, never injected, so markup cannot run or show as tags.
  if (payload.terms && payload.page === "terms") {
    text.push(new DOMParser().parseFromString(payload.terms.text, "text/html").body.textContent || "");
  }
  if (payload.instruction) text.push(payload.instruction);
  // The application asks the user to link a provider: name it, as text.
  if (payload.page === "link-idp-action" && payload.identityProvider) {
    text.push(`Link your account to ${payload.identityProvider.displayName}.`);
  }
  // An irreversible step (account deletion) carries its warnings.
  for (const consequence of payload.consequences || []) text.push(consequence);
  if (payload.finalConfirmation) text.push(payload.finalConfirmation);
  messagesEl.textContent = text.join(" ");
  fieldsEl.textContent = "";
  for (const field of (payload.form && payload.form.fields) || []) {
    renderField(field);
  }
  renderButtons(actions);
  formEl.hidden = false;
}

/**
 * The SAML POST-binding hand-off: post the SAML message to the service
 * provider's ACS or SLO URL from the top level, as Keycloak's auto-submit
 * page would. The helper leaves this page to the SPA.
 */
function samlPost(page) {
  let url;
  try {
    url = checkHttpUrl(page.samlPost.url, "link");
  } catch (err) {
    showError({ code: "blocked-url", message: `samlPost.url: ${err.reason}` }, "samlPost.url");
    return;
  }
  const fields = {};
  if (page.samlPost.SAMLResponse != null) fields.SAMLResponse = page.samlPost.SAMLResponse;
  if (page.samlPost.SAMLRequest != null) fields.SAMLRequest = page.samlPost.SAMLRequest;
  if (page.samlPost.relayState != null) fields.RelayState = page.samlPost.relayState;
  const form = document.createElement("form");
  form.method = "POST";
  form.action = url.href;
  // The SAML message must not leak through a Referer, as with the helper's own posts.
  form.setAttribute("rel", "noreferrer");
  form.setAttribute("data-testid", "saml-post-form");
  for (const [name, value] of Object.entries(fields)) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }
  navigatingAway = true;
  document.body.appendChild(form);
  form.submit();
  // Removed after a macrotask, so the navigation is not cancelled and a page
  // restored from the bfcache keeps no SAML message.
  setTimeout(() => form.remove(), 0);
}

/**
 * A page that continues through links rather than a form. Each link is a
 * plain anchor, so following it is a top-level navigation the user chooses;
 * Keycloak's answer comes back through the browser hand-off when it is a step
 * this SPA renders.
 */
function renderLinks(page, links) {
  formEl.hidden = true;
  const text = messageTexts(page, false);
  if (page.instruction) text.push(page.instruction);
  if (page.requiredActions && page.requiredActions.length) text.push(`(${page.requiredActions.join(", ")})`);
  messagesEl.textContent = text.join(" ");
  // The out-of-band code page: the code the user copies into their app.
  oobCodeEl.textContent = (page.code && page.code.code) || "";
  oobCodeEl.hidden = !oobCodeEl.textContent;
  renderLinkList(links);
  if (Array.isArray(page.frontChannelLogout)) {
    frontChannelLogout(page, links);
    return;
  }
  if (page.links.length === 0) {
    statusEl.textContent = `Finished: ${page.page}`;
  }
}

/**
 * Front-channel logout, as Keycloak's page does it: load each client's logout
 * URL in a hidden iframe, then send the browser to the post-logout redirect.
 * The URLs are the clients' own, so on any origin, but always http(s); a
 * client whose URL is not is skipped. A client that never answers does not
 * hold the user up for long. The helper leaves this page to the SPA.
 */
function frontChannelLogout(page, links) {
  const loads = page.frontChannelLogout.map((client) => {
    let url;
    try {
      url = checkHttpUrl(client.url, "link");
    } catch (err) {
      // One client with an unusable URL must not hold up the whole logout.
      console.warn(`Skipping front-channel logout for ${client.name}: ${err.reason}`);
      return Promise.resolve();
    }
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.setAttribute("data-testid", "frontchannel-logout-frame");
    frame.src = url.href;
    const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
    document.body.appendChild(frame);
    return Promise.race([loaded, new Promise((resolve) => setTimeout(resolve, 5000))]);
  });
  // The helper checked the link: back-to-application must be http(s).
  const next = links.find((link) => link.type === "back-to-application");
  Promise.all(loads).then(() => {
    if (next) {
      // The page is leaving: nothing else may start.
      navigatingAway = true;
      setButtonsDisabled(true);
      window.location.assign(next.href);
    } else {
      statusEl.textContent = `Finished: ${page.page}`;
    }
  });
}

/**
 * The page's language: `lang` and `dir` on the document, and the switcher.
 * A page without a `locale` block (a realm without internationalization)
 * gets the document's own language and no switcher.
 */
function renderLocale(payload) {
  const locale = payload.locale;
  languagesEl.textContent = "";
  languagesEl.hidden = true;
  if (!locale || typeof locale.current !== "string" || !Array.isArray(locale.supported)) {
    setAttribute(document.documentElement, "lang", defaultLang);
    setAttribute(document.documentElement, "dir", defaultDir);
    return;
  }
  document.documentElement.setAttribute("lang", locale.current);
  setAttribute(document.documentElement, "dir", locale.rtl === true ? "rtl" : defaultDir);
  const list = document.createElement("ul");
  for (const entry of locale.supported) {
    if (typeof entry !== "object" || entry === null || typeof entry.languageTag !== "string") continue;
    // `current` is Keycloak's spelling of the tag (pt-BR); the realm's list may spell it otherwise.
    const current = entry.languageTag.toLowerCase() === locale.current.toLowerCase();
    const item = document.createElement("li");
    item.setAttribute("data-testid", `language-${entry.languageTag}`);
    const label = typeof entry.label === "string" && entry.label !== "" ? entry.label : entry.languageTag;
    const href = languageUrl(entry);
    // An entry with a usable url is a link; without one it is shown as text.
    // The label is in the page's language, so it carries no lang of its own.
    const control = document.createElement(href ? "a" : "span");
    if (href) {
      control.href = href;
      control.hreflang = entry.languageTag;
    }
    control.textContent = label;
    if (current) control.setAttribute("aria-current", "true");
    item.appendChild(control);
    list.appendChild(item);
  }
  languagesEl.appendChild(list);
  languagesEl.hidden = list.children.length === 0;
}

/** Sets an attribute, or removes it when `value` is null. */
function setAttribute(element, name, value) {
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

/** An entry's switch URL if it passes the same check as an `actionUrl`, else undefined (the entry is shown without a link). */
function languageUrl(entry) {
  if (entry.url === undefined) return undefined;
  try {
    const url = checkRealmUrl(entry.url, "link", window.location.origin);
    // The provider leaves out a url that carries an action token; so does this check.
    const names = [...url.searchParams.keys()].map((name) => name.toLowerCase());
    if (isActionToken(url) || names.includes("key") || names.includes("token")) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/** Each link as a plain anchor. The helper checked each and left out any that failed. */
function renderLinkList(links) {
  linksEl.textContent = "";
  for (const link of links) {
    const anchor = document.createElement("a");
    anchor.href = link.href;
    anchor.textContent = link.label || link.type;
    anchor.setAttribute("data-testid", `link-${link.type}`);
    linksEl.appendChild(anchor);
  }
  linksEl.hidden = links.length === 0;
}

/** Draws each state the helper reaches. */
function render(state) {
  switch (state.status) {
    case "idle":
    case "loading":
      statusEl.textContent = "Loading…";
      return;
    case "page":
      if (state.page !== shownPage) {
        showPage(state);
      } else {
        // Back from a retryable error: the form and its values stay.
        statusEl.textContent = `Rendering: ${state.page.page}`;
        clearError();
        setButtonsDisabled(false);
      }
      return;
    case "submitting":
      // One submission at a time: the helper sends no second request while
      // one is in flight, and the buttons say so.
      passkeyRequest.abort();
      clearError();
      errorsEl.textContent = "";
      setButtonsDisabled(true);
      return;
    case "navigating":
      // The step is spent: the form stays locked until the page unloads.
      passkeyRequest.abort();
      setButtonsDisabled(true);
      statusEl.textContent = state.reason === "complete" ? "Login complete" : "Continuing in Keycloak";
      return;
    case "error":
      showError(state.error, state.error.value);
      if (state.page && state.page === shownPage) {
        // A retryable failure before a new page: the page stays usable, and
        // its passkey request starts again.
        setButtonsDisabled(false);
        restartPasskey();
      } else {
        shownPage = undefined;
        passkeyRequest.abort();
        formEl.hidden = true;
        linksEl.hidden = true;
      }
      return;
  }
}

/** Draws a new page from the helper's state: its form, buttons and links. */
function showPage({ page, links, actions }) {
  shownPage = page;
  passkeyRequest.abort();
  restartPasskey = () => {};
  clearError();
  headingEl.textContent = page.title || "Sign in";
  renderErrors(page);
  renderLocale(page);
  statusEl.textContent = `Rendering: ${page.page}`;

  if (page.page === "saml-post-form" && page.samlPost) {
    samlPost(page);
    return;
  }

  // A page with links and no form (a result page, verify-email, the
  // IdP-linking mail page) continues only through its links.
  if (Array.isArray(page.links) && !page.form) {
    renderLinks(page, links);
    return;
  }

  renderForm(page, actions);
  setButtonsDisabled(false);
  // Both registration actions render webauthn-register; execution names the
  // one running, so a passkey and a second-factor key read differently.
  if (page.page === "webauthn-register") {
    submitEl.textContent = page.execution === "webauthn-register-passwordless"
      ? "Create a passkey"
      : "Register a security key";
  }
  // A sign-in page's register and reset-credentials links, and a link per
  // identity provider, sit beside its form.
  renderLinkList(links);

  formEl.onsubmit = (event) => {
    if (busy()) {
      event.preventDefault();
      return;
    }
    // A WebAuthn step runs the browser ceremony first and posts its result
    // in the form's hidden fields; cancelling an app-initiated action does not.
    if (page.webauthn && !(event.submitter && event.submitter.name === "cancel-aia")) {
      event.preventDefault();
      submitWithCeremony(page, event.submitter);
      return;
    }
    submitThroughHelper(() => login.submit(page, event));
  };

  if (page.passkey) startPasskey(page);
}

/** Calls the helper's submit, showing a TypeError it throws for a form this page does not match. */
function submitThroughHelper(call) {
  try {
    call().catch((err) => console.error(err));
  } catch (err) {
    showError({ code: "invalid-form", message: String(err.message || err) });
  }
}

async function submitWithCeremony(page, submitter) {
  ceremonyRunning = true;
  setButtonsDisabled(true);
  clearError();
  errorsEl.textContent = "";
  const formData = new FormData(formEl);
  try {
    for (const [name, value] of Object.entries(await webauthnFields(page.webauthn))) {
      formData.set(name, value);
    }
  } finally {
    ceremonyRunning = false;
  }
  if (login.getState().page !== page) {
    // The state moved on during the ceremony: unless a submission is under way
    // or the page is leaving, the buttons come back.
    if (!busy()) setButtonsDisabled(false);
    return;
  }
  submitThroughHelper(() => login.submit(page, formData, (submitter && submitter.name) || ""));
}

/**
 * A realm offering passkeys: the sign-in page's passkey block. On load, the
 * request starts as the realm's mediation says: conditional through the
 * username field's autofill, or optional / required / silent as a dialog
 * (once per page load, as Keycloak offers it once per session); a button runs
 * it on request. The password form keeps working alongside; whichever goes
 * ahead first posts, and the helper sends one submission at a time.
 */
function startPasskey(page) {
  const passkey = page.passkey;
  const postPasskey = (fields) => {
    if (busy() || login.getState().page !== page) return;
    submitThroughHelper(() => login.submit(page, fields));
  };
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = passkey.form.submitLabel || "Sign in with Passkey";
  button.setAttribute("data-testid", "passkey");
  button.setAttribute("data-secondary", "");
  let buttonBusy = false;
  button.onclick = async () => {
    if (busy() || buttonBusy) return;
    // Busy before the first await: a second click must not abort this
    // request (its rejection would then be posted as an error).
    buttonBusy = true;
    button.disabled = true;
    passkeyRequest.abort();
    const controller = new AbortController();
    passkeyRequest = controller;
    try {
      const fields = await webauthnFields(passkey.webauthn, { signal: controller.signal });
      // Another submission went ahead, or a new page rendered, meanwhile.
      if (busy() || controller.signal.aborted) return;
      // A request the user started reports its failure in error.
      postPasskey(fields);
    } finally {
      buttonBusy = false;
      if (!busy()) button.disabled = false;
    }
  };
  formEl.appendChild(button);

  const startOnLoad = async () => {
    const mediation = passkey.mediation || "conditional";
    if (!window.PublicKeyCredential || passkey.webauthn.isUserIdentified || mediation === "none") return;
    passkeyRequest.abort();
    const controller = new AbortController();
    passkeyRequest = controller;
    const { signal } = controller;
    if (
      passkey.authenticatorAttachment === "platform" &&
      !(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())
    ) {
      return;
    }
    if (mediation === "conditional") {
      if (typeof PublicKeyCredential.isConditionalMediationAvailable !== "function") return;
      if (!(await PublicKeyCredential.isConditionalMediationAvailable())) return;
    }
    // While the checks above ran, a submission may have gone ahead, the page
    // may be leaving, or a new page may have rendered.
    if (busy() || signal.aborted) return;
    if (mediation !== "conditional") {
      if (passkeyDialogOffered) return;
      passkeyDialogOffered = true;
    }
    const fields = await webauthnFields(passkey.webauthn, { mediation, signal });
    // Abandoned, or dismissed: the user can still type a password or use
    // the button, so there is nothing to report.
    if (signal.aborted || fields.error) return;
    postPasskey(fields);
  };
  restartPasskey = () => {
    if (login.getState().status !== "navigating") startOnLoad().catch((err) => console.warn("Passkey request failed:", err));
  };
  restartPasskey();
}

// --- WebAuthn -------------------------------------------------------------
// The payload's webauthn.publicKey is the W3C JSON form of the options:
// binary values are base64url strings. Decode them for the browser API and
// encode the result the same way for the form fields Keycloak reads.

function fromBase64url(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0)).buffer;
}

function toBase64url(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeDescriptors(descriptors) {
  return (descriptors || []).map((descriptor) => ({ ...descriptor, id: fromBase64url(descriptor.id) }));
}

// mediation and signal apply to a get(): the sign-in page's passkey uses
// conditional mediation (the username field's autofill), abandoned through
// signal when the user signs in another way.
async function webauthnFields(webauthn, { mediation, signal } = {}) {
  if (!window.PublicKeyCredential) {
    return { error: "WebAuthn is not supported by this browser" };
  }
  const options = webauthn.publicKey;
  try {
    if (webauthn.ceremony === "create") {
      const credential = await navigator.credentials.create({
        publicKey: {
          ...options,
          challenge: fromBase64url(options.challenge),
          user: { ...options.user, id: fromBase64url(options.user.id) },
          excludeCredentials: decodeDescriptors(options.excludeCredentials),
        },
      });
      const transports =
        typeof credential.response.getTransports === "function" ? credential.response.getTransports() : [];
      return {
        clientDataJSON: toBase64url(credential.response.clientDataJSON),
        attestationObject: toBase64url(credential.response.attestationObject),
        publicKeyCredentialId: toBase64url(credential.rawId),
        transports: transports.join(","),
      };
    }
    const credential = await navigator.credentials.get({
      publicKey: {
        ...options,
        challenge: fromBase64url(options.challenge),
        allowCredentials: decodeDescriptors(options.allowCredentials),
      },
      ...(mediation ? { mediation } : {}),
      ...(signal ? { signal } : {}),
    });
    const fields = {
      clientDataJSON: toBase64url(credential.response.clientDataJSON),
      authenticatorData: toBase64url(credential.response.authenticatorData),
      signature: toBase64url(credential.response.signature),
      credentialId: credential.id,
    };
    if (credential.response.userHandle) {
      fields.userHandle = toBase64url(credential.response.userHandle);
    }
    return fields;
  } catch (err) {
    // Keycloak answers a reported failure with its WebAuthn error page.
    return { error: `${err.name || "Error"}: ${err.message || err}` };
  }
}

/**
 * An error, from the helper's state or this file's own checks. The text is
 * for the user; `data-code` and `data-value` say which error and which value,
 * for the e2e suite.
 */
function showError(error, value) {
  // step-unavailable carries what the page says about the step: Keycloak's
  // text, shown as text.
  const details = error.details;
  statusEl.textContent = details ? `Unavailable: ${details.page || details.reason || "this step"}` : "Error";
  errorsEl.textContent = [error.message, ...(details ? messageTexts(details, true) : [])].join(" ");
  if (details) messagesEl.textContent = messageTexts(details, false).join(" ");
  errorsEl.setAttribute("data-error", "1");
  errorsEl.setAttribute("data-code", error.code);
  if (value) errorsEl.setAttribute("data-value", value);
  else errorsEl.removeAttribute("data-value");
  // A network or server failure can be tried again with what was submitted.
  retryEl.hidden = !error.retry;
  retryEl.onclick = error.retry ? () => void error.retry() : null;
}

function clearError() {
  retryEl.hidden = true;
  for (const name of ["data-error", "data-code", "data-value"]) errorsEl.removeAttribute(name);
}

/**
 * The end of a logout: where an application's post-logout redirect URI points
 * the browser (`/login?loggedout=1`; Keycloak appends `state` when the logout
 * request carried one). Nothing is fetched and there is no flow to resume: this
 * is the SPA's own signed-out page. `state` is only echoed (the first 200
 * characters, as text) in the messages element, for a test to compare with
 * what the application sent.
 */
function showLoggedOut(params) {
  headingEl.textContent = "Signed out";
  headingEl.setAttribute("data-testid", "logged-out");
  document.title = "Signed out";
  statusEl.textContent = "You are signed out";
  messagesEl.textContent = (params.get("state") ?? "").slice(0, 200);
}

const params = new URLSearchParams(window.location.search);
if (params.has("loggedout") && !params.has("flow")) {
  showLoggedOut(params);
} else {
  // What is about to leave, for the reader: the reason, the method and the
  // target's origin. The helper never passes the path, query or fields.
  login.onBeforeNavigate((navigation) => {
    resultEl.hidden = false;
    resultEl.textContent = JSON.stringify(navigation, null, 2);
  });
  login.subscribe(render);
  login.start();
}
