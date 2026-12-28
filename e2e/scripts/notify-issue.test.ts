import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
// scripts/notify-issue.mjs opens or updates one issue per alert. Each case runs
// it against a stand-in for the GitHub CLI that records the calls it receives.
import { main, notify } from "./notify-issue.mjs";

const TITLE = "Weekly run is failing";
const LABEL = "weekly-alert";

function fakeGh(state: { labels?: string[]; issues?: { number: number; title: string }[] }) {
  const calls: string[][] = [];
  const gh = (args: string[]) => {
    calls.push(args);
    const [group, verb] = args;
    if (group === "label" && verb === "list") return JSON.stringify((state.labels ?? []).map((name) => ({ name })));
    if (group === "issue" && verb === "list") return JSON.stringify(state.issues ?? []);
    return "";
  };
  const writes = () => calls.filter(([g, v]) => (g === "issue" && v !== "list") || (g === "label" && v === "create"));
  return { gh, calls, writes };
}

describe("notify", () => {
  it("creates the issue with the title, label and body when none is open", () => {
    const fake = fakeGh({ labels: [LABEL] });
    expect(notify({ title: TITLE, label: LABEL, bodyFile: "b.md", gh: fake.gh })).toEqual({ action: "created" });
    expect(fake.writes()).toEqual([["issue", "create", "--title", TITLE, "--label", LABEL, "--body-file", "b.md"]]);
  });

  it("comments on the open issue with the same title and creates nothing", () => {
    const fake = fakeGh({
      labels: [LABEL],
      issues: [
        { number: 7, title: "Other alert" },
        { number: 12, title: TITLE },
      ],
    });
    expect(notify({ title: TITLE, label: LABEL, bodyFile: "b.md", gh: fake.gh })).toEqual({ action: "commented", number: 12 });
    expect(fake.writes()).toEqual([["issue", "comment", "12", "--body-file", "b.md"]]);
  });

  it("does not treat a title that only contains ours, or that we contain, as ours", () => {
    const fake = fakeGh({
      labels: [LABEL],
      issues: [
        { number: 3, title: `${TITLE} again` },
        { number: 4, title: `The ${TITLE}` },
        { number: 5, title: "Weekly run" },
      ],
    });
    expect(notify({ title: TITLE, label: LABEL, bodyFile: "b.md", gh: fake.gh }).action).toBe("created");
  });

  it("creates the label first when the repository lacks it", () => {
    const fake = fakeGh({ labels: ["other"] });
    notify({ title: TITLE, label: LABEL, bodyFile: "b.md", gh: fake.gh });
    expect(fake.writes().map((c) => c.slice(0, 3).join(" "))).toEqual([`label create ${LABEL}`, "issue create --title"]);
  });

  it("leaves an existing label alone and searches only open issues with it", () => {
    const fake = fakeGh({ labels: [LABEL] });
    notify({ title: TITLE, label: LABEL, bodyFile: "b.md", gh: fake.gh });
    expect(fake.writes().some(([g]) => g === "label")).toBe(false);
    expect(fake.calls).toContainEqual(["issue", "list", "--state", "open", "--label", LABEL, "--limit", "100", "--json", "number,title"]);
  });
});

describe("main", () => {
  const dir = mkdtempSync(join(tmpdir(), "notify-issue-"));
  const body = join(dir, "body.md");
  writeFileSync(body, "The weekly run failed.\n");
  const empty = join(dir, "empty.md");
  writeFileSync(empty, "  \n");
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

  it("exits 2 without calling GitHub when an argument is missing, the body file is missing or empty", () => {
    quiet();
    const { gh, calls } = fakeGh({});
    expect(main([TITLE, LABEL], gh)).toBe(2);
    expect(main([TITLE, LABEL, join(dir, "missing.md")], gh)).toBe(2);
    expect(main([TITLE, LABEL, empty], gh)).toBe(2);
    expect(calls).toEqual([]);
  });

  it("exits 1 with a message when GitHub refuses", () => {
    const error = quiet();
    const gh = () => {
      throw new Error("HTTP 403: Resource not accessible by integration");
    };
    expect(main([TITLE, LABEL, body], gh)).toBe(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("403"));
  });

  it("exits 0 once the issue is opened", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { gh } = fakeGh({ labels: [LABEL] });
    expect(main([TITLE, LABEL, body], gh)).toBe(0);
  });
});
