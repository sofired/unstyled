import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

// scripts/check-markdown-links.mjs checks the relative links and heading
// anchors of a Markdown tree. Each case builds a small tree in a temporary
// directory and runs the script on it: a tree whose links all resolve passes,
// and each kind of broken link fails with its own message.
const root = fileURLToPath(new URL("../../", import.meta.url));
const script = join(root, "e2e/scripts/check-markdown-links.mjs");

const work = mkdtempSync(join(tmpdir(), "markdown-links-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const tree = join(work, "tree");

function check(dir: string) {
  const result = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
  return { status: result.status, output: result.stdout + result.stderr };
}

/** Write files (relative path to content) under the tree; a trailing "/" makes a directory. */
function put(files: Record<string, string | Buffer>, base = tree) {
  for (const [name, content] of Object.entries(files)) {
    const path = join(base, name);
    if (name.endsWith("/")) {
      mkdirSync(path, { recursive: true });
      continue;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

/** The tree every case starts from: a guide with a repeated heading, and a text file. */
beforeEach(() => {
  rmSync(tree, { recursive: true, force: true });
  put({
    "docs/guide.md": "# Guide\n\n## Set up `the` thing\n\n## Repeat\n\n## Repeat\n\n```\n# Not a heading\n```\n",
    "docs/file.txt": "x\n",
  });
});

function expectPass(output: { status: number | null; output: string }, text = "0 broken") {
  expect(output.output).toContain(text);
  expect(output.status).toBe(0);
}

function expectFail(output: { status: number | null; output: string }, text: string) {
  expect(output.output).toContain(text);
  expect(output.status).toBe(1);
}

describe("check-markdown-links", () => {
  it("passes a tree whose links all resolve", () => {
    put({
      "README.md": [
        "[file](docs/guide.md) [dir](docs/) [text](docs/file.txt) [here](#top)",
        "[heading](docs/guide.md#set-up-the-thing) [second](docs/guide.md#repeat-1)",
        "[ext](https://example.com/nope.md#nope) [mail](mailto:a@b.c)",
        "[ref]: docs/guide.md#guide",
        "`[code](missing.md)`",
        "",
        "```",
        "[fenced](missing.md)",
        "```",
        "",
        "# Top",
        "",
      ].join("\n"),
    });
    expectPass(check(tree));
  });

  it("fails a link to a missing file", () => {
    put({ "README.md": "[gone](docs/missing.md)\n" });
    expectFail(check(tree), "README.md:1: missing file: docs/missing.md");
  });

  it("fails a link to a missing heading", () => {
    put({ "README.md": "[gone](docs/guide.md#no-such-heading)\n" });
    expectFail(check(tree), "README.md:1: no such heading: docs/guide.md#no-such-heading");
  });

  it("fails a missing heading in the same file", () => {
    put({ "docs/other.md": "[gone](#nowhere)\n" });
    expectFail(check(tree), "docs/other.md:1: no such heading: #nowhere");
  });

  it("does not take a heading inside a code fence as an anchor", () => {
    put({ "README.md": "[gone](docs/guide.md#not-a-heading)\n" });
    expectFail(check(tree), "no such heading");
  });

  it("numbers a repeated heading only as often as it repeats", () => {
    put({ "README.md": "[gone](docs/guide.md#repeat-2)\n" });
    expectFail(check(tree), "no such heading");
  });

  it("fails a reference definition whose target is missing", () => {
    put({ "README.md": "[gone]: docs/missing.md\n" });
    expectFail(check(tree), "missing file");
  });

  describe("links that leave the tree", () => {
    // A file that exists outside the tree, so the escape check is what fails.
    beforeEach(() => put({ "outside.md": "# Outside\n" }, work));

    it("fails a relative link out of the tree", () => {
      put({ "README.md": "[up](../outside.md)\n" });
      expectFail(check(tree), "README.md:1: missing file: ../outside.md");
    });

    it("fails an absolute link out of the tree", () => {
      put({ "README.md": "[up](/../outside.md)\n" });
      expectFail(check(tree), "missing file: /../outside.md");
    });
  });

  it("resolves an absolute link from the tree root", () => {
    put({ "README.md": "[abs](/docs/guide.md)\n" });
    expectPass(check(tree));
  });

  it("checks every link on a line and every image", () => {
    put({ "README.md": "[two](docs/guide.md) [gone](docs/missing.md)\n![img](docs/missing.png)\n" });
    expectFail(check(tree), "2 broken");
  });

  it("does not take a line that is not a heading as an anchor", () => {
    put({ "README.md": "#nospace\n####### seven\n[a](#nospace) [b](#seven)\n" });
    expectFail(check(tree), "2 broken");
  });

  describe("heading slugs", () => {
    const slugs = [
      "# What's New?",
      "## A & B",
      "## Tag <kbd>Ctrl</kbd> key",
      "## With [link](x.md) inside",
      "## Closed ##",
      "## Café",
      "## Cafe\u0301 au lait",
      "## नमस्ते",
      "## snake_case",
      "## 🚀 Rocket",
      "## Use `<T>` generics",
      "## **Bold** and `code`",
      "## Repeat",
      "## Repeat",
      "## Repeat",
      "",
    ].join("\n");

    it("follow GitHub's rules", () => {
      put({
        "docs/x.md": "x\n",
        "docs/slugs.md": slugs,
        "README.md": [
          "[a](docs/slugs.md#whats-new) [b](docs/slugs.md#a--b)",
          "[c](docs/slugs.md#tag-ctrl-key) [d](docs/slugs.md#with-link-inside)",
          "[e](docs/slugs.md#closed) [f](docs/slugs.md#café) [g](docs/slugs.md#caf%C3%A9)",
          "[o](docs/slugs.md#cafe\u0301-au-lait) [p](docs/slugs.md#नमस्ते) [q](docs/slugs.md#snake_case)",
          "[h](docs/slugs.md#-rocket) [i](docs/slugs.md#use-t-generics)",
          "[j](docs/slugs.md#bold-and-code) [k](docs/slugs.md#WHATS-NEW)",
          "[l](docs/slugs.md#repeat) [m](docs/slugs.md#repeat-1) [n](docs/slugs.md#repeat-2)",
          "",
        ].join("\n"),
      });
      expectPass(check(tree));
    });

    it.each(["whats-new?", "a-b", "closed-", "repeat-3", "use--generics", "rocket"])(
      "do not make %s an anchor",
      (bad) => {
        put({
          "docs/slugs.md":
            "# What's New?\n# A & B\n## Closed ##\n## Repeat\n## Repeat\n## Repeat\n## Use `<T>` generics\n## 🚀 Rocket\n",
          "README.md": `[x](docs/slugs.md#${bad})\n`,
        });
        expectFail(check(tree), "no such heading");
      },
    );
  });

  it("parses link targets like GitHub does", () => {
    put({
      "sp ace.md": "x\n",
      "docs/f(1).md": "x\n",
      "..foo.md": "x\n",
      "docs/a.md": "[g](guide.md) [r](../README.md#top)\n",
      "README.md": [
        "# Top",
        "[q](docs/guide.md?x=1#guide) [sp](sp%20ace.md) [angle](<sp ace.md>)",
        "[host](//example.invalid/missing.md) [txt](docs/file.txt#frag) [dir](docs/#frag)",
        "[paren](docs/f(1).md) [angle2](<docs/guide.md>) [dots](..foo.md)",
        "",
      ].join("\n"),
    });
    expectPass(check(tree));
  });

  it("resolves a link relative to its own file", () => {
    put({ "README.md": "[g](guide.md)\n", "docs/a.md": "[g](guide.md)\n" });
    expectFail(check(tree), "README.md:1: missing file: guide.md");
  });

  it("reports an unreadable file instead of crashing", () => {
    put({ "docs/bad.md": Buffer.from([0xff, 0xfe, 0x20, 0x6e, 0x6f, 0x74, 0x0a]), "README.md": "[b](docs/bad.md#x)\n" });
    const result = check(tree);
    expectFail(result, "docs/bad.md: cannot read");
    expect(result.output).not.toContain("at ");
  });

  it("does not close a fence with a line that has an info string", () => {
    put({ "README.md": "```\n```bash\n[x](missing.md)\n```\n" });
    expectPass(check(tree));
  });

  it("reads a link target with parentheses whole", () => {
    put({ "README.md": "[m](docs/f(1).md)\n" });
    expectFail(check(tree), "missing file: docs/f(1).md");
  });

  it("does not let a query string hide a missing heading", () => {
    put({ "README.md": "[gone](docs/guide.md?x=1#nope)\n" });
    expectFail(check(tree), "no such heading");
  });

  it("resolves an absolute link from a subdirectory against the tree root", () => {
    put({ "docs/a.md": "[x](/docs/guide.md)\n" });
    expectPass(check(tree));
  });

  it("reports malformed percent escapes as broken links, not a crash", () => {
    put({ "README.md": "[a](%zz.md) [b](%E0%A4%A.md) [c](%C3.md) [d](%.md) [e](#%zz)\n" });
    const result = check(tree);
    expectFail(result, "README.md:1: missing file: %zz.md");
    expect(result.output).toContain("README.md:1: no such heading: #%zz");
    expect(result.output).toContain("5 broken");
    expect(result.output).not.toMatch(/\n\s+at /);
  });

  it("numbers line numbers and repeated headings the same in a CRLF file", () => {
    put({
      "docs/crlf.md": "# Title\r\n```\r\n# Hidden\r\n```\r\n## Dup\r\n## Dup\r\n[a](#dup-1) [b](#dup-2) [c](#after)\r\n## After\r\n",
      "README.md": "[ok](docs/crlf.md#dup-1)\n",
    });
    expectFail(check(tree), "docs/crlf.md:7: no such heading: #dup-2");
    expect(check(tree).output).toContain("1 broken");
  });

  it("reads a heading after a byte order mark", () => {
    put({
      "docs/bom.md": "\ufeff# Title\n[a](#title)\n",
      "README.md": "[ok](docs/bom.md#title)\n",
    });
    expectPass(check(tree));
  });

  it("does not take a footnote definition as a link", () => {
    put({ "README.md": "Text[^1]\n\n[^1]: See docs\n" });
    expectPass(check(tree), "0 relative links");
  });

  it("does not open a backtick fence whose info string holds a backtick", () => {
    put({ "README.md": "``` a`b\n[x](missing.md)\n" });
    expectFail(check(tree), "missing file: missing.md");
  });

  it("checks the repository root when run without an argument, as npm does", () => {
    // Compared with an explicit run on the root, so a broken link elsewhere in
    // the docs fails the CI check, not this test.
    const run = (args: string[]) =>
      spawnSync(process.execPath, [script, ...args], { cwd: join(root, "e2e"), encoding: "utf8" });
    const implicit = run([]);
    const explicit = run([root]);
    expect(implicit.stdout).toMatch(/\d+ Markdown files/);
    expect(implicit.stdout).toBe(explicit.stdout);
    expect(implicit.status).toBe(explicit.status);
  });

  describe("fences and code", () => {
    it("does not check links inside four-backtick and tilde fences", () => {
      put({
        "README.md": [
          "````",
          "```",
          "[a](missing.md)",
          "```",
          "[b](missing.md)",
          "````",
          "",
          "~~~",
          "[c](missing.md)",
          "~~~",
          "",
          "    # Indented",
          "",
        ].join("\n"),
      });
      expectPass(check(tree));
    });

    it("closes a fence only with its own character", () => {
      put({ "README.md": "```\n~~~\n```\n[a](missing.md)\n" });
      expectFail(check(tree), "missing file: missing.md");
    });

    it("does not open a fence with a marker indented four spaces", () => {
      put({ "README.md": "    ```\n[a](missing.md)\n" });
      expectFail(check(tree), "missing file: missing.md");
    });

    it("opens a fence with a marker indented up to three spaces", () => {
      put({ "README.md": "   ```\n[a](missing.md)\n   ```\n" });
      expectPass(check(tree));
    });
  });

  it("checks a fragment only into a file named .md", () => {
    put({ "sub.md/": "", "docs/readmd": "x\n", "README.md": "[d](sub.md#frag) [e](docs/readmd#frag)\n" });
    expectPass(check(tree));
  });

  describe("which files are scanned", () => {
    it("leaves out Markdown under node_modules", () => {
      put({ "node_modules/pkg/x.md": "[gone](missing.md)\n", "README.md": "[ok](docs/guide.md)\n" });
      expectPass(check(tree), "2 Markdown files");
    });

    describe("in a git checkout", () => {
      const repo = join(work, "repo");
      const git = (...args: string[]) =>
        spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", repo, ...args], {
          encoding: "utf8",
        });

      beforeEach(() => {
        rmSync(repo, { recursive: true, force: true });
        put({ "README.md": "[ok](other.md)\n", "other.md": "x\n", "untracked.md": "[gone](missing.md)\n" }, repo);
        expect(git("init", "-q").status).toBe(0);
        expect(git("add", "README.md", "other.md").status).toBe(0);
      });

      it("scans only the Markdown git tracks", () => {
        expectPass(check(repo), "2 Markdown files");
      });

      it("reports a tracked file deleted from disk as unreadable", () => {
        unlinkSync(join(repo, "other.md"));
        expectFail(check(repo), "other.md: cannot read");
      });

      it("fails a tracked file with a broken link", () => {
        expect(git("add", "untracked.md").status).toBe(0);
        expectFail(check(repo), "untracked.md:1: missing file");
      });
    });
  });

  it("fails a root without Markdown files", () => {
    mkdirSync(join(work, "empty"), { recursive: true });
    expectFail(check(join(work, "empty")), "no Markdown files found");
  });

  it("fails a root that does not exist", () => {
    expectFail(check(join(work, "nonexistent")), "no Markdown files found");
  });
});
