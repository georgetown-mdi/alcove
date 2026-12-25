#!/usr/bin/env node
// Applies the Kubernetes manifests docs/DEPLOYMENT.md hands the operator to a
// kind cluster and runs three exchanges and `alcove doctor mount` through them,
// under the Pod Security "restricted" profile: once as the image's own user
// (no runAsUser) and once as a random uid with gid 0, the way OpenShift's
// restricted-v2 SCC starts a pod. Every pod, the fixtures' included, takes the
// doc's hardened settings (hardeningGaps) and its emptyDir scratch volumes.
// Then the same two identities install the Helm chart in charts/alcove, run
// three exchanges through it, and upgrade, uninstall and reinstall it around
// the key claim (runChartPass), and read the mode the CLI reports for a
// signing identity mounted from a Secret, directly and as the chart mounts it
// (measureSigningIdentityMode). Those are four passes, each in a namespace of
// its own, run PASSES_AT_ONCE at a time on the one cluster, their output lines
// named for the namespace. Run by image_smoke.yaml against the image it built,
// once per Kubernetes version its matrix names; a local run is described in
// docs/TESTING.md.
//
// Usage: kubernetes-example-check.mjs <image> [--node-image IMAGE]
//          [--cluster NAME] [--keep-cluster]
//
// `--node-image` is the kind node image the created cluster runs, pinned by
// digest, and with it the Kubernetes version; the check fails when the
// cluster reports another version.
//
// The manifests are read out of the doc's "Kubernetes and OpenShift" section,
// so the check applies what an operator copies. What it changes in them is
// the fixture: the image, the invitation and configuration it fills in, the
// shared folder a file-drop exchange needs, a suspended schedule, a storage
// class for the key claim, and, on the second pass, the uid. The partner is a
// second Job in the same namespace, sharing the folder; its files come from
// `alcove invite` and the operator's configuration from `alcove accept`, both
// run in the image through Docker.
//
// Not covered: OpenShift's SCC admission itself, storage other than a `local`
// volume and kind's local-path, and any channel but filedrop.

import { execFile } from "node:child_process";
import { randomInt } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const REPOSITORY_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEPLOYMENT_DOC = join(REPOSITORY_ROOT, "docs", "DEPLOYMENT.md");
const SECTION_HEADING = "### Kubernetes and OpenShift";
const DEFAULT_CLUSTER = "alcove-k8s-check";
const JOB_TIMEOUT_MS = 600_000;
const IMAGE_UID = 1000;
const KEY_STORAGE_CLASS = "alcove-check-local";
const CHART = join(REPOSITORY_ROOT, "charts", "alcove");
// Named so the chart's objects take the doc's names: alcove-key, alcove-data.
const RELEASE = "alcove";
// A header and the ten records the two test_data files share.
const EXPECTED_RESULT_LINES = 11;
const SIGNING_SECRET = "alcove-signing-identity";
const IDENTITY_FILE = "alcove-signing-identity.json";
/** How many of the passes run at the same time. */
export const PASSES_AT_ONCE = 4;

/**
 * The YAML of every fenced `yaml` block in one `###` section of the doc, the
 * Kubernetes section by default, as one multi-document stream.
 */
export function exampleManifests(markdown, heading = SECTION_HEADING) {
  const lines = markdown.split("\n");
  const start = lines.indexOf(heading);
  if (start === -1) throw new Error(`no "${heading}" in ${DEPLOYMENT_DOC}`);
  const blocks = [];
  let block = null;
  for (const line of lines.slice(start + 1)) {
    if (block === null && /^#{2,3} /.test(line)) break;
    if (block === null && line === "```yaml") {
      block = [];
    } else if (block !== null && line === "```") {
      blocks.push(block.join("\n"));
      block = null;
    } else if (block !== null) {
      block.push(line);
    }
  }
  if (blocks.length === 0) throw new Error(`no yaml block under "${heading}"`);
  return blocks.join("\n---\n");
}

/**
 * The Kubernetes version a kind node image runs, `1.35.8` from
 * `kindest/node:v1.35.8@sha256:...`. Refuses a reference not pinned by digest.
 */
export function nodeImageVersion(reference) {
  const match = /^kindest\/node:v(\d+\.\d+\.\d+)@sha256:[0-9a-f]{64}$/.exec(
    reference,
  );
  if (!match)
    throw new Error(
      `${reference} is not a kindest/node image tagged vX.Y.Z and pinned by digest`,
    );
  return match[1];
}

/**
 * Each of the four hardened settings a pod spec lacks, by name: a read-only
 * root, no capabilities and no privilege escalation on every container and
 * init container, and the runtime's default seccomp profile.
 */
export function hardeningGaps(podSpec) {
  const gaps = [];
  if (podSpec.securityContext?.seccompProfile?.type !== "RuntimeDefault")
    gaps.push("pod seccompProfile RuntimeDefault");
  for (const container of [
    ...(podSpec.initContainers ?? []),
    ...podSpec.containers,
  ]) {
    const context = container.securityContext ?? {};
    if (context.readOnlyRootFilesystem !== true)
      gaps.push(`${container.name} readOnlyRootFilesystem`);
    if (context.allowPrivilegeEscalation !== false)
      gaps.push(`${container.name} allowPrivilegeEscalation false`);
    const dropped = context.capabilities?.drop ?? [];
    if (dropped.length !== 1 || dropped[0] !== "ALL")
      gaps.push(`${container.name} capabilities drop [ALL]`);
  }
  return gaps;
}

/**
 * The `emptyDir` volumes of a pod spec and its first container's mounts of
 * them: the writable paths outside the data volumes a read-only root leaves.
 */
export function scratchOf(podSpec) {
  const volumes = podSpec.volumes.filter((volume) => "emptyDir" in volume);
  const names = new Set(volumes.map(({ name }) => name));
  const mounts = podSpec.containers[0].volumeMounts.filter(({ name }) =>
    names.has(name),
  );
  return { volumes, mounts };
}

/**
 * Runs a command to its end without blocking the other passes. `secret`
 * withholds the command line and its stderr from a failure report:
 * `alcove invite` repeats the invitation on stderr, and a CI log is public.
 */
export function run(
  command,
  args,
  { input, allowFailure = false, secret = false } = {},
) {
  return new Promise((resolve, reject) => {
    const settle = (error, stdout, stderr) => {
      // A string code: the command did not start, or overran the buffer.
      if (typeof error?.code === "string") return reject(error);
      const status = error === null ? 0 : error.code;
      if (status !== 0 && !allowFailure) {
        return reject(
          new Error(
            secret
              ? `${command} ${args[0]} exited ${status}; its ${stderr.length} bytes of stderr are withheld because they repeat the invitation`
              : `${command} ${args.join(" ")} exited ${status}:\n${stderr}`,
          ),
        );
      }
      resolve({ status, stdout, stderr });
    };
    const child = execFile(
      command,
      args,
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      settle,
    );
    // A command that exits without reading its input is reported by its status.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

/** Writes a pass's text, each line named for the pass. */
function say(pass, text, stream = process.stdout) {
  const lines = text.replace(/\n$/, "").split("\n");
  stream.write(lines.map((line) => `[${pass}] ${line}\n`).join(""));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function kubectlFor(context) {
  return (args, options) =>
    run("kubectl", ["--context", context, ...args], options);
}

function helmFor(context) {
  return (args, options) =>
    run("helm", ["--kube-context", context, ...args], options);
}

/**
 * The objects of a `kubectl create --dry-run=client -o json` answer, which
 * prints one JSON document per object, concatenated.
 */
export function jsonDocuments(text) {
  const documents = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === "{") {
      if (depth === 0) start = index;
      depth++;
    } else if (char === "}") {
      depth--;
      if (depth === 0) documents.push(JSON.parse(text.slice(start, index + 1)));
    }
  }
  return documents.flatMap((doc) => (doc.kind === "List" ? doc.items : [doc]));
}

function podSpecOf(object) {
  if (object.kind === "Job") return object.spec.template.spec;
  if (object.kind === "CronJob")
    return object.spec.jobTemplate.spec.template.spec;
  return null;
}

/** The repoint image_smoke.yaml applies: the configuration's connection, made the shared folder. */
function repointToSharedFolder(configText) {
  const out = [];
  let skipping = false;
  for (const line of configText.split("\n")) {
    if (/^connection:/.test(line)) {
      out.push("connection:", "  channel: filedrop", "  path: /drop");
      skipping = true;
      continue;
    }
    if (skipping && /^[ \t]/.test(line)) continue;
    skipping = false;
    out.push(line);
  }
  return out.join("\n");
}

/** An invitation from a partner, and the operator's configuration accepting it. */
async function preparePartnership(image, scratch) {
  const inviter = join(scratch, "inviter");
  const acceptor = join(scratch, "acceptor");
  mkdirSync(inviter);
  mkdirSync(acceptor);
  const user = `${process.getuid()}:${process.getgid()}`;
  const copyInput = (dir, name) =>
    run("cp", [
      join(REPOSITORY_ROOT, "test_data", name),
      join(dir, "input.csv"),
    ]);
  await copyInput(inviter, "fake_data_1.csv");
  await copyInput(acceptor, "fake_data_2.csv");
  const inImage = (dir, args) =>
    run(
      "docker",
      ["run", "--rm", "--user", user, "-v", `${dir}:/work`, image, ...args],
      {
        secret: true,
      },
    );
  const invited = await inImage(inviter, [
    "invite",
    "input.csv",
    "--linkage-strategy",
    "single-pass",
    "--identity",
    "Check Partner",
  ]);
  const invitation = invited.stdout.trim();
  await inImage(acceptor, [
    "accept",
    invitation,
    "input.csv",
    "--consent-to-terms",
    "--identity",
    "Check Operator",
  ]);
  return {
    invitation,
    partnerConfig: repointToSharedFolder(
      readFileSync(join(inviter, "alcove.yaml"), "utf8"),
    ),
    partnerKey: readFileSync(join(inviter, ".alcove.key"), "utf8"),
    partnerInput: readFileSync(join(inviter, "input.csv"), "utf8"),
    operatorConfig: repointToSharedFolder(
      readFileSync(join(acceptor, "alcove.yaml"), "utf8"),
    ),
    operatorInput: readFileSync(join(acceptor, "input.csv"), "utf8"),
  };
}

/**
 * A signing identity file made by `alcove identity fingerprint`, run in the
 * image through Docker.
 */
async function prepareSigningIdentity(image, scratch) {
  const dir = join(scratch, "signing");
  mkdirSync(dir);
  await run("docker", [
    "run",
    "--rm",
    "--user",
    `${process.getuid()}:${process.getgid()}`,
    "-v",
    `${dir}:/work`,
    image,
    "identity",
    "fingerprint",
    "--identity-file",
    `/work/${IDENTITY_FILE}`,
    "--identity",
    "Check Operator",
  ]);
  return readFileSync(join(dir, IDENTITY_FILE), "utf8");
}

/**
 * The mode the CLI's permission warning states for the signing identity in a
 * run's log, such as "0640", or undefined when the log holds no such warning:
 * the file has no group or other permission bits.
 */
export function identityModeWarned(log) {
  return new RegExp(
    `${IDENTITY_FILE.replaceAll(".", "\\.")} has permissions (0[0-7]{3})`,
  ).exec(log)?.[1];
}

/**
 * The failures in what the CLI reported reading the signing identity: from a
 * Secret mounted directly at defaultMode 0600, docs/DEPLOYMENT.md states the
 * fsGroup ownership pass leaves it at 0640, which the CLI warns about; from
 * the chart's owner-only copy it must not warn.
 */
export function signingIdentityFailures({ direct, chart }) {
  const failures = [];
  if (direct !== "0640") {
    failures.push(
      `the CLI reported a Secret mounted at defaultMode 0600 as ${direct ?? "giving no permission warning"}, where docs/DEPLOYMENT.md states 0640`,
    );
  }
  if (chart !== undefined) {
    failures.push(
      `the CLI warned that the chart's copy of the signing identity has permissions ${chart}`,
    );
  }
  return failures;
}

/**
 * `alcove identity fingerprint` reading the signing identity under the chart's
 * pod settings, twice: from its Secret mounted directly at defaultMode 0600, as
 * a fixture Job, and as the chart mounts it, in the chart's own pod. Returns
 * the mode each run's permission warning states.
 */
async function measureSigningIdentityMode(kubectl, namespace, pods, identity) {
  await applyList(kubectl, namespace, [
    {
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: SIGNING_SECRET },
      stringData: { [IDENTITY_FILE]: identity },
    },
  ]);
  const args = [
    "identity",
    "fingerprint",
    "--identity-file",
    `/run/signing/${IDENTITY_FILE}`,
  ];
  const direct = fixtureJob("signing-direct", pods.image, pods.chart, {
    args,
    mounts: [{ name: "signing", mountPath: "/run/signing", readOnly: true }],
    volumes: [
      {
        name: "signing",
        secret: { secretName: SIGNING_SECRET, defaultMode: 0o600 },
      },
    ],
  });
  const viaChart = {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name: "signing-chart" },
    spec: {
      backoffLimit: 0,
      template: {
        spec: {
          ...pods.signing,
          containers: [{ ...pods.signing.containers[0], args }],
        },
      },
    },
  };
  await expectAdmitted(kubectl, namespace, [viaChart]);
  await applyList(kubectl, namespace, [direct, viaChart]);
  await expectJobsComplete(kubectl, namespace, [
    "signing-direct",
    "signing-chart",
  ]);
  // A log that could not be read holds no warning either, so each must hold
  // the fingerprint, the command's one line of output, before it counts.
  const modeWarned = async (job) => {
    const log = await logsOf(kubectl, namespace, job);
    if (!/^[A-Za-z0-9_-]{43}$/m.test(log)) {
      throw new Error(`${namespace}/${job}'s log holds no fingerprint`);
    }
    return identityModeWarned(log);
  };
  return {
    direct: await modeWarned("signing-direct"),
    chart: await modeWarned("signing-chart"),
  };
}

/**
 * A restricted-profile Job running `command` (or the image's CLI) in the image,
 * under the doc's pod and container security settings and with its scratch
 * volumes.
 */
function fixtureJob(name, image, docPod, { command, args, mounts, volumes }) {
  const scratch = scratchOf(docPod);
  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name },
    spec: {
      backoffLimit: 0,
      template: {
        spec: {
          restartPolicy: "Never",
          securityContext: docPod.securityContext,
          containers: [
            {
              name: "fixture",
              image,
              imagePullPolicy: "IfNotPresent",
              ...(command ? { command } : {}),
              ...(args ? { args } : {}),
              securityContext: docPod.containers[0].securityContext,
              volumeMounts: [...mounts, ...scratch.mounts],
            },
          ],
          volumes: [...volumes, ...scratch.volumes],
        },
      },
    },
  };
}

const pvc = (name) => ({
  apiVersion: "v1",
  kind: "PersistentVolumeClaim",
  metadata: { name },
  spec: {
    accessModes: ["ReadWriteOnce"],
    resources: { requests: { storage: "1Mi" } },
  },
});

async function waitForJobs(kubectl, namespace, names) {
  const deadline = Date.now() + JOB_TIMEOUT_MS;
  const outcome = new Map();
  while (outcome.size < names.length) {
    if (Date.now() > deadline) {
      throw new Error(
        `jobs ${names.filter((n) => !outcome.has(n)).join(", ")} did not finish in time`,
      );
    }
    for (const name of names) {
      if (outcome.has(name)) continue;
      const job = JSON.parse(
        (await kubectl(["-n", namespace, "get", "job", name, "-o", "json"]))
          .stdout,
      );
      const condition = (job.status.conditions ?? []).find(
        ({ type, status }) =>
          (type === "Complete" || type === "Failed") && status === "True",
      );
      if (condition) outcome.set(name, condition);
    }
    if ([...outcome.values()].some(({ type }) => type === "Failed")) break;
    if (outcome.size < names.length) await sleep(2000);
  }
  return outcome;
}

async function logsOf(kubectl, namespace, jobName) {
  const logs = await kubectl(["-n", namespace, "logs", `job/${jobName}`], {
    allowFailure: true,
  });
  return logs.stdout;
}

async function diagnose(kubectl, namespace) {
  for (const args of [
    ["get", "jobs,pods,pvc", "-o", "wide"],
    ["describe", "jobs"],
    ["describe", "pods"],
  ]) {
    const { stdout } = await kubectl(["-n", namespace, ...args], {
      allowFailure: true,
    });
    if (stdout !== "") say(namespace, stdout, process.stderr);
  }
}

/**
 * Runs every pass, `atOnce` at a time. A pass that fails prints its error and
 * its own namespace's diagnostics while the others run on; once all have
 * ended, throws naming each pass that failed.
 */
export async function runPasses(kubectl, passes, atOnce = PASSES_AT_ONCE) {
  const queue = [...passes];
  const failed = new Set();
  const worker = async () => {
    while (queue.length > 0) {
      const { namespace, describe, run: runOne } = queue.shift();
      const started = Date.now();
      const elapsed = () => `${Math.round((Date.now() - started) / 1000)} s`;
      say(namespace, `=== started: ${describe} ===`);
      try {
        await runOne();
        say(namespace, `=== completed in ${elapsed()} ===`);
      } catch (error) {
        failed.add(namespace);
        say(namespace, error.message, process.stderr);
        try {
          await diagnose(kubectl, namespace);
        } catch (diagnosisError) {
          say(namespace, diagnosisError.message, process.stderr);
        }
        say(namespace, `=== failed after ${elapsed()} ===`);
      }
    }
  };
  await Promise.all(Array.from({ length: atOnce }, worker));
  if (failed.size > 0) {
    const names = passes
      .map(({ namespace }) => namespace)
      .filter((namespace) => failed.has(namespace));
    throw new Error(
      `${failed.size} of ${passes.length} passes failed: ${names.join(", ")}`,
    );
  }
}

async function expectJobsComplete(kubectl, namespace, names) {
  const outcome = await waitForJobs(kubectl, namespace, names);
  for (const name of names) {
    const lines = (await logsOf(kubectl, namespace, name)).split("\n");
    const warnings = lines.filter((line) => line.includes("[WARN]"));
    const state = outcome.get(name)?.type ?? "unfinished";
    say(
      namespace,
      `--- ${namespace}/${name}: ${state} ---\n${[...warnings, ...lines.slice(-4)].join("\n")}`,
    );
    if (state === "Failed") {
      throw new Error(
        `${namespace}/${name} failed: ${outcome.get(name).reason} ${outcome.get(name).message ?? ""}`,
      );
    }
  }
}

/**
 * A `local` volume for the key claim, on a directory of the kind node. kind's
 * default local-path storage does not apply fsGroup and a `local` volume does,
 * so the key file meets the ownership pass the doc's fsGroupChangePolicy
 * governs: under the default, Always, its mode is 660 at the next pod start.
 */
async function keyVolume(node, namespace) {
  const path = `/alcove-key-${namespace}`;
  await run("docker", ["exec", node, "rm", "-rf", path]);
  await run("docker", ["exec", node, "mkdir", path]);
  return {
    apiVersion: "v1",
    kind: "PersistentVolume",
    metadata: { name: `alcove-key-${namespace}` },
    spec: {
      capacity: { storage: "1Mi" },
      accessModes: ["ReadWriteOncePod"],
      persistentVolumeReclaimPolicy: "Delete",
      storageClassName: KEY_STORAGE_CLASS,
      claimRef: { namespace, name: "alcove-key" },
      local: { path },
      nodeAffinity: {
        required: {
          nodeSelectorTerms: [
            {
              matchExpressions: [
                {
                  key: "kubernetes.io/hostname",
                  operator: "In",
                  values: [node],
                },
              ],
            },
          ],
        },
      },
    },
  };
}

async function restrictedNamespace(kubectl, namespace) {
  await kubectl(["create", "namespace", namespace]);
  await kubectl([
    "label",
    "namespace",
    namespace,
    "pod-security.kubernetes.io/enforce=restricted",
    "pod-security.kubernetes.io/enforce-version=latest",
  ]);
}

// Admission alone, ahead of any Job: a pod the restricted profile refuses
// fails here with the reason, where a Job would only stall.
async function expectAdmitted(kubectl, namespace, objects) {
  for (const object of objects) {
    await kubectl(["-n", namespace, "create", "--dry-run=server", "-f", "-"], {
      input: JSON.stringify({
        apiVersion: "v1",
        kind: "Pod",
        metadata: { name: `admission-${object.kind.toLowerCase()}` },
        spec: podSpecOf(object),
      }),
    });
  }
}

function applyList(kubectl, namespace, list) {
  return kubectl(["-n", namespace, "apply", "-f", "-"], {
    input: JSON.stringify({ apiVersion: "v1", kind: "List", items: list }),
  });
}

/**
 * The partner's files and the operator's input as cluster objects, the two
 * claims the partner's side uses, and the Job that copies both into place: the
 * partner's onto its own claim, the operator's input onto the data claim.
 */
function partnershipFixtures(image, pod, partnership) {
  const partnerSecret = {
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: "partner-files" },
    stringData: {
      "alcove.yaml": partnership.partnerConfig,
      ".alcove.key": partnership.partnerKey,
      "input.csv": partnership.partnerInput,
    },
  };
  const operatorInput = {
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name: "operator-input" },
    data: { "input.csv": partnership.operatorInput },
  };
  const seed = fixtureJob("seed", image, pod, {
    command: ["sh", "-c"],
    args: [
      "set -e; cp /seed/partner/alcove.yaml /seed/partner/.alcove.key /seed/partner/input.csv /partner/; " +
        "chmod 600 /partner/alcove.yaml /partner/.alcove.key; cp /seed/operator/input.csv /data/input.csv",
    ],
    mounts: [
      { name: "partner-files", mountPath: "/seed/partner", readOnly: true },
      { name: "operator-input", mountPath: "/seed/operator", readOnly: true },
      { name: "partner-work", mountPath: "/partner" },
      { name: "data", mountPath: "/data" },
    ],
    volumes: [
      {
        name: "partner-files",
        secret: { secretName: "partner-files", defaultMode: 0o440 },
      },
      { name: "operator-input", configMap: { name: "operator-input" } },
      {
        name: "partner-work",
        persistentVolumeClaim: { claimName: "partner-work" },
      },
      { name: "data", persistentVolumeClaim: { claimName: "alcove-data" } },
    ],
  });
  return {
    objects: [partnerSecret, operatorInput, pvc("drop"), pvc("partner-work")],
    seed,
  };
}

/** The partner's side of one exchange, over the shared folder. */
function partnerJob(name, image, pod) {
  return fixtureJob(name, image, pod, {
    args: ["exchange", "input.csv", "output"],
    mounts: [
      { name: "partner-work", mountPath: "/work" },
      { name: "drop", mountPath: "/drop" },
    ],
    volumes: [
      {
        name: "partner-work",
        persistentVolumeClaim: { claimName: "partner-work" },
      },
      { name: "drop", persistentVolumeClaim: { claimName: "drop" } },
    ],
  });
}

/**
 * The key file's mode, owner and digest, each result file's line count, and
 * what a write to the image's /work gave, read by a Job under the same pod
 * settings. Without `withData`, only the key claim is mounted. The digest is
 * compared and never printed.
 */
async function readBack(kubectl, namespace, image, pod, name, withData = true) {
  const job = fixtureJob(name, image, pod, {
    command: ["sh", "-c"],
    args: [
      'set -e; stat -c "key %a %u" /run/key/.alcove.key; ' +
        'sha256sum /run/key/.alcove.key | sed "s/ .*//; s/^/digest /"; ' +
        'if [ -d /data/results ]; then for f in /data/results/alcove-results-*.csv; do echo "result $(wc -l < "$f")"; done; fi; ' +
        '{ touch /work/.root-probe 2>&1 || true; } | sed "s/^/root: /"',
    ],
    mounts: [
      { name: "key", mountPath: "/run/key" },
      ...(withData ? [{ name: "data", mountPath: "/data" }] : []),
    ],
    volumes: [
      { name: "key", persistentVolumeClaim: { claimName: "alcove-key" } },
      ...(withData
        ? [
            {
              name: "data",
              persistentVolumeClaim: { claimName: "alcove-data" },
            },
          ]
        : []),
    ],
  });
  await applyList(kubectl, namespace, [job]);
  const outcome = (await waitForJobs(kubectl, namespace, [name])).get(name);
  const report = (await logsOf(kubectl, namespace, name)).trim().split("\n");
  if (outcome.type !== "Complete") {
    const shown = report.filter((line) => !line.startsWith("digest "));
    throw new Error(
      `${namespace}/${name} failed: ${outcome.reason}\n${shown.join("\n")}`,
    );
  }
  return {
    key: report.find((line) => line.startsWith("key ")),
    digest: report.find((line) => line.startsWith("digest ")),
    results: report
      .filter((line) => line.startsWith("result "))
      .map((line) => Number(line.split(" ")[1])),
    root: report.find((line) => line.startsWith("root: ")),
  };
}

/**
 * The failures in a read-back: a writable image root, a key file other than
 * mode 600 owned by `uid`, or result files other than `count` of the expected
 * length.
 */
export function readBackFailures(found, uid, count) {
  const failures = [];
  if (!found.root?.includes("Read-only file system")) {
    failures.push(
      `writing the image's /work under the pod's settings gave "${found.root ?? "no error"}", expected a read-only file system`,
    );
  }
  if (found.key !== `key 600 ${uid}`) {
    failures.push(
      `the key file is "${found.key}", expected mode 600 owned by uid ${uid}`,
    );
  }
  if (
    found.results.length !== count ||
    found.results.some((lines) => lines !== EXPECTED_RESULT_LINES)
  ) {
    failures.push(
      `the runs wrote result files of ${found.results.join(", ") || "no"} lines, expected ${count} of ${EXPECTED_RESULT_LINES}`,
    );
  }
  return failures;
}

function expectReadBack(found, uid, count) {
  const failures = readBackFailures(found, uid, count);
  if (failures.length > 0) throw new Error(failures.join("; "));
}

/** The doc's line the provisioning Job's log must hold once the key is saved. */
async function expectKeySaved(kubectl, namespace, jobName) {
  if (
    !(await logsOf(kubectl, namespace, jobName)).includes(
      "shared secret rotated and saved to /run/key/.alcove.key",
    )
  ) {
    throw new Error(
      `${jobName} did not report the rotated key saved to the key volume`,
    );
  }
}

/** One pass: the doc's manifests under one pod identity, three exchanges through them. */
async function runPass(kubectl, image, docObjects, pass) {
  const { namespace, identity, node } = pass;
  await restrictedNamespace(kubectl, namespace);

  const scratch = mkdtempSync(join(tmpdir(), "alcove-k8s-check-"));
  try {
    const partnership = await preparePartnership(image, scratch);

    const objects = structuredClone(docObjects);
    for (const object of objects) {
      // The client-side dry run fills in the context's default namespace.
      delete object.metadata.namespace;
      if (
        object.kind === "Secret" &&
        object.metadata.name === "alcove-invitation"
      ) {
        object.stringData = { invitation: partnership.invitation };
      }
      if (
        object.kind === "ConfigMap" &&
        object.metadata.name === "alcove-config"
      ) {
        object.data = { "alcove.yaml": partnership.operatorConfig };
      }
      if (
        object.kind === "PersistentVolumeClaim" &&
        object.metadata.name === "alcove-key"
      ) {
        object.spec.storageClassName = KEY_STORAGE_CLASS;
      }
      if (object.kind === "CronJob") object.spec.suspend = true;
      const podSpec = podSpecOf(object);
      if (!podSpec) continue;
      if ("runAsUser" in podSpec.securityContext) {
        throw new Error(
          `the doc's ${object.kind} sets runAsUser; the example must leave it to the cluster`,
        );
      }
      const gaps = hardeningGaps(podSpec);
      if (gaps.length > 0) {
        throw new Error(
          `the doc's ${object.kind} lacks the hardened settings: ${gaps.join(", ")}`,
        );
      }
      Object.assign(podSpec.securityContext, identity.podSecurityContext);
      podSpec.volumes.push({
        name: "drop",
        persistentVolumeClaim: { claimName: "drop" },
      });
      for (const container of podSpec.containers) {
        container.image = image;
        container.imagePullPolicy = "IfNotPresent";
        container.volumeMounts.push({ name: "drop", mountPath: "/drop" });
      }
    }
    const docJob = objects.find((o) => o.kind === "Job");
    const docCronJob = objects.find((o) => o.kind === "CronJob");
    const docRest = objects.filter((o) => o !== docJob && o !== docCronJob);
    const docPod = podSpecOf(docCronJob);

    await expectAdmitted(kubectl, namespace, [docJob, docCronJob]);
    say(
      namespace,
      "the restricted profile admits the doc's Job and CronJob pods",
    );

    const fixtures = partnershipFixtures(image, docPod, partnership);
    const partner = (name) => partnerJob(name, image, docPod);
    const apply = (list) => applyList(kubectl, namespace, list);

    await kubectl(["apply", "-f", "-"], {
      input: JSON.stringify(await keyVolume(node, namespace)),
    });
    await apply([...docRest, ...fixtures.objects, fixtures.seed]);
    await expectJobsComplete(kubectl, namespace, ["seed"]);

    // The provisioning Job's first exchange, with the partner's first run.
    await apply([docJob, partner("partner-1")]);
    await expectJobsComplete(kubectl, namespace, [
      "alcove-provision",
      "partner-1",
    ]);
    await expectKeySaved(kubectl, namespace, "alcove-provision");

    // The doc's Retain step, as written there.
    const { stdout: volume } = await kubectl([
      "-n",
      namespace,
      "get",
      "pvc",
      "alcove-key",
      "-o",
      "jsonpath={.spec.volumeName}",
    ]);
    await kubectl([
      "patch",
      "pv",
      volume,
      "-p",
      '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}',
    ]);
    const { stdout: policy } = await kubectl([
      "get",
      "pv",
      volume,
      "-o",
      "jsonpath={.spec.persistentVolumeReclaimPolicy}",
    ]);
    if (policy !== "Retain")
      throw new Error(
        `the key volume's reclaim policy is ${policy} after the doc's patch`,
      );

    // Applying the provisioning Job again, with a partner for its run, runs from
    // the stored key and must not overwrite the rotated one.
    const again = structuredClone(docJob);
    again.metadata.name = "alcove-provision-again";
    await apply([again, partner("partner-again")]);
    await expectJobsComplete(kubectl, namespace, [
      "alcove-provision-again",
      "partner-again",
    ]);
    if (
      !(await logsOf(kubectl, namespace, "alcove-provision-again")).includes(
        "rather than writing it again",
      )
    ) {
      throw new Error(
        "provisioning over the key from the same invitation did not report running from the stored key",
      );
    }

    // The scheduled exchange, started by hand from the suspended CronJob.
    await apply([docCronJob]);
    await kubectl([
      "-n",
      namespace,
      "create",
      "job",
      "alcove-exchange-check",
      "--from=cronjob/alcove-exchange",
    ]);
    await apply([partner("partner-2")]);
    await expectJobsComplete(kubectl, namespace, [
      "alcove-exchange-check",
      "partner-2",
    ]);

    // `alcove doctor mount` on the shared folder, in the doc's own pod.
    const doctorPod = structuredClone(docPod);
    doctorPod.containers[0].args = ["doctor", "mount", "/drop"];
    await apply([
      {
        apiVersion: "batch/v1",
        kind: "Job",
        metadata: { name: "alcove-doctor" },
        spec: { backoffLimit: 0, template: { spec: doctorPod } },
      },
    ]);
    await expectJobsComplete(kubectl, namespace, ["alcove-doctor"]);

    // What the runs left, read under the same identity.
    await kubectl([
      "-n",
      namespace,
      "delete",
      "job",
      "alcove-provision",
      "alcove-provision-again",
      "alcove-exchange-check",
      "alcove-doctor",
    ]);
    expectReadBack(
      await readBack(kubectl, namespace, image, docPod, "inspect"),
      identity.uid,
      3,
    );
    say(
      namespace,
      `three exchanges and doctor mount on a read-only root, key file mode 600 owned by uid ${identity.uid}, three results of ${EXPECTED_RESULT_LINES} lines`,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * The image reference as the chart's `image` values take it. The check runs a
 * locally loaded image named by tag, so a digest reference is refused.
 */
export function imageValues(image) {
  if (image.includes("@")) {
    throw new Error(`name the image by tag, not digest: ${image}`);
  }
  const colon = image.lastIndexOf(":");
  if (colon === -1 || colon < image.lastIndexOf("/")) {
    return { repository: image, tag: "latest" };
  }
  return { repository: image.slice(0, colon), tag: image.slice(colon + 1) };
}

/**
 * The values the chart passes install with: the operator's configuration, a
 * suspended schedule, the key claim's storage class, the pass's identity, and
 * the shared folder.
 */
export function chartValues(image, operatorConfig, identity) {
  return {
    image: imageValues(image),
    config: { alcoveYaml: operatorConfig },
    suspend: true,
    keyVolume: { storageClassName: KEY_STORAGE_CLASS },
    podSecurityContext: identity.podSecurityContext,
    extraVolumes: [
      { name: "drop", persistentVolumeClaim: { claimName: "drop" } },
    ],
    extraVolumeMounts: [{ name: "drop", mountPath: "/drop" }],
  };
}

/**
 * One pass of the chart under one pod identity, in the order docs/DEPLOYMENT.md
 * gives the operator: install, provision by upgrade, upgrade back to the
 * schedule. Then: an upgrade after a rotation leaves the key file as it was,
 * and `helm uninstall` leaves its claim, which a reinstall takes back.
 */
async function runChartPass(kubectl, helm, image, pass) {
  const { namespace, identity, node } = pass;
  await restrictedNamespace(kubectl, namespace);

  const scratch = mkdtempSync(join(tmpdir(), "alcove-k8s-check-"));
  try {
    const partnership = await preparePartnership(image, scratch);
    const values = (overrides = {}) =>
      JSON.stringify({
        ...chartValues(image, partnership.operatorConfig, identity),
        ...overrides,
      });
    const release = (verb, overrides) =>
      helm([verb, RELEASE, CHART, "-n", namespace, "-f", "-"], {
        input: values(overrides),
      });
    const rendered = async (overrides) => {
      const template = await helm(
        ["template", RELEASE, CHART, "-n", namespace, "-f", "-"],
        { input: values(overrides) },
      );
      const created = await kubectl(
        ["create", "--dry-run=client", "-o", "json", "-f", "-"],
        { input: template.stdout },
      );
      return jsonDocuments(created.stdout);
    };
    const chartJob = (await rendered({ provisioning: { enabled: true } })).find(
      (object) => object.kind === "Job",
    );
    const chartCronJob = (await rendered()).find(
      (object) => object.kind === "CronJob",
    );
    const signingCronJob = (
      await rendered({ signing: { identitySecret: SIGNING_SECRET } })
    ).find((object) => object.kind === "CronJob");
    for (const object of [chartJob, chartCronJob, signingCronJob]) {
      const gaps = hardeningGaps(podSpecOf(object));
      if (gaps.length > 0) {
        throw new Error(
          `the chart's ${object.kind} lacks the hardened settings: ${gaps.join(", ")}`,
        );
      }
    }
    await expectAdmitted(kubectl, namespace, [chartJob, chartCronJob]);
    say(
      namespace,
      "the restricted profile admits the chart's Job and CronJob pods",
    );
    const chartPod = podSpecOf(chartCronJob);
    const fixtures = partnershipFixtures(image, chartPod, partnership);
    const partner = (name) => partnerJob(name, image, chartPod);
    const apply = (list) => applyList(kubectl, namespace, list);
    const scheduledRun = async (job, partnerName) => {
      await kubectl([
        "-n",
        namespace,
        "create",
        "job",
        job,
        "--from=cronjob/alcove-exchange",
      ]);
      await apply([partner(partnerName)]);
      await expectJobsComplete(kubectl, namespace, [job, partnerName]);
    };
    const keyClaimUid = async () => {
      const claim = await kubectl([
        "-n",
        namespace,
        "get",
        "pvc",
        "alcove-key",
        "-o",
        "jsonpath={.metadata.uid}",
      ]);
      return claim.stdout;
    };

    await kubectl(["apply", "-f", "-"], {
      input: JSON.stringify(await keyVolume(node, namespace)),
    });
    await apply(fixtures.objects);
    await release("install");
    await apply([fixtures.seed]);
    await expectJobsComplete(kubectl, namespace, ["seed"]);

    // Provisioning, by upgrade, from the invitation Secret the operator creates.
    await apply([
      {
        apiVersion: "v1",
        kind: "Secret",
        metadata: { name: "alcove-invitation" },
        stringData: { invitation: partnership.invitation },
      },
    ]);
    await release("upgrade", { provisioning: { enabled: true } });
    await apply([partner("partner-1")]);
    await expectJobsComplete(kubectl, namespace, [
      "alcove-provision",
      "partner-1",
    ]);
    await expectKeySaved(kubectl, namespace, "alcove-provision");
    await release("upgrade");
    await kubectl(["-n", namespace, "delete", "secret", "alcove-invitation"]);

    await scheduledRun("alcove-exchange-1", "partner-2");
    const rotated = await readBack(
      kubectl,
      namespace,
      image,
      chartPod,
      "read-rotated",
    );
    expectReadBack(rotated, identity.uid, 2);

    // An upgrade after the rotation: the key file is the one the run left.
    await release("upgrade", { schedule: "15 3 * * *" });
    const { stdout: schedule } = await kubectl([
      "-n",
      namespace,
      "get",
      "cronjob",
      "alcove-exchange",
      "-o",
      "jsonpath={.spec.schedule}",
    ]);
    if (schedule !== "15 3 * * *") {
      throw new Error(`the upgrade left the schedule at "${schedule}"`);
    }
    const upgraded = await readBack(
      kubectl,
      namespace,
      image,
      chartPod,
      "read-upgraded",
    );
    if (!rotated.digest || upgraded.digest !== rotated.digest) {
      throw new Error(
        "the key file after helm upgrade is not the one the run before it rotated",
      );
    }
    await scheduledRun("alcove-exchange-2", "partner-3");
    const third = await readBack(
      kubectl,
      namespace,
      image,
      chartPod,
      "read-third",
    );
    expectReadBack(third, identity.uid, 3);
    if (third.digest === upgraded.digest) {
      throw new Error("the run after the upgrade did not rotate the key file");
    }
    say(
      namespace,
      `helm upgrade after a rotation left the key file in place, and the next run exchanged with it`,
    );

    // Uninstall: the key claim stays, with the key file the last run left.
    const claimUid = await keyClaimUid();
    await kubectl([
      "-n",
      namespace,
      "delete",
      "jobs",
      "--all",
      "--cascade=foreground",
      "--wait",
    ]);
    await helm(["uninstall", RELEASE, "-n", namespace]);
    await kubectl([
      "-n",
      namespace,
      "wait",
      "--for=delete",
      "pvc/alcove-data",
      "--timeout=120s",
    ]);
    if ((await keyClaimUid()) !== claimUid) {
      throw new Error("helm uninstall did not leave the key claim");
    }
    const kept = await readBack(
      kubectl,
      namespace,
      image,
      chartPod,
      "read-kept",
      false,
    );
    if (kept.digest !== third.digest) {
      throw new Error(
        "the key file after helm uninstall is not the one the last run left",
      );
    }
    await release("install");
    if ((await keyClaimUid()) !== claimUid) {
      throw new Error(
        "the reinstalled release did not take back the kept key claim",
      );
    }
    say(
      namespace,
      `helm uninstall left the key claim and its key file, and a reinstall took it back`,
    );

    const seen = await measureSigningIdentityMode(
      kubectl,
      namespace,
      { image, chart: chartPod, signing: podSpecOf(signingCronJob) },
      await prepareSigningIdentity(image, scratch),
    );
    say(
      namespace,
      `under fsGroup ${chartPod.securityContext.fsGroup}, the CLI reported the signing identity from a Secret mounted at defaultMode 0600 as ${seen.direct ?? "giving no permission warning"}, and from the chart's copy as ${seen.chart ?? "giving no permission warning"}`,
    );
    const signingFailures = signingIdentityFailures(seen);
    if (signingFailures.length > 0) throw new Error(signingFailures.join("; "));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const USAGE =
  "usage: kubernetes-example-check.mjs <image> [--node-image IMAGE] [--cluster NAME] [--keep-cluster]";

async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "node-image": { type: "string" },
        cluster: { type: "string" },
        "keep-cluster": { type: "boolean", default: false },
      },
    });
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 64;
  }
  const { positionals, values } = parsed;
  if (positionals.length !== 1) {
    console.error(USAGE);
    return 64;
  }
  const [image] = positionals;
  const nodeImage = values["node-image"];
  const createdCluster = values.cluster === undefined;
  if (nodeImage !== undefined && !createdCluster) {
    console.error(
      "--node-image applies to a cluster the run creates; leave it out with --cluster",
    );
    return 64;
  }
  let expectedVersion;
  if (nodeImage !== undefined) {
    try {
      expectedVersion = nodeImageVersion(nodeImage);
    } catch (error) {
      console.error(`${error.message}\n${USAGE}`);
      return 64;
    }
  }
  const cluster = values.cluster ?? DEFAULT_CLUSTER;
  if (createdCluster)
    await run("kind", [
      "create",
      "cluster",
      "--name",
      cluster,
      ...(nodeImage === undefined ? [] : ["--image", nodeImage]),
      "--wait",
      "120s",
    ]);
  const kubectl = kubectlFor(`kind-${cluster}`);
  try {
    const version = await kubectl(["version", "-o", "json"]);
    const serverVersion = JSON.parse(version.stdout).serverVersion.gitVersion;
    console.log(`cluster ${cluster} runs Kubernetes ${serverVersion}`);
    if (
      expectedVersion !== undefined &&
      serverVersion !== `v${expectedVersion}`
    )
      throw new Error(
        `the cluster runs Kubernetes ${serverVersion}, not the v${expectedVersion} of ${nodeImage}`,
      );
    await run("kind", ["load", "docker-image", image, "--name", cluster]);
    const created = await kubectl(
      ["create", "--dry-run=client", "-o", "json", "-f", "-"],
      { input: exampleManifests(readFileSync(DEPLOYMENT_DOC, "utf8")) },
    );
    const docObjects = jsonDocuments(created.stdout);
    const helm = helmFor(`kind-${cluster}`);
    await helm(["lint", "--strict", CHART, "--set", "config.alcoveYaml=lint"]);
    const arbitraryUid = randomInt(1_000_000_000, 2_000_000_000);
    const identities = {
      "image-user": {
        describe: "the pod as written, so the image's own user",
        podSecurityContext: {},
        uid: IMAGE_UID,
      },
      "arbitrary-uid": {
        describe: `runAsUser ${arbitraryUid}, runAsGroup 0, fsGroup ${arbitraryUid}`,
        podSecurityContext: {
          runAsUser: arbitraryUid,
          runAsGroup: 0,
          fsGroup: arbitraryUid,
        },
        uid: arbitraryUid,
      },
    };
    const passes = [
      ...Object.entries(identities).map(([name, identity]) => ({
        namespace: `alcove-${name}`,
        identity,
        describe: identity.describe,
        runOne: (pass) => runPass(kubectl, image, docObjects, pass),
      })),
      ...Object.entries(identities).map(([name, identity]) => ({
        namespace: `alcove-chart-${name}`,
        identity,
        describe: `the chart, ${identity.describe}`,
        runOne: (pass) => runChartPass(kubectl, helm, image, pass),
      })),
    ];
    const started = Date.now();
    await runPasses(
      kubectl,
      passes.map(({ describe, runOne, ...pass }) => ({
        namespace: pass.namespace,
        describe,
        run: async () => {
          await kubectl([
            "delete",
            "namespace",
            pass.namespace,
            "--ignore-not-found",
            "--wait",
          ]);
          await kubectl([
            "delete",
            "pv",
            `alcove-key-${pass.namespace}`,
            "--ignore-not-found",
          ]);
          await runOne({ ...pass, node: `${cluster}-control-plane` });
        },
      })),
    );
    console.log(
      `all ${passes.length} passes completed in ${Math.round((Date.now() - started) / 1000)} s`,
    );
    return 0;
  } finally {
    if (createdCluster && !values["keep-cluster"]) {
      await run("kind", ["delete", "cluster", "--name", cluster], {
        allowFailure: true,
      });
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
}
