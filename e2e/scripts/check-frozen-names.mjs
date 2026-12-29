// Check that the names the provider uses, the "What 1.0 freezes" table in
// docs/versioning.md and docs/configuration.md agree: `npm run check:frozen-names`.
// It reads files only and needs neither Keycloak nor the e2e stack.
//
// - Every name in the provider's source is in the table or in INTERNAL below.
// - Every setting, theme name and query parameter in the table is in the source
//   and in the configuration reference. A per-realm variable counts as in the source when
//   the global one is, because the source builds its name from that.
// - Every other name in the table is what the build or the source defines.
// - The configuration reference names nothing else.
//
// A name is found by its prefix: UNSTYLED_, unstyled., unstyled followed by a
// capital, or X-Unstyled-. The check looks in the source's string literals, and
// in the code spans and code blocks of the configuration reference. The theme's
// name and properties come from the theme's own files. A query parameter is
// a ?<name>= or &<name>= that ends a literal or precedes a format specifier, and
// is checked as ?<name>=: `flow` is ?flow=.
//
// To try it on changed copies, name them:
//   check-frozen-names [--source <src dir>] [--versioning <versioning.md>] [--configuration <configuration.md>]
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const paths = {
  source: join(root, "keycloak/providers/login-json/src"),
  versioning: join(root, "docs/versioning.md"),
  configuration: join(root, "docs/configuration.md"),
};

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) {
  const option = args[i].replace(/^--/, "");
  if (args[i].startsWith("--") && Object.hasOwn(paths, option) && args[i + 1]) paths[option] = args[i + 1];
  else {
    console.error("usage: check-frozen-names [--source <dir>] [--versioning <markdown>] [--configuration <markdown>]");
    process.exit(2);
  }
}

// Names in the source that nobody outside the provider sets or reads.
const INTERNAL = new Map([
  ["unstyled.handoffMessages", "authentication-session note: messages carried over a hand-off"],
  ["unstyled.linkIdpAlias", "form attribute: the provider passes it to its own page builder"],
  ["unstyledVerifyEmailAddress", "form attribute: the provider passes it to its own page builder"],
  ["x-unstyled-", "header prefix the filters strip; the provider sends no such header"],
]);

// Per-realm variables the configuration reference spells out for an example realm.
const REALM_EXAMPLES = new Set(["UNSTYLED_LOGIN_UI_URL_TEST_REALM"]);

// The table's kinds that are settings and theme names, found by their prefix.
const PREFIXED = new Set(["Environment variable", "Realm attribute", "Login theme", "Theme property"]);

const QUERY_PARAMETER = "Query parameter";

const REALM = "_<REALM>";
// Not after a dot, so a Java package (io.sofired.unstyled.*) is not a name, nor
// after a slash, so a URL isn't one either.
const NAME = /(?<![\w./-])(?:UNSTYLED_[A-Z0-9_]*[A-Z0-9](?:_<\w+>)?|unstyled\.\w+(?:\.\w+)*|unstyled[A-Z]\w*)/g;
const HEADER = /(?<![\w./-])x-unstyled-[\w-]*/gi;
// A literal that is a bare prefix, or a prefix and a format specifier: the rest
// of the name is added elsewhere.
const BARE_PREFIX = /^(?:UNSTYLED_|unstyled\.)(?=$|%)/gm;

function namesIn(text) {
  return new Set([...(text.match(NAME) ?? []), ...(text.match(HEADER) ?? []).map((name) => name.toLowerCase())]);
}

/** The string literals and text blocks of a Java file, without its comments. */
function literals(java) {
  const tokens = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"""([\s\S]*?)"""|"((?:\\.|[^"\\\n])*)"|'(?:\\.|[^'\\\n])+'/g;
  return [...java.matchAll(tokens)].map((match) => match[1] ?? match[2] ?? "").join("\n");
}

const files = readdirSync(paths.source, { recursive: true }).map((file) => file.replaceAll("\\", "/"));
// main and the compat-<minor>/main folders, never the tests.
const javaFiles = files.filter((file) => /^(?:compat-[^/]+\/)?main\/java\/.*\.java$/.test(file));
if (javaFiles.length === 0) {
  console.error(`No provider source under ${paths.source}`);
  process.exit(1);
}
const problems = [];
const strings = javaFiles.map((file) => literals(readFileSync(join(paths.source, file), "utf8"))).join("\n");
const inCode = namesIn(strings);
for (const [, parameter] of strings.matchAll(/[?&](\w+)=(?=$|[%{])/gm)) inCode.add(`?${parameter}=`);
for (const prefix of new Set(strings.match(BARE_PREFIX) ?? [])) {
  problems.push(`the provider's source builds a name from \`${prefix}\`: write the name out in one string`);
}

const resources = join(paths.source, "main/resources");
const themes = JSON.parse(readFileSync(join(resources, "META-INF/keycloak-themes.json"), "utf8")).themes.map(({ name }) => name);
for (const theme of themes) {
  inCode.add(theme);
  const properties = readFileSync(join(resources, `theme/${theme}/login/theme.properties`), "utf8");
  for (const [, key] of properties.matchAll(/^\s*(unstyled[\w.]*)\s*[=:]/gm)) inCode.add(key);
}

const versioning = readFileSync(paths.versioning, "utf8").split("\n");
const heading = versioning.findIndex((line) => /^###\s+What 1\.0 freezes\s*$/.test(line));
if (heading < 0) {
  console.error(`No "### What 1.0 freezes" section in ${paths.versioning}`);
  process.exit(1);
}
const next = versioning.findIndex((line, index) => index > heading && /^#{1,3}\s/.test(line));
const rows = versioning
  .slice(heading + 1, next < 0 ? undefined : next)
  .filter((line) => line.startsWith("|"))
  .slice(2) // the header and its rule
  .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));

// The other kinds, with the name that the build or the source defines.
const group = /^\s*group = "([^"]+)"/m.exec(readFileSync(join(root, "keycloak/build.gradle.kts"), "utf8"))?.[1];
const minorModules = readdirSync(join(root, "keycloak/providers")).filter(
  (module) => /-\d+\.\d+$/.test(module) && existsSync(join(root, "keycloak/providers", module, "build.gradle.kts")),
);
const artifact = [...new Set(minorModules.map((module) => module.replace(/\d+\.\d+$/, "<minor>")))].join(", ");
const defined = new Map([
  ["Maven artifact", `${group}:${artifact}`],
  ["Release file", `${artifact}-<version>.jar`],
  ["npm package", JSON.parse(readFileSync(join(root, "packages/client/package.json"), "utf8")).name],
]);

const frozen = new Set();
for (const [what, cell] of rows) {
  const name = /^`([^`]+)`$/.exec(cell ?? "")?.[1];
  if (!name) problems.push(`the table's "${what}" row has no \`name\` in its second cell`);
  else if (PREFIXED.has(what)) frozen.add(name);
  else if (what === QUERY_PARAMETER) frozen.add(`?${name}=`);
  else if (!defined.has(what)) problems.push(`the table's \`${name}\` row has an unknown kind, "${what}"`);
  else if (defined.get(what) !== name) problems.push(`the table's ${what} is \`${name}\`, but the repository defines \`${defined.get(what)}\``);
}
for (const what of defined.keys()) {
  if (!rows.some(([kind]) => kind === what)) problems.push(`the table has no "${what}" row`);
}

const configuration = readFileSync(paths.configuration, "utf8");
const FENCE = /^[ \t]*(`{3,}|~{3,})[\s\S]*?^[ \t]*\1/gm;
const codeSpans = new Set([...configuration.replace(FENCE, "").matchAll(/`([^`\n]+)`/g)].map(([, span]) => span));
const documented = namesIn([...codeSpans, ...(configuration.match(FENCE) ?? [])].join("\n"));

for (const name of inCode) {
  if (frozen.has(name) && INTERNAL.has(name)) problems.push(`\`${name}\` is both in the table and in INTERNAL`);
  else if (!frozen.has(name) && !INTERNAL.has(name)) problems.push(`\`${name}\` is in the provider's source, but neither in the table nor in INTERNAL`);
}
for (const name of frozen) {
  // The source builds a per-realm variable from the global one's name.
  if (!inCode.has(name.endsWith(REALM) ? name.slice(0, -REALM.length) : name)) {
    problems.push(`\`${name}\` is in the table, but not in the provider's source`);
  }
  if (!codeSpans.has(name)) problems.push(`\`${name}\` is public, but missing from the configuration reference`);
}
for (const name of INTERNAL.keys()) {
  if (!inCode.has(name)) problems.push(`\`${name}\` is in INTERNAL, but not in the provider's source`);
}
for (const name of documented) {
  if (frozen.has(name) || REALM_EXAMPLES.has(name)) continue;
  if (INTERNAL.has(name)) problems.push(`\`${name}\` is internal, but the configuration reference names it`);
  else problems.push(`\`${name}\` is in the configuration reference, but not in the table`);
}

if (problems.length > 0) {
  console.error('✗ The provider\'s names, "What 1.0 freezes" and the configuration reference disagree:');
  problems.forEach((problem) => console.error(`    ${problem}`));
  process.exit(1);
}
console.log(`The provider's names match the docs: ${frozen.size} public, ${INTERNAL.size} internal.`);
