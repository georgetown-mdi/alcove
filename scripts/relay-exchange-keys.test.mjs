import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  DAY,
  HEX64,
  KEY_A,
  KEY_B,
  KEY_C,
  KEY_LISTED,
  MAX_TOKEN_MAX_AGE_DAYS,
  REALM,
  fixtureHost,
  listed,
  nowSeconds,
  python,
  relay,
  removeFixtureHosts,
  runningAsRoot,
} from "./lib/relayFixture.mjs";

// The relay's secrets-table module, the key scripts and the sweep that call
// it, and the configuration render, driven against a fixture host
// (lib/relayFixture.mjs). What coturn does with the rows is verify.sh's to
// drive against a running relay.

// Every relay_table.py command that reads the realm, and the one refusal each
// gives when it is unset.
const REALM_COMMANDS = [
  "register exchange-1 30",
  "status exchange-1",
  "forget-key",
  "import-mapping exchange-keys",
  "check-mapping exchange-keys",
];
const REALM_REFUSAL =
  "ALCOVE_RELAY_REALM is unset; run this with relay.env's variables in the " +
  "environment, which set it to the relay's realm";

afterEach(removeFixtureHosts);

describe.skipIf(runningAsRoot)("register-exchange.sh", () => {
  it("adds the key's row under the realm and maps the exchange to it", () => {
    const host = fixtureHost();
    const before = nowSeconds();
    const result = host.register("exchange-1", KEY_A, "30");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("registered exchange exchange-1");
    expect(result.stdout).toMatch(/lapses 30 day\(s\) after this registration/);
    expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_A)].sort());
    const [row] = host.mapping();
    expect(row).toMatchObject({
      id: "exchange-1",
      realm: REALM,
      key: KEY_A,
      days: 30,
    });
    expect(row.at).toBeGreaterThanOrEqual(before);
    expect(row.at).toBeLessThanOrEqual(nowSeconds());
  });

  it("never puts the key on a command line", () => {
    const host = fixtureHost();
    expect(host.register("exchange-1", KEY_A).status).toBe(0);
    expect(host.revoke("exchange-1").status).toBe(0);
    const argv = host.pythonArgv();
    expect(argv).toContain("register exchange-1 none");
    expect(argv).toContain("revoke exchange-1");
    expect(argv).not.toContain(KEY_A);
  });

  it("replaces the exchange's prior key in the same write", () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    host.register("exchange-2", KEY_B);
    const result = host.register("exchange-1", KEY_C);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("replacing its prior key");
    expect(host.rows()).toEqual(
      [listed(KEY_LISTED), listed(KEY_B), listed(KEY_C)].sort(),
    );
    expect(host.mapping().map(({ id, key }) => [id, key])).toEqual([
      ["exchange-1", KEY_C],
      ["exchange-2", KEY_B],
    ]);
  });

  it("renews the stamp and lapse when the exchange already holds the key", () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A, "30");
    host.stamp("exchange-1", 1000);
    const renewed = host.register("exchange-1", KEY_A, "7");
    expect(renewed.status, renewed.stderr).toBe(0);
    expect(renewed.stdout).toContain("renewed exchange exchange-1");
    expect(renewed.stdout).not.toContain(KEY_A);
    const [row] = host.mapping();
    expect(row.days).toBe(7);
    expect(row.at).toBeGreaterThan(1000);
    const cleared = host.register("exchange-1", KEY_A, "none");
    expect(cleared.stdout).toContain("it has no lapse");
    expect(host.mapping()[0].days).toBeNull();
    expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_A)].sort());
  });

  it("refuses a key another exchange holds and changes nothing", () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    const result = host.register("exchange-2", KEY_A);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain(
      "already registered for exchange exchange-1",
    );
    expect(host.mapping().map(({ id }) => id)).toEqual(["exchange-1"]);
  });

  it.each([
    ["1.0", "1"],
    ["1e0", "1"],
    ["01", "1"],
    ["123e4567", "123e4568"],
  ])("registers %s as its own exchange beside %s", (id, registered) => {
    const host = fixtureHost();
    host.register(registered, KEY_A);
    const result = host.register(id, KEY_B);
    expect(result.status, result.stderr).toBe(0);
    expect(host.mapping().map(({ id: mapped }) => mapped)).toEqual(
      [registered, id].sort(),
    );
  });

  it.each([
    ["an id starting with '-'", "-s", KEY_A, "exchange-id"],
    ["an id with a space", "a b", KEY_A, "exchange-id"],
    ["an id with a slash", "a/b", KEY_A, "exchange-id"],
    ["an id over 128 characters", "x".repeat(129), KEY_A, "exchange-id"],
    ["an uppercase key", "exchange-1", KEY_A.toUpperCase(), "key"],
    ["a 63-character key", "exchange-1", KEY_A.slice(1), "key"],
    ["a base64 key", "exchange-1", "q".repeat(43) + "=", "key"],
    ["no key", "exchange-1", "", "key"],
    ["a key given as the id", KEY_B, KEY_A, "exchange-id"],
    ["an id of a name and a key", `name-${KEY_B}`, KEY_A, "exchange-id"],
    ["an id of an uppercase key", KEY_B.toUpperCase(), KEY_A, "exchange-id"],
  ])("refuses %s, naming the argument", (_, id, key, argument) => {
    const host = fixtureHost();
    const result = host.register(id, key);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain(`ABORTING: ${argument} must`);
    const rejected = argument === "exchange-id" ? id : key;
    if (rejected !== "") {
      expect(result.stdout).not.toContain(rejected);
      expect(result.stderr).not.toContain(rejected);
    }
    expect(host.rows()).toEqual([listed(KEY_LISTED)]);
    expect(host.mapping()).toEqual([]);
  });

  it("registers an id holding a run of 63 hex characters", () => {
    const host = fixtureHost();
    const id = `x${KEY_B.slice(1)}.${KEY_C.slice(1).toUpperCase()}`;
    const result = host.register(id, KEY_A);
    expect(result.status, result.stderr).toBe(0);
    expect(host.mapping()[0].id).toBe(id);
  });

  it("refuses an id under verify.sh's prefix unless verify.sh registers it", () => {
    const host = fixtureHost();
    const refused = host.register("alcove-verify-a", KEY_A);
    expect(refused.status).toBe(3);
    expect(refused.stderr).toContain(
      "exchange-id may not start with 'alcove-verify-'",
    );
    expect(host.mapping()).toEqual([]);
    const verifying = host.register("alcove-verify-a", KEY_A, "none", {
      ALCOVE_RELAY_VERIFY_RUN: "1",
    });
    expect(verifying.status, verifying.stderr).toBe(0);
  });

  it("accepts the managed-exchange record's largest max age and refuses one day more", () => {
    const host = fixtureHost();
    const most = host.register(
      "exchange-1",
      KEY_A,
      `${MAX_TOKEN_MAX_AGE_DAYS}`,
    );
    expect(most.status, most.stderr).toBe(0);
    const over = host.register(
      "exchange-2",
      KEY_B,
      `${MAX_TOKEN_MAX_AGE_DAYS + 1}`,
    );
    expect(over.status).toBe(3);
    expect(over.stderr).toContain("max-age-days");
  });

  it.each(["", "0", "007", "1.5", "-1", "1e3", "None", "99999999999999999999"])(
    "refuses max-age-days %j before touching the table",
    (days) => {
      const host = fixtureHost();
      const result = host.register("exchange-1", KEY_A, days);
      expect(result.status).toBe(3);
      expect(result.stderr).toContain("max-age-days");
      expect(host.mapping()).toEqual([]);
    },
  );

  it.each([[["exchange-1"]], [["exchange-1", KEY_A, "30"]], [[]]])(
    "prints usage on the wrong argument count (%j)",
    (args) => {
      const result = fixtureHost().registerArgs(args, `${KEY_A}\n`);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("usage: register-exchange.sh");
      expect(result.stderr).not.toContain(KEY_A);
    },
  );

  it("changes nothing and exits 1 when the table is read-only", () => {
    const host = fixtureHost();
    host.makeTableReadOnly();
    const result = host.register("exchange-1", KEY_A);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("nothing changed");
    expect(result.stderr).not.toContain(KEY_A);
    chmodSync(host.turndb, 0o644);
    expect(host.rows()).toEqual([listed(KEY_LISTED)]);
  });

  it("refuses to create a table coturn has not", () => {
    const host = fixtureHost();
    host.removeTable();
    const result = host.register("exchange-1", KEY_A);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "alcove-relay.service creates it at its first start",
    );
    expect(existsSync(host.turndb)).toBe(false);
  });

  it("refuses a file that holds no turn_secret table", () => {
    const host = fixtureHost();
    python(
      `import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.execute("DROP TABLE turn_secret")
conn.commit()`,
      [host.turndb],
    );
    const result = host.register("exchange-1", KEY_A);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("has no turn_secret table");
  });
});

describe.skipIf(runningAsRoot)("revoke-exchange.sh", () => {
  it("deletes the exchange's row and its mapping", () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    host.register("exchange-2", KEY_B);
    const result = host.revoke("exchange-1");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(
      `revoked exchange exchange-1 (realm ${REALM})\n`,
    );
    expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_B)].sort());
    expect(host.mapping().map(({ id }) => id)).toEqual(["exchange-2"]);
  });

  it("revokes only the exact id among ids equal as numbers", () => {
    const host = fixtureHost();
    host.register("1", KEY_A);
    host.register("1e0", KEY_B);
    host.register("01", KEY_C);
    const result = host.revoke("01");
    expect(result.status, result.stderr).toBe(0);
    expect(host.mapping().map(({ id }) => id)).toEqual(["1", "1e0"]);
    expect(host.rows()).not.toContain(listed(KEY_C));
  });

  it("refuses an exchange that is not registered", () => {
    const host = fixtureHost();
    const result = host.revoke("exchange-1");
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("exchange-id exchange-1 is not registered");
  });

  it("says so when the exchange's key was already gone from the table", () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    python(
      `import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.execute("DELETE FROM turn_secret WHERE value = ?", (sys.argv[2],))
conn.commit()`,
      [host.turndb, KEY_A],
    );
    const result = host.revoke("exchange-1");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("its key was not in the secrets table");
    expect(host.mapping()).toEqual([]);
  });

  it.each([
    ["read-only", (host) => host.makeTableReadOnly()],
    ["unopenable", (host) => host.makeTableUnopenable()],
  ])("keeps the row and mapping when the table is %s", (_, spoil) => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    spoil(host);
    const result = host.revoke("exchange-1");
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain(KEY_A);
    chmodSync(host.turndb, 0o644);
    expect(host.mapping().map(({ id }) => id)).toEqual(["exchange-1"]);
    expect(host.rows()).toContain(listed(KEY_A));
  });

  it("refuses a registered key given as the id, without printing it", () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    const result = host.revoke(KEY_A);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("exchange-id must");
    expect(result.stderr).not.toContain(KEY_A);
    expect(host.mapping().map(({ id }) => id)).toEqual(["exchange-1"]);
  });
});

describe.skipIf(runningAsRoot)("sweep-exchanges.sh", () => {
  it("revokes a lapsed row and leaves a younger one and one with no lapse", () => {
    const host = fixtureHost();
    host.register("lapsed", KEY_A, "1");
    host.register("young", KEY_B, "1");
    host.register("forever", KEY_C, "none");
    host.stamp("lapsed", nowSeconds() - DAY - 5);
    host.stamp("forever", 1);
    const result = host.sweep();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(
      `revoked exchange lapsed (realm ${REALM}): its registration lapsed\nswept 1 lapsed exchange(s)\n`,
    );
    expect(host.mapping().map(({ id }) => id)).toEqual(["forever", "young"]);
    expect(host.rows()).toEqual(
      [listed(KEY_LISTED), listed(KEY_B), listed(KEY_C)].sort(),
    );
  });

  it("exits 1 and revokes nothing when the table is read-only", () => {
    const host = fixtureHost();
    host.register("lapsed", KEY_A, "1");
    host.stamp("lapsed", 1);
    host.makeTableReadOnly();
    const result = host.sweep();
    expect(result.status).toBe(1);
    chmodSync(host.turndb, 0o644);
    expect(host.mapping().map(({ id }) => id)).toEqual(["lapsed"]);
  });
});

// The module's functions against a temporary table, with the clock given.
const MODULE = `
import json, sys, relay_table
conn = relay_table.open_table(sys.argv[1])
`;

describe.skipIf(runningAsRoot)("relay_table.py", () => {
  it("lapses a row at exactly max-age-days, and not a second before", () => {
    const host = fixtureHost();
    const result = python(
      `${MODULE}
relay_table.register(conn, "${REALM}", "exchange-1", "${KEY_A}", 1, 1000)
early = relay_table.sweep(conn, 1000 + 86400 - 1)
due = relay_table.sweep(conn, 1000 + 86400)
print(json.dumps([early, due]))`,
      [host.turndb],
    );
    expect(result).toEqual([
      [],
      [{ exchange_id: "exchange-1", realm: REALM, key_was_listed: true }],
    ]);
  });

  it("counts a renewal from its own stamp and max age", () => {
    const host = fixtureHost();
    const result = python(
      `${MODULE}
relay_table.register(conn, "${REALM}", "exchange-1", "${KEY_A}", 1, 0)
relay_table.register(conn, "${REALM}", "exchange-1", "${KEY_A}", 2, 86000)
kept = relay_table.sweep(conn, 86000 + 2 * 86400 - 1)
due = relay_table.sweep(conn, 86000 + 2 * 86400)
print(json.dumps([len(kept), len(due)]))`,
      [host.turndb],
    );
    expect(result).toEqual([0, 1]);
  });

  it("returns the registration's lapse as the write's own result", () => {
    const host = fixtureHost();
    const result = python(
      `${MODULE}
lapsing = relay_table.register(conn, "${REALM}", "exchange-1", "${KEY_A}", 30, 0)
forever = relay_table.register(conn, "${REALM}", "exchange-2", "${KEY_B}", None, 0)
print(json.dumps([lapsing, forever, relay_table.describe_registration(lapsing)]))`,
      [host.turndb],
    );
    expect(result[0]).toMatchObject({
      outcome: "registered",
      max_age_days: 30,
      lapses_at: 30 * DAY,
    });
    expect(result[1]).toMatchObject({ max_age_days: null, lapses_at: null });
    expect(result[2]).toContain("at 1970-01-31T00:00:00Z");
  });

  it("rolls the whole registration back when any part of it fails", () => {
    const host = fixtureHost();
    const result = python(
      `${MODULE}
relay_table.register(conn, "${REALM}", "exchange-1", "${KEY_A}", None, 0)
conn.execute("CREATE TRIGGER refuse BEFORE INSERT ON alcove_exchange BEGIN SELECT RAISE(ABORT, 'refused'); END")
try:
    relay_table.register(conn, "${REALM}", "exchange-1", "${KEY_B}", None, 0)
    print(json.dumps("registered"))
except relay_table.TableError as error:
    print(json.dumps(str(error)))`,
      [host.turndb],
    );
    expect(result).toContain("nothing changed");
    expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_A)].sort());
    expect(host.mapping().map(({ key }) => key)).toEqual([KEY_A]);
  });

  it("imports the text mapping an earlier install kept, once", () => {
    const host = fixtureHost();
    const mapFile = join(host.root, "exchange-keys");
    writeFileSync(
      mapFile,
      `old-1 ${KEY_A} 1790000000 30\nold-2 ${KEY_B}\nold-3 ${KEY_C} 1790000000 -\n`,
    );
    const env = { ...host.env };
    const first = spawnSync(
      "python3",
      [join(relay, "relay_table.py"), "import-mapping", mapFile],
      { encoding: "utf8", env: { ...env, ALCOVE_RELAY_REALM: REALM } },
    );
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain("imported 3 exchange(s)");
    const again = spawnSync(
      "python3",
      [join(relay, "relay_table.py"), "import-mapping", mapFile],
      { encoding: "utf8", env: { ...env, ALCOVE_RELAY_REALM: REALM } },
    );
    expect(again.stdout).toContain("imported 0 exchange(s)");
    expect(again.stdout).toContain("3 already registered");
    expect(host.mapping().map(({ id, days }) => [id, days])).toEqual([
      ["old-1", 30],
      ["old-2", null],
      ["old-3", null],
    ]);
    expect(host.mapping()[0].at).toBe(1790000000);
    expect(host.rows()).toEqual(
      [listed(KEY_LISTED), listed(KEY_A), listed(KEY_B), listed(KEY_C)].sort(),
    );
  });

  it("skips a legacy row under verify.sh's prefix and reports the count", () => {
    const host = fixtureHost();
    const mapFile = join(host.root, "exchange-keys");
    writeFileSync(mapFile, `old-1 ${KEY_A}\nalcove-verify-a ${KEY_B}\n`);
    const result = spawnSync(
      "python3",
      [join(relay, "relay_table.py"), "import-mapping", mapFile],
      { encoding: "utf8", env: { ...host.env, ALCOVE_RELAY_REALM: REALM } },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("imported 1 exchange(s)");
    expect(result.stdout).toMatch(
      /skipped 1 row\(s\) under verify\.sh's 'alcove-verify-' prefix/,
    );
    expect(host.mapping().map(({ id }) => id)).toEqual(["old-1"]);
    expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_A)].sort());
  });

  it("refuses a malformed mapping line without printing it", () => {
    const host = fixtureHost();
    const mapFile = join(host.root, "exchange-keys");
    writeFileSync(mapFile, `old-1 ${KEY_A}\n${KEY_B}\n`);
    const result = spawnSync(
      "python3",
      [join(relay, "relay_table.py"), "import-mapping", mapFile],
      { encoding: "utf8", env: { ...host.env, ALCOVE_RELAY_REALM: REALM } },
    );
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("line 2 of the mapping");
    expect(result.stderr).not.toMatch(HEX64);
    expect(host.mapping()).toEqual([]);
  });

  const nowSeconds = () => Math.floor(Date.now() / 1000);
  it.each([
    [
      "a stamp later than now",
      () => `old-2 ${KEY_B} ${nowSeconds() + 86400} 30`,
      "later than now",
    ],
    [
      "a stamp past a 64-bit integer",
      () => `old-2 ${KEY_B} 99999999999999999999 30`,
      "later than now",
    ],
  ])("refuses the whole mapping on %s", (_, line, reason) => {
    const host = fixtureHost();
    const mapFile = join(host.root, "exchange-keys");
    writeFileSync(mapFile, `old-1 ${KEY_A} 1790000000 30\n${line()}\n`);
    const result = spawnSync(
      "python3",
      [join(relay, "relay_table.py"), "import-mapping", mapFile],
      { encoding: "utf8", env: { ...host.env, ALCOVE_RELAY_REALM: REALM } },
    );
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("line 2 of the mapping");
    expect(result.stderr).toContain(reason);
    expect(result.stderr).not.toMatch(HEX64);
    expect(host.mapping()).toEqual([]);
    expect(host.rows()).toEqual([listed(KEY_LISTED)]);
  });

  it("counts a line by its newline, not a form feed inside it", () => {
    const host = fixtureHost();
    const mapFile = join(host.root, "exchange-keys");
    // The form feed splits "old-2"/KEY_B into two fields just like a space
    // would, so this row still parses; str.splitlines() also treats it as a
    // line break, which would shift the refusal below to "line 4".
    writeFileSync(mapFile, `old-1 ${KEY_A}\nold-2\f${KEY_B}\n${KEY_C}\n`);
    const result = spawnSync(
      "python3",
      [join(relay, "relay_table.py"), "import-mapping", mapFile],
      { encoding: "utf8", env: { ...host.env, ALCOVE_RELAY_REALM: REALM } },
    );
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("line 3 of the mapping");
    expect(result.stderr).not.toMatch(HEX64);
    expect(host.mapping()).toEqual([]);
  });

  it("imports a mapping stamped a moment ago", () => {
    const host = fixtureHost();
    const mapFile = join(host.root, "exchange-keys");
    const stamp = nowSeconds() - 5;
    writeFileSync(mapFile, `old-1 ${KEY_A} ${stamp} 30\n`);
    const result = spawnSync(
      "python3",
      [join(relay, "relay_table.py"), "import-mapping", mapFile],
      { encoding: "utf8", env: { ...host.env, ALCOVE_RELAY_REALM: REALM } },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(host.mapping()).toMatchObject([
      { id: "old-1", at: stamp, days: 30 },
    ]);
    expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_A)].sort());
  });

  it("reports status of a mapping and its row, reading the key from stdin", () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    const status = (id, key) =>
      spawnSync("python3", [join(relay, "relay_table.py"), "status", id], {
        encoding: "utf8",
        env: { ...host.env, ALCOVE_RELAY_REALM: REALM },
        input: `${key}\n`,
      }).status;
    expect(status("exchange-1", KEY_A)).toBe(0);
    expect(status("exchange-1", KEY_B)).toBe(3);
    expect(status("exchange-9", KEY_A)).toBe(4);
  });

  it("exits 2 for status with no realm, apart from the 3 of a key the table does not hold", () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    const status = (realm, key) =>
      spawnSync(
        "python3",
        [join(relay, "relay_table.py"), "status", "exchange-1"],
        {
          encoding: "utf8",
          env: { ...host.env, ALCOVE_RELAY_REALM: realm },
          input: `${key}\n`,
        },
      ).status;
    expect(status("", KEY_A)).toBe(2);
    expect(status(REALM, KEY_B)).toBe(3);
  });

  it.each(REALM_COMMANDS)(
    "refuses %s with no realm, naming the variable, and changes nothing",
    (command) => {
      const host = fixtureHost();
      host.register("exchange-1", KEY_A);
      const before = { rows: host.rows(), mapping: host.mapping() };
      const result = spawnSync(
        "python3",
        [join(relay, "relay_table.py"), ...command.split(" ")],
        {
          encoding: "utf8",
          env: { ...host.env, ALCOVE_RELAY_REALM: "" },
          input: `${KEY_A}\n`,
        },
      );
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(REALM_REFUSAL);
      expect({ rows: host.rows(), mapping: host.mapping() }).toEqual(before);
    },
  );

  it.each(REALM_COMMANDS)(
    "refuses %s with no realm before opening a missing table, and leaves an existing one's bytes alone",
    (command) => {
      const host = fixtureHost();
      const run = (turndb) =>
        spawnSync(
          "python3",
          [join(relay, "relay_table.py"), ...command.split(" ")],
          {
            encoding: "utf8",
            env: {
              ...host.env,
              ALCOVE_RELAY_TURNDB: turndb,
              ALCOVE_RELAY_REALM: "",
            },
            input: `${KEY_A}\n`,
          },
        );
      const missing = join(host.root, "no-such-table");
      const result = run(missing);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(REALM_REFUSAL);
      expect(existsSync(missing)).toBe(false);
      const existing = host.env.ALCOVE_RELAY_TURNDB;
      const before = readFileSync(existing);
      expect(run(existing).status).toBe(2);
      expect(readFileSync(existing).equals(before)).toBe(true);
    },
  );

  it("forgets a mapped key's mapping and row together, and leaves another realm's alone", () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    python(
      `${MODULE}
relay_table.register(conn, "other.example", "exchange-2", "${KEY_B}", None, 0)`,
      [host.turndb],
    );
    const forget = (key) =>
      spawnSync("python3", [join(relay, "relay_table.py"), "forget-key"], {
        encoding: "utf8",
        env: { ...host.env, ALCOVE_RELAY_REALM: REALM },
        input: `${key}\n`,
      });
    const forgotten = forget(KEY_A);
    expect(forgotten.status, forgotten.stderr).toBe(0);
    const untouched = forget(KEY_B);
    expect(untouched.status, untouched.stderr).toBe(0);
    expect(untouched.stdout).toBe(`no row in realm ${REALM} held the key\n`);
    expect(host.mapping().map(({ id, realm }) => [id, realm])).toEqual([
      ["exchange-2", "other.example"],
    ]);
    expect(host.rows()).toEqual(
      [listed(KEY_LISTED), `${KEY_B}[other.example]`].sort(),
    );
  });

  it("forgets a row no exchange maps, by the key on stdin", () => {
    const host = fixtureHost();
    const result = spawnSync(
      "python3",
      [join(relay, "relay_table.py"), "forget-key"],
      {
        encoding: "utf8",
        env: { ...host.env, ALCOVE_RELAY_REALM: REALM },
        input: `${KEY_LISTED}\n`,
      },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(`removed the key's row (realm ${REALM})\n`);
    expect(host.rows()).toEqual([]);
  });
});

describe.skipIf(runningAsRoot)("import-legacy-mapping.sh", () => {
  const legacyFile = (host, name, text) => {
    const file = join(host.root, name);
    writeFileSync(file, text);
    return file;
  };

  it("does nothing on a host with no legacy mapping", () => {
    const host = fixtureHost();
    const result = host.importLegacy(join(host.root, "exchange-keys"));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
    expect(host.mapping()).toEqual([]);
  });

  it("deletes the mapping and its lock once the table reads back every row", () => {
    const host = fixtureHost();
    const mapFile = legacyFile(
      host,
      "exchange-keys",
      `old-1 ${KEY_A} 1790000000 30\nold-2 ${KEY_B}\n`,
    );
    const lock = legacyFile(host, "exchange-keys.lock", "");
    const result = host.importLegacy(mapFile);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("read back: the secrets table accounts");
    expect(result.stdout).toContain(`deleted ${mapFile}`);
    expect(existsSync(mapFile)).toBe(false);
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(`${mapFile}.imported`)).toBe(false);
    expect(host.mapping().map(({ id }) => id)).toEqual(["old-1", "old-2"]);
    expect(host.rows()).toEqual(
      [listed(KEY_LISTED), listed(KEY_A), listed(KEY_B)].sort(),
    );
  });

  it.each([
    ["the table is read-only", 1, (host) => host.makeTableReadOnly()],
    ["the table is unopenable", 1, (host) => host.makeTableUnopenable()],
    ["coturn has not created the table", 1, (host) => host.removeTable()],
  ])(
    "keeps the mapping unchanged and says so when %s",
    (_, status, breakTable) => {
      const host = fixtureHost();
      const text = `old-1 ${KEY_A}\n`;
      const mapFile = legacyFile(host, "exchange-keys", text);
      const lock = legacyFile(host, "exchange-keys.lock", "");
      breakTable(host);
      const result = host.importLegacy(mapFile);
      expect(result.status).toBe(status);
      expect(result.stderr).toContain(`kept ${mapFile}, unchanged`);
      expect(result.stdout).not.toContain("deleted");
      expect(readFileSync(mapFile, "utf8")).toBe(text);
      expect(existsSync(lock)).toBe(true);
    },
  );

  it("keeps a mapping it refuses unchanged", () => {
    const host = fixtureHost();
    const text = `old-1 ${KEY_A}\n${KEY_B}\n`;
    const mapFile = legacyFile(host, "exchange-keys", text);
    const result = host.importLegacy(mapFile);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain(`kept ${mapFile}, unchanged`);
    expect(readFileSync(mapFile, "utf8")).toBe(text);
    expect(host.mapping()).toEqual([]);
  });

  it("keeps the mapping while the table lists one of its keys with no exchange mapping it", () => {
    const host = fixtureHost();
    // A verify run's row is skipped, never mapped; its key is the fixture's
    // unmapped row, so only this file still names it.
    const text = `old-1 ${KEY_A}\nalcove-verify-a ${KEY_LISTED}\n`;
    const mapFile = legacyFile(host, "exchange-keys", text);
    const result = host.importLegacy(mapFile);
    expect(result.status).toBe(4);
    expect(result.stderr).toContain(
      "does not account for 1 row(s) of " +
        `${mapFile} (exchange id(s): alcove-verify-a)`,
    );
    expect(result.stderr).toContain("forget-key");
    expect(result.stderr).toContain(`moved ${mapFile} to ${mapFile}.imported`);
    expect(existsSync(mapFile)).toBe(false);
    expect(readFileSync(`${mapFile}.imported`, "utf8")).toBe(text);
    expect(host.mapping().map(({ id }) => id)).toEqual(["old-1"]);
  });

  it("deletes a mapping an earlier install set aside, without importing it again", () => {
    const host = fixtureHost();
    host.register("old-1", KEY_A);
    const setAside = legacyFile(
      host,
      "exchange-keys.imported",
      `old-1 ${KEY_A}\nold-2 ${KEY_B}\n`,
    );
    const result = host.importLegacy(join(host.root, "exchange-keys"));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`deleted ${setAside}`);
    expect(existsSync(setAside)).toBe(false);
    // old-2 was revoked after the earlier import; it stays revoked.
    expect(host.mapping().map(({ id }) => id)).toEqual(["old-1"]);
    expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_A)].sort());
  });

  it("deletes the lock with a set-aside mapping the table accounts for", () => {
    const host = fixtureHost();
    host.register("old-1", KEY_A);
    const setAside = legacyFile(
      host,
      "exchange-keys.imported",
      `old-1 ${KEY_A}\n`,
    );
    const lock = legacyFile(host, "exchange-keys.lock", "");
    const result = host.importLegacy(join(host.root, "exchange-keys"));
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(setAside)).toBe(false);
    expect(existsSync(lock)).toBe(false);
  });

  it("keeps a set-aside mapping naming a key the table lists unmapped", () => {
    const host = fixtureHost();
    const text = `old-9 ${KEY_LISTED}\n`;
    const setAside = legacyFile(host, "exchange-keys.imported", text);
    const lock = legacyFile(host, "exchange-keys.lock", "");
    const result = host.importLegacy(join(host.root, "exchange-keys"));
    expect(result.status).toBe(4);
    expect(existsSync(lock)).toBe(true);
    expect(result.stderr).toContain("(exchange id(s): old-9)");
    expect(readFileSync(setAside, "utf8")).toBe(text);
    expect(host.mapping()).toEqual([]);
  });

  it("keeps the mapping when two of its rows share a key the import can map to only one", () => {
    const host = fixtureHost();
    const text = `dup-1 ${KEY_A}\ndup-2 ${KEY_A}\n`;
    const mapFile = legacyFile(host, "exchange-keys", text);
    const setAside = `${mapFile}.imported`;
    const imported = host.importLegacy(mapFile);
    expect(imported.status).toBe(4);
    expect(imported.stderr).toContain(
      "does not account for 1 row(s) of " +
        `${mapFile} (exchange id(s): dup-2)`,
    );
    expect(imported.stderr).toContain(`moved ${mapFile} to ${setAside}`);
    expect(existsSync(mapFile)).toBe(false);
    expect(readFileSync(setAside, "utf8")).toBe(text);
    expect(host.mapping().map(({ id }) => id)).toEqual(["dup-1"]);
    // The next run checks the set-aside file rather than importing it.
    const checked = host.importLegacy(mapFile);
    expect(checked.status).toBe(4);
    expect(checked.stderr).toContain(
      "does not account for 1 row(s) of " +
        `${setAside} (exchange id(s): dup-2)`,
    );
    expect(readFileSync(setAside, "utf8")).toBe(text);
    // With the disagreeing row deleted from the file, the check passes.
    writeFileSync(setAside, `dup-1 ${KEY_A}\n`);
    const fixed = host.importLegacy(mapFile);
    expect(fixed.status, fixed.stderr).toBe(0);
    expect(existsSync(setAside)).toBe(false);
    expect(host.mapping().map(({ id }) => id)).toEqual(["dup-1"]);
  });

  it("never imports a file again once its import has landed", () => {
    const host = fixtureHost();
    const mapFile = legacyFile(
      host,
      "exchange-keys",
      `old-1 ${KEY_A}\nold-2 ${KEY_B}\ndup-2 ${KEY_B}\n`,
    );
    const imported = host.importLegacy(mapFile);
    expect(imported.status).toBe(4);
    expect(host.mapping().map(({ id }) => id)).toEqual(["old-1", "old-2"]);
    expect(host.revoke("old-2").status).toBe(0);
    const again = host.importLegacy(mapFile);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).not.toMatch(/^imported /m);
    expect(again.stdout).toContain(`deleted ${mapFile}.imported`);
    // old-2 was revoked after the import; it stays revoked and unlisted.
    expect(host.mapping().map(({ id }) => id)).toEqual(["old-1"]);
    expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_A)].sort());
  });

  it("appends a landed file to a set-aside copy already there", () => {
    const host = fixtureHost();
    host.register("old-1", KEY_A);
    const setAside = legacyFile(
      host,
      "exchange-keys.imported",
      `old-1 ${KEY_A}`,
    );
    const mapFile = legacyFile(
      host,
      "exchange-keys",
      `dup-1 ${KEY_B}\ndup-2 ${KEY_B}\n`,
    );
    const result = host.importLegacy(mapFile);
    expect(result.status).toBe(4);
    expect(existsSync(mapFile)).toBe(false);
    expect(readFileSync(setAside, "utf8")).toBe(
      `old-1 ${KEY_A}\ndup-1 ${KEY_B}\ndup-2 ${KEY_B}\n`,
    );
  });
});

describe("relay_table.py", () => {
  // The relay README states the module runs no container and so never puts a
  // key on a command line. This pins the module's static import surface:
  // Python's own parser lists every import statement, at any depth, and the
  // set must be exactly the modules it uses today; os, the one of them that
  // can start a process, must be imported only as `import os`, with no alias
  // and no `from os import`. The source must not hold getattr on os,
  // __import__, or importlib. A process-starting name read off os by
  // attribute, or code built from a string and run through eval or exec, is
  // outside this check.
  it("imports only modules that start no process", () => {
    const path = join(relay, "relay_table.py");
    const imported = python(
      `import ast, json, sys
tree = ast.parse(open(sys.argv[1], encoding="utf-8").read())
modules, os_aliases, from_os = set(), [], []
for node in ast.walk(tree):
    if isinstance(node, ast.Import):
        for alias in node.names:
            modules.add(alias.name)
            if alias.name == "os" and alias.asname is not None:
                os_aliases.append(alias.asname)
    elif isinstance(node, ast.ImportFrom):
        module = "." * node.level + (node.module or "")
        modules.add(module)
        if module == "os" or module.startswith("os."):
            from_os.extend(alias.name for alias in node.names)
print(json.dumps({"modules": sorted(modules), "osAliases": os_aliases, "fromOs": from_os}))`,
      [path],
    );
    expect(imported.modules).toEqual([
      "datetime",
      "os",
      "re",
      "sqlite3",
      "sys",
      "time",
      "urllib.parse",
    ]);
    expect(imported.osAliases).toEqual([]);
    expect(imported.fromOs).toEqual([]);
    const source = readFileSync(path, "utf8");
    expect(source).not.toMatch(/\bgetattr\s*\(\s*os\b/);
    expect(source).not.toMatch(/__import__|\bimportlib\b/);
  });
});

describe.skipIf(runningAsRoot)(
  "relay_table.py enrollment and proven writes",
  () => {
    // A proves_possession stand-in accepting exactly one key, recording each key
    // it was asked about.
    const HOLDS = `
asked = []
def holds(expected):
    def check(current):
        asked.append(current)
        return current == expected
    return check
def attempt(write):
    try:
        return write()
    except relay_table.ProofRefused as error:
        return {"proof_refused": str(error)}
    except relay_table.Refused as error:
        return {"refused": str(error)}
`;

    it("enrolls an exchange once, accepts the same key again unchanged, and refuses another key", () => {
      const host = fixtureHost();
      const result = python(
        `${MODULE}${HOLDS}
first = relay_table.enroll(conn, "${REALM}", "exchange-1", "${KEY_A}", 30, 0)
same = relay_table.enroll(conn, "${REALM}", "exchange-1", "${KEY_A}", None, 5)
other = attempt(lambda: relay_table.enroll(conn, "${REALM}", "exchange-1", "${KEY_B}", None, 5))
taken = attempt(lambda: relay_table.enroll(conn, "${REALM}", "exchange-2", "${KEY_A}", None, 5))
print(json.dumps([first["outcome"], same, relay_table.describe_registration(same), other, taken]))`,
        [host.turndb],
      );
      const [first, same, described, other, taken] = result;
      expect(first).toBe("registered");
      expect(same).toMatchObject({
        outcome: "unchanged",
        registered_at: 0,
        max_age_days: 30,
      });
      expect(described).toContain(
        "exchange exchange-1 (realm relay.example) is already enrolled with this key; nothing changed",
      );
      expect(other.refused).toContain(
        "exchange-id exchange-1 is already enrolled on this relay with another key",
      );
      expect(taken.refused).toContain(
        "the key is already registered for exchange exchange-1",
      );
      expect(JSON.stringify(result)).not.toMatch(HEX64);
      expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_A)].sort());
      expect(host.mapping()).toEqual([
        { id: "exchange-1", realm: REALM, key: KEY_A, at: 0, days: 30 },
      ]);
    });

    it("rotates under a proof of the held key, and refuses one under any other", () => {
      const host = fixtureHost();
      const result = python(
        `${MODULE}${HOLDS}
relay_table.enroll(conn, "${REALM}", "exchange-1", "${KEY_A}", None, 0)
wrong = attempt(lambda: relay_table.rotate(conn, "${REALM}", "exchange-1", "${KEY_C}", None, 5, holds("${KEY_B}")))
rotated = relay_table.rotate(conn, "${REALM}", "exchange-1", "${KEY_B}", 7, 10, holds("${KEY_A}"))["outcome"]
stale = attempt(lambda: relay_table.rotate(conn, "${REALM}", "exchange-1", "${KEY_C}", None, 20, holds("${KEY_A}")))
print(json.dumps([wrong, rotated, stale, asked]))`,
        [host.turndb],
      );
      const [wrong, rotated, stale, asked] = result;
      expect(wrong.proof_refused).toBe(
        "the request's proof does not verify against the key exchange exchange-1 holds on this relay",
      );
      expect(rotated).toBe("replaced");
      expect(stale.proof_refused).toBeDefined();
      expect(asked).toEqual([KEY_A, KEY_A, KEY_B]);
      expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_B)].sort());
      expect(host.mapping()).toEqual([
        { id: "exchange-1", realm: REALM, key: KEY_B, at: 10, days: 7 },
      ]);
    });

    it("renews the row when the rotation names the key already held", () => {
      const host = fixtureHost();
      const result = python(
        `${MODULE}${HOLDS}
relay_table.enroll(conn, "${REALM}", "exchange-1", "${KEY_A}", 1, 0)
first = relay_table.rotate(conn, "${REALM}", "exchange-1", "${KEY_B}", 30, 10, holds("${KEY_A}"))
second = relay_table.rotate(conn, "${REALM}", "exchange-1", "${KEY_B}", 30, 20, holds("${KEY_B}"))
print(json.dumps([first["outcome"], second["outcome"]]))`,
        [host.turndb],
      );
      expect(result).toEqual(["replaced", "renewed"]);
      expect(host.mapping()).toEqual([
        { id: "exchange-1", realm: REALM, key: KEY_B, at: 20, days: 30 },
      ]);
    });

    it("refuses a proven write to an exchange not enrolled, asking for no proof", () => {
      const host = fixtureHost();
      const result = python(
        `${MODULE}${HOLDS}
rotated = attempt(lambda: relay_table.rotate(conn, "${REALM}", "exchange-1", "${KEY_A}", None, 0, holds("${KEY_A}")))
revoked = attempt(lambda: relay_table.revoke_with_proof(conn, "exchange-1", holds("${KEY_A}")))
print(json.dumps([rotated, revoked, asked]))`,
        [host.turndb],
      );
      for (const refusal of result.slice(0, 2)) {
        expect(refusal.refused).toBe(
          "exchange-id exchange-1 is not enrolled on this relay; enroll it with the relay-owner token",
        );
      }
      expect(result[2]).toEqual([]);
      expect(host.rows()).toEqual([listed(KEY_LISTED)]);
    });

    it("accepts a proof only on an exact True, not any truthy answer", () => {
      const host = fixtureHost();
      const result = python(
        `${MODULE}${HOLDS}
relay_table.enroll(conn, "${REALM}", "exchange-1", "${KEY_A}", None, 0)
print(json.dumps(attempt(lambda: relay_table.rotate(conn, "${REALM}", "exchange-1", "${KEY_B}", None, 5, lambda current: b"mac"))))`,
        [host.turndb],
      );
      expect(result.proof_refused).toBeDefined();
      expect(host.mapping().map(({ key }) => key)).toEqual([KEY_A]);
    });

    it("revokes under a proof of the held key, and refuses one under any other", () => {
      const host = fixtureHost();
      const result = python(
        `${MODULE}${HOLDS}
relay_table.enroll(conn, "${REALM}", "exchange-1", "${KEY_A}", None, 0)
wrong = attempt(lambda: relay_table.revoke_with_proof(conn, "exchange-1", holds("${KEY_B}")))
kept = [row[0] for row in conn.execute("SELECT key FROM alcove_exchange")]
revoked = relay_table.revoke_with_proof(conn, "exchange-1", holds("${KEY_A}"))
print(json.dumps([wrong, kept, revoked]))`,
        [host.turndb],
      );
      expect(result[0].proof_refused).toBeDefined();
      expect(result[1]).toEqual([KEY_A]);
      expect(result[2]).toEqual({
        exchange_id: "exchange-1",
        realm: REALM,
        key_was_listed: true,
      });
      expect(host.rows()).toEqual([listed(KEY_LISTED)]);
      expect(host.mapping()).toEqual([]);
    });

    it("lets only one of two rotations proven under the same key succeed", () => {
      const host = fixtureHost();
      // Rotation A holds the write lock inside its proof check while rotation B
      // starts on a second connection; B's check must not run until A commits,
      // and must then see A's key.
      const result = python(
        `${MODULE}
import threading, time
relay_table.enroll(conn, "${REALM}", "exchange-1", "${KEY_A}", None, 0)
a_checking, release_a = threading.Event(), threading.Event()
asked, outcome = {"a": [], "b": []}, {}
def check(name, pause):
    def run(current):
        asked[name].append(current)
        if pause:
            a_checking.set()
            release_a.wait(10)
        return current == "${KEY_A}"
    return run
def rotate(name, key, pause):
    own = relay_table.open_table(sys.argv[1])
    try:
        outcome[name] = relay_table.rotate(own, "${REALM}", "exchange-1", key, None, 1, check(name, pause))["outcome"]
    except relay_table.ProofRefused:
        outcome[name] = "proof refused"
    finally:
        own.close()
a = threading.Thread(target=rotate, args=("a", "${KEY_B}", True))
b = threading.Thread(target=rotate, args=("b", "${KEY_C}", False))
a.start()
a_checking.wait(10)
b.start()
time.sleep(0.5)
b_checked_while_a_held_lock = len(asked["b"]) > 0
release_a.set()
a.join()
b.join()
print(json.dumps([outcome, asked, b_checked_while_a_held_lock]))`,
        [host.turndb],
      );
      const [outcome, asked, bCheckedEarly] = result;
      expect(outcome).toEqual({ a: "replaced", b: "proof refused" });
      expect(asked).toEqual({ a: [KEY_A], b: [KEY_B] });
      expect(bCheckedEarly).toBe(false);
      expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_B)].sort());
      expect(host.mapping().map(({ key }) => key)).toEqual([KEY_B]);
    });
  },
);

describe("render-config.sh and the secrets table", () => {
  it("renders the table and no static secret when the host holds none", () => {
    const host = fixtureHost();
    const result = host.render();
    expect(result.status, result.stderr).toBe(0);
    const settings = host
      .conf()
      .split("\n")
      .filter((line) => !line.startsWith("#"));
    expect(settings).toContain("use-auth-secret");
    expect(settings).toContain("userdb=/var/lib/coturn/turndb");
    // coturn listens on loopback behind the 443 front, and takes UDP and
    // relays on the private address the helper printed.
    expect(settings).toContain("listening-ip=127.0.0.1");
    expect(settings).toContain("aux-server=10.0.0.5:3478");
    expect(settings).toContain("relay-ip=10.0.0.5");
    expect(settings).toContain("external-ip=192.0.2.10/10.0.0.5");
    expect(settings.some((line) => line.startsWith("static-auth-secret"))).toBe(
      false,
    );
  });

  it("renders the static secret beside the table when the host holds one", () => {
    const host = fixtureHost();
    writeFileSync(host.secretFile, "c".repeat(64));
    const result = host.render();
    expect(result.status, result.stderr).toBe(0);
    expect(host.conf()).toContain(`static-auth-secret=${"c".repeat(64)}\n`);
    expect(host.conf()).toContain("userdb=/var/lib/coturn/turndb\n");
  });

  it("has coturn answer STUN alone only while the relays are paused", () => {
    const host = fixtureHost();
    const renders = () => {
      const result = host.render();
      expect(result.status, result.stderr).toBe(0);
      return { conf: host.conf(), stdout: result.stdout };
    };
    const open = renders();
    expect(open.conf).not.toContain("stun-only");
    expect(open.stdout).not.toContain("paused");
    host.budget({ sent: 10, paused: true });
    const paused = renders();
    expect(paused.conf).toBe(`${open.conf}\nstun-only\n`);
    expect(paused.stdout).toContain(
      "STUN only: the relays are paused at the daily traffic budget",
    );
    host.budget({ sent: 5, paused: false });
    expect(renders()).toEqual(open);
  });
});

// install.sh fills these in when it renders the two units that run as the
// relay image's account; a unit that still names a placeholder, or one of the
// two missing its sandbox, would start as root or unconfined.
describe("the units that run as the relay image's account", () => {
  const unit = (name) => readFileSync(join(relay, name), "utf8");
  const directives = (text) =>
    text
      .split("\n")
      .filter((line) => /^[A-Z][A-Za-z]+=/.test(line))
      .filter(
        (line) =>
          !/^(Description|Documentation|After|Wants|ConditionPathExists|Type|ExecStart|Restart|RestartSec|WantedBy|EnvironmentFile|LoadCredential|StandardInput)=/.test(
            line,
          ),
      );

  it("run as the image's uid and gid, which install.sh renders into both", () => {
    const install = readFileSync(join(relay, "install.sh"), "utf8");
    for (const name of [
      "alcove-relay-registrar.service",
      "alcove-relay-sweep.service",
    ]) {
      expect(unit(name)).toContain("User=__ALCOVE_RELAY_IMAGE_UID__\n");
      expect(unit(name)).toContain("Group=__ALCOVE_RELAY_IMAGE_GID__\n");
      expect(install).toContain(name);
    }
    expect(install).toContain("s/__ALCOVE_RELAY_IMAGE_UID__/$IMAGE_UID/g");
    expect(install).toContain("s/__ALCOVE_RELAY_IMAGE_GID__/$IMAGE_GID/g");
  });

  it("carry the same sandbox, the sweep adding only its lack of a network", () => {
    const registrar = directives(unit("alcove-relay-registrar.service"));
    const sweep = directives(unit("alcove-relay-sweep.service"));
    expect(sweep.filter((line) => !registrar.includes(line))).toEqual([
      "PrivateNetwork=true",
      "RestrictAddressFamilies=AF_UNIX",
    ]);
    expect(registrar.filter((line) => !sweep.includes(line))).toEqual([
      "RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX",
    ]);
    for (const line of [
      "NoNewPrivileges=true",
      "ProtectSystem=strict",
      "ReadWritePaths=/var/lib/alcove-relay",
      "ProtectControlGroups=true",
      "CapabilityBoundingSet=",
    ]) {
      expect(registrar).toContain(line);
    }
  });

  // render-config.sh writes coturn's configuration, static-auth-secret
  // included, under this directory, owned by the account the registrar runs
  // as; the token and certificate reach the registrar as credentials.
  it("hides the directory coturn's rendered configuration is in from the registrar", () => {
    const render = readFileSync(join(relay, "render-config.sh"), "utf8");
    const etc = /^ETC=(\S+)$/m.exec(render)[1];
    expect(render).toContain(
      'OUT="${ALCOVE_RELAY_CONF:-$ETC/turnserver.conf}"',
    );
    const registrar = unit("alcove-relay-registrar.service");
    const inaccessible = [...registrar.matchAll(/^InaccessiblePaths=(.*)$/gm)];
    expect(inaccessible.map((match) => match[1])).toEqual([etc]);
    for (const credential of [
      "registrar-token",
      "fullchain.pem",
      "privkey.pem",
    ]) {
      expect(registrar).toMatch(
        new RegExp(`^LoadCredential=${credential}:`, "m"),
      );
    }
    expect(registrar).toMatch(
      /^EnvironmentFile=\/etc\/alcove-relay\/relay\.env$/m,
    );
  });
});
