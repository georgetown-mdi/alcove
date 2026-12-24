import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";

import { describe, expect, test } from "vitest";

import { jobDirectory, readJobDirectory } from "@jobs/jobEnv";
import { CONSOLE_MOUNT_POINTS } from "@alcove/printed-run-commands/containerMountPoints";

const REPO_ROOT = fileURLToPath(new URL("../../../../..", import.meta.url));

// A fixed mount point counts as mounted wherever a directory is there, so an
// image that created one would turn the optional folder on for every console.
test("neither image names a fixed mount point", () => {
  for (const image of ["Dockerfile", "Dockerfile.fips"]) {
    const text = fs.readFileSync(path.join(REPO_ROOT, image), "utf8");
    for (const mountPoint of Object.values(CONSOLE_MOUNT_POINTS))
      expect(text, `${image} names ${mountPoint}`).not.toContain(mountPoint);
  }
});

describe("readJobDirectory", () => {
  test("an unset or blank variable reads as no directory", () => {
    expect(readJobDirectory({}, "secretsDir")).toBeUndefined();
    expect(
      readJobDirectory({ JOB_SECRETS_DIR: "   " }, "secretsDir"),
    ).toBeUndefined();
  });

  test("the data root and the credential scratch directory are used as configured", () => {
    expect(jobDirectory({ JOB_DATA_ROOT: "  /data/  " }, "dataRoot")).toBe(
      "/data/",
    );
    expect(
      jobDirectory(
        { JOB_SFTP_CREDENTIAL_DIR: "relative" },
        "sftpCredentialDir",
      ),
    ).toBe("relative");
  });

  test("a mount directory is resolved to an absolute path", () => {
    expect(jobDirectory({ JOB_SECRETS_DIR: "relative" }, "secretsDir")).toBe(
      path.resolve("relative"),
    );
    expect(
      jobDirectory(
        { JOB_RENDEZVOUS_OUTBOUND_DIR: "/out/" },
        "rendezvousOutboundDir",
      ),
    ).toBe("/out");
  });

  test("the input and rendezvous directories fall back to the data root, resolved", () => {
    const env = { JOB_DATA_ROOT: "/data/" };
    expect(readJobDirectory(env, "inputDir", nothingMounted)).toEqual({
      path: "/data",
      ownMount: false,
    });
    expect(readJobDirectory(env, "rendezvousDir", nothingMounted)).toEqual({
      path: "/data",
      ownMount: false,
    });
    expect(
      readJobDirectory(
        { ...env, JOB_RENDEZVOUS_DIR: "/shared" },
        "rendezvousDir",
        nothingMounted,
      ),
    ).toEqual({ path: "/shared", ownMount: true });
  });

  test("the secrets and outbound directories have no data-root fallback", () => {
    const env = { JOB_DATA_ROOT: "/data" };
    expect(readJobDirectory(env, "secretsDir")).toBeUndefined();
    expect(
      readJobDirectory(env, "rendezvousOutboundDir", nothingMounted),
    ).toBeUndefined();
    expect(readJobDirectory(env, "sftpCredentialDir")).toBeUndefined();
  });

  test("a folder mounted at a fixed mount point is used where its variable is unset", () => {
    const env = { JOB_DATA_ROOT: "/data" };
    expect(readJobDirectory(env, "inputDir", allMounted)).toEqual({
      path: "/input",
      ownMount: true,
    });
    expect(readJobDirectory(env, "rendezvousDir", allMounted)).toEqual({
      path: "/rendezvous",
      ownMount: true,
    });
    expect(readJobDirectory(env, "rendezvousOutboundDir", allMounted)).toEqual({
      path: "/rendezvous-out",
      ownMount: true,
    });
  });

  test("a variable wins over a folder mounted at the fixed mount point", () => {
    const env = {
      JOB_DATA_ROOT: "/data",
      JOB_INPUT_DIR: "/data/input",
      JOB_RENDEZVOUS_DIR: "/shared-in",
      JOB_RENDEZVOUS_OUTBOUND_DIR: "/shared-out",
    };
    expect(jobDirectory(env, "inputDir", allMounted)).toBe("/data/input");
    expect(jobDirectory(env, "rendezvousDir", allMounted)).toBe("/shared-in");
    expect(jobDirectory(env, "rendezvousOutboundDir", allMounted)).toBe(
      "/shared-out",
    );
  });

  test("the data root, secrets, and credential directories have no mount point", () => {
    expect(readJobDirectory({}, "dataRoot", allMounted)).toBeUndefined();
    expect(readJobDirectory({}, "secretsDir", allMounted)).toBeUndefined();
    expect(
      readJobDirectory({}, "sftpCredentialDir", allMounted),
    ).toBeUndefined();
  });

  test("only the mount point of the directory asked for is checked", () => {
    const checked: Array<string> = [];
    const recordAndMount = (dir: string): boolean => {
      checked.push(dir);
      return dir === "/rendezvous-out";
    };
    const env = { JOB_DATA_ROOT: "/data" };
    expect(jobDirectory(env, "inputDir", recordAndMount)).toBe("/data");
    expect(jobDirectory(env, "rendezvousDir", recordAndMount)).toBe("/data");
    expect(jobDirectory(env, "rendezvousOutboundDir", recordAndMount)).toBe(
      "/rendezvous-out",
    );
    expect(checked).toEqual(["/input", "/rendezvous", "/rendezvous-out"]);
  });
});

const nothingMounted = (): boolean => false;
const allMounted = (): boolean => true;
