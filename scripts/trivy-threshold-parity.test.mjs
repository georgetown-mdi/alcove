import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  IMAGE_SCAN_ACTION,
  IMAGE_SCAN_ACTION_FILE,
  parseWorkflow,
  readWorkflows,
  treeReferences,
  usesNodes,
  workflowDocument,
} from "./lib/workflows.mjs";

// The container image vulnerability scan runs from more than one place -- the
// pull-request gates in image_smoke.yaml and fips_base_image.yaml, the weekly
// scans of the published tags in published_images.yaml, and release.yaml's gate
// over each image it pushed, ahead of the tags -- and each calls one composite
// action, which holds the threshold as literal `with:` inputs. This holds that
// the scanner is run nowhere else, that the action states every threshold input
// at the value below, and that a call site can hand it only what names the site.
//
// The values are written out here so that a changed one fails until this file
// says the same, and a change to what every gate accepts is made on purpose.
//
// A gate is also what its failure reaches, and no `with:` input states that, so
// the keys that decide it are compared across the call sites: the step's
// `continue-on-error:` and `if:`, and the `continue-on-error:` of the job it
// sits in. A site whose finding cannot fail the workflow is a report under the
// gate's name and its threshold says nothing about what any run refuses, so it
// is held apart from the sites that gate unless RECORDED_FAILURE_MODES names it
// with the reason.
//
// What it cannot see: whether the threshold is the right one, whether a run
// used the file the tree holds, and any scan invoked by a `run:` line rather
// than by the action. The failure keys are read as text and no expression is
// evaluated, so `continue-on-error: ${{ ... }}` counts as report-only on every
// leg rather than the ones the expression picks, and an `if:` is read as a
// condition without reading what it selects -- a site narrowed from every
// trigger to one keeps the failure mode it had. Only `.github/workflows` is
// read for call sites, so a scan called from another composite action is not
// compared at all. A tree with fewer than two sites would satisfy the
// comparison vacuously, so the count is asserted too.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const TRIVY_ACTION = "aquasecurity/trivy-action";

// What the gate accepts, as the action passes it to the scanner.
const THRESHOLD = {
  "scan-type": "image",
  scanners: "vuln",
  "vuln-type": "os,library",
  severity: "HIGH,CRITICAL",
  "ignore-unfixed": true,
  trivyignores: ".github/trivyignore.yaml",
  "exit-code": "1",
};

// Inputs that name the site rather than the gate, and so the only ones the
// action takes. `image-ref` is the image each one reads; `format`, `output` and
// `limit-severities-for-sarif` are where the findings go, which is SARIF for
// the legs that upload code-scanning alerts and a table for the ones that
// report on a run summary. `cache` is where the scanner and its database come
// from; release-dry-run.test.mjs holds the release's value. An entry here is a
// decision that the input says nothing about what the gate accepts.
const PER_SITE_INPUTS = [
  "image-ref",
  "format",
  "output",
  "limit-severities-for-sarif",
  "cache",
];

// Call sites whose failure controls hold them to something other than what
// the rest of the tree runs, each named by file, job and step id with the
// reason in words. An entry is a decision that a scan under this name reports
// rather than gates, so it states what makes it report-only and what ends
// that. The `if:` and `continue-on-error:` are recorded as written and
// compared against the file, so an entry the step it names does not match
// fails instead of standing as an exemption for a reason the step has
// dropped.
const RECORDED_FAILURE_MODES = [];

/**
 * What names one step across the tree: its file, the job it sits in, and its
 * own id. A step id is unique within its job only, so two jobs of one file may
 * each hold a step called `scan` and the job name is part of this name. A step
 * with no id, and a composite action's step under no job at all, are named by
 * the position they sit at instead.
 */
const siteOf = (path, node) =>
  node.id === null || node.jobName === null
    ? `${path} ${node.location}`
    : `${path} ${node.jobName} ${node.id}`;

/** Every call of the scan action in the given workflows, in document order. */
function callSitesIn(workflows) {
  return workflows.flatMap(({ path, source }) =>
    usesNodes(parseWorkflow(path, source))
      .filter((node) => node.uses === IMAGE_SCAN_ACTION)
      .map((node) => ({
        site: siteOf(path, node),
        inputs: node.inputs ?? {},
        condition: node.condition,
        continueOnError: node.continueOnError,
        jobContinueOnError: node.jobContinueOnError,
      })),
  );
}

/** A failure key as the file writes it, or null where it is unset. */
const asWritten = (value) =>
  value === null || value === undefined ? null : String(value).trim();

/** Whether a `continue-on-error:` value leaves a failure able to fail the run. */
const leavesFailuresEnforced = (value) => {
  const written = asWritten(value);
  return written === null || written === "false";
};

/** Whether a finding at this invocation fails the workflow it runs in. */
const failsTheWorkflow = (invocation) =>
  leavesFailuresEnforced(invocation.continueOnError) &&
  leavesFailuresEnforced(invocation.jobContinueOnError);

/** When an invocation runs at all, as far as the file says. */
const runsWhen = (invocation) =>
  invocation.condition === null
    ? "on every run of its job"
    : "under a condition";

/** The keys deciding what a finding at one site reaches, as written. */
const failureControlsOf = (entry) => ({
  condition: asWritten(entry.condition),
  continueOnError: asWritten(entry.continueOnError),
  jobContinueOnError: asWritten(entry.jobContinueOnError),
});

const CONTROL_KEYS = {
  condition: "if",
  continueOnError: "continue-on-error",
  jobContinueOnError: "the job's continue-on-error",
};

const describeControls = (controls) =>
  Object.entries(controls)
    .map(
      ([key, value]) =>
        `${CONTROL_KEYS[key]} ${value === null ? "unset" : value}`,
    )
    .join(", ");

const sameControls = (first, second) =>
  Object.keys(first).every((key) => first[key] === second[key]);

/**
 * Which keys keep a report-only invocation's finding out of the run's result.
 * Both are named where both are set: dropping only the key a message states
 * leaves the invocation reporting under the other one.
 */
const reportsBecause = (invocation) =>
  [
    leavesFailuresEnforced(invocation.continueOnError)
      ? null
      : `it sets continue-on-error to ${asWritten(invocation.continueOnError)}`,
    leavesFailuresEnforced(invocation.jobContinueOnError)
      ? null
      : `its job sets continue-on-error to ${asWritten(invocation.jobContinueOnError)}`,
  ]
    .filter((cause) => cause !== null)
    .join(" and ");

/**
 * Every departure from one failure mode across `invocations`, as messages: an
 * entry in `records` the step it names does not match, a report-only
 * invocation no entry admits, and a difference in when two of them run.
 */
function failureModeProblems(invocations, records) {
  const problems = [];
  const bySite = new Map(
    invocations.map((invocation) => [invocation.site, invocation]),
  );

  for (const record of records) {
    const invocation = bySite.get(record.site);
    if (invocation === undefined) {
      problems.push(
        `RECORDED_FAILURE_MODES names ${record.site}, which matches no ${IMAGE_SCAN_ACTION} step under .github/workflows. Point the entry at the step's file, job and id, or drop it with the step.`,
      );
      continue;
    }
    if ((asWritten(record.reason) ?? "") === "") {
      problems.push(
        `RECORDED_FAILURE_MODES admits ${record.site} without saying why. State what makes this invocation report-only and what ends that, so the entry can be retired by whoever ends it.`,
      );
    }
    const held = failureControlsOf(invocation);
    const recorded = failureControlsOf(record);
    if (!sameControls(recorded, held)) {
      problems.push(
        `${record.site} holds ${describeControls(held)} and RECORDED_FAILURE_MODES records it at ${describeControls(recorded)}, so the reason the entry states is not the one in force. Rewrite the entry against the step, or drop it where the step gates like the rest.`,
      );
    }
  }

  const compared = invocations.filter(
    ({ site }) => !records.some((record) => record.site === site),
  );
  for (const invocation of compared) {
    if (!failsTheWorkflow(invocation)) {
      problems.push(
        `${invocation.site} reports rather than gates, because ${reportsBecause(invocation)}, so a finding there cannot fail the workflow while its inputs hold it out as the same gate as the invocations that can. Drop the key, or record the site in RECORDED_FAILURE_MODES with what makes it report-only and what ends that.`,
      );
    }
  }

  const [first, ...rest] = compared;
  for (const invocation of rest) {
    if (runsWhen(invocation) !== runsWhen(first)) {
      problems.push(
        `${invocation.site} runs ${runsWhen(invocation)} and ${first.site} runs ${runsWhen(first)}, so the two do not answer for the same runs and the threshold they share is enforced on different ones. Give them the same condition, or record the difference in RECORDED_FAILURE_MODES with the reason.`,
      );
    }
  }

  return problems;
}

/** One synthetic job running the scan, with the entry's keys written in. */
const fixtureJob = (name, stepId, entry) => [
  `  ${name}:`,
  ...(entry.job ?? []).map((line) => `    ${line}`),
  "    steps:",
  `      - id: ${stepId}`,
  ...(entry.step ?? []).map((line) => `        ${line}`),
  `        uses: ${IMAGE_SCAN_ACTION}`,
  "        with:",
  "          image-ref: example:latest",
];

/** Call sites in one synthetic workflow per entry, for the cases below. */
const fixtureInvocations = (entries) =>
  callSitesIn(
    entries.map((entry, index) => ({
      path: `.github/workflows/fixture-${index}.yaml`,
      source: ["jobs:", ...fixtureJob("scan", `scan_${index}`, entry)].join(
        "\n",
      ),
    })),
  );

const fixtureSite = (index) =>
  `.github/workflows/fixture-${index}.yaml scan scan_${index}`;

const SHARED_ID_FIXTURE = ".github/workflows/fixture-shared-id.yaml";

/**
 * Call sites in one synthetic workflow whose jobs all give their step
 * the same id, which GitHub accepts: a step id is unique within its job only.
 */
const sharedStepIdInvocations = (entries) =>
  callSitesIn([
    {
      path: SHARED_ID_FIXTURE,
      source: [
        "jobs:",
        ...entries.flatMap((entry, index) =>
          fixtureJob(`job_${index}`, "scan", entry),
        ),
      ].join("\n"),
    },
  ]);

const sharedStepIdSite = (index) => `${SHARED_ID_FIXTURE} job_${index} scan`;

describe("the image vulnerability scan's threshold", () => {
  const action = workflowDocument(repoRoot, IMAGE_SCAN_ACTION_FILE);
  const scanner = usesNodes(action);
  const callSites = callSitesIn(readWorkflows(repoRoot));

  it("is set in the scan action alone, the one place that runs the scanner", () => {
    const { workflowReferences, actionReferences } = treeReferences(repoRoot);
    expect(
      [...workflowReferences, ...actionReferences]
        .filter(({ name }) => name === TRIVY_ACTION)
        .map(({ file }) => file),
      `a ${TRIVY_ACTION} step outside ${IMAGE_SCAN_ACTION_FILE} sets a threshold of its own. Call ${IMAGE_SCAN_ACTION} there instead.`,
    ).toEqual([IMAGE_SCAN_ACTION_FILE]);
  });

  it("is written out in full, with no key keeping a finding from the caller", () => {
    expect(scanner).toHaveLength(1);
    const [step] = scanner;
    expect(
      step.inputs,
      "what every image scan accepts has changed. If that is intended, change THRESHOLD here in the same commit.",
    ).toEqual({
      ...THRESHOLD,
      ...Object.fromEntries(
        PER_SITE_INPUTS.map((key) => [key, `\${{ inputs.${key} }}`]),
      ),
    });
    expect(step.condition).toBeNull();
    expect(step.continueOnError).toBeNull();
  });

  it("takes from a call site only what names the site", () => {
    expect(Object.keys(action.inputs).sort()).toEqual(
      [...PER_SITE_INPUTS].sort(),
    );
    for (const { site, inputs } of callSites) {
      expect(
        Object.keys(inputs).filter((key) => !PER_SITE_INPUTS.includes(key)),
        `${site} passes an input ${IMAGE_SCAN_ACTION} does not take, which GitHub drops with a warning. Set a threshold input in ${IMAGE_SCAN_ACTION_FILE}, for every site.`,
      ).toEqual([]);
      expect(inputs, `${site} names no image to scan.`).toHaveProperty([
        "image-ref",
      ]);
    }
  });

  it("is read by more than one call site, so the comparison is not vacuous", () => {
    expect(
      callSites.length,
      `fewer than two ${IMAGE_SCAN_ACTION} steps were found under .github/workflows, so the failure-mode comparison holds nothing. Point it at the scan's new home, or drop it with the scan.`,
    ).toBeGreaterThan(1);
  });

  it("fails the workflow at every call site, or records what stops it", () => {
    expect(failureModeProblems(callSites, RECORDED_FAILURE_MODES)).toEqual([]);
  });
});

describe("the failure-mode comparison", () => {
  it("reads two invocations with no failure keys as answering for the same runs", () => {
    expect(failureModeProblems(fixtureInvocations([{}, {}]), [])).toEqual([]);
  });

  it("fails an invocation whose own continue-on-error keeps a finding out of the run", () => {
    expect(
      failureModeProblems(
        fixtureInvocations([{}, { step: ["continue-on-error: true"] }]),
        [],
      ),
    ).toEqual([
      expect.stringContaining(
        `${fixtureSite(1)} reports rather than gates, because it sets continue-on-error to true`,
      ),
    ]);
  });

  it("fails an invocation whose job's continue-on-error keeps a finding out of the run", () => {
    expect(
      failureModeProblems(
        fixtureInvocations([{}, { job: ["continue-on-error: true"] }]),
        [],
      ),
    ).toEqual([
      expect.stringContaining(
        `${fixtureSite(1)} reports rather than gates, because its job sets continue-on-error to true`,
      ),
    ]);
  });

  it("names both keys where the step and its job each keep a finding out of the run", () => {
    expect(
      failureModeProblems(
        fixtureInvocations([
          {},
          {
            job: ["continue-on-error: true"],
            step: ["continue-on-error: true"],
          },
        ]),
        [],
      ),
    ).toEqual([
      expect.stringContaining(
        `${fixtureSite(1)} reports rather than gates, because it sets continue-on-error to true and its job sets continue-on-error to true`,
      ),
    ]);
  });

  it("reads two jobs of one file sharing a step id as two invocations", () => {
    expect(
      failureModeProblems(
        sharedStepIdInvocations([
          { step: ["continue-on-error: true"] },
          { step: ["continue-on-error: true"] },
        ]),
        [
          {
            site: sharedStepIdSite(1),
            condition: null,
            continueOnError: "true",
            jobContinueOnError: null,
            reason: "Its base image has findings no pin movement clears.",
          },
        ],
      ),
    ).toEqual([
      expect.stringContaining(
        `${sharedStepIdSite(0)} reports rather than gates, because it sets continue-on-error to true`,
      ),
    ]);
  });

  it("fails an invocation running under a condition the others do not", () => {
    expect(
      failureModeProblems(
        fixtureInvocations([
          {},
          { step: ["if: ${{ github.event_name != 'pull_request' }}"] },
        ]),
        [],
      ),
    ).toEqual([
      expect.stringContaining(
        `${fixtureSite(1)} runs under a condition and ${fixtureSite(0)} runs on every run of its job`,
      ),
    ]);
  });

  it("admits a report-only invocation a record names with its reason", () => {
    expect(
      failureModeProblems(
        fixtureInvocations([{}, { step: ["continue-on-error: true"] }]),
        [
          {
            site: fixtureSite(1),
            condition: null,
            continueOnError: "true",
            jobContinueOnError: null,
            reason: "Its base image has findings no pin movement clears.",
          },
        ],
      ),
    ).toEqual([]);
  });

  it("fails a record that admits an invocation without saying why", () => {
    expect(
      failureModeProblems(
        fixtureInvocations([{}, { step: ["continue-on-error: true"] }]),
        [
          {
            site: fixtureSite(1),
            condition: null,
            continueOnError: "true",
            jobContinueOnError: null,
            reason: "  ",
          },
        ],
      ),
    ).toEqual([
      expect.stringContaining(
        `RECORDED_FAILURE_MODES admits ${fixtureSite(1)} without saying why`,
      ),
    ]);
  });

  it("fails a record the step it names does not match", () => {
    expect(
      failureModeProblems(fixtureInvocations([{}, {}]), [
        {
          site: fixtureSite(1),
          condition: null,
          continueOnError: "true",
          jobContinueOnError: null,
          reason: "Its base image has findings no pin movement clears.",
        },
      ]),
    ).toEqual([
      expect.stringContaining(
        `${fixtureSite(1)} holds if unset, continue-on-error unset, the job's continue-on-error unset and RECORDED_FAILURE_MODES records it at if unset, continue-on-error true, the job's continue-on-error unset`,
      ),
    ]);
  });

  it("fails a record naming a step the tree does not hold", () => {
    expect(
      failureModeProblems(fixtureInvocations([{}, {}]), [
        {
          site: fixtureSite(4),
          condition: null,
          continueOnError: "true",
          jobContinueOnError: null,
          reason: "Its base image has findings no pin movement clears.",
        },
      ]),
    ).toEqual([
      expect.stringContaining(
        `RECORDED_FAILURE_MODES names ${fixtureSite(4)}, which matches no ${IMAGE_SCAN_ACTION} step`,
      ),
    ]);
  });
});
