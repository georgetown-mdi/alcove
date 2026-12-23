import { expect, test } from "vitest";

import { connectionFlagsSet } from "../../src/commands/acceptKeptRun";
import {
  warnOptionsOverridesIgnoredOffline,
  warnServerOverridesIgnoredOffline,
  warnUnsupportedFileSyncFlags,
  warnUnsupportedWebRTCServerFlags,
  type CommonBootstrapOptions,
  type ConnectionOverrideOptions,
} from "../../src/optionDefinitions";

const everyFlag = {
  serverPort: 2222,
  serverUsername: "alice",
  serverPassword: "hunter2",
  serverPrivateKey: "@key.pem",
  serverPrivateKeyPassphrase: "@pass.txt",
  serverKeyboardInteractive: true,
  serverHostKeyFingerprint: "SHA256:abc",
  serverProvision: { host: "wake.example.org" },
  outboundPath: "/drop/out",
  connectionTimeout: 30,
  peerTimeout: 60,
  inactivityTimeout: 7200,
  pollingFrequencyMs: 100,
  maxReconnectAttempts: 5,
  locklessRendezvous: true,
  peerId: "party-a",
  timestampInFilename: true,
  retainFiles: true,
  ignoreFilesOlderThan: 60,
  connectionPerPoll: true,
  writeWithoutRenaming: true,
} satisfies Required<ConnectionOverrideOptions> as CommonBootstrapOptions;

function collect(run: (log: { info: (m: string) => void }) => void): string[] {
  const messages: string[] = [];
  run({ info: (m) => messages.push(m) });
  return messages;
}

test("the offline server notice names every server flag", () => {
  expect(
    collect((log) => warnServerOverridesIgnoredOffline(everyFlag, log)),
  ).toEqual([
    "--server-username, --server-password, --server-private-key, " +
      "--server-private-key-passphrase, --server-keyboard-interactive, " +
      "--server-host-key-fingerprint, --server-provision, --server-port, " +
      "--outbound-path have no effect on an offline invite/accept. Set them " +
      "in the written configuration's connection block before 'alcove " +
      "exchange'.",
  ]);
});

test("the offline options notice names every options flag", () => {
  expect(
    collect((log) => warnOptionsOverridesIgnoredOffline(everyFlag, log)),
  ).toEqual([
    "--connection-timeout, --peer-timeout, --inactivity-timeout, " +
      "--polling-frequency, --max-reconnect-attempts, " +
      "--lockless-rendezvous, --peer-id, --timestamp-in-filename, " +
      "--retain-files, --ignore-files-older-than, --connection-per-poll, " +
      "--write-without-renaming have no effect on an offline invite/accept. " +
      "Set them under connection.options in the written configuration " +
      "before 'alcove exchange'.",
  ]);
});

test("a webrtc channel reports every file-sync flag once", () => {
  const lines = collect((log) =>
    warnUnsupportedFileSyncFlags("webrtc", everyFlag, log),
  );
  const fileSyncLine = (flag: string): string =>
    `${flag} has no effect on the webrtc channel and will be ignored; it is ` +
    "only supported on sftp and filedrop";
  expect([...lines].sort()).toEqual(
    [
      "--connection-per-poll has no effect on the webrtc channel and will be " +
        "ignored; it is only supported on sftp",
      fileSyncLine("--ignore-files-older-than"),
      fileSyncLine("--lockless-rendezvous"),
      fileSyncLine("--peer-id"),
      fileSyncLine("--polling-frequency"),
      fileSyncLine("--retain-files"),
      fileSyncLine("--timestamp-in-filename"),
      fileSyncLine("--write-without-renaming"),
    ].sort(),
  );
});

test("a webrtc channel reports every server flag it cannot take", () => {
  const lines = collect((log) =>
    warnUnsupportedWebRTCServerFlags("webrtc", everyFlag, log, "url"),
  );
  expect(lines.map((line) => line.split(" ")[0])).toEqual([
    "--server-port",
    "--server-username",
    "--server-password",
    "--server-private-key",
    "--server-private-key-passphrase",
    "--server-keyboard-interactive",
    "--server-host-key-fingerprint",
  ]);
});

test("every connection flag set is listed as typed", () => {
  const typed = [
    "--server-port",
    "--server-username",
    "--server-password",
    "--server-private-key",
    "--server-private-key-passphrase",
    "--server-keyboard-interactive",
    "--server-host-key-fingerprint",
    "--server-provision",
    "--outbound-path",
    "--connection-timeout",
    "--peer-timeout",
    "--inactivity-timeout",
    "--polling-frequency",
    "--max-reconnect-attempts",
    "--lockless-rendezvous",
    "--peer-id",
    "--timestamp-in-filename",
    "--retain-files",
    "--ignore-files-older-than",
    "--connection-per-poll",
    "--write-without-renaming",
  ];
  expect(connectionFlagsSet(everyFlag)).toEqual(typed);

  const negated = {
    serverKeyboardInteractive: false,
    locklessRendezvous: false,
    timestampInFilename: false,
    retainFiles: false,
    connectionPerPoll: false,
    writeWithoutRenaming: false,
  } as CommonBootstrapOptions;
  expect(connectionFlagsSet(negated)).toEqual([
    "--no-server-keyboard-interactive",
    "--no-lockless-rendezvous",
    "--no-timestamp-in-filename",
    "--no-retain-files",
    "--no-connection-per-poll",
    "--no-write-without-renaming",
  ]);
  expect(
    collect((log) => warnOptionsOverridesIgnoredOffline(negated, log)),
  ).toEqual([]);
  expect(
    collect((log) => warnServerOverridesIgnoredOffline(negated, log)),
  ).toEqual([]);
});
