import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAllDocuments } from "yaml";

import { publishedCertificatePair } from "./check-release-signing.mjs";
import {
  chartValues,
  exampleManifests,
  hardeningGaps,
  identityModeWarned,
  imageValues,
  jsonDocuments,
  nodeImageVersion,
  readBackFailures,
  run,
  runPasses,
  scratchOf,
  signingIdentityFailures,
} from "./kubernetes-example-check.mjs";
import { workflowDocument } from "./lib/workflows.mjs";
import { PROVENANCE_PREDICATE_TYPE } from "./release-read-back.mjs";

const REPOSITORY_ROOT = join(
  fileURLToPath(new URL(".", import.meta.url)),
  "..",
);
const read = (path) => readFileSync(join(REPOSITORY_ROOT, path), "utf8");

describe("exampleManifests", () => {
  it("takes the yaml blocks of the section alone", () => {
    const markdown = [
      "```yaml",
      "before: 1",
      "```",
      "### Kubernetes and OpenShift",
      "#### A subsection stays inside",
      "```yaml",
      "first: 1",
      "```",
      "```sh",
      "not: yaml",
      "```",
      "```yaml",
      "second: 2",
      "```",
      "## The next section",
      "```yaml",
      "after: 3",
      "```",
    ].join("\n");
    expect(exampleManifests(markdown)).toBe("first: 1\n---\nsecond: 2");
  });

  it("refuses a document without the section", () => {
    expect(() => exampleManifests("# Nothing here")).toThrow(
      /Kubernetes and OpenShift/,
    );
  });

  it("reads another section by its heading", () => {
    const markdown = [
      "### Kubernetes and OpenShift",
      "```yaml",
      "first: 1",
      "```",
      "### Another",
      "```yaml",
      "other: 2",
      "```",
    ].join("\n");
    expect(exampleManifests(markdown, "### Another")).toBe("other: 2");
  });
});

describe("hardeningGaps", () => {
  const hardened = () => ({
    securityContext: { seccompProfile: { type: "RuntimeDefault" } },
    containers: [
      {
        name: "alcove",
        securityContext: {
          readOnlyRootFilesystem: true,
          allowPrivilegeEscalation: false,
          capabilities: { drop: ["ALL"] },
        },
      },
    ],
  });

  it("finds none in a pod with all four settings", () => {
    expect(hardeningGaps(hardened())).toEqual([]);
  });

  it("names each setting a pod lacks", () => {
    const pod = hardened();
    pod.securityContext = {};
    pod.containers[0].securityContext = {
      readOnlyRootFilesystem: false,
      capabilities: { drop: ["NET_RAW"] },
    };
    expect(hardeningGaps(pod)).toEqual([
      "pod seccompProfile RuntimeDefault",
      "alcove readOnlyRootFilesystem",
      "alcove allowPrivilegeEscalation false",
      "alcove capabilities drop [ALL]",
    ]);
  });

  it("names each setting an init container lacks", () => {
    const pod = hardened();
    pod.initContainers = [{ name: "signing-identity" }];
    expect(hardeningGaps(pod)).toEqual([
      "signing-identity readOnlyRootFilesystem",
      "signing-identity allowPrivilegeEscalation false",
      "signing-identity capabilities drop [ALL]",
    ]);
  });
});

describe("identityModeWarned", () => {
  it("reads the mode from the CLI's permission warning, and nothing from a log without one", () => {
    const warning =
      "[WARN] /run/signing/alcove-signing-identity.json has permissions 0640; restrict to 0600 (owner-read-only) to prevent other users from reading the signing private key";
    expect(identityModeWarned(`fingerprint\n${warning}\n`)).toBe("0640");
    expect(
      identityModeWarned("iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg\n"),
    ).toBe(undefined);
    expect(
      identityModeWarned(
        "/run/key/.alcove.key has permissions 0660; restrict to 0600",
      ),
    ).toBe(undefined);
  });
});

describe("signingIdentityFailures", () => {
  it("finds none when the direct mount warns at 0640 and the chart's copy does not warn", () => {
    expect(
      signingIdentityFailures({ direct: "0640", chart: undefined }),
    ).toEqual([]);
  });

  it("names a direct mount the doc misstates, and a chart copy the CLI warns about", () => {
    const failures = signingIdentityFailures({
      direct: undefined,
      chart: "0640",
    });
    expect(failures).toHaveLength(2);
    expect(failures[0]).toMatch(/giving no permission warning/);
    expect(failures[1]).toMatch(/chart's copy .* 0640/);
  });
});

describe("jsonDocuments", () => {
  it("splits concatenated objects, braces inside strings included", () => {
    expect(jsonDocuments('{"a":"}{"}\n{"b":{"c":"\\"{"}}')).toEqual([
      { a: "}{" },
      { b: { c: '"{' } },
    ]);
  });

  it("unwraps a List", () => {
    expect(jsonDocuments('{"kind":"List","items":[{"x":1},{"y":2}]}')).toEqual([
      { x: 1 },
      { y: 2 },
    ]);
  });
});

describe("imageValues", () => {
  it("splits a tag off the repository, a registry port aside", () => {
    expect(imageValues("alcove:smoke")).toEqual({
      repository: "alcove",
      tag: "smoke",
    });
    expect(imageValues("localhost:5000/alcove/cli:1.2.3")).toEqual({
      repository: "localhost:5000/alcove/cli",
      tag: "1.2.3",
    });
    expect(imageValues("localhost:5000/alcove")).toEqual({
      repository: "localhost:5000/alcove",
      tag: "latest",
    });
  });

  it("refuses a digest reference", () => {
    expect(() => imageValues(`alcove@sha256:${"0".repeat(64)}`)).toThrow(
      /by tag/,
    );
  });
});

describe("nodeImageVersion", () => {
  const digest = `sha256:${"a".repeat(64)}`;

  it("reads the version off a tag pinned by digest", () => {
    expect(nodeImageVersion(`kindest/node:v1.35.8@${digest}`)).toBe("1.35.8");
  });

  it("refuses a reference without a digest or a version tag", () => {
    for (const reference of [
      "kindest/node:v1.35.8",
      `kindest/node@${digest}`,
      `kindest/node:latest@${digest}`,
      `example.org/node:v1.35.8@${digest}`,
    ]) {
      expect(() => nodeImageVersion(reference)).toThrow(/pinned by digest/);
    }
  });
});

// The job's matrix is the list of versions; the doc's table is held to it.
describe("the Kubernetes versions CI tests", () => {
  const { matrix } = workflowDocument(
    REPOSITORY_ROOT,
    ".github/workflows/image_smoke.yaml",
  ).jobs.kubernetes_example.strategy;
  const docLines = read("docs/RUNNING_THE_CONTAINER.md").split("\n");
  const start = docLines.indexOf("#### Versions tested");
  const end = docLines.findIndex(
    (line, index) => index > start && /^#{2,4} /.test(line),
  );
  const docRows = docLines
    .slice(start, end)
    .filter((line) => line.startsWith("| Kubernetes |"))
    .map((line) => line.split("|").map((cell) => cell.trim()));

  it("names each version once, pinned by digest, under its own minor", () => {
    const versions = matrix.include.map(({ kubernetes, node_image }) => {
      const version = nodeImageVersion(node_image);
      expect(version.split(".").slice(0, 2).join(".")).toBe(kubernetes);
      return version;
    });
    expect(versions.length).toBeGreaterThanOrEqual(2);
    expect(new Set(versions).size).toBe(versions.length);
  });

  it("lists the same versions in docs/RUNNING_THE_CONTAINER.md, each with the date it was added", () => {
    expect(start).not.toBe(-1);
    expect(docRows.map((cells) => cells[2])).toEqual(
      matrix.include.map(({ node_image }) => nodeImageVersion(node_image)),
    );
    for (const cells of docRows) {
      expect(cells[3]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("keeps KUBECTL_VERSION within one minor of every version", () => {
    const { env } = workflowDocument(
      REPOSITORY_ROOT,
      ".github/workflows/image_smoke.yaml",
    ).jobs.kubernetes_example;
    const kubectlMinor = Number(
      /^v1\.(\d+)\.\d+$/.exec(env.KUBECTL_VERSION)?.[1],
    );
    expect(kubectlMinor).not.toBeNaN();
    for (const { kubernetes } of matrix.include) {
      expect(
        Math.abs(kubectlMinor - Number(kubernetes.split(".")[1])),
      ).toBeLessThanOrEqual(1);
    }
  });
});

describe("chartValues", () => {
  it("passes the identity through as the pod security context", () => {
    const identity = {
      podSecurityContext: { runAsUser: 1234, runAsGroup: 0, fsGroup: 1234 },
    };
    const values = chartValues("alcove:smoke", "a: 1\n", identity);
    expect(values.podSecurityContext).toBe(identity.podSecurityContext);
    expect(values.suspend).toBe(true);
    expect(values.config).toEqual({ alcoveYaml: "a: 1\n" });
    expect(values.extraVolumeMounts).toEqual([
      { name: "drop", mountPath: "/drop" },
    ]);
  });
});

describe("readBackFailures", () => {
  const good = {
    key: "key 600 1000",
    digest: "digest abc",
    results: [11, 11],
    root: "root: touch: /work/.root-probe: Read-only file system",
  };

  it("finds none in a read-back that meets every expectation", () => {
    expect(readBackFailures(good, 1000, 2)).toEqual([]);
  });

  it("names a writable root, a loose key file, and a missing result", () => {
    const failures = readBackFailures(
      { ...good, key: "key 660 1000", results: [11], root: undefined },
      1000,
      2,
    );
    expect(failures).toHaveLength(3);
    expect(failures[0]).toMatch(/read-only file system/);
    expect(failures[1]).toMatch(/mode 600 owned by uid 1000/);
    expect(failures[2]).toMatch(/expected 2 of 11/);
  });
});

// The batch settings the doc's prose states, held against the manifests it
// prints, and the re-invite codes against the CLI's exit-code table.
describe("the Kubernetes example in docs/RUNNING_THE_CONTAINER.md", () => {
  const objects = parseAllDocuments(
    exampleManifests(read("docs/RUNNING_THE_CONTAINER.md")),
  ).map((document) => document.toJS());
  const job = objects.find(({ kind }) => kind === "Job");
  const cronJob = objects.find(({ kind }) => kind === "CronJob");
  const jobSpecs = [job.spec, cronJob.spec.jobTemplate.spec];

  it("schedules without overlap", () => {
    expect(cronJob.spec.concurrencyPolicy).toBe("Forbid");
  });

  it("leaves the uid to the cluster and runs as non-root", () => {
    for (const { template } of jobSpecs) {
      const pod = template.spec;
      expect(pod.securityContext.runAsUser).toBeUndefined();
      expect(pod.securityContext.runAsNonRoot).toBe(true);
      expect(pod.securityContext.fsGroupChangePolicy).toBe("OnRootMismatch");
      for (const container of pod.containers) {
        expect(container.securityContext?.runAsUser).toBeUndefined();
      }
    }
  });

  it("runs under the four hardened settings, with /tmp the one scratch path", () => {
    for (const { template } of jobSpecs) {
      expect(hardeningGaps(template.spec)).toEqual([]);
      const scratch = scratchOf(template.spec);
      expect(scratch.mounts.map(({ mountPath }) => mountPath)).toEqual([
        "/tmp",
      ]);
      expect(scratch.volumes[0].emptyDir.medium).toBe("Memory");
    }
  });

  it("retries no pod and fails outright on the re-invite codes", () => {
    const failuresDoc = read("docs/WHEN_A_RUN_FAILS.md");
    const reinviteCodes = failuresDoc
      .split("\n")
      .filter((line) => /^\| `\d+` \|/.test(line))
      .filter((line) => /re-invite/i.test(line.split(" | ").at(-1)))
      .map((line) => Number(/^\| `(\d+)`/.exec(line)[1]));
    expect(reinviteCodes).toEqual([65, 77]);
    for (const spec of jobSpecs) {
      expect(spec.backoffLimit).toBe(0);
      expect(spec.template.spec.restartPolicy).toBe("Never");
      expect(spec.podFailurePolicy.rules).toEqual([
        {
          action: "FailJob",
          onExitCodes: {
            containerName: "alcove",
            operator: "In",
            values: reinviteCodes,
          },
        },
      ]);
    }
  });

  it("sets a deadline above the default partner-wait budget", () => {
    // peer_timeout_ms plus inactivity_timeout_ms at their sftp and filedrop
    // defaults (docs/EXCHANGE_REFERENCE.md, Shared options).
    const reference = read("docs/EXCHANGE_REFERENCE.md");
    const defaultOf = (field) =>
      Number(
        new RegExp(`^\\| \`${field}\` \\| integer \\| (\\d+) \\|`, "m").exec(
          reference,
        )[1],
      );
    const budgetSeconds =
      (defaultOf("peer_timeout_ms") + defaultOf("inactivity_timeout_ms")) /
      1000;
    for (const spec of jobSpecs) {
      expect(spec.activeDeadlineSeconds).toBeGreaterThan(budgetSeconds);
    }
  });

  it("puts the key file on a volume of its own, provisioned from the invitation", () => {
    const keyClaim = objects.find(
      ({ kind, metadata }) =>
        kind === "PersistentVolumeClaim" && metadata.name === "alcove-key",
    );
    expect(keyClaim.spec.accessModes).toEqual(["ReadWriteOncePod"]);
    const args = job.spec.template.spec.containers[0].args;
    expect(args).toContain("--invitation");
    expect(
      cronJob.spec.jobTemplate.spec.template.spec.containers[0].args,
    ).not.toContain("--invitation");
    for (const { template } of jobSpecs) {
      const keyMount = template.spec.containers[0].volumeMounts.find(
        ({ name }) => name === "key",
      );
      const dataMount = template.spec.containers[0].volumeMounts.find(
        ({ name }) => name === "data",
      );
      expect(keyMount.mountPath).not.toBe(dataMount.mountPath);
      expect(
        template.spec.volumes.find(({ name }) => name === "key")
          .persistentVolumeClaim.claimName,
      ).toBe("alcove-key");
    }
  });
});

// The admission policies' pin, held to the `cosign verify` pair
// VERIFYING_A_RELEASE.md publishes, which check:release-signing holds to
// release.yaml.
describe("the admission policies in docs/RUNNING_THE_CONTAINER.md", () => {
  const policies = parseAllDocuments(
    exampleManifests(
      read("docs/RUNNING_THE_CONTAINER.md"),
      "### Admitting only the released image",
    ),
  ).map((document) => document.toJS());
  const signature = policies.find(
    ({ metadata }) => metadata.name === "alcove-release-signature",
  );
  const attestation = policies.find(
    ({ metadata }) => metadata.name === "alcove-release-attestation",
  );

  it("holds one signature policy and one attestation policy", () => {
    expect(policies).toHaveLength(2);
    expect(signature).toBeDefined();
    expect(attestation).toBeDefined();
    for (const policy of policies)
      expect(policy.kind).toBe("ImageValidatingPolicy");
  });

  it("pins the release workflow's signing identity in each policy", () => {
    const published = publishedCertificatePair(
      read("docs/VERIFYING_A_RELEASE.md"),
    );
    expect(published.identity).toBeDefined();
    for (const policy of [signature, attestation]) {
      const identities = policy.spec.attestors.flatMap(
        ({ cosign }) => cosign.keyless.identities,
      );
      expect(identities).toEqual([
        { issuer: published.issuer, subjectRegExp: published.identity },
      ]);
    }
  });

  it("denies on the signature check and on the attestation check", () => {
    expect(signature.spec.validationActions).toEqual(["Deny"]);
    expect(attestation.spec.validationActions).toEqual(["Deny"]);
  });

  it("checks pods when they are created and when they are updated", () => {
    for (const policy of [signature, attestation])
      expect(policy.spec.matchConstraints.resourceRules).toEqual([
        {
          apiGroups: [""],
          apiVersions: ["v1"],
          operations: ["CREATE", "UPDATE"],
          resources: ["pods"],
        },
      ]);
  });

  it("skips an update that changes no container's or init container's image", () => {
    const images = (object, list) => `${object}.spec.${list}.map(c, c.image)`;
    const changed = (list) =>
      `${images("object", list)} != ${images("oldObject", list)}`;
    for (const policy of [signature, attestation])
      expect(policy.spec.matchConditions).toEqual([
        {
          name: "created-or-image-changed",
          expression: [
            "request.operation == 'CREATE'",
            changed("containers"),
            changed("?initContainers.orValue([])"),
          ].join(" || "),
        },
      ]);
  });

  it("matches the same pods and images in both policies", () => {
    expect(attestation.spec.matchConstraints).toEqual(
      signature.spec.matchConstraints,
    );
    expect(attestation.spec.matchImageReferences).toEqual(
      signature.spec.matchImageReferences,
    );
  });

  // The signature's type is the one Cosign 3 writes. The provenance type is the
  // one the release's attest action writes, which the release reads back with
  // `cosign verify-attestation --type`.
  it("checks the signature in one policy and the build provenance attestation in the other, each from the attestor", () => {
    const [signer] = signature.spec.attestors;
    const [attestor] = attestation.spec.attestors;
    expect(signature.spec.attestations).toEqual([
      {
        name: "signature",
        intoto: { type: "https://sigstore.dev/cosign/sign/v1" },
      },
    ]);
    expect(
      signature.spec.validations.map(({ expression }) => expression),
    ).toEqual([
      `(images.containers + images.initContainers).map(image, verifyAttestationSignatures(image, attestations.signature, [attestors.${signer.name}])).all(e, e > 0)`,
    ]);
    expect(attestation.spec.attestations).toEqual([
      {
        name: "provenance",
        intoto: { type: "https://slsa.dev/provenance/v1" },
      },
    ]);
    expect(
      attestation.spec.validations.map(({ expression }) => expression),
    ).toEqual([
      `(images.containers + images.initContainers).map(image, verifyAttestationSignatures(image, attestations.provenance, [attestors.${attestor.name}])).all(e, e > 0)`,
    ]);
    expect(attestation.spec.attestations[0].intoto.type).toBe(
      PROVENANCE_PREDICATE_TYPE,
    );
  });
});

describe("run", () => {
  const node = (script, ...rest) => ["-e", script, ...rest];
  const failing = node(
    "process.stderr.write('no such thing'); process.exit(3)",
  );

  it("throws with the command line and stderr, unless the failure is allowed", async () => {
    await expect(run(process.execPath, failing)).rejects.toThrow(
      /exit\(3\) exited 3:\nno such thing$/,
    );
    await expect(
      run(process.execPath, failing, { allowFailure: true }),
    ).resolves.toMatchObject({ status: 3, stderr: "no such thing" });
  });

  it("withholds the arguments and stderr of a secret command", async () => {
    const script = node(
      "process.stderr.write(process.argv[1]); process.exit(1)",
      "the-invitation",
    );
    const error = await run(process.execPath, script, { secret: true }).catch(
      (thrown) => thrown,
    );
    expect(error.message).toMatch(/exited 1; its 14 bytes of stderr/);
    expect(error.message).not.toContain("the-invitation");
  });

  it("feeds its input, and allows a command that leaves it unread", async () => {
    const echo = node("process.stdin.pipe(process.stdout)");
    await expect(
      run(process.execPath, echo, { input: "given" }),
    ).resolves.toMatchObject({ status: 0, stdout: "given" });
    await expect(
      run(process.execPath, node("process.exit(0)"), {
        input: "x".repeat(4 * 1024 * 1024),
      }),
    ).resolves.toMatchObject({ status: 0 });
  });

  it("throws for a command that does not exist, failure allowed or not", async () => {
    await expect(
      run("alcove-no-such-command", [], { allowFailure: true }),
    ).rejects.toThrow(/ENOENT/);
  });
});

describe("runPasses", () => {
  afterEach(() => vi.restoreAllMocks());

  const captured = (stream) => {
    const chunks = [];
    vi.spyOn(stream, "write").mockImplementation((chunk) => {
      chunks.push(String(chunk));
      return true;
    });
    return () => chunks.join("").split("\n").filter(Boolean);
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const fakeKubectl = () => {
    const calls = [];
    const kubectl = async (args) => {
      calls.push(args);
      return { stdout: `${args[2]} of ${args[1]}\n` };
    };
    return { calls, kubectl };
  };

  it("lets the other passes end, then fails naming each failed pass", async () => {
    const out = captured(process.stdout);
    captured(process.stderr);
    const ended = [];
    const pass = (namespace, fails) => ({
      namespace,
      describe: namespace,
      run: async () => {
        if (fails) throw new Error("broke");
        await tick();
        ended.push(namespace);
      },
    });
    const passes = [
      pass("one", true),
      pass("two"),
      pass("three", true),
      pass("four"),
      pass("five"),
    ];
    await expect(runPasses(fakeKubectl().kubectl, passes)).rejects.toThrow(
      /^2 of 5 passes failed: one, three$/,
    );
    expect(ended.sort()).toEqual(["five", "four", "two"]);
    for (const { namespace } of passes) {
      const lines = out().filter((line) => line.startsWith(`[${namespace}] `));
      expect(lines[0]).toBe(`[${namespace}] === started: ${namespace} ===`);
      expect(lines.at(-1)).toMatch(
        /=== (completed in|failed after) \d+ s ===$/,
      );
    }
  });

  it("prints a failed pass's error and its own namespace's diagnostics", async () => {
    captured(process.stdout);
    const errors = captured(process.stderr);
    const { calls, kubectl } = fakeKubectl();
    const passes = ["fine", "broken"].map((namespace) => ({
      namespace,
      describe: namespace,
      run: async () => {
        if (namespace === "broken") throw new Error("no key\nwas saved");
      },
    }));
    await expect(runPasses(kubectl, passes)).rejects.toThrow(/broken/);
    expect(calls.map((args) => args.slice(0, 3))).toEqual([
      ["-n", "broken", "get"],
      ["-n", "broken", "describe"],
      ["-n", "broken", "describe"],
    ]);
    expect(errors()).toEqual([
      "[broken] no key",
      "[broken] was saved",
      "[broken] get of broken",
      "[broken] describe of broken",
      "[broken] describe of broken",
    ]);
  });

  it("runs all the passes it is given at the same time", async () => {
    captured(process.stdout);
    let running = 0;
    let seen = 0;
    const passes = Array.from({ length: 6 }, (_, index) => ({
      namespace: `pass-${index}`,
      describe: "",
      run: async () => {
        seen = Math.max(seen, ++running);
        await tick();
        running--;
      },
    }));
    await runPasses(fakeKubectl().kubectl, passes);
    expect(seen).toBe(6);
  });
});

// The whole script over stand-ins for the four tools it runs, where every
// pass fails at its first `docker run`. The stand-ins are shell scripts.
describe.skipIf(process.platform === "win32")("the script's passes", () => {
  const stubs = {
    kind: "exit 0",
    helm: "exit 0",
    docker: "exit 1",
    kubectl: [
      'case "$*" in',
      `  *"version -o json"*) echo '{"serverVersion":{"gitVersion":"v1.0.0"}}' ;;`,
      `  *"--dry-run=client"*) echo '{"kind":"List","items":[]}' ;;`,
      '  *"get jobs,pods,pvc"*) echo "objects of $4" ;;',
      "esac",
    ].join("\n"),
  };

  it("runs all four, and names each with its own namespace's diagnostics", () => {
    const bin = mkdtempSync(join(tmpdir(), "alcove-k8s-stubs-"));
    try {
      for (const [name, body] of Object.entries(stubs)) {
        writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
        chmodSync(join(bin, name), 0o755);
      }
      const result = spawnSync(
        process.execPath,
        ["scripts/kubernetes-example-check.mjs", "alcove:test"],
        {
          cwd: REPOSITORY_ROOT,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${bin}${delimiter}${process.env.PATH}`,
          },
          timeout: 30_000,
        },
      );
      const namespaces = [
        "alcove-image-user",
        "alcove-arbitrary-uid",
        "alcove-chart-image-user",
        "alcove-chart-arbitrary-uid",
      ];
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        `4 of 4 passes failed: ${namespaces.join(", ")}`,
      );
      for (const namespace of namespaces) {
        expect(result.stderr).toContain(
          `[${namespace}] objects of ${namespace}\n`,
        );
      }
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }, 60_000);
});
