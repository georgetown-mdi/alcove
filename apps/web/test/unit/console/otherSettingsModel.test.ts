import { describe, expect, test } from "vitest";

import {
  changesSharedFolder,
  enteredValue,
  otherSettingControl,
  otherSettingGroups,
  otherSettingStanding,
  otherSettingsSummary,
  otherSettingsToSave,
  statedText,
  withOtherSettingText,
} from "@console/otherSettingsModel";

import type { ConfigShowSetting } from "@alcove/cli-contract";
import type { OtherSetting } from "@alcove/console-job-api/otherSettings";
import type { OtherSettingRow } from "@console/otherSettingsModel";

function setting(
  name: string,
  forms: OtherSetting["forms"],
  more: Partial<OtherSetting> = {},
): OtherSetting {
  return { name, channels: ["webrtc"], forms, help: `About ${name}.`, ...more };
}

const PEER_TIMEOUT = setting("connection.options.peer_timeout_ms", [
  { kind: "integer", minimum: 1, maximum: 2147483647 },
]);
const RETRIES = setting("connection.options.max_reconnect_attempts", [
  { kind: "integer", minimum: 0 },
]);
const SECURE = setting("connection.server.secure", [{ kind: "boolean" }]);
const ROLE = setting("connection.role", [
  { kind: "text", values: ["inviter", "acceptor"] },
]);
const HOST = setting("connection.server.host", [
  { kind: "text", minLength: 1, maxLength: 10 },
]);
const RELAYS = setting("connection.allowed_relays", [{ kind: "list" }]);
const BEARER = setting(
  "connection.server.provision.auth.bearer",
  [{ kind: "text" }],
  { credential: true },
);
const TURN = setting("connection.turn", [{ kind: "entries" }], {
  readOnly: "Edit it in alcove.yaml.",
  removeOnly: true,
});
const ADDED = setting("added_setting", [{ kind: "text" }]);

function rowOf(
  described: OtherSetting,
  own?: Omit<ConfigShowSetting, "key">,
): OtherSettingRow {
  return {
    setting: described,
    own: own && { key: described.name, ...own },
    within: [],
  };
}

describe("the groups of the settings no card edits", () => {
  test("each setting is under its subject, one no subject names last", () => {
    const groups = otherSettingGroups(
      [ADDED, TURN, BEARER, HOST, PEER_TIMEOUT, ROLE],
      [],
      "webrtc",
    );
    expect(
      groups.map(({ label, rows }) => [
        label,
        rows.map(({ setting: { name } }) => name),
      ]),
    ).toEqual([
      ["Connection", ["connection.role"]],
      ["Server", ["connection.server.host"]],
      ["Timeouts and retries", ["connection.options.peer_timeout_ms"]],
      ["Relay servers", ["connection.turn"]],
      [
        "Service that starts the server",
        ["connection.server.provision.auth.bearer"],
      ],
      ["Everything else", ["added_setting"]],
    ]);
  });

  test("a setting the channel's cards edit is left out", () => {
    expect(
      otherSettingGroups(
        [{ ...HOST, channels: ["webrtc"] }, ADDED],
        [],
        "sftp",
      ),
    ).toEqual([]);
  });

  test("a list of entries has what the file lists inside it", () => {
    const inside: ConfigShowSetting = {
      key: "connection.turn[0].credential",
      source: "file",
      secret: "present",
    };
    const [{ rows }] = otherSettingGroups(
      [TURN],
      [inside, { key: "connection.turned", source: "file", value: 1 }],
      "webrtc",
    );
    expect(rows[0].within).toEqual([inside]);
  });
});

describe("how a value is entered", () => {
  test.each([
    [PEER_TIMEOUT, "text"],
    [SECURE, "choice"],
    [ROLE, "choice"],
    [HOST, "text"],
    [RELAYS, "list"],
    [BEARER, "text"],
    [TURN, "none"],
  ])("$name takes a control for its type", (described, kind) => {
    expect(otherSettingControl(described).kind).toBe(kind);
  });

  test.each<[OtherSetting, string, unknown]>([
    [PEER_TIMEOUT, " 60000 ", 60_000],
    [RETRIES, "0", 0],
    [SECURE, "false", false],
    [ROLE, "inviter", "inviter"],
    [HOST, "a.example", "a.example"],
    [RELAYS, "a.example\n\n b.example ", ["a.example", "b.example"]],
    [RELAYS, "[]", []],
    [BEARER, "@./token.txt", "@./token.txt"],
  ])("$name from %j", (described, typed, value) => {
    expect(enteredValue(described, typed)).toEqual({ value });
  });

  test.each<[OtherSetting, string, string]>([
    [PEER_TIMEOUT, "soon", "Enter a whole number from 1 to 2147483647."],
    [PEER_TIMEOUT, "0", "Enter a whole number from 1 to 2147483647."],
    [RETRIES, "1.5", "Enter a whole number, 0 or more."],
    [HOST, "longer.example", "Enter at most 10 characters."],
  ])("$name refuses %j", (described, typed, problem) => {
    expect(enteredValue(described, typed)).toEqual({ problem });
  });

  test("a typed credential is refused without being repeated", () => {
    const entered = enteredValue(BEARER, "typed-secret");
    expect(entered).toEqual({
      problem: expect.stringContaining("leading @") as string,
    });
    expect(JSON.stringify(entered)).not.toContain("typed-secret");
  });
});

describe("the edits held until a save", () => {
  const stated = rowOf(PEER_TIMEOUT, { source: "file", value: 60_000 });
  const unset = rowOf(HOST, { source: "default" });

  test("a field starts from the file's own value, and a default is not in it", () => {
    expect(statedText(stated)).toBe("60000");
    expect(statedText(rowOf(RETRIES, { source: "default", value: 3 }))).toBe(
      "",
    );
    expect(
      statedText(
        rowOf(RELAYS, { source: "file", value: ["a.example", "b.example"] }),
      ),
    ).toBe("a.example\nb.example");
    expect(statedText(rowOf(RELAYS, { source: "file", value: [] }))).toBe("[]");
  });

  test("a credential's field starts blank, whatever the settings answer", () => {
    for (const own of [
      { source: "file", secret: "present" },
      { source: "file", value: "@./token.txt" },
    ] as const) {
      const row = rowOf(BEARER, own);
      expect(statedText(row)).toBe("");
      expect(otherSettingStanding(row, undefined)).toBe(
        "Set in alcove.yaml. The value is not shown.",
      );
    }
  });

  test("the file's own value again is no edit, and an emptied field is the default", () => {
    const edits = withOtherSettingText({}, stated, "5");
    expect(edits).toEqual({ [PEER_TIMEOUT.name]: { typed: "5" } });
    expect(withOtherSettingText(edits, stated, "60000")).toEqual({});
    expect(withOtherSettingText(edits, stated, " ")).toEqual({
      [PEER_TIMEOUT.name]: "default",
    });
    expect(
      withOtherSettingText({ [HOST.name]: { typed: "a" } }, unset, ""),
    ).toEqual({});
  });

  test("a save sends each edit as its own type, null for the default, and names the ones it cannot", () => {
    const groups = [{ label: "", rows: [stated, unset, rowOf(RETRIES)] }];
    expect(
      otherSettingsToSave(groups, {
        [PEER_TIMEOUT.name]: "default",
        [HOST.name]: { typed: "a.example" },
        [RETRIES.name]: { typed: "many" },
      }),
    ).toEqual({
      values: { [PEER_TIMEOUT.name]: null, [HOST.name]: "a.example" },
      problems: { [RETRIES.name]: "Enter a whole number, 0 or more." },
    });
  });

  test("the summary counts what is set, then what is not saved, then a problem", () => {
    const rows = [stated, unset];
    const edits = { [HOST.name]: { typed: "a.example" } };
    expect(otherSettingsSummary([unset], {}, {})).toBe("None set");
    expect(otherSettingsSummary(rows, {}, {})).toBe("1 set");
    expect(otherSettingsSummary(rows, edits, {})).toBe("1 change not saved");
    expect(
      otherSettingsSummary(rows, edits, { [HOST.name]: "Too long." }),
    ).toBe("A value needs correcting");
  });

  test("a value of any shared folder setting, or none, changes the folder", () => {
    for (const name of [
      "connection.path",
      "connection.inbound_path",
      "connection.outbound_path",
    ]) {
      expect(changesSharedFolder({ [name]: "/new", about: "a note" })).toBe(
        true,
      );
      expect(changesSharedFolder({ [name]: null })).toBe(true);
    }
    expect(changesSharedFolder({ "connection.server.path": "/new" })).toBe(
      false,
    );
    expect(changesSharedFolder(undefined)).toBe(false);
  });

  test("a standing says where the value comes from", () => {
    expect(
      otherSettingStanding(
        rowOf(RETRIES, { source: "default", value: 3 }),
        undefined,
      ),
    ).toBe("Not set in alcove.yaml. The default is 3.");
    expect(otherSettingStanding(unset, undefined)).toBe(
      "Not set in alcove.yaml.",
    );
    expect(
      otherSettingStanding(
        rowOf(HOST, { source: "invitation", value: "a.example" }),
        undefined,
      ),
    ).toBe("Recorded from your partner's invitation.");
    expect(otherSettingStanding(stated, "default")).toBe(
      "Not saved yet. Saving removes it from alcove.yaml, so the default applies.",
    );
    const address = setting("key_store.address", [{ kind: "text" }], {
      required: true,
    });
    expect(otherSettingStanding(rowOf(address), "default")).toBe(
      "Not saved yet. This setting has no default. Enter a value: a save is " +
        "refused while alcove.yaml has key_store without it.",
    );
  });
});
