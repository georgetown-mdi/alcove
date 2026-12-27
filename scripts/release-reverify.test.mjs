import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  lowestSupportedMajor,
  outputLines,
  publishedNotes,
  reverify,
  runReadBack,
  supportedReleases,
} from "./release-reverify.mjs";

// GitHub Releases as the REST API lists them, reduced to the fields read.
const release = (tag_name, { draft = false } = {}) => ({
  tag_name,
  draft,
  prerelease: tag_name.includes("-"),
});

describe("the releases the re-check reads", () => {
  it("is every published release while no final release above 0.x is out", () => {
    expect(lowestSupportedMajor([])).toBe(0);
    expect(lowestSupportedMajor(["0.9.0-beta.1", "1.0.0-rc.1"])).toBe(0);
    expect(lowestSupportedMajor(["0.9.0", "0.10.0"])).toBe(0);
    expect(
      supportedReleases([
        release("v0.9.0-beta.1"),
        release("v0.9.0"),
        release("v1.0.0-beta.1"),
      ]),
    ).toEqual(["0.9.0-beta.1", "0.9.0", "1.0.0-beta.1"]);
  });

  it("drops 0.x once a 1.x final release is out, since 0.x is not a previous major", () => {
    expect(lowestSupportedMajor(["0.9.0", "1.0.0"])).toBe(1);
    expect(
      supportedReleases([
        release("v0.9.0"),
        release("v1.0.0"),
        release("v1.1.0-rc.1"),
      ]),
    ).toEqual(["1.0.0", "1.1.0-rc.1"]);
  });

  it("is the current and the previous major, with a prerelease of a later major", () => {
    expect(lowestSupportedMajor(["1.4.2", "2.0.0", "3.0.0-beta.1"])).toBe(1);
    expect(
      supportedReleases([
        release("v3.0.0-beta.1"),
        release("v2.1.0"),
        release("v1.4.2"),
        release("v2.0.0"),
        release("v0.9.0"),
        release("v3.0.0"),
      ]),
    ).toEqual(["2.0.0", "2.1.0", "3.0.0-beta.1", "3.0.0"]);
  });

  it("reads published releases on a release tag alone, in version order", () => {
    expect(
      supportedReleases([
        release("v0.9.1"),
        release("v0.9.0-rc.1"),
        release("v0.9.0-beta.2"),
        release("v0.9.0", { draft: true }),
        release("v0.1.0", { draft: true }),
        release("engine-v2.0.6-alcove.5"),
        release("hosted-web-main-deploy"),
        release("v2.0.6-alcove.4"),
        release("0.9.2"),
      ]),
    ).toEqual(["0.9.0-beta.2", "0.9.0-rc.1", "0.9.1"]);
  });

  it("does not count a draft final release toward the current major", () => {
    expect(
      supportedReleases([
        release("v0.9.0"),
        release("v1.0.0", { draft: true }),
      ]),
    ).toEqual(["0.9.0"]);
  });
});

describe("the record each release is compared with", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is the notes of the published release on that version's tag", () => {
    const releases = [
      { ...release("v0.9.0", { draft: true }), body: "a draft" },
      { ...release("v0.9.0"), body: "the notes" },
      { ...release("v0.9.1"), body: null },
    ];
    expect(publishedNotes(releases, "0.9.0")).toBe("the notes");
    expect(publishedNotes(releases, "0.9.1")).toBe("");
    expect(publishedNotes(releases, "0.9.2")).toBe("");
  });

  it("reaches the read-back in a file, without the token that listed the releases", () => {
    vi.stubEnv("GH_TOKEN", "t0k");
    vi.stubEnv("GITHUB_TOKEN", "t0k");
    const runs = [];
    const outcome = runReadBack(
      "0.9.0",
      "the notes",
      (_node, args, { env }) => {
        runs.push([args.slice(1, 4), readFileSync(args[4], "utf8")]);
        expect(env.GH_TOKEN).toBeUndefined();
        expect(env.GITHUB_TOKEN).toBeUndefined();
        return { status: 0 };
      },
    );
    expect(runs).toEqual([[["--version", "0.9.0", "--record"], "the notes"]]);
    expect(outcome).toEqual({ status: 0, failed: [], incomplete: [] });
  });
});

describe("the read-back's failed output", () => {
  it("is the lines between the delimiters of its own name", () => {
    const text = [
      "other=1",
      "failed<<FAILED_x",
      "tag ghcr.io/a:1.2.3",
      "signature ghcr.io/a@sha256:00",
      "FAILED_x",
      "",
    ].join("\n");
    expect(outputLines(text, "failed")).toEqual([
      "tag ghcr.io/a:1.2.3",
      "signature ghcr.io/a@sha256:00",
    ]);
  });

  it("is empty when the read-back set none", () => {
    expect(outputLines("", "failed")).toEqual([]);
    expect(outputLines("failed<<X\ntag a\n", "failed")).toEqual([]);
  });
});

describe("the re-check", () => {
  const readBack = (outcomes) => (version) =>
    outcomes[version] ?? { status: 0, failed: [], incomplete: [] };

  it("passes when every release passes, reading each in turn", () => {
    const read = [];
    const outcome = reverify(["0.9.0", "0.9.1"], (version) => {
      read.push(version);
      return { status: 0, failed: [], incomplete: [] };
    });
    expect(read).toEqual(["0.9.0", "0.9.1"]);
    expect(outcome).toEqual({ exitCode: 0, failed: [], errors: [] });
  });

  it("names each failed check under its release's tag, and goes on to the next release", () => {
    const outcome = reverify(
      ["0.9.0", "0.9.1", "0.9.2"],
      readBack({
        "0.9.0": {
          status: 1,
          failed: ["tag docker.io/gumdi/alcove:0.9.0", "signature x@sha256:0"],
          incomplete: [],
        },
        "0.9.2": { status: 1, failed: ["tag ghcr.io/a:0.9.2"], incomplete: [] },
      }),
    );
    expect(outcome.exitCode).toBe(1);
    expect(outcome.failed).toEqual([
      "v0.9.0 tag docker.io/gumdi/alcove:0.9.0",
      "v0.9.0 signature x@sha256:0",
      "v0.9.2 tag ghcr.io/a:0.9.2",
    ]);
    expect(outcome.errors).toEqual([
      "2 of 3 releases failed their verification: v0.9.0, v0.9.2. What to do: docs/RELEASES.md, The post-release checks.",
    ]);
  });

  it("reports a release whose read-back exited non-zero naming no failed check as a run failure", () => {
    const outcome = reverify(
      ["0.9.0"],
      readBack({ "0.9.0": { status: 1, failed: [], incomplete: [] } }),
    );
    expect(outcome.exitCode).toBe(1);
    expect(outcome.failed).toEqual([
      "v0.9.0 run The run stopped before it finished the verification, so it did not show the release to pass or fail. The run's log, linked above, says where it stopped.",
    ]);
    expect(outcome.errors).toEqual([
      "The verification of release 0.9.0 exited 1 and named no failed check. Its log above says where it stopped.",
    ]);
  });

  it("reports a timeout and a pull-limit refusal as run failures, not failed checks", () => {
    const outcome = reverify(
      ["0.9.0", "0.9.1"],
      readBack({
        "0.9.0": {
          status: 1,
          failed: [],
          incomplete: [
            "tag docker.io/gumdi/alcove:0.9.0 timed out",
            "signature ghcr.io/a@sha256:0 refused under the registry's pull limit",
          ],
        },
      }),
    );
    expect(outcome.exitCode).toBe(1);
    expect(outcome.failed).toEqual([
      "v0.9.0 run The tag check of docker.io/gumdi/alcove:0.9.0 did not complete (timed out), so it says nothing about the release. The run's log, linked above, has the detail.",
      "v0.9.0 run The signature check of ghcr.io/a@sha256:0 did not complete (refused under the registry's pull limit), so it says nothing about the release. The run's log, linked above, has the detail.",
    ]);
    expect(outcome.errors).toEqual([
      "The run did not complete the verification of 1 of 2 releases: v0.9.0. A timeout or a pull-limit refusal says nothing about a release; run the verification again later. What to do: docs/RELEASES.md, The post-release checks.",
    ]);
  });

  it("names a release with a failed check and one that did not complete apart, so each reaches its own issue", () => {
    const outcome = reverify(
      ["0.9.0", "0.9.1", "0.9.2"],
      readBack({
        "0.9.0": { status: 1, failed: ["tag ghcr.io/a:0.9.0"], incomplete: [] },
        "0.9.1": { status: 2, failed: [], incomplete: [] },
        "0.9.2": {
          status: 1,
          failed: ["signature ghcr.io/a@sha256:2"],
          incomplete: ["tag docker.io/a:0.9.2 timed out"],
        },
      }),
    );
    expect(outcome.exitCode).toBe(1);
    expect(
      outcome.failed.map((line) => line.split(" ").slice(0, 2).join(" ")),
    ).toEqual(["v0.9.0 tag", "v0.9.1 run", "v0.9.2 signature", "v0.9.2 run"]);
    expect(outcome.errors.slice(1)).toEqual([
      "2 of 3 releases failed their verification: v0.9.0, v0.9.2. What to do: docs/RELEASES.md, The post-release checks.",
      "The run did not complete the verification of 1 of 3 releases: v0.9.2. A timeout or a pull-limit refusal says nothing about a release; run the verification again later. What to do: docs/RELEASES.md, The post-release checks.",
    ]);
  });

  it("fails when no release was found, rather than passing on nothing read", () => {
    const outcome = reverify([], () => {
      throw new Error("read a release");
    });
    expect(outcome.exitCode).toBe(1);
    expect(outcome.errors[0]).toContain(
      "No published release in a supported major was found",
    );
  });
});
