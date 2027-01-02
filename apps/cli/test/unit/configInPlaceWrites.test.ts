import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { UsageError } from "@alcove/errors/errors";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  ConfigWriteError,
  writeConfigInPlace,
} from "@alcove/party-files/configInPlaceEdit";
import { persistOwnSettings } from "@alcove/party-files/settingsEdit";
import { windowsProgramPath } from "@alcove/party-files/windowsPrograms";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

import { refuseLocalWriteFault } from "../../src/commands/provision";
import {
  persistAcceptedPartnerFingerprint,
  persistColumnSettings,
  persistExpectedPartnerDeduplicate,
  persistFilledPayloadReceive,
  persistHostKeyFingerprint,
  persistInvitationRelay,
  persistPartnerFingerprint,
  persistStatedPayloadSend,
  persistTermsUpdate,
} from "../../src/config";

// Answers a program the writer starts, in place of running it, where a test
// sets one: a builtin module's namespace cannot be spied on.
const programs = vi.hoisted(() => ({
  answer: undefined as undefined | ((file: string) => string),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFileSync: (...args: Parameters<typeof actual.execFileSync>) =>
      programs.answer === undefined
        ? actual.execFileSync(...args)
        : programs.answer(args[0]),
  };
});

// Every command that edits alcove.yaml in place writes it by one rule
// (docs/spec/CREDENTIAL_STORAGE.md, "Rewriting the configuration in place"):
// through a symlink to the file it names, leaving the link; keeping the file's
// permission bits; and declining a file or folder this user may not write,
// naming the file and leaving it unchanged.

const FINGERPRINT = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";

const TERMS = YAML.stringify({
  linkage_terms: snakeizeKeys(getDefaultLinkageTerms("Agency A")),
});

const FILEDROP = [
  "# the operator's own note",
  "connection:",
  "  channel: filedrop",
  "  path: /mnt/share/drop",
  TERMS,
].join("\n");

const SFTP = [
  "# the operator's own note",
  "connection:",
  "  channel: sftp",
  "  server:",
  "    host: sftp.example.org",
  "    username: agency-a",
  TERMS,
].join("\n");

const WEBRTC = [
  "# the operator's own note",
  "connection:",
  "  channel: webrtc",
  "  server:",
  "    host: peers.example.org",
  "  role: inviter",
  TERMS,
].join("\n");

function certificate(pin?: string): string {
  return [
    FILEDROP,
    "signing:",
    "  mode: certificate",
    "  identity_file: /run/signing/alcove-signing-identity.json",
    ...(pin === undefined ? [] : [`  partner_fingerprint: ${pin}`]),
    "",
  ].join("\n");
}

interface Writer {
  /** The command that makes the write, and what it writes. */
  name: string;
  source: string;
  write: (configPath: string) => unknown;
}

const WRITERS: readonly Writer[] = [
  {
    name: "alcove config set: a setting",
    source: FILEDROP,
    write: (configPath) =>
      persistOwnSettings(configPath, () => [
        {
          keyPath: ["connection", "options", "peer_timeout_ms"],
          label: "--peer-timeout",
          value: 300000,
        },
      ]),
  },
  {
    name: "alcove accept: the inviter's signing fingerprint",
    source: FILEDROP,
    write: (configPath) =>
      persistAcceptedPartnerFingerprint(configPath, FINGERPRINT),
  },
  {
    name: "alcove accept: expected_partner_deduplicate",
    source: FILEDROP,
    write: (configPath) => persistExpectedPartnerDeduplicate(configPath, true),
  },
  {
    name: "alcove accept: connection.invitation_relay",
    source: WEBRTC,
    write: (configPath) =>
      persistInvitationRelay(configPath, { stun: ["stun:stun.example.org"] }),
  },
  {
    name: "alcove invite and alcove terms update: linkage_terms.payload.send",
    source: FILEDROP,
    write: (configPath) =>
      persistStatedPayloadSend(configPath, [{ name: "notes" }]),
  },
  {
    name: "alcove terms update: the changed terms",
    source: FILEDROP,
    write: (configPath) =>
      persistTermsUpdate(configPath, {
        linkageTerms: {
          ...getDefaultLinkageTerms("Agency A"),
          date: "2020-01-01",
        },
        expectedPartnerDeduplicate: "unchanged",
      }),
  },
  {
    name: "alcove exchange: the first-use host-key pin",
    source: SFTP,
    write: (configPath) =>
      persistHostKeyFingerprint(configPath, `SHA256:${"A".repeat(43)}`),
  },
  {
    name: "alcove exchange: the first-contact partner pin",
    source: certificate(),
    write: (configPath) => persistPartnerFingerprint(configPath, FINGERPRINT),
  },
  {
    name: "alcove exchange: the payload columns filled from the partner's terms",
    source: FILEDROP,
    write: (configPath) => persistFilledPayloadReceive(configPath, ["notes"]),
  },
  {
    name: "alcove exchange: the columns and cleaning a run used",
    source: FILEDROP,
    write: (configPath) =>
      persistColumnSettings(
        configPath,
        {
          add: {
            metadata: inferMetadata(["ssn"], []),
            standardization: [{ output: "ssn", input: "ssn" }],
          },
          entries: {},
        },
        {},
        parseExchangeSpec(YAML.parse(fs.readFileSync(configPath, "utf8")))
          .linkageTerms,
      ),
  },
];

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-config-in-place-"));
});

afterEach(() => {
  for (const folder of [dir, path.join(dir, "managed")])
    if (fs.existsSync(folder)) fs.chmodSync(folder, 0o755);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** `source` at `alcove.yaml` in a `managed` folder, linked to from
 * `alcove.yaml` beside it, as a dotfile manager lays it out. */
function linkedConfig(source: string): { link: string; target: string } {
  const managed = path.join(dir, "managed");
  fs.mkdirSync(managed);
  const target = path.join(managed, "alcove.yaml");
  fs.writeFileSync(target, source);
  const link = path.join(dir, "alcove.yaml");
  fs.symlinkSync(path.join("managed", "alcove.yaml"), link);
  return { link, target };
}

describe.skipIf(process.platform === "win32").each(WRITERS)(
  "$name",
  ({ source, write }) => {
    test("writes through a link to the file it names, and the link stays", () => {
      const { link, target } = linkedConfig(source);
      write(link);
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      expect(fs.readlinkSync(link)).toBe(path.join("managed", "alcove.yaml"));
      const written = fs.readFileSync(target, "utf8");
      expect(written).not.toBe(source);
      expect(written).toContain("# the operator's own note");
      expect(
        fs.readdirSync(path.dirname(target)).filter((n) => n.includes(".tmp.")),
      ).toEqual([]);
    });

    test.each([0o640, 0o600])("keeps mode %o", (mode) => {
      const configPath = path.join(dir, "alcove.yaml");
      fs.writeFileSync(configPath, source);
      fs.chmodSync(configPath, mode);
      write(configPath);
      expect(fs.readFileSync(configPath, "utf8")).not.toBe(source);
      expect(fs.statSync(configPath).mode & 0o777).toBe(mode);
    });

    test.skipIf(process.getuid?.() === 0)(
      "declines a file it may not write, naming it, and leaves it unchanged (skipped as root)",
      () => {
        const configPath = path.join(dir, "alcove.yaml");
        fs.writeFileSync(configPath, source);
        fs.chmodSync(configPath, 0o444);
        expectDeclined(configPath, configPath, source, write);
        expect(fs.statSync(configPath).mode & 0o777).toBe(0o444);
      },
    );

    test.skipIf(process.getuid?.() === 0)(
      "declines a link whose file's folder it may not write, naming the link, and leaves the file unchanged (skipped as root)",
      () => {
        const { link, target } = linkedConfig(source);
        fs.chmodSync(path.dirname(target), 0o555);
        expectDeclined(link, target, source, write);
        expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      },
    );
  },
);

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (thrown) {
    return thrown;
  }
  throw new Error("the write was not declined");
}

function expectDeclined(
  named: string,
  file: string,
  source: string,
  write: Writer["write"],
): void {
  expect(sanitizeErrorForDisplay(thrownBy(() => write(named)))).toContain(
    named,
  );
  expect(fs.readFileSync(file, "utf8")).toBe(source);
}

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a write declined on a linked configuration states the fault (skipped as root)",
  () => {
    /** A link to a file in a folder the user may not write, the folder named
     * with a backslash, which the display escapes unless the path is marked as
     * the operator's. */
    function unwritableLink(source: string): { link: string; target: string } {
      const managed = path.join(dir, "man\\aged");
      fs.mkdirSync(managed);
      const target = path.join(managed, "alcove.yaml");
      fs.writeFileSync(target, source);
      const link = path.join(dir, "alcove.yaml");
      fs.symlinkSync(path.join("man\\aged", "alcove.yaml"), link);
      fs.chmodSync(managed, 0o555);
      return { link, target };
    }

    function expectNamesBoth(
      err: unknown,
      link: string,
      target: string,
      source: string,
    ): void {
      const rendered = sanitizeErrorForDisplay(err);
      expect(rendered).toContain(link);
      const resolved = fs.realpathSync(target);
      expect(rendered).toContain(resolved);
      expect(rendered).not.toContain(resolved.replaceAll("\\", "\\\\"));
      expect(fs.readFileSync(target, "utf8")).toBe(source);
    }

    afterEach(() => {
      const managed = path.join(dir, "man\\aged");
      if (fs.existsSync(managed)) fs.chmodSync(managed, 0o755);
    });

    test("the first-contact pin names the link and the file it names", () => {
      const source = certificate();
      const { link, target } = unwritableLink(source);
      const err = thrownBy(() => persistPartnerFingerprint(link, FINGERPRINT));
      expectNamesBoth(err, link, target, source);
    });

    test("the filled payload columns name the link and the file it names", () => {
      const { link, target } = unwritableLink(FILEDROP);
      const err = thrownBy(() => persistFilledPayloadReceive(link, ["notes"]));
      expectNamesBoth(err, link, target, FILEDROP);
    });

    test("the offline provisioning refusal names the link and the file it names", () => {
      const { link, target } = unwritableLink(FILEDROP);
      const err = thrownBy(() =>
        refuseLocalWriteFault(
          { writingFor: "this acceptance", rerun: "accept again" },
          { what: "the configuration" },
          () => persistAcceptedPartnerFingerprint(link, FINGERPRINT),
        ),
      );
      expectNamesBoth(err, link, target, FILEDROP);
    });
  },
);

// A refusal that is no failed file system call: one raised by the writer itself
// over the file the path resolves to, or a program that did not start.
describe.skipIf(process.platform === "win32")(
  "a write that no file system call failed names the file once",
  () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;

    afterEach(() => {
      Object.defineProperty(process, "platform", platform);
      programs.answer = undefined;
    });

    /** macOS, where clearing the temp file's access list is refused. */
    function refuseAccessListStrip(): void {
      Object.defineProperty(process, "platform", { value: "darwin" });
      programs.answer = (file) => {
        expect(file).toBe("/bin/chmod");
        throw Object.assign(new Error("Command failed: /bin/chmod"), {
          status: 1,
        });
      };
    }

    /** Windows, where the command that names the user gives nothing. */
    function nameNoUser(): void {
      Object.defineProperty(process, "platform", { value: "win32" });
      programs.answer = (file) => {
        expect(file).toBe(windowsProgramPath("whoami"));
        return "";
      };
    }

    /** Windows, where the command that names the user does not start. */
    function startNoProgram(): string {
      const whoami = windowsProgramPath("whoami");
      const message = `spawnSync ${whoami} ENOENT`;
      Object.defineProperty(process, "platform", { value: "win32" });
      programs.answer = () => {
        throw Object.assign(new Error(message), {
          code: "ENOENT",
          syscall: `spawnSync ${whoami}`,
          path: whoami,
        });
      };
      return message;
    }

    /** `source` in a file, by the path as typed and the file's real one. */
    const TYPED: Record<
      string,
      (source: string) => { typed: string; real: string; whole: string }
    > = {
      "a relative path": (source) => {
        const file = path.join(dir, "alcove.yaml");
        fs.writeFileSync(file, source);
        const typed = path.relative(process.cwd(), file);
        return { typed, real: fs.realpathSync(file), whole: typed };
      },
      "a link": (source) => {
        const { link, target } = linkedConfig(source);
        const real = fs.realpathSync(target);
        return { typed: link, real, whole: `${link}, a link to ${real},` };
      },
    };

    const RECORDS = [
      {
        what: "the partner's fingerprint",
        source: certificate(),
        record: (file: string) => persistPartnerFingerprint(file, FINGERPRINT),
        says: (fault: string) =>
          `the fingerprint could not be recorded: ${fault}, so the run stops here.`,
      },
      {
        what: "the payload columns",
        source: FILEDROP,
        record: (file: string) => persistFilledPayloadReceive(file, ["notes"]),
        says: (fault: string) => `caused by: ${fault}`,
      },
    ];

    const cases = Object.entries(TYPED).flatMap(([by, place]) =>
      RECORDS.map((record) => ({ ...record, by, place })),
    );

    const timesNamed = (rendered: string) =>
      rendered.split("alcove.yaml").length - 1;

    test.each(cases)(
      "an access list not cleared, recording $what by $by",
      ({ source, record, says, place }) => {
        const { typed, real } = place(source);
        refuseAccessListStrip();
        const rendered = sanitizeErrorForDisplay(thrownBy(() => record(typed)));
        expect(rendered).toContain(
          says(
            `Could not clear extended ACLs on ${real}; inspect them with ` +
              "`ls -le` and clear them manually with `chmod -N`",
          ),
        );
        expect(timesNamed(rendered)).toBe(1);
        expect(fs.readFileSync(real, "utf8")).toBe(source);
      },
    );

    test.each(cases)(
      "a user name command that gives nothing, recording $what by $by",
      ({ source, record, says, place, by }) => {
        const { typed, real, whole } = place(source);
        nameNoUser();
        const rendered = sanitizeErrorForDisplay(thrownBy(() => record(typed)));
        expect(rendered).toContain(
          says(
            `config file ${whole} could not be written: whoami returned an ` +
              "empty string; cannot identify the current user for key file " +
              "ACL operations",
          ),
        );
        // A link's own path, and the file it names.
        expect(timesNamed(rendered)).toBe(by === "a link" ? 2 : 1);
        expect(fs.readFileSync(real, "utf8")).toBe(source);
      },
    );

    test("a program that did not start is stated in its own words, with no step for the file", () => {
      const { link, target } = linkedConfig(FILEDROP);
      const message = startNoProgram();
      const thrown = thrownBy(() => writeConfigInPlace(link, FILEDROP));
      expect(thrown).toBeInstanceOf(ConfigWriteError);
      expect((thrown as ConfigWriteError).code).toBeUndefined();
      expect((thrown as Error).message).toBe(
        `config file ${link}, a link to ${fs.realpathSync(target)}, could ` +
          `not be written: ${message}`,
      );
      expect(fs.readFileSync(target, "utf8")).toBe(FILEDROP);
    });

    test("an access list not cleared keeps the failure as its cause", () => {
      const { link } = linkedConfig(FILEDROP);
      refuseAccessListStrip();
      expect(
        sanitizeErrorForDisplay(
          thrownBy(() => writeConfigInPlace(link, FILEDROP)),
        ),
      ).toContain("caused by: Command failed: /bin/chmod");
    });

    test.each(WRITERS)("$name: an access list not cleared", (writer) => {
      const { link, target } = linkedConfig(writer.source);
      refuseAccessListStrip();
      const thrown = thrownBy(() => writer.write(link));
      expect(thrown).toBeInstanceOf(UsageError);
      const rendered = sanitizeErrorForDisplay(thrown);
      expect(rendered).toContain(fs.realpathSync(target));
      expect(timesNamed(rendered)).toBe(1);
    });
  },
);
