import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLoginClient, type ClientWindow } from "./client.js";
import type { SpaPage } from "./steps.js";
import {
  ACTION, FLOW, ORIGIN, REQUEST, SCHEMES, button, collectMicrotaskThrows, domForm, FakeElement, FakeForm, flowAt, html, json, onPage, page, sent, setup, submitEvent, warnings,
} from "./test-support.js";

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("the window", () => {
  it("is not needed to create the client; without it a call resolves to no-window", async () => {
    const client = createLoginClient();
    const expected = { status: "error", error: { code: "no-window", message: "call it in the browser, for example in useEffect", retryable: false } };
    expect(await client.start()).toEqual(expected);
    expect(await client.submit(page() as SpaPage, {})).toEqual(expected);
  });

  it("is looked up at each call", async () => {
    const { win } = setup();
    const client = createLoginClient({ fetch: async () => json(page()) });
    vi.stubGlobal("window", win);
    expect(await client.start()).toMatchObject({ status: "page" });
  });
});

describe("start", () => {
  it("fetches the flow as JSON with the session cookies and no referrer, and settles on the page", async () => {
    const { client, fetch } = setup(undefined, json(page()));
    const state = await client.start();
    expect(fetch).toHaveBeenCalledWith(`${ORIGIN}${FLOW}`, REQUEST);
    expect(state).toMatchObject({ status: "page", page: { page: "login" }, links: [], actions: [{ name: "", label: "Sign in", primary: true }] });
    expect(Object.isFrozen(state) && Object.isFrozen(state.page)).toBe(true);
  });

  it("is no-login without a flow", async () => {
    const { client, fetch } = setup(`${ORIGIN}/login`);
    expect(await client.start()).toMatchObject({ status: "error", error: { code: "no-login" } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["//evil.example/realms/app", "https://evil.example/realms/app/x", "/realms/app%2fx", ...SCHEMES.map((s) => `${s}alert(1)`)])(
    "blocks the flow %s and fetches nothing",
    async (flow) => {
      const { client, fetch } = setup(flowAt(flow));
      expect(await client.start()).toMatchObject({ status: "error", error: { code: "blocked-url", value: "flow", retryable: false } });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("removes an action-token flow from the address bar before fetching it", async () => {
    const token = "/realms/app/login-actions/action-token?key=secret";
    const { client, fetch, win } = setup(`${flowAt(token)}&lang=en`);
    fetch.mockImplementationOnce(async () => {
      expect(win.location.href).toBe(`${ORIGIN}/login?lang=en`);
      return json(page());
    });
    await client.start();
    expect(fetch).toHaveBeenCalledWith(`${ORIGIN}${token}`, REQUEST);
  });

  it("fetches nothing when the token can't leave the address bar", async () => {
    const { client, fetch, win } = setup(flowAt("/realms/app/login-actions/action-token?key=k"));
    win.history.replaceState.mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(await client.start()).toMatchObject({ error: { code: "blocked-url", value: "flow" } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["not-json", html(200)],
    ["server", html(500)],
    ["expired-or-invalid", json({ error: "expired" }, 400)],
  ])("never fetches a spent action token again, after %s", async (code, response) => {
    const { client, fetch } = setup(flowAt("/realms/app/login-actions/action-token?key=k"), response);
    const failed = await client.start();
    expect(failed).toMatchObject({ error: { code, retryable: false } });
    expect(failed.status === "error" && failed.error.retry).toBeUndefined();
    expect(await client.start()).toMatchObject({ error: { code: "no-login" } });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("fetches an action token again after a network failure, which it never reached", async () => {
    const token = "/realms/app/login-actions/action-token?key=k";
    const { client, fetch } = setup(flowAt(token), new TypeError("Failed to fetch"), json(page()));
    expect(await client.start()).toMatchObject({ error: { code: "network" } });
    expect(await client.start()).toMatchObject({ status: "page" });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${ORIGIN}${token}`, `${ORIGIN}${token}`]);
  });

  it("gives a repeat call while one is pending the same promise, and a submit sends nothing", async () => {
    const { client, fetch } = setup(undefined, json(page()));
    const first = client.start();
    expect(client.start()).toBe(first);
    expect(client.submit(page() as SpaPage, {})).toBe(first);
    await first;
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("returns a shown page as it is, so a remount keeps its one-time messages", async () => {
    const { client, fetch, state } = await onPage(page({ messages: [{ type: "info", text: "Check your email." }] }));
    expect(await client.start()).toBe(state);
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("errors", () => {
  it.each([
    ["network", new TypeError("Failed to fetch"), { code: "network", retryable: true }],
    ["server", html(502), { code: "server", retryable: true, status: 502 }],
    ["not-json", html(200), { code: "not-json", retryable: false }],
    ["invalid-response", json({ hello: "world" }), { code: "invalid-response", retryable: false }],
    ["step-unavailable", json(page({ page: "unavailable", error: "render_failed", actionUrl: undefined }), 500), { code: "step-unavailable", status: 500 }],
    ["expired-or-invalid", json({ error: "Action expired." }, 400), { code: "expired-or-invalid", message: "Action expired.", status: 400 }],
    ["blocked-url", json({ redirect: "javascript:alert(1)" }), { code: "blocked-url", value: "redirect" }],
    ["step-unavailable without a browserUrl", json(page({ handoff: "browser" })), { code: "step-unavailable" }],
    ["unsupported-version without a browserUrl", json(page({ contractVersion: "json-login-v2" })), { code: "unsupported-version" }],
  ])("maps %s", async (_what, answer, error) => {
    const { client, win } = setup(undefined, answer);
    const state = await client.start();
    expect(state).toMatchObject({ status: "error", error });
    expect(win.location.replace).not.toHaveBeenCalled();
  });

  it.each([
    [
      "an unavailable page",
      json(page({ page: "unavailable", pageAlias: "custom-form", error: "unsupported_page", messages: [{ type: "error", text: "Not here.", key: "notHere", args: [1] }, { type: "info", text: "Try later." }], actionUrl: undefined }), 200),
      { page: "custom-form", reason: "unsupported_page", messages: [{ type: "error", text: "Not here.", key: "notHere", args: [1] }, { type: "info", text: "Try later." }] },
    ],
    [
      "a browser page without a browserUrl",
      json(page({ page: "login", handoff: "browser", messages: [{ type: "error", text: "Session gone." }] })),
      { page: "login", messages: [{ type: "error", text: "Session gone." }] },
    ],
  ])("gives step-unavailable the details of %s", async (_what, answer, details) => {
    const { client } = setup(undefined, answer);
    const state = await client.start();
    if (state.status !== "error") throw new Error("expected an error");
    expect(state.error.code).toBe("step-unavailable");
    expect(state.error.details).toEqual(details);
    expect(Object.isFrozen(state.error.details)).toBe(true);
  });

  it("gives no details to other errors", async () => {
    const { client } = setup(undefined, json({ error: "Action expired." }, 400));
    const state = await client.start();
    if (state.status !== "error") throw new Error("expected an error");
    expect(state.error.details).toBeUndefined();
  });

  it("turns a throw while settling into invalid-response, not a rejection, and hints only the error's name", async () => {
    const { client, win, fetch } = setup(undefined, json(page()));
    const origin = win.location.origin;
    Object.defineProperty(win.location, "origin", {
      get() {
        if (fetch.mock.calls.length > 0) throw new RangeError(`no origin at ${ACTION}`);
        return origin;
      },
    });
    expect(await client.start()).toMatchObject({ status: "error", error: { code: "invalid-response" } });
    expect(warnings(warn)).toEqual(["[unstyled-keycloak-client] a login step's answer could not be read (RangeError)"]);
  });

  it("retries the same call, and forgets the retry at the next state change", async () => {
    const { client, fetch } = setup(undefined, new TypeError("Failed to fetch"), json(page()));
    const failed = await client.start();
    if (failed.status !== "error") throw new Error("expected an error");
    expect(await failed.error.retry!()).toMatchObject({ status: "page" });
    expect(await failed.error.retry!()).toMatchObject({ status: "page" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps the page on a retryable submit failure, replays the same fields, then forgets them", async () => {
    const { client, fetch, page: login } = await onPage(page({ links: [{ type: "register", url: `${ORIGIN}/realms/app/register`, label: "Register" }] }));
    fetch.mockResolvedValueOnce(html(503));
    const failed = await client.submit(login, { username: "alice", password: "pw" });
    expect(failed).toMatchObject({ status: "error", error: { code: "server" }, page: login, links: [{ type: "register" }], actions: [{ primary: true }] });
    fetch.mockResolvedValueOnce(json(page()));
    if (failed.status !== "error") throw new Error("expected an error");
    await failed.error.retry!();
    expect(sent(fetch, 2)).toBe(sent(fetch, 1));
    await failed.error.retry!();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("drops the page on a submit failure that can't be retried", async () => {
    const { client, fetch, page: login } = await onPage();
    fetch.mockResolvedValueOnce(json({ error: "Cookie not found." }, 400));
    const failed = await client.submit(login, {});
    expect(failed).toMatchObject({ status: "error", error: { code: "expired-or-invalid" } });
    expect(failed.page).toBeUndefined();
  });
});

describe("hints", () => {
  const leaks = /secret|key=|flow=|session_code|https?:|evil|javascript/;

  it("hints once per failure, without a query, flow, actionUrl or token", async () => {
    const { client } = setup(flowAt("/realms/app/login-actions/action-token?key=secret"), html(200), html(200));
    await client.start();
    await client.start();
    expect(warnings(warn)).toEqual([expect.stringMatching(/theme `unstyled`/)]);
    expect(warnings(warn).join()).not.toMatch(leaks);
  });

  it("hints KC_HOSTNAME when the first step gets no answer", async () => {
    const { client } = setup(flowAt("/realms/app/login-actions/action-token?key=secret"), new TypeError("Failed to fetch https://login.example.com"));
    await client.start();
    expect(warnings(warn)).toEqual([expect.stringMatching(/KC_HOSTNAME/)]);
    expect(warnings(warn).join()).not.toMatch(leaks);
  });

  it("says exactly what to do about a page that is not the latest", async () => {
    const { client, fetch, page: login } = await onPage();
    const stale = { ...login, actionUrl: `${ORIGIN}/realms/app/login-actions/authenticate?session_code=secret` } as SpaPage;
    expect(await client.submit(stale, {})).toMatchObject({ error: { code: "blocked-url", value: "actionUrl" } });
    expect(fetch).toHaveBeenCalledOnce();
    expect(warnings(warn)).toEqual([
      "[unstyled-keycloak-client] submit() got a page that is not this client's latest: pass the page from the current state, and create one client per page load.",
    ]);
  });

  it("prints nothing in a production build", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { client } = setup(undefined, json(page({ links: [{ type: "proceed", url: "javascript:x", label: "Go" }], form: { method: "GET", submitLabel: "Go", fields: [] } })), html(200));
    const shown = await client.start();
    if (shown.status !== "page") throw new Error("expected a page");
    await client.submit(shown.page, {});
    await createLoginClient().start();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("submit", () => {
  it("cancels a submit event synchronously, before anything else", async () => {
    const { client, fetch, page: login } = await onPage();
    const event = submitEvent(domForm({ username: "alice" }), button(null));
    fetch.mockResolvedValueOnce(json(page()));
    const pending = client.submit(login, event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    await pending;
    expect(sent(fetch, 1)).toBe("username=alice");
  });

  it("cancels the event while a request is pending, while navigating, and before throwing for an event without a form", async () => {
    const { client, fetch, page: login } = await onPage();
    fetch.mockResolvedValueOnce(json({ redirect: "https://app.example/cb" }));
    const pending = client.submit(login, {});
    const whilePending = submitEvent(domForm());
    expect(client.submit(login, whilePending)).toBe(pending);
    expect(whilePending.preventDefault).toHaveBeenCalledOnce();
    await pending;
    const whileNavigating = submitEvent(domForm());
    await client.submit(login, whileNavigating);
    expect(whileNavigating.preventDefault).toHaveBeenCalledOnce();
    const formless = submitEvent(null);
    expect(() => client.submit(login, formless)).toThrow("submit() got an event without a form");
    expect(formless.preventDefault).toHaveBeenCalledOnce();
  });

  it("reads a React event: the native submitter and the form", async () => {
    const { client, fetch, page: shown } = await onPage(page({ page: "oauth-grant", form: { method: "POST", submitLabel: "Yes", submitName: "accept", submitValue: "Yes", fields: [] }, secondaryActions: [{ name: "cancel", type: "submit", label: "No", value: "No" }] }));
    const form = domForm({ scope: "openid" });
    const reactEvent = { preventDefault: vi.fn(), currentTarget: form, target: form, nativeEvent: { target: form, submitter: button("cancel") } };
    fetch.mockResolvedValueOnce(json(page()));
    await client.submit(shown, reactEvent);
    expect(sent(fetch, 1)).toBe("scope=openid&cancel=No");
  });

  it("posts form-encoded fields to the page's actionUrl, an array value once per item", async () => {
    const { client, fetch, page: login } = await onPage();
    fetch.mockResolvedValueOnce(json(page()));
    await client.submit(login, { username: "alice", scope: ["a", "b"] });
    expect(fetch.mock.calls[1]).toEqual([ACTION, { ...REQUEST, method: "POST", body: expect.any(URLSearchParams) }]);
    expect(sent(fetch, 1)).toBe("username=alice&scope=a&scope=b");
  });

  it("sends a GET form's fields in the query, warning once per page", async () => {
    const device = page({ page: "device-verify-user-code", form: { method: "get", submitLabel: "Go", fields: [] } });
    const { client, fetch, page: shown } = await onPage(device);
    fetch.mockResolvedValueOnce(json(device));
    const next = await client.submit(shown, { device_user_code: "ABCD" });
    expect(fetch.mock.calls[1]).toEqual([`${ACTION}&device_user_code=ABCD`, REQUEST]);
    fetch.mockResolvedValueOnce(json(page()));
    await client.submit(next.page!, { device_user_code: "EFGH" });
    expect(warnings(warn)).toEqual([expect.stringContaining("expected for device-verify-user-code")]);
  });

  it("throws at once for a file field", async () => {
    const { client, page: login } = await onPage();
    const data = new FormData();
    data.append("upload", new Blob(["x"]));
    expect(() => client.submit(login, data)).toThrow(TypeError);
  });

  describe("the action", () => {
    const grant = page({ page: "oauth-grant", form: { method: "POST", submitLabel: "Yes", submitName: "accept", submitValue: "Yes", fields: [] }, secondaryActions: [{ name: "cancel", type: "submit", label: "No", value: "No" }] });
    const plain = page({ page: "oauth-grant", form: { method: "POST", submitLabel: "Yes", submitName: "accept", submitValue: "Yes", fields: [] } });
    const otp = page({ page: "otp", secondaryActions: [{ name: "tryAnotherWay", type: "submit", label: "Try another way", value: "on" }] });

    it("lists the buttons, primary first, values left out", async () => {
      const { state } = await onPage(grant);
      expect(state.actions).toEqual([
        { name: "accept", label: "Yes", primary: true },
        { name: "cancel", label: "No", primary: false },
      ]);
    });

    it.each([
      ["fields on a page with no secondary actions: the primary", plain, {}, undefined, "accept=Yes"],
      ["a form element: the primary", plain, domForm({ code: "1" }), undefined, "code=1&accept=Yes"],
      ["the primary named", grant, {}, "accept", "accept=Yes"],
      ["an unnamed primary on a page with secondary actions", otp, {}, "", ""],
      ["a secondary action named, with the page's value", otp, { totp: "1" }, "tryAnotherWay", "totp=1&tryAnotherWay=on"],
      ["fields that carry the secondary action", otp, { tryAnotherWay: "x" }, undefined, "tryAnotherWay=on"],
      ["fields that carry the primary", grant, { accept: "x" }, undefined, "accept=Yes"],
      ["an event whose submitter is a secondary button", grant, submitEvent(domForm(), button("cancel")), undefined, "cancel=No"],
      ["an event whose submitter has no name: the primary", grant, submitEvent(domForm(), button(null)), undefined, "accept=Yes"],
      ["an explicit action over the button the DOM reports", grant, submitEvent(domForm(), button("cancel")), "accept", "accept=Yes"],
    ])("sends %s", async (_what, body, input, action, expected) => {
      const { client, fetch, page: shown } = await onPage(body as Record<string, unknown>);
      fetch.mockResolvedValueOnce(json(page()));
      await client.submit(shown, input as Record<string, string>, action);
      expect(sent(fetch, 1)).toBe(expected);
    });

    it("throws at once when a page with secondary actions gets no button, or an unknown one", async () => {
      const { client, fetch, page: shown } = await onPage(otp);
      expect(() => client.submit(shown, domForm() as unknown as HTMLFormElement)).toThrow(
        'submit() on page "otp" needs the button the user pressed: it has secondary actions [tryAnotherWay]. Pass the submit event, or the action name.',
      );
      expect(() => client.submit(shown, {}, "deny")).toThrow('submit() on page "otp" has no action "deny": its actions are [tryAnotherWay].');
      expect(fetch).toHaveBeenCalledOnce();
    });

    it.each([
      ["a null entry", [null, { name: "tryAnotherWay", label: "Try another way", value: "on" }]],
      ["an entry without a name", [{ label: "?" }, { name: "tryAnotherWay", label: "Try another way", value: "on" }]],
    ])("leaves out %s of secondaryActions, with a hint", async (_what, secondaryActions) => {
      const { state } = await onPage(page({ secondaryActions }));
      expect(state.actions.map((a) => a.name)).toEqual(["", "tryAnotherWay"]);
      expect(warnings(warn)).toEqual([expect.stringContaining("secondaryActions")]);
    });
  });
});

describe("navigation", () => {
  const ordered = async (answer: Response, expected: string) => {
    const { client, log } = setup(undefined, answer);
    client.onBeforeNavigate(() => void log.push("hook"));
    const state = await client.start().then((settled) => (log.push("promise"), settled));
    expect(state).toEqual({ status: "navigating", reason: expected });
    return log;
  };

  it("runs the hooks, replaces the page, then resolves", async () => {
    expect(await ordered(json({ redirect: "https://app.example/cb?code=c" }), "complete")).toEqual(["hook", "navigate:https://app.example/cb?code=c", "promise"]);
  });

  it("posts a form post from the top level with no referrer, then removes the form", async () => {
    const { client, forms, log } = setup(undefined, json({ formPost: { url: "https://app.example/cb", fields: { code: "c", submit: "x" } } }));
    expect(await client.start()).toEqual({ status: "navigating", reason: "complete" });
    expect(forms[0]!.attributes).toEqual({ method: "post", action: "https://app.example/cb", rel: "noreferrer" });
    expect(forms[0]!.children.map((input) => input.attributes)).toEqual([
      { type: "hidden", name: "code", value: "c" },
      { type: "hidden", name: "submit", value: "x" },
    ]);
    expect(log).toEqual(["append", "navigate:post"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toEqual(["append", "navigate:post", "remove"]);
  });

  it.each([
    ["the redirect", { redirect: "https://app.example/cb?code=c" }],
    ["the form's submit", { formPost: { url: "https://app.example/cb", fields: { code: "c" } } }],
  ])("stays navigating when %s throws, removes the form, hints the error's name and nothing else", async (_what, answer) => {
    const { client, win, forms, log } = setup(undefined, json(answer));
    const refuse = () => {
      throw new DOMException(`refused https://app.example/cb?code=c`, "SecurityError");
    };
    win.location.replace.mockImplementation(refuse);
    vi.spyOn(FakeForm.prototype, "submit").mockImplementation(function (this: FakeForm) {
      this.log.push("navigate:post");
      refuse();
    });
    expect(await client.start()).toEqual({ status: "navigating", reason: "complete" });
    expect(log).toEqual(forms.length > 0 ? ["append", "navigate:post", "remove"] : []);
    expect(warnings(warn)).toEqual(["[unstyled-keycloak-client] the browser refused the navigation (SecurityError)"]);
  });

  it("removes the form when appending it throws", async () => {
    const { client, win, log } = setup(undefined, json({ formPost: { url: "https://app.example/cb", fields: { code: "c" } } }));
    win.document.body.appendChild.mockImplementation(() => {
      throw new TypeError("no body");
    });
    expect(await client.start()).toEqual({ status: "navigating", reason: "complete" });
    expect(log).toEqual(["remove"]);
    expect(warnings(warn)).toEqual(["[unstyled-keycloak-client] the browser refused the navigation (TypeError)"]);
  });

  it("submits a form whose submit is its own method", async () => {
    const { client, win } = setup(undefined, json({ formPost: { url: "https://app.example/cb", fields: {} } }));
    const form = { setAttribute: vi.fn(), appendChild: vi.fn(), submit: vi.fn(), remove: vi.fn() };
    win.document.createElement = ((tag: string) => (tag === "form" ? form : new FakeElement([]))) as typeof win.document.createElement;
    await client.start();
    expect(form.submit).toHaveBeenCalledOnce();
  });

  it.each([
    [page({ handoff: "browser", browserUrl: `${ORIGIN}/realms/app/x?y=1` }), "keycloak-page"],
    [page({ contractVersion: "json-login-v2", browserUrl: `${ORIGIN}/realms/app/x?y=1` }), "unsupported-contract"],
  ])("sends the browser to a checked browserUrl (%#)", async (answer, reason) => {
    expect(await ordered(json(answer), reason)).toEqual(["hook", `navigate:${ORIGIN}/realms/app/x?y=1`, "promise"]);
  });

  it.each([
    [{ formPost: { url: "https://app.example/cb?state=s", fields: { code: "c" } } }, { reason: "complete", method: "POST", origin: "https://app.example" }],
    [{ redirect: "com.example.app:/cb?code=c" }, { reason: "complete", method: "GET", origin: "com.example.app:" }],
  ])("tells the hooks only the reason, method and origin or scheme (%#)", async (answer, expected) => {
    const { client } = setup(undefined, json(answer));
    const seen: unknown[] = [];
    client.onBeforeNavigate((navigation) => void seen.push(navigation));
    await client.start();
    expect(seen).toEqual([expected]);
  });

  it("is final: later calls send nothing and return the navigating state", async () => {
    const { client, fetch } = setup(undefined, json({ redirect: "https://app.example/cb" }));
    const done = await client.start();
    expect(await client.start()).toBe(done);
    expect(await client.submit(page() as SpaPage, {})).toBe(done);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("never runs the hooks or navigates on a refusal", async () => {
    const { client, win } = setup(undefined, json({ redirect: "javascript:alert(1)" }));
    const hook = vi.fn();
    client.onBeforeNavigate(hook);
    await client.start();
    expect(hook).not.toHaveBeenCalled();
    expect(win.location.replace).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, 1000],
    [3000, 3000],
    [60_000, 5000],
    [0, 0],
    [-5, 0],
    [Number.NaN, 1000],
    [Number.POSITIVE_INFINITY, 5000],
  ])("takes a timeout of %s as %i", async (option, effective) => {
    vi.useFakeTimers();
    const { another, win } = setup();
    const client = another({ fetch: async () => json({ redirect: "https://app.example/cb" }), beforeNavigateTimeout: option });
    client.onBeforeNavigate(() => new Promise(() => {}));
    const pending = client.start();
    if (effective > 0) {
      await vi.advanceTimersByTimeAsync(effective - 1);
      expect(win.location.replace).not.toHaveBeenCalled();
    }
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(win.location.replace).toHaveBeenCalledOnce();
  });

  it("clears the timer when the hooks settle", async () => {
    vi.useFakeTimers();
    const { client } = setup(undefined, json({ redirect: "https://app.example/cb" }));
    client.onBeforeNavigate(async () => {});
    await client.start();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("navigates when a hook throws, and rethrows it in a microtask", async () => {
    const caught = collectMicrotaskThrows();
    const { client, win } = setup(undefined, json({ redirect: "https://app.example/cb" }));
    client.onBeforeNavigate(() => {
      throw new Error("analytics down");
    });
    client.onBeforeNavigate(() => Promise.reject(new Error("also down")));
    await client.start();
    expect(win.location.replace).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(caught.map((err) => (err as Error).message).sort()).toEqual(["also down", "analytics down"]));
  });

  it("keys each hook by a token", async () => {
    const { client } = setup(undefined, json({ redirect: "https://app.example/cb" }));
    const hook = vi.fn();
    const first = client.onBeforeNavigate(hook);
    client.onBeforeNavigate(hook);
    first();
    first();
    await client.start();
    expect(hook).toHaveBeenCalledOnce();
  });

  it("does not start again after a completed login restored from the bfcache", async () => {
    const { client, fetch, pageshow } = setup(undefined, json({ redirect: "https://app.example/cb" }));
    await client.start();
    pageshow(true);
    expect(await client.start()).toMatchObject({ status: "error", error: { code: "signed-in" } });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("listens for pageshow once per window, whatever the number of clients", async () => {
    const { client, another, win } = setup(undefined, json(page()), json(page()));
    await client.start();
    await another().start();
    expect(win.addEventListener).toHaveBeenCalledOnce();
  });
});

describe("links", () => {
  it("checks the page's links and providers, and leaves out a bad one naming only its type", async () => {
    const { state } = await onPage(
      page({
        links: [
          { type: "register", url: `${ORIGIN}/realms/app/register`, label: "Register" },
          { type: "back-to-application", url: "https://app.example/", label: "Back" },
          { type: "reset-credentials", url: "https://evil.example/realms/app/reset", label: "Forgot?" },
          { type: "proceed", url: "javascript:alert(1)", label: "Go" },
          null,
        ],
        socialProviders: [
          { alias: "github", providerId: "github", displayName: "GitHub", loginUrl: "/realms/app/broker/github/login?code=c", iconClasses: null },
          { alias: "off", displayName: "Off", loginUrl: "https://evil.example/realms/app/broker/x" },
          { alias: "slashes", displayName: "Slashes", loginUrl: "//evil.example/realms/app/broker/x" },
          { alias: "script", displayName: "Script", loginUrl: "javascript:alert(1)" },
          null,
        ],
      }),
    );
    expect(state.links).toEqual([
      { type: "register", label: "Register", href: `${ORIGIN}/realms/app/register` },
      { type: "back-to-application", label: "Back", href: "https://app.example/" },
      { type: "idp-github", label: "GitHub", href: `${ORIGIN}/realms/app/broker/github/login?code=c` },
    ]);
    expect(Object.isFrozen(state.links)).toBe(true);
    expect(warnings(warn).join("\n")).toMatch(/reset-credentials[\s\S]*proceed[\s\S]*idp-off[\s\S]*idp-slashes[\s\S]*idp-script/);
    expect(warnings(warn).join()).not.toMatch(/evil|javascript|https?:|code=/);
  });

  it("labels a link whose label is not a string with its type", async () => {
    const { state } = await onPage(page({ links: [{ type: "register", url: `${ORIGIN}/realms/app/register`, label: 7 }, { type: "proceed", url: `${ORIGIN}/realms/app/p` }] }));
    expect(state.links.map((link) => link.label)).toEqual(["register", "proceed"]);
  });

  it.each([
    ["javascript:", "javascript:alert(1)"],
    ["a custom scheme", "com.example.app:/home"],
    ["user information", "https://user:pw@app.example/"],
  ])("leaves out a back-to-application link with %s", async (_what, url) => {
    const { state } = await onPage(page({ links: [{ type: "back-to-application", url, label: "Back" }] }));
    expect(state.links).toEqual([]);
  });

  it.each([
    ["a number", 5],
    ["an object", { type: "register" }],
  ])("gives no links when the page's links are %s", async (_what, links) => {
    const { state } = await onPage(page({ links, socialProviders: null }));
    expect(state.links).toEqual([]);
  });
});
