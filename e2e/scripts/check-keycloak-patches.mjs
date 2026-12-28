// Say whether each supported Keycloak minor's provider module is pinned to that
// minor's latest patch, for the weekly patch check. Usage:
//
//   check-keycloak-patches <maven-metadata.xml> [repository root]
//
// The metadata file is Maven Central's release list for
// org.keycloak:keycloak-services, which the workflow fetches. The pins are the
// `keycloakVersion` of every keycloak/providers/unstyled-keycloak-*/build.gradle.kts
// under the repository root (default: the current directory). Pre-releases and
// anything else that is not plain MAJOR.MINOR.PATCH are ignored.
//
// It prints lines for $GITHUB_OUTPUT: `behind=true` or `behind=false`, and when
// a pin is behind, `title=` and a multi-line `body` for the alert issue. The
// title is the same on every run, so the notifier comments on the open issue
// instead of opening another. A line per minor goes to standard error for the
// log. Exit 0 whether or not a pin is behind; 2 when the input cannot be read
// or does not fit (a pin outside its module's minor, a minor with no release).
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const MODULE = /^unstyled-keycloak-(\d+\.\d+)$/;
const PIN = /^\s*keycloakVersion\s*=\s*"([^"]*)"/m;

export const TITLE = "A supported Keycloak minor is behind its latest patch";
export const CHECKLIST = "docs/keycloak-upgrade-checklist.md";

function parse(version) {
  const match = VERSION.exec(version);
  if (!match) throw new Error(`not a MAJOR.MINOR.PATCH release: ${JSON.stringify(version)}`);
  return { text: version, major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

const minorOf = (v) => `${v.major}.${v.minor}`;

/**
 * The pin of every provider module, oldest minor first.
 * @param {string} root the repository root
 * @returns {{ minor: string, pinned: string, file: string }[]}
 */
export function readPins(root) {
  const providers = join(root, "keycloak", "providers");
  const pins = [];
  for (const entry of readdirSync(providers, { withFileTypes: true })) {
    const module = MODULE.exec(entry.name);
    if (!entry.isDirectory() || !module) continue;
    const file = `keycloak/providers/${entry.name}/build.gradle.kts`;
    const pin = PIN.exec(readFileSync(join(root, file), "utf8"));
    if (!pin) throw new Error(`${file} sets no keycloakVersion`);
    const pinned = parse(pin[1]);
    if (minorOf(pinned) !== module[1]) {
      throw new Error(`${file} pins ${pinned.text}, which is not a release of its module's minor ${module[1]}`);
    }
    pins.push({ minor: module[1], pinned: pinned.text, file });
  }
  if (pins.length === 0) throw new Error(`no unstyled-keycloak-* modules under ${providers}`);
  return pins.sort((a, b) => compare(parse(a.pinned), parse(b.pinned)));
}

function compare(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/**
 * The stable releases in a Maven metadata file's version list.
 * @param {string} xml
 * @returns {string[]}
 */
export function parseReleases(xml) {
  const versions = [...xml.matchAll(/<version>\s*([^<\s]+)\s*<\/version>/g)].map((m) => m[1]);
  return versions.filter((v) => VERSION.test(v));
}

/**
 * Each pin with its minor's latest patch in the release list. Releases that
 * are not plain MAJOR.MINOR.PATCH are ignored.
 * @param {{ minor: string, pinned: string, file: string }[]} pins
 * @param {string[]} releases
 * @returns {{ minor: string, pinned: string, latest: string, file: string, behind: boolean }[]}
 */
export function comparePins(pins, releases) {
  const parsed = releases.filter((v) => VERSION.test(v)).map(parse);
  return pins.map((pin) => {
    const pinned = parse(pin.pinned);
    const same = parsed.filter((r) => minorOf(r) === pin.minor).sort(compare);
    if (same.length === 0) throw new Error(`the release list has no ${pin.minor} release; is it Keycloak's?`);
    const newest = same[same.length - 1];
    const behind = compare(newest, pinned) > 0;
    return { ...pin, latest: behind ? newest.text : pin.pinned, behind };
  });
}

/**
 * The alert issue for the pins that are behind, or null when every pin is current.
 * @param {{ minor: string, pinned: string, latest: string, file: string, behind: boolean }[]} results
 * @param {{ checklistUrl?: string }} [options] where the checklist link points
 * @returns {{ title: string, body: string } | null}
 */
export function issueFor(results, { checklistUrl = CHECKLIST } = {}) {
  const behind = results.filter((r) => r.behind);
  if (behind.length === 0) return null;
  const rows = behind.map((r) => `| ${r.minor} | ${r.pinned} | ${r.latest} | \`${r.file}\` |`);
  const body = [
    "Keycloak has shipped a newer patch of a supported minor than its provider module is pinned to. Patch releases often carry security fixes, and each supported minor is meant to be at its latest patch.",
    "",
    "| Minor | Pinned patch | Latest patch | Pin |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    `Move each pin to its latest patch following [${CHECKLIST}](${checklistUrl}).`,
    "Each weekly run comments here with the pins still behind. Close this issue once every pin is current.",
  ].join("\n");
  return { title: TITLE, body };
}

/**
 * The lines for $GITHUB_OUTPUT.
 * @param {{ title: string, body: string } | null} issue
 * @param {() => string} [delimiter]
 */
export function outputLines(issue, delimiter = () => `EOF_${randomUUID()}`) {
  if (!issue) return "behind=false\n";
  const end = delimiter();
  if (issue.body.split("\n").includes(end)) throw new Error("the issue body contains the output delimiter");
  return `behind=true\ntitle=${issue.title}\nbody<<${end}\n${issue.body}\n${end}\n`;
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {number} the exit code
 */
export function main(argv, env = process.env) {
  const [metadataFile, root = "."] = argv;
  if (!metadataFile || argv.length > 2) {
    console.error("usage: check-keycloak-patches <maven-metadata.xml> [repository root]");
    return 2;
  }
  try {
    const results = comparePins(readPins(root), parseReleases(readFileSync(metadataFile, "utf8")));
    for (const r of results) {
      console.error(`${r.minor}: pinned ${r.pinned}, ${r.behind ? `behind the latest patch ${r.latest}` : "the latest patch"}`);
    }
    const server = env.GITHUB_SERVER_URL;
    const repository = env.GITHUB_REPOSITORY;
    const checklistUrl = server && repository ? `${server}/${repository}/blob/main/${CHECKLIST}` : CHECKLIST;
    process.stdout.write(outputLines(issueFor(results, { checklistUrl })));
    return 0;
  } catch (error) {
    console.error(error.message);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(main(process.argv.slice(2)));
