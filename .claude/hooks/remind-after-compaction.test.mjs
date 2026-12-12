import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const HOOK = fileURLToPath(
  new URL("./remind-after-compaction.mjs", import.meta.url),
);
const RULESET = fileURLToPath(
  new URL("../orchestration/ruleset.md", import.meta.url),
);

const MARKER_SUBDIR = "alcove-orchestration-reads";
const SESSION = "8f2b1c66-0000-4000-8000-0123456789ab";
const BRIEF_TEXT = "Branches in flight: feature-x, round 2 open.";
// The hook's one-Read-page bound, in bytes.
const READ_PAGE_BYTES = 57_500;

const dirs = [];

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop(), { recursive: true, force: true });
});

function makeDir(prefix) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

// Each run gets its own TMPDIR, where the hook derives the marker directory
// from, and its own checkout directory holding `scratch/`.
function setup({ orchestrating = true } = {}) {
  const markerRoot = makeDir("compact-markers-");
  const checkout = makeDir("compact-checkout-");
  const marker = join(markerRoot, MARKER_SUBDIR, SESSION);
  if (orchestrating) {
    mkdirSync(join(markerRoot, MARKER_SUBDIR), { recursive: true });
    writeFileSync(marker, `${new Date().toISOString()}\n`);
  }
  return { markerRoot, checkout, marker, scratch: join(checkout, "scratch") };
}

function writeBrief(scratch, name, ageMinutes, text = BRIEF_TEXT) {
  mkdirSync(scratch, { recursive: true });
  const path = join(scratch, name);
  writeFileSync(path, `${text}\n`);
  const when = new Date(Date.now() - ageMinutes * 60_000);
  utimesSync(path, when, when);
  return path;
}

// Transcript entries in the shape Claude Code 2.1.341 writes them: one JSON
// object a line, the session's own tool calls as `assistant` entries holding
// `tool_use` blocks.
const callEntry = (name, input, extra = {}) => ({
  parentUuid: null,
  isSidechain: false,
  message: {
    role: "assistant",
    content: [
      {
        type: "tool_use",
        id: "toolu_01AGF5tYHKYaf4QgWCdfKpWW",
        name,
        input,
        caller: { type: "direct" },
      },
    ],
  },
  type: "assistant",
  sessionId: SESSION,
  version: "2.1.341",
  ...extra,
});
const readCall = (path) => callEntry("Read", { file_path: path });
const writeCall = (path) =>
  callEntry("Write", { file_path: path, content: "State: Working.\n" });
const editCall = (path) =>
  callEntry("Edit", {
    replace_all: false,
    file_path: path,
    old_string: "round 1",
    new_string: "round 2",
  });
const bashCall = (command) =>
  callEntry("Bash", { command, description: "Update the brief" });
const proseEntry = (text) => ({
  type: "assistant",
  isSidechain: false,
  message: { role: "assistant", content: [{ type: "text", text }] },
});
const compactBoundary = {
  parentUuid: null,
  isSidechain: false,
  type: "system",
  subtype: "compact_boundary",
  content: "Conversation compacted",
  compactMetadata: { trigger: "auto", preTokens: 300120 },
};

function writeTranscript(dir, entries) {
  const path = join(dir, `${SESSION}.jsonl`);
  writeFileSync(
    path,
    entries
      .map((entry) =>
        typeof entry === "string" ? entry : JSON.stringify(entry),
      )
      .join("\n") + "\n",
  );
  return path;
}

const compacted = (cwd, extra = {}) => ({
  session_id: SESSION,
  transcript_path: join(cwd, "no-such-transcript.jsonl"),
  cwd,
  hook_event_name: "SessionStart",
  source: "compact",
  model: "claude-opus-5-5",
  ...extra,
});

function runHook(payload, markerRoot) {
  const { status, stdout } = spawnSync("node", [HOOK], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, TMPDIR: markerRoot },
  });
  return { status, stdout };
}

/** The context the hook added, or null when it printed nothing. */
function context(payload, markerRoot) {
  const { status, stdout } = runHook(payload, markerRoot);
  expect(status).toBe(0);
  if (stdout === "") return null;
  const parsed = JSON.parse(stdout);
  expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
  return parsed.hookSpecificOutput.additionalContext;
}

describe("remind-after-compaction hook", () => {
  it("names the ruleset and the newest continuation brief by path", () => {
    const { markerRoot, checkout, scratch } = setup();
    writeBrief(scratch, "continuation-2026-11-05.md", 600);
    writeBrief(scratch, "continuation-2026-11-06.md", 120);
    const newest = writeBrief(scratch, "continuation-2026-11-06b.md", 5);
    writeBrief(scratch, "brief-feature-x.md", 1);
    writeBrief(scratch, "continuation-notes.txt", 1);
    const added = context(compacted(checkout), markerRoot);
    expect(added).toContain(RULESET);
    expect(added).toContain(newest);
    expect(added).not.toContain("continuation-2026-11-06.md");
    expect(added).not.toContain("brief-feature-x.md");
  });

  it("picks the brief by modification time, not by name", () => {
    const { markerRoot, checkout, scratch } = setup();
    const touched = writeBrief(scratch, "continuation-2026-11-01.md", 1);
    writeBrief(scratch, "continuation-2026-11-06.md", 60);
    expect(context(compacted(checkout), markerRoot)).toContain(touched);
  });

  it("quotes neither file's content", () => {
    const { markerRoot, checkout, scratch } = setup();
    writeBrief(scratch, "continuation-2026-11-06.md", 5);
    const added = context(compacted(checkout), markerRoot);
    expect(added).not.toContain(BRIEF_TEXT);
    expect(added).not.toContain("# Alcove orchestration ruleset");
    expect(added.length).toBeLessThan(800);
  });

  it("states the brief's size and asks for nothing more under one Read page", () => {
    const { markerRoot, checkout, scratch } = setup();
    const text = "x".repeat(READ_PAGE_BYTES - 1);
    const brief = writeBrief(scratch, "continuation-2026-12-08.md", 5, text);
    const added = context(compacted(checkout), markerRoot);
    expect(added).toContain(`${brief} (${READ_PAGE_BYTES} bytes)`);
    expect(added).not.toContain("over one Read page");
  });

  it("asks for a rewrite to live state over one Read page", () => {
    const { markerRoot, checkout, scratch } = setup();
    const text = "x".repeat(READ_PAGE_BYTES);
    const brief = writeBrief(scratch, "continuation-2026-12-08.md", 5, text);
    const added = context(compacted(checkout), markerRoot);
    expect(added).toContain(`${brief} (${READ_PAGE_BYTES + 1} bytes)`);
    expect(added).toContain(
      `It is over one Read page (${READ_PAGE_BYTES} bytes): before other ` +
        "work, rewrite it to live state only and move its history to the " +
        "session log.",
    );
    expect(added).not.toContain("xxxx");
  });

  it("names the ruleset and no brief when scratch holds none", () => {
    for (const withScratch of [false, true]) {
      const { markerRoot, checkout, scratch } = setup();
      if (withScratch) writeBrief(scratch, "brief-feature-x.md", 1);
      const added = context(compacted(checkout), markerRoot);
      expect(added, String(withScratch)).toContain(RULESET);
      expect(added, String(withScratch)).toContain(
        `No open continuation brief is in ${scratch}`,
      );
    }
  });

  it("names no brief when the newest one is closed", () => {
    const { markerRoot, checkout, scratch } = setup();
    writeBrief(scratch, "continuation-2026-11-05.md", 600);
    writeBrief(
      scratch,
      "continuation-2026-11-06.md",
      5,
      "Closed out 2026-11-06 after the follow-ups pass.",
    );
    const added = context(compacted(checkout), markerRoot);
    expect(added).toContain("No open continuation brief");
    expect(added).not.toContain("continuation-2026-11-05.md");
  });

  it("reads the briefs from the primary checkout of a linked worktree", () => {
    const { markerRoot, checkout, scratch } = setup();
    const git = (...args) =>
      execFileSync("git", ["-C", checkout, ...args], { stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("commit", "-q", "--allow-empty", "-m", "Base commit");
    const linked = join(checkout, ".claude", "worktrees", "agent-1");
    git("worktree", "add", "-q", "--detach", linked);
    const brief = writeBrief(scratch, "continuation-2026-11-06.md", 5);
    writeBrief(join(linked, "scratch"), "continuation-2026-11-07.md", 1);
    expect(context(compacted(linked), markerRoot)).toContain(brief);
  });

  it("removes the session's ruleset-read record", () => {
    const { markerRoot, checkout, marker } = setup();
    expect(existsSync(marker)).toBe(true);
    context(compacted(checkout), markerRoot);
    expect(existsSync(marker)).toBe(false);
  });

  it("adds nothing and keeps the record for a spawned agent's compaction", () => {
    const { markerRoot, checkout, scratch, marker } = setup();
    writeBrief(scratch, "continuation-2026-11-06.md", 5);
    const payload = compacted(checkout, {
      agent_id: "a1b2c3d4e5f60718",
      agent_type: "implementer",
    });
    const { status, stdout } = runHook(payload, markerRoot);
    expect(status).toBe(0);
    expect(stdout).toBe("");
    expect(existsSync(marker)).toBe(true);
  });

  it("treats an empty or non-string agent_id as the session's own", () => {
    for (const agent_id of ["", null, 7]) {
      const { markerRoot, checkout, marker } = setup();
      const added = context(compacted(checkout, { agent_id }), markerRoot);
      expect(added, String(agent_id)).toContain(RULESET);
      expect(existsSync(marker), String(agent_id)).toBe(false);
    }
  });

  it("adds nothing for a session that never read the ruleset", () => {
    const { markerRoot, checkout, scratch } = setup({ orchestrating: false });
    writeBrief(scratch, "continuation-2026-11-06.md", 5);
    expect(context(compacted(checkout), markerRoot)).toBeNull();
  });

  it("adds nothing and keeps the record for any other session start", () => {
    const { markerRoot, checkout, marker } = setup();
    for (const source of ["startup", "resume", "clear", undefined]) {
      expect(
        context(compacted(checkout, { source }), markerRoot),
        String(source),
      ).toBeNull();
    }
    expect(existsSync(marker)).toBe(true);
  });

  it("adds nothing for an event it cannot read or key", () => {
    const { markerRoot, checkout } = setup();
    for (const payload of ["", "not json", "null", "[]", "7"]) {
      expect(context(payload, markerRoot), payload).toBeNull();
    }
    for (const session_id of [undefined, "", 7, ".."]) {
      expect(
        context(compacted(checkout, { session_id }), markerRoot),
        String(session_id),
      ).toBeNull();
    }
  });
});

describe("remind-after-compaction hook, the session's own brief", () => {
  const CONTAINER_BRIEF = "continuation-2026-12-12.md";
  const HOST_BRIEF = "continuation-2026-12-12b.md";

  // A host session's brief and a container session's brief side by side, the
  // one named in `newer` written last.
  function twoSessions(newer) {
    const env = setup();
    const ages = newer === "host" ? [60, 5] : [5, 60];
    env.container = writeBrief(env.scratch, CONTAINER_BRIEF, ages[0]);
    env.host = writeBrief(env.scratch, HOST_BRIEF, ages[1]);
    return env;
  }

  // A compaction removes the ruleset-read record, so a second resume in one
  // setup records the read again first.
  const resume = (env, entries) => {
    writeFileSync(env.marker, `${new Date().toISOString()}\n`);
    return context(
      {
        ...compacted(env.checkout),
        transcript_path: writeTranscript(env.checkout, entries),
      },
      env.markerRoot,
    );
  };

  it("resumes each session into its own brief, whichever is newer", () => {
    for (const newer of ["host", "container"]) {
      const env = twoSessions(newer);
      const container = resume(env, [
        readCall(join(env.scratch, CONTAINER_BRIEF)),
        writeCall(env.host),
        editCall(join(env.scratch, CONTAINER_BRIEF)),
        compactBoundary,
      ]);
      expect(container, newer).toContain(env.container);
      expect(container, newer).not.toContain(HOST_BRIEF);

      const host = resume(env, [
        readCall(`/Users/owner/alcove/scratch/${HOST_BRIEF}`),
        compactBoundary,
      ]);
      expect(host, newer).toContain(env.host);
      expect(host, newer).not.toContain(CONTAINER_BRIEF);
    }
  });

  it("takes the last call over a compaction, not the first", () => {
    const env = twoSessions("host");
    const added = resume(env, [
      writeCall(env.host),
      compactBoundary,
      bashCall(`sed -n 1,40p scratch/${CONTAINER_BRIEF}`),
      compactBoundary,
    ]);
    expect(added).toContain(env.container);
  });

  it("counts a Read, Write, Edit and single-brief Bash call", () => {
    const calls = {
      Read: (path) => readCall(path),
      Write: (path) => writeCall(path),
      Edit: (path) => editCall(path),
      "Bash, relative": () =>
        bashCall(
          `python3 - <<'EOF'\np='scratch/${CONTAINER_BRIEF}'\n` +
            "s=open(p).read()\nEOF",
        ),
      "Bash, absolute": (path) => bashCall(`echo '- round 2 open' >> ${path}`),
    };
    for (const [tool, call] of Object.entries(calls)) {
      const env = twoSessions("host");
      const added = resume(env, [call(env.container), compactBoundary]);
      expect(added, tool).toContain(env.container);
    }
  });

  it("skips what is no call of the session's naming one brief", () => {
    const env = twoSessions("host");
    const otherPath = env.host;
    const added = resume(env, [
      editCall(env.container),
      bashCall(`head -3 scratch/${CONTAINER_BRIEF}; head -3 ${otherPath}`),
      bashCall("ls -t scratch | grep -m1 '^continuation-.*\\.md$'"),
      bashCall("cat scratch/continuation-*.md | wc -c"),
      bashCall(`cat scratch/${HOST_BRIEF}.bak`),
      callEntry("Agent", { prompt: `Read ${otherPath} first.` }),
      callEntry("Write", { file_path: "/tmp/notes.md", content: otherPath }),
      callEntry("Read", { file_path: otherPath }, { isSidechain: true }),
      proseEntry(`The host session keeps ${otherPath}.`),
      {
        type: "attachment",
        attachment: {
          type: "hook_additional_context",
          content: [`Then read the continuation brief ${otherPath}.`],
        },
      },
      {
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_01",
              content: `${otherPath}\n`,
            },
          ],
        },
      },
      {
        type: "api-request-blob",
        message: { role: "user", content: [readCall(otherPath).message] },
      },
      "not json naming continuation-2026-12-12b.md",
      compactBoundary,
    ]);
    expect(added).toContain(env.container);
    expect(added).not.toContain(HOST_BRIEF);
  });

  it("passes over a named brief no longer in scratch", () => {
    const env = twoSessions("host");
    const added = resume(env, [
      writeCall(env.container),
      writeCall(join(env.scratch, "continuation-2026-12-12c.md")),
      compactBoundary,
    ]);
    expect(added).toContain(env.container);
  });

  it("names the session's own closed brief, not another open one", () => {
    const env = setup();
    writeBrief(env.scratch, HOST_BRIEF, 5);
    const own = writeBrief(
      env.scratch,
      CONTAINER_BRIEF,
      60,
      "Closed out 2026-12-12 after the follow-ups pass.",
    );
    const added = resume(env, [editCall(own), compactBoundary]);
    expect(added).toContain(
      `This session's continuation brief ${own} is closed out: start a new one`,
    );
    expect(added).not.toContain(HOST_BRIEF);
  });

  it("falls back to the newest brief when the transcript names none", () => {
    const transcripts = {
      "names none": (env) =>
        writeTranscript(env.checkout, [
          bashCall("ls -t scratch | grep -m1 '^continuation-.*\\.md$'"),
          compactBoundary,
        ]),
      empty: (env) => writeTranscript(env.checkout, []),
      missing: (env) => join(env.checkout, "gone.jsonl"),
      "a directory": (env) => env.scratch,
      "not a string": () => 7,
      absent: () => undefined,
    };
    for (const [label, transcript] of Object.entries(transcripts)) {
      for (const newer of ["host", "container"]) {
        const env = twoSessions(newer);
        const added = context(
          {
            ...compacted(env.checkout),
            transcript_path: transcript(env),
          },
          env.markerRoot,
        );
        expect(added, `${label}, ${newer}`).toContain(env[newer]);
      }
    }
  });
});
