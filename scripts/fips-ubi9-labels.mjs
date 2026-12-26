#!/usr/bin/env node
// The labels of the FIPS image on Red Hat UBI 9. Its base sets labels that
// describe Red Hat's Node.js image, and a build passes every one of them on, so
// each is given Alcove's value, left empty where Alcove has none, or kept.
//
// Usage: fips-ubi9-labels.mjs, with the release's OCI labels in OCI_LABELS, one
// `name=value` a line. Prints every label to pass to the build, in that form.
//
// release.yaml's prepare job runs it for the image it publishes.
// fips-base-smoke.mjs gives the image it builds the same labels, and checks
// that none of the base's is left but the kept ones.

import { fileURLToPath } from "node:url";

const DESCRIPTION =
  "Alcove: privacy-preserving record linkage. Built on Red Hat Universal Base Image. Not supported or certified by Red Hat.";

/** The base's labels that are as true of Alcove's image as of the base. */
export const KEPT_LABELS = [
  "architecture",
  "com.redhat.license_terms",
  "distribution-scope",
  "vcs-type",
];

/** The base's labels Alcove has no value for. A build cannot remove a label. */
export const EMPTY_LABELS = [
  "com.redhat.component",
  "com.redhat.deployments-dir",
  "com.redhat.dev-mode",
  "com.redhat.dev-mode.port",
  "cpe",
  "io.buildah.stage.base",
  "io.buildah.stage.name",
  "io.buildah.version",
  "io.openshift.s2i.scripts-url",
  "io.s2i.scripts-url",
  "release",
];

/**
 * Every label the build is given, as `name=value`: `ociLabels`, then the
 * values above and Alcove's own, each name once.
 */
export function ubi9Labels(ociLabels) {
  const labels = new Map(
    ociLabels.map((label) => {
      const at = label.indexOf("=");
      if (at < 1) throw new Error(`"${label}" is not name=value`);
      return [label.slice(0, at), label.slice(at + 1)];
    }),
  );
  const oci = (name) => {
    const value = labels.get(`org.opencontainers.image.${name}`);
    if (!value)
      throw new Error(`the labels have no org.opencontainers.image.${name}`);
    return value;
  };
  const own = {
    "org.opencontainers.image.description": DESCRIPTION,
    name: "alcove",
    vendor: "Georgetown University's Massive Data Institute",
    maintainer: "The Alcove maintainers",
    summary: DESCRIPTION,
    description: DESCRIPTION,
    url: oci("source"),
    help: oci("source"),
    version: oci("version"),
    "build-date": oci("created"),
    "vcs-ref": oci("revision"),
    "io.k8s.description": DESCRIPTION,
    "io.k8s.display-name": "Alcove",
    "io.openshift.expose-services": "3000:http",
    "io.openshift.tags": "alcove",
  };
  for (const [name, value] of Object.entries(own)) labels.set(name, value);
  for (const name of EMPTY_LABELS) labels.set(name, "");
  return [...labels].map(([name, value]) => `${name}=${value}`);
}

/** What is wrong with `built`'s labels, given the labels of its base. */
export function labelProblems(base, built) {
  return Object.entries(base).flatMap(([name, value]) => {
    const kept = built[name] === value;
    if (KEPT_LABELS.includes(name))
      return kept ? [] : [`${name} is not the base image's "${value}"`];
    return kept && value !== ""
      ? [`${name} still has the base image's "${value}"`]
      : [];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const given = (process.env.OCI_LABELS ?? "").split("\n").filter(Boolean);
  for (const label of ubi9Labels(given)) console.log(label);
}
