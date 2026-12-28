import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CHECKLIST, TITLE, comparePins, issueFor, outputLines, parseReleases, readPins } from "./check-keycloak-patches.mjs";
import { notify } from "./notify-issue.mjs";

// scripts/check-keycloak-patches.mjs tells the weekly patch check whether each
// provider module's Keycloak pin is its minor's latest patch, and writes the
// alert issue that scripts/notify-issue.mjs opens or comments on.
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const script = join(repoRoot, "e2e/scripts/check-keycloak-patches.mjs");

function metadata(versions: string[]) {
  const lines = versions.map((v) => `      <version>${v}</version>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<metadata>\n  <versioning>\n    <versions>\n${lines}\n    </versions>\n  </versioning>\n</metadata>\n`;
}

/** A repository root with one provider module per pin, and the release list beside it. */
function fixture(pins: Record<string, string>, releases: string[]) {
  const root = mkdtempSync(join(tmpdir(), "keycloak-patches-"));
  for (const [minor, pinned] of Object.entries(pins)) {
    const dir = join(root, "keycloak", "providers", `unstyled-keycloak-${minor}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "build.gradle.kts"),
      `plugins {\n    id("unstyled.keycloak-provider")\n}\n\nkeycloakProvider {\n    keycloakVersion = "${pinned}"\n    compat = "${minor}"\n}\n`,
    );
  }
  mkdirSync(join(root, "keycloak", "providers", "login-json"), { recursive: true });
  const releaseList = join(root, "maven-metadata.xml");
  writeFileSync(releaseList, metadata(releases));
  return { root, releaseList };
}

const RELEASES = ["26.5.7", "26.6.0", "26.6.3", "26.6.4", "26.7.5", "26.8.0", "26.8.2", "26.9.0-rc1", "27.0.0"];
const CURRENT = { "26.6": "26.6.4", "26.7": "26.7.5", "26.8": "26.8.2" };

describe("readPins", () => {
  it("reads every unstyled-keycloak-* module's keycloakVersion, oldest first, and skips other modules", () => {
    const { root } = fixture({ "26.8": "26.8.2", "26.6": "26.6.4", "26.10": "26.10.1" }, []);
    expect(readPins(root)).toEqual([
      { minor: "26.6", pinned: "26.6.4", file: "keycloak/providers/unstyled-keycloak-26.6/build.gradle.kts" },
      { minor: "26.8", pinned: "26.8.2", file: "keycloak/providers/unstyled-keycloak-26.8/build.gradle.kts" },
      { minor: "26.10", pinned: "26.10.1", file: "keycloak/providers/unstyled-keycloak-26.10/build.gradle.kts" },
    ]);
  });

  it("reads this repository's modules, each pinned within its own minor", () => {
    const pins = readPins(repoRoot);
    expect(pins.length).toBeGreaterThan(0);
    for (const pin of pins) expect(pin.pinned.startsWith(`${pin.minor}.`)).toBe(true);
  });

  it("rejects a pin outside its module's minor, or one that is not MAJOR.MINOR.PATCH", () => {
    expect(() => readPins(fixture({ "26.6": "26.7.5" }, []).root)).toThrow(/not a release of its module's minor 26.6/);
    expect(() => readPins(fixture({ "26.6": "26.6" }, []).root)).toThrow(/not a MAJOR.MINOR.PATCH/);
  });

  it("rejects a tree with no provider modules", () => {
    const root = mkdtempSync(join(tmpdir(), "keycloak-patches-"));
    mkdirSync(join(root, "keycloak", "providers", "login-json"), { recursive: true });
    expect(() => readPins(root)).toThrow(/no unstyled-keycloak-\* modules/);
  });

  it("ignores a commented-out keycloakVersion line", () => {
    const { root } = fixture({ "26.8": "26.8.2" }, []);
    const file = join(root, "keycloak/providers/unstyled-keycloak-26.8/build.gradle.kts");
    writeFileSync(file, `keycloakProvider {\n    // keycloakVersion = "26.8.1"\n    keycloakVersion = "26.8.2"\n    compat = "26.8"\n}\n`);
    expect(readPins(root)).toEqual([{ minor: "26.8", pinned: "26.8.2", file: "keycloak/providers/unstyled-keycloak-26.8/build.gradle.kts" }]);
  });
});

describe("parseReleases", () => {
  it("keeps plain MAJOR.MINOR.PATCH releases only", () => {
    const xml = metadata(["1.0-alpha-1", "26.6.4", "26.9.0-rc1", "999.0.0-SNAPSHOT", "26.8.2", "26.9"]);
    expect(parseReleases(xml)).toEqual(["26.6.4", "26.8.2"]);
  });
});

describe("comparePins", () => {
  const pin = (minor: string, pinned: string) => ({ minor, pinned, file: `keycloak/providers/unstyled-keycloak-${minor}/build.gradle.kts` });

  it("marks a pin behind its minor's newest patch, comparing numerically", () => {
    const [result] = comparePins([pin("26.6", "26.6.9")], ["26.6.9", "26.6.10", "26.7.0", "26.60.0"]);
    expect(result).toMatchObject({ minor: "26.6", pinned: "26.6.9", latest: "26.6.10", behind: true });
  });

  it("calls a pin at its minor's newest patch current, whatever newer minors exist", () => {
    const [result] = comparePins([pin("26.6", "26.6.4")], RELEASES);
    expect(result).toMatchObject({ latest: "26.6.4", behind: false });
  });

  it("calls a pin newer than every listed patch current", () => {
    expect(comparePins([pin("26.6", "26.6.5")], RELEASES)[0]).toMatchObject({ behind: false, latest: "26.6.5" });
  });

  it("rejects a release list with no release of a pinned minor", () => {
    expect(() => comparePins([pin("26.7", "26.7.5")], ["26.6.4", "26.8.2"])).toThrow(/no 26.7 release/);
  });
});

describe("issueFor", () => {
  it("returns no issue when every pin is current", () => {
    expect(issueFor([{ minor: "26.6", pinned: "26.6.4", latest: "26.6.4", file: "f", behind: false }])).toBeNull();
  });

  it("gives the same title whichever pins are behind", () => {
    const a = issueFor([{ minor: "26.6", pinned: "26.6.3", latest: "26.6.4", file: "f", behind: true }]);
    const b = issueFor([{ minor: "26.8", pinned: "26.8.0", latest: "26.8.5", file: "g", behind: true }]);
    expect(a?.body).not.toBe(b?.body);
    expect(a?.title).toBe(b?.title);
  });

  it("names each minor that is behind, its pinned patch, the new patch and the checklist, with a fixed title", () => {
    const issue = issueFor(
      [
        { minor: "26.6", pinned: "26.6.3", latest: "26.6.4", file: "keycloak/providers/unstyled-keycloak-26.6/build.gradle.kts", behind: true },
        { minor: "26.7", pinned: "26.7.5", latest: "26.7.5", file: "keycloak/providers/unstyled-keycloak-26.7/build.gradle.kts", behind: false },
        { minor: "26.8", pinned: "26.8.0", latest: "26.8.2", file: "keycloak/providers/unstyled-keycloak-26.8/build.gradle.kts", behind: true },
      ],
      { checklistUrl: "https://github.com/o/r/blob/main/docs/keycloak-upgrade-checklist.md" },
    );
    expect(issue?.title).toBe(TITLE);
    expect(issue?.body).toContain("| 26.6 | 26.6.3 | 26.6.4 | `keycloak/providers/unstyled-keycloak-26.6/build.gradle.kts` |");
    expect(issue?.body).toContain("| 26.8 | 26.8.0 | 26.8.2 |");
    expect(issue?.body).not.toContain("| 26.7 |");
    expect(issue?.body).toContain(`[${CHECKLIST}](https://github.com/o/r/blob/main/docs/keycloak-upgrade-checklist.md)`);
  });
});

describe("outputLines", () => {
  it("writes behind=false alone when there is no issue", () => {
    expect(outputLines(null)).toBe("behind=false\n");
  });

  it("writes the title and a delimited multi-line body", () => {
    expect(outputLines({ title: "T", body: "a\nb" }, () => "EOF_x")).toBe("behind=true\ntitle=T\nbody<<EOF_x\na\nb\nEOF_x\n");
  });

  it("refuses a body that contains the delimiter line", () => {
    expect(() => outputLines({ title: "T", body: "a\nEOF_x\nb" }, () => "EOF_x")).toThrow(/delimiter/);
  });
});

/** Parse $GITHUB_OUTPUT lines, including name<<DELIM blocks, the way the runner does. */
function parseOutput(text: string) {
  const out: Record<string, string> = {};
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const heredoc = /^([^=<]+)<<(.+)$/.exec(lines[i]);
    if (heredoc) {
      const end = lines.indexOf(heredoc[2], i + 1);
      out[heredoc[1]] = lines.slice(i + 1, end).join("\n");
      i = end;
    } else if (lines[i].includes("=")) {
      const at = lines[i].indexOf("=");
      out[lines[i].slice(0, at)] = lines[i].slice(at + 1);
    }
  }
  return out;
}

describe("the command line", () => {
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });

  it("prints behind=false and nothing else when every pin is current", () => {
    const { root, releaseList } = fixture(CURRENT, RELEASES);
    const result = run([releaseList, root]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("behind=false\n");
    expect(result.stderr).toContain("26.6: pinned 26.6.4, the latest patch");
  });

  it("prints the issue, linking the checklist on the repository's main branch", () => {
    const { root, releaseList } = fixture({ ...CURRENT, "26.6": "26.6.3" }, RELEASES);
    const result = run([releaseList, root], { GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "sofired/unstyled" });
    expect(result.status).toBe(0);
    const out = parseOutput(result.stdout);
    expect(out.behind).toBe("true");
    expect(out.title).toBe(TITLE);
    expect(out.body).toContain("| 26.6 | 26.6.3 | 26.6.4 |");
    expect(out.body).toContain("(https://github.com/sofired/unstyled/blob/main/docs/keycloak-upgrade-checklist.md)");
    expect(result.stderr).toContain("26.6: pinned 26.6.3, behind the latest patch 26.6.4");
  });

  it("exits 2 on a missing argument, an unreadable release list or a bad pin", () => {
    const { root, releaseList } = fixture({ "26.6": "26.7.0" }, RELEASES);
    expect(run([]).status).toBe(2);
    expect(run([join(root, "missing.xml"), root]).status).toBe(2);
    expect(run([releaseList, root]).status).toBe(2);
  });

  it("exits 2 with nothing on standard output for a build file with no keycloakVersion, or a module with no build file", () => {
    const noPin = fixture(CURRENT, RELEASES);
    writeFileSync(join(noPin.root, "keycloak/providers/unstyled-keycloak-26.7/build.gradle.kts"), 'plugins {\n    id("unstyled.keycloak-provider")\n}\n');
    const result = run([noPin.releaseList, noPin.root]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("sets no keycloakVersion");

    const noFile = fixture(CURRENT, RELEASES);
    mkdirSync(join(noFile.root, "keycloak/providers/unstyled-keycloak-26.9"));
    const missing = run([noFile.releaseList, noFile.root]);
    expect(missing.status).toBe(2);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain("ENOENT");
  });
});

// The issue's acceptance test, run on the logic: the workflow passes `title`
// and `body` to notify-issue.mjs only when `behind` is true.
describe("with the notifier", () => {
  const LABEL = "keycloak-patch";
  const run = (releaseList: string, root: string) => spawnSync(process.execPath, [script, releaseList, root], { encoding: "utf8" }).stdout;

  function fakeGitHub() {
    const issues: { number: number; title: string; comments: number }[] = [];
    const labels: string[] = [];
    const gh = (args: string[]) => {
      const [group, verb] = args;
      if (group === "label" && verb === "list") return JSON.stringify(labels.map((name) => ({ name })));
      if (group === "label" && verb === "create") labels.push(args[2]);
      if (group === "issue" && verb === "list") return JSON.stringify(issues.map(({ number, title }) => ({ number, title })));
      if (group === "issue" && verb === "create") issues.push({ number: issues.length + 1, title: args[args.indexOf("--title") + 1], comments: 0 });
      if (group === "issue" && verb === "comment") issues.find((i) => i.number === Number(args[2]))!.comments++;
      return "";
    };
    return { gh, issues };
  }

  function weeklyRun(pins: Record<string, string>, github: ReturnType<typeof fakeGitHub>, releases = RELEASES) {
    const { root, releaseList } = fixture(pins, releases);
    const out = parseOutput(run(releaseList, root));
    if (out.behind !== "true") return;
    const bodyFile = join(root, "issue-body.md");
    writeFileSync(bodyFile, `${out.body}\n`);
    notify({ title: out.title, label: LABEL, bodyFile, gh: github.gh });
  }

  it("opens one issue for a pin one patch behind, and comments on it on the next run, when more is behind", () => {
    const github = fakeGitHub();
    const behind = { ...CURRENT, "26.8": "26.8.1" };
    weeklyRun(behind, github);
    expect(github.issues).toEqual([{ number: 1, title: TITLE, comments: 0 }]);
    // A week later Keycloak has shipped 26.7.6 as well: two minors are behind.
    weeklyRun(behind, github, [...RELEASES, "26.7.6"]);
    expect(github.issues).toEqual([{ number: 1, title: TITLE, comments: 1 }]);
  });

  it("opens nothing when every pin is current", () => {
    const github = fakeGitHub();
    weeklyRun(CURRENT, github);
    expect(github.issues).toEqual([]);
  });
});
