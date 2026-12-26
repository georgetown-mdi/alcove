import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  compareRevisions,
  compareSpecFiles,
  formatChanges,
  specUnits,
  splitSentences,
  withoutLinkTargets,
} from "./list-spec-sentence-changes.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = resolve(ROOT, "scripts/list-spec-sentence-changes.mjs");

const HARD_WRAPPED = `---
title: "Channel security"
---

# Channel security

## Envelope

Every frame is sealed under the session key before it leaves the sender. The
receiver MUST reject a frame whose tag does not verify, and it closes the
channel. This holds only for frames after the handshake.

- A counter orders the frames, and a gap
  is fatal.
- The nonce is never reused.

| Field | Bytes |
| ----- | ----- |
| tag   | 16    |

\`\`\`json
{ "version": 1 }
\`\`\`

## Liveness

A silent peer is dropped after the idle bound.
`;

const MOVED_ENVELOPE = `---
title: "Channel security"
---

# Envelope

Every frame is sealed under the session key before it leaves the sender.
The receiver MUST reject a frame whose tag does not verify,
and it closes the channel.
This holds only for frames after the handshake.

1. A counter orders the frames, and a gap is fatal.
2. The nonce is never reused.

| Field | Bytes |
|---|---|
| tag | 16 |

  \`\`\`json
  { "version": 1 }
  \`\`\`
`;

const LEFT_BEHIND = `# Channel security

## Liveness

A silent peer is dropped after the idle bound.
`;

/** A throwaway repository, so real git decides every range. */
function withRepository(run) {
  const dir = mkdtempSync(resolve(tmpdir(), "spec-sentences-"));
  try {
    for (const args of [
      ["init", "-q", "-b", "staging"],
      ["config", "user.email", "spec-sentences-test@example.invalid"],
      ["config", "user.name", "Spec Sentences Test"],
    ]) {
      execFileSync("git", args, { cwd: dir, stdio: "ignore" });
    }
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function write(dir, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(resolve(dir, dirname(file)), { recursive: true });
    writeFileSync(resolve(dir, file), text);
  }
}

function commit(dir, message) {
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", message], {
    cwd: dir,
    stdio: "ignore",
  });
}

/** A repository whose origin/staging holds the hard-wrapped file and HEAD a branch. */
function withMove(headFiles, run) {
  withRepository((dir) => {
    write(dir, { "docs/spec/CHANNEL_SECURITY.md": HARD_WRAPPED });
    commit(dir, "base");
    execFileSync("git", ["checkout", "-q", "-b", "move"], { cwd: dir });
    write(dir, headFiles);
    commit(dir, "move");
    execFileSync(
      "git",
      ["update-ref", "refs/remotes/origin/staging", "staging"],
      { cwd: dir },
    );
    run(dir);
  });
}

const PURE_MOVE = {
  "docs/spec/CHANNEL_SECURITY.md": LEFT_BEHIND,
  "docs/spec/ENVELOPE.md": MOVED_ENVELOPE,
};

const ONE_WORD_CHANGED = {
  "docs/spec/CHANNEL_SECURITY.md": LEFT_BEHIND,
  "docs/spec/ENVELOPE.md": MOVED_ENVELOPE.replace(
    "The receiver MUST reject",
    "The receiver SHOULD reject",
  ),
};

const CHANGED_SENTENCE =
  "The receiver MUST reject a frame whose tag does not verify, and it closes the channel.";

const RELAXED_SENTENCE = CHANGED_SENTENCE.replace("MUST", "SHOULD");

const NO_CHANGE = { reworded: [], dropped: [], added: [] };

const spec = (text) => new Map([["docs/spec/A.md", text]]);

const NEW_FILE = {
  "docs/spec/NEW.md": "Padding hides the length of a frame.\n",
};

describe("the units of a document", () => {
  it("joins a hard-wrapped paragraph and splits it into sentences", () => {
    const sentences = specUnits(HARD_WRAPPED)
      .filter((unit) => unit.kind === "sentence")
      .map((unit) => unit.text);
    expect(sentences).toEqual([
      "Every frame is sealed under the session key before it leaves the sender.",
      CHANGED_SENTENCE,
      "This holds only for frames after the handshake.",
      "A counter orders the frames, and a gap is fatal.",
      "The nonce is never reused.",
      "A silent peer is dropped after the idle bound.",
    ]);
  });

  it("compares a heading by its text, a table row by its cells, and a code block by its lines", () => {
    const units = specUnits(HARD_WRAPPED);
    expect(units).toContainEqual({ kind: "heading", text: "Envelope" });
    expect(units).toContainEqual({ kind: "table row", text: "tag | 16" });
    expect(units).toContainEqual({
      kind: "code line",
      text: '{ "version": 1 }',
    });
    expect(units).toContainEqual({
      kind: "front matter",
      text: 'title: "Channel security"',
    });
    expect(units.some((unit) => unit.text.includes("-----"))).toBe(false);
  });

  it("splits after closing punctuation and keeps a mid-sentence period", () => {
    expect(
      splitSentences('It ends here." Then (a 1.5 KiB cap.) And `x.` done.'),
    ).toEqual(['It ends here."', "Then (a 1.5 KiB cap.)", "And `x.`", "done."]);
  });
});

describe("the comparison", () => {
  it("finds no change in a move between files with a reflow to semantic line breaks", () => {
    withMove(PURE_MOVE, (dir) => {
      const comparison = compareRevisions(dir, null, "HEAD");
      expect(comparison.files.sort()).toEqual([
        "docs/spec/CHANNEL_SECURITY.md",
        "docs/spec/ENVELOPE.md",
      ]);
      expect(comparison.result).toEqual(NO_CHANGE);
    });
  });

  it("reports one changed word in a moved sentence as one reworded sentence", () => {
    withMove(ONE_WORD_CHANGED, (dir) => {
      expect(compareRevisions(dir, null, "HEAD").result).toEqual({
        ...NO_CHANGE,
        reworded: [
          {
            kind: "sentence",
            old: CHANGED_SENTENCE,
            text: RELAXED_SENTENCE,
            count: 1,
            oldFiles: new Set(["docs/spec/CHANNEL_SECURITY.md"]),
            files: new Set(["docs/spec/ENVELOPE.md"]),
          },
        ],
      });
    });
  });

  it("reports sentences sharing few words as one dropped and one added", () => {
    expect(
      compareSpecFiles(
        spec("Kept. A silent peer is dropped after the bound.\n"),
        spec("Kept. The nonce is never reused.\n"),
      ),
    ).toMatchObject({
      reworded: [],
      dropped: [{ text: "A silent peer is dropped after the bound." }],
      added: [{ text: "The nonce is never reused." }],
    });
  });

  it("joins the closest pair first and leaves the other unit added", () => {
    const old = "The key is stored in the folder the operator picks.";
    const close = "The key is stored in the folder the partner picks.";
    const further = "The key is stored in the first folder an operator names.";
    expect(
      compareSpecFiles(spec(`${old}\n`), spec(`${further} ${close}\n`)),
    ).toMatchObject({
      reworded: [{ old, text: close }],
      dropped: [],
      added: [{ text: further }],
    });
  });

  it("joins only units of one kind", () => {
    expect(
      compareSpecFiles(
        spec("# Keys rotate every day\n"),
        spec("Keys rotate every single day\n"),
      ),
    ).toMatchObject({
      reworded: [],
      dropped: [{ kind: "heading" }],
      added: [{ kind: "sentence" }],
    });
  });

  it("does not report a unit whose only change is a link target", () => {
    const base = new Map([
      [
        "docs/spec/A.md",
        "The cap is fixed (see [frame cap](#inbound-frame-size-bound)).\n\n| [cap](#cap) | 16 |\n",
      ],
    ]);
    const head = new Map([
      [
        "docs/spec/B.md",
        'The cap is fixed (see [frame cap](limits.md#inbound-frame-size-bound "Bounds")).\n\n| [cap](limits.md#cap) | 16 |\n',
      ],
    ]);
    expect(compareSpecFiles(base, head)).toEqual(NO_CHANGE);
  });

  it("reports a unit whose link text changed with its target", () => {
    const old = "The bounds are in [channel.md](channel.md#bounds).";
    const retargeted = "The bounds are in [limits.md](limits.md#bounds).";
    expect(
      compareSpecFiles(spec(`${old}\n`), spec(`${retargeted}\n`)),
    ).toMatchObject({ reworded: [{ old, text: retargeted }] });
  });

  it("compares link-shaped text in a code span or a code line whole", () => {
    expect(withoutLinkTargets("Write `[a](b)` or [a](b) or ![i](c.png).")).toBe(
      "Write `[a](b)` or [a]() or ![i]().",
    );
    expect(withoutLinkTargets("Nest [`x`](a.md#y) and [a](f(x).md).")).toBe(
      "Nest [`x`]() and [a]().",
    );
    expect(
      compareSpecFiles(spec("```\n[a](b)\n```\n"), spec("```\n[a](c)\n```\n")),
    ).toMatchObject({
      dropped: [{ kind: "code line", text: "[a](b)" }],
      added: [{ kind: "code line", text: "[a](c)" }],
    });
  });

  it("counts a sentence written twice as two units", () => {
    const once = spec("Kept.\n\nTwice.\n");
    const thrice = spec("Kept.\n\nTwice.\n\nTwice.\n\nTwice.\n");
    expect(compareSpecFiles(thrice, once).dropped).toMatchObject([
      { text: "Twice.", count: 2 },
    ]);
    expect(formatChanges(compareSpecFiles(once, thrice))).toEqual([
      "",
      "Added (2):",
      "  sentence (2 times) in docs/spec/A.md:",
      "    + Twice.",
    ]);
  });

  it("names only the file whose own copy of a sentence went or came", () => {
    const both = "It MUST reject.\n";
    const one = new Map([
      ["A.md", ""],
      ["B.md", both],
    ]);
    const two = new Map([
      ["A.md", both],
      ["B.md", both],
    ]);
    expect([...compareSpecFiles(two, one).dropped[0].files]).toEqual(["A.md"]);
    expect([...compareSpecFiles(one, two).added[0].files]).toEqual(["A.md"]);
  });

  it("rewords as many copies of a sentence as the other side holds", () => {
    const old = "The receiver MUST reject the frame.";
    const text = "The receiver SHOULD reject the frame.";
    expect(
      compareSpecFiles(spec(`${old}\n\n${old}\n`), spec(`${text}\n`)),
    ).toMatchObject({
      reworded: [{ old, text, count: 1 }],
      dropped: [{ text: old, count: 1 }],
      added: [],
    });
  });
});

describe("the command", () => {
  function runScript(dir, args = []) {
    return spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: dir,
      encoding: "utf8",
    });
  }

  const gitIn = (dir, args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

  it("prints the reworded, dropped and added sentences, and exits 0", () => {
    withMove(
      {
        "docs/spec/CHANNEL_SECURITY.md": HARD_WRAPPED.replace(
          "receiver MUST reject",
          "receiver SHOULD reject",
        ).replace("A silent peer is dropped after the idle bound.\n", ""),
        ...NEW_FILE,
      },
      (dir) => {
        const result = runScript(dir);
        expect(result.status, result.stderr).toBe(0);
        const range = `${gitIn(dir, ["rev-parse", "staging"])} and ${gitIn(dir, ["rev-parse", "HEAD"])}`;
        expect(result.stdout).toBe(
          `Spec sentences changed between ${range}:

Reworded (1):
  sentence in docs/spec/CHANNEL_SECURITY.md:
    - ${CHANGED_SENTENCE}
    + ${RELAXED_SENTENCE}

Dropped (1):
  sentence in docs/spec/CHANNEL_SECURITY.md:
    - A silent peer is dropped after the idle bound.

Added (1):
  sentence in docs/spec/NEW.md:
    + Padding hides the length of a frame.
`,
        );
      },
    );
  });

  it("names both files of a sentence reworded as it moved", () => {
    withMove(ONE_WORD_CHANGED, (dir) => {
      expect(runScript(dir).stdout).toContain(
        "sentence in docs/spec/CHANNEL_SECURITY.md -> docs/spec/ENVELOPE.md:",
      );
    });
  });

  it("prints one line for a move and for a branch that changed no spec file", () => {
    for (const [files, changed] of [
      [PURE_MOVE, 2],
      [{ "docs/OVERVIEW.md": "Outside the spec.\n" }, 0],
    ]) {
      withMove(files, (dir) => {
        const result = runScript(dir);
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toMatch(/^No spec sentence changed .*\n$/);
        expect(result.stdout).toContain(`docs/spec/: ${changed})`);
      });
    }
  });

  it("starts from the merge base by default, leaving out what staging gained since", () => {
    withMove(ONE_WORD_CHANGED, (dir) => {
      gitIn(dir, ["checkout", "-q", "staging"]);
      write(dir, NEW_FILE);
      commit(dir, "staging moves on");
      gitIn(dir, ["update-ref", "refs/remotes/origin/staging", "staging"]);
      gitIn(dir, ["checkout", "-q", "move"]);
      const byDefault = runScript(dir);
      expect(byDefault.stdout).toContain("Reworded (1):");
      expect(byDefault.stdout).not.toContain("Padding");
      expect(runScript(dir, ["--base", "staging"]).stdout).toContain(
        "- Padding hides the length of a frame.",
      );
    });
  });

  it("compares the base and head it is given, whatever is checked out", () => {
    withMove(ONE_WORD_CHANGED, (dir) => {
      write(dir, NEW_FILE);
      commit(dir, "fix");
      gitIn(dir, ["checkout", "-q", "staging"]);
      const { stdout } = runScript(dir, ["--base", "move~1", "--head", "move"]);
      expect(stdout).toContain("Added (1):");
      expect(stdout).not.toContain("Reworded");
      expect(runScript(dir, ["--head", "move"]).stdout).toContain(
        "Reworded (1):",
      );
    });
  });

  it("exits 2 on a revision it cannot read, given or by default", () => {
    withMove(ONE_WORD_CHANGED, (dir) => {
      for (const args of [
        ["--base", "no-such-ref"],
        ["--head", "no-such-ref"],
      ]) {
        const result = runScript(dir, args);
        expect(result.status, result.stdout).toBe(2);
        expect(result.stderr).toContain("no-such-ref does not name a commit");
      }
      gitIn(dir, ["update-ref", "-d", "refs/remotes/origin/staging"]);
      const result = runScript(dir);
      expect(result.status, result.stdout).toBe(2);
      expect(result.stderr).toContain("origin/staging does not name a commit");
    });
  });

  it("exits 2 on a spec file it cannot read", () => {
    withMove(ONE_WORD_CHANGED, (dir) => {
      const blob = gitIn(dir, ["rev-parse", "HEAD:docs/spec/ENVELOPE.md"]);
      rmSync(resolve(dir, ".git/objects", blob.slice(0, 2), blob.slice(2)));
      const result = runScript(dir);
      expect(result.status, result.stdout).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("Cannot compare the spec sentences:");
    });
  });

  it("exits 2 with its usage on an unknown option", () => {
    const result = runScript(ROOT, ["--list", "a.txt"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage:");
  });
});
