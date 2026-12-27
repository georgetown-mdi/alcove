import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { UsageError } from "@alcove/errors/errors";

import { changeOwnSettings, settingToChange } from "../src/ownSettings.ts";
import type {
  RemovedTurnAccount,
  TurnEntriesEdit,
} from "../src/turnEntriesEdit.ts";

const HEAD = `# Agency A's exchange with Agency B
connection:
  channel: webrtc
  server:
    host: signal.example.org # the coordination server
`;

const TERMS = `linkage_terms:
  version: 1.0.0
  identity: Test Party
  date: "2025-01-01"
  algorithm: psi
  linkage_strategy: cascade
  output:
    expects_output: true
    share_with_partner: false
  deduplicate: false
  linkage_fields:
    - name: ssn
      type: ssn
  linkage_keys:
    - name: SSN
      elements:
        - field: ssn
`;

const ACCOUNT = `    # the county's paid relay
    - url:   'turn:account.example.org:3478'   # do not share
      username:   county
      credential: "@./turn-credential.txt"
      credential_type: password
`;

/** The removal of {@link ACCOUNT}, first of its list's accounts. */
const PAID = { place: 0, url: "turn:account.example.org:3478" };

const PROVIDER = `    - provider: cloudflare
      key_id:   0123456789abcdef
      api_token: "@./turn-token.txt"
`;

let dir: string;
let configPath: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-turn-entries-"));
  configPath = path.join(dir, "alcove.yaml");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(connection: string): void {
  fs.writeFileSync(configPath, HEAD + connection + TERMS);
}

/** What `edit` makes of a file with `connection` under its server, as the text
 * between the server and the terms. */
async function edited(
  connection: string,
  { urls = [], removedAccounts = [] }: Partial<TurnEntriesEdit>,
): Promise<string> {
  write(connection);
  await changeOwnSettings({
    configPath,
    requests: [],
    turn: { urls, removedAccounts },
  });
  const text = fs.readFileSync(configPath, "utf8");
  expect(text.startsWith(HEAD)).toBe(true);
  expect(text.endsWith(TERMS)).toBe(true);
  return text.slice(HEAD.length, text.length - TERMS.length);
}

const entry = (url: string, comment = ""): string =>
  `    - url: ${url}${comment}\n`;

describe("the url-only entries", () => {
  test("a changed one keeps its comment, and account entries on either side keep their bytes", async () => {
    expect(
      await edited(
        `  turn:\n${ACCOUNT}${entry("turn:old.example.org", " # ours")}${PROVIDER}`,
        { urls: ["turns:new.example.org"] },
      ),
    ).toBe(
      `  turn:\n${ACCOUNT}${entry("turns:new.example.org", " # ours")}${PROVIDER}`,
    );
  });

  test("the first of three is removed with its own line, the others keeping theirs", async () => {
    expect(
      await edited(
        `  turn:\n${entry("turn:a.example.org")}${ACCOUNT}${entry("turn:b.example.org", " # b")}${entry("turn:c.example.org", " # c")}`,
        { urls: ["turn:b.example.org", "turn:c.example.org"] },
      ),
    ).toBe(
      `  turn:\n${ACCOUNT}${entry("turn:b.example.org", " # b")}${entry("turn:c.example.org", " # c")}`,
    );
  });

  test("one added between two goes there, and one added last goes after the last of them", async () => {
    expect(
      await edited(
        `  turn:\n${entry("turn:a.example.org")}${entry("turn:c.example.org")}${ACCOUNT}`,
        {
          urls: [
            "turn:a.example.org",
            "turn:b.example.org",
            "turn:c.example.org",
            "turn:d.example.org",
          ],
        },
      ),
    ).toBe(
      `  turn:\n${["a", "b", "c", "d"].map((name) => entry(`turn:${name}.example.org`)).join("")}${ACCOUNT}`,
    );
  });

  test("one added first goes before the first of them", async () => {
    expect(
      await edited(`  turn:\n${ACCOUNT}${entry("turn:b.example.org")}`, {
        urls: ["turn:a.example.org", "turn:b.example.org"],
      }),
    ).toBe(
      `  turn:\n${ACCOUNT}${entry("turn:a.example.org")}${entry("turn:b.example.org")}`,
    );
  });

  test("the first joins a list of accounts at its end", async () => {
    expect(
      await edited(`  turn:\n${ACCOUNT}`, { urls: ["turn:a.example.org"] }),
    ).toBe(`  turn:\n${ACCOUNT}${entry("turn:a.example.org")}`);
  });

  test("a file with no list gets one, and the list goes with its last entry", async () => {
    const list = `  turn:\n${entry("turn:a.example.org")}`;
    expect(await edited("", { urls: ["turn:a.example.org"] })).toBe(list);
    expect(await edited(list, {})).toBe("");
  });

  test("an entry joining several urls stays one entry", async () => {
    const joined =
      '    - url: "turn:a.example.org,turn:c.example.org" # both\n';
    expect(
      await edited(`  turn:\n${joined}`, {
        urls: [
          "turn:a.example.org",
          "turn:b.example.org",
          "turn:c.example.org",
        ],
      }),
    ).toBe(
      '  turn:\n    - url: "turn:a.example.org,turn:b.example.org,turn:c.example.org" # both\n',
    );
    expect(
      await edited(`  turn:\n${joined}`, { urls: ["turn:c.example.org"] }),
    ).toBe('  turn:\n    - url: "turn:c.example.org" # both\n');
  });

  describe("a comment above the first entry", () => {
    const a = `    # first\n${entry("turn:a.example.org")}`;
    const b = `    # second\n${entry("turn:b.example.org")}`;

    test("goes with it, and the next entry keeps its own", async () => {
      expect(
        await edited(`  turn:\n${a}${b}`, { urls: ["turn:b.example.org"] }),
      ).toBe(`  turn:\n${b}`);
      expect(
        await edited(`  turn:\n${a}${b}`, {
          urls: ["turn:b.example.org", "turn:c.example.org"],
        }),
      ).toBe(`  turn:\n${b}${entry("turn:c.example.org")}`);
    });

    test("stays over it when one is added before it", async () => {
      expect(
        await edited(`  turn:\n${a}${b}`, {
          urls: [
            "turn:c.example.org",
            "turn:a.example.org",
            "turn:b.example.org",
          ],
        }),
      ).toBe(`  turn:\n${entry("turn:c.example.org")}${a}${b}`);
    });

    test("goes with it where the two are swapped", async () => {
      expect(
        await edited(`  turn:\n${a}${ACCOUNT}${b}`, {
          urls: ["turn:b.example.org", "turn:a.example.org"],
        }),
      ).toBe(`  turn:\n${ACCOUNT}${b}${a}`);
      expect(
        await edited(`  turn:\n${a}${b}${entry("turn:c.example.org")}`, {
          urls: [
            "turn:new.example.org",
            "turn:b.example.org",
            "turn:a.example.org",
          ],
        }),
      ).toBe(`  turn:\n${entry("turn:new.example.org")}${b}${a}`);
    });

    test.each([
      { over: "a comment of the entry", first: a },
      { over: "no comment of the entry", first: entry("turn:a.example.org") },
      {
        over: "a comment with an empty line of its own",
        first: `    # first\n    #\n    # and more\n${entry("turn:a.example.org")}`,
      },
    ])(
      "is the list's where a blank line follows it, over $over",
      async ({ first }) => {
        const top = "  turn:\n    # our relays\n    # since March\n\n";
        expect(
          await edited(`${top}${first}${b}`, { urls: ["turn:b.example.org"] }),
        ).toBe(`${top}${b}`);
        expect(
          await edited(`${top}${first}${b}`, {
            urls: [
              "turn:c.example.org",
              "turn:a.example.org",
              "turn:b.example.org",
            ],
          }),
        ).toBe(`${top}${entry("turn:c.example.org")}${first}${b}`);
        expect(await edited(`${top}${first}`, {})).toBe("");
      },
    );

    test("goes with an account, and leaves the one beside the list's name", async () => {
      expect(
        await edited(`  turn: # our relays\n${ACCOUNT}${a}`, {
          urls: ["turn:a.example.org"],
          removedAccounts: [PAID],
        }),
      ).toBe(`  turn: # our relays\n${a}`);
    });
  });

  test("the same urls change nothing", async () => {
    const list = `  turn: [ {url: 'turn:a.example.org'} ]\n`;
    expect(await edited(list, { urls: ["turn:a.example.org"] })).toBe(list);
  });
});

describe("the entries with an account", () => {
  test("each is removed by its place among them", async () => {
    const own = entry("turn:a.example.org");
    const list = `  turn:\n${own}${ACCOUNT}${PROVIDER}`;
    const urls = ["turn:a.example.org"];
    const provider = { place: 1, provider: "cloudflare" } as const;
    expect(await edited(list, { urls, removedAccounts: [PAID] })).toBe(
      `  turn:\n${own}${PROVIDER}`,
    );
    expect(await edited(list, { urls, removedAccounts: [provider] })).toBe(
      `  turn:\n${own}${ACCOUNT}`,
    );
    expect(await edited(list, { removedAccounts: [PAID, provider] })).toBe("");
  });

  test("removing one url of an entry that joins several keeps its credential", async () => {
    expect(
      await edited(
        '  turn:\n    - url: "turn:a.example.org,turn:b.example.org"\n      username: county\n      credential: "@./turn.txt"\n',
        { removedAccounts: [{ place: 0, url: "turn:a.example.org" }] },
      ),
    ).toBe(
      '  turn:\n    - url: "turn:b.example.org"\n      username: county\n      credential: "@./turn.txt"\n',
    );
  });

  test.each([
    { is: "past the last", place: 2, url: "turn:account.example.org:3478" },
    { is: "another relay's", place: 0, url: "turn:other.example.org" },
    { is: "a provider's", place: 1, url: "turn:account.example.org:3478" },
    { is: "a relay's", place: 0, provider: "cloudflare" },
  ])(
    "one whose place is $is is refused, with the file unchanged",
    async ({ is: _is, ...removed }) => {
      write(`  turn:\n${ACCOUNT}${PROVIDER}`);
      const before = fs.readFileSync(configPath, "utf8");
      await expect(
        changeOwnSettings({
          configPath,
          requests: [],
          turn: { urls: [], removedAccounts: [removed as RemovedTurnAccount] },
        }),
      ).rejects.toThrow(/its relays with an account are not the ones shown/);
      expect(fs.readFileSync(configPath, "utf8")).toBe(before);
    },
  );
});

describe("a YAML anchor, alias, or merge key", () => {
  const SHARED = `  turn:
    - url: turn:a.example.org
    - &shared
      url: turn:b.example.org
    - *shared
`;

  test("in an entry the edit changes is refused by its line", async () => {
    write(SHARED);
    const before = fs.readFileSync(configPath, "utf8");
    for (const [urls, line] of [
      [["turn:a.example.org", "turn:x.example.org", "turn:b.example.org"], 8],
      [["turn:a.example.org", "turn:b.example.org", "turn:x.example.org"], 10],
    ] as const) {
      const change = changeOwnSettings({
        configPath,
        requests: [],
        turn: { urls, removedAccounts: [] },
      });
      await expect(change).rejects.toThrow(UsageError);
      await expect(change).rejects.toThrow(
        `uses a YAML anchor, alias, or merge key for connection.turn at line ${line}`,
      );
    }
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
  });

  test("in an entry the edit leaves is kept", async () => {
    expect(
      await edited(SHARED, {
        urls: [
          "turn:x.example.org",
          "turn:b.example.org",
          "turn:b.example.org",
        ],
      }),
    ).toBe(SHARED.replace("turn:a.example.org", "turn:x.example.org"));
  });
});

test("a registrar is set with the first url it needs, and refused without one", async () => {
  write("");
  const requests = [
    ["connection.relay_registrar.url", "https://registrar.example.org"],
    ["connection.relay_registrar.exchange_id", "q3-linkage"],
  ].map(([name, value]) => ({
    setting: settingToChange(name),
    label: name,
    value,
  }));
  await expect(
    changeOwnSettings({
      configPath,
      requests,
      turn: { urls: [], removedAccounts: [] },
    }),
  ).rejects.toThrow(/requires a turn entry/);
  const { spec } = await changeOwnSettings({
    configPath,
    requests,
    turn: { urls: ["turn:a.example.org"], removedAccounts: [] },
  });
  expect(spec.connection).toMatchObject({
    turn: [{ url: "turn:a.example.org" }],
    relayRegistrar: { exchangeId: "q3-linkage" },
  });
});
