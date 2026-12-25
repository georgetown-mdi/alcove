import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { writeConfigInPlace } from "@alcove/party-files/configInPlaceEdit";
import {
  rewriteFileOwnerOnly,
  warnIfHardLinked,
  writeFileInPlace,
} from "@alcove/party-files/fileUtils";
import {
  resolveNamedFile,
  resolveNamedPath,
} from "@alcove/party-files/signingIdentityLocation";

import { configFileWritable } from "../../src/config/persist";
import { keyFileIsMountPoint } from "../../src/keyFilePreflight";
import {
  hasInvitationFolderName,
  invitationFolderHolds,
} from "../../src/invitationEndpoint";
import { classifyKeyPath } from "../../src/keyPathClassification";
import { sharedFolderHolding } from "../../src/resultFile";
import { useOlderRealpathSync } from "../olderRealpath";

// In every test `alias` is a link to `a/b`, so the system reads `alias/..` as
// `a`, and the text reads it as the folder holding `alias`.
describe.skipIf(process.platform === "win32")(
  "a path whose .. follows a link",
  () => {
    let dir: string;
    let linked: string;
    let restoreRealpath: () => void;

    /** `name` in the folder `alias/..` names, written through the link. */
    const through = (name: string): string =>
      `${dir}${path.sep}alias${path.sep}..${path.sep}${name}`;
    const read = (file: string): string => fs.readFileSync(file, "utf8");

    beforeEach(() => {
      dir = fs.realpathSync.native(
        fs.mkdtempSync(path.join(os.tmpdir(), "alcove-named-path-")),
      );
      linked = path.join(dir, "a");
      fs.mkdirSync(path.join(linked, "b"), { recursive: true });
      fs.symlinkSync(path.join(linked, "b"), path.join(dir, "alias"));
      restoreRealpath = useOlderRealpathSync();
    });

    afterEach(() => {
      restoreRealpath();
      vi.restoreAllMocks();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    test("resolves through the link, whether or not the file is there", () => {
      const expected = path.join(linked, "x.json");
      expect(resolveNamedPath(through("x.json"))).toBe(expected);
      expect(resolveNamedFile(through("x.json"))).toBe(expected);
      fs.writeFileSync(path.join(dir, "x.json"), "by the text");
      fs.writeFileSync(expected, "through the link");
      expect(resolveNamedPath(through("x.json"))).toBe(expected);
      expect(resolveNamedFile(through("x.json"))).toBe(expected);
      expect(resolveNamedPath(through(`new${path.sep}y.json`))).toBe(
        path.join(linked, "new", "y.json"),
      );
    });

    test("resolves a relative path through the link", () => {
      vi.spyOn(process, "cwd").mockReturnValue(dir);
      const named = `alias${path.sep}..${path.sep}x.json`;
      expect(resolveNamedPath(named)).toBe(path.join(linked, "x.json"));
      expect(resolveNamedFile(named)).toBe(path.join(linked, "x.json"));
    });

    test("classifies the key file link the system finds", () => {
      const file = path.join(linked, "real.key");
      fs.writeFileSync(file, "key");
      fs.symlinkSync(file, path.join(linked, "link.key"));
      expect(classifyKeyPath(through("link.key"))).toEqual({
        kind: "regular-file",
        target: file,
      });
    });

    test.each([
      ["writeFileInPlace", writeFileInPlace],
      ["rewriteFileOwnerOnly", rewriteFileOwnerOnly],
    ])("%s replaces the file the system finds", (_, write) => {
      fs.writeFileSync(path.join(dir, "file"), "by the text");
      fs.writeFileSync(path.join(linked, "file"), "through the link");
      write(through("file"), "rewritten");
      expect(read(path.join(linked, "file"))).toBe("rewritten");
      expect(read(path.join(dir, "file"))).toBe("by the text");
    });

    test("writes the file a link whose target has the .. names", () => {
      fs.writeFileSync(path.join(dir, "file"), "by the text");
      fs.writeFileSync(path.join(linked, "file"), "through the link");
      const link = path.join(dir, "link");
      fs.symlinkSync(`alias${path.sep}..${path.sep}file`, link);
      expect(classifyKeyPath(link)).toMatchObject({
        target: path.join(linked, "file"),
      });
      rewriteFileOwnerOnly(link, "rewritten");
      expect(read(path.join(linked, "file"))).toBe("rewritten");
      expect(read(path.join(dir, "file"))).toBe("by the text");
    });

    test("names the file a hard-linked key file's link writes", () => {
      const file = path.join(linked, "real.key");
      fs.writeFileSync(file, "key");
      fs.linkSync(file, path.join(linked, "other.key"));
      fs.symlinkSync(file, path.join(linked, "link.key"));
      const warnings: string[] = [];
      warnIfHardLinked(through("link.key"), "key file", "shared secret", {
        warn: (message) => warnings.push(message),
      });
      expect(warnings.join()).toContain(`${file}, the file the link names`);
    });

    test("finds the mount point at the key file the system finds", () => {
      const file = path.join(linked, "key");
      const actual = fs.readFileSync;
      vi.spyOn(fs, "readFileSync").mockImplementation(((
        target: fs.PathOrFileDescriptor,
        options?: BufferEncoding,
      ) =>
        target === "/proc/self/mountinfo"
          ? `36 35 98:0 /key ${file} rw - ext4 /dev/root rw\n`
          : actual(target, options)) as typeof fs.readFileSync);
      expect(keyFileIsMountPoint(through("key"))).toBe(true);
    });

    test("records into the configuration the system finds", () => {
      fs.writeFileSync(path.join(linked, "alcove.yaml"), "{}\n");
      expect(configFileWritable(through("alcove.yaml"))).toBe(true);
    });

    test("names the file a configuration link it cannot write names", () => {
      const file = path.join(linked, "real.yaml");
      fs.writeFileSync(file, "{}\n");
      fs.symlinkSync(file, path.join(linked, "alcove.yaml"));
      vi.spyOn(fs, "accessSync").mockImplementation(() => {
        throw Object.assign(new Error("EACCES: permission denied"), {
          code: "EACCES",
        });
      });
      expect(() => writeConfigInPlace(through("alcove.yaml"), "{}\n")).toThrow(
        `a link to ${file}`,
      );
    });

    test("finds a folder by its name as written and by the name its link reaches", () => {
      const named = (folder: string): boolean =>
        hasInvitationFolderName(
          { channel: "filedrop", path: folder },
          path.join(dir, "alias"),
        );
      expect(named("alias")).toBe(true);
      expect(named("b")).toBe(true);
      expect(named("/shares/a/.")).toBe(true);
      expect(named("other")).toBe(false);
      expect(named("/shares/a/..")).toBe(false);
      expect(named("..")).toBe(false);
    });

    test("on Windows, opens no network path the invitation names", () => {
      const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
      const opened = [
        vi.spyOn(fs, "realpathSync"),
        vi.spyOn(fs.realpathSync, "native"),
      ];
      const holds = (folder: string): boolean =>
        invitationFolderHolds(
          { channel: "filedrop", path: folder },
          path.join(linked, "key"),
        );
      expect(holds(`/${linked}`)).toBe(true);
      expect(opened.some((spy) => spy.mock.calls.length > 0)).toBe(true);
      for (const spy of opened) spy.mockClear();
      Object.defineProperty(process, "platform", { value: "win32" });
      try {
        expect(holds("\\\\partner.example\\share")).toBe(false);
        expect(holds("//partner.example/share")).toBe(false);
      } finally {
        Object.defineProperty(process, "platform", platform);
      }
      for (const spy of opened) expect(spy).not.toHaveBeenCalled();
    });

    test("finds a file in a shared folder by where the system finds it", () => {
      const connection = { channel: "filedrop", path: linked };
      expect(sharedFolderHolding(connection, through("key"))).toBe(linked);
      expect(
        sharedFolderHolding(
          { channel: "filedrop", path: through("b") },
          path.join(linked, "b", "key"),
        ),
      ).toBe(through("b"));
    });
  },
);
