import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  configFileFolder,
  isFolderRelative,
  namesSameFile,
  pathToWrite,
  resolveWrittenPath,
  workingDirectoryConflict,
} from "../src/configPaths.js";

let root: string;
let folder: string;
let workingDirectory: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "config-paths-"));
  folder = path.join(root, "exchange");
  workingDirectory = path.join(root, "elsewhere");
  mkdirSync(folder);
  mkdirSync(workingDirectory);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("configFileFolder", () => {
  it("is the folder holding the file, a relative name taken from the working directory", () => {
    expect(configFileFolder("sub/alcove.yaml", workingDirectory)).toBe(
      path.join(workingDirectory, "sub"),
    );
    expect(configFileFolder(path.join(folder, "alcove.yaml"))).toBe(folder);
    expect(configFileFolder("alcove.yaml", workingDirectory)).toBe(
      workingDirectory,
    );
  });
});

describe("resolveWrittenPath", () => {
  it("resolves a relative path against the folder and leaves absolute and ~ paths", () => {
    expect(resolveWrittenPath(folder, "secrets/pw")).toBe(
      path.join(folder, "secrets", "pw"),
    );
    expect(resolveWrittenPath(folder, "../shared/pw")).toBe(
      path.join(root, "shared", "pw"),
    );
    expect(resolveWrittenPath(folder, "/etc/alcove/pw")).toBe(
      path.resolve("/etc/alcove/pw"),
    );
    expect(resolveWrittenPath(folder, "~/pw")).toBe(path.join(homedir(), "pw"));
  });

  it("returns an absolute path as written, a .. after a link not collapsed", () => {
    mkdirSync(path.join(root, "real", "sub"), { recursive: true });
    symlinkSync(path.join(root, "real", "sub"), path.join(root, "link"));
    const written = `${root}/link/../pw`;
    expect(resolveWrittenPath(folder, written)).toBe(written);
    writeFileSync(path.join(root, "real", "pw"), "x");
    expect(
      namesSameFile(
        resolveWrittenPath(folder, written),
        path.join(root, "real", "pw"),
      ),
    ).toBe(true);
  });

  it("returns a ~ path as the home directory's expansion of it", () => {
    expect(resolveWrittenPath(folder, "~/pw")).toBe(path.join(homedir(), "pw"));
    expect(resolveWrittenPath(folder, "~")).toBe(homedir());
  });

  it("names only relative paths folder-relative", () => {
    expect(isFolderRelative("secrets/pw")).toBe(true);
    expect(isFolderRelative("./pw")).toBe(true);
    expect(isFolderRelative("/pw")).toBe(false);
    expect(isFolderRelative("~/pw")).toBe(false);
  });
});

describe("pathToWrite", () => {
  it("keeps a path as given where the folders are one or the path is not relative", () => {
    expect(pathToWrite(folder, "./secrets/pw", folder)).toBe("./secrets/pw");
    expect(pathToWrite(folder, "/abs/pw", workingDirectory)).toBe("/abs/pw");
    expect(pathToWrite(folder, "~/pw", workingDirectory)).toBe("~/pw");
  });

  it("rebases a path inside the folder and makes any other absolute", () => {
    expect(
      pathToWrite(folder, "../exchange/secrets/pw", workingDirectory),
    ).toBe(path.join("secrets", "pw"));
    expect(pathToWrite(folder, "secrets/pw", workingDirectory)).toBe(
      path.join(workingDirectory, "secrets", "pw"),
    );
  });

  it("names the same file read back through resolveWrittenPath", () => {
    for (const given of ["pw", "../exchange/pw", "a/../pw", "../x/pw"]) {
      const written = pathToWrite(folder, given, workingDirectory);
      expect(resolveWrittenPath(folder, written)).toBe(
        path.resolve(workingDirectory, given),
      );
    }
  });
});

describe("namesSameFile", () => {
  it("is true for one file through a linked folder and false for two", () => {
    mkdirSync(path.join(root, "real"));
    writeFileSync(path.join(root, "real", "pw"), "x");
    writeFileSync(path.join(root, "real", "other"), "x");
    symlinkSync(path.join(root, "real"), path.join(root, "link"));
    expect(
      namesSameFile(
        path.join(root, "real", "pw"),
        path.join(root, "link", "pw"),
      ),
    ).toBe(true);
    expect(
      namesSameFile(
        path.join(root, "real", "pw"),
        path.join(root, "link", "other"),
      ),
    ).toBe(false);
  });

  it("compares the resolved paths where a file is not there", () => {
    expect(namesSameFile("a/../x", "x")).toBe(true);
    expect(namesSameFile(path.join(root, "x"), path.join(root, "y"))).toBe(
      false,
    );
  });
});

describe("workingDirectoryConflict", () => {
  it("is undefined where the folders are one or nothing is at the working-directory path", () => {
    writeFileSync(path.join(folder, "pw"), "x");
    expect(workingDirectoryConflict(folder, "pw", folder)).toBeUndefined();
    expect(
      workingDirectoryConflict(folder, "pw", workingDirectory),
    ).toBeUndefined();
  });

  it("is undefined for an absolute or ~ path", () => {
    writeFileSync(path.join(workingDirectory, "pw"), "x");
    expect(
      workingDirectoryConflict(
        folder,
        path.join(workingDirectory, "pw"),
        workingDirectory,
      ),
    ).toBeUndefined();
    expect(
      workingDirectoryConflict(folder, "~/pw", workingDirectory),
    ).toBeUndefined();
  });

  it("names both paths where only the working directory holds the file", () => {
    writeFileSync(path.join(workingDirectory, "pw"), "x");
    expect(workingDirectoryConflict(folder, "pw", workingDirectory)).toEqual({
      inFolder: path.join(folder, "pw"),
      inWorkingDirectory: path.join(workingDirectory, "pw"),
    });
  });

  it("names both paths where the two hold different files", () => {
    writeFileSync(path.join(workingDirectory, "pw"), "x");
    writeFileSync(path.join(folder, "pw"), "x");
    expect(
      workingDirectoryConflict(folder, "pw", workingDirectory),
    ).toBeDefined();
  });

  it("is undefined where both paths name one file", () => {
    writeFileSync(path.join(folder, "pw"), "x");
    linkSync(path.join(folder, "pw"), path.join(workingDirectory, "pw"));
    expect(
      workingDirectoryConflict(folder, "pw", workingDirectory),
    ).toBeUndefined();
  });

  it("applies to a folder as to a file", () => {
    mkdirSync(path.join(workingDirectory, "drop"));
    expect(workingDirectoryConflict(folder, "drop", workingDirectory)).toEqual({
      inFolder: path.join(folder, "drop"),
      inWorkingDirectory: path.join(workingDirectory, "drop"),
    });
  });
});
