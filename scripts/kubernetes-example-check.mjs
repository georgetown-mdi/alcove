#!/usr/bin/env node
// Applies the Kubernetes manifests docs/DEPLOYMENT.md hands the operator to a
// kind cluster and runs two exchanges and `alcove doctor mount` through them,
// under the Pod Security "restricted" profile: once as the image's own user
// (no runAsUser) and once as a random uid with gid 0, the way OpenShift's
// restricted-v2 SCC starts a pod. Every pod, the fixtures' included, takes the
// doc's hardened settings (hardeningGaps) and its emptyDir scratch volumes.
// Run by image_smoke.yaml against the image it built; a local run is
// described in docs/TESTING.md.
//
// Usage: kubernetes-example-check.mjs <image> [--cluster NAME] [--keep-cluster]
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

import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEPLOYMENT_DOC = join(REPOSITORY_ROOT, "docs", "DEPLOYMENT.md");
const SECTION_HEADING = "### Kubernetes and OpenShift";
const DEFAULT_CLUSTER = "alcove-k8s-check";
const JOB_TIMEOUT_MS = 600_000;
const IMAGE_UID = 1000;
const KEY_STORAGE_CLASS = "alcove-check-local";
// A header and the ten records the two test_data files share.
const EXPECTED_RESULT_LINES = 11;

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
 * Each of the four hardened settings a pod spec lacks, by name: a read-only
 * root, no capabilities and no privilege escalation on every container, and
 * the runtime's default seccomp profile.
 */
export function hardeningGaps(podSpec) {
  const gaps = [];
  if (podSpec.securityContext?.seccompProfile?.type !== "RuntimeDefault")
    gaps.push("pod seccompProfile RuntimeDefault");
  for (const container of podSpec.containers) {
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

// `secret` withholds the command line and its stderr from a failure report:
// `alcove invite` repeats the invitation on stderr, and a CI log is public.
function run(
  command,
  args,
  { input, allowFailure = false, secret = false } = {},
) {
  const result = spawnSync(command, args, {
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    throw new Error(
      secret
        ? `${command} ${args[0]} exited ${result.status}; its ${result.stderr.length} bytes of stderr are withheld because they repeat the invitation`
        : `${command} ${args.join(" ")} exited ${result.status}:\n${result.stderr}`,
    );
  }
  return result;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function kubectlFor(context) {
  return (args, options) =>
    run("kubectl", ["--context", context, ...args], options);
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
function preparePartnership(image, scratch) {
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
  copyInput(inviter, "fake_data_1.csv");
  copyInput(acceptor, "fake_data_2.csv");
  const inImage = (dir, args) =>
    run(
      "docker",
      ["run", "--rm", "--user", user, "-v", `${dir}:/work`, image, ...args],
      {
        secret: true,
      },
    );
  const invitation = inImage(inviter, [
    "invite",
    "input.csv",
    "--linkage-strategy",
    "single-pass",
    "--identity",
    "Check Partner",
  ]).stdout.trim();
  inImage(acceptor, [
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
        kubectl(["-n", namespace, "get", "job", name, "-o", "json"]).stdout,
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

function exitCodeOf(kubectl, namespace, jobName) {
  const pods = JSON.parse(
    kubectl([
      "-n",
      namespace,
      "get",
      "pods",
      "-l",
      `job-name=${jobName}`,
      "-o",
      "json",
    ]).stdout,
  ).items;
  return pods[0]?.status.containerStatuses?.[0]?.state.terminated?.exitCode;
}

function logsOf(kubectl, namespace, jobName) {
  return kubectl(["-n", namespace, "logs", `job/${jobName}`], {
    allowFailure: true,
  }).stdout;
}

function diagnose(kubectl, namespace) {
  for (const args of [
    ["get", "jobs,pods,pvc", "-o", "wide"],
    ["describe", "jobs"],
    ["describe", "pods"],
  ]) {
    process.stderr.write(
      kubectl(["-n", namespace, ...args], { allowFailure: true }).stdout,
    );
  }
}

async function expectJobsComplete(kubectl, namespace, names) {
  const outcome = await waitForJobs(kubectl, namespace, names);
  for (const name of names) {
    const lines = logsOf(kubectl, namespace, name).split("\n");
    const warnings = lines.filter((line) => line.includes("[WARN]"));
    const state = outcome.get(name)?.type ?? "unfinished";
    console.log(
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
function keyVolume(node, namespace) {
  const path = `/alcove-key-${namespace}`;
  run("docker", ["exec", node, "rm", "-rf", path]);
  run("docker", ["exec", node, "mkdir", path]);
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

/** One pass: the doc's manifests under one pod identity, two exchanges through them. */
async function runPass(kubectl, image, docObjects, pass) {
  const { namespace, identity, node } = pass;
  console.log(`=== ${namespace}: ${identity.describe} ===`);
  kubectl(["create", "namespace", namespace]);
  kubectl([
    "label",
    "namespace",
    namespace,
    "pod-security.kubernetes.io/enforce=restricted",
    "pod-security.kubernetes.io/enforce-version=latest",
  ]);

  const scratch = mkdtempSync(join(tmpdir(), "alcove-k8s-check-"));
  try {
    const partnership = preparePartnership(image, scratch);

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

    // Admission alone, ahead of any Job: a pod the restricted profile refuses
    // fails here with the reason, where a Job would only stall.
    for (const object of [docJob, docCronJob]) {
      kubectl(["-n", namespace, "create", "--dry-run=server", "-f", "-"], {
        input: JSON.stringify({
          apiVersion: "v1",
          kind: "Pod",
          metadata: { name: `admission-${object.kind.toLowerCase()}` },
          spec: podSpecOf(object),
        }),
      });
    }
    console.log(`the restricted profile admits the doc's Job and CronJob pods`);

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
    const seed = fixtureJob("seed", image, docPod, {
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
    const partner = (name) =>
      fixtureJob(name, image, docPod, {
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
    const apply = (list) =>
      kubectl(["-n", namespace, "apply", "-f", "-"], {
        input: JSON.stringify({ apiVersion: "v1", kind: "List", items: list }),
      });

    kubectl(["apply", "-f", "-"], {
      input: JSON.stringify(keyVolume(node, namespace)),
    });
    apply([
      ...docRest,
      partnerSecret,
      operatorInput,
      pvc("drop"),
      pvc("partner-work"),
      seed,
    ]);
    await expectJobsComplete(kubectl, namespace, ["seed"]);

    // The provisioning Job's first exchange, with the partner's first run.
    apply([docJob, partner("partner-1")]);
    await expectJobsComplete(kubectl, namespace, [
      "alcove-provision",
      "partner-1",
    ]);
    if (
      !logsOf(kubectl, namespace, "alcove-provision").includes(
        "shared secret rotated and saved to /run/key/.alcove.key",
      )
    ) {
      throw new Error(
        "the provisioning Job did not report the rotated key saved to the key volume",
      );
    }

    // The doc's Retain step, as written there.
    const volume = kubectl([
      "-n",
      namespace,
      "get",
      "pvc",
      "alcove-key",
      "-o",
      "jsonpath={.spec.volumeName}",
    ]).stdout;
    kubectl([
      "patch",
      "pv",
      volume,
      "-p",
      '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}',
    ]);
    const policy = kubectl([
      "get",
      "pv",
      volume,
      "-o",
      "jsonpath={.spec.persistentVolumeReclaimPolicy}",
    ]).stdout;
    if (policy !== "Retain")
      throw new Error(
        `the key volume's reclaim policy is ${policy} after the doc's patch`,
      );

    // Applying the provisioning Job again must not overwrite the rotated key.
    const again = structuredClone(docJob);
    again.metadata.name = "alcove-provision-again";
    apply([again]);
    const againOutcome = (
      await waitForJobs(kubectl, namespace, ["alcove-provision-again"])
    ).get("alcove-provision-again");
    const againCode = exitCodeOf(kubectl, namespace, "alcove-provision-again");
    console.log(
      `provisioning again: ${againOutcome.type} (${againOutcome.reason}), exit ${againCode}`,
    );
    if (againOutcome.type !== "Failed" || againCode !== 64) {
      throw new Error(
        "provisioning over an existing key file did not fail with exit 64",
      );
    }

    // The scheduled exchange, started by hand from the suspended CronJob.
    apply([docCronJob]);
    kubectl([
      "-n",
      namespace,
      "create",
      "job",
      "alcove-exchange-check",
      "--from=cronjob/alcove-exchange",
    ]);
    apply([partner("partner-2")]);
    await expectJobsComplete(kubectl, namespace, [
      "alcove-exchange-check",
      "partner-2",
    ]);

    // `alcove doctor mount` on the shared folder, in the doc's own pod.
    const doctorPod = structuredClone(docPod);
    doctorPod.containers[0].args = ["doctor", "mount", "/drop"];
    apply([
      {
        apiVersion: "batch/v1",
        kind: "Job",
        metadata: { name: "alcove-doctor" },
        spec: { backoffLimit: 0, template: { spec: doctorPod } },
      },
    ]);
    await expectJobsComplete(kubectl, namespace, ["alcove-doctor"]);

    // What the two runs left, read under the same identity.
    kubectl([
      "-n",
      namespace,
      "delete",
      "job",
      "alcove-provision",
      "alcove-provision-again",
      "alcove-exchange-check",
      "alcove-doctor",
    ]);
    const inspect = fixtureJob("inspect", image, docPod, {
      command: ["sh", "-c"],
      args: [
        'set -e; stat -c "key %a %u" /run/key/.alcove.key; ' +
          'for f in /data/results/alcove-results-*.csv; do echo "result $(wc -l < "$f")"; done; ' +
          '{ touch /work/.root-probe 2>&1 || true; } | sed "s/^/root: /"',
      ],
      mounts: [
        { name: "key", mountPath: "/run/key" },
        { name: "data", mountPath: "/data" },
      ],
      volumes: [
        { name: "key", persistentVolumeClaim: { claimName: "alcove-key" } },
        { name: "data", persistentVolumeClaim: { claimName: "alcove-data" } },
      ],
    });
    apply([inspect]);
    await expectJobsComplete(kubectl, namespace, ["inspect"]);
    const report = logsOf(kubectl, namespace, "inspect").trim().split("\n");
    const key = report.find((line) => line.startsWith("key "));
    const results = report
      .filter((line) => line.startsWith("result "))
      .map((line) => Number(line.split(" ")[1]));
    const root = report.find((line) => line.startsWith("root: "));
    if (!root?.includes("Read-only file system")) {
      throw new Error(
        `writing the image's /work under the doc's settings gave "${root ?? "no error"}", expected a read-only file system`,
      );
    }
    if (key !== `key 600 ${identity.uid}`) {
      throw new Error(
        `the key file is "${key}", expected mode 600 owned by uid ${identity.uid}`,
      );
    }
    if (
      results.length !== 2 ||
      results.some((lines) => lines !== EXPECTED_RESULT_LINES)
    ) {
      throw new Error(
        `the two runs wrote result files of ${results.join(", ")} lines, expected two of ${EXPECTED_RESULT_LINES}`,
      );
    }
    console.log(
      `${namespace}: two exchanges and doctor mount on a read-only root, key file mode 600 owned by uid ${identity.uid}, two results of ${EXPECTED_RESULT_LINES} lines`,
    );
  } catch (error) {
    diagnose(kubectl, namespace);
    throw error;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main(argv) {
  const image = argv.find(
    (arg) =>
      !arg.startsWith("--") && argv[argv.indexOf(arg) - 1] !== "--cluster",
  );
  if (!image) {
    console.error(
      "usage: kubernetes-example-check.mjs <image> [--cluster NAME] [--keep-cluster]",
    );
    return 64;
  }
  const clusterFlag = argv.indexOf("--cluster");
  const cluster = clusterFlag === -1 ? DEFAULT_CLUSTER : argv[clusterFlag + 1];
  const createdCluster = clusterFlag === -1;
  if (createdCluster)
    run("kind", ["create", "cluster", "--name", cluster, "--wait", "120s"]);
  const kubectl = kubectlFor(`kind-${cluster}`);
  try {
    run("kind", ["load", "docker-image", image, "--name", cluster]);
    const docObjects = jsonDocuments(
      kubectl(["create", "--dry-run=client", "-o", "json", "-f", "-"], {
        input: exampleManifests(readFileSync(DEPLOYMENT_DOC, "utf8")),
      }).stdout,
    );
    const arbitraryUid = randomInt(1_000_000_000, 2_000_000_000);
    const passes = [
      {
        namespace: "alcove-image-user",
        identity: {
          describe: "the doc's pod as written, so the image's own user",
          podSecurityContext: {},
          uid: IMAGE_UID,
        },
      },
      {
        namespace: "alcove-arbitrary-uid",
        identity: {
          describe: `runAsUser ${arbitraryUid}, runAsGroup 0, fsGroup ${arbitraryUid}`,
          podSecurityContext: {
            runAsUser: arbitraryUid,
            runAsGroup: 0,
            fsGroup: arbitraryUid,
          },
          uid: arbitraryUid,
        },
      },
    ];
    for (const pass of passes) {
      kubectl([
        "delete",
        "namespace",
        pass.namespace,
        "--ignore-not-found",
        "--wait",
      ]);
      kubectl([
        "delete",
        "pv",
        `alcove-key-${pass.namespace}`,
        "--ignore-not-found",
      ]);
      await runPass(kubectl, image, docObjects, {
        ...pass,
        node: `${cluster}-control-plane`,
      });
    }
    console.log("both passes completed");
    return 0;
  } finally {
    if (createdCluster && !argv.includes("--keep-cluster")) {
      run("kind", ["delete", "cluster", "--name", cluster], {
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
