import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  ARCHIVE,
  BASH,
  BUILD_FILES,
  BUNDLE,
  DEPLOYED,
  GREEN,
  HOST_TREE_FILES,
  HOST_TREE_MEMBERS,
  NOT_GATING,
  OTHER,
  PULL_DIR,
  REPOSITORY_URL,
  SITE_CHECK,
  TIP,
  describeOnScriptHost,
  downloads,
  expectFullRun,
  expectSteps,
  fixtureDir,
  fullRun,
  host,
  installs,
  named,
  outcome,
  removeFixtureDirs,
  repo,
  runsUrl,
  sha256,
  untouched,
  workflowRun,
  workflowRuns,
  writeStub,
} from "./lib/hostPullFixture.mjs";
import { parseWorkflow, readWorkflows } from "./lib/workflows.mjs";

// The relay host's pull from main (infra/host-pull): pull.sh through its checks,
// downloads and staging against a fixture host (lib/hostPullFixture.mjs), its
// run listing, its install.sh, and its units. host-pull-rollback.test.mjs
// drives failed installs and the trees kept.

afterEach(removeFixtureDirs);

const MISMATCH = `the files in ${ARCHIVE} do not match its SHA256SUMS`;
const differsAt = (name) => `${MISMATCH}, first at ${name}`;

describeOnScriptHost("pull.sh", () => {
  it("installs a green, signed tip in a new tree, then both installs, and records it", () => {
    const h = host();
    const r = outcome(h, "updated", 0);
    expect(r.record).toMatchObject({
      deployed_commit: TIP,
      linked_commit: TIP,
      main_commit: TIP,
      reason: `deployed ${TIP}`,
    });
    expect(r.record.time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(r.stderr).toContain(`CI passed on ${TIP}: 4 succeeded`);
    expect(h.marker()).toBe(`${TIP}\n`);
    expect(
      lstatSync(join(h.root, "var/lib/alcove-host-pull/deployed")).mode & 0o777,
    ).toBe(0o644);
    expect(h.link()).toBe(`trees/${TIP}`);
    expect(h.trees()).toEqual([TIP, DEPLOYED]);
    const tree = join(h.broker, "trees", TIP);
    expect(
      readFileSync(
        join(tree, "packages/core/dist/untrusted-text.esm.js"),
        "utf8",
      ),
    ).toContain("shared2.esm.js");
    expect(existsSync(join(tree, "node_modules/.bin/tsx"))).toBe(true);
    expect(lstatSync(join(h.broker, "src")).isSymbolicLink()).toBe(true);

    expectFullRun(h, r.calls);
    for (const call of named(r.calls, "curl ")) {
      expect(call).toContain("--proto =https --proto-redir =https");
    }
  });

  it("installs the broker workspace without running any package's install scripts", () => {
    const h = host();
    const r = outcome(h, "updated", 0);
    const installs = named(r.calls, "npm ");
    expect(installs).toHaveLength(1);
    expect(installs[0].split(" ")).toContain("--ignore-scripts");
  });

  it("installs on a host with no broker tree yet", () => {
    const h = host();
    rmSync(join(h.broker, "src"));
    outcome(h, "updated", 0);
    expect(h.link()).toBe(`trees/${TIP}`);
  });

  it("does nothing when the tip is the deployed commit", () => {
    const h = host();
    h.set("tip", DEPLOYED);
    const r = outcome(h, "unchanged", 0);
    expect(r.record).toMatchObject({
      deployed_commit: DEPLOYED,
      linked_commit: DEPLOYED,
      main_commit: DEPLOYED,
    });
    expect(r.calls).toEqual([
      `git ls-remote --exit-code ${REPOSITORY_URL} refs/heads/main`,
    ]);
    untouched(h);
  });

  it("installs again when the marker names the tip and the link does not", () => {
    const h = host();
    h.set("var/lib/alcove-host-pull/deployed", `${TIP}\n`);
    outcome(h, "updated", 0);
    expect(h.link()).toBe(`trees/${TIP}`);
  });

  it("goes on past a failed scheduled run, a Dependabot run and another commit's run", () => {
    const h = host();
    const r = outcome(h, "updated", 0);
    expect(named(r.calls, "curl ")[0]).toContain("event=push");
    expect(r.stderr).not.toContain("Nightly");
  });

  it.each([
    [
      "a push run has not completed",
      [
        ...GREEN,
        workflowRun("Native Addon (Alpine/musl)", {
          status: "in_progress",
          conclusion: null,
        }),
      ],
      "CI has not finished on",
      "Native Addon (Alpine/musl) (main)",
    ],
    [
      "no push run has started",
      NOT_GATING,
      "no push run outside staging has reported",
      "",
    ],
    [
      "staging alone has push runs",
      [workflowRun("CodeQL", { head_branch: "staging" })],
      "no push run outside staging has reported",
      "",
    ],
  ])("skips the day when %s", (_, runs, reason, name) => {
    const h = host();
    h.runs(runs);
    const r = outcome(h, "skipped", 0);
    expect(r.record.reason).toContain(reason);
    expect(r.record.reason).toContain(name);
    expect(r.record.main_commit).toBe(TIP);
    expect(downloads(r.calls)).toEqual([]);
    untouched(h);
  });

  it("refuses a tip with a push run that did not succeed, even beside a pending one", () => {
    const h = host();
    h.runs([
      ...GREEN,
      ...NOT_GATING,
      workflowRun("CLI Build and Test", { conclusion: "failure" }),
      workflowRun("PSI Engine", { conclusion: "cancelled" }),
      workflowRun("CodeQL", { conclusion: "neutral" }),
      workflowRun("Deploy the Project Site", {
        head_branch: "staging",
        conclusion: "failure",
      }),
      workflowRun("Image Smoke", { status: "queued", conclusion: null }),
    ]);
    const r = outcome(h, "refused", 1);
    expect(r.record.reason).toContain(
      "CLI Build and Test (main), PSI Engine (main), CodeQL (main)",
    );
    expect(r.record.reason).not.toContain("staging");
    expect(r.record.reason).not.toContain("Image Smoke");
    expect(r.record.reason).not.toContain("Nightly");
    expect(downloads(r.calls)).toEqual([]);
    untouched(h);
  });

  const siteCheck = (fields) =>
    workflowRun(SITE_CHECK, { event: "workflow_dispatch", ...fields });

  it.each([
    ["failed", { conclusion: "failure" }],
    ["has not completed", { status: "in_progress", conclusion: null }],
  ])("installs a tip whose check of the deployed web app %s", (_, fields) => {
    const h = host();
    h.runs([...GREEN, siteCheck(fields)]);
    const r = outcome(h, "updated", 0);
    expect(r.stderr).toContain(`CI passed on ${TIP}: 4 succeeded`);
  });

  it.each([
    ["Deploy to Cloudflare Pages", "main"],
    ["Release", "v1.2.3"],
  ])(
    "refuses a tip whose %s run failed, whether that check passed or failed",
    (name, head_branch) => {
      for (const conclusion of ["success", "failure"]) {
        const h = host();
        h.runs([
          ...GREEN,
          workflowRun(name, { head_branch, conclusion: "failure" }),
          siteCheck({ conclusion }),
        ]);
        const r = outcome(h, "refused", 1);
        expect(r.record.reason).toBe(
          `CI did not pass on ${TIP}: ${name} (${head_branch})`,
        );
        untouched(h);
      }
    },
  );

  // GitHub gives a run the event that started its workflow, so a workflow with
  // no trigger but workflow_dispatch has no push run for the pull to count.
  it("runs the check of the deployed web app from a dispatch alone", () => {
    const running = readWorkflows(repo).filter(({ source }) =>
      source.includes("node scripts/check-served-assets.mjs"),
    );
    expect(running.map(({ path }) => path)).toEqual([
      ".github/workflows/served_assets_check.yaml",
    ]);
    const document = parseWorkflow(running[0].path, running[0].source);
    expect(document.name).toBe(SITE_CHECK);
    expect(Object.keys(document.on)).toEqual(["workflow_dispatch"]);
  });

  it("installs a tip whose cancelled push runs each have a successful twin", () => {
    const h = host();
    h.runs([
      ...GREEN,
      ...NOT_GATING,
      workflowRun("CodeQL", { conclusion: "cancelled" }),
      workflowRun("Deploy to Cloudflare Pages", { conclusion: "cancelled" }),
    ]);
    const r = outcome(h, "updated", 0);
    expect(r.stderr).toContain(
      `CI passed on ${TIP}: 4 succeeded, 2 cancelled beside a successful run of the same workflow and branch`,
    );
  });

  it("refuses a tip with a cancelled push run and no successful twin", () => {
    const h = host();
    h.runs([
      ...GREEN,
      workflowRun("CodeQL", { conclusion: "cancelled" }),
      workflowRun("Image Smoke", { conclusion: "cancelled" }),
    ]);
    const r = outcome(h, "refused", 1);
    expect(r.record.reason).toBe(
      `CI did not pass on ${TIP}: Image Smoke (main)`,
    );
    expect(downloads(r.calls)).toEqual([]);
    untouched(h);
  });

  it("reads every page of push runs, and refuses a failure on the last", () => {
    const h = host();
    const many = Array.from({ length: 230 }, (_, index) =>
      workflowRun(`Run ${index}`),
    );
    h.runs(many);
    const green = outcome(h, "updated", 0);
    expect(named(green.calls, "curl ").slice(0, 3)).toEqual(
      [1, 2, 3].map((page) => expect.stringContaining(runsUrl(page))),
    );
    expect(green.stderr).toContain(`CI passed on ${TIP}: 230 succeeded`);

    const h2 = host();
    many[229] = workflowRun("Run 229", { conclusion: "failure" });
    h2.runs(many);
    const red = outcome(h2, "refused", 1);
    expect(red.record.reason).toContain("Run 229 (main)");
    untouched(h2);
  });

  it("fails on a commit with more push runs than ten pages hold", () => {
    const h = host();
    h.runs(
      Array.from({ length: 1001 }, (_, index) => workflowRun(`Run ${index}`)),
    );
    const r = outcome(h, "failed", 1);
    expect(r.record.reason).toContain(
      "more push runs than 10 pages of 100 hold",
    );
    expect(named(r.calls, "curl ")).toHaveLength(10);
    untouched(h);
  });

  it.each([
    ["an answer that is not JSON", "<html>"],
    [
      "an answer listing a run of another event",
      JSON.stringify({
        total_count: 1,
        workflow_runs: [
          { id: 1, ...workflowRun("Nightly", { event: "schedule" }) },
        ],
      }),
    ],
    [
      "an answer short of its total_count",
      JSON.stringify({ total_count: 3, workflow_runs: [] }),
    ],
  ])("fails on %s", (_, body) => {
    const h = host();
    h.serve("runs", body);
    const r = outcome(h, "failed", 1);
    expect(r.record.reason).toContain("were not read");
    expect(downloads(r.calls)).toEqual([]);
    untouched(h);
  });

  it("fails when GitHub refuses the workflow-runs read", () => {
    const h = host();
    h.serve("runs.code", "403");
    const r = outcome(h, "failed", 1);
    expect(r.record.reason).toContain("HTTP 403");
    untouched(h);
  });

  it.each([ARCHIVE, BUNDLE])(
    "skips the day when the prerelease has no %s",
    (name) => {
      const h = host();
      h.unserve(name);
      const r = outcome(h, "skipped", 0);
      expect(r.record.reason).toContain(`has no ${name} yet`);
      expect(named(r.calls, "cosign")).toEqual([]);
      untouched(h);
    },
  );

  it.each([
    ["the transfer fails", `${ARCHIVE}.exit`, "28", "could not download"],
    ["the server errs", `${ARCHIVE}.code`, "502", "HTTP 502"],
  ])("fails when %s", (_, file, value, reason) => {
    const h = host();
    h.serve(file, value);
    const r = outcome(h, "failed", 1);
    expect(r.record.reason).toContain(reason);
    expect(named(r.calls, "cosign")).toEqual([]);
    untouched(h);
  });

  it("refuses a correctly signed build of a commit other than the tip", () => {
    const h = host();
    h.set("signed-for", OTHER);
    const r = outcome(h, "refused", 1);
    expect(r.record.reason).toContain("does not verify");
    expect(named(r.calls, "git fetch")).toEqual([]);
    untouched(h);
  });

  it("refuses a build whose files do not match its SHA256SUMS", () => {
    const h = host();
    h.archive({ corrupt: true });
    const r = outcome(h, "refused", 1);
    expect(r.record.reason).toBe(differsAt("shared2.esm.js"));
    expect(named(r.calls, "npm")).toEqual([]);
    untouched(h);
  });

  it("refuses a build holding a member its SHA256SUMS does not list", () => {
    const h = host();
    h.archive({ unlisted: "extra.esm.js" });
    const r = outcome(h, "refused", 1);
    expect(r.record.reason).toBe(differsAt("extra.esm.js"));
    expect(named(r.calls, "npm")).toEqual([]);
    untouched(h);
  });

  it("refuses a build missing a file its SHA256SUMS lists", () => {
    const h = host();
    h.archive({ unarchived: "shared2.esm.js" });
    const r = outcome(h, "refused", 1);
    expect(r.record.reason).toBe(differsAt("shared2.esm.js"));
    expect(named(r.calls, "npm")).toEqual([]);
    untouched(h);
  });

  it.each(["packages/core/dist", "packages/core"])(
    "refuses a checkout with a link at %s to a build, and leaves that build",
    (linked) => {
      const h = host();
      const outside = join(h.root, "outside");
      const kept = join(outside, "dist/shared2.esm.js");
      mkdirSync(join(outside, "dist"), { recursive: true });
      writeFileSync(kept, BUILD_FILES["shared2.esm.js"]);
      const link = join(h.root, "remote", linked);
      rmSync(link, { recursive: true, force: true });
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(
        linked.endsWith("dist") ? join(outside, "dist") : outside,
        link,
      );
      h.archive({ unarchived: "shared2.esm.js" });
      const r = outcome(h, "refused", 1);
      expect(r.record.reason).toContain("already has a packages/core/dist");
      expect(readFileSync(kept, "utf8")).toBe(BUILD_FILES["shared2.esm.js"]);
      expect(named(r.calls, "npm")).toEqual([]);
      untouched(h);
    },
  );

  describe("given a host tree", () => {
    const refusal = (options, h = host()) => {
      h.hostTree(options);
      const r = outcome(h, "refused", 1);
      expect(named(r.calls, "chown")).toEqual([]);
      expect(named(r.calls, "npm")).toEqual([]);
      expect(named(r.calls, "broker-install")).toEqual([]);
      untouched(h);
      return r.record.reason;
    };

    it("makes the tree from the archive alone, then runs both installs and records it", () => {
      const h = host();
      h.hostTree();
      const r = outcome(h, "updated", 0);
      expectFullRun(h, r.calls, "host-tree");
      expect(r.record).toMatchObject({
        deployed_commit: TIP,
        linked_commit: TIP,
        main_commit: TIP,
        reason: `deployed ${TIP}`,
      });
      expect(h.marker()).toBe(`${TIP}\n`);
      expect(h.trees()).toEqual([TIP, DEPLOYED]);
      expect(h.created()).toEqual([TIP]);
      const tree = join(h.broker, "trees", TIP);
      const files = readdirSync(tree, { recursive: true, withFileTypes: true })
        .filter((entry) => !entry.isDirectory())
        .map((entry) => join(entry.parentPath, entry.name));
      expect(files.sort()).toEqual(
        [...HOST_TREE_FILES, "SHA256SUMS"].map((n) => join(tree, n)).sort(),
      );
      const mode = (name) => lstatSync(join(tree, name)).mode & 0o777;
      expect(mode("infra/broker/install.sh")).toBe(0o755);
      expect(mode("services/broker.mjs")).toBe(0o644);
    });

    it("replaces a tree at the tip's path that core's build made", () => {
      const h = host();
      h.unset("var/lib/alcove-host-pull/deployed");
      h.set(`fail-verify-${TIP}`);
      outcome(h, "failed", 1);
      const packages = join(h.broker, "trees", TIP, "packages");
      expect(existsSync(packages)).toBe(true);
      h.unset(`fail-verify-${TIP}`);
      h.hostTree();
      outcome(h, "updated", 0);
      expect(existsSync(packages)).toBe(false);
    });

    it.each([
      ["whose signature does not verify", "bad-signature", ""],
      ["signed for a commit other than the tip", "signed-for", OTHER],
    ])("refuses one %s, before reading its members", (_, file, value) => {
      const h = host();
      h.hostTree();
      h.set(file, value);
      const r = outcome(h, "refused", 1);
      expect(r.record.reason).toBe(
        `the signature on ${ARCHIVE} does not verify as main's build of ${TIP}`,
      );
      expect(r.stderr).not.toContain("is a host tree");
      expect(r.calls.at(-1)).toContain("cosign verify-blob");
      untouched(h);
    });

    it("refuses one whose files do not match its SHA256SUMS", () => {
      expect(refusal({ corrupt: true })).toBe(differsAt("services/broker.mjs"));
    });

    it("refuses one holding a member its SHA256SUMS does not list", () => {
      expect(refusal({ unlisted: "infra/relay/extra.sh" })).toBe(
        differsAt("infra/relay/extra.sh"),
      );
    });

    it("refuses one missing a file its SHA256SUMS lists", () => {
      expect(refusal({ unarchived: "LICENSE" })).toBe(differsAt("LICENSE"));
    });

    // Each listed with its content's digest, so the manifest checks pass.
    it.each([
      ["a path above its tree", () => "../escaped"],
      ["a path that climbs out part way", () => "services/../../escaped"],
      ["an absolute path", (h) => join(h.root, "escaped")],
    ])("refuses one holding %s", (_, path) => {
      const h = host();
      const outside = path(h);
      expect(refusal({ outside }, h)).toBe(
        `${ARCHIVE} holds ${outside}, a path outside its tree`,
      );
    });

    it("refuses one holding a link", () => {
      expect(refusal({ link: "infra/link" })).toBe(
        `${ARCHIVE} holds infra/link, which is not a file or a directory`,
      );
    });

    it("refuses a changed file whose manifest line has a short digest", () => {
      expect(
        refusal({
          corrupt: true,
          manifest: (text) =>
            text.replace(/^.(?=.*services\/broker\.mjs$)/m, ""),
        }),
      ).toBe(differsAt("services/broker.mjs"));
    });

    it("refuses a file listed by a bare name", () => {
      expect(
        refusal({
          unlisted: "infra/relay/extra.sh",
          manifest: (text) => `${text}infra/relay/extra.sh\n`,
        }),
      ).toBe(differsAt("infra/relay/extra.sh"));
    });

    // sha256sum -c would skip the line, so it lists nothing.
    it("refuses a file listed only by a comment line", () => {
      expect(
        refusal({
          unlisted: "# extra",
          manifest: (text) => `${text}# extra\n`,
        }),
      ).toBe(differsAt("# extra"));
    });

    // The line has the digest of standard input when empty, which a check that
    // read - as standard input would accept.
    it("refuses a member named -", () => {
      expect(
        refusal({
          extra: ["-"],
          manifest: (text) =>
            text.replace(/^[0-9a-f]+ {2}-$/m, `${sha256("")}  -`),
        }),
      ).toBe(differsAt("-"));
    });

    it("refuses one with a repeated manifest line", () => {
      expect(
        refusal({ manifest: (text) => `${text}${text.split("\n")[0]}\n` }),
      ).toBe(differsAt(HOST_TREE_FILES[0]));
    });

    it("refuses one with an empty manifest", () => {
      expect(refusal({ manifest: () => "" })).toContain(
        `${MISMATCH}, first at `,
      );
    });

    it("refuses a sparse member whose name ends in /", () => {
      expect(refusal({ sparse: "infra/relay/extra.sh/" })).toBe(
        differsAt("infra/relay/extra.sh"),
      );
    });

    it.each([
      ["names its files with ./", "  ././"],
      ["marks its files as read in binary", " *"],
    ])("takes a manifest that %s", (_, separator) => {
      const h = host();
      h.hostTree({
        manifest: (text) => text.replace(/ {2}/g, separator),
      });
      outcome(h, "updated", 0);
    });

    // tar lists no FIFO here: the stub makes one in the tree it has unpacked.
    it("refuses a tree holding anything but files and directories", () => {
      const h = host();
      writeStub(
        join(h.root, "bin/tar"),
        '/usr/bin/tar "$@" || exit\n[ "$1" != -xzf ] || mkfifo "${@: -1}/pipe"',
      );
      expect(refusal({}, h)).toBe(
        `${ARCHIVE} holds pipe, which is not a file or a directory`,
      );
    });

    it.each(["find", "sha256sum"])("refuses one when %s fails", (tool) => {
      const h = host();
      writeStub(join(h.root, "bin", tool), "exit 1");
      expect(refusal({}, h)).toContain("could not be read");
    });

    // As root, tar keeps the archive's modes; TAR_OPTIONS gives this run the
    // same default, and the umask leaves every permission in place.
    it("never leaves an unpacked file writable by others", () => {
      const h = host();
      h.hostTree({ worldWritable: ["services/broker.mjs"] });
      const modes = join(h.root, "modes-at-check");
      writeStub(
        join(h.root, "bin/sha256sum"),
        `find . -type f -printf '%m %p\\n' > '${modes}'\nexec /usr/bin/sha256sum "$@"`,
      );
      const wrapper = join(h.root, "as-root-would.sh");
      writeStub(
        wrapper,
        [
          "umask 000",
          "export TAR_OPTIONS=--preserve-permissions",
          `exec '${BASH}' '${join(PULL_DIR, "pull.sh")}'`,
        ].join("\n"),
      );
      const r = h.run(wrapper);
      expect(r.record?.outcome, r.stderr).toBe("updated");
      expect(readFileSync(modes, "utf8").split("\n")).toContain(
        "644 ./services/broker.mjs",
      );
    });
  });

  // The repository's own install scripts are in the tree; the timeout stub runs
  // the fixture's in place of each.
  describe("given the archive broker_core_build.yaml packs", () => {
    const NEXT = "1".repeat(40);
    const holds = (h, commit, name) =>
      existsSync(join(h.broker, "trees", commit, name));

    it("installs it, then finds it deployed", () => {
      const h = host();
      h.publish(TIP, "packed");
      expectFullRun(h, outcome(h, "updated", 0).calls, "host-tree");
      expect(h.link()).toBe(`trees/${TIP}`);
      expect(holds(h, TIP, "services/broker.mjs")).toBe(true);
      expect(holds(h, TIP, "services/websocket-relay.mjs")).toBe(true);
      const again = outcome(h, "unchanged", 0);
      expect(again.calls).toHaveLength(1);
      expect(h.link()).toBe(`trees/${TIP}`);
    });

    it("rolls back from it to core's build, then takes it", () => {
      const h = host();
      h.publish(NEXT);
      outcome(h, "updated", 0);
      h.publish(TIP, "packed");
      h.set(`fail-verify-${TIP}`);
      const r = outcome(h, "rolled-back", 1);
      expectSteps(r.calls, [...fullRun(h, "host-tree"), ...installs(NEXT)]);
      expect(h.link()).toBe(`trees/${NEXT}`);
      expect(holds(h, NEXT, "packages/core/dist/untrusted-text.esm.js")).toBe(
        true,
      );
      h.unset(`fail-verify-${TIP}`);
      expectFullRun(h, outcome(h, "updated", 0).calls, "host-tree");
      expect(h.link()).toBe(`trees/${TIP}`);
    });

    it("rolls back to it from core's build, then takes core's build", () => {
      const h = host();
      h.publish(NEXT, "packed");
      outcome(h, "updated", 0);
      h.publish(TIP);
      h.set(`fail-verify-${TIP}`);
      const r = outcome(h, "rolled-back", 1);
      expectSteps(r.calls, [...fullRun(h), ...installs(NEXT)]);
      expect(h.link()).toBe(`trees/${NEXT}`);
      expect(holds(h, NEXT, "services/broker.mjs")).toBe(true);
      h.unset(`fail-verify-${TIP}`);
      expectFullRun(h, outcome(h, "updated", 0).calls);
    });
  });

  it.each([
    [
      "an empty core entry",
      () => ({ emptyEntry: true }),
      () => `the untrusted-text.esm.js in ${ARCHIVE} is empty`,
    ],
    [
      "a member recorded by an absolute path",
      (h) => ({ outside: join(h.root, "escaped") }),
      (h) =>
        `${ARCHIVE} holds ${join(h.root, "escaped")}, a path outside its tree`,
    ],
    [
      "a directory recorded by an absolute path",
      (h) => ({ outsideDirectory: join(h.root, "escaped") }),
      (h) =>
        `${ARCHIVE} holds ${join(h.root, "escaped")}/, a path outside its tree`,
    ],
    [
      "a link its SHA256SUMS lists",
      () => ({ link: "link.esm.js" }),
      () => `${ARCHIVE} holds link.esm.js, which is not a file or a directory`,
    ],
    [
      "a sparse member whose name ends in /",
      () => ({ sparse: "extra.esm.js/" }),
      () => differsAt("extra.esm.js"),
    ],
  ])("refuses a build with %s", (_, options, reason) => {
    const h = host();
    h.archive(options(h));
    const r = outcome(h, "refused", 1);
    expect(r.record.reason).toBe(reason(h));
    expect(named(r.calls, "npm")).toEqual([]);
    untouched(h);
  });

  describe("given an archive that is neither core's build nor a host tree", () => {
    const refusal = (options) => {
      const h = host();
      h.hostTree(options);
      const r = outcome(h, "refused", 1);
      expect(named(r.calls, "git init")).toEqual([]);
      untouched(h);
      return r.record.reason;
    };
    const NEITHER = `${ARCHIVE} is neither core's build nor a host tree: it has`;

    it("refuses one with no member of either", () => {
      expect(refusal({ without: HOST_TREE_MEMBERS })).toBe(
        `${NEITHER} no untrusted-text.esm.js and no services/broker.mjs`,
      );
    });

    it.each(HOST_TREE_MEMBERS)("refuses a host tree with no %s", (name) => {
      expect(refusal({ without: [name] })).toBe(
        `${NEITHER} no untrusted-text.esm.js and no ${name}`,
      );
    });

    it("refuses one with members of both", () => {
      expect(refusal({ extra: ["untrusted-text.esm.js"] })).toBe(
        `${NEITHER} both untrusted-text.esm.js and services/broker.mjs`,
      );
    });

    it("refuses one with members of both, core's under a longer spelling", () => {
      expect(
        refusal({
          extra: ["././untrusted-text.esm.js"],
          manifest: (text) => text.replace("././", "./"),
        }),
      ).toBe(`${NEITHER} both untrusted-text.esm.js and services/broker.mjs`);
    });

    it("refuses one that is not an archive", () => {
      const h = host();
      h.serve(ARCHIVE, "not an archive\n");
      const r = outcome(h, "refused", 1);
      expect(r.record.reason).toBe(
        `the member names of ${ARCHIVE} could not be read`,
      );
      untouched(h);
    });
  });

  it("skips the day when main moved between the read and the fetch", () => {
    const h = host();
    h.set("fetched", OTHER);
    const r = outcome(h, "skipped", 0);
    expect(r.record.reason).toContain(`main moved from ${TIP} to ${OTHER}`);
    untouched(h);
  });

  it("fails without switching when the broker workspace does not install", () => {
    const h = host();
    h.set("fail-npm");
    const r = outcome(h, "failed", 1);
    expect(r.record.reason).toContain("npm ci");
    untouched(h);
  });

  it("checks, downloads, verifies and stages a fresh tree on the run after a failed install", () => {
    const h = host();
    h.unset("var/lib/alcove-host-pull/deployed");
    h.set(`fail-verify-${TIP}`);
    outcome(h, "failed", 1);
    const leftover = join(h.broker, "trees", TIP, "left-by-the-failed-run");
    writeFileSync(leftover, "");

    const again = outcome(h, "failed", 1);
    expect(again.record).toMatchObject({
      deployed_commit: "",
      linked_commit: TIP,
      main_commit: TIP,
    });
    expect(again.record.reason).toContain("verify.sh failed at");
    expectFullRun(h, again.calls);
    expect(existsSync(leftover)).toBe(false);
    expect(h.trees()).toEqual([TIP, DEPLOYED]);

    h.unset(`fail-verify-${TIP}`);
    const passed = outcome(h, "updated", 0);
    expect(passed.record).toMatchObject({
      deployed_commit: TIP,
      linked_commit: TIP,
    });
    expect(h.marker()).toBe(`${TIP}\n`);
    expectFullRun(h, passed.calls);

    outcome(h, "unchanged", 0);
  });

  describe("a tree placed by hand at the tip's path, its build matching its SHA256SUMS", () => {
    // Linked, with an install script of its own that the pull must never run.
    const handPlaced = () => {
      const h = host();
      const tree = join(h.broker, "trees", TIP);
      const dist = join(tree, "packages/core/dist");
      mkdirSync(dist, { recursive: true });
      const build = "export {};\n";
      writeFileSync(join(dist, "untrusted-text.esm.js"), build);
      writeFileSync(
        join(dist, "SHA256SUMS"),
        `${sha256(build)}  untrusted-text.esm.js\n`,
      );
      for (const dir of ["broker", "relay"]) {
        writeStub(
          join(tree, "infra", dir, "install.sh"),
          `printf 'hand-placed ${dir}\\n' >> '${h.root}/calls'`,
        );
      }
      rmSync(join(h.broker, "src"));
      symlinkSync(`trees/${TIP}`, join(h.broker, "src"));
      return { h, tree };
    };

    it("is replaced by a fresh tree through every step", () => {
      const { h, tree } = handPlaced();
      const r = outcome(h, "updated", 0);
      expectFullRun(h, r.calls);
      expect(named(r.calls, "hand-placed")).toEqual([]);
      expect(
        readFileSync(
          join(tree, "packages/core/dist/untrusted-text.esm.js"),
          "utf8",
        ),
      ).toContain("shared2.esm.js");
      expect(h.trees()).toEqual([TIP, DEPLOYED]);
    });

    it("is not installed when CI did not pass on the tip", () => {
      const { h } = handPlaced();
      h.runs([
        ...GREEN,
        workflowRun("Static Checks", { conclusion: "failure" }),
      ]);
      const r = outcome(h, "refused", 1);
      expect(named(r.calls, "hand-placed")).toEqual([]);
      expect(named(r.calls, "systemctl")).toEqual([]);
      expect(h.marker()).toBe(`${DEPLOYED}\n`);
    });
  });

  it("records failed when a signal stops it during a long step", async () => {
    const h = host();
    h.set("slow-npm");
    const child = spawn(BASH, [join(PULL_DIR, "pull.sh")], {
      env: h.env,
      detached: true,
      stdio: "ignore",
    });
    const exited = new Promise((done) => child.on("exit", done));
    try {
      const deadline = Date.now() + 10_000;
      while (!existsSync(join(h.root, "npm-started"))) {
        expect(Date.now()).toBeLessThan(deadline);
        await new Promise((done) => setTimeout(done, 20));
      }
      // systemd stops a unit by signalling its whole control group.
      process.kill(-child.pid, "SIGTERM");
      expect(await exited).toBe(1);
    } finally {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group has already exited.
      }
    }
    expect(h.record()).toMatchObject({
      outcome: "failed",
      reason: "pull.sh was stopped by a signal",
      deployed_commit: DEPLOYED,
      main_commit: TIP,
    });
    expect(h.link()).toBe(`trees/${DEPLOYED}`);
    expect(existsSync(join(h.root, "var/lib/alcove-host-pull/work"))).toBe(
      false,
    );
  });

  it("fails when main cannot be read", () => {
    const h = host();
    h.set("fail-ls-remote");
    const r = outcome(h, "failed", 1);
    expect(r.record).toMatchObject({
      deployed_commit: DEPLOYED,
      main_commit: "",
    });
    untouched(h);
  });

  it.each([
    [
      "a directory",
      (h) => {
        rmSync(join(h.broker, "src"));
        mkdirSync(join(h.broker, "src"));
      },
    ],
    [
      "a link outside the trees",
      (h) => {
        rmSync(join(h.broker, "src"));
        symlinkSync("/opt/alcove-src", join(h.broker, "src"));
      },
    ],
  ])("fails before reading main when the broker's src is %s", (_, make) => {
    const h = host();
    make(h);
    const r = outcome(h, "failed", 1);
    expect(r.record).toMatchObject({
      deployed_commit: DEPLOYED,
      linked_commit: "",
    });
    expect(r.calls).toEqual([]);
  });

  it("refuses to run as anyone but root, writing nothing", () => {
    const h = host();
    h.set("uid", "1000");
    const r = h.run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("run it as root");
    expect(r.record).toBeUndefined();
    expect(r.calls).toEqual([]);
  });
});

describe("workflow-runs.mjs", () => {
  const verdict = (...pages) => {
    const dir = fixtureDir("workflow-runs-");
    const files = pages.map((runs, index) => {
      const file = join(dir, `page-${index + 1}.json`);
      const total = pages.reduce((sum, page) => sum + page.length, 0);
      writeFileSync(
        file,
        JSON.stringify({
          total_count: total,
          workflow_runs: JSON.parse(workflowRuns(runs)).map((run) => ({
            ...run,
            id: run.id + index * 1000,
          })),
        }),
      );
      return file;
    });
    const result = spawnSync(
      process.execPath,
      [join(PULL_DIR, "workflow-runs.mjs"), TIP, ...files],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  const PAIRED =
    "cancelled beside a successful run of the same workflow and branch";

  it("passes cancelled runs each beside a successful run of their workflow and branch", () => {
    expect(
      verdict([
        workflowRun("CodeQL"),
        workflowRun("CodeQL", { conclusion: "cancelled" }),
        workflowRun("CodeQL", { conclusion: "cancelled" }),
        workflowRun("Deploy the Project Site", { conclusion: "cancelled" }),
        workflowRun("Deploy the Project Site"),
      ]),
    ).toBe(`green 2 succeeded, 3 ${PAIRED}`);
  });

  const STAGING_RUNS = [
    ["cancelled", { conclusion: "cancelled" }],
    ["failed", { conclusion: "failure" }],
    ["successful", {}],
    ["unfinished", { status: "in_progress", conclusion: null }],
  ].map(([state, fields]) => [
    state,
    workflowRun("Static Checks", { head_branch: "staging", ...fields }),
  ]);

  it.each(STAGING_RUNS)("does not count a %s run on staging", (_, run) => {
    expect(verdict([run, workflowRun("Static Checks")])).toBe(
      "green 1 succeeded",
    );
    expect(verdict([run])).toBe("none");
    expect(verdict([run], [run])).toBe("none");
  });

  it("does not let a run on staging stand in for one on main", () => {
    expect(
      verdict([
        workflowRun("CodeQL", { head_branch: "staging" }),
        workflowRun("CodeQL", { conclusion: "failure" }),
      ]),
    ).toBe("red CodeQL (main)");
  });

  it.each([
    null,
    undefined,
    "",
    7,
    "Staging",
    "staging-2",
    "refs/heads/staging",
  ])("counts a run whose branch reads %j", (head_branch) => {
    const run = (fields) => workflowRun("CodeQL", { head_branch, ...fields });
    const main = workflowRun("Static Checks");
    expect(verdict([main, run({ conclusion: "failure" })])).toMatch(
      /^red CodeQL/,
    );
    expect(verdict([main, run({ conclusion: "cancelled" })])).toMatch(
      /^red CodeQL/,
    );
    expect(
      verdict([main, run({ status: "queued", conclusion: null })]),
    ).toMatch(/^pending CodeQL/);
  });

  it("pairs a cancelled run with its successful twin on another page", () => {
    expect(
      verdict(
        [workflowRun("CodeQL", { conclusion: "cancelled" })],
        [workflowRun("CodeQL")],
      ),
    ).toBe(`green 1 succeeded, 1 ${PAIRED}`);
  });

  it("reports only the count when no run was cancelled", () => {
    expect(verdict([workflowRun("CodeQL")])).toBe("green 1 succeeded");
  });

  it.each([
    ["no other run of its workflow", [workflowRun("CodeQL")]],
    [
      "only cancelled runs of its workflow",
      [workflowRun("Image Smoke", { conclusion: "cancelled" })],
    ],
    [
      "a failed run of its workflow",
      [workflowRun("Image Smoke", { conclusion: "failure" })],
    ],
    [
      "a successful run of its workflow on another branch",
      [workflowRun("Image Smoke", { head_branch: "release/1.0" })],
    ],
    [
      "a successful run of its workflow on staging",
      [workflowRun("Image Smoke", { head_branch: "staging" })],
    ],
    [
      "a successful run of another workflow with the same name",
      [workflowRun("Image Smoke", { workflow_id: 1 })],
    ],
    [
      "a run of its workflow that has not completed",
      [workflowRun("Image Smoke", { status: "in_progress", conclusion: null })],
    ],
  ])("refuses a cancelled run beside %s", (_, others) => {
    expect(
      verdict([
        ...others,
        workflowRun("Image Smoke", { conclusion: "cancelled" }),
      ]),
    ).toMatch(/^red .*Image Smoke \(main\)/);
  });

  it.each([
    ["no workflow_id", { workflow_id: undefined }],
    ["a workflow_id that is a string", { workflow_id: "300000" }],
    ["no head_branch", { head_branch: null }],
  ])(
    "refuses a cancelled run with %s beside a run alike in it",
    (_, fields) => {
      expect(
        verdict([
          workflowRun("Image Smoke", fields),
          workflowRun("Image Smoke", { conclusion: "cancelled", ...fields }),
        ]),
      ).toMatch(/^red Image Smoke/);
    },
  );

  it.each([
    "failure",
    "timed_out",
    "neutral",
    "skipped",
    "action_required",
    "stale",
    "startup_failure",
    null,
  ])(
    "refuses a completed run with conclusion %s beside a successful twin",
    (conclusion) => {
      expect(
        verdict([workflowRun("CodeQL"), workflowRun("CodeQL", { conclusion })]),
      ).toBe("red CodeQL (main)");
    },
  );
});

describe("install.sh", () => {
  it("installs the pull and its units by rename, and enables nothing", () => {
    const h = host();
    const r = h.run(join(PULL_DIR, "install.sh"));
    expect(r.status, r.stderr).toBe(0);
    for (const file of ["pull.sh", "workflow-runs.mjs"]) {
      const installed = join(h.root, "opt/alcove-host-pull", file);
      expect(readFileSync(installed, "utf8")).toBe(
        readFileSync(join(PULL_DIR, file), "utf8"),
      );
      expect(lstatSync(installed).mode & 0o777).toBe(0o755);
    }
    for (const unit of ["alcove-host-pull.service", "alcove-host-pull.timer"]) {
      expect(
        readFileSync(join(h.root, "etc/systemd/system", unit), "utf8"),
      ).toBe(readFileSync(join(PULL_DIR, unit), "utf8"));
    }
    const tmpfiles = join(h.root, "etc/tmpfiles.d/alcove-maintenance.conf");
    expect(readFileSync(tmpfiles, "utf8")).toBe(
      readFileSync(
        join(repo, "infra/tmpfiles.d/alcove-maintenance.conf"),
        "utf8",
      ),
    );
    expect(r.calls).toEqual([
      `systemd-tmpfiles --create ${tmpfiles}`,
      "systemctl daemon-reload",
      "systemctl try-restart alcove-host-pull.timer",
    ]);
  });

  it("is installed by neither the relay's nor the broker's install script", () => {
    for (const script of [
      "infra/relay/install.sh",
      "infra/broker/install.sh",
    ]) {
      expect(readFileSync(join(repo, script), "utf8")).not.toContain(
        "host-pull",
      );
    }
  });

  // pull.sh rolls back on a failed verify.sh only through the relay install's
  // exit status: its last command must be verify.sh, with nothing after it.
  it("runs verify.sh as infra/relay/install.sh's last command", () => {
    const lines = readFileSync(join(repo, "infra/relay/install.sh"), "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines.at(-1)).toMatch(/^(\w+="[^"]*" )*"\$LIBEXEC\/verify\.sh"$/);
  });

  it.each([
    [BASH, "-n", "pull.sh"],
    [BASH, "-n", "install.sh"],
    [process.execPath, "--check", "workflow-runs.mjs"],
  ])("%s %s %s parses", (command, flag, file) => {
    const result = spawnSync(command, [flag, join(PULL_DIR, file)], {
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
  });
});

describe("alcove-host-pull units", () => {
  const read = (path) => readFileSync(join(repo, path), "utf8");
  const setting = (text, name) => {
    const matches = [...text.matchAll(new RegExp(`^${name}=(.*)$`, "gm"))];
    expect(matches, name).toHaveLength(1);
    return matches[0][1].trim();
  };

  it("does not catch up at boot, outside the schedule", () => {
    expect(
      setting(read("infra/host-pull/alcove-host-pull.timer"), "Persistent"),
    ).toBe("false");
  });

  it("runs the installed copy under the maintenance lock, after the OS update", () => {
    const service = read("infra/host-pull/alcove-host-pull.service");
    expect(setting(service, "ExecStart")).toMatch(
      / \/run\/alcove-maintenance\/lock \/usr\/bin\/timeout -k \d+ \d+ \/opt\/alcove-host-pull\/pull\.sh$/,
    );
    expect(setting(service, "After").split(/\s+/)).toContain(
      "alcove-relay-os-update.service",
    );
  });
});
