import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import { parseArgs } from "./tool-calls.mjs";
import {
  assistant,
  sessionId,
  tempDir,
  usage,
  user,
  writeProject,
} from "./transcriptFixtures.mjs";

const SCRIPT = fileURLToPath(new URL("./tool-calls.mjs", import.meta.url));
const CUT = "2026-01-10T00:00:00Z";
const END = "2026-01-12T00:00:00Z";
const WRITTEN = new Date("2026-01-11T12:00:00Z");
const MODEL = "claude-opus-5-5";
const S1 = sessionId(1);
const EXCLUDED = "11111111-0000-4000-a000-000000000001";

const dirs = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const toolUse = (id, name, input) => ({ type: "tool_use", id, name, input });
const result = (id, content, extra = {}) => ({
  type: "tool_result",
  tool_use_id: id,
  content,
  ...extra,
});

function rowsOf(dir, name) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(`${name}-`))
    .flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").split("\n"))
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .sort((a, b) => a.ts.localeCompare(b.ts));
}

describe("the tool-call index", () => {
  it("writes one line per window call and request of every session and agent, --exclude sessions left out", () => {
    const root = tempDir();
    dirs.push(root);
    const projects = path.join(root, "projects");
    const outDir = path.join(root, "index");
    const id = "msg_fixture_two_entries";
    writeProject(
      projects,
      "-workspace",
      {
        [S1]: {
          main: [
            assistant("2026-01-09T23:59:59Z", {
              id: "msg_fixture_before",
              content: [toolUse("toolu_before", "Bash", { command: "true" })],
            }),
            assistant("2026-01-11T10:00:00Z", {
              id,
              u: usage({ input: 5, cacheRead: 70, cache1h: 9, output: 1 }),
              content: [toolUse("toolu_1", "Bash", { command: "npm test" })],
            }),
            assistant("2026-01-11T10:00:01Z", {
              id,
              u: usage({ input: 5, cacheRead: 70, cache1h: 9, output: 40 }),
              content: [
                toolUse("toolu_2", "Read", { file_path: "x".repeat(600) }),
              ],
            }),
            user("2026-01-11T10:00:03.500Z", [
              result("toolu_1", "failed", { is_error: true }),
            ]),
            assistant("2026-01-11T10:00:05Z", {
              id: "msg_fixture_synthetic",
              model: "<synthetic>",
            }),
          ],
          subagents: {
            "agent-afixture01": {
              entries: [
                assistant("2026-01-11T11:00:00Z", {
                  id: "msg_fixture_agent",
                  u: usage({ input: 2, output: 3 }),
                  content: [
                    toolUse("toolu_3", "Bash", {
                      command: "npm run lint",
                      run_in_background: true,
                    }),
                  ],
                }),
                user("2026-01-11T11:00:01Z", [
                  result("toolu_3", [{ type: "text", text: "ok" }]),
                ]),
              ],
            },
          },
        },
        [EXCLUDED]: {
          main: [
            assistant("2026-01-11T10:00:00Z", { id: "msg_fixture_excluded" }),
          ],
        },
      },
      WRITTEN,
    );
    fs.mkdirSync(outDir);
    fs.writeFileSync(path.join(outDir, "tool-calls-7.jsonl"), "stale\n");
    const run = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--cut",
        CUT,
        "--end",
        END,
        "--out-dir",
        outDir,
        "--jobs",
        "2",
        "--exclude",
        "11111111",
        "--exclude",
        "22222222",
        "--root",
        `container=${projects}`,
      ],
      { encoding: "utf8" },
    );
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(
      "3 tool calls and 2 model requests in 2 transcripts",
    );
    expect(run.stdout).toContain("no session has an id starting 22222222");
    expect(run.stdout).not.toContain("11111111");
    const at = {
      store: "container",
      session: S1,
      agent: null,
      model: MODEL,
      version: "2.1.300",
    };
    expect(rowsOf(outDir, "tool-calls")).toEqual([
      {
        ...at,
        ts: "2026-01-11T10:00:00Z",
        ms: 3500,
        tool: "Bash",
        input: "npm test",
        background: false,
        error: true,
        outputChars: 6,
      },
      {
        ...at,
        ts: "2026-01-11T10:00:01Z",
        ms: null,
        tool: "Read",
        input: "x".repeat(500),
        background: false,
        error: null,
        outputChars: null,
      },
      {
        ...at,
        agent: "agent-afixture01",
        ts: "2026-01-11T11:00:00Z",
        ms: 1000,
        tool: "Bash",
        input: "npm run lint",
        background: true,
        error: false,
        outputChars: '[{"type":"text","text":"ok"}]'.length,
      },
    ]);
    expect(rowsOf(outDir, "model-requests")).toEqual([
      {
        ...at,
        ts: "2026-01-11T10:00:00Z",
        in: 5,
        out: 40,
        cacheRead: 70,
        cache5m: 0,
        cache1h: 9,
        tools: 2,
      },
      {
        ...at,
        agent: "agent-afixture01",
        ts: "2026-01-11T11:00:00Z",
        in: 2,
        out: 3,
        cacheRead: 0,
        cache5m: 0,
        cache1h: 0,
        tools: 1,
      },
    ]);
  });
});

describe("parseArgs", () => {
  const ok = ["--cut", CUT, "--end", END, "--out-dir", "/tmp/i"];

  it("reads every option", () => {
    expect(
      parseArgs([...ok, "--project", "host=/h", "--root", "container=/c"]),
    ).toEqual({
      ok: true,
      options: {
        cutMs: Date.parse(CUT),
        endMs: Date.parse(END),
        outDir: "/tmp/i",
        jobs: 5,
        exclude: [],
        stores: [
          { name: "host", dir: "/h", root: false },
          { name: "container", dir: "/c", root: true },
        ],
      },
    });
  });

  it("refuses a missing store, a malformed store and a job count under 1", () => {
    expect(parseArgs(ok)).toMatchObject({ ok: false });
    expect(parseArgs([...ok, "--root", "/c"])).toEqual({
      ok: false,
      message: "--root is not NAME=DIR",
    });
    expect(parseArgs([...ok, "--root", "c=/c", "--jobs", "0"])).toMatchObject({
      ok: false,
    });
  });
});
