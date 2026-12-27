import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HOOK = fileURLToPath(
  new URL("./block-zsh-only-syntax.mjs", import.meta.url),
);

// Run the hook as Claude Code does: a subprocess, the event on stdin.
function runHook(payload) {
  const { status, stderr } = spawnSync("node", [HOOK], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
  });
  return { status, stderr };
}

function verdict(command) {
  return runHook({ tool_name: "Bash", tool_input: { command } });
}

describe("block-zsh-only-syntax hook", () => {
  it.each([
    ["a flag group", "ls ${(f)files}", "${(f)"],
    ["a flag group in double quotes", 'for f in "${(@f)x}"; do :; done', "${("],
    ["a flag group on a substitution", 'a=("${(f)$(git ls-files)}")', "${(f)"],
    ["a flag with an argument", "echo ${(s:,:)x}", "${(s:,:)"],
    ["word splitting", "npx eslint $=files", "$=files"],
    ["word splitting in double quotes", 'ls "$=files"', "$=files"],
    ["word splitting in braces", "ls ${=files}", "${=files"],
    ["a nested expansion", "echo ${${path}##*/}", "${${path"],
    ["one after an escaped backslash", "echo \\\\${(f)x}", "${(f)"],
    ["one on a later line", "echo a\n# don't\nls $=x", "$=x"],
    ["one in a quoted substitution", 'echo "$(ls ${=x})"', "${=x"],
    ["one in a `sh -c` in double quotes", 'sh -c "ls ${=x}"', "${=x"],
    ["one in an unquoted heredoc", "cat <<E\n'${(U)x}'\nE", "${(U)"],
    ["one after a quoted heredoc", "cat <<'E'\nit's\nE\nls $=x", "$=x"],
  ])("refuses %s and names it", (_, command, form) => {
    const { status, stderr } = verdict(command);
    expect(status).toBe(2);
    expect(stderr).toContain("Blocked by block-zsh-only-syntax hook: ");
    expect(stderr).toContain(`\`${form}`);
    expect(stderr).toContain("while IFS= read -r f");
    expect(stderr).toContain("`xargs`");
    expect(stderr).toContain("script file");
  });

  it.each([
    ["the plain expansions", 'echo ${x#a} ${x%%:*} "${x:-y}" ${#x} ${x:-${y}}'],
    ["a substitution and arithmetic", 'echo "$(ls)" $((1 + (2))) $(ls)'],
    ["a flag's value", "cmd --flag=$x a=$b; a=$b"],
    ["single quotes", "echo '${(f)x}' '$=x' '${=x}' '${${x}}'"],
    ["awk in single quotes", "awk '{$1=x; $NF=y; print $=z}' file"],
    ["a script for another shell", "sh -c 'ls ${(f)x} $=x'"],
    ["a JavaScript template", "node -e 'console.log(`${(a, b)}`)'"],
    [
      "one inside a quoted substitution",
      `x="$(node -e 'console.log(\`\${(a, b)}\`)')"`,
    ],
    ["a quoted heredoc", "node - <<'E'\nlog(`${(a, b)} ${${x}}`)\nE"],
    ["a double-quoted delimiter", 'cat <<-"E"\n\t${(f)x}\n\tE'],
    ["an escaped delimiter", "cat <<\\E\n${(f)x}\nE"],
    [
      "a quoted heredoc in a substitution",
      "git commit -m \"$(cat <<'E'\nDon't use ${(f)x}\nE\n)\"",
    ],
    ["an escaped dollar", 'echo \\${(f)x} "\\$=x"'],
    ["a comment", "ls # not ${(f)x}\nls"],
    [
      "an apostrophe in a comment",
      "# don't\nnode -e 'console.log(`${(a, b)}`)'",
    ],
    ["the process id before an equals sign", "echo $$=x"],
    ["a dollar that ends a pattern", `grep -E "a$" b; grep $'\\t'=x "$"=y`],
    ["the forms left out", "echo $#x ${x:t} ${$(ls)#a} *(N)"],
  ])("allows %s", (_, command) => {
    expect(verdict(command)).toEqual({ status: 0, stderr: "" });
  });

  it("ignores another tool, an unreadable event and a missing command", () => {
    const prompt = { tool_name: "Agent", tool_input: { prompt: "ls $=x" } };
    for (const event of [prompt, "not json", { tool_name: "Bash" }]) {
      expect(runHook(event).status).toBe(0);
    }
  });
});
