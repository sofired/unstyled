// Fakes the client tests share: a window, its document and fetch. Not built into dist/.
import { vi } from "vitest";
import { createLoginClient, type ClientWindow, type LoginClientOptions } from "./client.js";

export const ORIGIN = "https://login.example.com";
export const ACTION = `${ORIGIN}/realms/app/login-actions/authenticate?session_code=s&execution=e&client_id=app&tab_id=t`;
export const FLOW = "/realms/app/login-actions/authenticate?client_id=app";
export const SCHEMES = ["blob:", "data:", "file:", "javascript:", "vbscript:"];
export const REQUEST = { headers: { Accept: "application/json" }, credentials: "same-origin", redirect: "follow", referrerPolicy: "no-referrer" };

export function page(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    page: "login",
    contractVersion: "json-login-v1",
    handoff: "spa",
    actionUrl: ACTION,
    messages: [],
    fieldErrors: {},
    detachedAuthSession: false,
    form: { method: "POST", submitLabel: "Sign in", fields: [] },
    ...extra,
  };
}

export const json = (body: unknown, status = 200, type = "application/json") =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": type } });
export const html = (status: number) => new Response("<html>", { status, headers: { "content-type": "text/html" } });
export const flowAt = (flow: string) => `${ORIGIN}/login?flow=${encodeURIComponent(flow)}`;

export class FakeElement {
  attributes: Record<string, string> = {};
  children: FakeElement[] = [];
  constructor(readonly log: string[]) {}
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  appendChild(child: FakeElement) {
    this.children.push(child);
    return child;
  }
  remove() {
    this.log.push("remove");
  }
}

/** A form whose submit lives on its prototype, as on HTMLFormElement. */
export class FakeForm extends FakeElement {
  submit() {
    this.log.push("navigate:post");
  }
}

/** A form element as submit() reads it: FakeFormData turns `fields` into pairs. */
export const domForm = (fields: Record<string, string> = {}) => ({ tagName: "FORM", fields });
export class FakeFormData extends URLSearchParams {
  constructor(form: { fields: Record<string, string> }, submitter?: { getAttribute(n: string): string | null; value: string } | null) {
    super(form.fields);
    const name = submitter?.getAttribute("name");
    if (name) this.append(name, submitter!.value);
  }
}
export const button = (name: string | null, value = "from-the-dom") => ({ getAttribute: () => name, value });
export const submitEvent = (form: unknown, submitter: unknown = null) => ({ preventDefault: vi.fn(), currentTarget: form, target: null, submitter });

export function setup(address = flowAt(FLOW), ...responses: Array<Response | Error>) {
  const log: string[] = [];
  const forms: FakeForm[] = [];
  const listeners: Array<(event: unknown) => void> = [];
  const location = { href: address, origin: new URL(address).origin, replace: vi.fn((url: string) => void log.push(`navigate:${url}`)) };
  const win = {
    location,
    history: { replaceState: vi.fn((_d: unknown, _u: string, url?: string) => void (location.href = new URL(url ?? "", location.href).href)) },
    document: {
      createElement(tag: string) {
        if (tag !== "form") return new FakeElement(log);
        const form = new FakeForm(log);
        forms.push(form);
        return form;
      },
      body: { appendChild: vi.fn((node: FakeElement) => (log.push("append"), node)) },
    },
    addEventListener: vi.fn((_type: string, fn: (event: unknown) => void) => void listeners.push(fn)),
    FormData: FakeFormData,
  };
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit): Promise<Response> => {
    const next = responses.shift();
    if (!next) throw new Error("unexpected fetch");
    if (next instanceof Error) throw next;
    return next;
  });
  const client = createLoginClient({ window: win as unknown as ClientWindow, fetch });
  const another = (more: LoginClientOptions = {}) => createLoginClient({ window: win as unknown as ClientWindow, fetch, ...more });
  const pageshow = (persisted: boolean) => listeners.forEach((fn) => fn({ persisted }));
  return { client, win, fetch, forms, log, listeners, another, pageshow };
}

export async function onPage(body: Record<string, unknown> = page()) {
  const env = setup(undefined, json(body));
  const state = await env.client.start();
  if (state.status !== "page") throw new Error(`expected a page, got ${state.status}`);
  return { ...env, page: state.page, state };
}

export const sent = (fetch: ReturnType<typeof setup>["fetch"], call: number) => String(fetch.mock.calls[call]![1]!.body);

/** Collects what callbacks rethrow from microtasks, instead of failing the run. */
export function collectMicrotaskThrows(): unknown[] {
  const caught: unknown[] = [];
  const original = globalThis.queueMicrotask;
  vi.spyOn(globalThis, "queueMicrotask").mockImplementation((fn) =>
    original(() => {
      try {
        fn();
      } catch (err) {
        caught.push(err);
      }
    }),
  );
  return caught;
}

/** The text of every console.warn so far. */
export const warnings = (warn: { mock: { calls: unknown[][] } }) => warn.mock.calls.map((call) => String(call[0]));
