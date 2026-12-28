// Summarize the provider modules' JaCoCo reports as Markdown, for the CI job
// summary: line and branch coverage per module, then the classes with the
// lowest line coverage. It is informational and never fails CI: there is no
// threshold, and a report that is missing or unreadable is flagged instead,
// with a `::warning` annotation on stderr and a line in the summary, while the
// modules that have reports are still summarized. Only a usage error exits
// non-zero (2).
//
// Run it after `./gradlew build` (or `test`) in keycloak/:
//   coverage-summary [--keycloak <dir>] [--lowest <n>] [<jacoco.xml> ...]
// With no report files named, it reads the report of every
// keycloak/providers/unstyled-keycloak-* module.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPORT = "build/reports/jacoco/test/jacocoTestReport.xml";

let keycloakDir = fileURLToPath(new URL("../../keycloak/", import.meta.url));
let lowest = 10;
const named = [];

const usage = "usage: coverage-summary [--keycloak <dir>] [--lowest <n>] [<jacoco.xml> ...]";
function usageError() {
  console.error(usage);
  process.exit(2);
}

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const value = args[i + 1];
  if (args[i] === "--keycloak") {
    if (!value || value.startsWith("--")) usageError();
    keycloakDir = value;
    i++;
  } else if (args[i] === "--lowest") {
    if (!/^\d+$/.test(value ?? "")) usageError();
    lowest = Number(value);
    i++;
  } else if (args[i].startsWith("--")) usageError();
  else named.push(args[i]);
}

// Each input is a report file and the label its problems are reported under:
// the module's name, or the path of a file named on the command line.
const inputs = named.map((file) => ({ label: file, file }));
const problems = [];

if (inputs.length === 0) {
  const providers = join(keycloakDir, "providers");
  const modules = existsSync(providers)
    ? readdirSync(providers, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.startsWith("unstyled-keycloak-"))
        .map((entry) => entry.name)
        .sort()
    : [];
  if (modules.length === 0) problems.push({ label: providers, reason: "no unstyled-keycloak-* modules" });
  for (const module of modules) inputs.push({ label: module, file: join(providers, module, REPORT) });
}

// JaCoCo's XML is machine-written: elements and attributes only, attribute
// values in double quotes, no text content, CDATA or comments. So a tag scan
// that tracks the open elements is enough, and needs no XML library. The
// declaration and the DOCTYPE start with `<?` and `<!` and are skipped.
const TAG = /<(\/?)([A-Za-z][\w.-]*)((?:\s+[\w.:-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g;
const ATTRIBUTE = /([\w.:-]+)\s*=\s*"([^"]*)"/g;

function unescape(value) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function attributes(text) {
  const out = {};
  for (const [, name, value] of text.matchAll(ATTRIBUTE)) out[name] = unescape(value);
  return out;
}

/** A counter's covered and missed counts, or zeros when the element has none of that type. */
function counter(counters, type) {
  return counters[type] ?? { covered: 0, missed: 0 };
}

/**
 * Read one JaCoCo XML report: its name, its own (bundle) counters, and each
 * class's own counters (not its methods'). Throws when the file is not a
 * whole JaCoCo report.
 */
function parseReport(xml) {
  const stack = [];
  let name;
  const total = {};
  const classes = [];
  for (const [, closing, tag, attrText, selfClosing] of xml.matchAll(TAG)) {
    if (closing) {
      const open = stack.pop()?.tag;
      if (open !== tag) throw new Error(`</${tag}> closes ${open ? `<${open}>` : "nothing"}`);
      continue;
    }
    const attrs = attributes(attrText);
    const parent = stack.at(-1);
    if (tag === "report" && stack.length === 0) name = attrs.name;
    if (tag === "counter" && parent) {
      const counts = { covered: Number(attrs.covered), missed: Number(attrs.missed) };
      if (!Number.isInteger(counts.covered) || !Number.isInteger(counts.missed)) {
        throw new Error(`a ${attrs.type ?? "typeless"} counter has no whole covered and missed counts`);
      }
      if (parent.tag === "report") total[attrs.type] = counts;
      else if (parent.tag === "class") parent.counters[attrs.type] = counts;
    }
    if (selfClosing) continue;
    const element = { tag, counters: {} };
    if (tag === "class") classes.push({ name: (attrs.name ?? "").replaceAll("/", "."), counters: element.counters });
    stack.push(element);
  }
  if (name === undefined) throw new Error("not a JaCoCo XML report (no <report> element)");
  if (stack.length > 0) throw new Error(`the report ends inside <${stack.at(-1).tag}>`);
  if (!total.LINE) throw new Error("the report has no line counter of its own");
  return { name, total, classes };
}

/** Rounded down to a tenth, so a class with a missed line never shows 100.0%. */
function percent({ covered, missed }) {
  const permille = Math.floor((1000 * covered) / (covered + missed));
  return `${Math.floor(permille / 10)}.${permille % 10}%`;
}

function cell(counts) {
  const all = counts.covered + counts.missed;
  return all === 0 ? "n/a" : `${percent(counts)} (${counts.covered}/${all})`;
}

function ratio({ covered, missed }) {
  return covered + missed === 0 ? 1 : covered / (covered + missed);
}

const reports = [];
for (const { label, file } of inputs) {
  if (!existsSync(file)) {
    problems.push({ label, reason: "no JaCoCo XML report" });
    continue;
  }
  try {
    reports.push(parseReport(readFileSync(file, "utf8")));
  } catch (error) {
    problems.push({ label, reason: error.message });
  }
}

// Workflow commands are read from stderr as well as stdout, and stdout is the
// summary itself. The message escapes are GitHub's.
const escape = (text) => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
for (const { label, reason } of problems) {
  console.error(`::warning title=Coverage summary::${escape(`${label}: ${reason}`)}`);
}

const out = [
  "## Provider test coverage",
  "",
  "JaCoCo, from each module's unit tests. Informational: no threshold.",
];
if (problems.length > 0) {
  out.push("");
  for (const { label, reason } of problems) out.push(`- Coverage unavailable for ${label}: \`${reason}\`.`);
}

if (reports.length > 0) {
  out.push("", "| Module | Lines | Branches |", "| --- | --- | --- |");
  for (const report of reports) {
    out.push(`| ${report.name} | ${cell(counter(report.total, "LINE"))} | ${cell(counter(report.total, "BRANCH"))} |`);
  }
}

// The modules build one shared source tree, so most classes report the same
// counts in every module. Rows with the same class and counts are merged and
// name the modules they come from; a class whose counts differ by module gets
// a row per module.
const rows = new Map();
for (const report of reports) {
  for (const { name, counters } of report.classes) {
    const line = counter(counters, "LINE");
    if (line.missed === 0) continue;
    const branch = counter(counters, "BRANCH");
    const key = [name, line.covered, line.missed, branch.covered, branch.missed].join(" ");
    const row = rows.get(key) ?? { name, line, branch, modules: [] };
    row.modules.push(report.name);
    rows.set(key, row);
  }
}
const ranked = [...rows.values()]
  .sort((a, b) => ratio(a.line) - ratio(b.line) || b.line.missed - a.line.missed || a.name.localeCompare(b.name))
  .slice(0, lowest);

if (reports.length > 0 && lowest > 0) {
  out.push("", "### Lowest line coverage", "");
  if (ranked.length === 0) {
    out.push("Every line of every class is covered.");
  } else {
    out.push("| Class | Lines | Branches | Modules |", "| --- | --- | --- | --- |");
    for (const row of ranked) {
      const modules = row.modules.length === reports.length && reports.length > 1 && problems.length === 0 ? "all" : row.modules.join(", ");
      out.push(`| \`${row.name}\` | ${cell(row.line)} | ${cell(row.branch)} | ${modules} |`);
    }
  }
}

console.log(out.join("\n"));
