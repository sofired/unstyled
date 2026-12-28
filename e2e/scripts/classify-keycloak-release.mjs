// Say how a Keycloak release relates to the provider modules, for the weekly
// run's summary and its issue: a release of a supported minor, a new minor with
// no module yet, or a new major. Usage:
//
//   classify-keycloak-release <release> <module release>...
//
// where <release> is the version under test (26.9.0) and the module releases
// are the Keycloak versions the provider modules build on (26.6.4 26.7.5
// 26.8.2). It prints two lines for $GITHUB_OUTPUT: `kind=` (one of
// supported-minor, new-minor, new-major, unsupported) and `note=`, one
// sentence naming the module the run compiles against: the module of the same
// minor, or the newest module below the release.
import { pathToFileURL } from "node:url";

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

function parse(version) {
  const match = VERSION.exec(version);
  if (!match) throw new Error(`not a MAJOR.MINOR.PATCH release: ${JSON.stringify(version)}`);
  return { text: version, major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function compare(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

export function classify(release, moduleReleases) {
  const target = parse(release);
  const modules = moduleReleases.map(parse).sort(compare);
  if (modules.length === 0) throw new Error("no provider module releases given");
  const newest = modules[modules.length - 1];
  const oldest = modules[0];
  const same = modules.find((m) => m.major === target.major && m.minor === target.minor);
  const line = (m) => `${m.major}.${m.minor}`;

  if (same) {
    return {
      kind: "supported-minor",
      note: `${release} is a release of the supported minor ${line(same)}, whose module builds on ${same.text}.`,
    };
  }
  if (target.major > newest.major) {
    return {
      kind: "new-major",
      note: `${release} starts a new major, ${target.major}.x, which no provider module supports. The run compiles the newest module (${line(newest)}) against it.`,
    };
  }
  if (compare(target, oldest) < 0) {
    return {
      kind: "unsupported",
      note: `${release} is older than every provider module (the modules are ${modules.map(line).join(", ")}).`,
    };
  }
  const below = [...modules].reverse().find((m) => compare(m, target) < 0);
  return {
    kind: "new-minor",
    note: `${release} is a new minor with no provider module yet. The run compiles the module for ${line(below ?? newest)} against it.`,
  };
}

function main(argv) {
  const [release, ...modules] = argv;
  if (!release || modules.length === 0) {
    console.error("usage: classify-keycloak-release <release> <module release>...");
    return 2;
  }
  try {
    const { kind, note } = classify(release, modules);
    console.log(`kind=${kind}`);
    console.log(`note=${note}`);
    return 0;
  } catch (error) {
    console.error(error.message);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(main(process.argv.slice(2)));
