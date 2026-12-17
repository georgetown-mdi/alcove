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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  besideFile,
  configFileFolder,
  isFolderRelative,
  namesSameFile,
  pathToSave,
  pathToWrite,
  resolveWrittenPath,
  settledPath,
  unusablePathForm,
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

describe("besideFile", () => {
  it("joins the name to the file's folder as text, a .. kept", () => {
    expect(besideFile("a/link/../alcove.yaml", "x")).toBe(
      `a/link/..${path.sep}x`,
    );
    expect(besideFile("/abs/alcove.yaml", "x")).toBe(`/abs${path.sep}x`);
    expect(besideFile("/alcove.yaml", "x")).toBe("/x");
    expect(besideFile("alcove.yaml", "x")).toBe("x");
  });
});

describe("pathToWrite", () => {
  it("keeps an absolute or ~ path outside the folder as given, a .. included", () => {
    expect(pathToWrite(folder, "/abs/pw", workingDirectory)).toBe("/abs/pw");
    expect(pathToWrite(folder, "/abs/../pw", workingDirectory)).toBe(
      "/abs/../pw",
    );
    expect(pathToWrite(folder, "~/pw", workingDirectory)).toBe("~/pw");
    expect(pathToWrite(folder, "~/a/../pw", workingDirectory)).toBe(
      "~/a/../pw",
    );
  });

  it("keeps a relative path as given where the working directory is the folder", () => {
    expect(pathToWrite(folder, "./secrets/pw", folder)).toBe("./secrets/pw");
    mkdirSync(path.join(folder, "a"));
    expect(pathToWrite(folder, "a/../pw", folder)).toBe("a/../pw");
  });

  it("judges the working directory to be the folder by the file, not the text", () => {
    symlinkSync(folder, path.join(root, "alias"));
    expect(pathToWrite(folder, "secrets/pw", path.join(root, "alias"))).toBe(
      "secrets/pw",
    );
    expect(pathToWrite(`${workingDirectory}/../exchange`, "pw", folder)).toBe(
      "pw",
    );
  });

  it("writes ../current/pw typed in the folder as the joined text, current a link outside it", () => {
    mkdirSync(path.join(root, "releases", "v3"), { recursive: true });
    writeFileSync(path.join(root, "releases", "v3", "pw"), "v3");
    symlinkSync(path.join(root, "releases", "v3"), path.join(root, "current"));
    const written = pathToWrite(folder, "../current/pw", folder);
    expect(written).toBe(`${folder}/../current/pw`);
    expect(readFileSync(resolveWrittenPath(folder, written), "utf8")).toBe(
      "v3",
    );
  });

  it("writes a path inside the folder relative to it, and any other absolute", () => {
    expect(pathToWrite(folder, "exchange/secrets/pw", root)).toBe(
      path.join("secrets", "pw"),
    );
    expect(pathToWrite(folder, "secrets/pw", workingDirectory)).toBe(
      path.join(workingDirectory, "secrets", "pw"),
    );
  });

  it("writes a path typed with .. in another folder as the joined text, nothing resolved", () => {
    mkdirSync(path.join(root, "d", "sub"), { recursive: true });
    mkdirSync(path.join(folder, "secrets"));
    writeFileSync(path.join(root, "d", "id.json"), "linked");
    writeFileSync(path.join(folder, "secrets", "pw"), "inside");
    symlinkSync(
      path.join(root, "d", "sub"),
      path.join(workingDirectory, "link"),
    );
    for (const given of ["link/../id.json", "gone/../pw"]) {
      const written = pathToWrite(folder, given, workingDirectory);
      expect(written).toBe(`${workingDirectory}/${given}`);
      expect(
        namesSameFile(
          resolveWrittenPath(folder, written),
          `${workingDirectory}/${given}`,
        ),
      ).toBe(true);
    }
    expect(
      pathToWrite(folder, "../exchange/secrets/pw", workingDirectory),
    ).toBe("secrets/pw");
    expect(
      readFileSync(
        resolveWrittenPath(
          folder,
          pathToWrite(folder, "link/../id.json", workingDirectory),
        ),
        "utf8",
      ),
    ).toBe("linked");
  });

  it("writes a path relative to the folder where the folder is named with ..", () => {
    expect(
      pathToWrite(`${workingDirectory}/../exchange`, "exchange/pw", root),
    ).toBe("pw");
  });

  it("says a path is saved outside the folder because its file is, and no other", () => {
    mkdirSync(path.join(workingDirectory, "sub"));
    expect(pathToSave(folder, "secrets/pw", workingDirectory)).toEqual({
      written: path.join(workingDirectory, "secrets", "pw"),
      outsideFolder: true,
      climbsAboveFolder: false,
    });
    expect(pathToSave(folder, "../exchange/pw", workingDirectory)).toEqual({
      written: "pw",
      outsideFolder: false,
      climbsAboveFolder: false,
    });
    expect(pathToSave(folder, "exchange/pw", root)).toEqual({
      written: "pw",
      outsideFolder: false,
      climbsAboveFolder: false,
    });
    expect(pathToSave(folder, "../elsewhere/pw", folder)).toEqual({
      written: `${folder}/../elsewhere/pw`,
      outsideFolder: true,
      climbsAboveFolder: false,
    });
    expect(pathToSave(folder, "/abs/pw", workingDirectory)).toEqual({
      written: "/abs/pw",
      outsideFolder: true,
      climbsAboveFolder: false,
    });
    expect(pathToSave(folder, "~/pw", workingDirectory)).toEqual({
      written: "~/pw",
      outsideFolder: true,
      climbsAboveFolder: false,
    });
  });

  describe("inside or outside by where the file is, the operator's words kept", () => {
    let cfg: string;
    let other: string;

    beforeEach(() => {
      cfg = path.join(root, "cfg");
      other = path.join(root, "other");
      mkdirSync(other);
      mkdirSync(path.join(cfg, "sub"), { recursive: true });
      writeFileSync(path.join(cfg, "sub", "id.json"), "x");
      writeFileSync(path.join(root, "elsewhere", "id.json"), "elsewhere");
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("(1) saves sub/id.json for a folder text and a path holding ..", () => {
      expect(
        pathToSave(
          `${root}/other/../cfg`,
          `${root}/other/../cfg/sub/id.json`,
          root,
        ),
      ).toEqual({
        written: "sub/id.json",
        outsideFolder: false,
        climbsAboveFolder: false,
      });
      expect(
        pathToSave(
          `${root}/other/../cfg`,
          "../cfg/sub/id.json",
          `${root}/other`,
        ),
      ).toEqual({
        written: "sub/id.json",
        outsideFolder: false,
        climbsAboveFolder: false,
      });
    });

    it("(2) keeps the joined text, absolute, where a link before .. leads elsewhere", () => {
      mkdirSync(path.join(root, "deep", "inner"), { recursive: true });
      mkdirSync(path.join(root, "deep", "cfg", "sub"), { recursive: true });
      writeFileSync(path.join(root, "deep", "cfg", "sub", "id.json"), "other");
      symlinkSync(path.join(root, "deep", "inner"), path.join(root, "lnk"));
      const saved = pathToSave(
        path.join(root, "cfg"),
        "../cfg/sub/id.json",
        path.join(root, "lnk"),
      );
      expect(saved).toEqual({
        written: `${root}/lnk/../cfg/sub/id.json`,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
      expect(readFileSync(saved.written, "utf8")).toBe("other");
    });

    it("(3) saves sub/id.json for an absolute path inside a folder text holding ..", () => {
      expect(
        pathToSave(
          `${root}/other/../cfg`,
          path.join(root, "cfg", "sub", "id.json"),
          root,
        ),
      ).toEqual({
        written: "sub/id.json",
        outsideFolder: false,
        climbsAboveFolder: false,
      });
    });

    it("(4) saves a file not there yet by its ancestors", () => {
      expect(
        pathToSave(
          `${root}/other/../cfg`,
          path.join(root, "cfg", "sub", "new.key"),
          root,
        ),
      ).toEqual({
        written: "sub/new.key",
        outsideFolder: false,
        climbsAboveFolder: false,
      });
    });

    it("(5) keeps the link name typed for a path through a link inside the folder", () => {
      symlinkSync(
        path.join(root, "cfg", "sub"),
        path.join(root, "cfg", "sublink"),
      );
      expect(
        pathToSave(
          path.join(root, "cfg"),
          path.join(root, "cfg", "sublink", "id.json"),
          root,
        ),
      ).toEqual({
        written: "sublink/id.json",
        outsideFolder: false,
        climbsAboveFolder: false,
      });
    });

    it("(6) writes a file outside the folder as it names it, and says so", () => {
      expect(pathToSave(cfg, "../elsewhere/id.json", other)).toEqual({
        written: `${other}/../elsewhere/id.json`,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
      const absolute = path.join(root, "elsewhere", "id.json");
      expect(pathToSave(cfg, absolute, other)).toEqual({
        written: absolute,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
      vi.stubEnv("HOME", root);
      expect(pathToSave(cfg, "~/elsewhere/id.json", other)).toEqual({
        written: "~/elsewhere/id.json",
        outsideFolder: true,
        climbsAboveFolder: false,
      });
      expect(pathToSave(`${root}/other/../cfg`, "elsewhere/x", root)).toEqual({
        written: path.join(root, "elsewhere", "x"),
        outsideFolder: true,
        climbsAboveFolder: false,
      });
    });

    it("(7) does not save a path that climbs out of the folder below it as inside", () => {
      expect(pathToSave(cfg, "cfg/sub/../../other/x", root)).toEqual({
        written: `${root}/cfg/sub/../../other/x`,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
      expect(pathToSave(cfg, `${root}/cfg/sub/../../other/x`, root)).toEqual({
        written: `${root}/cfg/sub/../../other/x`,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
    });

    it("(8) keeps a .. below the folder for a file inside it", () => {
      mkdirSync(path.join(cfg, "a", "b"), { recursive: true });
      writeFileSync(path.join(cfg, "a", "c"), "c");
      const fromOther = pathToSave(cfg, "../cfg/a/b/../c", other);
      expect(fromOther).toEqual({
        written: "a/b/../c",
        outsideFolder: false,
        climbsAboveFolder: false,
      });
      expect(
        readFileSync(resolveWrittenPath(cfg, fromOther.written), "utf8"),
      ).toBe("c");
      expect(pathToSave(cfg, `${root}/cfg/a/b/../c`, root)).toEqual({
        written: "a/b/../c",
        outsideFolder: false,
        climbsAboveFolder: false,
      });
    });

    it("(9) treats a path through a link in the folder that leads out of it as outside", () => {
      symlinkSync(path.join(root, "elsewhere"), path.join(cfg, "out"));
      expect(pathToSave(cfg, "../cfg/out/id.json", other)).toEqual({
        written: `${other}/../cfg/out/id.json`,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
      const absolute = path.join(cfg, "out", "id.json");
      expect(pathToSave(cfg, absolute, other)).toEqual({
        written: absolute,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
    });

    it("(10) treats a link in the folder to a file outside it as outside", () => {
      symlinkSync(
        path.join(root, "elsewhere", "id.json"),
        path.join(cfg, "lnk.json"),
      );
      const absolute = path.join(cfg, "lnk.json");
      expect(pathToSave(cfg, absolute, other)).toEqual({
        written: absolute,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
      expect(pathToSave(cfg, "lnk.json", cfg)).toEqual({
        written: absolute,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
    });

    it("(11) writes ../elsewhere/id.json typed in the folder as the joined text, and says so", () => {
      expect(pathToSave(cfg, "../elsewhere/id.json", cfg)).toEqual({
        written: `${cfg}/../elsewhere/id.json`,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
    });

    it("(12) keeps a path with .. typed in the folder as typed, its file inside", () => {
      mkdirSync(path.join(cfg, "a"));
      writeFileSync(path.join(cfg, "a", "c"), "c");
      expect(pathToSave(cfg, "sub/../a/c", cfg)).toEqual({
        written: "sub/../a/c",
        outsideFolder: false,
        climbsAboveFolder: false,
      });
    });

    it("(13) writes a path typed in the folder through a link leading out as the joined text", () => {
      symlinkSync(path.join(root, "elsewhere"), path.join(cfg, "out"));
      expect(pathToSave(cfg, "out/id.json", cfg)).toEqual({
        written: path.join(cfg, "out", "id.json"),
        outsideFolder: true,
        climbsAboveFolder: false,
      });
    });

    it("(14) keeps a path typed in the folder as typed", () => {
      expect(pathToSave(cfg, "sub/id.json", cfg)).toEqual({
        written: "sub/id.json",
        outsideFolder: false,
        climbsAboveFolder: false,
      });
    });

    it("(15) saves a path reaching the folder only through a link outside it by where the file is", () => {
      symlinkSync(path.join(cfg, "sub"), path.join(root, "elsewhere", "tocfg"));
      const saved = pathToSave(
        cfg,
        path.join(root, "elsewhere", "tocfg", "id.json"),
        other,
      );
      expect(saved).toEqual({
        written: "sub/id.json",
        outsideFolder: false,
        climbsAboveFolder: false,
      });
      expect(readFileSync(resolveWrittenPath(cfg, saved.written), "utf8")).toBe(
        "x",
      );
    });

    it("(16) treats a path the system cannot open, a .. after a missing folder, as outside", () => {
      expect(pathToSave(cfg, "../cfg/missing/../x", other)).toEqual({
        written: `${other}/../cfg/missing/../x`,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
    });

    it("(17) treats a link in the folder to a file outside it not created yet as outside", () => {
      symlinkSync(
        path.join(root, "elsewhere", "newid.json"),
        path.join(cfg, "dang"),
      );
      expect(pathToSave(cfg, "../cfg/dang", other)).toEqual({
        written: `${other}/../cfg/dang`,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
      const absolute = path.join(cfg, "dang");
      expect(pathToSave(cfg, absolute, other)).toEqual({
        written: absolute,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
    });

    it("(18) saves a link in the folder to a file inside it not created yet as the link's name", () => {
      symlinkSync(path.join(cfg, "sub", "newid.json"), path.join(cfg, "dang"));
      expect(pathToSave(cfg, "../cfg/dang", other)).toEqual({
        written: "dang",
        outsideFolder: false,
        climbsAboveFolder: false,
      });
      symlinkSync("sub/later.json", path.join(cfg, "rel"));
      expect(pathToSave(cfg, "../cfg/rel", other)).toEqual({
        written: "rel",
        outsideFolder: false,
        climbsAboveFolder: false,
      });
    });

    it("(19) treats a link whose relative target climbs out with .. as outside", () => {
      symlinkSync("../elsewhere/newid.json", path.join(cfg, "up"));
      expect(pathToSave(cfg, "../cfg/up", other)).toEqual({
        written: `${other}/../cfg/up`,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
    });

    it("(20) treats a link loop, and a chain of links past the bound, as outside", () => {
      symlinkSync("two", path.join(cfg, "one"));
      symlinkSync("one", path.join(cfg, "two"));
      expect(pathToSave(cfg, "../cfg/one", other).outsideFolder).toBe(true);

      symlinkSync("missing.json", path.join(cfg, "hop0"));
      for (let hop = 1; hop <= 45; hop += 1)
        symlinkSync(`hop${hop - 1}`, path.join(cfg, `hop${hop}`));
      expect(pathToSave(cfg, "../cfg/hop5", other).outsideFolder).toBe(false);
      expect(pathToSave(cfg, "../cfg/hop45", other).outsideFolder).toBe(true);
    });

    it("(21) keeps a path typed in the folder that climbs out and back in by its name, and says so", () => {
      expect(pathToSave(cfg, "../cfg/sub/id.json", cfg)).toEqual({
        written: "../cfg/sub/id.json",
        outsideFolder: false,
        climbsAboveFolder: true,
      });
      expect(pathToSave(cfg, "sub/../../cfg/x", cfg)).toEqual({
        written: "sub/../../cfg/x",
        outsideFolder: false,
        climbsAboveFolder: true,
      });
    });

    it("(22) does not say a path climbs where it stays in the folder or is outside it", () => {
      for (const given of ["x", "sub/x", "./sub/id.json", "sub/../x"])
        expect(pathToSave(cfg, given, cfg)).toEqual({
          written: given,
          outsideFolder: false,
          climbsAboveFolder: false,
        });
      expect(pathToSave(cfg, "../elsewhere/id.json", cfg)).toEqual({
        written: `${cfg}/../elsewhere/id.json`,
        outsideFolder: true,
        climbsAboveFolder: false,
      });
    });
  });

  it("writes a path for a folder that is not there yet by the same rules", () => {
    const fresh = path.join(root, "fresh");
    expect(pathToWrite(fresh, "fresh/secrets/pw", root)).toBe(
      path.join("secrets", "pw"),
    );
    expect(pathToWrite(fresh, "pw", workingDirectory)).toBe(
      path.join(workingDirectory, "pw"),
    );
    expect(pathToWrite(fresh, "../fresh/pw", workingDirectory)).toBe("pw");
  });

  describe.skipIf(process.platform === "win32")(
    "a file inside the folder whose name reads as a drive form",
    () => {
      let cfg: string;

      beforeEach(() => {
        cfg = path.join(root, "cfg");
        mkdirSync(cfg);
        writeFileSync(path.join(cfg, "C:id.json"), "x");
      });

      it("is written ./C:id.json from outside the folder, however it is spelled", () => {
        for (const given of [
          "cfg/C:id.json",
          "./cfg/C:id.json",
          `${cfg}/C:id.json`,
        ])
          expect(pathToSave(cfg, given, root)).toEqual({
            written: "./C:id.json",
            outsideFolder: false,
            climbsAboveFolder: false,
          });
      });

      it("is written ./C:sub/id.json only where its first name reads as a drive form", () => {
        mkdirSync(path.join(cfg, "C:sub"));
        expect(pathToSave(cfg, "cfg/C:sub/id.json", root).written).toBe(
          "./C:sub/id.json",
        );
        expect(pathToSave(cfg, "cfg/sub/C:id.json", root).written).toBe(
          "sub/C:id.json",
        );
      });

      it("keeps a usable path as given where the command ran in the folder", () => {
        expect(pathToSave(cfg, "./C:id.json", cfg).written).toBe("./C:id.json");
        expect(pathToSave(cfg, "sub/C:id.json", cfg).written).toBe(
          "sub/C:id.json",
        );
      });

      it("writes ./ in front of a drive form typed where the command ran in the folder", () => {
        for (const [given, written] of [
          ["C:id.json", "./C:id.json"],
          ["C:x", "./C:x"],
          ["C:sub/id.json", "./C:sub/id.json"],
        ])
          expect(pathToSave(cfg, given, cfg)).toEqual({
            written,
            outsideFolder: false,
            climbsAboveFolder: false,
          });
      });

      it("keeps a drive path typed where the command ran in the folder as given, for the caller to refuse", () => {
        for (const given of ["C:\\data\\id.json", "C:/data/id.json"])
          expect(pathToSave(cfg, given, cfg).written).toBe(given);
      });

      it("reads a drive form typed in the folder back as the file it names", () => {
        const { written } = pathToSave(cfg, "C:id.json", cfg);
        expect(resolveWrittenPath(cfg, written)).toBe(
          path.join(cfg, "C:id.json"),
        );
        expect(unusablePathForm(written)).toBeUndefined();
      });
    },
  );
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
