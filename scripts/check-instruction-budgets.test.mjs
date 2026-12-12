import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BUDGETS, budgetViolation } from "./check-instruction-budgets.mjs";

const here = dirname(fileURLToPath(import.meta.url));

describe("the instruction-file byte budgets", () => {
  it("budgets CLAUDE.md and the orchestration ruleset at their ruled ceilings", () => {
    expect(BUDGETS.map(({ file, ceiling }) => [file, ceiling])).toEqual([
      ["CLAUDE.md", 14400],
      [".claude/orchestration/ruleset.md", 29843],
    ]);
  });

  describe.each(BUDGETS)("$file", (budget) => {
    it("passes on the real file", () => {
      const bytes = Buffer.byteLength(
        readFileSync(resolve(here, "..", budget.file)),
      );
      expect(budgetViolation(budget, bytes)).toBeNull();
    });

    it("allows a file exactly at the ceiling", () => {
      expect(budgetViolation(budget, budget.ceiling)).toBeNull();
    });

    it("fails one byte over, naming the file and the overage", () => {
      const violation = budgetViolation(budget, budget.ceiling + 1);
      expect(violation).toContain(
        `${budget.file} is ${budget.ceiling + 1} bytes`,
      );
      expect(violation).toContain(`${budget.ceiling}-byte budget by 1.`);
    });

    it("directs the overflow to relocation rather than deletion", () => {
      const violation = budgetViolation(budget, budget.ceiling + 500);
      expect(violation).toContain("Relocate");
      expect(violation).toContain("by 500.");
      expect(violation).toContain("Do not delete a rule");
    });

    // The budget is a claim about bytes on disk, not characters: a multi-byte
    // character costs what it costs. Measuring the string length instead would
    // report a file over the budget as fitting.
    it("measures bytes, not characters", () => {
      const text = "é".repeat(budget.ceiling);
      expect(Buffer.byteLength(text)).toBeGreaterThan(text.length);
      expect(budgetViolation(budget, Buffer.byteLength(text))).not.toBeNull();
    });
  });

  it("names each file's own relocation targets", () => {
    const [claudeMd, ruleset] = BUDGETS;
    expect(budgetViolation(claudeMd, claudeMd.ceiling + 1)).toContain(
      "the matching docs/ tier",
    );
    const rulesetMessage = budgetViolation(ruleset, ruleset.ceiling + 1);
    expect(rulesetMessage).toContain(".claude/commands/");
    expect(rulesetMessage).toContain("header of the hook");
    expect(rulesetMessage).toContain("CLAUDE.md or CONTRIBUTING.md");
    expect(rulesetMessage).not.toContain("docs/ tier");
  });

  describe("the command line", () => {
    const script = resolve(here, "check-instruction-budgets.mjs");
    const run = (...args) =>
      spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

    it("checks every budgeted file when none is named", () => {
      const result = run();
      expect(result.status).toBe(0);
      for (const { file } of BUDGETS) expect(result.stdout).toContain(file);
    });

    it("checks only the file it is given", () => {
      const result = run(".claude/orchestration/ruleset.md");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(".claude/orchestration/ruleset.md");
      expect(result.stdout).not.toContain("CLAUDE.md budget");
    });

    it("refuses a file with no budget", () => {
      const result = run("README.md");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("No byte budget for README.md");
    });
  });
});
