import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import YAML from "yaml";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { persistOwnSettings } from "@alcove/party-files/settingsEdit";

import { refuseLocalWriteFault } from "../../src/commands/provision";
import {
  persistAcceptedPartnerFingerprint,
  persistExpectedPartnerDeduplicate,
  persistFilledPayloadReceive,
  persistHostKeyFingerprint,
  persistInvitationRelay,
  persistPartnerCertificateMove,
  persistPartnerFingerprint,
  persistProvisionedServerAddress,
  persistStatedPayloadSend,
  persistTermsUpdate,
} from "../../src/config";

// Every command that edits alcove.yaml in place writes it by one rule
// (docs/spec/CREDENTIAL_STORAGE.md, "Rewriting the configuration in place"):
// through a symlink to the file it names, leaving the link; keeping the file's
// permission bits; and declining a file or folder this user may not write,
// naming the file and leaving it unchanged.

const PREDECESSOR = "WiJHb37O9YMHrcF0R6g0UXgzAjW60jWYVSTgqA326yg";
const SUCCESSOR = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";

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
  /** Whether the write declines by its return rather than by a throw. */
  declinesBy?: (result: unknown) => void;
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
      persistAcceptedPartnerFingerprint(configPath, SUCCESSOR),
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
    name: "alcove invite: the created server's address",
    source: SFTP,
    write: (configPath) =>
      persistProvisionedServerAddress(configPath, {
        host: "created.example.org",
      }),
  },
  {
    name: "alcove terms update: the changed terms",
    source: FILEDROP,
    write: (configPath) =>
      persistTermsUpdate(configPath, {
        linkageTerms: {
          ...getDefaultLinkageTerms("Agency A"),
          date: "2027-01-01",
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
    write: (configPath) => persistPartnerFingerprint(configPath, SUCCESSOR),
  },
  {
    name: "alcove exchange: the moved pin",
    source: certificate(PREDECESSOR),
    write: (configPath) =>
      persistPartnerCertificateMove(
        configPath,
        { predecessor: PREDECESSOR, successor: SUCCESSOR },
        "2026-12-16",
      ),
    declinesBy: (result) =>
      expect(result).toEqual({ recorded: false, reason: "writeFailed" }),
  },
  {
    name: "alcove exchange: the payload columns filled from the partner's terms",
    source: FILEDROP,
    write: (configPath) => persistFilledPayloadReceive(configPath, ["notes"]),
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
  ({ source, write, declinesBy }) => {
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
        expectDeclined(configPath, configPath, source, write, declinesBy);
        expect(fs.statSync(configPath).mode & 0o777).toBe(0o444);
      },
    );

    test.skipIf(process.getuid?.() === 0)(
      "declines a link whose file's folder it may not write, naming the link, and leaves the file unchanged (skipped as root)",
      () => {
        const { link, target } = linkedConfig(source);
        fs.chmodSync(path.dirname(target), 0o555);
        expectDeclined(link, target, source, write, declinesBy);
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
  declinesBy: Writer["declinesBy"],
): void {
  if (declinesBy !== undefined) declinesBy(write(named));
  else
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
      const err = thrownBy(() => persistPartnerFingerprint(link, SUCCESSOR));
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
          () => persistAcceptedPartnerFingerprint(link, SUCCESSOR),
        ),
      );
      expectNamesBoth(err, link, target, FILEDROP);
    });
  },
);
