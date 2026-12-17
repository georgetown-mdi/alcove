import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Setup-AlcoveFileDrop.ps1 holds its own copies of three helpers that
// Start-Alcove.ps1 also holds: Start-Alcove.ps1 has to work when the setup
// script cannot be loaded, and the setup script runs alone, so neither can
// borrow from the other. Nothing else keeps the copies in step, so they are held
// here to the same answers.
//
// PowerShell does not run here, so the functions are not called. Each body is
// cut out of its file and the literals that decide its answers are compared:
// the phrases that mean a registry sent the wrong digest, the registry named
// Docker Hub, and which repositories each ALCOVE_IMAGE_REGISTRY value selects.
// The wording of the messages a function prints is not compared; it names the
// script it runs in.

const here = dirname(fileURLToPath(import.meta.url));
const directory = resolve(here, "../support/windows-network-filedrop");

const launcher = readFileSync(resolve(directory, "Start-Alcove.ps1"), "utf8");
const setup = readFileSync(
  resolve(directory, "Setup-AlcoveFileDrop.ps1"),
  "utf8",
);

// A function's text, from its `function` line to the closing brace in column 0.
const functionBody = (source, name) => {
  const found = new RegExp(
    `^function ${name} \\{\\r?\\n([\\s\\S]*?)^\\}`,
    "m",
  ).exec(source);
  if (found === null) throw new Error(`function ${name} not found`);
  return found[1];
};

// The comment block at the top of a function is prose that differs by script.
const withoutComment = (body) => body.replace(/<#[\s\S]*?#>/, "");

const PAIRS = {
  label: ["Get-RegistryLabel", "Get-SetupRegistryLabel"],
  candidates: ["Get-RepositoryCandidates", "Get-SetupRepositoryCandidates"],
  mismatch: ["Test-PullMismatch", "Test-SetupPullMismatch"],
};

const bodies = (pair) => ({
  launcher: withoutComment(functionBody(launcher, PAIRS[pair][0])),
  setup: withoutComment(functionBody(setup, PAIRS[pair][1])),
});

describe("the setup script's copies of Start-Alcove.ps1's image helpers", () => {
  it("read the same phrases as a pull that sent the wrong digest", () => {
    const { launcher: a, setup: b } = bodies("mismatch");
    const phrases = (body) => /-match '([^']+)'/.exec(body)?.[1];

    expect(phrases(a)).toBeDefined();
    expect(phrases(a)?.split("|").length).toBeGreaterThan(1);
    expect(phrases(b)).toBe(phrases(a));
  });

  it("name the same registry Docker Hub", () => {
    const { launcher: a, setup: b } = bodies("label");
    const pairs = (body) =>
      [...body.matchAll(/-eq '([^']+)'\)\s*\{\s*return '([^']+)'\s*\}/g)].map(
        (m) => [m[1], m[2]],
      );

    expect(pairs(a)).toEqual([["docker.io", "Docker Hub"]]);
    expect(pairs(b)).toEqual(pairs(a));
  });

  it("choose the same repositories for each ALCOVE_IMAGE_REGISTRY value", () => {
    const { launcher: a, setup: b } = bodies("candidates");
    // The two scripts name the parameters differently; each is reduced to the
    // repository it stands for.
    const role = (variable) =>
      /GhcrRepository$/.test(variable) ? "ghcr" : "dockerhub";
    const selections = (body) =>
      [
        ...body.matchAll(
          /'([^']*)'\s*\{\s*return @\{ Ok = \$true; Repositories = @\(([^)]*)\) \}\s*\}/g,
        ),
      ].map((m) => [
        m[1],
        m[2].split(",").map((variable) => role(variable.trim())),
      ]);

    expect(selections(a)).toEqual([
      ["", ["dockerhub", "ghcr"]],
      ["docker.io", ["dockerhub"]],
      ["ghcr.io", ["ghcr"]],
    ]);
    expect(selections(b)).toEqual(selections(a));

    for (const body of [a, b]) {
      expect(body).toContain("switch -CaseSensitive");
      expect(body).toContain("$env:ALCOVE_IMAGE_REGISTRY");
      expect(body).toContain("return @{ Ok = $false; Repositories = @() }");
      expect(body).toContain("[\\x00-\\x1f\\x7f]");
    }
  });
});
