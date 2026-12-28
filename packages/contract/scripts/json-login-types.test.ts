import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { pageTypeName, readSchema, SCHEMA_PATH, schemaHash, TYPES_PATH, toPageSchema } from "./json-login-types.mjs";
import type { Form, FormPostStep, JsonLoginPayload, RedirectStep, TerminalStep } from "../src/json-login-v1.ts";

type Schema = { properties: { page: { enum: string[] } }; allOf: unknown[]; $defs: Record<string, unknown> };

describe("the checked-in types", () => {
  it("have a type for every page in the schema's page enum, and a union over them", () => {
    const schema = readSchema() as Schema;
    const generated = toPageSchema(schema) as { oneOf: { $ref: string }[]; $defs: Record<string, unknown> };
    const covered = new Set<string>();
    for (const { $ref } of generated.oneOf) {
      const def = generated.$defs[$ref.replace("#/$defs/", "")] as { allOf: { properties?: { page?: { const: string } } }[] };
      covered.add(def.allOf[1].properties!.page!.const);
    }
    expect([...covered].sort()).toEqual([...schema.properties.page.enum].sort());
    expect(pageTypeName("reset-password")).toBe("ResetPasswordPage");
  });

  it("narrow on page and on the fields a page's rules require", () => {
    const envelope = { errors: [], messages: [], fieldErrors: {}, detachedAuthSession: false };
    const form: Form = { method: "POST", submitLabel: "Go", fields: [] };
    const reset: JsonLoginPayload = { ...envelope, page: "reset-password", handoff: "spa", form };
    const webauthn: JsonLoginPayload = {
      ...envelope,
      page: "webauthn",
      handoff: "spa",
      form,
      webauthn: { ceremony: "get", publicKey: { challenge: "c" } },
    };
    const describePage = (payload: JsonLoginPayload): string => {
      if (payload.page === "webauthn" && payload.handoff === "spa") {
        const ceremony: "get" = payload.webauthn.ceremony;
        return ceremony;
      }
      if (payload.page === "login") return Object.keys(payload.capabilities).join();
      return payload.page;
    };
    expect(describePage(reset)).toBe("reset-password");
    expect(describePage(webauthn)).toBe("get");
    // @ts-expect-error: the webauthn page's ceremony is "get", never "create"
    const create: JsonLoginPayload = {
      ...envelope,
      page: "webauthn",
      handoff: "spa",
      form,
      webauthn: { ceremony: "create", publicKey: { challenge: "c" } },
    };
    expect(create.page).toBe("webauthn");
    // @ts-expect-error: a login page must carry its form and capabilities
    const missing: JsonLoginPayload = { ...envelope, page: "login", handoff: "spa" };
    expect(missing.page).toBe("login");
  });

  it("type the terminal steps apart from the pages", () => {
    const redirect: TerminalStep = { redirect: "https://app.example/cb?code=c" } satisfies RedirectStep;
    const formPost: TerminalStep = { formPost: { url: "https://app.example/cb", fields: { code: "c" } } } satisfies FormPostStep;
    expect("redirect" in redirect && "formPost" in formPost).toBe(true);
    // @ts-expect-error: a terminal step is not a page
    const notAPage: JsonLoginPayload = redirect;
    expect(notAPage).toBeDefined();
  });
});

describe("the generator rejects a rule it cannot read", () => {
  const mutated = (change: (schema: any) => void) => {
    const schema = JSON.parse(JSON.stringify(readSchema()));
    change(schema);
    return schema;
  };
  const cases: [string, (schema: any) => void, RegExp][] = [
    ["an else", (s) => { s.allOf[0].else = { required: ["x"] }; }, /"else"/],
    ["a not in an if", (s) => { s.allOf[0].if.not = {}; }, /"not"/],
    ["an anyOf in an if", (s) => { s.allOf[0].if.anyOf = []; }, /"anyOf"/],
    ["an unknown then key", (s) => { s.allOf[0].then.minProperties = 1; }, /"minProperties"/],
    ["a page test beyond const", (s) => { s.allOf[0].if.properties.page.pattern = "^l"; }, /"pattern"/],
    ["a test of another field", (s) => { s.allOf[0].if.properties.mode = { const: "x" }; }, /"mode"/],
    ["a handoff test other than spa", (s) => { s.allOf[0].if.properties.handoff = { const: "browser" }; }, /handoff/],
    ["an if.required naming an untested field", (s) => { s.allOf[0].if.required = ["form"]; }, /required/],
    ["a page the enum lacks", (s) => { s.allOf[0].if.properties.page = { const: "nope" }; }, /nope/],
    [
      "conflicting refinements of one property",
      (s) => {
        s.allOf[5].then.properties.webauthn.properties.ceremony = { const: "create" };
        s.allOf.push({ if: { properties: { page: { const: "webauthn" }, handoff: { const: "spa" } } }, then: { properties: { webauthn: { properties: { ceremony: { const: "get" } } } } } });
      },
      /two rules of WebauthnSpaPage refine webauthn/,
    ],
    [
      "conflicting const values in one page's rules",
      (s) => {
        s.allOf.push({ if: { properties: { page: { const: "otp" } } }, then: { properties: { pageId: { const: "A" } } } });
        s.allOf.push({ if: { properties: { page: { const: "otp" } } }, then: { properties: { pageId: { const: "B" } } } });
      },
      /conflicting const/,
    ],
  ];
  it.each(cases)("%s", (_name, change, message) => {
    expect(() => toPageSchema(mutated(change))).toThrow(message);
  });

  it("accepts the schema as it is", () => {
    expect(() => toPageSchema(readSchema())).not.toThrow();
  });
});

describe("check:types", () => {
  const script = fileURLToPath(new URL("./json-login-types.mjs", import.meta.url));
  const run = (args: string[]): { status: number; stderr: string } => {
    try {
      execFileSync("node", [script, "--check", ...args], { stdio: "pipe" });
      return { status: 0, stderr: "" };
    } catch (error) {
      const { status, stderr } = error as { status: number; stderr: Buffer };
      return { status, stderr: stderr.toString() };
    }
  };
  // The staleness check fired, not some other failure such as a crash in the generator.
  const expectStale = (args: string[]) => {
    const { status, stderr } = run(args);
    expect(stderr).toMatch(/ is not what .* generates\./);
    expect(status).toBe(1);
  };

  it("passes on the checked-in files", () => {
    expect(run([])).toEqual({ status: 0, stderr: "" });
  }, 30_000);

  it("runs the check when started through a symlink", () => {
    const dir = mkdtempSync(join(tmpdir(), "types-link-"));
    try {
      const link = join(dir, "json-login-types.mjs");
      symlinkSync(script, link);
      const out = execFileSync("node", [link, "--check"], { stdio: "pipe" }).toString();
      expect(out).toContain("types are up to date");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("exits 2 with a usage message when --schema or --types has no path", () => {
    for (const args of [["--schema"], ["--types"], ["--schema", "--types", TYPES_PATH]]) {
      const { status, stderr } = run(args);
      expect(stderr, args.join(" ")).toContain("needs a file path");
      expect(status, args.join(" ")).toBe(2);
    }
  });

  it("fails on a schema change that adds no type, until the types are regenerated", () => {
    const dir = mkdtempSync(join(tmpdir(), "types-check-"));
    try {
      const changes: [string, (schema: any) => void][] = [
        ["a minLength", (s) => { s.$defs.link.properties.label.minLength = 1; }],
        ["an unreachable def", (s) => { s.$defs.unused = { type: "string" }; }],
        ["a reordered allOf", (s) => { s.allOf.reverse(); }],
      ];
      for (const [, change] of changes) {
        const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8"));
        change(schema);
        expect(schemaHash(schema)).not.toBe(schemaHash(readSchema()));
        const changed = join(dir, "schema.json");
        writeFileSync(changed, JSON.stringify(schema));
        expectStale(["--schema", changed, "--types", TYPES_PATH]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("fails when the schema changes and the types are not regenerated, and when they are missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "types-check-"));
    try {
      const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8"));
      schema.properties.realm.description = "changed";
      schema.properties.newField = { type: "string" };
      const changed = join(dir, "schema.json");
      writeFileSync(changed, JSON.stringify(schema));
      expectStale(["--schema", changed, "--types", TYPES_PATH]);
      expectStale(["--schema", SCHEMA_PATH, "--types", join(dir, "missing.ts")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
