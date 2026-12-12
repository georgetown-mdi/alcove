import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parse, parseAllDocuments } from "yaml";

import { exampleManifests } from "./kubernetes-example-check.mjs";

// The Helm chart in charts/alcove against the manifests docs/DEPLOYMENT.md
// prints: its defaults, given the values that fill the doc's placeholders,
// render the doc's objects field for field, labels and annotations aside.
//
// It needs `helm`. Without it every rendering leg is skipped and says so --
// the skip reporter names it -- rather than passing; static_checks.yaml
// installs the version .github/actions/setup-helm pins.

const REPOSITORY_ROOT = join(
  fileURLToPath(new URL(".", import.meta.url)),
  "..",
);
const CHART = join(REPOSITORY_ROOT, "charts", "alcove");
const read = (path) => readFileSync(join(REPOSITORY_ROOT, path), "utf8");
// YAML 1.1, where a leading zero is octal: `defaultMode: 0440` is 288.
const YAML_AS_KUBERNETES_READS_IT = { version: "1.1" };

const helmAnswers =
  spawnSync("helm", ["version", "--short"], { stdio: "ignore", timeout: 30000 })
    .status === 0;
const withHelm = it.skipIf(!helmAnswers);
const HELM_NOTE = helmAnswers ? "" : " (no helm on this host)";

function helm(args, values) {
  const result = spawnSync("helm", [...args, CHART, "-f", "-"], {
    input: JSON.stringify(values),
    encoding: "utf8",
  });
  return { ...result, stderr: result.stderr ?? "" };
}

function render(values, extraArgs = []) {
  const result = helm(["template", "alcove", ...extraArgs], values);
  if (result.status !== 0) throw new Error(result.stderr);
  return parseAllDocuments(result.stdout, YAML_AS_KUBERNETES_READS_IT)
    .map((document) => document.toJS())
    .filter((object) => object !== null);
}

/** A copy of the object with every metadata's labels and annotations dropped. */
function withoutLabels(value) {
  if (Array.isArray(value)) return value.map(withoutLabels);
  if (value === null || typeof value !== "object") return value;
  const copy = {};
  for (const [key, inner] of Object.entries(value)) {
    if (key === "metadata") {
      const { labels, annotations, ...rest } = inner;
      if (Object.keys(rest).length > 0) copy.metadata = withoutLabels(rest);
    } else {
      copy[key] = withoutLabels(inner);
    }
  }
  return copy;
}

const find = (objects, kind, name) =>
  objects.find(
    (object) =>
      object.kind === kind &&
      (name === undefined || object.metadata.name === name),
  );

const podOf = (object) =>
  object.kind === "CronJob"
    ? object.spec.jobTemplate.spec.template.spec
    : object.spec.template.spec;

const docObjects = parseAllDocuments(
  exampleManifests(read("docs/DEPLOYMENT.md")),
  YAML_AS_KUBERNETES_READS_IT,
).map((document) => document.toJS());
const docImage = find(docObjects, "CronJob").spec.jobTemplate.spec.template.spec
  .containers[0].image;

// The doc's placeholders, read back out of the doc: its image, and the
// configuration its ConfigMap stands in for.
const docValues = {
  image: {
    repository: docImage.slice(0, docImage.lastIndexOf(":")),
    tag: docImage.slice(docImage.lastIndexOf(":") + 1),
  },
  config: {
    alcoveYaml: find(docObjects, "ConfigMap", "alcove-config").data[
      "alcove.yaml"
    ],
  },
};
const provisioningValues = { ...docValues, provisioning: { enabled: true } };

describe("the chart's version", () => {
  it("is the release version, as chart and as app", () => {
    const chart = parse(read("charts/alcove/Chart.yaml"));
    const release = JSON.parse(read("apps/cli/package.json")).version;
    expect(
      [chart.version, chart.appVersion],
      "bump charts/alcove/Chart.yaml's version and appVersion with apps/cli/package.json",
    ).toEqual([release, release]);
  });
});

describe(`the chart against docs/DEPLOYMENT.md${HELM_NOTE}`, () => {
  withHelm("passes helm lint --strict", () => {
    const result = helm(["lint", "--strict"], docValues);
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  withHelm(
    "renders the doc's configuration, volumes and provisioning Job while provisioning",
    () => {
      const rendered = render(provisioningValues);
      for (const [kind, name] of [
        ["ConfigMap", "alcove-config"],
        ["PersistentVolumeClaim", "alcove-key"],
        ["PersistentVolumeClaim", "alcove-data"],
        ["Job", "alcove-provision"],
      ]) {
        expect(
          withoutLabels(find(rendered, kind, name)),
          `${kind} ${name}`,
        ).toEqual(withoutLabels(find(docObjects, kind, name)));
      }
      expect(find(rendered, "CronJob")).toBeUndefined();
    },
  );

  withHelm("renders the doc's CronJob once provisioning is off", () => {
    const rendered = render(docValues);
    expect(withoutLabels(find(rendered, "CronJob", "alcove-exchange"))).toEqual(
      withoutLabels(find(docObjects, "CronJob", "alcove-exchange")),
    );
    expect(find(rendered, "Job")).toBeUndefined();
  });

  withHelm(
    "holds no key object, and keeps the key claim alone on uninstall",
    () => {
      for (const values of [docValues, provisioningValues]) {
        const rendered = render(values);
        expect(rendered.map(({ kind }) => kind)).not.toContain("Secret");
        expect(
          find(rendered, "PersistentVolumeClaim", "alcove-key").metadata
            .annotations,
        ).toEqual({ "helm.sh/resource-policy": "keep" });
        expect(
          find(rendered, "PersistentVolumeClaim", "alcove-data").metadata
            .annotations,
        ).toBeUndefined();
      }
    },
  );
});

describe(`the chart's values${HELM_NOTE}`, () => {
  withHelm("refuses a release with no configuration, or two", () => {
    const none = helm(["template", "alcove"], {});
    expect(none.status).not.toBe(0);
    expect(none.stderr).toMatch(/set config\.alcoveYaml/);
    const both = helm(["template", "alcove"], {
      config: { alcoveYaml: "a: 1\n", existingConfigMap: "mine" },
    });
    expect(both.status).not.toBe(0);
    expect(both.stderr).toMatch(/not both/);
  });

  withHelm("mounts an existing ConfigMap instead of creating one", () => {
    const rendered = render({ config: { existingConfigMap: "mine" } });
    expect(find(rendered, "ConfigMap")).toBeUndefined();
    const config = podOf(find(rendered, "CronJob")).volumes.find(
      ({ name }) => name === "config",
    );
    expect(config.configMap.name).toBe("mine");
  });

  withHelm("pins the image by digest, and refuses a malformed one", () => {
    const digest = `sha256:${"0".repeat(64)}`;
    const rendered = render({
      ...docValues,
      image: { ...docValues.image, digest },
    });
    for (const object of [find(rendered, "CronJob")]) {
      expect(podOf(object).containers[0].image).toBe(`${docImage}@${digest}`);
    }
    const malformed = helm(["template", "alcove"], {
      ...docValues,
      image: { ...docValues.image, digest: "sha256:abc" },
    });
    expect(malformed.status).not.toBe(0);
    expect(malformed.stderr).toMatch(/image\/digest/);
  });

  withHelm(
    "copies the signing identity owner-only out of the Secret it names, and mounts the copy read-only",
    () => {
      for (const values of [docValues, provisioningValues]) {
        const rendered = render({
          ...values,
          resources: { limits: { memory: "2Gi" } },
          signing: { identitySecret: "alcove-signing-identity" },
        });
        const pod = podOf(
          find(rendered, values.provisioning ? "Job" : "CronJob"),
        );
        const volume = (name) =>
          pod.volumes.find((candidate) => candidate.name === name);
        expect(volume("signing-secret")).toEqual({
          name: "signing-secret",
          secret: { secretName: "alcove-signing-identity", defaultMode: 0o440 },
        });
        expect(volume("signing")).toEqual({
          name: "signing",
          emptyDir: { medium: "Memory", sizeLimit: "1Mi" },
        });
        expect(pod.initContainers).toEqual([
          {
            name: "signing-identity",
            image: pod.containers[0].image,
            command: [
              "sh",
              "-c",
              "umask 077 && cp -L /run/signing-secret/* /run/signing/ && chmod 600 /run/signing/*",
            ],
            securityContext: pod.containers[0].securityContext,
            resources: { limits: { memory: "2Gi" } },
            volumeMounts: [
              {
                name: "signing-secret",
                mountPath: "/run/signing-secret",
                readOnly: true,
              },
              { name: "signing", mountPath: "/run/signing" },
            ],
          },
        ]);
        expect(
          pod.containers[0].volumeMounts.filter(({ name }) =>
            name.startsWith("signing"),
          ),
        ).toEqual([
          { name: "signing", mountPath: "/run/signing", readOnly: true },
        ]);
      }
    },
  );

  withHelm("holds no init container without a signing identity", () => {
    expect(podOf(find(render(docValues), "CronJob")).initContainers).toBe(
      undefined,
    );
  });

  withHelm("uses existing claims without creating them", () => {
    const rendered = render({
      ...docValues,
      keyVolume: { existingClaim: "my-key" },
      dataVolume: { existingClaim: "my-data" },
    });
    expect(find(rendered, "PersistentVolumeClaim")).toBeUndefined();
    const claims = Object.fromEntries(
      podOf(find(rendered, "CronJob"))
        .volumes.filter((volume) => volume.persistentVolumeClaim)
        .map(({ name, persistentVolumeClaim }) => [
          name,
          persistentVolumeClaim.claimName,
        ]),
    );
    expect(claims).toEqual({ key: "my-key", data: "my-data" });
  });

  withHelm(
    "sets the schedule, resources, extra volumes, and an OpenShift fsGroup",
    () => {
      const rendered = render(
        {
          ...docValues,
          schedule: "30 4 * * 1",
          timeZone: "America/New_York",
          suspend: true,
          resources: { requests: { memory: "2Gi" }, limits: { memory: "2Gi" } },
          extraVolumes: [
            { name: "drop", persistentVolumeClaim: { claimName: "drop" } },
          ],
          extraVolumeMounts: [{ name: "drop", mountPath: "/drop" }],
        },
        ["--set", "podSecurityContext.fsGroup=null"],
      );
      const cronJob = find(rendered, "CronJob");
      expect(cronJob.spec).toMatchObject({
        schedule: "30 4 * * 1",
        timeZone: "America/New_York",
        suspend: true,
        concurrencyPolicy: "Forbid",
      });
      const pod = podOf(cronJob);
      expect(pod.securityContext.fsGroup).toBeUndefined();
      expect(pod.securityContext.seccompProfile).toEqual({
        type: "RuntimeDefault",
      });
      expect(pod.containers[0].resources).toEqual({
        requests: { memory: "2Gi" },
        limits: { memory: "2Gi" },
      });
      expect(pod.volumes.at(-1)).toEqual({
        name: "drop",
        persistentVolumeClaim: { claimName: "drop" },
      });
      expect(pod.containers[0].volumeMounts.at(-1)).toEqual({
        name: "drop",
        mountPath: "/drop",
      });
    },
  );

  const caCertificate = { configMap: "vault-ca", key: "vault-ca.pem" };

  withHelm(
    "mounts the CA certificate's ConfigMap key read-only and names the mounted file in NODE_EXTRA_CA_CERTS, while provisioning too",
    () => {
      for (const values of [docValues, provisioningValues]) {
        const pod = podOf(
          find(
            render({ ...values, caCertificate }),
            values.provisioning ? "Job" : "CronJob",
          ),
        );
        const volume = pod.volumes.find(
          ({ name }) => name === "ca-certificate",
        );
        expect(volume).toEqual({
          name: "ca-certificate",
          configMap: {
            name: "vault-ca",
            items: [{ key: "vault-ca.pem", path: "ca.crt" }],
          },
        });
        const mount = pod.containers[0].volumeMounts.find(
          ({ name }) => name === "ca-certificate",
        );
        expect(mount).toEqual({
          name: "ca-certificate",
          mountPath: "/run/ca-certificate",
          readOnly: true,
        });
        expect(pod.containers[0].env).toEqual([
          {
            name: "NODE_EXTRA_CA_CERTS",
            value: posix.join(mount.mountPath, volume.configMap.items[0].path),
          },
        ]);
      }
    },
  );

  withHelm(
    "passes each extraEnv entry to the CLI container as given, after NODE_EXTRA_CA_CERTS",
    () => {
      const extraEnv = [
        { name: "ALCOVE_EXAMPLE", value: "true" },
        { name: "OTHER_EXAMPLE", value: "0123" },
        {
          name: "SECRET_EXAMPLE",
          valueFrom: { secretKeyRef: { name: "example-secret", key: "token" } },
        },
      ];
      for (const values of [docValues, provisioningValues]) {
        const kind = values.provisioning ? "Job" : "CronJob";
        const pod = podOf(
          find(
            render({
              ...values,
              extraEnv,
              signing: { identitySecret: "alcove-signing-identity" },
            }),
            kind,
          ),
        );
        expect(pod.containers[0].env).toEqual(extraEnv);
        expect(pod.initContainers[0].env).toBeUndefined();
        const withCa = podOf(
          find(render({ ...values, extraEnv, caCertificate }), kind),
        );
        expect(withCa.containers[0].env.map(({ name }) => name)).toEqual([
          "NODE_EXTRA_CA_CERTS",
          "ALCOVE_EXAMPLE",
          "OTHER_EXAMPLE",
          "SECRET_EXAMPLE",
        ]);
      }
      const byDefault = podOf(find(render(docValues), "CronJob"));
      expect(byDefault.containers[0].env).toBeUndefined();
      expect(byDefault.volumes.map(({ name }) => name)).not.toContain(
        "ca-certificate",
      );
    },
  );

  withHelm(
    "renders one NODE_EXTRA_CA_CERTS, the extraEnv entry's, and still mounts the certificate",
    () => {
      const override = {
        name: "NODE_EXTRA_CA_CERTS",
        value: "/etc/own-ca.pem",
      };
      for (const values of [docValues, provisioningValues]) {
        const pod = podOf(
          find(
            render({ ...values, caCertificate, extraEnv: [override] }),
            values.provisioning ? "Job" : "CronJob",
          ),
        );
        expect(pod.containers[0].env).toEqual([override]);
        expect(
          pod.containers[0].volumeMounts.find(
            ({ name }) => name === "ca-certificate",
          ),
        ).toEqual({
          name: "ca-certificate",
          mountPath: "/run/ca-certificate",
          readOnly: true,
        });
      }
    },
  );

  withHelm(
    "refuses a malformed extraEnv entry, and a half-filled caCertificate",
    () => {
      for (const [values, message] of [
        [{ extraEnv: [{ value: "text" }] }, /extraEnv/],
        [{ extraEnv: [{ name: "1EXAMPLE", value: "text" }] }, /extraEnv/],
        [{ extraEnv: [{ name: "AN-EXAMPLE", value: "text" }] }, /extraEnv/],
        [{ extraEnv: [{ name: "EXAMPLE", value: 1 }] }, /extraEnv/],
        [{ extraEnv: [{ name: "EXAMPLE" }] }, /extraEnv/],
        [{ extraEnv: [{ name: "EXAMPLE", valueFrom: "text" }] }, /extraEnv/],
        [
          { extraEnv: [{ name: "EXAMPLE", value: "text", other: 1 }] },
          /extraEnv/,
        ],
        [
          {
            extraEnv: [
              {
                name: "EXAMPLE",
                value: "text",
                valueFrom: { secretKeyRef: { name: "s", key: "k" } },
              },
            ],
          },
          /extraEnv/,
        ],
        [{ caCertificate: { configMap: "vault-ca" } }, /caCertificate/],
        [{ caCertificate: { key: "vault-ca.pem" } }, /caCertificate/],
        [
          { caCertificate: { ...caCertificate, path: "/etc/ca.crt" } },
          /caCertificate/,
        ],
      ]) {
        const result = helm(["template", "alcove"], {
          ...docValues,
          ...values,
        });
        expect(result.status, JSON.stringify(values)).not.toBe(0);
        expect(result.stderr).toMatch(message);
      }
    },
  );

  const keyStore = {
    backend: "vault",
    address: "https://vault.example.org:8200",
    path: "alcove/agency-b",
    auth: { method: "kubernetes", role: "alcove-agency-b" },
  };
  const keyStoreValues = { ...docValues, keyStore };

  withHelm(
    "writes keyStore as alcove.yaml's key_store block after the configuration",
    () => {
      const rendered = render({
        ...keyStoreValues,
        keyStore: {
          ...keyStore,
          mount: "kv",
          auth: {
            ...keyStore.auth,
            mount: "k8s",
            serviceAccountToken: "@/var/run/secrets/tokens/vault",
          },
        },
      });
      const alcoveYaml = find(rendered, "ConfigMap").data["alcove.yaml"];
      expect(
        alcoveYaml.startsWith(docValues.config.alcoveYaml.replace(/\n$/, "")),
      ).toBe(true);
      expect(parse(alcoveYaml).key_store).toEqual({
        backend: "vault",
        address: "https://vault.example.org:8200",
        mount: "kv",
        path: "alcove/agency-b",
        auth: {
          method: "kubernetes",
          role: "alcove-agency-b",
          mount: "k8s",
          service_account_token: "@/var/run/secrets/tokens/vault",
        },
      });
      const minimal = parse(
        find(render(keyStoreValues), "ConfigMap").data["alcove.yaml"],
      );
      expect(minimal.key_store).toEqual({
        backend: "vault",
        address: "https://vault.example.org:8200",
        path: "alcove/agency-b",
        auth: { method: "kubernetes", role: "alcove-agency-b" },
      });
    },
  );

  withHelm(
    "with keyStore, creates no key claim and passes no key file, while provisioning too",
    () => {
      for (const values of [
        keyStoreValues,
        { ...keyStoreValues, provisioning: { enabled: true } },
      ]) {
        const rendered = render(values);
        expect(
          find(rendered, "PersistentVolumeClaim", "alcove-key"),
        ).toBeUndefined();
        expect(rendered.map(({ kind }) => kind)).not.toContain("Secret");
        const pod = podOf(
          find(rendered, values.provisioning ? "Job" : "CronJob"),
        );
        expect(pod.containers[0].args).not.toContain("--key-file");
        expect(pod.volumes.map(({ name }) => name)).not.toContain("key");
        expect(
          pod.containers[0].volumeMounts.map(({ name }) => name),
        ).not.toContain("key");
        expect(pod.containers[0].args.includes("--invitation")).toBe(
          values.provisioning !== undefined,
        );
      }
    },
  );

  withHelm("refuses an incomplete or conflicting keyStore", () => {
    for (const [values, message] of [
      [{ ...keyStore, address: "" }, /keyStore\.address/],
      [{ ...keyStore, path: "" }, /keyStore\.path/],
      [{ ...keyStore, auth: { method: "kubernetes" } }, /keyStore\.auth\.role/],
      [{ ...keyStore, backend: "aws" }, /keyStore\/backend/],
      [{ ...keyStore, auth: { ...keyStore.auth, method: "token" } }, /method/],
      [
        {
          ...keyStore,
          auth: { ...keyStore.auth, serviceAccountToken: "/token" },
        },
        /serviceAccountToken/,
      ],
      [{ ...keyStore, token: "s.abc" }, /token/],
    ]) {
      const result = helm(["template", "alcove"], {
        ...docValues,
        keyStore: values,
      });
      expect(result.status, JSON.stringify(values)).not.toBe(0);
      expect(result.stderr).toMatch(message);
    }
    const inConfig = helm(["template", "alcove"], {
      ...keyStoreValues,
      config: { alcoveYaml: "key_store:\n  backend: vault\n" },
    });
    expect(inConfig.status).not.toBe(0);
    expect(inConfig.stderr).toMatch(/holds a key_store block/);
    const existing = helm(["template", "alcove"], {
      keyStore,
      config: { existingConfigMap: "mine" },
    });
    expect(existing.status).not.toBe(0);
    expect(existing.stderr).toMatch(/config\.existingConfigMap/);
  });

  withHelm(
    "creates a service account and runs the pods as it, or runs them as one named",
    () => {
      const created = render({
        ...docValues,
        serviceAccount: { create: true },
      });
      expect(find(created, "ServiceAccount").metadata.name).toBe("alcove");
      expect(podOf(find(created, "CronJob")).serviceAccountName).toBe("alcove");
      const createdNamed = render({
        ...docValues,
        serviceAccount: { create: true, name: "alcove-runner" },
      });
      expect(find(createdNamed, "ServiceAccount").metadata.name).toBe(
        "alcove-runner",
      );
      const existing = render({
        ...provisioningValues,
        serviceAccount: { name: "alcove-runner" },
      });
      expect(find(existing, "ServiceAccount")).toBeUndefined();
      expect(podOf(find(existing, "Job")).serviceAccountName).toBe(
        "alcove-runner",
      );
      const byDefault = render(docValues);
      expect(find(byDefault, "ServiceAccount")).toBeUndefined();
      expect(podOf(find(byDefault, "CronJob")).serviceAccountName).toBe(
        undefined,
      );
    },
  );

  withHelm("refuses a value the chart does not have", () => {
    const result = helm(["template", "alcove"], {
      ...docValues,
      backoffLimit: 3,
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/backoffLimit/);
  });
});

/**
 * An OCI registry endpoint holding what it is sent in memory, enough for
 * `helm push`: blob uploads and manifest puts. Returns its port, the manifests
 * it received by repository and reference, and a close function.
 */
async function startRegistry() {
  const blobs = new Map();
  const manifests = new Map();
  let uploads = 0;
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = new URL(request.url, "http://registry");
      const path = url.pathname;
      const digestParam = url.searchParams.get("digest");
      let match;
      if (path === "/v2/") return response.writeHead(200).end();
      if ((match = /^\/v2\/(.+)\/blobs\/(sha256:[0-9a-f]{64})$/.exec(path))) {
        const blob = blobs.get(match[2]);
        if (!blob) return response.writeHead(404).end();
        response.writeHead(200, { "Content-Length": blob.length });
        return response.end(request.method === "HEAD" ? undefined : blob);
      }
      if ((match = /^\/v2\/(.+)\/blobs\/uploads\/(\d*)$/.exec(path))) {
        if (digestParam) {
          blobs.set(digestParam, body);
          return response
            .writeHead(201, {
              Location: `/v2/${match[1]}/blobs/${digestParam}`,
            })
            .end();
        }
        return response
          .writeHead(202, {
            Location: `/v2/${match[1]}/blobs/uploads/${++uploads}`,
          })
          .end();
      }
      if ((match = /^\/v2\/(.+)\/manifests\/(.+)$/.exec(path))) {
        const reference = `${match[1]}:${match[2]}`;
        if (request.method === "PUT") {
          const digest = `sha256:${createHash("sha256").update(body).digest("hex")}`;
          const manifest = {
            digest,
            body,
            type: request.headers["content-type"],
          };
          manifests.set(reference, manifest);
          manifests.set(`${match[1]}:${digest}`, manifest);
          return response
            .writeHead(201, { "Docker-Content-Digest": digest })
            .end();
        }
        const manifest = manifests.get(reference);
        if (!manifest) return response.writeHead(404).end();
        response.writeHead(200, {
          "Content-Type": manifest.type,
          "Content-Length": manifest.body.length,
          "Docker-Content-Digest": manifest.digest,
        });
        return response.end(
          request.method === "HEAD" ? undefined : manifest.body,
        );
      }
      response.writeHead(404).end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    manifests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// The release workflow's chart job runs `helm package` on charts/alcove, sets
// the package's modification time to the release commit's, and takes the digest
// of the manifest `helm push` wrote from the line it prints. Its dockerhub job
// sets the downloaded package to the same time and requires its push to land
// under the same digest (scripts/release-helm-chart.test.mjs holds the shell
// around both). This holds those to the pinned Helm, against a local registry.
describe(`the chart's package and push${HELM_NOTE}`, () => {
  /**
   * Packages the chart into a scratch directory and runs `body` with a
   * registry on loopback, a `push(path)` that returns the digest `helm push`
   * prints for that file, the package's path and the release version.
   */
  async function withPackagedChart(body) {
    const scratch = mkdtempSync(join(tmpdir(), "helm-chart-push-"));
    const registry = await startRegistry();
    try {
      const env = {
        PATH: process.env.PATH,
        HOME: scratch,
        HELM_CACHE_HOME: join(scratch, "cache"),
        HELM_CONFIG_HOME: join(scratch, "config"),
        HELM_DATA_HOME: join(scratch, "data"),
      };
      const release = JSON.parse(read("apps/cli/package.json")).version;
      const packaged = spawnSync(
        "helm",
        ["package", CHART, "--destination", join(scratch, "package")],
        { env, encoding: "utf8" },
      );
      expect(packaged.status, packaged.stderr).toBe(0);
      const file = `alcove-chart-${release}.tgz`;
      expect(readdirSync(join(scratch, "package"))).toEqual([file]);

      const push = async (path) => {
        const { stdout } = await promisify(execFile)(
          "helm",
          [
            "push",
            path,
            `oci://127.0.0.1:${registry.port}/georgetown-mdi`,
            "--plain-http",
          ],
          { env, encoding: "utf8" },
        );
        const printed = stdout
          .split("\n")
          .filter((line) => line.startsWith("Digest: "));
        expect(printed).toHaveLength(1);
        const digest = printed[0].slice("Digest: ".length);
        expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(
          registry.manifests.get(`georgetown-mdi/alcove-chart:${release}`)
            ?.digest,
        ).toBe(digest);
        return digest;
      };
      await body({
        scratch,
        packagePath: join(scratch, "package", file),
        file,
        push,
      });
    } finally {
      await registry.close();
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  withHelm(
    "packages as alcove-chart at the release version, and pushes the same file twice under one digest it prints",
    async () => {
      await withPackagedChart(async ({ packagePath, push }) => {
        const first = await push(packagePath);
        expect(await push(packagePath)).toBe(first);
      });
    },
    60000,
  );

  withHelm(
    "pushes a byte-identical copy under another modification time as another digest, and under the same digest once both are set to one time",
    async () => {
      await withPackagedChart(async ({ scratch, packagePath, file, push }) => {
        const copyDirectory = join(scratch, "copy");
        mkdirSync(copyDirectory);
        const copyPath = join(copyDirectory, file);
        copyFileSync(packagePath, copyPath);
        expect(readFileSync(copyPath).equals(readFileSync(packagePath))).toBe(
          true,
        );

        utimesSync(packagePath, 1_700_000_000, 1_700_000_000);
        utimesSync(copyPath, 1_800_000_000, 1_800_000_000);
        expect(await push(copyPath)).not.toBe(await push(packagePath));

        const releaseTime = 1_750_000_000;
        utimesSync(packagePath, releaseTime, releaseTime);
        utimesSync(copyPath, releaseTime, releaseTime);
        expect(await push(copyPath)).toBe(await push(packagePath));
      });
    },
    60000,
  );
});
