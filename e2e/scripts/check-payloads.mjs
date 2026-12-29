// Validate every payload the e2e suite recorded (UNSTYLED_PAYLOAD_DIR) against the
// full json-login-v1 schema, per-page rules included, check the contract's
// message and title rules that the schema leaves open (messageFailures and
// textFailures below), and check
// that every page alias the provider hands to the SPA was exercised as handoff
// "spa" at least once. Run after the e2e suite: `npm run check:payloads -- <dir>`.
// A response whose body the suite could not record leaves a *.dropped marker
// in the directory (e2e/test.ts); any marker fails the check, since the
// payload it stands for was never validated.
//
// Options, used by the unit test and by the second e2e run:
//   --aliases <file>        the SPA page aliases to require (default: the repository's list)
//   --skip-alias-coverage   validate payloads and drops only; for a run that
//                           exercises a few pages, not all of them
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const requireFromHere = createRequire(import.meta.url);
const contractFile = (name) => requireFromHere.resolve(`@sofired/unstyled-keycloak-contract/schema/${name}`);
const schema = JSON.parse(readFileSync(contractFile("json-login-v1.schema.json"), "utf8"));

const usage = "usage: check-payloads <payload dir> [--aliases <file>] [--skip-alias-coverage]";
let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    strict: true,
    options: { aliases: { type: "string" }, "skip-alias-coverage": { type: "boolean" } },
  });
} catch (error) {
  console.error(`${error.message}\n${usage}`);
  process.exit(2);
}
const skipAliasCoverage = parsed.values["skip-alias-coverage"] === true;
const aliasesPath = parsed.values.aliases ?? contractFile("spa-page-aliases.json");
const spaAliases = JSON.parse(readFileSync(aliasesPath, "utf8"));

const dir = parsed.positionals[0] || process.env.UNSTYLED_PAYLOAD_DIR;
if (!dir) {
  console.error(usage);
  process.exit(2);
}

// Strict mode rejects unknown or ignored schema keywords. strictRequired and
// strictTypes are off because the per-page rules require, and describe,
// properties that the top level defines and types.
const ajv = new Ajv2020({ strict: true, strictRequired: false, strictTypes: false, allErrors: true });
const validate = ajv.compile(schema);

const payloads = readdirSync(dir)
  .filter((name) => name.endsWith(".ndjson"))
  .flatMap((name) =>
    readFileSync(join(dir, name), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  );
// A marker line a killed worker cut short still stands for a lost body.
const dropped = readdirSync(dir)
  .filter((name) => name.endsWith(".dropped"))
  .flatMap((name) =>
    readFileSync(join(dir, name), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return { test: `unreadable marker in ${name}`, url: line };
        }
      }),
  );
if (payloads.length === 0) {
  console.error(`No recorded payloads in ${dir}; was the e2e suite run with UNSTYLED_PAYLOAD_DIR set?`);
  // If every body was lost, the markers say which tests lost them.
  for (const { test, url } of dropped) console.error(`✗ response body not recorded, so not validated: ${url} (in "${test}")`);
  process.exit(1);
}

/** The "Messages and errors" rules of the contract that a payload can break and still match the schema. */
function messageFailures({ messages, fieldErrors, form }) {
  const visible = new Set((form?.fields ?? []).filter(({ type }) => type !== "hidden").map(({ name }) => name));
  const identity = ({ text, key, args }) => JSON.stringify([text, key, args]);
  const repeats = (list) => new Set(list.map((entry) => JSON.stringify([entry.type, identity(entry)]))).size < list.length;
  const general = new Set(messages.filter(({ type }) => type === "error").map(identity));
  const failures = repeats(messages) ? ["/messages has an entry twice"] : [];
  for (const [name, errors] of Object.entries(fieldErrors)) {
    const path = `/fieldErrors/${name}`;
    if (!visible.has(name)) failures.push(`${path} is not a visible field in form.fields`);
    if (repeats(errors)) failures.push(`${path} has an entry twice`);
    if (errors.some((error) => "type" in error)) failures.push(`${path} has an entry with a type`);
    if (errors.some((error) => general.has(identity(error)))) failures.push(`${path} repeats an error in messages`);
  }
  return failures;
}

/** The title and "Message keys" rules of the contract that a payload can break and still match the schema. */
function textFailures(payload) {
  const failures = [];
  // An info page without a message has no heading in Keycloak's theme either.
  const untitled = payload.page === "unavailable" || (payload.page === "info" && payload.messages.length === 0);
  if (payload.handoff === "spa" && !untitled && !payload.title) failures.push("/ has no title");
  const fromMessages = payload.page === "info" && payload.messages.map(({ text }) => text).join(" ") === payload.title;
  if (payload.titleFromMessages && !fromMessages) failures.push("/titleFromMessages is set, but the title is not the text of messages");
  for (const name of ["requiredActions", "consequences"]) {
    const keys = payload[`${name}Keys`];
    if (keys && keys.length !== payload[name].length) failures.push(`/${name}Keys does not have one entry for each of ${name}`);
  }
  return failures;
}

const failures = new Map();
const spaSeen = new Map();
for (const payload of payloads) {
  const key = payload.template ? `${payload.page} (${payload.template})` : `${payload.page} (${payload.pageId ?? "-"})`;
  const errors = validate(payload)
    ? [...messageFailures(payload), ...textFailures(payload)]
    : validate.errors.map((error) => `${error.instancePath || "/"} ${error.message}`);
  if (errors.length > 0) {
    const entry = failures.get(key) ?? { count: 0, errors: new Set() };
    entry.count++;
    errors.forEach((error) => entry.errors.add(error));
    failures.set(key, entry);
  }
  if (payload.handoff === "spa") {
    spaSeen.set(payload.page, (spaSeen.get(payload.page) ?? 0) + 1);
  }
}

let failed = false;
console.log(`Checked ${payloads.length} recorded payloads against the json-login-v1 schema, message and title rules.`);
for (const [key, { count, errors }] of failures) {
  failed = true;
  console.error(`✗ ${key}: ${count} payload(s) rejected`);
  errors.forEach((error) => console.error(`    ${error}`));
}

// A body that was gone before the suite could record it was never checked.
for (const { test, url } of dropped) {
  failed = true;
  console.error(`✗ response body not recorded, so not validated: ${url} (in "${test}")`);
}

// SPA-rendered aliases no e2e test can reach as a JSON payload, each with
// the reason. Keep this list short and specific; everything else must be
// exercised.
const NOT_REACHABLE_AS_JSON = {
  // Keycloak's error handler answers a JSON request it rejects with a
  // bare { "error": message } before the login forms provider renders the
  // error page; the builder is covered by the provider's unit tests.
  error: "Keycloak answers JSON clients' errors itself (see the contract's \"Keycloak's error responses\")",
};

const unexercised = skipAliasCoverage ? [] : spaAliases.filter((alias) => !spaSeen.has(alias) && !(alias in NOT_REACHABLE_AS_JSON));
for (const [alias, reason] of skipAliasCoverage ? [] : Object.entries(NOT_REACHABLE_AS_JSON)) {
  console.log(`  ${alias}: not checked in e2e: ${reason}`);
}
if (unexercised.length > 0) {
  failed = true;
  console.error(`✗ handed to the SPA but never exercised as handoff "spa" in e2e: ${unexercised.join(", ")}`);
}
// An exemption whose page the suite now reaches has outlived its reason.
const exercisedButExempt = skipAliasCoverage ? [] : Object.keys(NOT_REACHABLE_AS_JSON).filter((alias) => spaSeen.has(alias));
if (exercisedButExempt.length > 0) {
  failed = true;
  console.error(
    `✗ exempt in NOT_REACHABLE_AS_JSON but exercised as spa in e2e: ${exercisedButExempt.join(", ")}; remove the exemption`,
  );
}
for (const alias of spaAliases.filter((alias) => spaSeen.has(alias))) {
  console.log(`  ${alias}: ${spaSeen.get(alias)} spa payload(s)`);
}
process.exit(failed ? 1 : 0);
