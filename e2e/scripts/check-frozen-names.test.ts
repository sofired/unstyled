import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// scripts/check-frozen-names.mjs keeps the provider's names, the table in
// docs/versioning.md and docs/configuration.md in step. The first case is the
// check itself; the others run it on temporary copies.
const root = fileURLToPath(new URL("../../", import.meta.url));
const script = join(root, "e2e/scripts/check-frozen-names.mjs");
const providerSource = join(root, "keycloak/providers/login-json/src");
const versioning = readFileSync(join(root, "docs/versioning.md"), "utf8");
const configuration = readFileSync(join(root, "docs/configuration.md"), "utf8");

const dir = mkdtempSync(join(tmpdir(), "frozen-names-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(args: string[] = []) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  return { status: result.status, output: result.stdout + result.stderr };
}

/** Run the check with changed docs, or with a Java file or theme property added to the source. */
function run(changes: { versioning?: string; configuration?: string; java?: string; javaFolder?: string; themeProperty?: string; editSource?: (source: string) => void }) {
  const copy = mkdtempSync(join(dir, "case-"));
  const versioningPath = join(copy, "versioning.md");
  const configurationPath = join(copy, "configuration.md");
  const source = join(copy, "src");
  writeFileSync(versioningPath, changes.versioning ?? versioning);
  writeFileSync(configurationPath, changes.configuration ?? configuration);
  cpSync(providerSource, source, { recursive: true });
  if (changes.java) {
    writeFileSync(join(source, changes.javaFolder ?? "main/java/io/sofired/unstyled/loginjson", "Extra.java"), changes.java);
  }
  if (changes.themeProperty) {
    writeFileSync(join(source, "main/resources/theme/unstyled/login/theme.properties"), `unstyledJson=true\n${changes.themeProperty}\n`);
  }
  changes.editSource?.(source);
  return check(["--source", source, "--versioning", versioningPath, "--configuration", configurationPath]);
}

/** Replace text that must be there, so a case can't pass by changing nothing. */
function replace(text: string, from: string, to: string): string {
  expect(text).toContain(from);
  return text.replaceAll(from, to);
}

const withoutRow = (name: string) => {
  const kept = versioning.split("\n").filter((line) => !(line.startsWith("|") && line.includes(`\`${name}\``)));
  expect(kept.length).toBe(versioning.split("\n").length - 1);
  return kept.join("\n");
};

describe("check-frozen-names", () => {
  it("passes on the repository's own files", () => {
    expect(check()).toMatchObject({ status: 0 });
  });

  it.each([
    ["UNSTYLED_LOGIN_UI_URL_<REALM>"],
    ["UNSTYLED_PAGE_FALLBACK"],
    ["unstyled.loginUiUrl"],
    ["unstyledJson"],
  ])("fails when the public name %s is missing from the configuration reference", (name) => {
    const result = run({ configuration: replace(configuration, `\`${name}\``, "that name") });
    expect(result.status).toBe(1);
    expect(result.output).toContain(`\`${name}\` is public, but missing from the configuration reference`);
  });

  it.each([["unstyled.linkIdpAlias"], ["unstyled.handoffMessages"], ["unstyledVerifyEmailAddress"]])(
    "fails when the configuration reference names the internal %s",
    (name) => {
      const result = run({ configuration: `${configuration}\nSet \`${name}\`.\n` });
      expect(result.status).toBe(1);
      expect(result.output).toContain(`\`${name}\` is internal, but the configuration reference names it`);
    },
  );

  it.each([["UNSTYLED_MADE_UP"], ["UNSTYLED_PAGE_FALLBACK_MODE"], ["UNSTYLED_PAGE_FALLBACK_<NAME>"], ["unstyled.madeUp"], ["X-Unstyled-Page"]])(
    "fails when the configuration reference names %s, which the provider doesn't have",
    (name) => {
      const result = run({ configuration: `${configuration}\nSet \`${name}\`.\n` });
      expect(result.status).toBe(1);
      expect(result.output.toLowerCase()).toContain(`\`${name.toLowerCase()}\` is in the configuration reference, but not in the table`);
    },
  );

  it.each([["```"], ["````"], ["~~~"]])("reads the configuration reference's %s code blocks", (fence) => {
    const result = run({ configuration: `${configuration}\n${fence}yaml\nUNSTYLED_MADE_UP: "1"\n${fence}\n` });
    expect(result.status).toBe(1);
    expect(result.output).toContain("`UNSTYLED_MADE_UP` is in the configuration reference, but not in the table");
  });

  it("ignores URLs and prose in the configuration reference", () => {
    const text = "Open https://unstyled.example.com/login or [this](x.md#x-unstyled-headers).\n\n```sh\ncurl https://unstyled.example.com/unstyledFoo\n```\n";
    expect(run({ configuration: `${configuration}\n${text}` })).toMatchObject({ status: 0 });
  });

  it.each([
    ["UNSTYLED_", '"UNSTYLED_" + "REST"'],
    ["unstyled.", '"unstyled." + "rest"'],
    ["UNSTYLED_", 'String.format("UNSTYLED_%s", "REST")'],
  ])("fails when the source builds a name from %s: %s", (prefix, expression) => {
    const result = run({ java: `final class Extra {\n    static final String NAME = ${expression};\n}\n` });
    expect(result.status).toBe(1);
    expect(result.output).toContain(`builds a name from \`${prefix}\``);
  });

  it("allows a message that ends in the project's name", () => {
    expect(run({ java: 'final class Extra { String text = "The realm is not unstyled."; }\n' })).toMatchObject({ status: 0 });
  });

  it.each([["UNSTYLED_NEW_SETTING"], ["unstyled.newAttribute"], ["unstyledNewFlag"], ["X-Unstyled-New"]])(
    "fails when the source gains %s and nobody classified it",
    (name) => {
      const result = run({ java: `final class Extra {\n    static final String NAME = "${name}";\n}\n` });
      expect(result.status).toBe(1);
      expect(result.output.toLowerCase()).toContain(`\`${name.toLowerCase()}\` is in the provider's source, but neither`);
    },
  );

  it("reads the source that only one Keycloak minor compiles", () => {
    const result = run({
      java: 'final class Extra {\n    static final String NAME = "unstyled.newAttribute";\n}\n',
      javaFolder: "compat-26.6/main/java/io/sofired/unstyled/loginjson",
    });
    expect(result.output).toContain("`unstyled.newAttribute` is in the provider's source, but neither");
  });

  it("ignores comments, Java packages and test sources", () => {
    const comments = '// "UNSTYLED_COMMENT"\n/* "unstyled.comment" */\nfinal class Extra {\n    static final String NAME = "io.sofired.unstyled.extra";\n}\n';
    expect(run({ java: comments })).toMatchObject({ status: 0 });
    const inTest = run({ java: 'final class Extra { String name = "UNSTYLED_TEST_ONLY"; }\n', javaFolder: "test/java/io/sofired/unstyled/loginjson" });
    expect(inTest).toMatchObject({ status: 0 });
  });

  it("fails when the theme gains a property nobody classified", () => {
    const result = run({ themeProperty: "unstyledExtra=true" });
    expect(result.status).toBe(1);
    expect(result.output).toContain("`unstyledExtra` is in the provider's source, but neither");
  });

  it.each([["unstyled.pageFallback"], ["unstyled"]])("fails when the table loses %s", (name) => {
    const result = run({ versioning: withoutRow(name) });
    expect(result.status).toBe(1);
    expect(result.output).toContain(`\`${name}\` is in the provider's source, but neither`);
  });

  it("fails when the table has a name the source doesn't", () => {
    const result = run({ versioning: replace(versioning, "| `unstyled.loginUiUrl` |", "| `unstyled.loginUrl` |") });
    expect(result.status).toBe(1);
    expect(result.output).toContain("`unstyled.loginUrl` is in the table, but not in the provider's source");
  });

  it.each([
    ["| `io.sofired.unstyled:", "| `io.sofired:", "Maven artifact"],
    ["| `unstyled-keycloak-<minor>-<version>.jar` |", "| `unstyled-<version>.jar` |", "Release file"],
    ["| `@sofired/unstyled-keycloak-client` |", "| `@sofired/client` |", "npm package"],
  ])("fails when the table has %s as %s", (from, to, kind) => {
    const result = run({ versioning: replace(versioning, from, to) });
    expect(result.status).toBe(1);
    expect(result.output).toContain(`the table's ${kind} is `);
  });

  it("fails when the table has a query parameter the source doesn't", () => {
    const result = run({ versioning: replace(versioning, "| `flow` |", "| `page` |") });
    expect(result.status).toBe(1);
    expect(result.output).toContain("`?page=` is in the table, but not in the provider's source");
    expect(result.output).toContain("`?flow=` is in the provider's source, but neither");
  });

  describe("when the source builds a URL with another query parameter", () => {
    const java = 'final class Extra { String url = "/login?page="; }\n';

    it.each([["/login?page="], ["&page="], ["/login?page=%s"], ["/login?page={0}"]])("fails on %j while nobody has classified it, and leaves the listed one alone", (literal) => {
      const result = run({ java: replace(java, "/login?page=", literal) });
      expect(result.status).toBe(1);
      expect(result.output).toContain("`?page=` is in the provider's source, but neither");
      expect(result.output).not.toContain("?flow=");
    });

    it("passes once it is in the table and the configuration reference", () => {
      const rows = replace(versioning, "| Query parameter | `flow` |", "| Query parameter | `page` | none |\n| Query parameter | `flow` |");
      expect(run({ java, versioning: rows, configuration: `${configuration}\nThe page is in \`?page=\`.\n` })).toMatchObject({ status: 0 });
    });
  });

  it("fails when the table loses a package", () => {
    const result = run({ versioning: withoutRow("@sofired/unstyled-keycloak-client") });
    expect(result.status).toBe(1);
    expect(result.output).toContain('the table has no "npm package" row');
  });

  it("fails when a row's name isn't code", () => {
    const result = run({ versioning: replace(versioning, "| `unstyled.loginUiUrl` |", "| unstyled.loginUiUrl |") });
    expect(result.status).toBe(1);
    expect(result.output).toContain('the table\'s "Realm attribute" row has no `name`');
  });

  it("fails when the table freezes an internal name", () => {
    const row = "| Realm attribute | `unstyled.linkIdpAlias` | none |\n";
    const result = run({ versioning: replace(versioning, "| Login theme |", `${row}| Login theme |`) });
    expect(result.status).toBe(1);
    expect(result.output).toContain("`unstyled.linkIdpAlias` is both in the table and in INTERNAL");
  });

  it("fails when an internal name has left the source", () => {
    const result = run({
      editSource: (source) => {
        const file = join(source, "main/java/io/sofired/unstyled/loginjson/JsonBasicPageBuilder.java");
        writeFileSync(file, replace(readFileSync(file, "utf8"), '"unstyled.linkIdpAlias"', '"linkIdpAlias"'));
      },
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain("`unstyled.linkIdpAlias` is in INTERNAL, but not in the provider's source");
  });

  it("fails when it finds no source, and on an option it doesn't know", () => {
    const empty = join(dir, "empty");
    mkdirSync(empty);
    expect(check(["--source", empty])).toMatchObject({ status: 1, output: expect.stringContaining("No provider source") });
    expect(check(["--bogus", "x"])).toMatchObject({ status: 2, output: expect.stringContaining("usage:") });
  });

  it("fails when a row has a kind it doesn't know", () => {
    const result = run({ versioning: replace(versioning, "| Realm attribute | `unstyled.loginUiUrl`", "| Attribute | `unstyled.loginUiUrl`") });
    expect(result.status).toBe(1);
    expect(result.output).toContain('`unstyled.loginUiUrl` row has an unknown kind, "Attribute"');
  });

  it("fails when the section is gone", () => {
    const result = run({ versioning: replace(versioning, "### What 1.0 freezes", "### Names") });
    expect(result.status).toBe(1);
    expect(result.output).toContain('No "### What 1.0 freezes" section');
  });
});
