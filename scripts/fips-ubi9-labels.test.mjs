import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  EMPTY_LABELS,
  KEPT_LABELS,
  labelProblems,
  ubi9Labels,
} from "./fips-ubi9-labels.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// The labels of the base image support/fips-ubi9/Dockerfile pinned on
// 2026-12-26, its long descriptions cut short.
const BASE = {
  architecture: "x86_64",
  "build-date": "2026-12-23T13:41:18Z",
  "com.redhat.component": "nodejs-26-minimal-container",
  "com.redhat.deployments-dir": "/opt/app-root/src",
  "com.redhat.dev-mode": "DEV_MODE:false",
  "com.redhat.dev-mode.port": "DEBUG_PORT:5858",
  "com.redhat.license_terms":
    "https://www.redhat.com/en/about/red-hat-end-user-license-agreements#UBI",
  cpe: "cpe:/a:redhat:enterprise_linux:9::appstream",
  description: "Node.js 26 available as container is a base platform",
  "distribution-scope": "public",
  help: "For more information visit https://github.com/sclorg/s2i-nodejs-container",
  "io.buildah.stage.base":
    "registry.access.redhat.com/ubi9-minimal:9.9-1798010985",
  "io.buildah.stage.name": "0",
  "io.buildah.version": "1.46.1",
  "io.k8s.description": "Node.js 26 available as container is a base platform",
  "io.k8s.display-name": "Node.js 26 Micro",
  "io.openshift.expose-services": "8080:http",
  "io.openshift.s2i.scripts-url": "image:///usr/libexec/s2i",
  "io.openshift.tags": "builder,nodejs,nodejs26",
  "io.s2i.scripts-url": "image:///usr/libexec/s2i",
  maintainer: "SoftwareCollections.org <sclorg@redhat.com>",
  name: "ubi9/nodejs-26-minimal",
  "org.opencontainers.image.created": "2026-12-23T13:41:18Z",
  "org.opencontainers.image.revision":
    "bf83b034c9077069af71a0e65d80f6899c4c6cf1",
  release: "1798033238",
  summary: "Minimal image for running Node.js 26 applications",
  url: "https://catalog.redhat.com/en/search?searchType=containers",
  "vcs-ref": "bf83b034c9077069af71a0e65d80f6899c4c6cf1",
  "vcs-type": "git",
  vendor: "Red Hat, Inc.",
  version: "1",
};

const SOURCE = "https://github.com/georgetown-mdi/alcove";
const OCI = [
  "org.opencontainers.image.created=2027-01-05T10:00:00.000Z",
  "org.opencontainers.image.description=Another description, with a comma = and an equals sign",
  "org.opencontainers.image.licenses=Apache-2.0",
  "org.opencontainers.image.revision=0123456789012345678901234567890123456789",
  `org.opencontainers.image.source=${SOURCE}`,
  "org.opencontainers.image.version=1.4.3",
];

const parsed = (labels) =>
  Object.fromEntries(
    labels.map((label) => [
      label.slice(0, label.indexOf("=")),
      label.slice(label.indexOf("=") + 1),
    ]),
  );
/** What an image built on `base` with `labels` has. */
const inherited = (labels, base = BASE) => ({ ...base, ...parsed(labels) });

describe("the labels of the image on UBI 9", () => {
  const labels = ubi9Labels(OCI);

  it("replace each of the base's but the kept ones", () => {
    expect(labelProblems(BASE, inherited(labels))).toEqual([]);
    const given = Object.keys(parsed(labels));
    expect(Object.keys(BASE).filter((name) => !given.includes(name))).toEqual(
      KEPT_LABELS,
    );
  });

  it("name each label once", () => {
    const names = labels.map((label) => label.split("=")[0]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("are Alcove's own values, and empty where it has none", () => {
    const built = inherited(labels);
    expect(built).toMatchObject({
      name: "alcove",
      vendor: "Georgetown University's Massive Data Institute",
      version: "1.4.3",
      url: SOURCE,
      "vcs-ref": "0123456789012345678901234567890123456789",
      "build-date": "2027-01-05T10:00:00.000Z",
      "org.opencontainers.image.licenses": "Apache-2.0",
    });
    expect(
      Object.keys(built)
        .filter((name) => built[name] === "")
        .sort(),
    ).toEqual(EMPTY_LABELS);
  });

  it("name Red Hat only to say what the image is built on, and that Red Hat does not support it", () => {
    const said =
      "Alcove: privacy-preserving record linkage. Built on Red Hat Universal Base Image. Not supported or certified by Red Hat.";
    for (const [name, value] of Object.entries(parsed(labels))) {
      if (/red ?hat/i.test(value)) expect(value, name).toBe(said);
    }
    expect(parsed(labels).summary).toBe(said);
    expect(parsed(labels)["org.opencontainers.image.description"]).toBe(said);
  });

  it.each(["source", "version", "created", "revision"])(
    "refuse a release that states no %s",
    (missing) => {
      const without = OCI.filter(
        (label) => !label.startsWith(`org.opencontainers.image.${missing}=`),
      );
      expect(() => ubi9Labels(without)).toThrow(
        `org.opencontainers.image.${missing}`,
      );
      expect(() =>
        ubi9Labels([...without, `org.opencontainers.image.${missing}=`]),
      ).toThrow(`org.opencontainers.image.${missing}`);
    },
  );

  it("are printed one a line from the labels in OCI_LABELS", () => {
    const run = (env) =>
      spawnSync(
        process.execPath,
        [resolve(root, "scripts/fips-ubi9-labels.mjs")],
        { encoding: "utf8", env: { PATH: process.env.PATH, ...env } },
      );
    const { status, stdout } = run({ OCI_LABELS: `${OCI.join("\n")}\n` });
    expect(status).toBe(0);
    expect(stdout).toBe(`${labels.join("\n")}\n`);
    expect(run({}).status).toBe(1);
  });
});

describe("the check of a built image's labels", () => {
  const built = inherited(ubi9Labels(OCI));

  it("names a label the base gained and nothing replaced", () => {
    const base = {
      ...BASE,
      "com.redhat.new": "a value",
      "com.redhat.empty": "",
    };
    expect(
      labelProblems(base, {
        ...built,
        "com.redhat.new": "a value",
        "com.redhat.empty": "",
      }),
    ).toEqual(['com.redhat.new still has the base image\'s "a value"']);
  });

  it.each(KEPT_LABELS)("names %s when it is lost or changed", (name) => {
    const problem = `${name} is not the base image's "${BASE[name]}"`;
    expect(labelProblems(BASE, { ...built, [name]: "" })).toEqual([problem]);
    const { [name]: removed, ...rest } = built;
    expect(removed).toBeDefined();
    expect(labelProblems(BASE, rest)).toEqual([problem]);
  });
});

describe("the license of the UBI base", () => {
  it("is Red Hat's text, unmodified", () => {
    // The text of the PDF Red Hat publishes, as extracted on 2026-12-26:
    // https://www.redhat.com/licenses/EULA_Red_Hat_Universal_Base_Image_English_20190422.pdf
    // The license asks that every image built on the base include it.
    expect(
      createHash("sha256")
        .update(readFileSync(resolve(root, "NOTICE-ubi-eula.txt")))
        .digest("hex"),
    ).toBe("251a491ee04ab585f1de10f028adb8b683522347ccd91c01fdde3b0ce7238c15");
  });
});
