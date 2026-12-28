// Check that the contract's Page coverage table lists exactly the page aliases
// in spa-page-aliases.json, the router's list of pages handed to the SPA, and
// that each of them is marked as an SPA page. It reads two files and needs
// neither Keycloak nor the e2e stack: `npm run check:page-coverage`.
// The integrator guide links to that table instead of keeping a page list of
// its own, so this keeps the one list honest.
//
// To try it on a changed copy, name the files:
//   check-page-coverage [--contract <json-login-v1.md>] [--aliases <spa-page-aliases.json>]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
let contractPath = join(root, "docs/contracts/json-login-v1.md");
let aliasesPath = createRequire(import.meta.url).resolve("@sofired/unstyled-keycloak-contract/schema/spa-page-aliases.json");

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) {
  if (args[i] === "--contract" && args[i + 1]) contractPath = args[i + 1];
  else if (args[i] === "--aliases" && args[i + 1]) aliasesPath = args[i + 1];
  else {
    console.error("usage: check-page-coverage [--contract <markdown>] [--aliases <json>]");
    process.exit(2);
  }
}

// Table rows that are not pages handed to the SPA, so not in the alias list:
// the aliases of the page fallback, which the contract describes under "Page
// fallback". Each has its own rule for the row's handoff cell:
// - `custom-form` is never an SPA page: by default it is `unavailable`, and
//   with the HTML fallback it is Keycloak's `browser` page. Its row must start
//   with `unavailable` or `browser`.
// - `unavailable` is the provider's answer when it can't render a page. The SPA
//   renders it, but no hand-off navigation reaches it. Its row must start with
//   `spa`.
const NOT_HANDED_OFF = new Map([
  ["custom-form", (handoff) => handoff.startsWith("`unavailable`") || handoff.startsWith("`browser`")],
  ["unavailable", (handoff) => handoff.startsWith("`spa`")],
]);

const lines = readFileSync(contractPath, "utf8").split("\n");
const heading = lines.findIndex((line) => /^##\s+Page coverage\s*$/.test(line));
if (heading < 0) {
  console.error(`No "## Page coverage" section in ${contractPath}`);
  process.exit(1);
}
const next = lines.findIndex((line, index) => index > heading && /^##\s/.test(line));
const section = lines.slice(heading + 1, next < 0 ? undefined : next);

// Split a table row on pipes that are not inside backticks or escaped.
function cells(row) {
  const out = [];
  let cell = "";
  let inCode = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (ch === "\\" && row[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (ch === "`") {
      inCode = !inCode;
      cell += ch;
    } else if (ch === "|" && !inCode) {
      out.push(cell.trim());
      cell = "";
    } else {
      cell += ch;
    }
  }
  out.push(cell.trim());
  // A row starts and ends with a pipe: drop the empty cells outside them.
  return out.slice(1, -1);
}

const rows = section.filter((line) => line.startsWith("|")).map(cells);
const [header, , ...body] = rows;
if (!header || header[0] !== "Page alias" || header[1] !== "`handoff`") {
  console.error('The Page coverage table must start with the columns "Page alias" and "`handoff`".');
  process.exit(1);
}

const problems = [];
const table = new Map();
for (const row of body) {
  const alias = /^`([^`]+)`$/.exec(row[0] ?? "")?.[1];
  if (!alias) {
    problems.push(`row without a \`alias\` in its first cell: ${row[0] ?? "(empty)"}`);
    continue;
  }
  if (table.has(alias)) problems.push(`\`${alias}\` appears in the table more than once`);
  table.set(alias, row[1] ?? "");
  // Every row names the tests that cover it, in both e2e columns. A row with
  // an explanation instead of a spec name (`error`, `webauthn`) still has text.
  if (!row[2]) problems.push(`\`${alias}\` has an empty JSON-client e2e cell`);
  if (!row[3]) problems.push(`\`${alias}\` has an empty Browser e2e cell`);
}

const aliases = JSON.parse(readFileSync(aliasesPath, "utf8"));
const listed = new Set(aliases);

for (const alias of listed) {
  if (!table.has(alias)) problems.push(`\`${alias}\` is in spa-page-aliases.json but has no row in the Page coverage table`);
}
for (const [alias, handoff] of table) {
  if (NOT_HANDED_OFF.has(alias)) continue;
  if (!listed.has(alias)) problems.push(`\`${alias}\` has a row in the Page coverage table but is not in spa-page-aliases.json`);
  else if (!handoff.startsWith("`spa`")) problems.push(`\`${alias}\` is handed to the SPA, but its row says handoff ${handoff || "(empty)"}`);
}
for (const [alias, handoffOk] of NOT_HANDED_OFF) {
  if (!table.has(alias)) problems.push(`\`${alias}\` (a page fallback alias) has no row in the Page coverage table`);
  else if (!handoffOk(table.get(alias))) problems.push(`\`${alias}\` (a page fallback alias) has an unexpected handoff: ${table.get(alias) || "(empty)"}`);
  if (listed.has(alias)) problems.push(`\`${alias}\` is in spa-page-aliases.json but is not an alias handed to the SPA`);
}

if (problems.length > 0) {
  console.error(`✗ The Page coverage table and spa-page-aliases.json disagree (${contractPath}):`);
  problems.forEach((problem) => console.error(`    ${problem}`));
  process.exit(1);
}
console.log(`Page coverage table matches spa-page-aliases.json: ${listed.size} SPA pages, ${NOT_HANDED_OFF.size} fallback aliases.`);
