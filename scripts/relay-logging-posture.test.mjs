import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Holds turnserver.conf.tmpl's logging settings to the posture in
// docs/notes/webrtc-relay-deployment.md (What the relay host keeps). It reads
// the template, not a running coturn.

const here = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = resolve(here, "..", "infra/relay/turnserver.conf.tmpl");

const LOGGING =
  /^(log-|syslog|[Vv]erbose$|[Vv]$|prometheus|redis-statsdb|no-stdout-log|new-log-timestamp|simple-log)/;
const ALLOWED = [
  "log-file",
  "prometheus",
  "prometheus-address",
  "prometheus-port",
];

const directives = () =>
  readFileSync(TEMPLATE, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [name, ...value] = line.split("=");
      return { name: name.trim(), value: value.join("=").trim() };
    });

describe("turnserver.conf.tmpl logging", () => {
  // coturn 4.19.1 also writes a line it logs before reading log-file to a file
  // under /var/tmp, so log-file comes before every other setting.
  it("logs to stdout, set as the first directive", () => {
    expect(directives()[0]).toEqual({ name: "log-file", value: "stdout" });
  });

  it("sets no logging directive beyond the documented ones", () => {
    // Verbose logging writes per-session lines, and username labels put each
    // credential's username in the metrics.
    const logging = directives()
      .map(({ name }) => name)
      .filter((name) => LOGGING.test(name));
    expect(logging.sort()).toEqual([...ALLOWED].sort());
  });
});

describe("turnserver.conf.tmpl metrics endpoint", () => {
  // coturn listens on every address where none is named.
  it("listens on loopback only", () => {
    expect(
      directives().filter(({ name }) => name === "prometheus-address"),
    ).toEqual([{ name: "prometheus-address", value: "127.0.0.1" }]);
  });
});

describe("journal retention", () => {
  const root = resolve(here, "..");
  const read = (path) => readFileSync(resolve(root, path), "utf8");
  const DROPIN = "infra/relay/journald-alcove-relay.conf";
  const DAYS = /^(\d+)day$/;

  const setting = (name) => {
    const match = read(DROPIN).match(new RegExp(`^${name}=(.*)$`, "m"));
    expect(match, name).not.toBeNull();
    return match[1].trim();
  };
  const days = (name) => {
    const match = setting(name).match(DAYS);
    expect(match, `${name} is a whole number of days`).not.toBeNull();
    return Number(match[1]);
  };

  it("keeps a persistent journal", () => {
    expect(setting("Storage")).toBe("persistent");
  });

  it("is installed by install.sh into journald's drop-in directory", () => {
    const install = read("infra/relay/install.sh");
    expect(install).toContain('"$HERE/journald-alcove-relay.conf"');
    expect(install).toContain(
      "JOURNALD_DROPIN=/etc/systemd/journald.conf.d/alcove-relay.conf",
    );
  });

  it("is stated where the docs name it as the retention after the newest entry in a file", () => {
    const retention = days("MaxRetentionSec");
    for (const doc of [
      "docs/notes/webrtc-relay-deployment.md",
      "PRIVACY.md",
      "docs/SERVICE_FACT_SHEET.md",
    ]) {
      const stated = [
        ...read(doc).matchAll(
          /about (\d+) days after the newest entry in its file/g,
        ),
      ].map((match) => Number(match[1]));
      expect(stated, doc).not.toEqual([]);
      expect([...new Set(stated)], doc).toEqual([retention]);
    }
  });
});
