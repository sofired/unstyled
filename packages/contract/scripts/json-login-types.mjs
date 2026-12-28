// Builds the TypeScript types of the json-login-v1 contract from its JSON
// Schema. The schema states each page's rules as top-level `allOf` if/then
// entries, which json-schema-to-typescript ignores, so this module first
// folds them into one schema per page and a union over them (the
// discriminated union on `page`), then compiles that.
//
//   node scripts/json-login-types.mjs            write the types
//   node scripts/json-login-types.mjs --check    fail if the written types are stale
//
// The output is packages/contract/src/json-login-v1.ts: types only, no runtime
// code. The contract package exports it as its types.
//
// The banner of the output carries a SHA-256 of the parsed schema, so any
// change to the schema, whatever it touches, makes `--check` fail until the
// types are regenerated.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "json-schema-to-typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
export const SCHEMA_PATH = `${root}schema/json-login-v1.schema.json`;
export const TYPES_PATH = `${root}src/json-login-v1.ts`;

export const schemaHash = (schema) => createHash("sha256").update(JSON.stringify(schema)).digest("hex");

const banner = (schema) =>
  [
    "/* eslint-disable */",
    "/**",
    " * Generated from packages/contract/schema/json-login-v1.schema.json by",
    " * scripts/json-login-types.mjs in the same package. Do not edit it by hand:",
    " * change the schema and run `npm run generate:types --workspace",
    " * @sofired/unstyled-keycloak-contract`.",
    " *",
    " * Schema sha256: " + schemaHash(schema),
    " *",
    " * `JsonLoginPayload` is the union of every page, discriminated on `page`.",
    " * `TerminalStep` is the other body a JSON login request can end in.",
    " */",
  ].join("\n");

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Merge two schema fragments: `required` lists are unioned, two different
 * `const` or `enum` values for the same property are a conflict and throw, and
 * for anything else the later one wins.
 */
function merge(a, b, path = "") {
  if (!isObject(a) || !isObject(b)) return b;
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) {
    if (key === "required") out.required = [...new Set([...(a.required ?? []), ...value])];
    else if ((key === "const" || key === "enum") && key in a && !same(a[key], value)) {
      throw new Error(`conflicting ${key} for ${path || "(root)"}: ${JSON.stringify(a[key])} and ${JSON.stringify(value)}`);
    } else if (key in a && (key === "properties" || isObject(value))) out[key] = merge(a[key], value, `${path}.${key}`);
    else out[key] = value;
  }
  return out;
}

const only = (value, allowed, what) => {
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extra.length) throw new Error(`${what} has ${extra.map((key) => `"${key}"`).join(", ")}, which this generator does not read`);
};

/**
 * What an `if` selects: pages (a const or an enum) and, for some, the hand-off
 * it also requires. The extra fields a page carries are required only when the
 * SPA completes it (`handoff: "spa"`); a `browser` hand-off carries the
 * common fields and a `browserUrl` alone.
 */
function selectorOf(entry) {
  only(entry, ["if", "then"], "an allOf entry");
  const condition = entry.if;
  if (!isObject(condition) || !isObject(entry.then)) throw new Error(`an allOf entry needs an if and a then: ${JSON.stringify(entry)}`);
  only(condition, ["properties", "required"], "an if");
  only(entry.then, ["required", "properties"], "a then");
  const properties = condition.properties ?? {};
  only(properties, ["page", "handoff"], "an if's properties");
  // `page` and `handoff` are required at the root, so an `if` that leaves one out of
  // its `required` still tests it. A `required` naming anything else is not read.
  if (condition.required !== undefined && !condition.required.every((key) => key in properties)) {
    throw new Error(`an if's required names a field its properties do not test: ${JSON.stringify(condition)}`);
  }
  const { page, handoff } = properties;
  if (!isObject(page)) throw new Error(`an if does not test page: ${JSON.stringify(condition)}`);
  only(page, ["const", "enum"], "an if's page test");
  const pages = "const" in page ? [page.const] : page.enum;
  if (!Array.isArray(pages) || ("const" in page && "enum" in page)) throw new Error(`an if's page test is neither const nor enum: ${JSON.stringify(page)}`);
  if (handoff !== undefined && !same(handoff, { const: "spa" })) {
    throw new Error(`an if's handoff test must be {"const":"spa"}: ${JSON.stringify(handoff)}`);
  }
  return { pages, handoff: handoff ? handoff.const : undefined };
}

/** "reset-password" becomes "ResetPasswordPage". */
export function pageTypeName(page) {
  return `${page.split("-").map((word) => word[0].toUpperCase() + word.slice(1)).join("")}Page`;
}

/** The schema handed to the compiler: one definition per page, a union of them, and the terminal steps. */
export function toPageSchema(schema) {
  const { allOf = [], properties, $defs, ...rest } = schema;
  const { page, ...others } = properties;
  const rules = allOf.map((entry) => ({ ...selectorOf(entry), then: entry.then }));
  for (const rule of rules) {
    for (const alias of rule.pages) {
      if (!page.enum.includes(alias)) throw new Error(`allOf names page "${alias}", which the page enum lacks`);
    }
  }

  // The fields every page shares live in PageBase; a page adds its own rules on top.
  const defs = {
    ...$defs,
    PageBase: {
      title: "PageBase",
      type: "object",
      required: rest.required,
      properties: { page, ...others },
      additionalProperties: rest.additionalProperties,
    },
  };
  const refs = [];
  // A $ref property a rule narrows (webauthn's ceremony) becomes a def of its own,
  // named from the ref and the narrowing values: WebauthnGet, WebauthnCreate.
  const refinedDef = (ref, refinement) => {
    const values = [];
    const walk = (node) => {
      for (const [key, value] of Object.entries(node.properties ?? {})) {
        if (!isObject(value) || !("const" in value) || Object.keys(value).length !== 1) {
          throw new Error(`a refinement of ${ref} is not a const: ${key} ${JSON.stringify(value)}`);
        }
        values.push(String(value.const));
      }
      only(node, ["properties"], `a refinement of ${ref}`);
    };
    walk(refinement);
    const pascal = (text) => text.split(/[^A-Za-z0-9]+/).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join("");
    const name = pascal(ref.split("/").pop()) + values.map(pascal).join("");
    const def = { title: name, allOf: [{ $ref: ref }, refinement] };
    if (name in defs && !same(defs[name], def)) throw new Error(`two different refinements are both named ${name}`);
    defs[name] = def;
    return name;
  };
  const define = (name, alias, matching, handoff) => {
    let own = { type: "object", required: ["page"], properties: { page: { const: alias } } };
    if (handoff) {
      own.required.push("handoff");
      own.properties.handoff = { const: handoff };
    }
    const refined = new Set();
    for (const rule of matching) {
      // A field a rule requires or refines starts from its declaration in PageBase.
      // A referenced declaration is intersected with the refinement: JSON Schema
      // keywords beside a $ref do not narrow the referenced type's own fields.
      const refinements = { ...(rule.then.properties ?? {}) };
      for (const key of [...(rule.then.required ?? []), ...Object.keys(refinements)]) {
        if (!(key in others)) continue;
        if (others[key].$ref && key in refinements) {
          if (refined.has(key)) throw new Error(`two rules of ${name} refine ${key}`);
          refined.add(key);
          own.properties[key] = { $ref: `#/$defs/${refinedDef(others[key].$ref, refinements[key])}` };
          delete refinements[key];
        } else if (!(key in own.properties)) {
          own.properties[key] = others[key];
        }
      }
      own = merge(own, { ...rule.then, properties: refinements });
    }
    defs[name] = { title: name, allOf: [{ $ref: "#/$defs/PageBase" }, own] };
    refs.push({ $ref: `#/$defs/${name}` });
  };
  for (const alias of page.enum) {
    const own = rules.filter((rule) => rule.pages.includes(alias));
    const name = pageTypeName(alias);
    if (own.some((rule) => rule.handoff)) {
      define(name.replace(/Page$/, "SpaPage"), alias, own, "spa");
      define(name.replace(/Page$/, "BrowserPage"), alias, own.filter((rule) => !rule.handoff), "browser");
    } else {
      define(name, alias, own);
    }
  }
  return {
    $schema: rest.$schema,
    title: "JsonLoginPayload",
    description: rest.description,
    oneOf: refs,
    $defs: defs,
  };
}

/** The terminal steps, as a schema of their own: they are not pages, so they are not in the page union. */
export function toTerminalSchema(schema) {
  return { $schema: schema.$schema, $ref: "#/$defs/terminalStep", $defs: schema.$defs };
}

export async function generateTypes(schema) {
  const options = { additionalProperties: true, declarationStyle: "interface", unknownAny: true, cwd: root };
  const pages = await compile(toPageSchema(schema), "JsonLoginPayload", { ...options, bannerComment: banner(schema) });
  // The terminal schema reaches only the two steps it unions, so nothing is declared twice.
  const terminal = await compile(toTerminalSchema(schema), "TerminalStep", { ...options, bannerComment: "" });
  return `${pages}${terminal}`;
}

export function readSchema() {
  return JSON.parse(readFileSync(SCHEMA_PATH, "utf8"));
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  // To try the check on a changed copy: --schema <file> --types <file>.
  const option = (name, fallback) => {
    if (!args.includes(name)) return fallback;
    const value = args[args.indexOf(name) + 1];
    if (value === undefined || value.startsWith("--")) {
      console.error(`${name} needs a file path: json-login-types.mjs [--check] [--schema <file>] [--types <file>]`);
      process.exit(2);
    }
    return value;
  };
  const schemaPath = option("--schema", SCHEMA_PATH);
  const typesPath = option("--types", TYPES_PATH);
  const generated = await generateTypes(JSON.parse(readFileSync(schemaPath, "utf8")));
  if (!check) {
    mkdirSync(dirname(typesPath), { recursive: true });
    writeFileSync(typesPath, generated);
    console.log(`wrote ${typesPath}`);
    return;
  }
  let current = null;
  try {
    current = readFileSync(typesPath, "utf8");
  } catch {
    // A missing file is as stale as a different one.
  }
  if (current !== generated) {
    console.error(
      `${typesPath} is not what ${schemaPath} generates.\n` +
        "Run `npm run generate:types --workspace @sofired/unstyled-keycloak-contract` and commit the result.",
    );
    process.exit(1);
  }
  console.log("json-login-v1 types are up to date");
}

// Compared as real paths, so a symlinked or relative invocation still runs main().
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
