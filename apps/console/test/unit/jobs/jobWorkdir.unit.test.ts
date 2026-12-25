import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  JOB_FILE_MODE,
  WORKDIR_MODE,
  createOwnerOnlyFile,
  createWorkdir,
  generateJobId,
  isValidJobId,
  jobPathPresent,
  removeWorkdir,
  resolveWorkdir,
  writeJobFile,
} from "@jobs/workdir";

import { FileExistsError } from "@alcove/party-files/fileUtils";
import { tempDataRoot } from "@alcove/testkit/scratchDirs";

const created: Array<string> = [];
afterEach(() => {
  for (const dir of created.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});

describe("isValidJobId", () => {
  test("accepts a generated v4 UUID", () => {
    expect(isValidJobId(generateJobId())).toBe(true);
  });

  test("rejects traversal payloads and non-UUID shapes", () => {
    expect(isValidJobId("../etc")).toBe(false);
    expect(isValidJobId("..")).toBe(false);
    expect(isValidJobId("/etc/passwd")).toBe(false);
    expect(isValidJobId("")).toBe(false);
    expect(isValidJobId("not-a-uuid")).toBe(false);
    expect(isValidJobId("../../../../root/.ssh")).toBe(false);
  });
});

describe("resolveWorkdir keeps the path under the data root", () => {
  test("resolves a valid id inside the root", () => {
    const root = "/srv/jobs";
    const id = generateJobId();
    const resolved = resolveWorkdir(root, id);
    expect(resolved).toBe(path.join(root, id));
  });

  test("rejects a malformed id (no filesystem escape)", () => {
    expect(resolveWorkdir("/srv/jobs", "../../etc")).toBeNull();
    expect(resolveWorkdir("/srv/jobs", "..")).toBeNull();
    expect(resolveWorkdir("/srv/jobs", "/etc/passwd")).toBeNull();
  });
});

describe("createWorkdir and writeJobFile enforce least-privilege modes", () => {
  test("creates the workdir mode 0o700", async () => {
    const root = tempDataRoot("workdir");
    created.push(root);
    const id = generateJobId();
    const { workdir } = await createWorkdir(root, id);
    expect(fs.statSync(workdir).mode & 0o777).toBe(WORKDIR_MODE);
    expect(workdir).toBe(path.join(root, id));
  });

  test("writes a file mode 0o600 with the given content", async () => {
    const root = tempDataRoot("files");
    created.push(root);
    const id = generateJobId();
    const { workdir } = await createWorkdir(root, id);
    const filePath = writeJobFile(workdir, ".alcove.key", "secret");
    expect(fs.statSync(filePath).mode & 0o777).toBe(JOB_FILE_MODE);
    expect(fs.readFileSync(filePath, "utf8")).toBe("secret");
  });

  test("removeWorkdir deletes the tree and is idempotent", async () => {
    const root = tempDataRoot("remove");
    created.push(root);
    const id = generateJobId();
    const { workdir } = await createWorkdir(root, id);
    await removeWorkdir(workdir);
    expect(fs.existsSync(workdir)).toBe(false);
    await expect(removeWorkdir(workdir)).resolves.toBeUndefined();
  });
});

describe.each([
  [
    "createOwnerOnlyFile",
    (directory: string, name: string, content: string) =>
      createOwnerOnlyFile(path.join(directory, name), content),
  ],
  ["writeJobFile", writeJobFile],
])("%s", (label, write) => {
  function directoryFor(purpose: string): string {
    const directory = tempDataRoot(`${label}-${purpose}`);
    created.push(directory);
    fs.mkdirSync(directory);
    return directory;
  }

  test("writes mode 0o600 whatever the umask", () => {
    for (const umask of [0o000, 0o022, 0o277]) {
      const directory = directoryFor("umask");
      const previous = process.umask(umask);
      try {
        write(directory, "secret", "content");
      } finally {
        process.umask(previous);
      }
      const file = path.join(directory, "secret");
      expect(fs.statSync(file).mode & 0o777).toBe(JOB_FILE_MODE);
      expect(fs.readFileSync(file, "utf8")).toBe("content");
    }
  });

  test.each(["there", "absent"])(
    "writes nothing through a link whose target is %s",
    (target) => {
      const directory = directoryFor("link");
      const targetPath = path.join(directoryFor("target"), "file");
      if (target === "there") fs.writeFileSync(targetPath, "original");
      fs.symlinkSync(targetPath, path.join(directory, "secret"));
      try {
        write(directory, "secret", "content");
      } catch (error) {
        expect(error).toBeInstanceOf(FileExistsError);
      }
      if (target === "there")
        expect(fs.readFileSync(targetPath, "utf8")).toBe("original");
      else expect(fs.existsSync(targetPath)).toBe(false);
    },
  );

  test("leaves nothing where the write fails partway", () => {
    const directory = directoryFor("partial");
    const writeFileSync = fs.writeFileSync.bind(fs);
    const spy = vi.spyOn(fs, "writeFileSync").mockImplementationOnce((file) => {
      writeFileSync(file, "con");
      throw new Error("disk full");
    });
    try {
      expect(() => write(directory, "secret", "content")).toThrow("disk full");
    } finally {
      spy.mockRestore();
    }
    expect(fs.readdirSync(directory)).toEqual([]);
  });
});

test("createOwnerOnlyFile refuses a name that is taken, a dangling link included", () => {
  const directory = tempDataRoot("taken");
  created.push(directory);
  fs.mkdirSync(directory);
  const file = path.join(directory, "file");
  const link = path.join(directory, "link");
  fs.writeFileSync(file, "original");
  fs.symlinkSync(path.join(directory, "nothing"), link);
  for (const taken of [file, link])
    expect(() => createOwnerOnlyFile(taken, "content")).toThrow(
      FileExistsError,
    );
  expect(fs.readFileSync(file, "utf8")).toBe("original");
  expect(fs.readdirSync(directory).sort()).toEqual(["file", "link"]);
});

describe("jobPathPresent", () => {
  /** Root searches a mode-`000` directory whatever its permissions, so the
   * unsearchable-parent case cannot be staged as that account and the test below
   * skips rather than passing on a directory it could search after all. */
  const runningAsRoot = process.getuid?.() === 0;

  test.skipIf(runningAsRoot)(
    "reads a file under an unsearchable parent as absent",
    () => {
      // The probe fails open: a path whose parent cannot be searched is treated
      // as nothing being there, which for the signing refusal admits the run. The
      // console cannot see into that mount to find anything there either, and the
      // data root it cannot search fails createWorkdir before a run starts.
      const root = tempDataRoot("present-unsearchable");
      created.push(root);
      const parent = path.join(root, "mount");
      fs.mkdirSync(parent, { recursive: true });
      const filePath = path.join(parent, ".alcove-signing-identity.json");
      fs.writeFileSync(filePath, "{}\n");
      fs.chmodSync(parent, 0o000);
      try {
        expect(jobPathPresent(filePath)).toBe(false);
      } finally {
        fs.chmodSync(parent, 0o700);
      }
    },
  );
});
