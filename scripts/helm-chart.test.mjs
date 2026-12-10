import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
    "mounts the signing identity read-only from the Secret it names",
    () => {
      for (const values of [docValues, provisioningValues]) {
        const rendered = render({
          ...values,
          signing: { identitySecret: "alcove-signing-identity" },
        });
        const pod = podOf(
          find(rendered, values.provisioning ? "Job" : "CronJob"),
        );
        expect(pod.volumes.find(({ name }) => name === "signing")).toEqual({
          name: "signing",
          secret: { secretName: "alcove-signing-identity", defaultMode: 0o600 },
        });
        expect(
          pod.containers[0].volumeMounts.find(({ name }) => name === "signing"),
        ).toEqual({
          name: "signing",
          mountPath: "/run/signing",
          readOnly: true,
        });
      }
    },
  );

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

  withHelm("refuses a value the chart does not have", () => {
    const result = helm(["template", "alcove"], {
      ...docValues,
      backoffLimit: 3,
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/backoffLimit/);
  });
});
