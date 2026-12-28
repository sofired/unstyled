import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { EXPECTED } from "./check-maven-poms.mjs";

// scripts/check-maven-poms.mjs reads what publishToMavenLocal writes for each
// provider module. Each case builds a local Maven repository and a providers
// folder in a temporary directory and runs the script on them.
const root = fileURLToPath(new URL("../../", import.meta.url));
const script = join(root, "e2e/scripts/check-maven-poms.mjs");
const VERSION = "1.2.3";
const MODULES = ["unstyled-keycloak-26.6", "unstyled-keycloak-26.8"];

// The POM metadata the fixture writes, spelled out here so that a changed
// value in the script's EXPECTED fails the first test below.
const FIELDS = {
  url: "https://github.com/sofired/unstyled",
  license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0.txt", distribution: "repo" },
  developer: { id: "scottescue", name: "Scott Escue", organization: "Sofired", organizationUrl: "https://sofired.io" },
  organization: { name: "Sofired", url: "https://sofired.io" },
  scm: {
    url: "https://github.com/sofired/unstyled",
    connection: "scm:git:https://github.com/sofired/unstyled.git",
    developerConnection: "scm:git:ssh://git@github.com/sofired/unstyled.git",
  },
};
type Fields = typeof FIELDS;
type Section = Exclude<keyof Fields, "url">;
const SECTIONS: Section[] = ["license", "developer", "organization", "scm"];
/** Every leaf of FIELDS below a section, as [section, element]. */
const LEAVES = SECTIONS.flatMap((section) => Object.keys(FIELDS[section]).map((key) => [section, key] as [Section, string]));

const tmp = mkdtempSync(join(tmpdir(), "maven-poms-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let dir: string;
let caseNumber = 0;

type ZipEntry = string | { name: string; extra?: Buffer; comment?: string };

/** A ZIP of empty, stored files, each optionally with an extra field and a comment. */
function zip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const { name, extra = Buffer.alloc(0), comment = "" } = typeof entry === "string" ? { name: entry } : entry;
    const nameBytes = Buffer.from(name, "utf8");
    const commentBytes = Buffer.from(comment, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(Buffer.alloc(0)), 14);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(extra.length, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt16LE(commentBytes.length, 32);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, extra);
    centrals.push(central, nameBytes, extra, commentBytes);
    offset += local.length + nameBytes.length + extra.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const minorOf = (artifactId: string) => /^unstyled-keycloak-(\d+\.\d+)$/.exec(artifactId)![1];
const section = (values: Record<string, string>, indent: string) =>
  Object.entries(values)
    .map(([key, value]) => `${indent}<${key}>${value}</${key}>`)
    .join("\n");

/**
 * The POM publishToMavenLocal writes for this module, from these fields
 * (FIELDS by default), then edited.
 */
function pom(artifactId: string, edit: (xml: string) => string = (xml) => xml, fields: Fields = FIELDS): string {
  const minor = minorOf(artifactId);
  return edit(`<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <!-- This module was also published with a richer model, Gradle metadata,  -->
  <modelVersion>4.0.0</modelVersion>
  <groupId>io.sofired.unstyled</groupId>
  <artifactId>${artifactId}</artifactId>
  <version>${VERSION}</version>
  <name>Unstyled for Keycloak ${minor}</name>
  <description>Bring your own login UI to Keycloak &amp; more, built for Keycloak ${minor}.</description>
  <url>${fields.url}</url>
  <inceptionYear>2026</inceptionYear>
  <organization>
${section(fields.organization, "    ")}
  </organization>
  <licenses>
    <license>
${section(fields.license, "      ")}
    </license>
  </licenses>
  <developers>
    <developer>
${section(fields.developer, "      ")}
    </developer>
  </developers>
  <scm>
${section(fields.scm, "    ")}
  </scm>
</project>
`);
}

/** FIELDS with one leaf replaced, or removed when the value is undefined. */
function withField(sectionName: Section, key: string, value: string | undefined): Fields {
  const copy = structuredClone(FIELDS) as Fields;
  const target = copy[sectionName] as Record<string, string>;
  if (value === undefined) delete target[key];
  else target[key] = value;
  return copy;
}

const moduleMetadata = (variant: { dependencies?: object[]; dependencyConstraints?: object[] } = {}) =>
  JSON.stringify({ formatVersion: "1.1", variants: [{ name: "runtimeElements", dependencies: [], ...variant }] });

const LEGAL = ["META-INF/", "META-INF/LICENSE", "META-INF/NOTICE"];
const JARS = [
  ["main", ".jar", "io/sofired/unstyled/loginjson/A.class"],
  ["sources", "-sources.jar", "io/sofired/unstyled/loginjson/A.java"],
  ["javadoc", "-javadoc.jar", "index.html"],
] as const;

/** The publication of one module, as publishToMavenLocal writes it; null removes a file. */
function publish(artifactId: string, files: Record<string, string | Buffer | null> = {}) {
  const base = join(dir, "m2/io/sofired/unstyled", artifactId, VERSION);
  mkdirSync(base, { recursive: true });
  const all: Record<string, string | Buffer | null> = {
    ".pom": pom(artifactId),
    ".module": moduleMetadata(),
    ...Object.fromEntries(JARS.map(([, suffix, content]) => [suffix, zip([...LEGAL, content])])),
    ...files,
  };
  for (const [suffix, content] of Object.entries(all)) {
    const file = join(base, `${artifactId}-${VERSION}${suffix}`);
    if (content === null) rmSync(file, { force: true });
    else writeFileSync(file, content);
  }
}

function run() {
  const result = spawnSync(
    process.execPath,
    [script, "--version", VERSION, "--repository", join(dir, "m2"), "--providers", join(dir, "providers")],
    { encoding: "utf8" },
  );
  return { status: result.status, output: result.stdout + result.stderr };
}

/** Run with the 26.8 module changed, and expect only it to fail, with this message. */
function expect268Fails(files: Record<string, string | Buffer | null>, message: string) {
  publish("unstyled-keycloak-26.8", files);
  const result = run();
  expect(result.status).toBe(1);
  expect(result.output).toContain("✓ io.sofired.unstyled:unstyled-keycloak-26.6");
  expect(result.output).toContain("✗ io.sofired.unstyled:unstyled-keycloak-26.8");
  expect(result.output).toContain(message);
}

beforeEach(() => {
  dir = join(tmp, `case-${caseNumber++}`);
  for (const name of [...MODULES, "login-json", "e2e-fixtures"]) mkdirSync(join(dir, "providers", name), { recursive: true });
  for (const name of MODULES) publish(name);
});

describe("check-maven-poms", () => {
  it("expects the metadata the fixture writes", () => {
    expect(EXPECTED).toEqual(FIELDS);
  });

  it("passes on a correct publication of every module", () => {
    const result = run();
    expect(result).toMatchObject({ status: 0 });
    expect(result.output).toContain("✓ io.sofired.unstyled:unstyled-keycloak-26.6:1.2.3");
    expect(result.output).toContain("✓ io.sofired.unstyled:unstyled-keycloak-26.8:1.2.3");
    // Only the provider modules are published.
    expect(result.output).not.toContain("e2e-fixtures");
  });

  it("fails when a module was not published", () => {
    mkdirSync(join(dir, "providers", "unstyled-keycloak-26.9"));
    const result = run();
    expect(result.status).toBe(1);
    expect(result.output).toMatch(/unstyled-keycloak-26\.9:1\.2\.3\n\s+no POM/);
  });

  it("fails when there are no provider modules", () => {
    rmSync(join(dir, "providers"), { recursive: true });
    const result = run();
    expect(result.status).toBe(1);
    expect(result.output).toContain("No unstyled-keycloak-* provider modules");
  });

  it("fails on a wrong groupId, artifactId or version", () => {
    const xml = pom("unstyled-keycloak-26.8", (text) =>
      text
        .replace("<groupId>io.sofired.unstyled</groupId>", "<groupId>io.sofired</groupId>")
        .replace("<artifactId>unstyled-keycloak-26.8</artifactId>", "<artifactId>login-json</artifactId>")
        .replace(`<version>${VERSION}</version>`, "<version>0.1.0-SNAPSHOT</version>"),
    );
    publish("unstyled-keycloak-26.8", { ".pom": xml });
    const result = run();
    expect(result.status).toBe(1);
    expect(result.output).toContain('<groupId> is "io.sofired", expected "io.sofired.unstyled"');
    expect(result.output).toContain('<artifactId> is "login-json", expected "unstyled-keycloak-26.8"');
    expect(result.output).toContain('<version> is "0.1.0-SNAPSHOT", expected "1.2.3"');
  });

  it("fails on a wrong project URL", () => {
    const fields = { ...structuredClone(FIELDS), url: "https://sofired.io" };
    expect268Fails({ ".pom": pom("unstyled-keycloak-26.8", undefined, fields) }, '<url> is "https://sofired.io"');
  });

  it.each(LEAVES)("fails on a wrong <%s> <%s>", (sectionName, key) => {
    const xml = pom("unstyled-keycloak-26.8", undefined, withField(sectionName, key, "wrong"));
    expect268Fails({ ".pom": xml }, `<${sectionName}> <${key}> is "wrong"`);
  });

  it.each(LEAVES)("fails on a missing <%s> <%s>", (sectionName, key) => {
    const xml = pom("unstyled-keycloak-26.8", undefined, withField(sectionName, key, undefined));
    expect268Fails({ ".pom": xml }, `<${sectionName}> <${key}> is missing`);
  });

  it.each(["name", "description"])("fails on an empty <%s>", (name) => {
    const xml = pom("unstyled-keycloak-26.8", (text) => text.replace(new RegExp(`<${name}>[^<]*Keycloak 26\\.8[^<]*</${name}>`), `<${name}> </${name}>`));
    expect268Fails({ ".pom": xml }, `<${name}> is missing or empty`);
  });

  it("fails when the 26.8 POM's name and description say 26.6", () => {
    const xml = pom("unstyled-keycloak-26.8", (text) => text.replaceAll("Keycloak 26.8", "Keycloak 26.6"));
    publish("unstyled-keycloak-26.8", { ".pom": xml });
    const result = run();
    expect(result.status).toBe(1);
    expect(result.output).toContain('<name> "Unstyled for Keycloak 26.6" does not name Keycloak 26.8');
    expect(result.output).toContain("<description> \"Bring your own login UI to Keycloak & more, built for Keycloak 26.6.\" does not name Keycloak 26.8");
  });

  it.each(["Keycloak 26.80", "Keycloak 26.8.1"])("fails when the 26.8 POM names %s, a longer version", (longer) => {
    const xml = pom("unstyled-keycloak-26.8", (text) => text.replaceAll("Keycloak 26.8", longer));
    expect268Fails({ ".pom": xml }, "does not name Keycloak 26.8");
  });

  it("fails when a section is missing", () => {
    const xml = pom("unstyled-keycloak-26.8", (text) =>
      text
        .replace(/<organization>[\s\S]*?<\/organization>/, "")
        .replace(/<scm>[\s\S]*<\/scm>/, "")
        .replace(/<licenses>[\s\S]*<\/licenses>/, "")
        .replace(/<developers>[\s\S]*<\/developers>/, ""),
    );
    publish("unstyled-keycloak-26.8", { ".pom": xml });
    const result = run();
    expect(result.status).toBe(1);
    expect(result.output).toContain("<organization> is missing");
    expect(result.output).toContain("<scm> is missing");
    expect(result.output).toContain("expected one <license>, found 0");
    expect(result.output).toContain("expected one <developer>, found 0");
  });

  it("fails on a second developer", () => {
    const xml = pom("unstyled-keycloak-26.8", (text) => text.replace("</developers>", "<developer><name>X</name></developer></developers>"));
    expect268Fails({ ".pom": xml }, "expected one <developer>, found 2");
  });

  const keycloakDependency = (groupId = "org.keycloak", more = "") =>
    `<dependency><groupId>${groupId}</groupId><artifactId>keycloak-services</artifactId><version>26.6.4</version>${more}</dependency>`;
  const withDependencies = (block: string) => pom("unstyled-keycloak-26.8", (text) => text.replace("</project>", `${block}\n</project>`));

  it.each([
    ["a runtime dependency", `<dependencies>${keycloakDependency("org.keycloak", "<scope>runtime</scope>")}</dependencies>`, "org.keycloak"],
    ["dependency management", `<dependencyManagement><dependencies>${keycloakDependency()}</dependencies></dependencyManagement>`, "org.keycloak"],
    ["a provided dependency", `<dependencies>${keycloakDependency("org.keycloak", "<scope>provided</scope>")}</dependencies>`, "org.keycloak"],
    ["an optional dependency", `<dependencies>${keycloakDependency("org.keycloak", "<optional>true</optional>")}</dependencies>`, "org.keycloak"],
    ["a sub-group", `<dependencies>${keycloakDependency("org.keycloak.services")}</dependencies>`, "org.keycloak.services"],
    ["a groupId in whitespace", `<dependencies>${keycloakDependency("\n        org.keycloak\n      ")}</dependencies>`, "org.keycloak"],
    ["a groupId in CDATA", `<dependencies>${keycloakDependency("<![CDATA[org.keycloak]]>")}</dependencies>`, "org.keycloak"],
  ])("fails on a Keycloak dependency in the POM: %s", (_, block, groupId) => {
    expect268Fails({ ".pom": withDependencies(block) }, `the POM depends on ${groupId}:keycloak-services`);
  });

  it("allows a commented-out Keycloak dependency", () => {
    publish("unstyled-keycloak-26.8", { ".pom": withDependencies(`<!-- <dependencies>${keycloakDependency()}</dependencies> -->`) });
    expect(run()).toMatchObject({ status: 0 });
  });

  it("allows a dependency that is not Keycloak", () => {
    publish("unstyled-keycloak-26.8", { ".pom": withDependencies(`<dependencies>${keycloakDependency("org.keycloakx")}</dependencies>`) });
    expect(run()).toMatchObject({ status: 0 });
  });

  it.each(["dependencies", "dependencyConstraints"] as const)("fails on a Keycloak entry in the module metadata's %s", (key) => {
    const entry = { group: "org.keycloak", module: "keycloak-server-spi", version: { requires: "26.6.4" } };
    expect268Fails({ ".module": moduleMetadata({ [key]: [entry] }) }, "runtimeElements variant depends on org.keycloak:keycloak-server-spi");
  });

  it("fails when the Gradle module metadata is missing", () => {
    expect268Fails({ ".module": null }, "no Gradle module metadata");
  });

  it.each(JARS.map(([label, suffix]) => [label, suffix]))("fails when the %s JAR is missing", (label, suffix) => {
    expect268Fails({ [suffix]: null }, `no ${label} JAR`);
  });

  it.each(JARS.flatMap(([label, suffix, content]) => ["META-INF/LICENSE", "META-INF/NOTICE"].map((entry) => [label, entry, suffix, content])))(
    "fails when the %s JAR lacks %s",
    (label, entry, suffix, content) => {
      expect268Fails({ [suffix]: zip([...LEGAL.filter((name) => name !== entry), content]) }, `the ${label} JAR lacks ${entry}`);
    },
  );

  it("reads entries that have an extra field and a comment", () => {
    const extra = Buffer.from([0xfe, 0xca, 0x00, 0x00]);
    const jar = zip(["META-INF/", { name: "META-INF/LICENSE", extra, comment: "licence" }, { name: "META-INF/NOTICE", extra, comment: "notice" }]);
    publish("unstyled-keycloak-26.8", { "-javadoc.jar": jar });
    expect(run()).toMatchObject({ status: 0 });
  });

  it("does not count a META-INF/LICENSE/ directory as the licence", () => {
    expect268Fails({ ".jar": zip(["META-INF/", "META-INF/LICENSE/", "META-INF/NOTICE"]) }, "the main JAR lacks META-INF/LICENSE");
  });

  it("fails on a JAR that is not a ZIP", () => {
    expect268Fails({ "-sources.jar": "not a zip" }, "the sources JAR does not read as a ZIP: not a ZIP file");
  });

  it("fails on a POM that does not parse", () => {
    expect268Fails({ ".pom": pom("unstyled-keycloak-26.8", (text) => text.replace("</scm>", "")) }, "the POM does not parse");
  });

  it("exits 2 without --version", () => {
    const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage: check-maven-poms --version <version>");
  });
});
