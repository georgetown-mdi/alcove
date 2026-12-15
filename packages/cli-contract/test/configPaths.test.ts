import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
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
  settledPath,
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

  it("keeps each .. as written, joined to the working directory as text", () => {
    expect(configFileFolder("../exchange/alcove.yaml", workingDirectory)).toBe(
      `${workingDirectory}/../exchange`,
    );
    expect(
      configFileFolder(
        `${workingDirectory}/../exchange/alcove.yaml`,
        workingDirectory,
      ),
    ).toBe(`${workingDirectory}/../exchange`);
    mkdirSync(path.join(root, "real", "sub"), { recursive: true });
    symlinkSync(path.join(root, "real", "sub"), path.join(root, "link"));
    expect(
      configFileFolder(`${root}/link/../alcove.yaml`, workingDirectory),
    ).toBe(`${root}/link/..`);
    expect(configFileFolder("../link/../alcove.yaml", folder)).toBe(
      `${folder}/../link/..`,
    );
  });
});

describe("resolveWrittenPath", () => {
  it("resolves a relative path against the folder and leaves absolute and ~ paths", () => {
    expect(resolveWrittenPath(folder, "secrets/pw")).toBe(
      path.join(folder, "secrets", "pw"),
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
    expect(resolveWrittenPath(folder, "~/link/../pw")).toBe(
      `${homedir()}${path.sep}link/../pw`,
    );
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
    mkdirSync(path.join(folder, "secrets"));
    expect(
      pathToWrite(folder, "../exchange/secrets/pw", workingDirectory),
    ).toBe(path.join("secrets", "pw"));
    expect(pathToWrite(folder, "exchange/secrets/pw", root)).toBe(
      path.join("secrets", "pw"),
    );
    expect(pathToWrite(folder, "secrets/pw", workingDirectory)).toBe(
      path.join(workingDirectory, "secrets", "pw"),
    );
  });

  it("writes a path given with .. as one without, naming the same file", () => {
    const real = realpathSync.native(root);
    mkdirSync(path.join(root, "d", "sub"), { recursive: true });
    mkdirSync(path.join(folder, "secrets"));
    mkdirSync(path.join(root, "shared"));
    writeFileSync(path.join(root, "d", "id.json"), "linked");
    writeFileSync(path.join(folder, "secrets", "pw"), "inside");
    writeFileSync(path.join(root, "shared", "pw"), "outside");
    symlinkSync(
      path.join(root, "d", "sub"),
      path.join(workingDirectory, "link"),
    );
    symlinkSync(path.join(folder, "secrets"), path.join(root, "to-secrets"));
    const cases: Array<[string, string]> = [
      ["../exchange/secrets/pw", path.join("secrets", "pw")],
      ["../to-secrets/../secrets/pw", path.join("secrets", "pw")],
      ["../shared/pw", path.join(real, "shared", "pw")],
      ["link/../id.json", path.join(real, "d", "id.json")],
      ["../exchange/./secrets/../secrets/pw", path.join("secrets", "pw")],
    ];
    for (const [given, expected] of cases) {
      const written = pathToWrite(folder, given, workingDirectory);
      expect(written).toBe(expected);
      expect(written.split(path.sep)).not.toContain("..");
      expect(
        namesSameFile(
          resolveWrittenPath(folder, written),
          `${workingDirectory}/${given}`,
        ),
      ).toBe(true);
    }
  });

  it("writes a path given with .. relative where the folders are one", () => {
    mkdirSync(path.join(folder, "a"));
    writeFileSync(path.join(folder, "pw"), "x");
    expect(pathToWrite(folder, "a/../pw", folder)).toBe("pw");
  });

  it("settles a folder named with .. by the system", () => {
    mkdirSync(path.join(folder, "secrets"));
    expect(
      pathToWrite(
        `${workingDirectory}/../exchange`,
        "../exchange/secrets/pw",
        workingDirectory,
      ),
    ).toBe(path.join("secrets", "pw"));
  });

  it("writes the joined text where the system cannot settle the path", () => {
    expect(pathToWrite(folder, "gone/../pw", workingDirectory)).toBe(
      `${workingDirectory}/gone/../pw`,
    );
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

  it("compares the paths as written where a folder is not there", () => {
    expect(
      namesSameFile(path.join(root, "gone", "x"), path.join(root, "gone", "x")),
    ).toBe(true);
    expect(namesSameFile(`${root}/gone/../x`, path.join(root, "x"))).toBe(
      false,
    );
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

describe("a relative path through a linked folder and a .. segment", () => {
  /** `link` in `folder` and in `workingDirectory` both lead to `folder/sub`. */
  function linkBoth(): void {
    mkdirSync(path.join(folder, "sub"));
    symlinkSync(path.join(folder, "sub"), path.join(folder, "link"));
    symlinkSync(path.join(folder, "sub"), path.join(workingDirectory, "link"));
  }

  it("is joined to the folder as written, for the system to resolve", () => {
    linkBoth();
    expect(resolveWrittenPath(folder, "link/../x")).toBe(`${folder}/link/../x`);
    expect(resolveWrittenPath(`${folder}/`, "link/../x")).toBe(
      `${folder}/link/../x`,
    );
  });

  it("reads the file the system opens, with no refusal from the folder itself", () => {
    mkdirSync(path.join(root, "d", "sub"), { recursive: true });
    writeFileSync(path.join(root, "d", "x"), "system");
    writeFileSync(path.join(folder, "x"), "text");
    symlinkSync(path.join(root, "d", "sub"), path.join(folder, "link"));
    expect(
      workingDirectoryConflict(folder, "link/../x", folder),
    ).toBeUndefined();
    expect(readFileSync(resolveWrittenPath(folder, "link/../x"), "utf8")).toBe(
      "system",
    );
  });

  it("is no conflict where both folders reach one file through links to one folder", () => {
    linkBoth();
    writeFileSync(path.join(folder, "x"), "x");
    expect(
      workingDirectoryConflict(folder, "link/../x", workingDirectory),
    ).toBeUndefined();
  });

  it("names the file the system opens in a conflict", () => {
    mkdirSync(path.join(root, "d", "sub"), { recursive: true });
    writeFileSync(path.join(root, "d", "x"), "system");
    symlinkSync(
      path.join(root, "d", "sub"),
      path.join(workingDirectory, "link"),
    );
    mkdirSync(path.join(folder, "sub"));
    symlinkSync(path.join(folder, "sub"), path.join(folder, "link"));
    writeFileSync(path.join(folder, "x"), "folder");
    expect(
      workingDirectoryConflict(folder, "link/../x", workingDirectory),
    ).toEqual({
      inFolder: `${folder}/link/../x`,
      inWorkingDirectory: `${workingDirectory}/link/../x`,
    });
  });

  it("judges two files by the file where one is not there", () => {
    mkdirSync(path.join(root, "e", "sub"), { recursive: true });
    symlinkSync(
      path.join(root, "e", "sub"),
      path.join(workingDirectory, "link"),
    );
    writeFileSync(path.join(root, "e", "tok"), "t");
    const viaLink = `${workingDirectory}/link/../tok`;
    expect(namesSameFile(viaLink, path.join(root, "e", "tok"))).toBe(true);
    expect(namesSameFile(viaLink, path.join(workingDirectory, "tok"))).toBe(
      false,
    );
    expect(
      namesSameFile(
        `${workingDirectory}/link/../gone`,
        path.join(root, "e", "gone"),
      ),
    ).toBe(true);
    expect(
      namesSameFile(
        `${workingDirectory}/link/../gone`,
        path.join(workingDirectory, "gone"),
      ),
    ).toBe(false);
  });

  it("is written as the file the system opens, reading the same file from the folder", () => {
    mkdirSync(path.join(root, "d", "sub"), { recursive: true });
    writeFileSync(path.join(root, "d", "id.json"), "system");
    symlinkSync(
      path.join(root, "d", "sub"),
      path.join(workingDirectory, "link"),
    );
    const written = pathToWrite(folder, "link/../id.json", workingDirectory);
    expect(written).toBe(path.join(realpathSync.native(root), "d", "id.json"));
    expect(readFileSync(resolveWrittenPath(folder, written), "utf8")).toBe(
      "system",
    );
  });

  it("is written relative from a folder that is itself reached through a ..", () => {
    mkdirSync(path.join(folder, "secrets"));
    expect(
      pathToWrite(
        `${workingDirectory}/../exchange`,
        "exchange/secrets/pw",
        root,
      ),
    ).toBe(path.join("secrets", "pw"));
  });

  it("takes the folder of a configuration file named through a link and a ..", () => {
    mkdirSync(path.join(root, "d", "sub"), { recursive: true });
    writeFileSync(path.join(root, "d", "alcove.yaml"), "x");
    symlinkSync(
      path.join(root, "d", "sub"),
      path.join(workingDirectory, "link"),
    );
    const configFolder = configFileFolder(
      "link/../alcove.yaml",
      workingDirectory,
    );
    expect(configFolder).toBe(`${workingDirectory}/link/..`);
    expect(realpathSync.native(configFolder)).toBe(
      realpathSync.native(path.join(root, "d")),
    );
    expect(configFileFolder(`${workingDirectory}/link/../alcove.yaml`)).toBe(
      configFolder,
    );
  });

  it("settles a .. by the system, and a path without one as text", () => {
    mkdirSync(path.join(root, "d", "sub"), { recursive: true });
    symlinkSync(path.join(root, "d", "sub"), path.join(folder, "link"));
    expect(settledPath(`${folder}/link/../x`)).toBe(
      realpathSync.native(path.join(root, "d")) + "/x",
    );
    expect(settledPath(`${folder}/./a//b`)).toBe(`${folder}/a/b`);
    expect(settledPath(`${folder}/gone/../x`)).toBe(`${folder}/gone/../x`);
  });
});

describe("a relative path with a .. segment", () => {
  /** What the system gives for `filePath`: its bytes, or the error code. */
  function systemRead(filePath: string): string {
    try {
      return readFileSync(filePath, "utf8");
    } catch (error) {
      return (error as NodeJS.ErrnoException).code ?? "unknown";
    }
  }

  /** Expect `written` to resolve to the joined text and read as the system does. */
  function expectJoinedAndRead(written: string, expected: string): void {
    const resolved = resolveWrittenPath(folder, written);
    expect(resolved).toBe(`${folder}/${written}`);
    expect(systemRead(resolved)).toBe(expected);
  }

  it("reads through a link before a ..", () => {
    mkdirSync(path.join(root, "d", "sub"), { recursive: true });
    writeFileSync(path.join(root, "d", "x"), "system");
    writeFileSync(path.join(folder, "x"), "text");
    symlinkSync(path.join(root, "d", "sub"), path.join(folder, "link"));
    expectJoinedAndRead("link/../x", "system");
  });

  it("reads through a link two segments before a ..", () => {
    mkdirSync(path.join(root, "d", "e", "real"), { recursive: true });
    writeFileSync(path.join(root, "d", "x"), "system");
    writeFileSync(path.join(folder, "x"), "text");
    symlinkSync(path.join(root, "d", "e"), path.join(folder, "link"));
    expectJoinedAndRead("link/real/../../x", "system");
  });

  it("gives the system's error for a missing folder before a ..", () => {
    writeFileSync(path.join(folder, "x"), "text");
    expectJoinedAndRead("gone/../x", "ENOENT");
  });

  it("gives the system's error for a regular file before a ..", () => {
    writeFileSync(path.join(folder, "x"), "text");
    writeFileSync(path.join(folder, "plain"), "plain");
    expectJoinedAndRead("plain/../x", "ENOTDIR");
  });

  it("reads ../shared/pw from a plain folder", () => {
    mkdirSync(path.join(root, "shared"));
    writeFileSync(path.join(root, "shared", "pw"), "shared");
    expectJoinedAndRead("../shared/pw", "shared");
  });
});
