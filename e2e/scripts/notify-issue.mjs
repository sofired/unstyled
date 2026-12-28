// Open one issue for a recurring alert, or comment on it when it is already
// open. The alert is keyed by its label and its exact title: a run finds the
// open issue with both and comments on it, so a failure that lasts for weeks
// stays one issue. The label is created when the repository lacks it. Nothing
// closes the issue.
//
//   notify-issue <title> <label> <body file>
//
// Needs the GitHub CLI, authenticated (GH_TOKEN) with `issues: write`, and the
// repository in GH_REPO or the current checkout.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Run `gh` with the arguments and return its standard output. */
export function ghRunner(args) {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

/**
 * @param {{ title: string, label: string, bodyFile: string, gh?: (args: string[]) => string }} options
 * @returns {{ action: "created" | "commented", number?: number }}
 */
export function notify({ title, label, bodyFile, gh = ghRunner }) {
  const labels = JSON.parse(gh(["label", "list", "--limit", "1000", "--json", "name"]));
  if (!labels.some((l) => l.name === label)) {
    gh(["label", "create", label, "--color", "5319e7", "--description", "Opened by a scheduled workflow"]);
  }
  const open = JSON.parse(gh(["issue", "list", "--state", "open", "--label", label, "--limit", "100", "--json", "number,title"]));
  const existing = open.find((issue) => issue.title === title);
  if (existing) {
    gh(["issue", "comment", String(existing.number), "--body-file", bodyFile]);
    return { action: "commented", number: existing.number };
  }
  gh(["issue", "create", "--title", title, "--label", label, "--body-file", bodyFile]);
  return { action: "created" };
}

const USAGE = "usage: notify-issue <title> <label> <non-empty body file>";

/**
 * @param {string[]} argv
 * @param {(args: string[]) => string} [gh]
 * @returns {number} the exit code: 0, 1 when GitHub refuses, 2 for bad input
 */
export function main(argv, gh = ghRunner) {
  const [title, label, bodyFile] = argv;
  if (argv.length !== 3 || !title || !label || !bodyFile) {
    console.error(USAGE);
    return 2;
  }
  let body;
  try {
    body = readFileSync(bodyFile, "utf8");
  } catch (error) {
    console.error(`cannot read the body file ${bodyFile}: ${error.message}`);
    return 2;
  }
  if (body.trim() === "") {
    console.error(USAGE);
    return 2;
  }
  try {
    const result = notify({ title, label, bodyFile, gh });
    console.log(result.action === "commented" ? `Commented on issue #${result.number}` : "Created the issue");
    return 0;
  } catch (error) {
    console.error(`could not open or update the issue: ${error.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(main(process.argv.slice(2)));
