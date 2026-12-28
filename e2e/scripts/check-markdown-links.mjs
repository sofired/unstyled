// Check that every relative link in the repository's Markdown resolves:
// `npm run check:markdown-links`. It needs neither Keycloak nor the e2e stack.
//
//   check-markdown-links [ROOT]
//
// ROOT is the directory to check (default: the repository root). It scans the
// Markdown files git tracks there, or every *.md file, leaving out .git and
// node_modules, when ROOT is not a git checkout. For each inline link
// [text](target) and reference definition [ref]: target it checks that
//
//   - the target file or directory exists, and
//   - a #fragment into a Markdown file names a heading in it, slugified the
//     way GitHub does (lowercase, punctuation dropped, spaces to hyphens, a
//     repeated heading numbered -1, -2, ...).
//
// Out of scope: external links (http://, https://, mailto: and any other
// scheme), and fragments into files that are not Markdown. Fenced code blocks
// and inline code are not scanned. Not supported: setext headings (a line
// underlined with === or ---), _underscore_ emphasis in a heading (its
// underscores stay in the slug), HTML anchors (<a name="x"> and id="x"), and
// indented code blocks (their links are checked and their # lines count as
// headings). Link targets may hold one level of balanced parentheses, as in
// [m](docs/f(1).md). It exits 1 when any link is broken or when ROOT holds no
// Markdown files, 0 otherwise.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

// A backtick fence's info string holds no backtick.
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
// A closing fence is the fence characters alone, with nothing after them.
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const HEADING = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/s;
const INLINE_LINK = /\]\(\s*(<[^>]*>|(?:[^()\s]|\([^()\s]*\))*)/g;
const REF_DEF = /^ {0,3}\[(?!\^)[^\]]+\]:\s*(<[^>]*>|\S+)/;
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const CODE_SPAN = /(`+).*?\1/gs;
const CODE_OR_TAG = /(`+)(.*?)\1|<[^>]+>/gs;
const MD_LINK_IN_HEADING = /\[([^\]]*)\]\([^)]*\)/g;

// A leading byte order mark is dropped, so a first-line heading is still one.
const decoder = new TextDecoder("utf-8", { fatal: true });

/** Percent-decodes as a browser does, leaving a malformed escape as it is. */
function unquote(text) {
  return text.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) =>
    Buffer.from(run.replaceAll("%", ""), "hex").toString("utf8"),
  );
}

function trackedMarkdown(root) {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--", "*.md"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.split("\0").filter(Boolean).sort();
  } catch {
    const found = [];
    const walk = (dir) => {
      let entries;
      try {
        entries = readdirSync(join(root, dir), { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const relative = dir ? `${dir}/${entry.name}` : entry.name;
        const isDirectory = entry.isDirectory();
        if (entry.isSymbolicLink()) {
          try {
            // A symlink to a directory is listed but not entered.
            if (statSync(join(root, relative)).isDirectory()) continue;
          } catch {
            // A dangling link is a file as far as the name goes.
          }
        }
        if (isDirectory) {
          if (entry.name !== ".git" && entry.name !== "node_modules") walk(relative);
        } else if (entry.name.endsWith(".md")) {
          found.push(relative);
        }
      }
    };
    walk("");
    return found.sort();
  }
}

/** Reads a file as UTF-8 and returns [line number, line] for every line that is not in a fenced block. */
function linesOutsideFences(path) {
  const text = decoder.decode(readFileSync(path));
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.at(-1) === "") lines.pop();
  const kept = [];
  let fence = null;
  lines.forEach((line, index) => {
    const marker = FENCE.exec(line);
    if (fence) {
      const closer = FENCE_CLOSE.exec(line);
      if (closer && closer[1][0] === fence[0] && closer[1].length >= fence.length) fence = null;
      return;
    }
    if (marker) {
      fence = marker[1];
      return;
    }
    kept.push([index + 1, line]);
  });
  return kept;
}

function slug(heading) {
  let text = heading.replace(MD_LINK_IN_HEADING, "$1").trim().toLowerCase();
  // An HTML tag is dropped; the text of a code span, <T> included, is kept.
  text = text.replace(CODE_OR_TAG, (_, ticks, code) => (ticks ? code : ""));
  return text.replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "").replaceAll(" ", "-");
}

function anchors(path) {
  const seen = new Map();
  const found = new Set();
  for (const [, line] of linesOutsideFences(path)) {
    const match = HEADING.exec(line);
    if (!match) continue;
    const base = slug(match[1]);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    found.add(count === 0 ? base : `${base}-${count}`);
  }
  return found;
}

/** Returns [line number, link target] for every link in a Markdown file. */
function targets(path) {
  const found = [];
  for (const [number, original] of linesOutsideFences(path)) {
    const line = original.replace(CODE_SPAN, "");
    const onLine = [...line.matchAll(INLINE_LINK)].map((m) => m[1]);
    const ref = REF_DEF.exec(line);
    if (ref) onLine.push(ref[1]);
    for (const target of onLine) found.push([number, target.replace(/^[<>]+|[<>]+$/g, "")]);
  }
  return found;
}

function main() {
  const root = process.argv[2] ?? fileURLToPath(new URL("../../", import.meta.url));
  const cache = new Map();
  let broken = 0;
  let checked = 0;
  const files = trackedMarkdown(root);
  if (files.length === 0) {
    console.error(`no Markdown files found under ${root}`);
    return 1;
  }
  for (const source of files) {
    let found;
    try {
      found = targets(join(root, source));
    } catch (error) {
      console.log(`${source}: cannot read: ${error.message}`);
      broken += 1;
      continue;
    }
    for (const [number, target] of found) {
      if (!target || SCHEME.test(target) || target.startsWith("//")) continue;
      checked += 1;
      const hash = target.indexOf("#");
      const rawPath = hash < 0 ? target : target.slice(0, hash);
      const fragment = hash < 0 ? "" : target.slice(hash + 1);
      const path = unquote(rawPath.split("?")[0]);
      let resolved = path ? posix.normalize(posix.join(posix.dirname(source), path)) : source;
      if (path.startsWith("/")) resolved = posix.normalize(path.replace(/^\/+/, ""));
      const full = join(root, resolved);
      if (resolved.split("/")[0] === ".." || !existsSync(full)) {
        console.log(`${source}:${number}: missing file: ${target}`);
        broken += 1;
      } else if (fragment && resolved.endsWith(".md") && statSync(full).isFile()) {
        if (!cache.has(resolved)) {
          try {
            cache.set(resolved, anchors(full));
          } catch (error) {
            console.log(`${resolved}: cannot read: ${error.message}`);
            cache.set(resolved, null);
            broken += 1;
          }
        }
        const known = cache.get(resolved);
        if (known === null) continue;
        if (!known.has(unquote(fragment).toLowerCase())) {
          console.log(`${source}:${number}: no such heading: ${target}`);
          broken += 1;
        }
      }
    }
  }
  console.log(`${files.length} Markdown files, ${checked} relative links, ${broken} broken`);
  return broken ? 1 : 0;
}

process.exitCode = main();
