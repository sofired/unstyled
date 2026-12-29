// Run the e2e suite on several Keycloak releases at once, one isolated stack
// each: `npm run test:e2e:side-by-side`.
//
//   e2e-side-by-side [--keycloak <minor>[,<minor>...]] [--suite default|react] [-- <Playwright arguments>]
//
// --keycloak  the supported minors to run on (default: every provider module's)
// --suite     default is the main run; react is the React example's sign-in spec
//
// It builds what the stacks mount, starts them all, runs the suite in each and
// removes them again. Without Playwright arguments, the default suite's recorded
// payloads are validated too. Only one run at a time can use the stacks. Logs and
// results go to e2e/test-results/side-by-side/<release>/. The exit code is 0
// only when every release passed and its stack was removed.
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../../", import.meta.url));
const RESULTS = join(root, "e2e/test-results/side-by-side");
// For the whole machine, because every checkout's stacks have the same names.
const LOCK = "/tmp/unstyled-side-by-side.lock";
const FIXTURES_JAR = join(root, "keycloak/providers/e2e-fixtures/build/libs/e2e-fixtures-0.1.0-SNAPSHOT.jar");
const USAGE = "usage: e2e-side-by-side [--keycloak <minor>[,<minor>...]] [--suite default|react] [-- <Playwright arguments>]";

const SUITES = {
  default: { overlays: [], playwright: [] },
  react: { overlays: ["compose/docker-compose.react-login.yml"], playwright: ["--grep", "@react-login", "react-login"] },
};

/** The supported Keycloak releases, oldest first: minor to the release its provider module is built on. */
export function supportedReleases(providers = join(root, "keycloak/providers")) {
  const modules = readdirSync(providers).flatMap((name) => /^unstyled-keycloak-(\d+\.\d+)$/.exec(name)?.[1] ?? []);
  modules.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return new Map(
    modules.map((minor) => {
      const build = readFileSync(join(providers, `unstyled-keycloak-${minor}`, "build.gradle.kts"), "utf8");
      const release = /keycloakVersion = "([^"]+)"/.exec(build)?.[1];
      if (!release) throw new Error(`no keycloakVersion in the build file of unstyled-keycloak-${minor}`);
      return [minor, release];
    }),
  );
}

/** Read the command line. Throws on anything it can't run. */
export function readOptions(argv, supported) {
  const end = argv.indexOf("--");
  const { values } = parseArgs({
    args: end < 0 ? argv : argv.slice(0, end),
    options: { keycloak: { type: "string" }, suite: { type: "string", default: "default" } },
  });
  if (!Object.hasOwn(SUITES, values.suite)) throw new Error(`unknown suite "${values.suite}"`);
  if (supported.size === 0) throw new Error("no provider module found in keycloak/providers");
  const minors = values.keycloak === undefined ? [...supported.keys()] : [...new Set(values.keycloak.split(","))];
  for (const minor of minors) {
    if (!supported.has(minor)) throw new Error(`no provider module for Keycloak "${minor}" (supported: ${[...supported.keys()].join(", ")})`);
  }
  return { suite: values.suite, releases: minors.map((minor) => supported.get(minor)), playwright: end < 0 ? [] : argv.slice(end + 1) };
}

/**
 * Everything one release's stack needs of its own: a project, a subnet, its fixtures JAR and its results folder.
 * @param {string} release
 * @param {number} index its place among all supported releases, so its subnet is the same in every run
 * @param {{ suite: string, results?: string }} options
 */
export function stackFor(release, index, { suite, results = RESULTS }) {
  const subnet = `172.31.${241 + index}`;
  const dir = join(results, release);
  const files = ["docker-compose.yml", "docker-compose.override.yml"].map((file) => `compose/${file}`);
  files.push(...SUITES[suite].overlays, "compose/docker-compose.e2e.yml", "compose/docker-compose.side-by-side.yml");
  return {
    release,
    dir,
    env: {
      COMPOSE_PROJECT_NAME: `unstyled-side-by-side-${release.replaceAll(".", "-")}`,
      COMPOSE_FILE: files.join(":"),
      COMPOSE_PATH_SEPARATOR: ":",
      KEYCLOAK_VERSION: release,
      UNSTYLED_INTERNAL_SUBNET: `${subnet}.0/24`,
      UNSTYLED_INTERNAL_GATEWAY: `${subnet}.1`,
      UNSTYLED_EDGE_IP: `${subnet}.10`,
      // Inside the runner the stack is at its default addresses, whatever the shell has set.
      PUBLIC_ORIGIN: "http://localhost:3000",
      DEMO_APP_HOST_PORT: "4000",
      UNSTYLED_E2E_REACT_LOGIN: suite === "react" ? "1" : "",
      UNSTYLED_E2E_FIXTURES_JAR: join(dir, "e2e-fixtures.jar"),
    },
  };
}

/** What the runner container is built from and runs as. */
function runnerEnv(socket) {
  const { devDependencies } = JSON.parse(readFileSync(join(root, "e2e/package.json"), "utf8"));
  // Docker Desktop's socket belongs to root inside its virtual machine, whatever the Mac shows.
  const group = process.platform === "linux" ? statSync(socket).gid : 0;
  return {
    UNSTYLED_E2E_PLAYWRIGHT_VERSION: devDependencies["@playwright/test"],
    UNSTYLED_E2E_USER: `${process.getuid()}:${process.getgid()}`,
    UNSTYLED_E2E_DOCKER_GROUP: String(group),
  };
}

/**
 * Run a command to its end, with its output in a log file.
 * @param {string} command
 * @param {string[]} args
 * @param {{ env?: Record<string, string>, cwd?: string, log: string, signal?: AbortSignal, detached?: boolean }} options
 *   detached: out of reach of the terminal's Ctrl-C
 * @returns {Promise<number>} its exit code, or 1 when it didn't start or was stopped
 */
export function runToLog(command, args, { env = {}, cwd = root, log, signal, detached = false }) {
  return new Promise((resolve) => {
    const output = openSync(log, "a");
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", output, output], signal, detached });
    closeSync(output);
    let failed = false;
    child.on("error", (error) => {
      appendFileSync(log, `${command}: ${error.message}\n`);
      failed = true;
      // A command that was stopped is still running at this point: wait for its close.
      if (child.pid === undefined) resolve(1);
    });
    child.on("close", (code) => resolve(failed ? 1 : (code ?? 1)));
  });
}

const tail = (log, count = 15) => readFileSync(log, "utf8").trimEnd().split("\n").slice(-count).join("\n");
const seconds = (since) => `${Math.round((Date.now() - since) / 1000)}s`;

const removal = (project) => `docker compose -p ${project} down --volumes`;

/** Whether Docker has anything of this stack, such as what a killed run left. It isn't ours to remove. */
async function exists({ env }, { run, signal, log }) {
  for (const list of [["ps", "--all"], ["volume", "ls"], ["network", "ls"]]) {
    rmSync(log, { force: true });
    const filter = `label=com.docker.compose.project=${env.COMPOSE_PROJECT_NAME}`;
    if ((await run("docker", [...list, "--quiet", "--filter", filter], { log, signal })) !== 0) throw new Error(`docker ${list.join(" ")} failed:\n${tail(log)}`);
    if (readFileSync(log, "utf8").trim() !== "") return true;
  }
  return false;
}

/**
 * Start one stack, run the suite in it and remove it.
 * @param {ReturnType<typeof stackFor>} stack
 * @param {{ suite: string, playwright: string[] }} options
 * @param {{ run: typeof runToLog, signal?: AbortSignal }} runner
 * @returns {Promise<{ release: string, failed?: string, log?: string, timing?: string }>}
 */
export async function runStack(stack, options, { run, signal }) {
  const { release, dir, env } = stack;
  const log = (name) => join(dir, `${name}.log`);
  const compose = (args, name, options = {}) => run("docker", ["compose", ...args], { env, log: log(name), signal, ...options });

  let outcome, down;
  try {
    outcome = await testStack(stack, options, { run, signal, log, compose });
  } finally {
    // A run that was stopped still removes its stacks, and a second Ctrl-C doesn't stop that.
    const always = { signal: undefined, detached: true };
    await compose(["logs", "--no-color", "keycloak"], "keycloak", always);
    down = await compose(["down", "--volumes", "--rmi", "local"], "down", always);
  }
  if (down === 0) return outcome;
  console.error(`Could not remove the stack ${env.COMPOSE_PROJECT_NAME}: see ${log("down")}. To try again: ${removal(env.COMPOSE_PROJECT_NAME)}`);
  return outcome.failed ? outcome : { ...outcome, failed: "removing the stack", log: log("down") };
}

/** Start the stack and run the suite in it. */
async function testStack({ release, dir }, { suite, playwright }, { run, signal, log, compose }) {
  const inContainer = `/repo/e2e/test-results/side-by-side/${release}`;
  const started = Date.now();
  try {
    if ((await compose(["up", "--detach", "--build", "--wait"], "stack")) !== 0) return { release, failed: "starting the stack", log: log("stack") };
    const up = seconds(started);
    const testing = Date.now();
    const recorded = ["--env", `UNSTYLED_PAYLOAD_DIR=${inContainer}/payloads`, "--env", `PLAYWRIGHT_JSON_OUTPUT_NAME=${inContainer}/results.json`];
    const command = ["npx", "playwright", "test", "--reporter=list,json", "--output", `${inContainer}/playwright`];
    const tests = await compose(["exec", "--no-TTY", ...recorded, "runner", ...command, ...SUITES[suite].playwright, ...playwright], "tests");
    const timing = `stack ${up}, tests ${seconds(testing)}`;
    if (tests !== 0) return { release, failed: "the tests", log: log("tests"), timing };
    // Playwright counts a skip as a pass. Some of the default suite's tests skip on some releases; the React
    // spec skips only on a stack that isn't set up for it.
    const { stats } = JSON.parse(readFileSync(join(dir, "results.json"), "utf8"));
    if (stats.expected + stats.flaky === 0) return { release, failed: "no test ran", log: log("tests"), timing };
    if (suite === "react" && stats.skipped > 0) return { release, failed: "a React sign-in test was skipped", log: log("tests"), timing };
    // The check requires every page, and a run with arguments may be a partial one.
    if (suite === "default" && playwright.length === 0) {
      const check = await run("npm", ["run", "check:payloads", "--workspace", "@sofired/unstyled-e2e", "--", join(dir, "payloads")], { log: log("payloads"), signal });
      if (check !== 0) return { release, failed: "the payload check", log: log("payloads"), timing };
    }
    return { release, timing };
  } catch (error) {
    // Such as no results.json, when the arguments replace the reporter. A throw would end the run with the other stacks still up.
    appendFileSync(log("tests"), `${error.message}\n`);
    return { release, failed: "reading the results", log: log("tests") };
  }
}

/**
 * @param {string[]} argv
 * @param {{ run?: typeof runToLog, signal?: AbortSignal, results?: string, socket?: string, lock?: string }} [options]
 * @returns {Promise<number>} the exit code: 0, 1 when a release failed or the run couldn't start, 2 for bad input
 */
export async function main(argv, { run = runToLog, signal, results = RESULTS, socket = "/var/run/docker.sock", lock = LOCK } = {}) {
  const supported = supportedReleases();
  let options;
  try {
    options = readOptions(argv, supported);
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }
  const all = [...supported.values()];
  const stacks = options.releases.map((release) => stackFor(release, all.indexOf(release), { suite: options.suite, results }));
  let shared;
  try {
    shared = runnerEnv(socket);
  } catch (error) {
    console.error(`The test runner's container needs Docker's socket at ${socket}: ${error.message}`);
    return 1;
  }

  // While a run is still building, Docker has nothing of it that `exists` could find.
  try {
    closeSync(openSync(lock, "wx"));
  } catch (error) {
    console.error(error.code === "EEXIST" ? `Another run is using the stacks. If none is running, delete ${lock}` : error.message);
    return 1;
  }
  try {
    return await runAll(stacks, options, { run, signal, results, shared });
  } finally {
    rmSync(lock, { force: true });
  }
}

/** Build what the stacks mount and run them all. Returns the exit code. */
async function runAll(stacks, options, { run, signal, results, shared }) {
  const started = Date.now();
  // Before anything is deleted: the logs of a stack that is still there may be needed.
  mkdirSync(results, { recursive: true });
  try {
    const taken = [];
    for (const stack of stacks) if (await exists(stack, { run, signal, log: join(results, "existing.log") })) taken.push(stack.env.COMPOSE_PROJECT_NAME);
    if (taken.length > 0) {
      console.error(`An earlier stack is still there. Remove it with\n${taken.map((project) => `    ${removal(project)}`).join("\n")}`);
      return 1;
    }
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  for (const stack of stacks) {
    Object.assign(stack.env, shared);
    rmSync(stack.dir, { recursive: true, force: true });
    mkdirSync(join(stack.dir, "payloads"), { recursive: true });
  }

  console.log(`Building the fixture login page and the fixtures JARs for Keycloak ${options.releases.join(", ")}`);
  const build = join(results, "build.log");
  rmSync(build, { force: true });
  const built = async (command, args, cwd) => {
    if ((await run(command, args, { cwd, log: build, signal })) === 0) return true;
    console.error(`${command} ${args.join(" ")} failed:\n${tail(build)}`);
    return false;
  };
  if (!(await built("npm", ["run", "build:login-ui", "--workspace", "@sofired/unstyled-e2e"]))) return 1;
  // Every build writes the JAR to the same path, so build one at a time and keep a copy of each.
  for (const { release, env } of stacks) {
    if (!(await built("./gradlew", [":providers:e2e-fixtures:jar", `-PkeycloakVersion=${release}`, "--console=plain"], join(root, "keycloak")))) return 1;
    if (!(await built("cp", [FIXTURES_JAR, env.UNSTYLED_E2E_FIXTURES_JAR]))) return 1;
  }
  // Leave that path with the JAR a normal e2e stack mounts.
  if (!(await built("./gradlew", [":providers:e2e-fixtures:jar", "--console=plain"], join(root, "keycloak")))) return 1;

  console.log(`Running the ${options.suite} suite on ${stacks.length} stack(s). Logs: ${results}`);
  const outcomes = await Promise.all(
    stacks.map(async (stack) => {
      const outcome = await runStack(stack, options, { run, signal });
      const timing = outcome.timing ? ` (${outcome.timing})` : "";
      if (outcome.failed) console.error(`✗ Keycloak ${outcome.release}: ${outcome.failed}${timing}\n${tail(outcome.log)}\n    ${outcome.log}`);
      else console.log(`✓ Keycloak ${outcome.release}${timing}`);
      return outcome;
    }),
  );
  const failed = outcomes.filter((outcome) => outcome.failed);
  console.log(`${outcomes.length - failed.length} of ${outcomes.length} passed in ${seconds(started)}`);
  return failed.length === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(name, () => {
      console.error(stop.signal.aborted ? "Still removing the stacks" : "Stopping, and removing the stacks");
      stop.abort();
    });
  }
  process.exit(await main(process.argv.slice(2), { signal: stop.signal }));
}
