import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLoginClient, REASONS, type ErrorReport, type LoginState } from "./client.js";
import { collectMicrotaskThrows, FLOW, flowAt, html, json, ORIGIN, onPage, page, setup, warnings } from "./test-support.js";

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Every status the client goes through, in order. */
function statuses(client: ReturnType<typeof setup>["client"]): string[] {
  const seen: string[] = [];
  client.subscribe((state) => void seen.push(state.status));
  return seen;
}

describe("without a window", () => {
  it("keeps every method working and stays idle, with no error report", async () => {
    const client = createLoginClient();
    const seen: LoginState[] = [];
    const reports: unknown[] = [];
    client.subscribe((state) => void seen.push(state));
    client.onError((report) => void reports.push(report));
    client.onBeforeNavigate(() => {})();
    expect(await client.start()).toMatchObject({ status: "error", error: { code: "no-window" } });
    expect(client.getState()).toEqual({ status: "idle" });
    expect(seen).toEqual([{ status: "idle" }]);
    expect(reports).toEqual([]);
  });
});

describe("state and subscriptions", () => {
  it("orders a navigation: state, subscribers, hooks, navigation, promise", async () => {
    const { client, log } = setup(undefined, json({ redirect: "https://app.example/cb?code=c" }));
    client.subscribe((state) => void log.push(`state:${state.status}`));
    client.onBeforeNavigate(() => void log.push(`hook:${client.getState().status}`));
    await client.start().then(() => log.push("promise"));
    expect(log).toEqual(["state:idle", "state:loading", "state:navigating", "hook:navigating", "navigate:https://app.example/cb?code=c", "promise"]);
  });

  it("calls a subscriber at once with the current snapshot, which stays the same object until a change", async () => {
    const { client } = setup(undefined, json(page()));
    const seen: LoginState[] = [];
    client.subscribe((state) => void seen.push(state));
    expect(seen).toEqual([{ status: "idle" }]);
    expect(client.getState()).toBe(client.getState());
    const settled = await client.start();
    expect(settled).toBe(client.getState());
    expect(seen.at(-1)).toBe(settled);
    expect(Object.isFrozen(settled)).toBe(true);
  });

  it("holds no URL, token or field value in a navigating snapshot", async () => {
    const { client } = setup(undefined, json({ formPost: { url: "https://app.example/cb", fields: { code: "secret-code" } } }));
    expect(JSON.stringify(await client.start())).toBe('{"status":"navigating","reason":"complete"}');
  });

  it("keys subscriptions by token: the same function twice is two, and unsubscribing is idempotent", async () => {
    const { client } = setup(undefined, json(page()));
    const fn = vi.fn();
    const first = client.subscribe(fn);
    client.subscribe(fn);
    first();
    first();
    fn.mockClear();
    await client.start();
    expect(fn).toHaveBeenCalledTimes(2); // loading, page: once each
  });

  it("isolates a throwing subscriber, also on its first call", async () => {
    const caught = collectMicrotaskThrows();
    const { client } = setup(undefined, json(page()));
    expect(() =>
      client.subscribe(() => {
        throw new Error("render failed");
      }),
    ).not.toThrow();
    const after = vi.fn();
    client.subscribe(after);
    expect(await client.start()).toMatchObject({ status: "page" });
    expect(after).toHaveBeenLastCalledWith(expect.objectContaining({ status: "page" }));
    await vi.waitFor(() => expect(caught).toHaveLength(3));
  });

  it("delivers a change made during a notification after the current round", async () => {
    const { client, fetch } = setup(undefined, json(page()), json(page()));
    const log: string[] = [];
    client.subscribe((state) => {
      log.push(`a:${state.status}`);
      if (state.status === "page" && !log.includes("a:submitting")) void client.submit(state.page, {});
    });
    client.subscribe((state) => void log.push(`b:${state.status}`));
    await client.start();
    await vi.waitFor(() => expect(log).toHaveLength(10));
    expect(log.slice(4)).toEqual(["a:page", "b:page", "a:submitting", "b:submitting", "a:page", "b:page"]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("gives a subscriber that joins during a round the current state once, not the queued copy", async () => {
    const { client } = setup(undefined, json(page()), json(page()));
    const late: string[] = [];
    client.subscribe((state) => {
      if (state.status !== "page" || late.length > 0) return;
      void client.submit(state.page, {}); // queues submitting
      client.subscribe((seen) => void late.push(seen.status));
    });
    await client.start();
    await vi.waitFor(() => expect(late.at(-1)).toBe("page"));
    expect(late).toEqual(["submitting", "page"]);
  });

  it("sends one request when a subscriber calls start() on loading or submit() on submitting", async () => {
    const { client, fetch } = setup(undefined, json(page()), json(page()));
    const promises: Array<Promise<LoginState>> = [];
    client.subscribe((state) => {
      if (state.status === "loading") promises.push(client.start());
      if (state.status === "submitting") promises.push(client.submit(state.page, { password: "pw" }));
    });
    const started = client.start();
    expect(promises[0]).toBe(started);
    const shown = await started;
    const submitted = client.submit(shown.page!, { password: "pw" });
    expect(promises[1]).toBe(submitted);
    await submitted;
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("carries the page's links and actions into submitting, and goes through submitting again on retry", async () => {
    const { client, fetch, state: shown } = await onPage(page({ links: [{ type: "register", url: `${ORIGIN}/realms/app/register`, label: "Register" }] }));
    const seen: LoginState[] = [];
    client.subscribe((state) => void seen.push(state));
    fetch.mockResolvedValueOnce(html(503));
    const failed = await client.submit(shown.page, {});
    fetch.mockResolvedValueOnce(json(page()));
    if (failed.status !== "error") throw new Error("expected an error");
    await failed.error.retry!();
    expect(seen.map((state) => state.status)).toEqual(["page", "submitting", "error", "submitting", "page"]);
    expect(seen[1]).toMatchObject({ links: shown.links, actions: shown.actions, page: shown.page });
    expect(seen[3]).toMatchObject({ page: shown.page });
  });

  it("warns once when more than 50 subscribers pile up", () => {
    const { client } = setup();
    for (let i = 0; i < 52; i++) client.subscribe(() => {});
    expect(warnings(warn)).toEqual([expect.stringMatching(/more than 50 subscribers/)]);
  });

  it("warns when a second client starts in the same window", async () => {
    const { client, another } = setup(undefined, json(page()), json(page()));
    await client.start();
    await another().start();
    expect(warnings(warn)).toEqual([expect.stringMatching(/create one client per page load, at module scope/)]);
  });
});

describe("the bfcache", () => {
  it("settles a completed login restored from the bfcache in signed-in, without fetching", async () => {
    const { client, fetch, pageshow } = setup(undefined, json({ redirect: "https://app.example/cb" }));
    await client.start();
    pageshow(true);
    expect(client.getState()).toMatchObject({ status: "error", error: { code: "signed-in", retryable: false, message: "You're signed in. Return to the application." } });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not report signed-in to onError", async () => {
    const { client, pageshow } = setup(undefined, json({ redirect: "https://app.example/cb" }));
    const handler = vi.fn();
    client.onError(handler);
    await client.start();
    pageshow(true);
    expect(client.getState()).toMatchObject({ error: { code: "signed-in" } });
    expect(handler).not.toHaveBeenCalled();
  });

  it("starts again after any other navigation: navigating, idle, loading, page", async () => {
    const { client, pageshow } = setup(undefined, json(page({ handoff: "browser", browserUrl: `${ORIGIN}/realms/app/x` })), json(page()));
    const seen = statuses(client);
    await client.start();
    pageshow(true);
    await vi.waitFor(() => expect(seen).toEqual(["idle", "loading", "navigating", "idle", "loading", "page"]));
  });

  it("forgets a memoised action-token flow", async () => {
    const { client, fetch, pageshow } = setup(flowAt("/realms/app/login-actions/action-token?key=k"), json(page({ handoff: "browser", browserUrl: `${ORIGIN}/realms/app/x` })));
    await client.start();
    pageshow(true);
    await vi.waitFor(() => expect(client.getState()).toMatchObject({ error: { code: "no-login" } }));
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("does nothing for a restore outside navigating, or a fresh load", async () => {
    const { client, fetch, pageshow, state } = await onPage();
    pageshow(true);
    pageshow(false);
    expect(client.getState()).toBe(state);
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("onError", () => {
  it("fires after the state is set and before the promise resolves, and never replays", async () => {
    const { client, log } = setup(undefined, html(502));
    client.subscribe((state) => void log.push(`state:${state.status}`));
    client.onError((report) => void log.push(`error:${report.code}:${client.getState().status}`));
    await client.start().then(() => log.push("promise"));
    expect(log).toEqual(["state:idle", "state:loading", "state:error", "error:server:error", "promise"]);
    const late = vi.fn();
    client.onError(late);
    expect(late).not.toHaveBeenCalled();
  });

  it("reports only the code and status, frozen: no Keycloak text, field or cause", async () => {
    const { client, fetch, page: login } = await onPage();
    const reports: ErrorReport[] = [];
    client.onError((report) => void reports.push(report));
    fetch.mockResolvedValueOnce(json({ error: "User alice@example.com is disabled.", fieldErrors: { username: [{ text: "alice" }] } }, 400));
    await client.submit(login, { username: "alice@example.com", password: "hunter2" });
    fetch.mockRejectedValueOnce(Object.assign(new TypeError("Failed to fetch https://login.example.com/x"), { cause: "dns" }));
    await client.start();
    expect(reports).toEqual([{ code: "expired-or-invalid", status: 400 }, { code: "network" }]);
    expect(reports.every(Object.isFrozen)).toBe(true);
    expect(JSON.stringify(reports)).not.toMatch(/alice|hunter2|https?:|Failed/);
  });

  it("keeps step-unavailable's details in the state and out of the report", async () => {
    const { client } = setup(
      undefined,
      json(page({ page: "unavailable", pageAlias: "custom-form", error: "render_failed", messages: [{ type: "error", text: "Keycloak says alice" }, { type: "info", text: "see https://x" }], actionUrl: undefined }), 500),
    );
    const reports: ErrorReport[] = [];
    client.onError((report) => void reports.push(report));
    const state = await client.start();
    expect(state).toMatchObject({ status: "error", error: { details: { page: "custom-form" } } });
    expect(reports).toEqual([{ code: "step-unavailable", status: 500 }]);
    expect(JSON.stringify(reports)).not.toMatch(/custom-form|render_failed|alice|https?:/);
  });

  it.each([
    [json({ redirect: "javascript:alert(1)" }), { code: "blocked-url", value: "redirect", reason: "a refused scheme", security: true }],
    [json(page({ actionUrl: "https://evil.example/realms/app/x?session_code=s" })), { code: "blocked-url", value: "actionUrl", reason: "not on the SPA's origin", security: true }],
  ])("reports a blocked URL as a security event with a fixed reason (%#)", async (answer, expected) => {
    const { client } = setup(undefined, answer);
    const reports: unknown[] = [];
    client.onError((report) => void reports.push(report));
    await client.start();
    expect(reports).toEqual([expected]);
    expect(JSON.stringify(reports)).not.toMatch(/evil|javascript|session_code/);
  });

  it.each([
    ["flow", flowAt("//evil.example/realms/app"), [], "flow"],
    ["redirect", undefined, [json({ redirect: "javascript:x" }), json({ redirect: "javascript:y" })], "redirect"],
    ["actionUrl", undefined, [json(page({ actionUrl: "https://evil.example/realms/a" })), json(page({ actionUrl: "https://evil.example/realms/b" }))], "actionUrl"],
  ])("reports a blocked %s once per page load, across clients", async (_what, address, answers, value) => {
    const { client, another } = setup(address, ...(answers as Response[]));
    const reports: Array<{ value?: string }> = [];
    client.onError((report) => void reports.push(report));
    await client.start();
    const second = another();
    second.onError((report) => void reports.push(report));
    await second.start();
    expect(reports.map((report) => report.value)).toEqual([value]);
  });

  it("dedupes each blocked value on its own: a blocked flow, then a blocked redirect, each once", async () => {
    const bad = flowAt("//evil.example/realms/app");
    const { win, another } = setup(bad, json({ redirect: "javascript:x" }), json({ redirect: "javascript:y" }));
    const reports: Array<{ value?: string }> = [];
    for (const address of [bad, flowAt(FLOW), bad, flowAt(FLOW)]) {
      win.location.href = address;
      const client = another();
      client.onError((report) => void reports.push(report));
      await client.start();
    }
    expect(reports.map((report) => report.value)).toEqual(["flow", "redirect"]);
  });

  it("keeps a blocked value unreported while no handler listens, so a later handler still hears it", async () => {
    const bad = flowAt("//evil.example/realms/app");
    const { win, client, another } = setup(bad);
    await client.start();
    const reports: Array<{ value?: string }> = [];
    win.location.href = bad;
    const later = another();
    later.onError((report) => void reports.push(report));
    await later.start();
    expect(reports.map((report) => report.value)).toEqual(["flow"]);
  });

  it("reports other codes every time, and a missing flow as no-login without the security flag", async () => {
    const { client } = setup(undefined, html(502), html(502));
    const reports: unknown[] = [];
    client.onError((report) => void reports.push(report));
    await client.start();
    await client.start();
    const missing = setup(`${ORIGIN}/login`);
    missing.client.onError((report) => void reports.push(report));
    await missing.client.start();
    expect(reports).toEqual([{ code: "server", status: 502 }, { code: "server", status: 502 }, { code: "no-login" }]);
  });

  it("isolates a throwing handler, keys handlers by token, and unregisters idempotently", async () => {
    const caught = collectMicrotaskThrows();
    const { client } = setup(undefined, html(502));
    client.onError(() => {
      throw new Error("tracker down");
    });
    const handler = vi.fn();
    const first = client.onError(handler);
    client.onError(handler);
    client.onError(handler);
    first();
    first();
    const state = await client.start();
    expect(state).toMatchObject({ status: "error", error: { code: "server" } });
    expect(client.getState()).toBe(state);
    expect(handler).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(caught).toEqual([new Error("tracker down")]));
  });

  it("knows every fixed reason urls.ts can refuse with; the one with the scheme in it is reported as a refused scheme", () => {
    const source = readFileSync(new URL("./urls.ts", import.meta.url), "utf8");
    const literals = [...source.matchAll(/RefusedValueError\([^,]+, "([^"]+)"\)/g)].map((match) => match[1]!);
    const templates = [...source.matchAll(/RefusedValueError\([^,]+, `([^`]+)`\)/g)].map((match) => match[1]!);
    expect(literals.length).toBeGreaterThan(5);
    expect(literals.filter((reason) => !REASONS.has(reason))).toEqual([]);
    expect(templates).toEqual(["the ${url.protocol} scheme is refused"]);
  });
});

describe("production builds", () => {
  it("print no hint or warning", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { client, another } = setup(undefined, html(200), json(page()));
    for (let i = 0; i < 52; i++) client.subscribe(() => {});
    await client.start();
    await another().start();
    expect(warn).not.toHaveBeenCalled();
  });
});
