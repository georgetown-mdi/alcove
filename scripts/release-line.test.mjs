import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  hasFinalRelease,
  releaseLine,
  releasesFromApi,
  tagsFromLsRemote,
} from "./release-line.mjs";
import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const SCRIPT = resolve(here, "release-line.mjs");

const noReleasesRead = () => {
  throw new Error("read the releases for a final tag");
};
const isOnNewestReleaseLine = (tag, tags) =>
  releaseLine(tag, tags, noReleasesRead).newest;

// GitHub Releases as the REST API lists them, reduced to the fields read.
const published = (tag_name, prerelease) => ({
  tag_name,
  draft: false,
  prerelease,
});
const PRERELEASES_ONLY = [
  published("v0.9.0-beta.1", true),
  published("hosted-web-main-deploy", true),
  published("broker-core-build", true),
];
const WITH_FINAL = [...PRERELEASES_ONLY, published("v1.0.0", false)];
// The repository's tags with the pushed `v0.1.0` tag, which has no release.
const TAGS_WITH_V010 = [
  "broker-core-build",
  "hosted-web-main-deploy",
  "v0.1.0",
  "v0.9.0-beta.1",
  "v0.9.0-beta.2",
];

describe("whether a release tag is on the newest release line", () => {
  it("is for a tag naming the highest release version", () => {
    expect(
      isOnNewestReleaseLine("v2.1.0", ["v1.4.2", "v2.0.0", "v2.0.1", "v2.1.0"]),
    ).toBe(true);
  });

  it("is not for a hotfix on the previous major", () => {
    expect(
      isOnNewestReleaseLine("v1.4.3", ["v1.4.2", "v1.4.3", "v2.0.0"]),
    ).toBe(false);
  });

  it("is not for a patch on an older minor of the same major", () => {
    expect(isOnNewestReleaseLine("v2.0.2", ["v2.0.2", "v2.1.0"])).toBe(false);
  });

  it("orders by version, not by the text of the tag", () => {
    expect(isOnNewestReleaseLine("v1.10.0", ["v1.9.9", "v1.10.0"])).toBe(true);
    expect(isOnNewestReleaseLine("v1.9.9", ["v1.9.9", "v1.10.0"])).toBe(false);
  });

  it("does not count a pre-release tag as a newer line", () => {
    expect(isOnNewestReleaseLine("v1.4.0", ["v1.4.0", "v2.0.0-rc.1"])).toBe(
      true,
    );
    expect(
      isOnNewestReleaseLine("v0.9.0", [
        "v0.9.0-beta.1",
        "v0.9.0",
        "v1.0.0-rc.1",
      ]),
    ).toBe(true);
  });

  it("is a release, not a prerelease, for a vX.Y.Z tag, and moves latest on the newest line alone", () => {
    expect(releaseLine("v0.9.0", ["v0.9.0"], noReleasesRead)).toEqual({
      newest: true,
      prerelease: false,
      movesLatest: true,
    });
    expect(releaseLine("v1.4.3", ["v1.4.3", "v2.0.0"], noReleasesRead)).toEqual(
      {
        newest: false,
        prerelease: false,
        movesLatest: false,
      },
    );
  });

  it("moves latest down for a first final release below a published prerelease", () => {
    expect(
      releaseLine("v0.9.0", ["v1.0.0-rc.1", "v0.9.0"], noReleasesRead),
    ).toEqual({
      newest: true,
      prerelease: false,
      movesLatest: true,
    });
  });

  it("is a prerelease never on the newest line", () => {
    for (const tag of ["v0.9.0-beta.1", "v0.9.0-rc.1", "v10.0.0-rc.12"]) {
      for (const releases of [[], WITH_FINAL]) {
        expect(releaseLine(tag, [tag], () => releases)).toMatchObject({
          newest: false,
          prerelease: true,
        });
      }
    }
  });

  it("is for the first release, with no other release tag", () => {
    expect(isOnNewestReleaseLine("v0.1.0", ["v0.1.0"])).toBe(true);
    expect(isOnNewestReleaseLine("v0.1.0", [])).toBe(true);
  });

  it("ignores every tag that is not a release tag", () => {
    expect(
      isOnNewestReleaseLine("v0.2.0", [
        "broker-core-build",
        "hosted-web-main-deploy",
        "v9",
        "v0.2.0",
      ]),
    ).toBe(true);
  });

  it("refuses a tag that names no release version", () => {
    for (const tag of [
      "v0.9.0-beta",
      "v0.9.0-beta1",
      "v0.9.0-alpha.1",
      "v0.9.0-rc.0",
      "v0.9.0-rc.01",
      "v0.9.0-rc.1.2",
      "v2.0.0-rc1",
      "hosted-web-main-deploy",
      "",
    ]) {
      expect(() => isOnNewestReleaseLine(tag, ["v1.0.0"])).toThrow(
        /is not a release tag/,
      );
    }
  });
});

describe("whether a prerelease moves `latest`", () => {
  const movesLatest = (tag, tags, releases) =>
    releaseLine(tag, tags, () => releases).movesLatest;

  it("does while no final release is published", () => {
    expect(movesLatest("v0.9.0-beta.2", TAGS_WITH_V010, PRERELEASES_ONLY)).toBe(
      true,
    );
    expect(movesLatest("v0.9.0-beta.1", ["v0.9.0-beta.1"], [])).toBe(true);
  });

  it("does not once a final release is published", () => {
    expect(
      movesLatest("v1.1.0-rc.1", [...TAGS_WITH_V010, "v1.0.0"], WITH_FINAL),
    ).toBe(false);
    expect(movesLatest("v0.9.0-beta.2", TAGS_WITH_V010, WITH_FINAL)).toBe(
      false,
    );
  });

  it("does with only the pushed v0.1.0 tag, which has no release", () => {
    expect(movesLatest("v0.9.0-beta.2", TAGS_WITH_V010, [])).toBe(true);
    expect(
      movesLatest("v0.9.0-beta.2", TAGS_WITH_V010, [
        { tag_name: "v0.1.0", draft: true, prerelease: false },
      ]),
    ).toBe(true);
  });

  it("does not below a release tag of a higher version", () => {
    expect(movesLatest("v0.9.0-beta.1", TAGS_WITH_V010, [])).toBe(false);
    expect(movesLatest("v0.9.0-beta.3", ["v0.9.0-rc.1"], [])).toBe(false);
    expect(movesLatest("v0.9.0-rc.2", ["v0.9.0-rc.10"], [])).toBe(false);
    expect(movesLatest("v0.9.0-rc.1", ["v0.9.0"], [])).toBe(false);
    expect(movesLatest("v0.9.0-rc.1", ["v0.10.0-beta.1"], [])).toBe(false);
  });

  it("does at the highest release tag, a re-run of it included", () => {
    expect(movesLatest("v0.9.0-rc.1", ["v0.9.0-beta.9", "v0.8.5"], [])).toBe(
      true,
    );
    expect(movesLatest("v0.9.0-rc.10", ["v0.9.0-rc.9"], [])).toBe(true);
    expect(movesLatest("v0.9.0-rc.1", ["v0.9.0-rc.1"], [])).toBe(true);
  });

  it("reads the releases for a prerelease alone", () => {
    let reads = 0;
    const counted = () => {
      reads += 1;
      return [];
    };
    releaseLine("v1.0.0", ["v1.0.0"], counted);
    expect(reads).toBe(0);
    releaseLine("v1.0.0-rc.1", ["v1.0.0-rc.1"], counted);
    expect(reads).toBe(1);
  });
});

describe("whether the repository has a final release", () => {
  it("counts a published release on a final tag", () => {
    expect(hasFinalRelease(WITH_FINAL)).toBe(true);
  });

  it("counts no draft, no prerelease, and no release on another tag", () => {
    expect(hasFinalRelease([])).toBe(false);
    expect(hasFinalRelease(PRERELEASES_ONLY)).toBe(false);
    expect(
      hasFinalRelease([
        { tag_name: "v1.0.0", draft: true, prerelease: false },
        { tag_name: "v1.0.0", draft: false, prerelease: true },
        published("v1.0.0-rc.1", false),
        published("broker-core-build", false),
        published("v1.0", false),
        { tag_name: "v1.0.0" },
      ]),
    ).toBe(false);
  });
});

describe("the releases `gh api --paginate --slurp` prints", () => {
  it("are read from every page", () => {
    expect(
      releasesFromApi(
        JSON.stringify([
          [published("v0.9.0-beta.1", true)],
          [published("v1.0.0", false)],
        ]),
      ),
    ).toEqual([published("v0.9.0-beta.1", true), published("v1.0.0", false)]);
    expect(releasesFromApi("[]")).toEqual([]);
  });
});

describe("the tags `git ls-remote --tags --refs` lists", () => {
  it("are read by name, one per line", () => {
    expect(
      tagsFromLsRemote(
        "310f013ca8d6c3755b7133a17819a198af091a91\trefs/tags/v0.1.0\n" +
          "51dc31609044c83b4b54035215b15c851218339d\trefs/tags/broker-core-build\n",
      ),
    ).toEqual(["v0.1.0", "broker-core-build"]);
    expect(tagsFromLsRemote("")).toEqual([]);
  });
});

describe("the release-line script run against a repository", () => {
  const scratch = mkdtempSync(join(tmpdir(), "release-line-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  const origin = join(scratch, "origin.git");
  const clone = join(scratch, "clone");
  const git = (cwd, args, input) =>
    execFileSync("git", args, { cwd, encoding: "utf8", input }).trim();
  execFileSync("git", ["init", "--quiet", "--bare", origin]);
  execFileSync("git", ["init", "--quiet", clone]);
  git(clone, ["remote", "add", "origin", origin]);
  // A lightweight tag can name a blob, which needs no commit identity; written
  // as a ref, so a `tag.gpgSign` setting does not turn it into a signed tag.
  const blob = git(origin, ["hash-object", "-w", "--stdin"], "release\n");
  for (const tag of [
    "v1.4.2",
    "v1.4.3",
    "v2.0.0",
    "v2.1.0-beta.1",
    "hosted-web-main-deploy",
  ]) {
    git(origin, ["update-ref", `refs/tags/${tag}`, blob]);
  }

  // gh answers the releases list with ALCOVE_TEST_RELEASES, or fails when it is
  // unset, and logs the arguments it is given.
  const bin = join(scratch, "bin");
  const ghLog = join(scratch, "gh-arguments");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    [
      "#!/bin/sh",
      'printf "%s\\n" "$@" >>"$ALCOVE_GH_LOG"',
      '[ -n "${ALCOVE_TEST_RELEASES+set}" ] || exit 1',
      'printf "%s" "$ALCOVE_TEST_RELEASES"',
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "gh"), 0o755);

  const run = (tag, releases) => {
    writeFileSync(ghLog, "");
    const env = {
      ...process.env,
      ALCOVE_TAG: tag,
      ALCOVE_GH_LOG: ghLog,
      GITHUB_REPOSITORY: "georgetown-mdi/alcove",
      PATH: `${bin}${delimiter}${process.env.PATH}`,
    };
    delete env.ALCOVE_TEST_RELEASES;
    if (releases !== undefined) {
      env.ALCOVE_TEST_RELEASES = JSON.stringify(releases);
    }
    return spawnSync(process.execPath, [SCRIPT], {
      cwd: clone,
      encoding: "utf8",
      env,
    });
  };
  const ghArguments = () => readFileSync(ghLog, "utf8");

  it("prints newest for the newest release from the origin's tags, listing no releases", () => {
    const result = run("v2.0.0");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      "newest=true\nprerelease=false\nmoves_latest=true\n",
    );
    expect(ghArguments()).toBe("");
  });

  it("prints not newest for a hotfix on an older line", () => {
    const result = run("v1.4.3");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      "newest=false\nprerelease=false\nmoves_latest=false\n",
    );
    expect(result.stderr).toMatch(/older release line/);
  });

  it("prints a prerelease, not newest, for each prerelease form", () => {
    for (const tag of ["v2.1.0-beta.1", "v2.1.0-rc.1"]) {
      const result = run(tag, [[published("v2.0.0", false)]]);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe(
        "newest=false\nprerelease=true\nmoves_latest=false\n",
      );
      expect(result.stderr).toMatch(/is a prerelease/);
    }
  });

  it("moves latest for a prerelease from the releases it lists, every page", () => {
    const result = run("v2.1.0-rc.1", [
      [published("v2.1.0-beta.1", true)],
      [published("hosted-web-main-deploy", true)],
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      "newest=false\nprerelease=true\nmoves_latest=true\n",
    );
    expect(result.stderr).toMatch(
      /moves latest, latest-fips and latest-fips-ubi9/,
    );
    expect(ghArguments()).toBe(
      "api\n--paginate\n--slurp\nrepos/georgetown-mdi/alcove/releases?per_page=100\n",
    );
    expect(run("v2.1.0-rc.1", [[published("v2.0.0", false)]]).stdout).toBe(
      "newest=false\nprerelease=true\nmoves_latest=false\n",
    );
    expect(run("v2.0.0-rc.1", []).stdout).toBe(
      "newest=false\nprerelease=true\nmoves_latest=false\n",
    );
  });

  it("fails for a prerelease when the releases cannot be listed, printing nothing", () => {
    const result = run("v2.1.0-rc.1");
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
  });

  it("fails on a malformed prerelease tag, printing nothing", () => {
    for (const tag of ["v2.1.0-beta", "v2.1.0-beta1", "v2.1.0-alpha.1"]) {
      const result = run(tag);
      expect(result.status).not.toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toMatch(/is not a release tag/);
    }
  });

  it("exits with usage when no tag is given", () => {
    const result = run("");
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
  });
});

describe("the release-line job's install-free run", () => {
  it("loads from a copy of scripts/ with no node_modules above it", () => {
    const copy = mkdtempSync(join(tmpdir(), "release-line-bare-"));
    try {
      cpSync(here, join(copy, "scripts"), {
        recursive: true,
        filter: (source) => !source.split(sep).includes("node_modules"),
      });
      const result = spawnSync(
        process.execPath,
        [join(copy, "scripts", "release-line.mjs")],
        {
          cwd: copy,
          encoding: "utf8",
          env: { ...process.env, ALCOVE_TAG: "v1.0.0" },
        },
      );
      expect(result.stderr).not.toContain("ERR_MODULE_NOT_FOUND");
      expect(result.stderr).not.toContain("ERR_PACKAGE_PATH_NOT_EXPORTED");
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});

describe("the release workflow's use of the answer", () => {
  const document = workflowDocument(repoRoot, `${WORKFLOW_DIR}/release.yaml`);
  const NEWEST = "needs.release-line.outputs.newest";
  const PRERELEASE = "needs.release-line.outputs.prerelease";
  const MOVES_LATEST = "needs.release-line.outputs.moves_latest";
  const stepById = (job, id) =>
    (document.jobs[job]?.steps ?? []).find((step) => step.id === id);
  const answerEnv = (answer) => ({
    ALCOVE_NEWEST_LINE: String(answer.newest),
    ALCOVE_PRERELEASE: String(answer.prerelease),
    ALCOVE_MOVES_LATEST: String(answer.movesLatest),
  });
  const NO_ANSWER = { newest: "", prerelease: "", movesLatest: "" };
  const NEWEST_RELEASE = { newest: true, prerelease: false, movesLatest: true };
  const OLDER_RELEASE = {
    newest: false,
    prerelease: false,
    movesLatest: false,
  };
  const PRERELEASE_MOVING = {
    newest: false,
    prerelease: true,
    movesLatest: true,
  };
  const PRERELEASE_STAYING = {
    newest: false,
    prerelease: true,
    movesLatest: false,
  };

  it("decides it once, from the pushed tag, with the token reading releases alone", () => {
    const step = stepById("release-line", "decide");
    expect(step?.env?.ALCOVE_TAG).toBe("${{ github.ref_name }}");
    expect(step?.env?.GH_TOKEN).toBe("${{ github.token }}");
    expect(step?.run).toContain(
      'node scripts/release-line.mjs >>"$GITHUB_OUTPUT"',
    );
    expect(document.jobs["release-line"].permissions).toEqual({
      contents: "read",
    });
    expect(document.jobs["release-line"].outputs).toEqual({
      newest: "${{ steps.decide.outputs.newest }}",
      prerelease: "${{ steps.decide.outputs.prerelease }}",
      moves_latest: "${{ steps.decide.outputs.moves_latest }}",
    });
  });

  it("deploys production for a release on the newest line or a prerelease", () => {
    const pages = document.jobs.pages;
    expect([pages.needs].flat()).toContain("release-line");
    expect(pages.if).toBe(
      `\${{ github.event_name == 'push' && (${NEWEST} == 'true' || ${PRERELEASE} == 'true') }}`,
    );
    // Either way the upload waits on main's tip being the tag's commit or an
    // ancestor of it.
    const compare = pages.steps.find((step) => step.id === "compare-main");
    expect(compare.run).toMatch(/identical \| behind\)/);
    const uploads = pages.steps.filter((step) =>
      (step.uses ?? "").startsWith("cloudflare/wrangler-action@"),
    );
    expect(uploads.length).toBeGreaterThan(0);
    for (const step of uploads)
      expect(step.if).toContain("steps.compare-main.outputs.upload == 'true'");
  });

  it("adds `latest` to the ghcr.io image only on the moves_latest answer", () => {
    const meta = stepById("prepare", "meta");
    expect(meta.with.flavor.trim()).toBe("latest=false");
    const latestLines = meta.with.tags
      .split("\n")
      .filter((line) => /\blatest\b/.test(line));
    expect(latestLines).toEqual([
      `type=raw,value=latest,enable=\${{ ${MOVES_LATEST} == 'true' }}`,
    ]);
  });

  // The tags the metadata step names for a version, its `enable=` expressions
  // read against the answer. Only the line shapes the step uses are read.
  const metaTagsFor = (tag, answer) => {
    const outputs = {
      newest: String(answer.newest),
      prerelease: String(answer.prerelease),
      moves_latest: String(answer.movesLatest),
    };
    const [major, minor] = tag.slice(1).split(".");
    return stepById("prepare", "meta")
      .with.tags.split("\n")
      .filter((line) => line.trim() !== "")
      .flatMap((line) => {
        const match =
          /^type=(semver|raw),(?:pattern|value)=([^,]+)(?:,enable=\$\{\{ needs\.release-line\.outputs\.(\w+) == '(\w+)' \}\})?$/.exec(
            line.trim(),
          );
        if (match === null) throw new Error(`unread tag line: ${line}`);
        const [, , value, output, expected] = match;
        if (output !== undefined && outputs[output] !== expected) return [];
        const name = value
          .replace("{{version}}", tag.slice(1))
          .replace("{{major}}.{{minor}}", `${major}.${minor}`);
        return [`ghcr.io/georgetown-mdi/alcove:${name}`];
      });
  };

  it("adds `X.Y` to the ghcr.io image only for a release", () => {
    const meta = stepById("prepare", "meta");
    const minorLines = meta.with.tags
      .split("\n")
      .filter((line) => line.includes("{{minor}}"));
    expect(minorLines).toEqual([
      `type=semver,pattern={{major}}.{{minor}},enable=\${{ ${PRERELEASE} == 'false' }}`,
    ]);
  });

  it("names the ghcr.io image's tags for each answer", () => {
    expect(metaTagsFor("v1.4.3", NEWEST_RELEASE)).toEqual([
      "ghcr.io/georgetown-mdi/alcove:1.4.3",
      "ghcr.io/georgetown-mdi/alcove:1.4",
      "ghcr.io/georgetown-mdi/alcove:latest",
    ]);
    expect(metaTagsFor("v1.4.3", OLDER_RELEASE)).toEqual([
      "ghcr.io/georgetown-mdi/alcove:1.4.3",
      "ghcr.io/georgetown-mdi/alcove:1.4",
    ]);
    expect(metaTagsFor("v0.9.0-beta.2", PRERELEASE_MOVING)).toEqual([
      "ghcr.io/georgetown-mdi/alcove:0.9.0-beta.2",
      "ghcr.io/georgetown-mdi/alcove:latest",
    ]);
    expect(metaTagsFor("v0.9.0-beta.2", PRERELEASE_STAYING)).toEqual([
      "ghcr.io/georgetown-mdi/alcove:0.9.0-beta.2",
    ]);
    expect(metaTagsFor("v1.4.3", NO_ANSWER)).toEqual([
      "ghcr.io/georgetown-mdi/alcove:1.4.3",
    ]);
  });

  const fipsTagsFor = (tag, answer) => {
    const step = stepById("prepare", "fips_meta");
    const output = join(
      mkdtempSync(join(tmpdir(), "release-line-fips-")),
      "out",
    );
    execFileSync("bash", ["-c", step.run], {
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: output,
        ALCOVE_TAG: tag,
        ...answerEnv(answer),
      },
    });
    const text = readFileSync(output, "utf8");
    rmSync(dirname(output), { recursive: true, force: true });
    const outputs = Object.fromEntries(
      [...text.matchAll(/^(\w+)<<(\w+)\n([^]*?)^\2\n/gm)].map(
        ([, name, , tags]) => [name, tags.trimEnd().split("\n")],
      ),
    );
    expect(Object.keys(outputs)).toEqual(["tags", "ubi9_tags"]);
    // The FIPS image on UBI 9 has a tag for each of the FIPS variant's.
    expect(outputs.ubi9_tags).toEqual(
      outputs.tags.map((name) => `${name}-ubi9`),
    );
    return outputs.tags;
  };

  it("names `latest-fips` only on the moves_latest answer, and `X.Y-fips` only for a release", () => {
    const step = stepById("prepare", "fips_meta");
    expect(step.env.ALCOVE_MOVES_LATEST).toBe(`\${{ ${MOVES_LATEST} }}`);
    expect(step.env.ALCOVE_PRERELEASE).toBe(`\${{ ${PRERELEASE} }}`);
    expect(fipsTagsFor("v1.4.3", NEWEST_RELEASE)).toEqual([
      "ghcr.io/georgetown-mdi/alcove:1.4.3-fips",
      "ghcr.io/georgetown-mdi/alcove:1.4-fips",
      "ghcr.io/georgetown-mdi/alcove:latest-fips",
    ]);
    expect(fipsTagsFor("v1.4.3", OLDER_RELEASE)).toEqual([
      "ghcr.io/georgetown-mdi/alcove:1.4.3-fips",
      "ghcr.io/georgetown-mdi/alcove:1.4-fips",
    ]);
    for (const tag of ["v0.9.0-beta.1", "v0.9.0-rc.1"]) {
      expect(fipsTagsFor(tag, PRERELEASE_STAYING)).toEqual([
        `ghcr.io/georgetown-mdi/alcove:${tag.slice(1)}-fips`,
      ]);
      expect(fipsTagsFor(tag, PRERELEASE_MOVING)).toEqual([
        `ghcr.io/georgetown-mdi/alcove:${tag.slice(1)}-fips`,
        "ghcr.io/georgetown-mdi/alcove:latest-fips",
      ]);
    }
    // An answer that did not arrive moves no floating tag.
    expect(fipsTagsFor("v1.4.3", NO_ANSWER)).toEqual([
      "ghcr.io/georgetown-mdi/alcove:1.4.3-fips",
    ]);
  });

  const hubStep = () =>
    document.jobs.dockerhub.steps.find((candidate) =>
      (candidate.run ?? "").includes("imagetools create"),
    );
  const DEFAULT_DIGEST = `sha256:${"a".repeat(64)}`;
  const FIPS_DIGEST = `sha256:${"b".repeat(64)}`;
  const FIPS_UBI9_DIGEST = `sha256:${"d".repeat(64)}`;
  const SFTP_RELAY_DIGEST = `sha256:${"c".repeat(64)}`;
  const HUB_REPOSITORY = "docker.io/gumdi/alcove";
  const HUB_RELAY_REPOSITORY = "docker.io/gumdi/alcove-sftp-relay";
  // docker answers an inspect with the digest the copy was made from, and
  // logs each tag a create names.
  const dockerStubs = [
    "docker() {",
    '  if [ "$3" = "create" ]; then',
    '    for argument in "$@"; do echo "$argument"; done >>"$ALCOVE_DOCKER_LOG"',
    '  elif [ "$3" = "inspect" ]; then',
    `    case "$4" in *alcove-sftp-relay*) echo "${SFTP_RELAY_DIGEST}" ;; *-fips-ubi9) echo "${FIPS_UBI9_DIGEST}" ;; *-fips) echo "${FIPS_DIGEST}" ;; *) echo "${DEFAULT_DIGEST}" ;; esac`,
    "  fi",
    "}",
    "jq() { cat; }",
    "",
  ].join("\n");
  const copiedFor = (tag, answer, repository = HUB_REPOSITORY) => {
    const scratch = mkdtempSync(join(tmpdir(), "release-line-hub-"));
    const log = join(scratch, "docker");
    writeFileSync(log, "");
    execFileSync("bash", ["-c", dockerStubs + hubStep().run], {
      env: {
        PATH: process.env.PATH,
        GITHUB_STEP_SUMMARY: join(scratch, "summary"),
        GHCR_REPOSITORY: "ghcr.io/georgetown-mdi/alcove",
        DOCKERHUB_REPOSITORY: HUB_REPOSITORY,
        SFTP_RELAY_GHCR_REPOSITORY: "ghcr.io/georgetown-mdi/alcove-sftp-relay",
        SFTP_RELAY_DOCKERHUB_REPOSITORY: HUB_RELAY_REPOSITORY,
        ALCOVE_DOCKER_LOG: log,
        ALCOVE_TAG: tag,
        ...answerEnv(answer),
        DEFAULT_DIGEST,
        FIPS_DIGEST,
        FIPS_UBI9_DIGEST,
        SFTP_RELAY_DIGEST,
      },
    });
    const copied = readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line.startsWith(`${repository}:`))
      .map((line) => line.slice(`${repository}:`.length));
    rmSync(scratch, { recursive: true, force: true });
    return copied;
  };

  it("copies the SFTP relay image to Docker Hub under the default image's tags", () => {
    for (const [tag, answer] of [
      ["v1.4.3", NEWEST_RELEASE],
      ["v1.4.3", OLDER_RELEASE],
      ["v0.9.0-beta.1", PRERELEASE_STAYING],
      ["v0.9.0-beta.1", PRERELEASE_MOVING],
      ["v1.4.3", NO_ANSWER],
    ]) {
      const relayTags = copiedFor(tag, answer, HUB_RELAY_REPOSITORY);
      expect(relayTags.length).toBeGreaterThan(0);
      expect(relayTags).toEqual(
        copiedFor(tag, answer).filter((copied) => !copied.includes("-fips")),
      );
    }
  });

  it("copies `latest` to Docker Hub only on the moves_latest answer, and `X.Y` only for a release", () => {
    const dockerhub = document.jobs.dockerhub;
    expect([dockerhub.needs].flat()).toContain("release-line");
    expect(hubStep().env.ALCOVE_MOVES_LATEST).toBe(`\${{ ${MOVES_LATEST} }}`);
    expect(hubStep().env.ALCOVE_PRERELEASE).toBe(`\${{ ${PRERELEASE} }}`);
    expect(copiedFor("v1.4.3", NEWEST_RELEASE)).toEqual([
      "1.4.3",
      "1.4",
      "latest",
      "1.4.3-fips",
      "1.4-fips",
      "latest-fips",
      "1.4.3-fips-ubi9",
      "1.4-fips-ubi9",
      "latest-fips-ubi9",
    ]);
    expect(copiedFor("v1.4.3", OLDER_RELEASE)).toEqual([
      "1.4.3",
      "1.4",
      "1.4.3-fips",
      "1.4-fips",
      "1.4.3-fips-ubi9",
      "1.4-fips-ubi9",
    ]);
    expect(copiedFor("v0.9.0-beta.1", PRERELEASE_STAYING)).toEqual([
      "0.9.0-beta.1",
      "0.9.0-beta.1-fips",
      "0.9.0-beta.1-fips-ubi9",
    ]);
    expect(copiedFor("v0.9.0-beta.1", PRERELEASE_MOVING)).toEqual([
      "0.9.0-beta.1",
      "latest",
      "0.9.0-beta.1-fips",
      "latest-fips",
      "0.9.0-beta.1-fips-ubi9",
      "latest-fips-ubi9",
    ]);
    expect(copiedFor("v1.4.3", NO_ANSWER)).toEqual([
      "1.4.3",
      "1.4.3-fips",
      "1.4.3-fips-ubi9",
    ]);
  });

  const attachStep = () =>
    document.jobs["setup-scripts"].steps.find((candidate) =>
      (candidate.run ?? "").includes("gh release create"),
    );
  // gh answers that no release exists yet and logs the create it is given.
  const ghStubs = [
    "gh() {",
    '  if [ "$2" = "create" ]; then',
    '    for argument in "$@"; do echo "$argument"; done >>"$ALCOVE_GH_LOG"',
    "  fi",
    '  [ "$2" != "view" ]',
    "}",
    "",
  ].join("\n");
  const createdWith = (answer) => {
    const scratch = mkdtempSync(join(tmpdir(), "release-line-gh-"));
    const log = join(scratch, "gh");
    writeFileSync(log, "");
    execFileSync("bash", ["-c", ghStubs + attachStep().run], {
      env: {
        PATH: process.env.PATH,
        ALCOVE_GH_LOG: log,
        ALCOVE_TAG: "v0.9.0-beta.1",
        RUNNER_TEMP: scratch,
        ...answerEnv(answer),
      },
    });
    const flags = readFileSync(log, "utf8")
      .split("\n")
      .filter((line) =>
        ["--draft", "--verify-tag", "--latest=false", "--prerelease"].includes(
          line,
        ),
      );
    rmSync(scratch, { recursive: true, force: true });
    return flags;
  };
  const DRAFT = ["--draft", "--verify-tag"];
  const DRAFT_PRERELEASE = [...DRAFT, "--latest=false", "--prerelease"];

  it("creates the draft release not marked Latest off the newest line, and a prerelease as one", () => {
    const setupScripts = document.jobs["setup-scripts"];
    expect([setupScripts.needs].flat()).toContain("release-line");
    const step = attachStep();
    expect(step.env.ALCOVE_NEWEST_LINE).toBe(`\${{ ${NEWEST} }}`);
    expect(step.env.ALCOVE_PRERELEASE).toBe(`\${{ ${PRERELEASE} }}`);
    expect(JSON.stringify(step)).not.toContain(MOVES_LATEST);
    expect(createdWith(NEWEST_RELEASE)).toEqual(DRAFT);
    expect(createdWith(OLDER_RELEASE)).toEqual([...DRAFT, "--latest=false"]);
    expect(createdWith(PRERELEASE_STAYING)).toEqual(DRAFT_PRERELEASE);
    // A prerelease that moves the `latest` image tags is still not marked
    // Latest.
    expect(createdWith(PRERELEASE_MOVING)).toEqual(DRAFT_PRERELEASE);
    // An answer that did not arrive creates a prerelease not marked Latest.
    expect(createdWith(NO_ANSWER)).toEqual(DRAFT_PRERELEASE);
  });

  // The pages job's condition, read against the answer.
  const deploysProduction = (answer) =>
    document.jobs.pages.if ===
      `\${{ github.event_name == 'push' && (${NEWEST} == 'true' || ${PRERELEASE} == 'true') }}` &&
    (answer.newest === true || answer.prerelease === true);

  describe("in each case a prerelease run meets", () => {
    const cases = [
      {
        name: "no final release",
        tag: "v0.9.0-beta.2",
        tags: TAGS_WITH_V010,
        releases: PRERELEASES_ONLY,
        latest: true,
      },
      {
        name: "a final release",
        tag: "v1.1.0-rc.1",
        tags: [...TAGS_WITH_V010, "v1.0.0"],
        releases: WITH_FINAL,
        latest: false,
      },
      {
        name: "only the v0.1.0 tag",
        tag: "v0.9.0-beta.2",
        tags: ["v0.1.0", "v0.9.0-beta.2"],
        releases: [],
        latest: true,
      },
    ];
    for (const { name, tag, tags, releases, latest } of cases) {
      it(`derives the tags, the Latest marker and the deploy with ${name}`, () => {
        const answer = releaseLine(tag, tags, () => releases);
        expect(answer.movesLatest).toBe(latest);
        const version = tag.slice(1);
        const floating = (suffix) => (latest ? [`latest${suffix}`] : []);
        expect(metaTagsFor(tag, answer)).toEqual(
          [version, ...floating("")].map(
            (name) => `ghcr.io/georgetown-mdi/alcove:${name}`,
          ),
        );
        expect(fipsTagsFor(tag, answer)).toEqual(
          [`${version}-fips`, ...floating("-fips")].map(
            (name) => `ghcr.io/georgetown-mdi/alcove:${name}`,
          ),
        );
        expect(copiedFor(tag, answer)).toEqual([
          version,
          ...floating(""),
          `${version}-fips`,
          ...floating("-fips"),
          `${version}-fips-ubi9`,
          ...floating("-fips-ubi9"),
        ]);
        expect(createdWith(answer)).toEqual(DRAFT_PRERELEASE);
        expect(deploysProduction(answer)).toBe(true);
      });
    }
  });

  it("reads the prerelease answer in every step that derives an `X.Y` tag", () => {
    const unguarded = [];
    for (const [jobId, job] of Object.entries(document.jobs)) {
      for (const step of job.steps ?? []) {
        const text = JSON.stringify({ with: step.with, run: step.run });
        if (
          /\{\{minor\}\}|%\.\*/.test(text) &&
          !JSON.stringify(step).includes(PRERELEASE)
        ) {
          unguarded.push(`${jobId}: ${step.name ?? step.uses}`);
        }
      }
    }
    expect(unguarded).toEqual([]);
  });

  it("reads the moves_latest answer in every step that names a `latest` image tag, and the newest answer for the Latest marker", () => {
    const unguarded = [];
    const readers = { [NEWEST]: [], [MOVES_LATEST]: [] };
    for (const [jobId, job] of Object.entries(document.jobs)) {
      for (const step of job.steps ?? []) {
        const label = `${jobId}: ${step.name ?? step.uses}`;
        const source = JSON.stringify(step);
        const text = JSON.stringify({ with: step.with, run: step.run });
        if (
          /\blatest\b/.test(text) &&
          !source.includes(MOVES_LATEST) &&
          !source.includes(NEWEST)
        ) {
          unguarded.push(label);
        }
        for (const output of [NEWEST, MOVES_LATEST]) {
          if (source.includes(output)) readers[output].push(label);
        }
      }
    }
    expect(unguarded).toEqual([]);
    expect(readers[NEWEST]).toEqual([
      "setup-scripts: Attach the setup scripts and the SBOM to the release",
    ]);
    expect(readers[MOVES_LATEST]).toEqual([
      "prepare: Extract image metadata",
      "prepare: Derive the FIPS images' tags",
      "prepare: Extract the SFTP relay image's metadata",
      "dockerhub: Copy each image by digest and compare the digests read back",
    ]);
  });
});
