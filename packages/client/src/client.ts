import type { JsonLoginPayload, PageMessage, SecondaryAction } from "@sofired/unstyled-keycloak-contract";
import type { SpaPage, Step } from "./steps.js";
import { readStep } from "./steps.js";
import {
  checkHttpUrl,
  checkRealmUrl,
  checkTerminalUrl,
  isActionToken,
  RefusedValueError,
  resolveFlow,
  type CheckedValue,
} from "./urls.js";

/** The parts of a browser window the client uses: `window`, an iframe's `contentWindow` or a jsdom window. */
export interface ClientWindow {
  location: Pick<Location, "href" | "origin" | "replace">;
  history: Pick<History, "replaceState">;
  document: Pick<Document, "createElement" | "body">;
  addEventListener: Window["addEventListener"];
  /** The window's own `FormData`; the global one when left out. */
  FormData?: typeof FormData;
}

export interface LoginClientOptions {
  /** The window to read `flow` from and navigate, used as given. Defaults to the global `window`, looked up at each call. */
  window?: ClientWindow;
  /** The fetch to use. Defaults to the global `fetch`, looked up at each request. */
  fetch?: typeof fetch;
  /** How long `onBeforeNavigate` hooks may hold up a navigation, in milliseconds: default 1000, at most 5000. */
  beforeNavigateTimeout?: number;
}

/** The codes an `error` state carries. A release may add codes: for one you don't know, show the `message`. */
export type ErrorCode =
  | "no-login"
  | "blocked-url"
  | "expired-or-invalid"
  | "step-unavailable"
  | "unsupported-version"
  | "network"
  | "server"
  | "not-json"
  | "invalid-response"
  | "no-window"
  | "signed-in";

export interface LoginError {
  code: ErrorCode;
  /** A fixed English sentence for the user; for `expired-or-invalid`, Keycloak's text. Render it as text. */
  message: string;
  /** Whether trying again can help: `network` and `server`. */
  retryable: boolean;
  /** Replays the failed call. Holds the submitted fields until the next state change, then does nothing. */
  retry?: () => Promise<LoginState>;
  status?: number;
  /** For `blocked-url`: the value that was refused. */
  value?: CheckedValue;
  /** For `step-unavailable`: what the page says about the step. In the state only, never in a report. */
  details?: UnavailableDetails;
}

/**
 * Why a step can't be completed here, from its page. Each message's `text` is
 * Keycloak's: render it as text, never as HTML.
 */
export interface UnavailableDetails {
  /** The step's page alias: `pageAlias` of an `unavailable` page, `page` of a `browser` page. */
  page?: string;
  /** For an `unavailable` page, its `error`: `unsupported_page`, `incomplete_page` or `render_failed`. */
  reason?: string;
  messages: readonly PageMessage[];
}

/** A link from the page or a social provider, checked and ready for an `<a href>`. */
export interface CheckedLink {
  type: string;
  label: string;
  href: string;
}

/** A button the page offers. Pass its `name` to `submit()`; the value is the page's own. */
export interface CheckedAction {
  name: string;
  label: string;
  primary: boolean;
}

export type NavigationReason = "complete" | "keycloak-page" | "unsupported-contract";

interface Shown {
  readonly page: SpaPage;
  readonly links: readonly CheckedLink[];
  readonly actions: readonly CheckedAction[];
}
interface NotShown {
  readonly page?: undefined;
  readonly links?: undefined;
  readonly actions?: undefined;
}

export type LoginState =
  | ({ readonly status: "idle" } & NotShown)
  | ({ readonly status: "loading" } & NotShown)
  | ({ readonly status: "page" } & Shown)
  | ({ readonly status: "submitting" } & Shown)
  | ({ readonly status: "navigating"; readonly reason: NavigationReason } & NotShown)
  | ({ readonly status: "error"; readonly error: LoginError } & (Shown | NotShown));

/** What `onError` reports: never a URL, a field, Keycloak's text or an error's cause. */
export interface ErrorReport {
  code: ErrorCode;
  value?: CheckedValue;
  status?: number;
  /** For `blocked-url`: why, as one of the library's fixed strings. */
  reason?: string;
  /** Set on `blocked-url`, which is reported once per value and page load. */
  security?: true;
}

/** What an `onBeforeNavigate` hook learns: never the path, query or fields. */
export interface BeforeNavigate {
  reason: NavigationReason;
  method: "GET" | "POST";
  /** The target's origin, or its scheme (`myapp:`) when it has no origin. */
  origin: string;
}

/** A form's fields: what `new FormData(form)` gives, or name-value pairs. An array value sends one pair each. */
export type FormFields =
  | FormData
  | URLSearchParams
  | Record<string, string | readonly string[]>
  | Iterable<readonly [string, string]>;

/** A submit event: the DOM's, or a framework's such as React's, which carries the DOM event as `nativeEvent`. */
export interface SubmitEventLike {
  preventDefault(): void;
  currentTarget?: unknown;
  target?: unknown;
  submitter?: unknown;
  nativeEvent?: { target?: unknown; submitter?: unknown };
}

export interface LoginClient {
  /** Loads the step named by the page's `flow` query parameter. On a shown page, returns the state as it is. */
  start(): Promise<LoginState>;
  /**
   * Submits the current page's form: from a submit event (cancelled first), a
   * form element, or fields. `action` names the button: a name from
   * `state.actions`. Throws a `TypeError` at once for a missing or unknown
   * button, a file field, or an event without a form.
   */
  submit(page: SpaPage, input: SubmitEventLike | HTMLFormElement | FormFields, action?: string): Promise<LoginState>;
  /** The current state: the same object until the state changes. */
  getState(): LoginState;
  /** Calls `fn` now with the current state, then at each change. Returns its unsubscribe function. */
  subscribe(fn: (state: LoginState) => void): () => void;
  /** Calls `fn` once for each error. Returns its unregister function. */
  onError(fn: (report: ErrorReport) => void): () => void;
  /** Runs `hook` before each navigation the client makes. Returns its unregister function. */
  onBeforeNavigate(hook: (navigation: BeforeNavigate) => void | Promise<void>): () => void;
}

const MESSAGES: Record<ErrorCode, string> = {
  "no-login": "There is no sign-in in progress. Start again from the application.",
  "blocked-url": "Something went wrong. Start again from the application.",
  "expired-or-invalid": "This link has expired or is no longer valid. Start again from the application.",
  "step-unavailable": "This step can't be completed here. Start again from the application.",
  "unsupported-version": "This sign-in page can't be shown. Start again from the application.",
  network: "We couldn't reach the sign-in service. Check your connection and try again.",
  server: "The sign-in service had a problem. Try again.",
  "not-json": "The sign-in service answered in a way this page can't read.",
  "invalid-response": "The sign-in service answered in a way this page can't read.",
  "no-window": "call it in the browser, for example in useEffect",
  "signed-in": "You're signed in. Return to the application.",
};

const NOT_LATEST = "not from the latest page this client received";

/** The refusal reasons a report may carry: fixed library strings with nothing interpolated. */
export const REASONS: ReadonlySet<string> = new Set([
  NOT_LATEST,
  "missing",
  "not an absolute URL",
  "not an http(s) URL",
  "not on the SPA's origin",
  "not under the realms path",
  "carries user information",
  "has an encoded slash or backslash",
  "has an empty segment or a ; parameter",
  "not a path under the realms path",
  "an action-token path Keycloak does not route",
  "the action token could not be removed from the address bar",
  "the SPA has no origin to check against",
]);

// Per window, so per page load: the blocked values already reported, the
// clients started, and the clients told of a page restored from the bfcache.
const reported = new WeakMap<object, Set<string>>();
const started = new WeakSet<object>();
const restorers = new WeakMap<object, Set<() => void>>();

// Declared here, not from Node's types, so the published declarations need no
// @types/node. Read as exactly `process.env.NODE_ENV`, the text bundlers replace.
declare const process: { env: { NODE_ENV?: string } };

/** Development builds: a bundler replaces `process.env.NODE_ENV`; without one, development. */
export function isDevelopment(): boolean {
  try {
    return process.env.NODE_ENV !== "production";
  } catch {
    return true;
  }
}

/** An error's name for a development hint: never its message, which may hold a URL. */
function errorName(err: unknown): string {
  const name = (err as { name?: unknown } | null)?.name;
  return typeof name === "string" ? name : typeof err;
}

/** Calls `fn` so that a throw reaches the console and error trackers without stopping the caller. */
export function isolated(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    queueMicrotask(() => {
      throw err;
    });
  }
}

/** Registrations keyed by a token, so the same function can be registered twice. */
export function registry<T>() {
  const entries = new Map<symbol, T>();
  return {
    add(entry: T): () => void {
      const token = Symbol();
      entries.set(token, entry);
      return () => void entries.delete(token);
    },
    values: () => [...entries.values()],
    get size() {
      return entries.size;
    },
  };
}

type Holder = { run?: () => Promise<LoginState> };
type Subscriber = { fn: (state: LoginState) => void; since: number };

/** Creates a login client. Creating it does nothing; the window is looked up at each call. */
export function createLoginClient(options: LoginClientOptions = {}): LoginClient {
  const asked = options.beforeNavigateTimeout;
  const timeout = typeof asked === "number" && !Number.isNaN(asked) ? Math.min(Math.max(asked, 0), 5000) : 1000;
  const hooks = registry<(navigation: BeforeNavigate) => void | Promise<void>>();
  const subscribers = registry<Subscriber>();
  const errorHandlers = registry<(report: ErrorReport) => void>();
  const hinted = new Set<string>();
  const queue: Array<{ state: LoginState; seq: number }> = [];
  let delivering = false;
  let seq = 0;
  let crowdWarned = false;
  let state: LoginState = Object.freeze({ status: "idle" });
  let flow: URL | undefined;
  let actionUrl: string | undefined;
  let inflight: Promise<LoginState> | undefined;
  let retryHolder: Holder = {};
  let startedHere = false;

  const getWindow = (): ClientWindow | undefined => options.window ?? (globalThis as { window?: ClientWindow }).window;
  const doFetch: typeof fetch = (...args) => (options.fetch ?? globalThis.fetch)(...args);

  function setState(next: LoginState, holder: Holder = {}): void {
    // A retry holds the submitted fields: the next state change drops them.
    retryHolder.run = undefined;
    retryHolder = holder;
    state = Object.freeze(next);
    queue.push({ state, seq: ++seq });
    if (delivering) return;
    delivering = true;
    // A change made by a subscriber waits for the current round to finish.
    for (let item = queue.shift(); item; item = queue.shift()) {
      const { state: snapshot, seq: at } = item;
      for (const subscriber of subscribers.values()) {
        // A subscriber that joined during the round already has this state.
        if (at > subscriber.since) isolated(() => subscriber.fn(snapshot));
      }
    }
    delivering = false;
  }

  function hint(key: string, text: string): void {
    if (!isDevelopment() || hinted.has(key)) return;
    hinted.add(key);
    console.warn(`[unstyled-keycloak-client] ${text}`);
  }

  function fail(code: ErrorCode, extra: Partial<LoginError> = {}, kept?: Shown, run?: () => Promise<LoginState>, reason?: string): LoginState {
    // A retry needs something to run: a spent action token has nothing left to send.
    const retryable = (code === "network" || code === "server") && run !== undefined;
    const error: LoginError = { code, message: MESSAGES[code], retryable, ...extra };
    const holder: Holder = {};
    if (retryable && run) {
      holder.run = run;
      error.retry = () => (holder.run ? holder.run() : Promise.resolve(state));
    }
    setState({ status: "error", error: Object.freeze(error), ...kept } as LoginState, holder);
    report(error, reason);
    return state;
  }

  /** Tells the onError callbacks: the code and fixed library strings only, never a URL or Keycloak's text. */
  function report(error: LoginError, reason: string | undefined): void {
    // Back after signing in is the user's choice, not a fault to track.
    if (error.code === "signed-in") return;
    // Nobody to tell: keep a blocked URL unreported, so a handler registered later still hears of it.
    if (errorHandlers.size === 0) return;
    const out: ErrorReport = { code: error.code };
    if (error.value) out.value = error.value;
    if (error.status !== undefined) out.status = error.status;
    if (error.code === "blocked-url") {
      const win = getWindow();
      const seen = (win && reported.get(win)) ?? new Set<string>();
      if (win) reported.set(win, seen);
      if (seen.has(String(error.value))) return;
      seen.add(String(error.value));
      out.security = true;
      if (reason && REASONS.has(reason)) out.reason = reason;
      else if (reason && / scheme is refused$/.test(reason)) out.reason = "a refused scheme";
    }
    const frozen = Object.freeze(out);
    for (const fn of errorHandlers.values()) isolated(() => fn(frozen));
  }

  /** The object entries of a page list. A payload is untrusted at runtime, so each key may be missing whatever its type says. */
  function entries<T extends object = Record<string, unknown>>(raw: unknown, kind: string): Partial<T>[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) {
      hint(`shape:${kind}`, `left out the page's ${kind}: not a list`);
      return [];
    }
    return raw.filter((entry): entry is Partial<T> => {
      const ok = typeof entry === "object" && entry !== null;
      if (!ok) hint(`shape:${kind}`, `left out a malformed entry of the page's ${kind}`);
      return ok;
    });
  }

  function links(page: SpaPage, origin: string): CheckedLink[] {
    const out: CheckedLink[] = [];
    const add = (type: string, label: unknown, raw: unknown, external: boolean) => {
      try {
        const url = external ? checkHttpUrl(raw, "link") : checkRealmUrl(raw, "link", origin);
        out.push(Object.freeze({ type, label: typeof label === "string" ? label : type, href: url.href }));
      } catch {
        hint(`link:${type}`, `left out a ${type} link whose URL failed its check`);
      }
    };
    for (const link of entries(page.links, "links")) {
      const type = String(link.type);
      add(type, link.label, link.url, type === "back-to-application");
    }
    for (const provider of entries(page.socialProviders, "socialProviders")) {
      let href: string | undefined;
      try {
        href = new URL(String(provider.loginUrl), origin).href;
      } catch {
        href = undefined;
      }
      add(`idp-${String(provider.alias)}`, provider.displayName, href, false);
    }
    return out;
  }

  /** The page's buttons: the primary first, then each secondary action. */
  function actions(page: SpaPage): CheckedAction[] {
    const out: CheckedAction[] = [];
    const form = page.form;
    if (form && typeof form === "object") {
      const name = typeof form.submitName === "string" ? form.submitName : "";
      out.push(Object.freeze({ name, label: typeof form.submitLabel === "string" ? form.submitLabel : "", primary: true }));
    }
    for (const entry of entries<SecondaryAction>(page.secondaryActions, "secondaryActions")) {
      if (typeof entry.name !== "string" || entry.name === "") {
        hint("shape:secondaryActions", "left out an entry of the page's secondaryActions without a name");
        continue;
      }
      out.push(Object.freeze({ name: entry.name, label: typeof entry.label === "string" ? entry.label : entry.name, primary: false }));
    }
    return out;
  }

  function shown(page: SpaPage, origin: string): Shown {
    return { page, links: Object.freeze(links(page, origin)), actions: Object.freeze(actions(page)) };
  }

  async function navigate(win: ClientWindow, reason: NavigationReason, url: URL, fields?: Record<string, string>): Promise<LoginState> {
    setState({ status: "navigating", reason });
    const done = state;
    const origin = url.origin === "null" ? url.protocol : url.origin;
    const navigation: BeforeNavigate = Object.freeze({ reason, method: fields ? "POST" : "GET", origin });
    const running = hooks.values().map((hook) => {
      try {
        return Promise.resolve(hook(navigation)).catch((err) => isolated(() => { throw err; }));
      } catch (err) {
        isolated(() => {
          throw err;
        });
        return Promise.resolve();
      }
    });
    if (running.length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.all(running), new Promise<void>((resolve) => (timer = setTimeout(resolve, timeout)))]);
      clearTimeout(timer);
    }
    // A throw here leaves the state at navigating: it is not an answer from the sign-in service.
    if (!fields) {
      try {
        win.location.replace(url.href);
      } catch (err) {
        hint("navigation", `the browser refused the navigation (${errorName(err)})`);
      }
      return done;
    }
    const form = win.document.createElement("form");
    form.setAttribute("method", "post");
    form.setAttribute("action", url.href);
    form.setAttribute("rel", "noreferrer");
    for (const [name, value] of Object.entries(fields)) {
      const input = win.document.createElement("input");
      input.setAttribute("type", "hidden");
      input.setAttribute("name", name);
      input.setAttribute("value", value);
      form.appendChild(input);
    }
    let submitted = false;
    try {
      win.document.body.appendChild(form);
      // The prototype's submit: a field named "submit" shadows form.submit.
      const proto = Object.getPrototypeOf(form) as Partial<HTMLFormElement> | null;
      (typeof proto?.submit === "function" ? proto.submit : form.submit).call(form);
      submitted = true;
      // Removed after a macrotask, so that no browser cancels the planned
      // navigation; a page restored from the bfcache then keeps no code.
      setTimeout(() => form.remove(), 0);
    } catch (err) {
      hint("navigation", `the browser refused the navigation (${errorName(err)})`);
    } finally {
      if (!submitted) form.remove();
    }
    return done;
  }

  /** Settles a step: a page, a navigation, or an error. */
  async function settle(win: ClientWindow, step: Step, current: Shown | undefined, run: (() => Promise<LoginState>) | undefined): Promise<LoginState> {
    switch (step.kind) {
      case "page": {
        const page = Object.freeze({ ...step.page }) as SpaPage;
        actionUrl = typeof page.actionUrl === "string" ? page.actionUrl : undefined;
        setState({ status: "page", ...shown(page, win.location.origin) });
        return state;
      }
      case "redirect":
        return navigate(win, "complete", checkTerminalUrl(step.url.href, "redirect"));
      case "form-post":
        return navigate(win, "complete", checkTerminalUrl(step.url.href, "formPost.url"), step.fields);
      case "browser":
        actionUrl = undefined;
        return step.browserUrl
          ? navigate(win, "keycloak-page", step.browserUrl)
          : fail("step-unavailable", { details: unavailableDetails(step.page, step.page.page) });
      case "unsupported-contract":
        actionUrl = undefined;
        return step.browserUrl ? navigate(win, "unsupported-contract", step.browserUrl) : fail("unsupported-version");
      case "unavailable":
        actionUrl = undefined;
        return fail("step-unavailable", { status: step.status, details: unavailableDetails(step.page, step.page.pageAlias, step.page.error) });
      case "keycloak-error":
        actionUrl = undefined;
        return fail("expired-or-invalid", { status: step.status, ...(step.message && { message: step.message }) });
      case "refused":
        return refusal(new RefusedValueError(step.value, step.reason));
      case "failure":
        if (step.reason === "not-json") {
          hint("not-json", "a login step answered with something other than JSON: is the realm's login theme `unstyled` (or one that extends it), and does the edge or dev proxy route /realms to Keycloak?");
          return fail("not-json", { status: step.status });
        }
        if (step.reason === "http-status") return fail("server", { status: step.status }, current, run);
        return fail("invalid-response", { status: step.status });
    }
  }

  function refusal(err: unknown): LoginState {
    if (!(err instanceof RefusedValueError)) throw err;
    if (err.value === "flow" && err.reason === "missing") return fail("no-login");
    if (err.reason === NOT_LATEST) hint("not-latest", "submit() got a page that is not this client's latest: pass the page from the current state, and create one client per page load.");
    return fail("blocked-url", { value: err.value }, undefined, undefined, err.reason);
  }

  async function request(win: ClientWindow, url: URL, init: RequestInit, current: Shown | undefined, run: () => Promise<LoginState>, starting: boolean): Promise<LoginState> {
    let response: Response;
    try {
      response = await doFetch(url.href, {
        ...init,
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        redirect: "follow",
        referrerPolicy: "no-referrer",
      });
    } catch {
      if (starting) hint("network-start", "the first login step got no answer: check KC_HOSTNAME, and that the SPA is served on Keycloak's origin.");
      inflight = undefined;
      return fail("network", {}, current, run);
    }
    // The server answered, so an action token is spent: no later start() fetches it again.
    const spent = starting && flow !== undefined && isActionToken(flow);
    if (spent) flow = undefined;
    try {
      const step = await readStep(response, win.location.origin);
      // The answer is in: a subscriber told of it may make the next call.
      inflight = undefined;
      return await settle(win, step, current, spent ? undefined : run);
    } catch (err) {
      inflight = undefined;
      hint("invalid-response", `a login step's answer could not be read (${errorName(err)})`);
      return fail("invalid-response");
    }
  }

  /** Runs a call unless one is pending. The pending mark is set before the call changes any state. */
  function guarded(call: () => Promise<LoginState>): Promise<LoginState> {
    if (inflight) return inflight;
    let settleWith!: (result: Promise<LoginState>) => void;
    const running = new Promise<LoginState>((resolve) => (settleWith = resolve));
    inflight = running;
    const clear = () => {
      if (inflight === running) inflight = undefined;
    };
    settleWith(call().finally(clear));
    return running;
  }

  function noWindow(): Promise<LoginState> {
    hint("no-window", "start() and submit() need a browser window: call them in the browser, for example in useEffect.");
    return Promise.resolve(Object.freeze({ status: "error", error: Object.freeze({ code: "no-window", message: MESSAGES["no-window"], retryable: false }) }) as LoginState);
  }

  /** Back from the bfcache while leaving: after a completed login there is nothing to restart. */
  function restore(): void {
    if (state.status !== "navigating") return;
    if (flow && isActionToken(flow)) flow = undefined;
    if (state.reason === "complete") {
      fail("signed-in");
      return;
    }
    setState({ status: "idle" });
    start().catch((err) => isolated(() => {
      throw err;
    }));
  }

  function watchRestore(win: ClientWindow): void {
    let clients = restorers.get(win);
    if (!clients) {
      const registered = new Set<() => void>();
      clients = registered;
      restorers.set(win, registered);
      win.addEventListener("pageshow", (event) => {
        if (!(event as PageTransitionEvent).persisted) return;
        for (const fn of registered) isolated(fn);
      });
    }
    clients.add(restore);
  }

  function markStarted(win: ClientWindow): void {
    if (started.has(win)) {
      if (!startedHere) hint("clients", "a second login client started in this window: create one client per page load, at module scope.");
    } else started.add(win);
    startedHere = true;
  }

  function start(): Promise<LoginState> {
    // A remount keeps the shown page and its one-time messages.
    if (state.status === "page" || state.status === "submitting") return Promise.resolve(state);
    // A finished login, here or restored from the bfcache, never starts again.
    if (state.status === "navigating" || (state.status === "error" && state.error.code === "signed-in")) return Promise.resolve(state);
    if (inflight) return inflight;
    const win = getWindow();
    if (!win) return noWindow();
    return guarded(async () => {
      watchRestore(win);
      markStarted(win);
      if (!flow) {
        let resolved: URL;
        try {
          resolved = resolveFlow(new URL(win.location.href).searchParams.get("flow"), win.location.origin);
        } catch (err) {
          return refusal(err);
        }
        if (isActionToken(resolved)) {
          // The token leaves the address bar before anything fetches it, or nothing does.
          try {
            const address = new URL(win.location.href);
            address.searchParams.delete("flow");
            win.history.replaceState(null, "", address.href);
          } catch {
            return refusal(new RefusedValueError("flow", "the action token could not be removed from the address bar"));
          }
        }
        flow = resolved;
      }
      const target = flow;
      setState({ status: "loading" });
      return request(win, target, {}, undefined, start, true);
    });
  }

  function submit(page: SpaPage, input: SubmitEventLike | HTMLFormElement | FormFields, action?: string): Promise<LoginState> {
    // A submit event is cancelled before anything else, or the browser submits the form itself.
    let form: HTMLFormElement | undefined;
    let submitter: unknown;
    if (isEvent(input)) {
      input.preventDefault();
      form = [input.currentTarget, input.nativeEvent?.target, input.target].find(isForm);
      if (!form) throw new TypeError("submit() got an event without a form: pass the form's submit event");
      submitter = input.nativeEvent?.submitter ?? input.submitter;
    } else if (isForm(input)) {
      form = input;
    }
    // A finished login, here or restored from the bfcache, never starts again.
    if (state.status === "navigating" || (state.status === "error" && state.error.code === "signed-in")) return Promise.resolve(state);
    if (inflight) return inflight;
    const win = getWindow();
    if (!win) return noWindow();
    // Everything that can throw runs now, before anything is sent.
    const FormDataOf = win.FormData ?? FormData;
    const params = toParams(form ? new FormDataOf(form, (submitter as HTMLElement | null | undefined) ?? null) : (input as FormFields));
    const submitterName = submitter ? ((submitter as Element).getAttribute?.("name") ?? "") : undefined;
    if (action !== undefined && submitterName) params.delete(submitterName);
    applyAction(page, params, action ?? submitterName);
    if (isDevelopment() && String(page.form?.method).toUpperCase() === "GET") {
      hint(`get:${page.page}`, `page "${page.page}" sends its fields in the URL (form method GET); that is expected for device-verify-user-code.`);
    }
    const current = currentPage();
    return guarded(async () => {
      let target: URL;
      try {
        if (typeof page.actionUrl !== "string" || page.actionUrl !== actionUrl) {
          throw new RefusedValueError("actionUrl", NOT_LATEST);
        }
        target = checkRealmUrl(page.actionUrl, "actionUrl", win.location.origin);
      } catch (err) {
        return refusal(err);
      }
      const sendForm = (): Promise<LoginState> => {
        if (current) setState({ status: "submitting", ...current });
        const retry = () => guarded(sendForm);
        if (String(page.form?.method).toUpperCase() === "GET") {
          const url = new URL(target.href);
          for (const [name, value] of params) url.searchParams.append(name, value);
          return request(win, url, {}, current, retry, false);
        }
        return request(win, target, { method: "POST", body: params }, current, retry, false);
      };
      return sendForm();
    });
  }

  function currentPage(): Shown | undefined {
    if (state.page && state.links && state.actions) return { page: state.page, links: state.links, actions: state.actions };
    return undefined;
  }

  return {
    start,
    submit,
    getState: () => state,
    subscribe(fn) {
      const unsubscribe = subscribers.add({ fn, since: seq });
      if (subscribers.size > 50 && !crowdWarned) {
        crowdWarned = true;
        hint("crowd", "more than 50 subscribers: is a component subscribing without unsubscribing?");
      }
      isolated(() => fn(state));
      return unsubscribe;
    },
    onError: (fn) => errorHandlers.add(fn),
    onBeforeNavigate: (hook) => hooks.add(hook),
  };
}

/** What a page says about a step it can't complete. */
function unavailableDetails({ messages }: JsonLoginPayload, alias: unknown, reason?: unknown): UnavailableDetails {
  return Object.freeze({
    ...(typeof alias === "string" && { page: alias }),
    ...(typeof reason === "string" && { reason }),
    messages,
  });
}

function isEvent(input: unknown): input is SubmitEventLike {
  return typeof (input as SubmitEventLike | null)?.preventDefault === "function";
}

function isForm(input: unknown): input is HTMLFormElement {
  return typeof (input as Element | null)?.tagName === "string" && (input as Element).tagName.toUpperCase() === "FORM";
}

/** Adds the chosen button with the page's own value. The DOM's value is never used. */
function applyAction(page: SpaPage, params: URLSearchParams, chosen: string | undefined): void {
  const form = page.form;
  const primary = typeof form?.submitName === "string" ? form.submitName : "";
  const secondary = (Array.isArray(page.secondaryActions) ? page.secondaryActions : []).filter(
    (entry) => typeof entry === "object" && entry !== null && typeof entry.name === "string" && entry.name !== "",
  );
  const names = secondary.map((entry) => entry.name);
  if (chosen === undefined) {
    const carried = [primary, ...names].find((name) => name !== "" && params.has(name));
    if (carried !== undefined) chosen = carried;
    else if (names.length === 0) chosen = primary;
    else {
      throw new TypeError(
        `submit() on page "${page.page}" needs the button the user pressed: it has secondary actions [${names.join(", ")}]. Pass the submit event, or the action name.`,
      );
    }
  }
  if (chosen === primary || chosen === "") {
    if (primary !== "") params.set(primary, typeof form?.submitValue === "string" ? form.submitValue : "");
    return;
  }
  const entry = secondary.find((candidate) => candidate.name === chosen);
  if (!entry) {
    throw new TypeError(`submit() on page "${page.page}" has no action "${chosen}": its actions are [${[primary, ...names].filter(Boolean).join(", ")}].`);
  }
  params.set(chosen, typeof entry.value === "string" ? entry.value : "");
}

function toParams(fields: FormFields): URLSearchParams {
  const params = new URLSearchParams();
  const entries: Iterable<readonly [string, unknown]> = Symbol.iterator in fields ? fields : Object.entries(fields);
  for (const [name, value] of entries) {
    for (const one of Array.isArray(value) ? value : [value]) {
      if (typeof one !== "string") throw new TypeError(`Field ${name} is not text; login forms take no files`);
      params.append(name, one);
    }
  }
  return params;
}
