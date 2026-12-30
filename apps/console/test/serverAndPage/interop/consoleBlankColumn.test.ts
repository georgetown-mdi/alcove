import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

import {
  cliEntry,
  expectCliSucceeded,
  startCli,
} from "@alcove/testkit/cliParty";
import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { loadCSVFile } from "@alcove/csv/file";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";
import { waitFor } from "@alcove/testkit/waitFor";

import { JobManager } from "@jobs/jobManager";
import { authoringStateFromDocument } from "@console/loadedConfig";
import { failureFor } from "@exchange/runFailure";
import { openMountedConfiguration } from "@jobs/configLoad";
import { relayedTerminalErrorOf } from "@psi/jobClient/serverJobExchangeDriver";

import { awaitJobSucceeded } from "../../utils/jobFixtures";

import type { ExchangeErrorCategory } from "@alcove/cli-contract";
import type { JobZeroSetupFiledropIntent } from "@alcove/console-job-api/intentSchemas";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { RunFailure } from "@exchange/runFailure";

// A column the keys match on, blank in every row, through the console's job
// manager and the built CLI: what stops the run, what the page makes of it, and
// what the mark that allows it reaches.

const DEADLINE_MS = 150_000;
const INPUT = "clients.csv";
const POLL_INTERVAL_MS = 20;

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

let folder: string;
let shared: string;

beforeEach(() => {
  folder = scratchDir("marks-console");
  shared = scratchDir("marks-shared");
});

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown();
  cleanup();
});

function consoleManager(): JobManager {
  const manager = new JobManager({
    dataRoot: folder,
    binaryPath: cliEntry,
    jobInputDir: folder,
    jobRendezvousDir: shared,
  });
  managers.push(manager);
  return manager;
}

const quoted = (field: string): string => `"${field.replaceAll('"', '""')}"`;

/** An input whose `blank` columns hold no value in any row. */
function csvWith(blank: ReadonlyArray<string>): string {
  const header = [...blank, "first_name", "last_name", "date_of_birth"];
  const people = [
    ["Ann", "Lee", "1980-01-02"],
    ["Bob", "Ray", "1975-03-04"],
  ];
  return [
    header,
    ...people.map((person) => [...blank.map(() => ""), ...person]),
  ]
    .map((row) => `${row.map(quoted).join(",")}\n`)
    .join("");
}

/** The columns of the console's input, as its file picker reads them. */
async function inputColumns(): Promise<Array<string>> {
  const { meta } = await loadCSVFile(
    fs.createReadStream(path.join(folder, INPUT)),
  );
  return meta.fields ?? [];
}

/** What the page shows of the failure job `id` ended on. */
async function failureOf(
  manager: JobManager,
  id: string,
  columns?: ReadonlyArray<string>,
): Promise<RunFailure> {
  await waitFor(() => manager.getJob(id)?.terminal != null, {
    timeoutMs: DEADLINE_MS,
    message: "the run reached no terminal event",
  });
  const event = manager
    .getJob(id)!
    .events.map((entry) => entry.event)
    .filter(({ type }) => type === "error")
    .at(-1);
  if (event === undefined) throw new Error("the run reported no error");
  return failureFor(
    event.category as ExchangeErrorCategory,
    relayedTerminalErrorOf(event),
    {
      ...manager.getJobView(id)!.configuration,
      ...(columns !== undefined ? { inputColumns: columns } : {}),
    },
  );
}

const quickIntent = (
  overrides: Partial<JobZeroSetupFiledropIntent> = {},
): JobZeroSetupFiledropIntent => ({
  mode: "zeroSetup",
  channel: "filedrop",
  inputFile: { name: INPUT },
  eventStream: true,
  ...overrides,
  options: { pollIntervalMs: POLL_INTERVAL_MS, ...overrides.options },
});

/** The text of every file below `root`. */
function everythingIn(root: string): string {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      fs.readFileSync(path.join(entry.parentPath, entry.name), "latin1"),
    )
    .join("\n");
}

describe("a quick exchange over a blank column", () => {
  const PHONE = "Home Phone";
  const SETTING = /Home Phone|blank/i;

  test(
    "stops and names it, then runs with it marked and tells the partner nothing",
    async () => {
      fs.writeFileSync(path.join(folder, INPUT), csvWith([PHONE]));
      const manager = consoleManager();
      const stopped = await manager.createJob(quickIntent());
      const failure = await failureOf(manager, stopped, await inputColumns());
      expect(failure).toMatchObject({
        title: "A column used for matching is blank",
        blankColumns: [{ name: PHONE, type: "phone_number" }],
        retry: "offered",
      });
      expect(failure.message).toContain(
        'Correct the input file, or tick "May be blank" below, then try again.',
      );
      expect(fs.readdirSync(shared)).toEqual([]);
      await manager.deleteJob(stopped);

      const partnerFolder = scratchDir("marks-partner");
      fs.writeFileSync(
        path.join(partnerFolder, "input.csv"),
        "phone,first_name,last_name,date_of_birth\n" +
          "415-555-2671,Ann,Lee,1980-01-02\n" +
          "415-555-2672,Cy,Haddad,1962-07-08\n",
      );
      const marked = await manager.createJob(
        quickIntent({
          allowedBlankColumns: [PHONE],
          options: {
            retainFiles: true,
            timestampInFilename: true,
            locklessRendezvous: true,
          },
        }),
      );
      const partner = await startCli({
        args: [
          `file://${shared}`,
          "input.csv",
          "out/",
          "--identity",
          "Agency B",
          "--retain-files",
        ],
        cwd: partnerFolder,
        timeoutMs: DEADLINE_MS,
      });
      expectCliSucceeded(partner, "the partner's quick exchange");
      await awaitJobSucceeded(manager, marked, DEADLINE_MS);

      // Every message either party sent is still in the shared folder.
      const messages = everythingIn(shared);
      expect(messages).toContain("first_name");
      expect(messages).not.toMatch(SETTING);
      expect(everythingIn(partnerFolder)).not.toMatch(SETTING);
      expect(
        partner.output.split("\n").filter((line) => SETTING.test(line)),
      ).toEqual([]);
    },
    3 * DEADLINE_MS,
  );
});

describe("a quick exchange over a column of last four digits", () => {
  test.each(["8924", "***-**-8924"])(
    "%s stops it and is said to be what the column holds",
    async (value) => {
      fs.writeFileSync(
        path.join(folder, INPUT),
        "ssn,first_name,last_name,date_of_birth\n" +
          `,Ann,Lee,1980-01-02\n${value},Bob,Ray,1975-03-04\n`,
      );
      const manager = consoleManager();
      const columns = await inputColumns();
      const id = await manager.createJob(quickIntent());
      const failure = await failureOf(manager, id, columns);
      expect(failure).toMatchObject({
        title: "A column used for matching holds only the last four digits",
        blankColumns: [{ name: "ssn", type: "ssn", lastFourOnly: true }],
        retry: "offered",
      });
      expect(failure.message).toContain(
        "so the keys that need the full number would find nothing",
      );
      expect(failure.message).toContain('tick "May be blank" below');
      expect(JSON.stringify(manager.getJob(id)!.events)).not.toContain("8924");
      expect(fs.readdirSync(shared)).toEqual([]);
      await manager.deleteJob(id);

      const marked = await manager.createJob(
        quickIntent({
          allowedBlankColumns: ["ssn"],
          options: { peerTimeoutMs: 1000 },
        }),
      );
      expect((await failureOf(manager, marked, columns)).message).toMatch(
        /partner did not/i,
      );
    },
    2 * DEADLINE_MS,
  );
});

// A name an argument parser, a shell or YAML could read as something else. The
// CSV reader takes a line break out of a name.
const ODD_NAMES = [
  "ssn, last four",
  '"ssn"',
  "'ssn'",
  'the "ssn"',
  "-ssn",
  "--config-file=ssn",
  "ssn=1",
  " ssn ",
  "ssn: yes # no",
  "back\\slash",
  "S\u00f6zialnummer \u{1f4c7}",
  "a line\nbreak",
];

describe("the mark on an oddly named column", () => {
  test(
    "reaches a quick exchange as one argument a name",
    async () => {
      fs.writeFileSync(path.join(folder, INPUT), csvWith(ODD_NAMES));
      const names = (await inputColumns()).slice(0, ODD_NAMES.length);
      expect(names.at(-1)).toBe("a linebreak");
      const manager = consoleManager();
      const run = async (allowedBlankColumns: Array<string>) => {
        const id = await manager.createJob(
          quickIntent({
            allowedBlankColumns,
            options: { peerTimeoutMs: 1000 },
          }),
        );
        const { message, reportedCause } = await failureOf(manager, id);
        await manager.deleteJob(id);
        return `${message} ${reportedCause}`;
      };
      // The CLI refuses a name the input does not have, so a run past that
      // check read every name as it stands in the file.
      expect(await run([...names, "ssn"])).toMatch(
        /names a column the input file does not have.*: ssn\./s,
      );
      expect(await run(names)).toMatch(/partner did not/i);
    },
    2 * DEADLINE_MS,
  );

  test.each(ODD_NAMES)(
    "%j reaches the alcove.yaml of an invitation, whose run it lets go on",
    async (raw) => {
      fs.writeFileSync(path.join(folder, INPUT), csvWith([raw]));
      const columns = await inputColumns();
      const [name] = columns;
      const metadata: Metadata = [
        { name, type: "ssn", role: "linkage", isPayload: false },
        ...inferMetadata(columns.slice(1), []),
      ];
      const settings = {
        channel: "filedrop" as const,
        side: "inviter" as const,
        inputFile: { name: INPUT },
        linkageTerms: getDefaultLinkageTerms("Agency A", metadata),
        metadata,
        options: { pollIntervalMs: POLL_INTERVAL_MS, peerTimeoutMs: 1000 },
      };
      const manager = consoleManager();
      const runOf = async (marks: { allowedBlankColumns?: Array<string> }) => {
        const minted = await manager.mintInvitation({
          ...settings,
          ...marks,
          lifetimeSeconds: 3600,
        });
        const token = await decodeInvitation(minted.token);
        const document = parseYaml(
          fs.readFileSync(path.join(folder, "alcove.yaml"), "utf8"),
        ) as Record<string, unknown>;
        const opened = openMountedConfiguration(folder).response.document;
        const id = await manager.createJob({
          ...settings,
          ...marks,
          sharedSecret: token.sharedSecret,
        });
        const failure = await failureOf(manager, id, columns);
        await manager.deleteJob(id);
        for (const file of ["alcove.yaml", ".alcove.key"])
          fs.rmSync(path.join(folder, file));
        return { token, document, opened, failure };
      };

      const stopped = await runOf({});
      expect(stopped.failure.blankColumns).toEqual([{ name, type: "ssn" }]);
      expect(stopped.document).not.toHaveProperty("allowed_blank_columns");

      const marked = await runOf({ allowedBlankColumns: [name] });
      expect(marked.document["allowed_blank_columns"]).toEqual([name]);
      expect(
        authoringStateFromDocument(marked.opened!).allowedBlankColumns,
      ).toEqual([name]);
      expect(marked.failure.blankColumns).toBeUndefined();
      expect(marked.failure.message).toMatch(/partner did not/i);
      // The invitation is the same with the mark and without it.
      expect({
        ...marked.token,
        sharedSecret: stopped.token.sharedSecret,
        expires: stopped.token.expires,
      }).toEqual(stopped.token);
    },
    4 * DEADLINE_MS,
  );
});
