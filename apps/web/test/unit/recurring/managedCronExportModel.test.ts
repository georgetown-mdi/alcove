import { describe, expect, test } from "vitest";

import {
  assembleExchangeSpec,
  connectionFromLocator,
} from "@alcove/exchange-file/exchangeFile";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  CLI_BUILT_IN_STUN_URI,
  defaultRelayLeftOutNote,
  identityFileExportNote,
  invitationRegistrarExportLine,
  managedConfigurationExportState,
  managedCronExportPanelState,
  runElsewhereNotice,
  stunExportLine,
} from "@recurring/managedCronExportModel";
import {
  CRON_EXPORT_CONFIG_MIME,
  CRON_EXPORT_KEY_MIME,
} from "@psi/managed/managedCronExport";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  managedRelayUrlHold,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import { relayUrlHoldMessage } from "@recurring/managedConnectionSettingsModel";

import type {
  ExchangeLocator,
  WebRTCExchangeLocator,
} from "@alcove/exchange-file/exchangeFile";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ScheduledRunLines } from "@recurring/managedCronExportModel";

/** A record built from `fields` and narrowed to the runnable shape: every fixture
 * here is built with a shared secret, and the export paths take the record type
 * that holds one. */
function runnableRecord(
  fields: NewManagedExchange,
): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(buildManagedExchangeRecord(fields));
}

// The pure model behind the command-line export panel, tested in Node without a
// store or a download: what the panel renders for an exportable record, the two
// schedule lines that run its invocation unattended, and the composer's own
// refusal presented rather than re-derived. The panel's claim that the export
// names no ICE server, falling back to the built-in STUN default, is a check
// here.

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

const IMAGE = "ghcr.io/georgetown-mdi/alcove:1.2.3";

/** A daily schedule whose first window opened 2026-10-06 at 14:30 UTC, an
 * hour wide. */
const SCHEDULE = {
  anchor: "2026-10-06T14:30:00.000Z",
  intervalDays: 1,
  windowSeconds: 3600,
  nextWindow: "2026-10-07T14:30:00.000Z",
  consecutiveMisses: 0,
};

const webrtcLocator: WebRTCExchangeLocator = {
  channel: "webrtc",
  host: "signaling.example.org",
  port: 3000,
  path: "/api/",
};

function managedRecord(
  overrides: Partial<NewManagedExchange> = {},
): RunnableManagedExchangeRecord {
  return runnableRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: webrtcLocator,
      linkageTerms,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  });
}

/** The state for an exportable record, failing the test if the composer refused
 * one it was expected to compose. */
function exportableState(record: RunnableManagedExchangeRecord) {
  const state = managedCronExportPanelState(record, IMAGE);
  if (state.kind !== "exportable")
    throw new Error(`the model refused an exportable record: ${state.reason}`);
  return state;
}

/** The lines where they are shown, failing the test where they are
 * withheld. */
function shownLines(lines: ScheduledRunLines) {
  if (lines.kind !== "shown")
    throw new Error(`the model withheld the lines: ${lines.notice}`);
  return lines;
}

describe("what the panel gets to render", () => {
  test("the two files have their CLI names, contents, and media types", () => {
    const record = managedRecord();
    const { composed } = exportableState(record);
    expect(composed.config.fileName).toBe("alcove.yaml");
    expect(composed.config.mimeType).toBe(CRON_EXPORT_CONFIG_MIME);
    expect(composed.key.fileName).toBe("alcove.key");
    expect(composed.key.mimeType).toBe(CRON_EXPORT_KEY_MIME);
    // The secret rides the key half alone, which is what lets the panel tell the
    // operator to handle the two files differently once they land.
    expect(composed.key.text).toContain(record.sharedSecret);
    expect(composed.config.text).not.toContain(record.sharedSecret);
  });

  test("with no agreed schedule, the lines run the image daily at 2am from the export folder", () => {
    const state = exportableState(managedRecord());
    expect(state.composed.argv).toEqual([
      "alcove",
      "exchange",
      "--log-file=exchange.log",
      "--key-file=alcove.key",
      "input.csv",
      "./",
    ]);
    expect(state.composed.command).toBe(
      "alcove exchange --log-file=exchange.log --key-file=alcove.key input.csv ./",
    );
    const lines = shownLines(state.lines);
    expect(lines.runCommand).toBe(
      'docker run --rm --user "$(id -u):$(id -g)" --mount ' +
        '"type=bind,src=/path/to/your/exchange-folder,dst=/work" ' +
        `${IMAGE} exchange --log-file=exchange.log --key-file=alcove.key input.csv ./`,
    );
    expect(lines.dockerCronLine).toBe(
      '0 2 * * * /usr/bin/docker run --rm --user "$(id -u):$(id -g)" --mount ' +
        '"type=bind,src=/path/to/your/exchange-folder,dst=/work" ' +
        `${IMAGE} exchange --log-file=exchange.log --key-file=alcove.key input.csv ./`,
    );
    expect(lines.podmanCronLine).toBe(
      "0 2 * * * /usr/bin/podman run --rm " +
        "--userns=keep-id:uid=1000,gid=1000 --mount " +
        '"type=bind,src=/path/to/your/exchange-folder,dst=/work" ' +
        `${IMAGE} exchange --log-file=exchange.log --key-file=alcove.key input.csv ./`,
    );
    expect(lines.installedCronLine).toBe(
      '0 2 * * * cd "/path/to/your/exchange-folder" && "/path/to/alcove" ' +
        "exchange --log-file=exchange.log --key-file=alcove.key input.csv ./",
    );
    expect(lines.dockerTaskSchedulerLine).toContain(
      "New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.AddHours(2))",
    );
    expect(lines.dockerTaskSchedulerLine).toContain(
      '"/c set NoDefaultCurrentDirectoryInExePath=1&& cd /d ""C:\\path\\to\\your\\exchange-folder"" && docker run ' +
        '--rm --mount ""type=bind,src=C:\\path\\to\\your\\exchange-folder,' +
        `dst=/work"" ${IMAGE} exchange --log-file=exchange.log --key-file=alcove.key input.csv ./"`,
    );
    expect(state.fromAgreedSchedule).toBe(false);
    expect(lines.schedule).toBe("daily at 2am");
    expect(lines.scheduleNote).toBeUndefined();
    expect(lines.dockerLinesNotice).toBeUndefined();
    expect(lines.bindPathsCaveat).toBeUndefined();
  });

  test("the lines run on the agreed schedule and wait the agreed window", () => {
    const state = exportableState(
      managedRecord({
        schedule: { ...SCHEDULE, intervalDays: 7, windowSeconds: 7200 },
      }),
    );
    expect(state.composed.argv).toEqual([
      "alcove",
      "exchange",
      "--log-file=exchange.log",
      "--key-file=alcove.key",
      "--peer-timeout=2h",
      "input.csv",
      "./",
    ]);
    const lines = shownLines(state.lines);
    // 2026-10-06T14:30Z is a Tuesday.
    expect(lines.dockerCronLine).toMatch(
      /^30 14 \* \* 2 \/usr\/bin\/docker run --rm /,
    );
    expect(lines.installedCronLine).toMatch(
      /^30 14 \* \* 2 cd "\/path\/to\/your\/exchange-folder" && "\/path\/to\/alcove" /,
    );
    expect(lines.dockerTaskSchedulerLine).toContain(
      "New-ScheduledTaskTrigger -Weekly -DaysOfWeek Tuesday -At " +
        "([datetime]::Today.AddHours(14).AddMinutes(30))",
    );
    expect(state.fromAgreedSchedule).toBe(true);
    expect(lines.schedule).toBe("every Tuesday at 14:30 UTC");
    expect(lines.scheduleNote).toMatch(/UTC/);
  });

  test.each([
    [60, "1m"],
    [5400, "90m"],
    [3600, "1h"],
    [43_200, "12h"],
    [45, "45s"],
  ])("a %i-second window waits %s for the partner", (windowSeconds, flag) => {
    const { composed } = exportableState(
      managedRecord({ schedule: { ...SCHEDULE, windowSeconds } }),
    );
    expect(composed.argv).toContain(`--peer-timeout=${flag}`);
  });

  test("an interval cron cannot state runs daily behind a day count from the first window", () => {
    const state = exportableState(
      managedRecord({ schedule: { ...SCHEDULE, intervalDays: 3 } }),
    );
    const lines = shownLines(state.lines);
    const anchorDay = Math.floor(Date.parse(SCHEDULE.anchor) / 86_400_000);
    expect(lines.installedCronLine).toBe(
      "30 14 * * * [ $(( (($(date +\\%s) - 9000) / 86400 - " +
        `${anchorDay}) \\% 3 )) -eq 0 ] && cd "/path/to/your/exchange-folder" ` +
        '&& "/path/to/alcove" exchange --log-file=exchange.log ' +
        "--key-file=alcove.key --peer-timeout=1h input.csv ./",
    );
    expect(lines.dockerTaskSchedulerLine).toContain(
      "New-ScheduledTaskTrigger -Daily -DaysInterval 3 -At " +
        "([datetime]::new(2026, 10, 6, 14, 30, 0))",
    );
  });

  test("the notice's schedule clause follows whether this copy has a schedule", () => {
    expect(exportableState(managedRecord()).fromAgreedSchedule).toBe(false);
    expect(
      exportableState(managedRecord({ schedule: SCHEDULE })).fromAgreedSchedule,
    ).toBe(true);
    expect(runElsewhereNotice(false)).toBe(
      "If you run this exchange elsewhere, import it again to use it here later.",
    );
    expect(runElsewhereNotice(true)).toBe(
      "If you run this exchange elsewhere, turn off its schedule here; to use " +
        "it here later, import it again.",
    );
  });

  test("the notice states only the re-import, with no hand-off wording", () => {
    for (const scheduleOn of [false, true])
      expect(runElsewhereNotice(scheduleOn)).not.toMatch(
        /hand|move|custody|owner|instead/i,
      );
  });

  test("the exported connection names no ICE server, as the panel's copy says", () => {
    // The panel tells the operator every scheduled run falls back to the CLI's
    // built-in STUN default. That holds because a managed connection is a
    // credential-free locator: host, port, and path, and nothing else.
    const { composed } = exportableState(managedRecord());
    const parsed = parseExchangeSpec(
      parseSensitiveYaml(composed.config.text, "exported alcove.yaml"),
    );
    expect(parsed.connection.channel).toBe("webrtc");
    expect(parsed.connection).not.toHaveProperty("stun");
    expect(parsed.connection).not.toHaveProperty("turn");
  });

  test("composing leaves the source record untouched", () => {
    const record = managedRecord({ tokenMaxAgeDays: 90 });
    const before = structuredClone(record);
    exportableState(record);
    expect(record).toEqual(before);
  });
});

describe("the line naming the invitation relay's registrar", () => {
  /** A record whose invitation relay names `registrar`, set past the schema
   * so the line meets a value no parse has checked. */
  function withRegistrar(registrar: string): RunnableManagedExchangeRecord {
    const record = managedRecord();
    const connection = record.exchangeFile.connection;
    if (connection.channel !== "webrtc") throw new Error("expected webrtc");
    return {
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        connection: {
          ...connection,
          invitationRelay: {
            turn: ["turns:relay.partner.example.org:443"],
            registrar,
          },
        },
      },
    };
  }

  const PARTNER_REGISTRAR = "https://registrar.partner.example.org";

  test("escapes the control characters a registrar holds and keeps markup as text", () => {
    const registrar =
      "https://registrar.example.org\u001b[2J\r\n\u202e<img src=x onerror=alert(1)>\u0000";
    const line = invitationRegistrarExportLine(
      withRegistrar(registrar).exchangeFile.connection,
    );

    expect(line).toBe(
      "A command-line run of this exchange registers at " +
        `${sanitizeForDisplay(registrar)} before it connects, and whoever ` +
        "runs that registrar then learns the network address of the machine " +
        "it runs on.",
    );
    expect(line).toContain(
      "https://registrar.example.org\\x1b[2J\\x0d\\x0a\\u202e" +
        "<img src=x onerror=alert(1)>\\x00",
    );
    expect(line).not.toMatch(/[\p{Cc}\u202e]/u);
  });

  test("says a run registers where the exported configuration writes no turn entry of its own", () => {
    const { composed } = exportableState(withRegistrar(PARTNER_REGISTRAR));
    expect(invitationRegistrarExportLine(composed.connection)).toBe(
      "A command-line run of this exchange registers at " +
        `${PARTNER_REGISTRAR} before it connects, and whoever runs that ` +
        "registrar then learns the network address of the machine it runs on.",
    );
  });

  test("says a run does not contact the registrar where the export writes this party's own relay first", () => {
    const record = {
      ...withRegistrar(PARTNER_REGISTRAR),
      relayRegistrar: {
        url: "https://relay.example.org:8443",
        exchangeId: "riverbend-q3",
      },
      ownRelay: {
        turn: ["turns:relay.example.org:443?transport=tcp"],
        stun: [],
      },
    };
    const state = managedCronExportPanelState(record, IMAGE);
    if (state.kind !== "exportable")
      throw new Error(
        `the model refused an exportable record: ${state.reason}`,
      );
    expect(invitationRegistrarExportLine(state.composed.connection)).toBe(
      "A command-line run of this exchange does not contact the registrar " +
        `at ${PARTNER_REGISTRAR}: it uses your own relay, which comes ` +
        "first in the file.",
    );
  });

  test("is absent where the invitation's relay names no registrar", () => {
    expect(
      invitationRegistrarExportLine(managedRecord().exchangeFile.connection),
    ).toBeUndefined();
  });
});

describe("the line about this site's relay server", () => {
  const LEFT_OUT =
    "In this browser, this exchange also uses this site's relay server, " +
    "which alcove.yaml leaves out, so a command-line run ";

  test.each<[string, Partial<NewManagedExchange>, string]>([
    [
      "names no relay",
      {},
      "has no relay unless you set one under Connection settings on this page " +
        "and download the files again.",
    ],
    [
      "names a relay",
      { ownRelay: { turn: ["turns:relay.example.org:443"], stun: [] } },
      "uses only the relays alcove.yaml names.",
    ],
  ])("says what is left to a run whose file %s", (_case, overrides, left) => {
    const { composed } = exportableState(managedRecord(overrides));
    expect(composed.leavesOutDefaultRelay).toBe(false);
    expect(defaultRelayLeftOutNote(composed)).toBeUndefined();
    expect(
      defaultRelayLeftOutNote({ ...composed, leavesOutDefaultRelay: true }),
    ).toBe(LEFT_OUT + left);
  });
});

describe("the line naming the server a command-line run asks for its public address", () => {
  function withInvitationRelay(
    invitationRelay: { turn?: Array<string>; stun?: Array<string> },
    connectionFields: { allowedRelays?: Array<string> } = {},
  ): RunnableManagedExchangeRecord {
    const record = managedRecord();
    const connection = record.exchangeFile.connection;
    if (connection.channel !== "webrtc") throw new Error("expected webrtc");
    return {
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        connection: { ...connection, ...connectionFields, invitationRelay },
      },
    };
  }

  function withInvitationStun(
    stun: Array<string>,
  ): RunnableManagedExchangeRecord {
    return withInvitationRelay({
      turn: ["turns:relay.partner.example.org:443"],
      stun,
    });
  }

  function lineFor(record: RunnableManagedExchangeRecord): string {
    const { composed } = exportableState(record);
    return stunExportLine(composed.connection, composed.config.fileName);
  }

  const BUILT_IN_DEFAULT_LINE =
    "A command-line run uses the built-in STUN default " +
    `(${CLI_BUILT_IN_STUN_URI}), which learns this machine's public ` +
    "address and that a session is happening. Add a stun entry in " +
    "alcove.yaml to use your own.";

  test("names the built-in default and what it learns where the invitation names no relay", () => {
    expect(lineFor(managedRecord())).toBe(BUILT_IN_DEFAULT_LINE);
  });

  test("names the first STUN server the invitation lists alone, not the default", () => {
    const line = lineFor(
      withInvitationStun([
        "stun:stun.partner.example.org:3478",
        "stun:stun2.partner.example.org:3478",
      ]),
    );
    expect(line).toBe(
      "A command-line run uses the invitation's STUN server " +
        "(stun:stun.partner.example.org:3478), which learns this machine's " +
        "public address and that a session is happening.",
    );
    expect(line).not.toContain("stun2");
    expect(line).not.toContain(CLI_BUILT_IN_STUN_URI);
  });

  test("names the connection's own STUN server ahead of the invitation's", () => {
    const { composed } = exportableState(
      withInvitationStun(["stun:stun.partner.example.org:3478"]),
    );
    const connection = composed.connection;
    if (connection.channel !== "webrtc") throw new Error("expected webrtc");
    expect(
      stunExportLine(
        { ...connection, stun: ["stun:stun.own.example.org:3478"] },
        composed.config.fileName,
      ),
    ).toBe(
      "A command-line run uses the STUN server alcove.yaml names " +
        "(stun:stun.own.example.org:3478), which learns this machine's " +
        "public address and that a session is happening.",
    );
  });

  test("names the relay the invitation's UDP turn url derives where no STUN server is listed", () => {
    const line = lineFor(
      withInvitationRelay({ turn: ["turn:relay.partner.example.org:3478"] }),
    );
    expect(line).toBe(
      "A command-line run asks the invitation's relay " +
        "(stun:relay.partner.example.org:3478) for this machine's public " +
        "address, so that relay learns the address and that a session is " +
        "happening. Add a stun entry in alcove.yaml to use your own.",
    );
    expect(line).not.toContain(CLI_BUILT_IN_STUN_URI);
  });

  test("names the connection's own relay where its own turn url comes first", () => {
    const { composed } = exportableState(
      withInvitationRelay({ turn: ["turn:relay.partner.example.org:3478"] }),
    );
    const connection = composed.connection;
    if (connection.channel !== "webrtc") throw new Error("expected webrtc");
    expect(
      stunExportLine(
        { ...connection, turn: [{ url: "turn:relay.own.example.org" }] },
        composed.config.fileName,
      ),
    ).toBe(
      "A command-line run asks your relay (stun:relay.own.example.org:3478) " +
        "for this machine's public address, so that relay learns the " +
        "address and that a session is happening.",
    );
  });

  test("names the default where the invitation's relay is a turns: url, which derives none", () => {
    expect(
      lineFor(
        withInvitationRelay({
          turn: ["turns:relay.partner.example.org:443"],
        }),
      ),
    ).toBe(BUILT_IN_DEFAULT_LINE);
  });

  test("names the default where allowed_relays leaves out the invitation's UDP turn url", () => {
    expect(
      lineFor(
        withInvitationRelay(
          { turn: ["turn:relay.partner.example.org:3478"] },
          { allowedRelays: ["other.example.org"] },
        ),
      ),
    ).toBe(BUILT_IN_DEFAULT_LINE);
  });

  test("names the default where the first turn entry is a provider's minted turns: url", () => {
    const { composed } = exportableState(
      withInvitationRelay({ turn: ["turn:relay.partner.example.org:3478"] }),
    );
    const connection = composed.connection;
    if (connection.channel !== "webrtc") throw new Error("expected webrtc");
    expect(
      stunExportLine(
        {
          ...connection,
          turn: [
            {
              provider: "cloudflare",
              keyId: "0123456789abcdef0123456789abcdef",
              apiToken: "@./alcove.turn-token",
            },
          ],
        },
        composed.config.fileName,
      ),
    ).toBe(BUILT_IN_DEFAULT_LINE);
  });

  test("escapes the control characters a partner-named server holds", () => {
    expect(
      lineFor(withInvitationStun(["stun:host.example.org\u001b[2J‮"])),
    ).not.toMatch(/[\p{Cc}‮]/u);
  });

  test("escapes the control characters a partner-named relay host holds in the derived url", () => {
    const line = lineFor(
      withInvitationRelay({
        turn: ["turn:relay.example.org\u001b\u202e:3478"],
      }),
    );
    expect(line).toContain("stun:relay.example.org\\x1b\\u202e:3478");
    expect(line).not.toMatch(/[\p{Cc}‮]/u);
  });
});

describe("a record a relay url holds", () => {
  const HELD_OWN_RELAY = {
    turn: ["turns:relay.example.org:443,https://relay.example.org"],
    stun: [],
  };

  test("both panels present the hold as a refusal, in the hold notice's words", () => {
    const runnable = { ...managedRecord(), ownRelay: HELD_OWN_RELAY };
    const { sharedSecret: _secret, ...configurationOnly } = runnable;
    const hold = managedRelayUrlHold(runnable);
    if (hold === undefined) throw new Error("the fixture is not held");
    const expected =
      `${relayUrlHoldMessage(hold)} ` +
      "Exporting it for the command line waits for the same fix.";

    expect(managedCronExportPanelState(runnable, IMAGE)).toEqual({
      kind: "refused",
      reason: expected,
    });
    expect(managedConfigurationExportState(configurationOnly, IMAGE)).toEqual({
      kind: "refused",
      reason: expected,
    });
  });

  test("the same record with the url replaced exports", () => {
    const record = {
      ...managedRecord(),
      ownRelay: { turn: ["turns:relay.example.org:443"], stun: [] },
    };
    expect(managedRelayUrlHold(record)).toBeUndefined();
    expect(managedCronExportPanelState(record, IMAGE).kind).toBe("exportable");
  });
});

describe("a configuration on a channel this app does not run", () => {
  const nonWebrtcLocators: Array<[string, ExchangeLocator]> = [
    ["filedrop", { channel: "filedrop", path: "/srv/exchange" }],
    ["sftp", { channel: "sftp", host: "sftp.example.org", path: "/exchange" }],
  ];

  test.each(nonWebrtcLocators)(
    "exports a configuration on a channel this app does not run (%s)",
    (channel, locator) => {
      // Exporting it is how the operator runs it, so the configuration panel
      // composes it like any other.
      const state = managedConfigurationExportState(
        buildManagedExchangeRecord({
          label: "Riverbend quarterly",
          exchangeFile: assembleExchangeSpec({
            connection: connectionFromLocator(locator),
            linkageTerms,
          }),
        }),
      );
      expect(state.kind).toBe("exportable");
      if (state.kind !== "exportable") return;
      expect(state.composed.config.text).toContain(`channel: ${channel}`);
    },
  );
});

describe("a configuration naming paths outside the export folder", () => {
  function sftpConfiguration(privateKey: string) {
    const exchangeFile = assembleExchangeSpec({
      connection: connectionFromLocator({
        channel: "sftp",
        host: "sftp.example.org",
        path: "/exchange",
      }),
      linkageTerms,
    });
    if (exchangeFile.connection.channel !== "sftp")
      throw new Error("the locator composed no sftp connection");
    return buildManagedExchangeRecord({
      label: "Riverbend quarterly",
      exchangeFile: {
        ...exchangeFile,
        connection: {
          ...exchangeFile.connection,
          server: {
            ...exchangeFile.connection.server,
            username: "county",
            privateKey: `@${privateKey}`,
          },
        },
      },
    });
  }

  test("the image lines mount each at its own path, read-only for a credential", () => {
    const state = managedConfigurationExportState(
      sftpConfiguration("/home/county/.ssh/id_ed25519"),
      IMAGE,
    );
    if (state.kind !== "exportable") throw new Error(state.reason);
    expect(state.composed.bindPaths).toEqual([
      { path: "/home/county/.ssh/id_ed25519", readOnly: true },
    ]);
    const lines = shownLines(state.lines);
    expect(lines.runCommand).toContain(
      "--mount type=bind,src=/home/county/.ssh/id_ed25519," +
        "dst=/home/county/.ssh/id_ed25519,readonly",
    );
    expect(lines.bindPathsCaveat).toContain("/home/county/.ssh/id_ed25519");
    expect(lines.dockerLinesNotice).toBeUndefined();
  });

  test("a path a mount cannot state drops the image lines and says why", () => {
    const state = managedConfigurationExportState(
      sftpConfiguration("/home/county/keys,old/id_ed25519"),
      IMAGE,
    );
    if (state.kind !== "exportable") throw new Error(state.reason);
    const lines = shownLines(state.lines);
    expect(lines.dockerCronLine).toBeUndefined();
    expect(lines.dockerTaskSchedulerLine).toBeUndefined();
    expect(lines.runCommand).toBe(
      "alcove exchange --log-file=exchange.log input.csv ./",
    );
    expect(lines.dockerLinesNotice).toContain("contains a comma");
    expect(lines.bindPathsCaveat).toBeUndefined();
    expect(lines.installedCronLine).toContain(
      'cd "/path/to/your/exchange-folder" && "/path/to/alcove" exchange',
    );
  });

  test("a path with a line break withholds every line and says what to do", () => {
    const state = managedConfigurationExportState(
      sftpConfiguration("/home/county/keys\nold/id_ed25519"),
      IMAGE,
    );
    if (state.kind !== "exportable") throw new Error(state.reason);
    const withheld = {
      kind: "withheld",
      notice:
        "No command to run or schedule this exchange is shown because " +
        "/home/county/keys\\x0aold/id_ed25519 contains a line break, " +
        "another control character, or a text-direction character, which a " +
        "scheduled command cannot hold. Move that folder to a path without " +
        "such a character, and set the new path in the configuration.",
    };
    expect(state.lines).toEqual(withheld);
  });
});

describe("a record the composer refuses", () => {
  test("an authentication block on the stored document is refused, secret and all", () => {
    // The panel gate sees the same secret-bearing block the composer refuses, and
    // renders the reason on screen -- so the reason must name the block and none
    // of its values.
    const secret = generateSharedSecret();
    const base = managedRecord();
    const state = managedCronExportPanelState({
      ...base,
      exchangeFile: {
        ...base.exchangeFile,
        authentication: {
          sharedSecret: secret,
          expires: "2026-04-06T14:00:00.000Z",
        },
      },
    });
    expect(state.kind).toBe("refused");
    if (state.kind !== "refused") return;
    expect(state.reason).toContain("authentication");
    expect(state.reason).not.toContain(secret);
  });
});

describe("the signing identity file an export names", () => {
  const OWN = `${"S".repeat(42)}A`;

  /** The note the panel shows for a record signing with the browser identity
   * `OWN`, whose configuration names `identityFile` where given. */
  function noteForSigningRecord(identityFile?: string): string {
    const state = exportableState(
      managedRecord({
        exchangeFile: composeManagedExchangeFile({
          connection: webrtcLocator,
          linkageTerms,
          signing: {
            mode: "certificate",
            partnerFingerprint: `${"P".repeat(42)}A`,
            ...(identityFile !== undefined ? { identityFile } : {}),
          },
        }),
        signingIdentity: { kind: "browser", fingerprint: OWN },
      }),
    );
    const file = state.composed.signingIdentityFile;
    if (file === undefined)
      throw new Error("the export named no identity file for a signing record");
    return identityFileExportNote(file);
  }

  test("a file name the export chose says where the file comes from, the fingerprint it must hold, and what neither means", () => {
    expect(noteForSigningRecord()).toBe(
      "alcove.yaml signs receipts with the signing key file " +
        "alcove-signing-identity-County-Health-Dept.json, which this browser " +
        "cannot write. Save it into the same folder under that name, where " +
        "only you can read it. It must hold the key whose fingerprint " +
        `is ${OWN}, the one this browser signs with: it is the file this ` +
        "browser offered when it made the key, or the file you loaded " +
        "the key from. If you have neither, this exchange cannot sign " +
        "on the command line, so keep running it here.",
    );
  });

  test("a path the imported configuration named is to be checked for the fingerprint this browser signs with", () => {
    const note = noteForSigningRecord("/srv/alcove/county.identity.json");

    expect(note).toBe(
      "alcove.yaml signs receipts with the signing key file at " +
        "/srv/alcove/county.identity.json, as the configuration you imported " +
        "named it. On the machine that runs the schedule, check that the " +
        "file is there and holds the key whose fingerprint is " +
        `${OWN}, the one this browser signs with: your partner refuses a ` +
        "run signed with any other.",
    );
  });

  test("a path the imported configuration named is escaped", () => {
    const note = identityFileExportNote({
      path: "/srv/alcove/county‮.json",
      from: "configuration",
      fingerprint: OWN,
    });

    expect(note).toContain(
      `the signing key file at ${sanitizeForDisplay("/srv/alcove/county‮.json")}`,
    );
    expect(note).not.toContain("‮");
  });
});
