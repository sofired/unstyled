import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// scripts/coverage-summary.mjs turns the provider modules' JaCoCo XML reports
// into the Markdown of the CI job summary. Most cases write reports in
// JaCoCo's layout to a temporary directory; one reads a trimmed real report
// from fixtures/.
const root = fileURLToPath(new URL("../../", import.meta.url));
const script = join(root, "e2e/scripts/coverage-summary.mjs");
const realReport = join(root, "e2e/scripts/fixtures/jacoco-unstyled-keycloak-26.8.xml");
const REPORT = "build/reports/jacoco/test/jacocoTestReport.xml";

const dir = mkdtempSync(join(tmpdir(), "coverage-summary-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Covered and missed lines, and optionally covered and missed branches. */
type Counts = { line: [number, number]; branch?: [number, number] };

function counter(type: string, covered: number, missed: number): string {
  return `<counter type="${type}" missed="${missed}" covered="${covered}"/>`;
}

function counters({ line, branch }: Counts): string {
  return (
    counter("INSTRUCTION", line[0] * 3, line[1] * 3) +
    (branch ? counter("BRANCH", branch[0], branch[1]) : "") +
    counter("LINE", line[0], line[1]) +
    counter("COMPLEXITY", 2, 1) +
    counter("METHOD", 2, 1) +
    counter("CLASS", 1, 0)
  );
}

/**
 * A class as JaCoCo writes it: its methods first, each with counters that
 * differ from each other and from the class's, one of them abstract (no LINE
 * counter), then the class's own counters.
 */
function classXml(pkg: string, cls: string, own: Counts): string {
  return (
    `<class name="${pkg}/${cls}" sourcefilename="${cls.split("$")[0]}.java">` +
    `<method name="&lt;init&gt;" desc="()V" line="3">${counters({ line: [own.line[0] + 100, own.line[1] + 7], branch: [50, 9] })}</method>` +
    `<method name="run" desc="(Ljava/lang/String;)Z" line="9">${counters({ line: [1, 999], branch: [0, 40] })}</method>` +
    `<method name="check" desc="()V">${counter("INSTRUCTION", 0, 0)}${counter("METHOD", 0, 1)}</method>` +
    `${counters(own)}</class>`
  );
}

/**
 * A report in JaCoCo's layout. The classes are spread over two packages, and
 * the packages and the source file carry counters of their own that differ
 * from each other and from the report's.
 */
function report(name: string, classes: Record<string, Counts>, total: Counts): string {
  const entries = Object.entries(classes);
  const half = Math.ceil(entries.length / 2);
  const packages = [
    ["io/sofired/unstyled", entries.slice(0, half), { line: [77, 88], branch: [12, 13] }],
    ["io/sofired/unstyled/compat", entries.slice(half), { line: [66, 55], branch: [21, 31] }],
  ] as const;
  const body = packages
    .map(
      ([pkg, members, pkgCounts]) =>
        `<package name="${pkg}">` +
        members.map(([cls, counts]) => classXml(pkg, cls, counts)).join("") +
        `<sourcefile name="Source.java"><line nr="3" mi="0" ci="3" mb="0" cb="0"/>` +
        `${counters({ line: [11, 22], branch: [33, 44] })}</sourcefile>` +
        `${counters(pkgCounts as Counts)}</package>`,
    )
    .join("");
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "report.dtd">` +
    `<report name="${name}"><sessioninfo id="a-1" start="1" dump="2"/><sessioninfo id="b-2" start="3" dump="4"/>` +
    `${body}${counters(total)}</report>`
  );
}

let runs = 0;
/** Lay out a keycloak/ directory with a report per module (null: a module without one). */
function keycloak(modules: Record<string, string | null>): string {
  const base = join(dir, `run-${runs++}`);
  for (const [module, xml] of Object.entries(modules)) {
    const moduleDir = join(base, "providers", module);
    mkdirSync(join(moduleDir, "build/reports/jacoco/test"), { recursive: true });
    if (xml !== null) writeFileSync(join(moduleDir, REPORT), xml);
  }
  return base;
}

function run(...args: string[]) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The rows of the Lowest line coverage table. */
function classRows(stdout: string): string[] {
  return stdout.split("\n").filter((line) => line.startsWith("| `"));
}

const P = "io.sofired.unstyled";
const M6 = "unstyled-keycloak-26.6";
const M7 = "unstyled-keycloak-26.7";
const M8 = "unstyled-keycloak-26.8";

const classes: Record<string, Counts> = {
  Full: { line: [10, 0], branch: [4, 0] },
  Half: { line: [5, 5], branch: [1, 3] },
  Most: { line: [9, 1] },
  "Half$Inner": { line: [1, 3] },
};
const total: Counts = { line: [25, 9], branch: [5, 3] };

/** One module's summary rows for the given classes. */
function rowsFor(modules: Record<string, Record<string, Counts>>, ...args: string[]): string[] {
  const reports = Object.fromEntries(Object.entries(modules).map(([m, c]) => [m, report(m, c, total)]));
  return classRows(run("--keycloak", keycloak(reports), ...args).stdout);
}

describe("coverage-summary", () => {
  it("writes each module's line and branch coverage from the report's own counters", () => {
    const base = keycloak({
      [M6]: report(M6, classes, total),
      [M7]: report(M7, classes, { line: [30, 0] }),
      "login-json": null,
    });
    const result = run("--keycloak", base);
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(result.stdout).toContain("| Module | Lines | Branches |");
    expect(result.stdout).toContain(`| ${M6} | 73.5% (25/34) | 62.5% (5/8) |`);
    expect(result.stdout).toContain(`| ${M7} | 100.0% (30/30) | n/a |`);
    expect(result.stdout).not.toContain("login-json");
    expect(result.stdout).not.toContain("unavailable");
  });

  it("ranks the classes with missed lines from the class's own counters, lowest first, leaving out covered ones", () => {
    expect(rowsFor({ [M8]: classes })).toEqual([
      `| \`${P}.compat.Half$Inner\` | 25.0% (1/4) | n/a | ${M8} |`,
      `| \`${P}.Half\` | 50.0% (5/10) | 25.0% (1/4) | ${M8} |`,
      `| \`${P}.compat.Most\` | 90.0% (9/10) | n/a | ${M8} |`,
    ]);
  });

  it("reads a trimmed real JaCoCo report", () => {
    const result = run(realReport);
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(result.stdout).toBe(
      [
        "## Provider test coverage",
        "",
        "JaCoCo, from each module's unit tests. Informational: no threshold.",
        "",
        "| Module | Lines | Branches |",
        "| --- | --- | --- |",
        "| unstyled-keycloak-26.8 | 96.5% (2541/2631) | 86.9% (1588/1826) |",
        "",
        "### Lowest line coverage",
        "",
        "| Class | Lines | Branches | Modules |",
        "| --- | --- | --- | --- |",
        "| `io.sofired.unstyled.loginjson.JsonLoginFormsProviderFactory` | 57.1% (4/7) | n/a | unstyled-keycloak-26.8 |",
        "| `io.sofired.unstyled.loginjson.JsonProviderContext` | 93.5% (29/31) | 100.0% (6/6) | unstyled-keycloak-26.8 |",
        "",
      ].join("\n"),
    );
  });

  describe("merging rows across modules", () => {
    it("merges a class with the same counts in every module into one row", () => {
      expect(rowsFor({ [M6]: { Half: classes.Half, Most: { line: [8, 2] } }, [M7]: { Half: classes.Half, Most: classes.Most } })).toEqual([
        `| \`${P}.Half\` | 50.0% (5/10) | 25.0% (1/4) | all |`,
        `| \`${P}.compat.Most\` | 80.0% (8/10) | n/a | ${M6} |`,
        `| \`${P}.compat.Most\` | 90.0% (9/10) | n/a | ${M7} |`,
      ]);
    });

    it("keeps a row per module when only the branches' covered count differs", () => {
      expect(rowsFor({ [M6]: { A: { line: [5, 5], branch: [1, 3] } }, [M7]: { A: { line: [5, 5], branch: [2, 3] } } })).toEqual([
        `| \`${P}.A\` | 50.0% (5/10) | 25.0% (1/4) | ${M6} |`,
        `| \`${P}.A\` | 50.0% (5/10) | 40.0% (2/5) | ${M7} |`,
      ]);
    });

    it("keeps a row per module when only the branches' missed count differs", () => {
      expect(rowsFor({ [M6]: { A: { line: [5, 5], branch: [1, 3] } }, [M7]: { A: { line: [5, 5], branch: [1, 4] } } })).toEqual([
        `| \`${P}.A\` | 50.0% (5/10) | 25.0% (1/4) | ${M6} |`,
        `| \`${P}.A\` | 50.0% (5/10) | 20.0% (1/5) | ${M7} |`,
      ]);
    });

    it("names the modules when two of three match", () => {
      const half = { A: { line: [5, 5] } } satisfies Record<string, Counts>;
      expect(rowsFor({ [M6]: half, [M7]: half, [M8]: { A: { line: [6, 4] } } })).toEqual([
        `| \`${P}.A\` | 50.0% (5/10) | n/a | ${M6}, ${M7} |`,
        `| \`${P}.A\` | 60.0% (6/10) | n/a | ${M8} |`,
      ]);
    });
  });

  describe("ranking ties", () => {
    it("puts the class with more missed lines first when the ratios are equal", () => {
      expect(rowsFor({ [M8]: { Small: { line: [5, 5] }, Large: { line: [10, 10] } } })).toEqual([
        `| \`${P}.compat.Large\` | 50.0% (10/20) | n/a | ${M8} |`,
        `| \`${P}.Small\` | 50.0% (5/10) | n/a | ${M8} |`,
      ]);
    });

    it("orders equal ratios and missed counts by name, ignoring case", () => {
      // A plain `<` would put `Beta` before `alpha`.
      const rows = rowsFor({ [M8]: { Beta: { line: [5, 5] }, alpha: { line: [5, 5] }, Full: classes.Full } });
      expect(rows).toEqual([
        `| \`${P}.alpha\` | 50.0% (5/10) | n/a | ${M8} |`,
        `| \`${P}.Beta\` | 50.0% (5/10) | n/a | ${M8} |`,
      ]);
    });
  });

  describe("--lowest", () => {
    it("lists only as many classes as it asks for", () => {
      expect(rowsFor({ [M8]: classes }, "--lowest", "1")).toEqual([`| \`${P}.compat.Half$Inner\` | 25.0% (1/4) | n/a | ${M8} |`]);
    });

    it("lists every class with missed lines when it asks for more", () => {
      expect(rowsFor({ [M8]: classes }, "--lowest", "50")).toHaveLength(3);
    });

    it("drops the section at 0", () => {
      expect(run("--keycloak", keycloak({ [M8]: report(M8, classes, total) }), "--lowest", "0").stdout).not.toContain(
        "Lowest line coverage",
      );
    });
  });

  it("says so when every class is fully covered", () => {
    const base = keycloak({ [M8]: report(M8, { Full: classes.Full }, { line: [10, 0] }) });
    expect(run("--keycloak", base).stdout).toContain("Every line of every class is covered.");
  });

  it("never rounds a missed line up to 100.0%", () => {
    const result = run("--keycloak", keycloak({ [M8]: report(M8, { A: { line: [9996, 4] } }, { line: [9996, 4], branch: [19999, 1] }) }));
    expect(result.stdout).toContain(`| ${M8} | 99.9% (9996/10000) | 99.9% (19999/20000) |`);
    expect(classRows(result.stdout)).toEqual([`| \`${P}.A\` | 99.9% (9996/10000) | n/a | ${M8} |`]);
  });

  it("reads report files named on the command line", () => {
    const base = keycloak({ [M8]: report(M8, classes, total) });
    const result = run(join(base, "providers", M8, REPORT));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`| ${M8} | 73.5% (25/34) | 62.5% (5/8) |`);
  });

  describe("reports it can't read: a warning, a summary line, and exit 0", () => {
    function flagged(xml: string | null, reason: string) {
      const result = run("--keycloak", keycloak({ [M6]: report(M6, classes, total), [M7]: xml }));
      expect(result.status).toBe(0);
      expect(result.stderr).toBe(`::warning title=Coverage summary::${M7}: ${reason}\n`);
      expect(result.stdout).toContain(`- Coverage unavailable for ${M7}: \`${reason}\`.`);
      // The module that has a report is still summarized, and "all" would
      // hide the missing one.
      expect(result.stdout).toContain(`| ${M6} | 73.5% (25/34) | 62.5% (5/8) |`);
      expect(classRows(result.stdout)[0]).toBe(`| \`${P}.compat.Half$Inner\` | 25.0% (1/4) | n/a | ${M6} |`);
    }

    it("flags a module with no report", () => flagged(null, "no JaCoCo XML report"));

    it("flags a file that is not a JaCoCo report", () =>
      flagged("<html><body/></html>", "not a JaCoCo XML report (no <report> element)"));

    it("flags a truncated report", () => {
      const xml = report(M7, classes, total);
      flagged(xml.slice(0, xml.indexOf("</package>")), "the report ends inside <package>");
    });

    it("flags a mismatched closing tag", () => {
      flagged(report(M7, classes, total).replace("</class>", "</method>"), "</method> closes <class>");
    });

    it("flags a report with no line counter of its own", () => {
      flagged(report(M7, classes, { line: [0, 0] }).replace(/<counter type="LINE"[^>]*\/>(?=(?:<counter type="(?:COMPLEXITY|METHOD|CLASS)"[^>]*\/>)*<\/report>)/, ""),
        "the report has no line counter of its own");
    });

    it("flags a counter without whole counts", () => {
      flagged(report(M7, classes, total).replace('<counter type="BRANCH" missed="3" covered="1"/>', '<counter type="BRANCH" missed="3" covered="x"/>'), "a BRANCH counter has no whole covered and missed counts");
    });

    it("names the modules instead of saying all when a module is flagged", () => {
      const base = keycloak({ [M6]: report(M6, classes, total), [M7]: null, [M8]: report(M8, classes, total) });
      expect(classRows(run("--keycloak", base).stdout)[0]).toBe(
        `| \`${P}.compat.Half$Inner\` | 25.0% (1/4) | n/a | ${M6}, ${M8} |`,
      );
    });

    it("flags a directory with no provider modules", () => {
      const base = keycloak({ "login-json": null });
      const result = run("--keycloak", base);
      expect(result.status).toBe(0);
      expect(result.stderr).toContain("::warning title=Coverage summary::");
      expect(result.stdout).toContain(`- Coverage unavailable for ${join(base, "providers")}: \`no unstyled-keycloak-* modules\`.`);
      expect(result.stdout).not.toContain("| Module |");
    });
  });

  describe("usage errors exit 2", () => {
    it.each([
      [["--threshold", "80"]],
      [["--lowest", "abc"]],
      [["--lowest", "-1"]],
      [["--lowest"]],
      [["--keycloak"]],
      [["--keycloak", "--lowest", "3"]],
    ])("%j", (args) => {
      const result = run(...args);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("usage: coverage-summary");
    });
  });
});
