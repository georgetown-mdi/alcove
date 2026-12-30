import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  expandableText,
  git,
  isBackgroundAmpersand,
  leadingCdDestination,
  peelCommandPrefix,
  peelHeredocs,
  readGitGlobalOptions,
  splitPipelines,
  splitSegments,
  splitStages,
  statementsOf,
  timeoutWrapper,
  timeoutWrapperSeconds,
  tokenize,
  tokenizeRaw,
} from "./shell.mjs";

const temporary = [];

afterEach(() => {
  while (temporary.length > 0) {
    rmSync(temporary.pop(), { recursive: true, force: true });
  }
});

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "hook-shell-"));
  temporary.push(dir);
  const run = (...args) => execFileSync("git", args, { cwd: dir });
  run("init", "-q", "-b", "primary");
  run("config", "user.email", "test@example.com");
  run("config", "user.name", "Test");
  run("commit", "-q", "--allow-empty", "-m", "Base commit");
  return dir;
}

describe("splitPipelines", () => {
  it("splits on &&, ||, a semicolon and a newline", () => {
    expect(splitPipelines("a && b || c; d\ne")).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });

  it("keeps a pipeline whole, pipe and all", () => {
    expect(splitPipelines("find . | xargs rm")).toEqual(["find . | xargs rm"]);
  });

  it("leaves a lone & inside the stage that holds it", () => {
    expect(splitPipelines("build 2>&1 & rm tree")).toEqual([
      "build 2>&1 & rm tree",
    ]);
  });

  it("leaves a subshell's brackets in place", () => {
    expect(splitPipelines("(cd other && rm -rf .)")).toEqual([
      "(cd other",
      "rm -rf .)",
    ]);
  });
});

describe("splitStages", () => {
  it("splits a pipeline on the pipe", () => {
    expect(splitStages("find . | xargs rm")).toEqual(["find .", "xargs rm"]);
  });
});

describe("splitSegments", () => {
  it("flattens every pipeline's stages into one list", () => {
    expect(splitSegments("a && find . | xargs rm; b")).toEqual([
      "a",
      "find .",
      "xargs rm",
      "b",
    ]);
  });

  // The two splitters compose into what a single flat regex would split on
  // in one pass, so a hook reading stages and a hook reading segments see the
  // same set.
  it("matches a single pass over every separator including the pipe", () => {
    const flat = (command) => command.split(/\s*(?:&&|\|\||[;|\n])\s*/);
    for (const command of [
      "a|b||c&&d;e\nf",
      "echo 2>&1 | grep x",
      "  git   status  ",
      "a || | b",
      "x='a|b' && rm y",
      "",
    ]) {
      expect(splitSegments(command)).toEqual(flat(command));
    }
  });
});

describe("peelCommandPrefix", () => {
  const peel = (line, options) => {
    const tokens = line.split(" ");
    const { assignments, index } = peelCommandPrefix(tokens, options);
    return { assignments, command: tokens.slice(index).join(" ") };
  };

  it("peels assignments, prefix words, and a prefix word's flags", () => {
    expect(peel("FOO=1 sudo env -i BAR=2 nohup rm -rf x")).toEqual({
      assignments: ["FOO=1", "BAR=2"],
      command: "rm -rf x",
    });
  });

  it("stops at a flag that no prefix word precedes", () => {
    expect(peel("-x rm y").command).toBe("-x rm y");
  });

  it("reads a flag's value as the command unless told otherwise", () => {
    expect(peel("sudo -u NAME rm y").command).toBe("NAME rm y");
    expect(
      peel("sudo -u NAME rm y", { isFlagValue: (token) => token === "NAME" })
        .command,
    ).toBe("rm y");
  });

  it("takes extra prefix words from the caller", () => {
    expect(peel("export FOO=1").command).toBe("export FOO=1");
    expect(peel("export FOO=1", { prefixWords: new Set(["export"]) })).toEqual({
      assignments: ["FOO=1"],
      command: "",
    });
  });
});

describe("readGitGlobalOptions", () => {
  const read = (line) => readGitGlobalOptions(line.split(" "));

  it("reads each value option's value in the separate spelling", () => {
    expect(
      read(
        "-C a -c k=v --git-dir g --work-tree w --namespace n --config-env e=V push x",
      ),
    ).toEqual({
      options: [
        { option: "-C", value: "a", attached: false },
        { option: "-c", value: "k=v", attached: false },
        { option: "--git-dir", value: "g", attached: false },
        { option: "--work-tree", value: "w", attached: false },
        { option: "--namespace", value: "n", attached: false },
        { option: "--config-env", value: "e=V", attached: false },
      ],
      subcommand: "push",
      args: ["x"],
    });
  });

  it("reads a value joined by '=' and takes no next word for it", () => {
    expect(read("--config-env=e=V --git-dir=g push")).toEqual({
      options: [
        { option: "--config-env", value: "e=V", attached: true },
        { option: "--git-dir", value: "g", attached: true },
      ],
      subcommand: "push",
      args: [],
    });
    expect(read("-C=a push").options).toEqual([
      { option: "-C", value: "a", attached: true },
    ]);
  });

  it("takes no value for an option outside the table", () => {
    expect(read("--no-pager --bare push origin")).toEqual({
      options: [
        { option: "--no-pager", value: undefined, attached: false },
        { option: "--bare", value: undefined, attached: false },
      ],
      subcommand: "push",
      args: ["origin"],
    });
  });

  it("has no subcommand when the words run out", () => {
    expect(read("-C")).toEqual({
      options: [{ option: "-C", value: undefined, attached: false }],
      subcommand: undefined,
      args: [],
    });
    expect(readGitGlobalOptions([]).subcommand).toBeUndefined();
  });

  // The table is checked against real git: git finds its subcommand where the
  // reader does, in both spellings, and refuses `-C` and `-c` joined by `=`.
  it("finds the subcommand where real git does", () => {
    const dir = makeRepo();
    const runGit = (words) =>
      spawnSync("git", words, { cwd: dir, encoding: "utf8" });
    const subcommand = ["rev-parse", "--abbrev-ref", "HEAD"];
    for (const options of [
      ["-C", "."],
      ["-c", "core.pager=cat"],
      ["--git-dir", ".git"],
      ["--git-dir=.git"],
      ["--work-tree", "."],
      ["--work-tree=."],
      ["--namespace", "n"],
      ["--namespace=n"],
      ["--config-env", "core.pager=HOME"],
      ["--config-env=core.pager=HOME"],
    ]) {
      const words = [...options, ...subcommand];
      expect(readGitGlobalOptions(words).subcommand, words.join(" ")).toBe(
        "rev-parse",
      );
      const run = runGit(words);
      expect(run.status, `${words.join(" ")}: ${run.stderr}`).toBe(0);
      expect(run.stdout.trim()).toBe("primary");
    }
    for (const joined of ["-C=.", "-c=core.pager=cat"]) {
      expect(runGit([joined, ...subcommand]).status, joined).not.toBe(0);
    }
  });
});

describe("timeoutWrapperSeconds", () => {
  const seconds = (line) => timeoutWrapperSeconds(line.split(" "));

  it("reads each unit timeout takes, a bare number as seconds", () => {
    expect(seconds("timeout 90 npm test")).toBe(90);
    expect(seconds("timeout 90s npm test")).toBe(90);
    expect(seconds("timeout 1.5m npm test")).toBe(90);
    expect(seconds("timeout 2h npm test")).toBe(7200);
    expect(seconds("timeout 1d npm test")).toBe(86400);
    expect(seconds("gtimeout .5 npm test")).toBe(0.5);
  });

  it("returns zero as zero", () => {
    expect(seconds("timeout 0 npm test")).toBe(0);
    expect(seconds("timeout 0m npm test")).toBe(0);
  });

  it("skips options, a value-taking one with its value, and counts no grace", () => {
    expect(seconds("timeout -k 3600 -s KILL 30 npm test")).toBe(30);
    expect(seconds("timeout --kill-after=1h --foreground 30 npm test")).toBe(
      30,
    );
  });

  it("is undefined with no wrapper, no duration, or nothing to bound", () => {
    expect(seconds("npm test")).toBeUndefined();
    expect(seconds("env timeout 30 npm test")).toBeUndefined();
    expect(seconds("timeout soon npm test")).toBeUndefined();
    expect(seconds("timeout 30")).toBeUndefined();
    expect(seconds("timeout -s")).toBeUndefined();
  });
});

describe("timeoutWrapper", () => {
  it("gives the index of the wrapped command past the options", () => {
    expect(
      timeoutWrapper(["timeout", "-k", "5", "10m", "npm", "test"]),
    ).toEqual({ seconds: 600, commandIndex: 4 });
    expect(timeoutWrapper(["npm", "test"])).toBeUndefined();
  });

  it("takes a variable as a duration of unknown seconds", () => {
    for (const duration of ["$T", "${T}", "${T}s", "${T:-600}"]) {
      const words = ["timeout", duration, "npm", "test"];
      expect(timeoutWrapper(words), duration).toEqual({
        seconds: undefined,
        commandIndex: 2,
      });
    }
    expect(timeoutWrapper(["timeout", "$T"])).toBeUndefined();
  });
});

describe("isBackgroundAmpersand", () => {
  it("tells a backgrounding ampersand from the operators that hold one", () => {
    const backgrounding = (text) =>
      [...text].flatMap((_, at) => (isBackgroundAmpersand(text, at) ? at : []));
    expect(backgrounding("a & b")).toEqual([2]);
    expect(backgrounding("a 2>&1& b")).toEqual([6]);
    for (const text of [
      "a && b",
      "a 2>&1",
      "a &> f",
      "a >& f",
      "a |& b",
      "a <&3",
    ])
      expect(backgrounding(text), text).toEqual([]);
  });
});

describe("statementsOf", () => {
  const read = (command) =>
    statementsOf(command).map(({ text, terminator }) => [
      text.trim(),
      terminator,
    ]);

  it("splits on every operator and states which one ended each statement", () => {
    expect(read("a && b || c | d |& e; f & g\nh")).toEqual([
      ["a", "&&"],
      ["b", "||"],
      ["c", "|"],
      ["d", "|&"],
      ["e", ";"],
      ["f", "&"],
      ["g", "\n"],
      ["h", ""],
    ]);
  });

  it("leaves quoted, escaped, redirecting and commented operators alone", () => {
    expect(read("echo 'a & b; c' \"d | e\" f\\;g 2>&1 &> h # i & j")).toEqual([
      ["echo 'a & b; c' \"d | e\" f\\;g 2>&1 &> h", ""],
    ]);
  });

  it("reads arithmetic as part of one statement", () => {
    for (const command of [
      "x=$(( a & b ))",
      "(( n & 1 ))",
      "x=$(((a & b) | c))",
      "for ((i = 0; i < 3; i++))",
    ]) {
      expect(read(command)).toEqual([[command, ""]]);
    }
    expect(read("x=$((a & b)) & c")).toEqual([
      ["x=$((a & b))", "&"],
      ["c", ""],
    ]);
  });

  it("splits a group that opens inside another group", () => {
    expect(read("((a &); b)")).toEqual([
      ["((a", "&"],
      [")", ";"],
      ["b)", ""],
    ]);
  });

  it("states where each statement stands in the command", () => {
    const command = "aa && bb & cc";
    expect(
      statementsOf(command).map(({ from, to }) => command.slice(from, to)),
    ).toEqual(["aa ", " bb ", " cc"]);
  });
});

describe("expandableText", () => {
  it.each([
    ["a single-quoted span", "a '$x' b", "a '' b"],
    ["an apostrophe in double quotes", `"it's $x"`, `"it's $x"`],
    ["an escaped quote", "\\'$x\\'", "\\'$x\\'"],
    ["an escape in double quotes", '"\\"$x" \'$y\'', '"\\"$x" \'\''],
    ["a comment", "a # don't $x\nb $y", "a \nb $y"],
    ["a comment that ends the text", "a # $x", "a "],
    ["a `#` inside a word or a string", 'a#$x "b # $y"', 'a#$x "b # $y"'],
    [
      "single quotes in a quoted substitution",
      `"$(echo '$x' "$y")" '$z'`,
      `"$(echo '' "$y")" ''`,
    ],
    ["a parenthesis in a string", `"(it's) $x" '$y'`, `"(it's) $x" ''`],
    ["arithmetic in a string", `"$((1 + (2)))'$x'"`, `"$((1 + (2)))'$x'"`],
    ["an unclosed quote", "a '$x", "a ''"],
  ])("reads %s", (_, command, text) => {
    expect(expandableText(command)).toBe(text);
  });
});

describe("peelHeredocs", () => {
  it("takes each body out of the command, whatever its delimiter's form", () => {
    const { skeleton, bodies } = peelHeredocs(
      "cat <<'A' > x\none & two\nA\ncat <<-B\n\tthree\n\tB\necho done",
    );
    expect(bodies).toEqual(["one & two", "\tthree"]);
    expect(skeleton).not.toMatch(/two|three/);
    expect(skeleton).toContain("echo done");
  });

  it("leaves a heredoc that never closes in the text", () => {
    expect(peelHeredocs("cat <<EOF\nbody").skeleton).toBe("cat <<EOF\nbody");
  });
});

describe("tokenize", () => {
  it("splits on whitespace", () => {
    expect(tokenize("rm -rf  node_modules")).toEqual([
      "rm",
      "-rf",
      "node_modules",
    ]);
  });

  it("keeps a quoted span whole and strips its quotes", () => {
    expect(tokenize(`rm "a file" 'b file'`)).toEqual([
      "rm",
      "a file",
      "b file",
    ]);
  });

  it("strips an inner quote as well as an outer pair", () => {
    expect(tokenize("push HEAD:'staging'")).toEqual(["push", "HEAD:staging"]);
    expect(tokenize('r"m" x')).toEqual(["rm", "x"]);
  });

  it("reads an empty segment as no words", () => {
    expect(tokenize("   ")).toEqual([]);
  });
});

describe("tokenizeRaw", () => {
  it("splits the same words and leaves every quote on them", () => {
    expect(tokenizeRaw(`gh pr create --title "Don't stop"`)).toEqual([
      "gh",
      "pr",
      "create",
      "--title",
      `"Don't stop"`,
    ]);
  });

  it("reads an empty segment as no words", () => {
    expect(tokenizeRaw("   ")).toEqual([]);
  });

  // A caller reading a word two ways -- matching on the stripped word and
  // measuring the raw one -- pairs them by position, which holds only while the
  // two tokenizers split a segment into the same number of words.
  it("splits a segment into as many words as tokenize does", () => {
    for (const segment of [
      `gh pr create --title "Don't stop"`,
      `"gh" pr "create" "--title" 'a b'`,
      `gh pr edit 928 -t"x y" --body ""`,
      "rm -rf  node_modules",
      "   ",
    ]) {
      expect(tokenizeRaw(segment), segment).toHaveLength(
        tokenize(segment).length,
      );
    }
  });
});

describe("leadingCdDestination", () => {
  const FROM = "/repo/.claude/worktrees/agent-a";

  it("resolves a one-argument cd against the directory of the call", () => {
    expect(leadingCdDestination("cd /tmp/tree && npm test", FROM)).toBe(
      "/tmp/tree",
    );
    expect(leadingCdDestination("cd ../agent-b", FROM)).toBe(
      "/repo/.claude/worktrees/agent-b",
    );
    expect(leadingCdDestination("cd -- 'packages/exchange'", FROM)).toBe(
      `${FROM}/packages/exchange`,
    );
  });

  it("substitutes the two-argument form into the pathname", () => {
    expect(leadingCdDestination("cd agent-a agent-b", FROM)).toBe(
      "/repo/.claude/worktrees/agent-b",
    );
    expect(leadingCdDestination("cd a b", FROM)).toBe(
      "/repo/.clbude/worktrees/agent-a",
    );
  });

  it("reads only a cd standing first in the command", () => {
    expect(leadingCdDestination("npm test && cd /tmp/tree", FROM)).toBeNull();
    expect(leadingCdDestination("echo cd /tmp/tree", FROM)).toBeNull();
    expect(leadingCdDestination("(cd /tmp/tree && npm test)", FROM)).toBeNull();
  });

  // The one-argument form resolves whatever text it is given, so a caller sees a
  // path the shell would never visit rather than a lie about where it went.
  it("expands nothing in a one-argument target", () => {
    expect(leadingCdDestination("cd $TREE", FROM)).toBe(`${FROM}/$TREE`);
    expect(leadingCdDestination("cd ~/tree", FROM)).toBe(`${FROM}/~/tree`);
  });

  it("gives up on a destination it cannot compute", () => {
    expect(leadingCdDestination("cd", FROM)).toBeNull();
    expect(leadingCdDestination("cd -", FROM)).toBeNull();
    expect(leadingCdDestination("cd -2", FROM)).toBeNull();
    expect(leadingCdDestination("cd +1", FROM)).toBeNull();
    expect(leadingCdDestination("cd agent-a ~/b", FROM)).toBeNull();
    expect(leadingCdDestination("cd absent agent-b", FROM)).toBeNull();
    expect(leadingCdDestination("cd one two three", FROM)).toBeNull();
    expect(leadingCdDestination("cd /repo relative", FROM)).toBeNull();
  });
});

describe("git", () => {
  it("returns trimmed stdout", () => {
    const dir = makeRepo();
    expect(git(["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"])).toBe(
      "primary",
    );
  });

  it("runs in the directory the caller names", () => {
    const dir = makeRepo();
    expect(git(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: dir })).toBe(
      "primary",
    );
  });

  it("returns nothing when git exits non-zero", () => {
    const dir = makeRepo();
    expect(git(["-C", dir, "rev-parse", "--verify", "--quiet", "nope"])).toBe(
      null,
    );
  });

  it("returns nothing outside a repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "hook-shell-bare-"));
    temporary.push(dir);
    expect(git(["-C", dir, "rev-parse", "--show-toplevel"])).toBeNull();
  });

  it("returns nothing when the directory is gone", () => {
    expect(
      git(["rev-parse", "HEAD"], { cwd: join(tmpdir(), "hook-shell-absent") }),
    ).toBeNull();
  });
});
