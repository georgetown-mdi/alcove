// The release's Windows installer: release.yaml calls native_package.yaml, then
// attests and attaches the MSI only when it is the file the packaged-exchange
// job tested. This holds that nothing else of the release waits for it, that a
// skipped test or another file stops both jobs, and what the release's notes
// say with and without it. The steps run under bash with gh stubbed. What it
// cannot see is what GitHub does with the call, which a dry run shows, or with
// the attestation and a draft release's files, which only a release shows.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";
import {
  WINDOWS_INSTALLER,
  recordedDigests,
  recordedInstaller,
} from "./release-read-back.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const release = workflowDocument(ROOT, `${WORKFLOW_DIR}/release.yaml`);
const native = workflowDocument(ROOT, `${WORKFLOW_DIR}/native_package.yaml`);

const FILE = WINDOWS_INSTALLER.file;
const VERSION = "1.2.3";
const BYTES = "the installer\n";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

const stepIn = (job, name) =>
  release.jobs[job].steps.find((step) => step.name === name);
const CHECK = stepIn(
  "windows-installer-attest",
  "Check the installer is the one that was tested",
);
const ATTACH = stepIn(
  "windows-installer-publish",
  "Attach the installer, read it back and say so in the notes",
);

// gh over a folder standing for the draft release: its files, and its notes in
// `body`. ALCOVE_SERVED is served in place of an uploaded file's own bytes.
// ALCOVE_FAILS is "upload", which loses the file the upload replaces, or "edit",
// which fails a notes edit that follows an upload.
const GH_STUB = `gh() {
  case "$2" in
    upload)
      if [ "\${ALCOVE_FAILS:-}" = upload ]; then
        mv "$RELEASE/${FILE}" "$RELEASE/lost"
        return 1
      fi
      printf '%s\\n' "$4" >"$RELEASE/label"
      cp "\${4%%#*}" "$RELEASE/"
      if [ -n "\${ALCOVE_SERVED:-}" ]; then printf '%s' "$ALCOVE_SERVED" >"$RELEASE/${FILE}"; fi
      ;;
    download) mkdir -p "$7" && cp "$RELEASE/$5" "$7/" ;;
    view) cat "$RELEASE/body" ;;
    edit)
      if [ "\${ALCOVE_FAILS:-}" = edit ] && [ -e "$RELEASE/label" ]; then return 1; fi
      cp "$5" "$RELEASE/body"
      ;;
  esac
}
`;

/**
 * `step` run on a downloaded installer, a draft's notes and, in `present`, the
 * bytes of an installer the draft already has.
 */
function run(
  step,
  { body = "", present, tested = sha256(BYTES), served = "", fails = "" } = {},
) {
  const scratch = mkdtempSync(join(tmpdir(), "release-installer-"));
  try {
    const draft = join(scratch, "draft");
    mkdirSync(draft);
    writeFileSync(join(draft, "body"), body);
    if (present !== undefined) writeFileSync(join(draft, FILE), present);
    mkdirSync(join(scratch, "windows-installer"));
    writeFileSync(join(scratch, "windows-installer", FILE), BYTES);
    const result = spawnSync("bash", ["--norc", "-c", GH_STUB + step.run], {
      env: {
        PATH: process.env.PATH,
        RUNNER_TEMP: scratch,
        RELEASE: draft,
        ALCOVE_TAG: `v${VERSION}`,
        TESTED_SHA256: tested,
        ALCOVE_SERVED: served,
        ALCOVE_FAILS: fails,
      },
      encoding: "utf8",
    });
    return {
      status: result.status,
      stderr: result.stderr,
      body: readFileSync(join(draft, "body"), "utf8"),
      attached: existsSync(join(draft, FILE))
        ? readFileSync(join(draft, FILE), "utf8")
        : undefined,
      label: existsSync(join(draft, "label"))
        ? readFileSync(join(draft, "label"), "utf8").trim()
        : undefined,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The notes the setup-scripts job creates the draft release with. */
function firstNotes() {
  const scratch = mkdtempSync(join(tmpdir(), "release-first-notes-"));
  try {
    const digest = `sha256:${"a".repeat(64)}`;
    const { status } = spawnSync(
      "bash",
      [
        "--norc",
        "-c",
        stepIn("setup-scripts", "Record the release's digests").run,
      ],
      {
        env: {
          PATH: process.env.PATH,
          RUNNER_TEMP: scratch,
          GITHUB_STEP_SUMMARY: join(scratch, "summary"),
          ALCOVE_TAG: `v${VERSION}`,
          DEFAULT_DIGEST: digest,
          FIPS_DIGEST: digest,
          SFTP_RELAY_DIGEST: digest,
          CHART_DIGEST: digest,
        },
      },
    );
    expect(status).toBe(0);
    return readFileSync(join(scratch, "release-digests.md"), "utf8");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const NONE = "This release has no Windows installer. Use the container image.";

describe("the release's Windows installer jobs", () => {
  const OWN = Object.keys(release.jobs).filter((id) =>
    id.startsWith("windows-installer"),
  );

  it("are needed by no other job of the release", () => {
    expect(OWN).toHaveLength(3);
    const waiting = Object.entries(release.jobs)
      .filter(([id]) => !OWN.includes(id))
      .filter(([, { needs = [] }]) =>
        [needs].flat().some((id) => OWN.includes(id)),
      )
      .map(([id]) => id);
    expect(waiting).toEqual([]);
  });

  it("attest and attach only after the packaged exchange and the release's own gates, each with its own write permission alone", () => {
    const {
      "windows-installer": call,
      "windows-installer-attest": attest,
      "windows-installer-publish": publish,
    } = release.jobs;
    expect(call.uses).toBe(`./${WORKFLOW_DIR}/native_package.yaml`);
    expect(call.with).toEqual({ release: true });
    expect(attest.needs).toEqual(["windows-installer", "publish"]);
    expect(attest.permissions).toEqual({
      "id-token": "write",
      attestations: "write",
    });
    expect(publish.needs).toEqual([
      "setup-scripts",
      "windows-installer",
      "windows-installer-attest",
    ]);
    expect(publish.permissions).toEqual({ contents: "write" });
    for (const { steps } of [attest, publish]) {
      expect(
        steps.filter(({ uses }) => /^(\.\/|actions\/checkout@)/.test(uses)),
      ).toEqual([]);
    }
    const attested = attest.steps.findIndex(({ uses }) =>
      (uses ?? "").startsWith("actions/attest-build-provenance@"),
    );
    expect(attested).toBeGreaterThan(attest.steps.indexOf(CHECK));
    expect(attest.steps[attested]?.with).toEqual({
      "subject-path": `\${{ runner.temp }}/windows-installer/${FILE}`,
    });
  });

  it("take the digest of the file the packaged-exchange job downloaded, before it installs it", () => {
    const { exchange, tree } = native.jobs;
    expect(native.on.workflow_call.outputs.sha256.value).toBe(
      "${{ jobs.exchange.outputs.sha256 }}",
    );
    expect(exchange.needs).toContain("tree");
    expect(exchange.outputs).toEqual({
      sha256: "${{ steps.tested.outputs.sha256 }}",
    });
    const at = (matches) => exchange.steps.findIndex(matches);
    const tested = at(({ id }) => id === "tested");
    expect(at(({ name }) => name === "Download the MSI")).toBeLessThan(tested);
    expect(tested).toBeLessThan(at(({ name }) => name === "Install the MSI"));
    expect(exchange.steps[tested].run).toContain(`download\\${FILE}`);
    expect(
      tree.steps.find(({ name }) => name === "Upload the MSI").with.path,
    ).toBe(`\${{ runner.temp }}/${FILE}`);
    const digest = "${{ needs.windows-installer.outputs.sha256 }}";
    expect(CHECK.env.TESTED_SHA256).toBe(digest);
    expect(release.jobs["windows-installer-publish"].env.TESTED_SHA256).toBe(
      digest,
    );
  });

  it("can re-run a failed job for as long as the MSI is kept", () => {
    const kept = (job, inputs) => {
      const { with: upload } = native.jobs[job].steps.find(({ uses }) =>
        (uses ?? "").startsWith("actions/upload-artifact@"),
      );
      const code = String(upload["retention-days"]);
      return runInNewContext(code.replace(/^\$\{\{|\}\}$/g, ""), { inputs });
    };
    expect(kept("tree", { release: true })).toBe(7);
    expect(kept("bundles", { release: true })).toBe(7);
    expect(kept("bundles", {})).toBe(1);
  });

  it("install from the lockfile alone, in a concurrency group no other run shares", () => {
    const setups = Object.values(native.jobs)
      .flatMap(({ steps }) => steps)
      .filter(({ uses }) => uses === "./.github/actions/setup");
    expect(setups.map((step) => step.with)).toEqual([
      { cache: "${{ !inputs.release }}" },
      { cache: "${{ !inputs.release }}" },
    ]);
    const group = (github, inputs = {}) =>
      native.concurrency.group.replace(/\$\{\{(.*?)\}\}/g, (_, code) =>
        runInNewContext(code, {
          github,
          inputs,
          format: (text, value) => text.replace("{0}", value),
        }),
      );
    const tag = { event_name: "push", ref: "refs/tags/v1.2.3", head_ref: "" };
    const released = (run_id) => group({ ...tag, run_id }, { release: true });
    expect(released(1)).not.toBe(released(2));
    const pullRequest = (head_ref, run_id) =>
      group({ event_name: "pull_request", head_ref, run_id });
    expect(pullRequest("topic", 1)).toBe(pullRequest("topic", 2));
    expect(pullRequest("run-1", 3)).not.toBe(released(1));
  });
});

describe("the installer attached to a release", () => {
  it("is the tested file, labelled a preview that is not signed", () => {
    expect(run(CHECK).status).toBe(0);
    const { status, attached, label } = run(ATTACH);
    expect(status).toBe(0);
    expect(attached).toBe(BYTES);
    expect(label.split("#")[1]).toBe(
      `Alcove for Windows x64, preview, not signed (${FILE})`,
    );
  });

  it.each([
    ["the packaged exchange was skipped", "", "reported no SHA-256"],
    ["the file is another one", sha256("other"), "is not the file the"],
  ])("is refused, unattested, when %s", (_when, tested, message) => {
    expect(run(CHECK, { tested })).toMatchObject({
      status: 1,
      stderr: expect.stringContaining(message),
    });
    expect(run(ATTACH, { body: NONE, tested })).toMatchObject({
      status: 1,
      stderr: expect.stringContaining(message),
      attached: undefined,
      body: NONE,
    });
  });

  it("is not named in the notes when the release serves other bytes", () => {
    const { status, stderr, body } = run(ATTACH, {
      body: firstNotes(),
      served: "other",
    });
    expect(status).toBe(1);
    expect(stderr).toContain("is not the file attached");
    expect(body).toBe(firstNotes());
  });

  it.each([
    ["upload fails and loses the earlier file", "upload", undefined],
    ["notes edit fails after the upload", "edit", BYTES],
  ])(
    "is not named in the notes when a second run's %s",
    (_what, fails, attached) => {
      const earlier = "an earlier build\n";
      const digest = (text) => recordedInstaller(VERSION, text).digest;
      const { body } = run(ATTACH, { body: firstNotes() });
      const named = body.replace(sha256(BYTES), sha256(earlier));
      expect(digest(named)).toBe(`sha256:${sha256(earlier)}`);
      const second = run(ATTACH, { body: named, present: earlier, fails });
      expect(second.status).not.toBe(0);
      expect(second.attached).toBe(attached);
      expect(second.body).toBe(firstNotes());
      const third = run(ATTACH, { body: second.body, present: attached });
      expect(third.status).toBe(0);
      expect(digest(third.body)).toBe(`sha256:${sha256(BYTES)}`);
    },
  );
});

describe("what the release's notes say of the installer", () => {
  const first = firstNotes();
  const count = (text, part) => text.split(part).length - 1;

  it("is that there is none, until one is attached", () => {
    expect(first).toContain(`### Windows installer\n\n${NONE}`);
    expect(recordedInstaller(VERSION, first)).toEqual({ missing: true });
  });

  it("is its digest, that it is a preview and that it is not signed, once one is", () => {
    const { status, body } = run(ATTACH, { body: first });
    expect(status).toBe(0);
    expect(body).not.toContain(NONE);
    expect(count(body, "### Windows installer")).toBe(1);
    expect(body).toContain("It is a preview and is not signed");
    expect(recordedInstaller(VERSION, body)).toEqual({
      digest: `sha256:${sha256(BYTES)}`,
    });
    expect(recordedDigests(VERSION, body)).toEqual(
      recordedDigests(VERSION, first),
    );
    expect(run(ATTACH, { body }).body).toBe(body);
  });

  it("changes no other line of notes a maintainer edited, with or without the section", () => {
    const edited = `## Changes\r\n\r\n- One.\r\n\r\n${first.replaceAll("\n", "\r\n")}\r\n## After\r\n\r\n- Two.\r\n`;
    const { body } = run(ATTACH, { body: edited });
    expect(body).not.toContain(NONE);
    expect(
      body.startsWith(edited.slice(0, edited.indexOf("### Windows"))),
    ).toBe(true);
    expect(body.endsWith("\n\n## After\r\n\r\n- Two.\r\n")).toBe(true);
    expect(recordedInstaller(VERSION, body).digest).toBeDefined();

    const without = run(ATTACH, { body: "## Changes\n\n- One.\n" }).body;
    expect(without).toMatch(
      /^## Changes\n\n- One\.\n\n### Windows installer\n/,
    );
    expect(recordedInstaller(VERSION, without).digest).toBeDefined();
  });
});
