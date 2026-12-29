import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
// scripts/e2e-side-by-side.mjs runs the suite on several Keycloak releases at
// once. These cases cover how it reads its options and what sets the stacks
// apart, when a run counts as passed and that a stack is always removed.
// Starting real ones takes Docker, so only a run of the script covers that.
import { main, readOptions, runStack, runToLog, stackFor, supportedReleases } from "./e2e-side-by-side.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "side-by-side-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const supported = new Map([
  ["26.9", "26.9.1"],
  ["26.10", "26.10.0"],
]);

function providers(modules: Record<string, string>) {
  const folder = mkdtempSync(join(dir, "providers-"));
  for (const [name, build] of Object.entries(modules)) {
    mkdirSync(join(folder, name));
    writeFileSync(join(folder, name, "build.gradle.kts"), build);
  }
  return folder;
}

describe("supportedReleases", () => {
  it("reads every provider module's release, oldest minor first", () => {
    const folder = providers({
      "unstyled-keycloak-26.10": 'keycloakVersion = "26.10.0"',
      "unstyled-keycloak-26.9": 'keycloakVersion = "26.9.1"',
      "e2e-fixtures": "",
    });
    expect([...supportedReleases(folder)]).toEqual([...supported]);
  });

  it("fails on a module that names no release", () => {
    expect(() => supportedReleases(providers({ "unstyled-keycloak-26.9": "" }))).toThrow("unstyled-keycloak-26.9");
  });

  it("includes the release the normal stack runs on", () => {
    const stack = /^KEYCLOAK_VERSION=(.+)$/m.exec(readFileSync(join(root, ".env"), "utf8"))?.[1];
    expect([...supportedReleases().values()]).toContain(stack);
  });
});

describe("readOptions", () => {
  it("runs the default suite on every supported release by default", () => {
    expect(readOptions([], supported)).toEqual({ suite: "default", releases: ["26.9.1", "26.10.0"], playwright: [] });
  });

  it("runs on several minors", () => {
    expect(readOptions(["--keycloak", "26.10,26.9"], supported).releases).toEqual(["26.10.0", "26.9.1"]);
  });

  it("refuses to run on nothing", () => {
    expect(() => readOptions([], new Map())).toThrow("no provider module");
  });

  it("takes minors, a suite and Playwright's own arguments", () => {
    expect(readOptions(["--keycloak", "26.10,26.10", "--suite", "react", "--", "--grep", "sign in", "--", "x"], supported)).toEqual({
      suite: "react",
      releases: ["26.10.0"],
      playwright: ["--grep", "sign in", "--", "x"],
    });
  });

  it.each([
    [["--keycloak", "26.1"], 'no provider module for Keycloak "26.1" (supported: 26.9, 26.10)'],
    [["--keycloak", ""], 'no provider module for Keycloak ""'],
    [["--suite", "toString"], 'unknown suite "toString"'],
    [["--bogus"], "--bogus"],
    [["login-flow"], "login-flow"],
  ])("refuses %j", (argv, message) => {
    expect(() => readOptions(argv, supported)).toThrow(message);
  });
});

describe("stackFor", () => {
  it("gives each stack its own project, subnet, fixtures JAR and results", () => {
    const [first, second] = ["26.9.1", "26.10.0"].map((release, index) => stackFor(release, index, { suite: "default" }));
    expect(first!.dir).not.toBe(second!.dir);
    for (const name of ["COMPOSE_PROJECT_NAME", "KEYCLOAK_VERSION", "UNSTYLED_INTERNAL_SUBNET", "UNSTYLED_INTERNAL_GATEWAY", "UNSTYLED_EDGE_IP", "UNSTYLED_E2E_FIXTURES_JAR"] as const) {
      expect(first!.env[name], name).not.toBe(second!.env[name]);
    }
  });

  it("keeps the gateway and the edge in the stack's subnet, and the suite's addresses at their defaults", () => {
    const { env } = stackFor("26.9.1", 0, { suite: "default" });
    const prefix = env.UNSTYLED_INTERNAL_SUBNET.replace(/0\/24$/, "");
    expect(env.UNSTYLED_INTERNAL_GATEWAY).toBe(`${prefix}1`);
    expect(env.UNSTYLED_EDGE_IP).toBe(`${prefix}10`);
    expect(env).toMatchObject({ PUBLIC_ORIGIN: "http://localhost:3000", DEMO_APP_HOST_PORT: "4000", COMPOSE_PATH_SEPARATOR: ":" });
  });

  it("turns the React spec on only for its suite", () => {
    expect(stackFor("26.9.1", 0, { suite: "react" }).env.UNSTYLED_E2E_REACT_LOGIN).toBe("1");
    expect(stackFor("26.9.1", 0, { suite: "default" }).env.UNSTYLED_E2E_REACT_LOGIN).toBe("");
  });

  it("adds the React example's overlay before the e2e one, and only for its suite", () => {
    const files = (suite: string) => stackFor("26.9.1", 0, { suite }).env.COMPOSE_FILE.split(":");
    const react = files("react");
    expect(react.indexOf("compose/docker-compose.react-login.yml")).toBe(react.indexOf("compose/docker-compose.e2e.yml") - 1);
    expect(files("default")).toEqual([
      "compose/docker-compose.yml",
      "compose/docker-compose.override.yml",
      "compose/docker-compose.e2e.yml",
      "compose/docker-compose.side-by-side.yml",
    ]);
    expect(react.filter((file) => !file.includes("react-login"))).toEqual(files("default"));
  });
});

describe("runStack", () => {
  // Runs one stack with commands that only record themselves. fail names the ones that exit 1.
  async function run({ suite = "default", playwright = [] as string[], fail = [] as string[], stats = { expected: 14, flaky: 0, skipped: 0 } as object | null, stop = undefined as AbortController | undefined } = {}) {
    const stack = { ...stackFor("26.9.1", 0, { suite }), dir: mkdtempSync(join(dir, "stack-")) };
    if (stats) writeFileSync(join(stack.dir, "results.json"), JSON.stringify({ stats }));
    const calls: { name: string; line: string; signal?: AbortSignal; detached?: boolean }[] = [];
    const outcome = await runStack(stack, { suite, playwright }, {
      signal: stop?.signal,
      run: async (command, args, options) => {
        const name = args[1]!;
        // As Ctrl-C during the tests does.
        if (name === "exec") stop?.abort();
        writeFileSync(options.log, name);
        calls.push({ name, line: [command, ...args].join(" "), signal: options.signal, detached: options.detached });
        return fail.includes(name) || options.signal?.aborted ? 1 : 0;
      },
    });
    return { stack, outcome, calls, names: calls.map((call) => call.name) };
  }

  it("starts the stack, tests, checks the payloads and removes it", async () => {
    const { stack, outcome, calls } = await run();
    const results = "/repo/e2e/test-results/side-by-side/26.9.1";
    expect(outcome.failed).toBeUndefined();
    expect(calls.map(({ line }) => line)).toEqual([
      "docker compose up --detach --build --wait",
      `docker compose exec --no-TTY --env UNSTYLED_PAYLOAD_DIR=${results}/payloads --env PLAYWRIGHT_JSON_OUTPUT_NAME=${results}/results.json ` +
        `runner npx playwright test --reporter=list,json --output ${results}/playwright`,
      `npm run check:payloads --workspace @sofired/unstyled-e2e -- ${join(stack.dir, "payloads")}`,
      "docker compose logs --no-color keycloak",
      "docker compose down --volumes --rmi local",
    ]);
  });

  it.each([
    ["up", "starting the stack", ["up", "logs", "down"]],
    ["exec", "the tests", ["up", "exec", "logs", "down"]],
    ["check:payloads", "the payload check", ["up", "exec", "check:payloads", "logs", "down"]],
  ])("reports a failing %s and still removes the stack", async (step, failed, steps) => {
    const { outcome, names } = await run({ fail: [step] });
    expect(outcome.failed).toBe(failed);
    expect(names).toEqual(steps);
  });

  it("runs only the React spec for its suite, and fails when a test of it skipped", async () => {
    const { outcome, calls } = await run({ suite: "react" });
    expect(outcome.failed).toBeUndefined();
    expect(calls.find(({ name }) => name === "exec")?.line).toMatch(/ --grep @react-login react-login$/);
    expect((await run({ suite: "react", stats: { expected: 13, flaky: 0, skipped: 1 } })).outcome.failed).toBe("a React sign-in test was skipped");
  });

  it.each(["default", "react"])("fails when every test of the %s suite skipped", async (suite) => {
    expect((await run({ suite, playwright: ["one"], stats: { expected: 0, flaky: 0, skipped: 1 } })).outcome.failed).toBe("no test ran");
  });

  it("fails when Playwright found no test", async () => {
    expect((await run({ stats: { expected: 0, flaky: 0, skipped: 0 } })).outcome.failed).toBe("no test ran");
  });

  it("passes the default suite with some tests skipped, or passed on a retry only", async () => {
    expect((await run({ stats: { expected: 13, flaky: 0, skipped: 1 } })).outcome.failed).toBeUndefined();
    expect((await run({ stats: { expected: 0, flaky: 1, skipped: 0 } })).outcome.failed).toBeUndefined();
  });

  it("fails without throwing when there are no results to read, and removes the stack", async () => {
    const unwritten = await run({ suite: "react", playwright: ["--reporter=line"], stats: null });
    expect(unwritten.outcome.failed).toBe("reading the results");
    expect(unwritten.names).toEqual(["up", "exec", "logs", "down"]);
  });

  it("doesn't check the payloads of a partial run or of the React suite", async () => {
    const partial = await run({ playwright: ["--grep", "sign in"] });
    expect(partial.calls.find(({ name }) => name === "exec")?.line).toMatch(/ --grep sign in$/);
    expect(partial.names).not.toContain("check:payloads");
    expect((await run({ suite: "react" })).names).not.toContain("check:payloads");
  });

  it("doesn't let a stopped run stop the removal", async () => {
    const { outcome, calls } = await run({ stop: new AbortController() });
    expect(outcome.failed).toBe("the tests");
    expect(calls.map(({ name, signal, detached }) => [name, signal?.aborted, detached])).toEqual([
      ["up", true, undefined],
      ["exec", true, undefined],
      ["logs", undefined, true],
      ["down", undefined, true],
    ]);
  });

  it("fails and says so when a stack couldn't be removed, but names an earlier failure first", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await run({ fail: ["down"] })).outcome.failed).toBe("removing the stack");
      expect((await run({ fail: ["exec", "down"] })).outcome.failed).toBe("the tests");
      expect(error).toHaveBeenCalledWith(expect.stringContaining("unstyled-side-by-side-26-9-1"));
    } finally {
      error.mockRestore();
    }
  });
});

describe("main", () => {
  const newest = [...supportedReleases()].at(-1)!;

  // Runs main with commands that only record themselves. fail and existing match the command lines they apply to.
  async function run(argv: string[], { fail = /^$/, existing = /^$/, socket = dir, locked = false } = {}) {
    const results = mkdtempSync(join(dir, "results-"));
    const lock = join(results, "run.lock");
    if (locked) writeFileSync(lock, "");
    const unlocked: string[] = [];
    mkdirSync(join(results, newest[1]));
    writeFileSync(join(results, newest[1], "earlier.log"), "");
    const lines: string[] = [];
    const environments: Record<string, string>[] = [];
    const messages: string[] = [];
    const spies = (["log", "error"] as const).map((name) => vi.spyOn(console, name).mockImplementation((text) => void messages.push(text)));
    try {
      const code = await main(argv, {
        results,
        socket,
        lock,
        run: async (command, args, { log, env }) => {
          const line = [env?.KEYCLOAK_VERSION, command, ...args].filter(Boolean).join(" ");
          lines.push(line);
          if (!existsSync(lock)) unlocked.push(line);
          if (line.includes(" exec ")) writeFileSync(join(log, "../results.json"), JSON.stringify({ stats: { expected: 1, flaky: 0, skipped: 0 } }));
          if (env) environments.push(env);
          writeFileSync(log, existing.test(line) ? "0123abcd\n" : "");
          return fail.test(line) ? 1 : 0;
        },
      });
      return { code, lines, unlocked, stillLocked: existsSync(lock), environments, output: messages.join("\n"), keptEarlierLogs: readdirSync(join(results, newest[1])).includes("earlier.log") };
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  }

  it("returns 0 when every release passed, with a fixtures JAR built for each", async () => {
    const { code, lines, keptEarlierLogs } = await run([]);
    expect(code).toBe(0);
    expect(keptEarlierLogs).toBe(false);
    const releases = [...supportedReleases().values()];
    const builds = lines.filter((line) => line.startsWith("./gradlew"));
    expect(builds.map((line) => /-PkeycloakVersion=(\S+)/.exec(line)?.[1])).toEqual([...releases, undefined]);
    for (const release of releases) expect(lines).toContain(`${release} docker compose up --detach --build --wait`);
  });

  it("returns 1 when one release failed, and still runs the others", async () => {
    const { code, lines, output } = await run([], { fail: new RegExp(`^${newest[1]} docker compose exec`) });
    expect(code).toBe(1);
    expect(output).toContain(`✗ Keycloak ${newest[1]}: the tests`);
    expect(lines.filter((line) => line.includes(" exec "))).toHaveLength(supportedReleases().size);
  });

  it("returns 1 when a stack couldn't be removed", async () => {
    const { code, output } = await run(["--keycloak", newest[0]], { fail: /compose down/ });
    expect(code).toBe(1);
    expect(output).toContain(`✗ Keycloak ${newest[1]}: removing the stack`);
  });

  it("looks for the stack's containers, stopped ones too, volumes and networks first", async () => {
    const { lines } = await run(["--keycloak", newest[0]]);
    const filter = `--quiet --filter label=com.docker.compose.project=unstyled-side-by-side-${newest[1].replaceAll(".", "-")}`;
    expect(lines.slice(0, 3)).toEqual([`docker ps --all ${filter}`, `docker volume ls ${filter}`, `docker network ls ${filter}`]);
  });

  it.each([[/^$/], [/gradlew/], [/docker ps/]])("holds the lock for the whole run, also when %s fails", async (fail) => {
    const { lines, unlocked, stillLocked } = await run(["--keycloak", newest[0]], { fail });
    expect(lines.length).toBeGreaterThan(0);
    expect(unlocked).toEqual([]);
    expect(stillLocked).toBe(false);
  });

  it("starts nothing during another run, and leaves its lock and logs", async () => {
    const { code, lines, output, stillLocked, keptEarlierLogs } = await run(["--keycloak", newest[0]], { locked: true });
    expect(code).toBe(1);
    expect(output).toContain("run.lock");
    expect(lines).toEqual([]);
    expect(stillLocked).toBe(true);
    expect(keptEarlierLogs).toBe(true);
  });

  it("runs the runner as the user who started it", async () => {
    const { environments } = await run(["--keycloak", newest[0]]);
    expect(environments.length).toBeGreaterThan(0);
    const group = process.platform === "linux" ? statSync(dir).gid : 0;
    for (const env of environments) {
      expect(env).toMatchObject({ UNSTYLED_E2E_USER: `${process.getuid!()}:${process.getgid!()}`, UNSTYLED_E2E_DOCKER_GROUP: String(group) });
    }
  });

  it("never uses the JAR of another release when building one fails", async () => {
    const { code, lines } = await run(["--keycloak", newest[0]], { fail: /-PkeycloakVersion=/ });
    expect(code).toBe(1);
    expect(lines.filter((line) => /^cp |docker compose/.test(line))).toEqual([]);
  });

  it.each([/build:login-ui/, /gradlew/, /^cp /])("returns 1 and starts nothing when %s fails", async (fail) => {
    const { code, lines } = await run(["--keycloak", newest[0]], { fail });
    expect(code).toBe(1);
    expect(lines.filter((line) => line.includes("docker compose"))).toEqual([]);
  });

  it.each([/docker ps/, /docker volume/, /docker network/])("leaves a stack alone that %s still lists, and its logs", async (existing) => {
    const { code, lines, output, keptEarlierLogs } = await run(["--keycloak", newest[0]], { existing });
    expect(code).toBe(1);
    expect(output).toContain(`docker compose -p unstyled-side-by-side-${newest[1].replaceAll(".", "-")} down --volumes`);
    expect(lines.every((line) => /^docker (ps|volume|network) /.test(line))).toBe(true);
    expect(keptEarlierLogs).toBe(true);
  });

  it("returns 1 when Docker doesn't answer", async () => {
    expect((await run([], { fail: /docker ps/ })).code).toBe(1);
  });

  it.runIf(process.platform === "linux")("names a missing Docker socket", async () => {
    const socket = join(dir, "no-such.sock");
    const { code, lines, output } = await run([], { socket });
    expect(code).toBe(1);
    expect(output).toContain(socket);
    expect(lines).toEqual([]);
  });

  it("returns 2 and the usage for bad input", async () => {
    const { code, output } = await run(["--bogus"]);
    expect(code).toBe(2);
    expect(output).toContain("usage: ");
  });
});

describe("runToLog", () => {
  const node = (script: string, options = {}) => {
    const log = join(mkdtempSync(join(dir, "log-")), "out.log");
    return runToLog(process.execPath, ["-e", script], { log, ...options }).then((code) => ({ code, output: readFileSync(log, "utf8") }));
  };

  it("returns the exit code and logs both outputs", async () => {
    const result = await node('console.log("out"); console.error("err"); process.exitCode = 3');
    expect(result.code).toBe(3);
    expect(result.output).toContain("out");
    expect(result.output).toContain("err");
  });

  it("returns 1 for a command that doesn't exist, and says so in the log", async () => {
    const log = join(dir, "missing.log");
    expect(await runToLog(join(dir, "no-such-command"), [], { log })).toBe(1);
    expect(readFileSync(log, "utf8")).toContain("no-such-command");
  });

  it("returns 1 for a command that was killed", async () => {
    expect((await node('process.kill(process.pid, "SIGKILL")')).code).toBe(1);
  });

  it("returns 1 when the run is stopped, once the command has ended", async () => {
    const stop = new AbortController();
    const log = join(dir, "stopped.log");
    const script = 'process.on("SIGTERM", () => setTimeout(() => { console.log("ended"); process.exit(0); }, 200)); setInterval(() => {}, 1000); console.log("ready")';
    const running = runToLog(process.execPath, ["-e", script], { log, signal: stop.signal });
    await vi.waitFor(() => expect(readFileSync(log, "utf8")).toContain("ready"), { timeout: 4000 });
    stop.abort();
    expect(await running).toBe(1);
    expect(readFileSync(log, "utf8")).toContain("ended");
  });
});
