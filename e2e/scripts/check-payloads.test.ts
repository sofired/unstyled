import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";

// scripts/check-payloads.mjs is the check CI runs on the payloads the
// e2e suite recorded. A check that cannot fail gives false confidence, so each
// case runs it on a temporary payload directory: a valid payload must pass,
// and an invalid one, or a marker for a body the suite lost, must fail.
const root = fileURLToPath(new URL("../../", import.meta.url));
const script = join(root, "e2e/scripts/check-payloads.mjs");

const scratch = mkdtempSync(join(tmpdir(), "check-payloads-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// The alias list the runs require: one page, so one valid payload covers it.
const aliasesPath = join(scratch, "aliases.json");
writeFileSync(aliasesPath, JSON.stringify(["login"]));

const validLogin = {
  contractVersion: "json-login-v1",
  page: "login",
  handoff: "spa",
  actionUrl: "http://localhost:3000/realms/test-realm/login-actions/authenticate?session_code=abc",
  messages: [],
  fieldErrors: {},
  detachedAuthSession: false,
  title: "Sign in to your account",
  titleKey: "loginAccountTitle",
  capabilities: {
    registrationAllowed: true,
    rememberMe: false,
    resetPasswordAllowed: true,
    loginWithEmailAllowed: true,
    registrationEmailAsUsername: false,
  },
  form: {
    method: "POST",
    submitLabel: "Sign in",
    fields: [{ name: "username", type: "text", label: "Username", required: true }],
  },
};

let runs = 0;

/** Run the check on a fresh directory holding these payloads and these marker lines. */
function run({
  payloads = [],
  dropped = [],
  args = [],
  aliases = aliasesPath,
}: { payloads?: unknown[]; dropped?: unknown[]; args?: string[]; aliases?: string }) {
  const dir = join(scratch, `run-${++runs}`);
  mkdirSync(dir);
  if (payloads.length > 0) {
    writeFileSync(join(dir, "payloads-1.ndjson"), payloads.map((payload) => `${JSON.stringify(payload)}\n`).join(""));
  }
  if (dropped.length > 0) {
    // A string is written as is, like a line a killed worker cut short.
    const line = (entry: unknown) => (typeof entry === "string" ? entry : JSON.stringify(entry));
    writeFileSync(join(dir, "dropped-1.dropped"), dropped.map((entry) => `${line(entry)}\n`).join(""));
  }
  const result = spawnSync(process.execPath, [script, dir, "--aliases", aliases, ...args], { encoding: "utf8" });
  return { status: result.status, output: result.stdout + result.stderr };
}

describe("check-payloads", () => {
  it("passes on a valid payload that covers the required page", () => {
    expect(run({ payloads: [validLogin] })).toMatchObject({ status: 0 });
  });

  it("fails on a payload with a field of the wrong type", () => {
    const result = run({ payloads: [validLogin, { ...validLogin, messages: "Invalid username or password" }] });
    expect(result.status).toBe(1);
    expect(result.output).toContain("rejected");
    expect(result.output).toContain("/messages must be array");
  });

  it("fails on a payload with a value outside an enum", () => {
    const result = run({ payloads: [validLogin, { ...validLogin, handoff: "sideways" }] });
    expect(result.status).toBe(1);
    expect(result.output).toContain("/handoff must be equal to one of the allowed values");
  });

  it("fails on a payload missing a required key", () => {
    const { detachedAuthSession: _removed, ...incomplete } = validLogin;
    const result = run({ payloads: [validLogin, incomplete] });
    expect(result.status).toBe(1);
    expect(result.output).toContain("rejected");
    expect(result.output).toContain("detachedAuthSession");
  });

  it("fails on a page rule the top-level schema does not catch", () => {
    const { form: _removed, ...withoutForm } = validLogin;
    const result = run({ payloads: [validLogin, withoutForm] });
    expect(result.status).toBe(1);
    expect(result.output).toContain("form");
  });

  describe("the message rules", () => {
    const fieldErrors = (name: string) => ({ [name]: [{ text: "Invalid.", key: "invalidUserMessage" }] });

    it("passes on a visible field in the form", () => {
      expect(run({ payloads: [{ ...validLogin, fieldErrors: fieldErrors("username") }] })).toMatchObject({ status: 0 });
    });

    it("fails on a field the form does not have", () => {
      const result = run({ payloads: [{ ...validLogin, fieldErrors: fieldErrors("totp") }] });
      expect(result.status).toBe(1);
      expect(result.output).toContain("/fieldErrors/totp is not a visible field in form.fields");
    });

    it("fails on a hidden field", () => {
      const fields = [...validLogin.form.fields, { name: "credentialId", type: "hidden", required: false }];
      const result = run({ payloads: [{ ...validLogin, form: { ...validLogin.form, fields }, fieldErrors: fieldErrors("credentialId") }] });
      expect(result.status).toBe(1);
      expect(result.output).toContain("/fieldErrors/credentialId is not a visible field in form.fields");
    });

    it("fails on a page without a form", () => {
      const { form: _removed, ...rest } = validLogin;
      const info = { ...rest, page: "info", pageId: "INFO", links: [], fieldErrors: fieldErrors("username") };
      const result = run({ payloads: [validLogin, info] });
      expect(result.status).toBe(1);
      expect(result.output).toContain("/fieldErrors/username is not a visible field in form.fields");
    });

    it("passes on other messages with a field error's text", () => {
      const messages = [
        { text: "Invalid.", key: "invalidUserMessage", type: "info" },
        { text: "Invalid.", key: "invalidEmailMessage", type: "error" },
      ];
      expect(run({ payloads: [{ ...validLogin, fieldErrors: fieldErrors("username"), messages }] })).toMatchObject({ status: 0 });
    });

    it.each([
      ["an error under a field and in messages", { fieldErrors: fieldErrors("username"), messages: [{ text: "Invalid.", key: "invalidUserMessage", type: "error" }] },
        "/fieldErrors/username repeats an error in messages"],
      ["a field error with a type", { fieldErrors: { username: [{ text: "Invalid.", type: "error" }] } },
        "/fieldErrors/username has an entry with a type"],
      ["a field error sent twice", { fieldErrors: { username: [{ text: "Invalid." }, { text: "Invalid." }] } },
        "/fieldErrors/username has an entry twice"],
      ["a message sent twice", { messages: [{ text: "Sent.", type: "info" }, { text: "Sent.", type: "info" }] },
        "/messages has an entry twice"],
    ])("fails on %s", (_name, fields, failure) => {
      const result = run({ payloads: [{ ...validLogin, ...fields }] });
      expect(result.status).toBe(1);
      expect(result.output).toContain(failure);
    });
  });

  describe("the title and key rules", () => {
    const { title: _title, titleKey: _titleKey, ...untitled } = validLogin;
    const { form: _form, ...result } = untitled;
    const info = { ...result, page: "info", pageId: "INFO", links: [] };

    it("passes on keys beside their texts", () => {
      const texts = { requiredActions: ["Update Password", "Custom"], requiredActionsKeys: ["requiredAction.UPDATE_PASSWORD", null] };
      expect(run({ payloads: [{ ...validLogin, ...texts }] })).toMatchObject({ status: 0 });
    });

    it("passes on an info page without a title or a message, and on a browser hand-off without a title", () => {
      expect(run({ payloads: [validLogin, info, { ...untitled, handoff: "browser" }] })).toMatchObject({ status: 0 });
    });

    it("passes on an info page titled with its messages", () => {
      const messages = [{ text: "One.", type: "info" }, { text: "Two.", type: "info" }];
      expect(run({ payloads: [validLogin, { ...info, title: "One. Two.", titleFromMessages: true, messages }] })).toMatchObject({ status: 0 });
    });

    it("passes on an unavailable page without a title", () => {
      const unavailable = { ...result, page: "unavailable", error: "unsupported_page" };
      expect(run({ payloads: [validLogin, unavailable] })).toMatchObject({ status: 0 });
    });

    it.each([
      ["a page without a title", untitled, "/ has no title"],
      ["an info page with a message and no title", { ...info, messages: [{ text: "Done.", type: "info" }] }, "/ has no title"],
      ["a title said to be the messages that is not", { ...info, title: "Done", titleFromMessages: true, messages: [{ text: "Sent.", type: "info" }] },
        "/titleFromMessages is set, but the title is not the text of messages"],
      ["a page other than info titled with its messages",
        { ...validLogin, title: "Sent.", titleFromMessages: true, messages: [{ text: "Sent.", type: "info" }] },
        "/titleFromMessages is set, but the title is not the text of messages"],
      ["titleFromMessages without a title", { ...info, titleFromMessages: true }, "must have property title when property titleFromMessages is present"],
      ["a list of keys shorter than its texts", { ...validLogin, consequences: ["a", "b"], consequencesKeys: ["deletingImplies"] },
        "/consequencesKeys does not have one entry for each of consequences"],
      ["a key without its text", { ...untitled, titleKey: "loginAccountTitle" }, "must have property title when property titleKey is present"],
      ["a list of keys longer than its texts", { ...validLogin, requiredActions: ["a"], requiredActionsKeys: ["one", null] },
        "/requiredActionsKeys does not have one entry for each of requiredActions"],
      ["arguments without a key", { ...untitled, title: "Hi", titleArgs: ["a"] }, "must have property titleKey when property titleArgs is present"],
    ])("fails on %s", (_name, payload, failure) => {
      const result = run({ payloads: [validLogin, payload] });
      expect(result.status).toBe(1);
      expect(result.output).toContain(failure);
    });
  });

  it("fails when the suite left a marker for a response body it could not record", () => {
    const result = run({
      payloads: [validLogin],
      dropped: [{ test: "resends the verification mail", url: "http://localhost:3000/realms/test-realm/login-actions/required-action" }],
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain("response body not recorded");
    expect(result.output).toContain("resends the verification mail");
  });

  it("fails when a required page was never exercised", () => {
    const result = run({ payloads: [{ ...validLogin, page: "info", form: undefined, capabilities: undefined }] });
    expect(result.status).toBe(1);
    expect(result.output).toContain("never exercised");
  });

  it("passes on valid payloads that skip page coverage, as the declarative-ui run does", () => {
    const result = run({ payloads: [{ ...validLogin, page: "otp", pageId: "LOGIN_TOTP" }], args: ["--skip-alias-coverage"] });
    expect(result).toMatchObject({ status: 0 });
  });

  it("fails on an otp page that doesn't say which Keycloak page it is", () => {
    const result = run({ payloads: [{ ...validLogin, page: "otp" }], args: ["--skip-alias-coverage"] });
    expect(result.status).toBe(1);
    expect(result.output).toContain("pageId");
  });

  it("still fails on a marker when page coverage is skipped", () => {
    const result = run({ payloads: [validLogin], dropped: [{ test: "t", url: "http://localhost:3000/x" }], args: ["--skip-alias-coverage"] });
    expect(result.status).toBe(1);
    expect(result.output).toContain("response body not recorded");
  });

  it("fails when nothing was recorded", () => {
    const result = run({});
    expect(result.status).toBe(1);
    expect(result.output).toContain("No recorded payloads");
  });

  it("reports a marker line cut short instead of crashing", () => {
    const result = run({ payloads: [validLogin], dropped: ['{"test":"cut sh'], args: ["--skip-alias-coverage"] });
    expect(result.status).toBe(1);
    expect(result.output).toContain("unreadable marker in dropped-1.dropped");
    expect(result.output).not.toContain("SyntaxError");
  });

  it("names the lost bodies when every body was lost", () => {
    const result = run({ dropped: [{ test: "every body lost", url: "http://localhost:3000/x" }] });
    expect(result.status).toBe(1);
    expect(result.output).toContain("No recorded payloads");
    expect(result.output).toContain("every body lost");
  });

  // `error` stands for any alias in NOT_REACHABLE_AS_JSON.
  const withExempt = join(scratch, "aliases-with-exempt.json");
  writeFileSync(withExempt, JSON.stringify(["login", "error"]));
  const errorPage = {
    contractVersion: "json-login-v1",
    page: "error",
    title: "We are sorry...",
    titleKey: "errorTitle",
    pageId: "ERROR",
    handoff: "spa",
    messages: [],
    fieldErrors: {},
    detachedAuthSession: false,
    links: [],
  };

  it("does not require an exempt alias to be exercised", () => {
    const result = run({ payloads: [validLogin], aliases: withExempt });
    expect(result).toMatchObject({ status: 0 });
    expect(result.output).toContain("error: not checked in e2e");
  });

  it("fails when an exempt alias is exercised as spa, so the exemption is removed", () => {
    const result = run({ payloads: [validLogin, errorPage], aliases: withExempt });
    expect(result.status).toBe(1);
    expect(result.output).toContain("exempt in NOT_REACHABLE_AS_JSON but exercised as spa in e2e: error; remove the exemption");
    expect(result.output).not.toContain("rejected");
  });

  it("fails when a required page was only ever handed to the browser", () => {
    const result = run({ payloads: [{ ...validLogin, handoff: "browser", browserUrl: "http://localhost:3000/x" }] });
    expect(result.status).toBe(1);
    expect(result.output).toContain("never exercised");
  });

  it.each([
    ["an unknown flag", ["--surprise"]],
    ["--aliases without a value", ["--aliases"]],
  ])("exits 2 with a usage message on %s", (_name, args) => {
    const result = spawnSync(process.execPath, [script, scratch, ...args], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage: check-payloads");
  });

  it("fails on a marker written by the suite's own recorder, so the writer and the reader agree", async () => {
    // The e2e recorder reads UNSTYLED_PAYLOAD_DIR when it loads. contract.ts
    // only needs node built-ins and the schema file, so it imports cheaply.
    const dir = join(scratch, "recorded");
    vi.stubEnv("UNSTYLED_PAYLOAD_DIR", dir);
    vi.resetModules();
    try {
      const { recordDroppedPayload, recordPayload } = await import("../contract.js");
      recordPayload(validLogin);
      recordDroppedPayload("writer-reader test", "http://x");
    } finally {
      vi.unstubAllEnvs();
    }
    const result = spawnSync(process.execPath, [script, dir, "--aliases", aliasesPath], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain("response body not recorded");
    // The marker's fields reach the report, so a key renamed on one side fails here.
    expect(result.stdout + result.stderr).toContain("writer-reader test");
  });
});
