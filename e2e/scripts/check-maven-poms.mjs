// Check the Maven publication of every provider module, as
// `./gradlew publishToMavenLocal -PreleaseVersion=<version>` writes it to the
// local Maven repository. For each keycloak/providers/unstyled-keycloak-<minor>
// it reads io/sofired/unstyled/unstyled-keycloak-<minor>/<version>/ and fails
// if any of these is wrong:
// - the POM's coordinates: groupId io.sofired.unstyled, the module's name as
//   artifactId, and the version;
// - its name and description, each naming the module's Keycloak minor, and
//   its URL, license (Apache-2.0), developer, organization and SCM;
// - any Keycloak dependency, in the POM or in the Gradle module metadata
//   (Keycloak provides itself at runtime, so the provider is compileOnly), and
//   a missing module metadata file, which Gradle always writes;
// - the main, sources and javadoc JARs: each must be there and carry
//   META-INF/LICENSE and META-INF/NOTICE.
//
//   check-maven-poms --version <version> [--repository <dir>] [--providers <dir>]
//
// --repository defaults to ~/.m2/repository, and --providers to the
// repository's keycloak/providers.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const GROUP_ID = "io.sofired.unstyled";
const PROJECT_URL = "https://github.com/sofired/unstyled";
// Every leaf is a POM element the check requires to have exactly this text.
export const EXPECTED = {
  url: PROJECT_URL,
  license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0.txt", distribution: "repo" },
  developer: { id: "scottescue", name: "Scott Escue", organization: "Sofired", organizationUrl: "https://sofired.io" },
  organization: { name: "Sofired", url: "https://sofired.io" },
  scm: {
    url: PROJECT_URL,
    connection: "scm:git:https://github.com/sofired/unstyled.git",
    developerConnection: "scm:git:ssh://git@github.com/sofired/unstyled.git",
  },
};
export const LEGAL_ENTRIES = ["META-INF/LICENSE", "META-INF/NOTICE"];

/**
 * Parse the XML of a POM into elements of { name, children, text }. Enough for
 * what Gradle writes: elements, text, entities, comments, CDATA and the XML
 * declaration. Attributes are skipped; the checks read none.
 */
function parseXml(xml) {
  const top = { name: "#document", children: [], text: "" };
  const stack = [top];
  const decode = (text) =>
    text.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, entity) => {
      const named = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[entity];
      if (named) return named;
      return String.fromCodePoint(entity[1] === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10));
    });
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)[^>]*?(\/?)>|([^<]+)/g;
  for (const match of xml.matchAll(token)) {
    const [whole, cdata, close, open, selfClosing, text] = match;
    const current = stack[stack.length - 1];
    if (cdata !== undefined) current.text += cdata;
    else if (close) {
      if (current.name !== close) throw new Error(`</${close}> closes <${current.name}>`);
      stack.pop();
    } else if (open) {
      const element = { name: open, children: [], text: "" };
      current.children.push(element);
      if (!selfClosing) stack.push(element);
    } else if (text !== undefined) current.text += decode(text);
    else if (!whole.startsWith("<")) throw new Error(`unexpected ${whole}`);
  }
  if (stack.length !== 1) throw new Error(`<${stack[stack.length - 1].name}> is never closed`);
  const [document] = top.children;
  if (!document) throw new Error("no root element");
  return document;
}

const child = (element, name) => element?.children.find((c) => c.name === name);
const children = (element, name) => element?.children.filter((c) => c.name === name) ?? [];
const textOf = (element, name) => child(element, name)?.text.trim();
/** Every element named `name` at any depth below `element`. */
function descendants(element, name) {
  return element.children.flatMap((c) => [...(c.name === name ? [c] : []), ...descendants(c, name)]);
}

/** The entry names in a ZIP file's central directory. */
function zipEntries(buffer) {
  // The end of central directory record: signature 0x06054b50, within the
  // last 64 KiB plus its own 22 bytes.
  if (buffer.length < 22) throw new Error("not a ZIP file");
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a ZIP file");
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const names = [];
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("bad central directory");
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    names.push(buffer.toString("utf8", offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}

const isKeycloak = (groupId) => groupId === "org.keycloak" || groupId?.startsWith("org.keycloak.");

function expectText(problems, element, name, expected, where) {
  const actual = textOf(element, name);
  if (actual !== expected) problems.push(`${where}<${name}> is ${actual === undefined ? "missing" : `"${actual}"`}, expected "${expected}"`);
}

function checkPom(problems, pom, artifactId, version) {
  if (pom.name !== "project") {
    problems.push(`the root element is <${pom.name}>, not <project>`);
    return;
  }
  expectText(problems, pom, "groupId", GROUP_ID, "");
  expectText(problems, pom, "artifactId", artifactId, "");
  expectText(problems, pom, "version", version, "");
  const minor = /^unstyled-keycloak-(\d+\.\d+)$/.exec(artifactId)?.[1];
  if (!minor) problems.push(`the artifactId ${artifactId} does not end in a Keycloak MAJOR.MINOR`);
  // The minor itself, not a longer version that starts with it (26.80, 26.8.1).
  const namesMinor = minor && new RegExp(`Keycloak ${minor.replace(".", "\\.")}(?!\\.?\\d)`);
  for (const name of ["name", "description"]) {
    const text = textOf(pom, name);
    if (!text) problems.push(`<${name}> is missing or empty`);
    else if (namesMinor && !namesMinor.test(text)) problems.push(`<${name}> "${text}" does not name Keycloak ${minor}`);
  }
  expectText(problems, pom, "url", EXPECTED.url, "");

  const licenses = children(child(pom, "licenses"), "license");
  if (licenses.length !== 1) problems.push(`expected one <license>, found ${licenses.length}`);
  else for (const [name, value] of Object.entries(EXPECTED.license)) expectText(problems, licenses[0], name, value, "<license> ");

  const developers = children(child(pom, "developers"), "developer");
  if (developers.length !== 1) problems.push(`expected one <developer>, found ${developers.length}`);
  else for (const [name, value] of Object.entries(EXPECTED.developer)) expectText(problems, developers[0], name, value, "<developer> ");

  const organization = child(pom, "organization");
  if (!organization) problems.push("<organization> is missing");
  else for (const [name, value] of Object.entries(EXPECTED.organization)) expectText(problems, organization, name, value, "<organization> ");

  const scm = child(pom, "scm");
  if (!scm) problems.push("<scm> is missing");
  else for (const [name, value] of Object.entries(EXPECTED.scm)) expectText(problems, scm, name, value, "<scm> ");

  for (const dependency of descendants(pom, "dependency")) {
    const groupId = textOf(dependency, "groupId");
    if (isKeycloak(groupId)) problems.push(`the POM depends on ${groupId}:${textOf(dependency, "artifactId")}`);
  }
}

function checkModuleMetadata(problems, file) {
  let metadata;
  try {
    metadata = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    problems.push(`the Gradle module metadata does not parse: ${error.message}`);
    return;
  }
  for (const variant of metadata.variants ?? []) {
    for (const dependency of [...(variant.dependencies ?? []), ...(variant.dependencyConstraints ?? [])]) {
      if (isKeycloak(dependency.group)) {
        problems.push(`the Gradle module metadata's ${variant.name} variant depends on ${dependency.group}:${dependency.module}`);
      }
    }
  }
}

function checkJar(problems, file, label) {
  if (!existsSync(file)) {
    problems.push(`no ${label} JAR (${file})`);
    return;
  }
  let entries;
  try {
    entries = new Set(zipEntries(readFileSync(file)));
  } catch (error) {
    problems.push(`the ${label} JAR does not read as a ZIP: ${error.message}`);
    return;
  }
  for (const entry of LEGAL_ENTRIES) {
    if (!entries.has(entry)) problems.push(`the ${label} JAR lacks ${entry}`);
  }
}

function main(args) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  let version;
  let repository = join(homedir(), ".m2/repository");
  let providers = join(root, "keycloak/providers");
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === "--version" && args[i + 1]) version = args[i + 1];
    else if (args[i] === "--repository" && args[i + 1]) repository = args[i + 1];
    else if (args[i] === "--providers" && args[i + 1]) providers = args[i + 1];
    else {
      version = undefined;
      break;
    }
  }
  if (!version) {
    console.error("usage: check-maven-poms --version <version> [--repository <dir>] [--providers <dir>]");
    return 2;
  }

  const modules = existsSync(providers)
    ? readdirSync(providers)
        .filter((name) => name.startsWith("unstyled-keycloak-") && statSync(join(providers, name)).isDirectory())
        .sort()
    : [];
  if (modules.length === 0) {
    console.error(`✗ No unstyled-keycloak-* provider modules in ${providers}`);
    return 1;
  }

  let failed = false;
  for (const artifactId of modules) {
    const dir = join(repository, ...GROUP_ID.split("."), artifactId, version);
    const base = join(dir, `${artifactId}-${version}`);
    const problems = [];
    if (!existsSync(`${base}.pom`)) {
      problems.push(`no POM (${base}.pom); run ./gradlew publishToMavenLocal -PreleaseVersion=${version} first`);
    } else {
      try {
        checkPom(problems, parseXml(readFileSync(`${base}.pom`, "utf8")), artifactId, version);
      } catch (error) {
        problems.push(`the POM does not parse: ${error.message}`);
      }
    }
    if (existsSync(`${base}.module`)) checkModuleMetadata(problems, `${base}.module`);
    else problems.push(`no Gradle module metadata (${base}.module)`);
    checkJar(problems, `${base}.jar`, "main");
    checkJar(problems, `${base}-sources.jar`, "sources");
    checkJar(problems, `${base}-javadoc.jar`, "javadoc");

    if (problems.length > 0) {
      failed = true;
      console.error(`✗ ${GROUP_ID}:${artifactId}:${version}`);
      problems.forEach((problem) => console.error(`    ${problem}`));
    } else {
      console.log(`✓ ${GROUP_ID}:${artifactId}:${version}: POM, sources and javadoc JARs`);
    }
  }
  return failed ? 1 : 0;
}

// Run as a command; the tests import EXPECTED from this file without running it.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
