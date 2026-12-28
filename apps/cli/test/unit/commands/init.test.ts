import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import type { Arguments } from "yargs";
import YAML from "yaml";
import {
  ExchangeSpecSchema,
  parseExchangeSpec,
} from "@alcove/core/config/exchangeSpec";
import { safeParseMetadata } from "@alcove/linkage-terms/metadata";
import { StandardizationSchema } from "@alcove/linkage-terms/standardizationSchema";
import { linkageKeyIsLessCertain } from "@alcove/core/consent/lessCertainKey";
import {
  DEFAULT_LINKAGE_RULE_SET,
  getDefaultLinkageTerms,
} from "@alcove/standardization/builtInLinkageTerms";
import { UsageError } from "@alcove/errors/errors";
import {
  getDiagnosticSink,
  getLogger,
  setDiagnosticSink,
} from "@alcove/untrusted-text/logger";

import {
  FIELD_DOCS,
  FILEDROP_FIELD_DOCS,
  INFERRED_SECTIONS_HINT,
  OPTIONAL_SECTIONS,
  PLACEHOLDER_FILEDROP_PATH,
  PLACEHOLDER_SFTP_PATH,
  renderConfigTemplate,
  SFTP_FIELD_DOCS,
} from "../../../src/configTemplate";
import {
  buildTemplateData,
  decideOverwrite,
  handler as initHandler,
  INIT_URL_UNREADABLE,
  INIT_WEBRTC_REFUSED,
  resolveInitPositionals,
  templateConnection,
} from "../../../src/commands/init";
import { buildDataSpec } from "../../../src/dataSpec";
import { loadInputRows } from "../../../src/inputRows";
import {
  IDENTITY_PROMPT_PREAMBLE,
  INIT_IDENTITY_QUESTION,
  optionalIdentity,
  PLACEHOLDER_IDENTITY,
  resolveIdentity,
  resolveInvitationIdentity,
} from "../../../src/partyIdentity";
import { captureStdio } from "../../loggingTestSupport";
import { platformAbsolutePath, platformFileUrl } from "../../platformPaths";
import { streamOf, ttyStream, withStdin } from "../../stdinStream";
import { captureProcessExit } from "../../exitCapture";
import { setPlatform } from "../../stubPlatform";

// Both terminal reads are mocked so the handler's interactive branches are
// deterministic -- neither the overwrite confirmation nor the identity question
// drives a real readline over the test runner's stdin; everything else stays
// real.
vi.mock("../../../src/util/prompt", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/util/prompt")
  >("../../../src/util/prompt");
  return { ...actual, promptConfirm: vi.fn(), promptFreeText: vi.fn() };
});
const { promptConfirm, promptFreeText } =
  await import("../../../src/util/prompt");
const promptConfirmMock = vi.mocked(promptConfirm);
const promptFreeTextMock = vi.mocked(promptFreeText);

// writeFileOwnerOnly is wrapped in a spy that delegates to the real impl, so most
// tests write for real and the fail-closed test can force a FileExistsError (the
// post-decision race) without an actual filesystem race.
vi.mock("@alcove/party-files/fileUtils", async () => {
  const actual = await vi.importActual<
    typeof import("@alcove/party-files/fileUtils")
  >("@alcove/party-files/fileUtils");
  return { ...actual, writeFileOwnerOnly: vi.fn(actual.writeFileOwnerOnly) };
});
const { writeFileOwnerOnly, FileExistsError } =
  await import("@alcove/party-files/fileUtils");
const writeFileOwnerOnlyMock = vi.mocked(writeFileOwnerOnly);

const log = getLogger("init");
log.setLevel("silent");

const tmpDirs: string[] = [];
function scratchDir(): string {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-init-"));
  tmpDirs.push(dir);
  return dir;
}

const SAMPLE_CSV =
  "first_name,last_name,dob,ssn,member_id\n" +
  "Alice,Smith,1990-01-02,123456789,M-1\n";

beforeEach(() => {
  // An unanswered question by default: the identity prompt resolves blank, which
  // is the placeholder-writing path every test that is not about the question
  // itself expects, whatever the runner's own stdin reports.
  promptFreeTextMock.mockResolvedValue("");
});

afterEach(() => {
  for (const dir of tmpDirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
  promptConfirmMock.mockReset();
  promptFreeTextMock.mockReset();
  // Clear call history but keep writeFileOwnerOnly delegating to the real impl
  // (a mockReset would strip that and silently no-op every later write).
  writeFileOwnerOnlyMock.mockClear();
  vi.restoreAllMocks();
});

// --- renderConfigTemplate: a no-input template -------------------------------

test("renderConfigTemplate: the receive list is left unset, with a note saying the first run fills it", async () => {
  const template = renderConfigTemplate(
    await buildTemplateData(undefined, "Org"),
  );
  const parsed = parseExchangeSpec(YAML.parse(template));
  expect(parsed.linkageTerms.payload?.receive).toBeUndefined();
  expect(template).toContain(
    "# payload.receive is not set: the first exchange sets it to the payload",
  );
});

test("renderConfigTemplate: every exchange-spec section is represented", async () => {
  const template = renderConfigTemplate(
    await buildTemplateData(undefined, "Org"),
  );

  // The drift guard: every top-level ExchangeSpec section must appear in the
  // template, active or commented. A new section added to the schema fails this
  // until the template documents it (the spec-sync requirement in the issue).
  for (const camelKey of Object.keys(ExchangeSpecSchema.shape)) {
    const snakeKey = camelKey.replace(/([A-Z])/g, (m) => `_${m.toLowerCase()}`);
    expect(template, `section ${snakeKey} missing from template`).toContain(
      `${snakeKey}:`,
    );
  }
  // Opt-in sections that have no default are commented out, not active.
  expect(template).toContain("# authentication:");
  expect(template).toContain("# signing:");
  expect(template).toContain("# retention_disposition:");
  expect(template).toContain("# expected_partner_deduplicate:");
  // With no input file, metadata/standardization are documented as commented
  // examples rather than written active.
  expect(template).toContain("# metadata:");
  expect(template).toContain("# standardization:");
});

test("renderConfigTemplate: defaults are pre-filled and the active body parses", async () => {
  const data = await buildTemplateData(undefined, "Org");
  const template = renderConfigTemplate(data);

  // Comments are stripped on parse, so the active body must round-trip through
  // the live schema -- this is what catches a structural drift in the sections
  // init writes.
  const parsed = parseExchangeSpec(YAML.parse(template));
  expect(parsed.connection.channel).toBe("sftp");
  expect(parsed.linkageTerms.linkageStrategy).toBe("cascade");
  expect(parsed.linkageTerms.algorithm).toBe("psi");
  // No input: metadata/standardization are not written active.
  expect(parsed.metadata).toBeUndefined();
  expect(parsed.standardization).toBeUndefined();
  // Default connection options are present and pre-filled.
  expect(template).toContain("server_connect_timeout_ms: 30000");
  expect(template).toContain("port: 22");
  // Shown commented out: written active, it would replace the wait a run sets
  // from the record counts.
  expect(template).toContain("# inactivity_timeout_ms: 3600000\n");
  expect(parsed.connection.options?.inactivityTimeoutMs).toBeUndefined();
});

test("renderConfigTemplate: the delimiter init was given is written into the template", async () => {
  // The run that names a delimiter leaves it in the file, so the recurring
  // `alcove exchange` that file governs reads and writes by it with no flag.
  const template = renderConfigTemplate(
    await buildTemplateData(undefined, "Org", DEFAULT_LINKAGE_RULE_SET, "|"),
  );
  expect(parseExchangeSpec(YAML.parse(template)).csvDelimiter).toBe("|");

  // A tab is written as the character, and parses back as one.
  const tabbed = renderConfigTemplate(
    await buildTemplateData(undefined, "Org", DEFAULT_LINKAGE_RULE_SET, "\t"),
  );
  expect(parseExchangeSpec(YAML.parse(tabbed)).csvDelimiter).toBe("\t");

  // A run that names none writes no active key, leaving the commented example
  // the no-input template already documents.
  const none = renderConfigTemplate(await buildTemplateData(undefined, "Org"));
  expect(parseExchangeSpec(YAML.parse(none)).csvDelimiter).toBeUndefined();
});

test("renderConfigTemplate: the template holds the built-in keys and no rule-set citation", async () => {
  const template = renderConfigTemplate(
    await buildTemplateData(undefined, "Org", DEFAULT_LINKAGE_RULE_SET),
  );
  const parsed = parseExchangeSpec(YAML.parse(template));
  expect(parsed.linkageTerms.linkageKeys).toEqual(
    DEFAULT_LINKAGE_RULE_SET.linkageKeys,
  );
  expect(parsed.linkageTerms).not.toHaveProperty("linkageRuleSet");
  expect(template).not.toContain("linkage_rule_set");
});

test("renderConfigTemplate: an input file populates metadata and standardization", async () => {
  const dir = scratchDir();
  const file = path.join(dir, "in.csv");
  fs.writeFileSync(file, SAMPLE_CSV);
  const data = await buildTemplateData(file, "Org");
  const template = renderConfigTemplate(data);

  const parsed = parseExchangeSpec(YAML.parse(template));
  expect(parsed.metadata).toBeDefined();
  expect(parsed.standardization).toBeDefined();
  // The inferred linkage fields reflect the CSV's columns.
  expect(parsed.linkageTerms.linkageFields.map((f) => f.name)).toContain("ssn");
  expect(parsed.metadata?.some((m) => m.name === "ssn")).toBe(true);
  expect(parsed.standardization?.some((s) => s.output === "ssn")).toBe(true);
});

test("renderConfigTemplate: every FIELD_DOCS entry lands a comment in the document", async () => {
  // With an input file all documented sections (including metadata and
  // standardization) are present, so every FIELD_DOCS path must resolve and its
  // comment must appear. commentKey no-ops on a miss, so this guards against a
  // renamed field silently dropping its inline documentation.
  const dir = scratchDir();
  const file = path.join(dir, "in.csv");
  fs.writeFileSync(file, SAMPLE_CSV);
  const template = renderConfigTemplate(await buildTemplateData(file, "Org"));
  for (const { path: docPath, lines } of [...FIELD_DOCS, ...SFTP_FIELD_DOCS]) {
    expect(template, `comment for ${docPath.join(".")} missing`).toContain(
      lines[0],
    );
  }
});

test("the linkage-keys help names the keys each narrower choice deletes", () => {
  const help = FIELD_DOCS.find(
    ({ path: docPath }) => docPath.join(".") === "linkage_terms.linkage_keys",
  )!.lines.join(" ");
  const bands = new Map(
    (DEFAULT_LINKAGE_RULE_SET.ruleBands ?? []).map((band) => [band.rule, band]),
  );
  const shippedAt95 = DEFAULT_LINKAGE_RULE_SET.linkageKeys.filter(
    (key) => bands.get(key.name)!.band === 95,
  );
  const listed = (names: string[]) =>
    `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
  const isLessCertain = (key: (typeof shippedAt95)[number]) =>
    linkageKeyIsLessCertain(key, DEFAULT_LINKAGE_RULE_SET.linkageFields);
  const lessCertain = shippedAt95
    .filter((key) => isLessCertain(key))
    .map((key) => key.name);
  const others = shippedAt95
    .filter((key) => !isLessCertain(key))
    .map((key) => key.name);
  expect(lessCertain).toHaveLength(3);
  expect(help).toContain(`alone: ${listed(lessCertain)}.`);
  expect(help).toContain(`delete those three and ${listed(others)}.`);
  expect(help).toContain(
    "delete those three keys when your files cover many people.",
  );
  expect(help).toContain(
    "A file of one age group, such as one school class, counts as covering " +
      "many people, because its members share birth years.",
  );
  expect(help).not.toMatch(/state or one|metropolitan|wider area/);
});

test("renderConfigTemplate: a filedrop block gets its own field comments and parses", () => {
  const template = renderConfigTemplate(
    { linkageTerms: getDefaultLinkageTerms("Org") },
    { channel: "filedrop", path: "/mnt/share/drop" },
  );
  for (const { path: docPath, lines } of FILEDROP_FIELD_DOCS)
    expect(template, `comment for ${docPath.join(".")} missing`).toContain(
      lines[0],
    );
  expect(template).not.toContain(SFTP_FIELD_DOCS[0]!.lines[0]);
  expect(parseExchangeSpec(YAML.parse(template)).connection).toMatchObject({
    channel: "filedrop",
    path: "/mnt/share/drop",
  });
});

test("renderConfigTemplate: undeclared input columns are listed as commented entries", async () => {
  const dir = scratchDir();
  const file = path.join(dir, "in.csv");
  fs.writeFileSync(
    file,
    "first_name,last_name,dob,score,free text\nA,B,1990-01-02,5,x\n",
  );
  const data = await buildTemplateData(file, "Org");
  expect(data.undeclaredColumns).toEqual(["score", "free text"]);
  const template = renderConfigTemplate(data);
  const active = parseExchangeSpec(YAML.parse(template));
  expect(active.metadata?.map((column) => column.name)).not.toContain("score");
  expect(template).toContain("  # - name: score\n");
  expect(template).toContain("  # - name: free text\n");
  expect(template).toContain("No column above is your record identifier.");
  expect(template).toContain(
    "To use one of the\n  # columns listed below as your record identifier, uncomment its entry\n  # and set its role to identifier; set is_payload to false as well to\n  # keep it from your partner.",
  );
});

test("renderConfigTemplate: with an identifier, the undeclared columns are not offered as one", async () => {
  const dir = scratchDir();
  const file = path.join(dir, "in.csv");
  fs.writeFileSync(file, "case_id,first_name,dob,score\n7,A,1990-01-02,5\n");
  const data = await buildTemplateData(file, "Org");
  expect(data.undeclaredColumns).toEqual(["score"]);
  const template = renderConfigTemplate(data);
  expect(template).toContain("not declared above");
  expect(template).not.toContain("record identifier");
});

test("renderConfigTemplate: with an identifier and another id column undeclared, the comment says how to use the other", async () => {
  const dir = scratchDir();
  const file = path.join(dir, "in.csv");
  fs.writeFileSync(
    file,
    "case_id,Record ID,first_name,dob\n7,8,A,1990-01-02\n",
  );
  const data = await buildTemplateData(file, "Org");
  expect(data.undeclaredColumns).toEqual(["Record ID"]);
  const template = renderConfigTemplate(data);
  expect(template).toContain(
    "case_id above is your record identifier. To use Record ID instead,\n  # uncomment its entry, set its role to identifier (and is_payload to\n  # false to keep it from your partner), and set the role of\n  # case_id above to ignored.",
  );
  expect(template).not.toContain("No column above");
});

test("renderConfigTemplate: a common ID that is the file's only id is not reported as no record identifier", async () => {
  const dir = scratchDir();
  const file = path.join(dir, "in.csv");
  fs.writeFileSync(
    file,
    "Medicaid ID,first_name,last_name,dob,score\n7,A,B,1990-01-02,5\n",
  );
  const data = await buildTemplateData(file, "Org");
  expect(data.undeclaredColumns).toEqual(["score"]);
  const template = renderConfigTemplate(data);
  expect(template).toContain("not declared above");
  expect(template).not.toContain("No column above");
  expect(
    parseExchangeSpec(YAML.parse(template)).metadata?.find(
      (column) => column.name === "Medicaid ID",
    ),
  ).toMatchObject({ type: "common_id", role: "linkage", isPayload: false });
});

test("renderConfigTemplate: a record number ahead of an id column is offered as the other identifier", async () => {
  const dir = scratchDir();
  const file = path.join(dir, "in.csv");
  fs.writeFileSync(
    file,
    "case_number,client_id,first_name,dob\n7,8,A,1990-01-02\n",
  );
  const data = await buildTemplateData(file, "Org");
  expect(data.undeclaredColumns).toEqual(["case_number"]);
  const template = renderConfigTemplate(data);
  expect(template).toContain(
    "client_id above is your record identifier. To use case_number instead,",
  );
});

test("renderConfigTemplate: no input file lists no undeclared columns", async () => {
  const data = await buildTemplateData(undefined, "Org");
  expect(data.undeclaredColumns).toBeUndefined();
  expect(renderConfigTemplate(data)).not.toContain("not declared above");
});

test("the commented metadata/standardization hint is valid when uncommented", () => {
  // An operator who follows the no-input hint to hand-author these sections must
  // get a config the loader accepts. Drop the leading prose, un-comment the YAML
  // example, and validate each half against the real schema -- this guards the
  // class of bug where a commented example is syntactically fine but
  // schema-invalid (e.g. metadata missing the required is_payload).
  const lines = INFERRED_SECTIONS_HINT.split("\n");
  const start = lines.findIndex((l) => /^#\s*metadata:/.test(l));
  expect(start).toBeGreaterThanOrEqual(0);
  const yaml = lines
    .slice(start)
    .map((l) => l.replace(/^#\s?/, ""))
    .join("\n");
  const parsed = YAML.parse(yaml) as {
    metadata: unknown;
    standardization: unknown;
  };
  expect(safeParseMetadata(parsed.metadata).success).toBe(true);
  expect(() =>
    StandardizationSchema.parse(parsed.standardization),
  ).not.toThrow();
});

test("every commented OPTIONAL section is valid when uncommented", async () => {
  // The opt-in sections are documented as commented YAML; an operator who
  // enables one must get a loadable config. Un-comment each example, merge it
  // onto the active base, and validate against the production schema -- the same
  // guard the metadata/standardization hint has, extended to these so a future
  // schema change (e.g. a new required field, or a strictObject rejecting a
  // typo) cannot drift the examples to invalid without a failing test.
  const base = YAML.parse(
    renderConfigTemplate(await buildTemplateData(undefined, "Org")),
  ) as Record<string, unknown>;
  for (const key of [
    "authentication",
    "signing",
    "retention_disposition",
    "include_own_columns",
    "expected_partner_deduplicate",
  ]) {
    const section = YAML.parse(
      uncommentOptionalSection(OPTIONAL_SECTIONS, key),
    ) as Record<string, unknown>;
    // Guard against a vacuous pass: the extraction must actually yield the
    // section, or merging nothing onto a valid base would parse regardless.
    expect(section?.[key], `${key} not extracted`).toBeDefined();
    expect(
      () => parseExchangeSpec({ ...base, ...section }),
      `${key} invalid when uncommented`,
    ).not.toThrow();
  }
});

test("the commented sections nested under an active block are valid when uncommented", async () => {
  // These examples sit inside a block the template already writes active, so
  // each is merged into that block rather than beside it, and the parsed value
  // is asserted so an extraction that yields nothing cannot pass.
  const base = YAML.parse(
    renderConfigTemplate(await buildTemplateData(undefined, "Org")),
  ) as Record<string, Record<string, unknown>>;
  const nested = (paragraphMarker: string, key: string) =>
    YAML.parse(
      uncommentOptionalSection(OPTIONAL_SECTIONS, key, paragraphMarker),
    ) as Record<string, Record<string, unknown>>;

  const webrtc = nested("channel: webrtc", "connection");
  const webrtcSpec = parseExchangeSpec({
    ...base,
    connection: webrtc.connection,
  });
  expect(webrtcSpec.connection).toMatchObject({
    channel: "webrtc",
    role: "inviter",
    server: { key: "peerjs" },
    stun: ["stun:stun.example.org:3478"],
    turn: [
      { url: "turns:relay.example.org:443?transport=tcp" },
      { provider: "cloudflare", keyId: "REPLACE_WITH_CLOUDFLARE_TURN_KEY_ID" },
    ],
    allowedRelays: ["relay.example.org", "turn.cloudflare.com"],
  });

  const agreement = nested("legal_agreement:", "linkage_terms");
  const agreementSpec = parseExchangeSpec({
    ...base,
    linkage_terms: { ...base.linkage_terms, ...agreement.linkage_terms },
  });
  expect(agreementSpec.linkageTerms.legalAgreement).toEqual({
    reference: "MOU-2025-0042",
    purpose: "Audit and evaluation of the State tutoring program",
    expirationDate: "2027-12-31",
  });
});

// --- buildTemplateData: inference --------------------------------------------

test("buildTemplateData: no input yields the default linkage terms only", async () => {
  const data = await buildTemplateData(undefined, "Org");
  expect(data.metadata).toBeUndefined();
  expect(data.standardization).toBeUndefined();
  expect(data.linkageTerms.identity).toBe("Org");
  expect(data.linkageTerms.linkageKeys.length).toBeGreaterThan(0);
});

test("buildTemplateData: the bounded read infers the same terms (incl. DOB format) as a full read", async () => {
  // The acceptance constraint: init's lighter read must author terms identical to
  // a full read of the same file. Use a non-default DOB format (MM/DD/YYYY) so the
  // date inference is doing real work, and pin metadata, linkage fields, the
  // standardization, and the inferred DOB format -- comparing init's path against
  // buildDataSpec over a full loadInputRows of the same file.
  const dir = scratchDir();
  const file = path.join(dir, "in.csv");
  fs.writeFileSync(
    file,
    "first_name,last_name,dob,ssn\n" +
      "Alice,Smith,03/14/1990,123456789\n" +
      "Bob,Jones,11/02/1985,234567891\n",
  );
  const data = await buildTemplateData(file, "Org");
  const full = buildDataSpec({
    identity: "Org",
    rows: await loadInputRows(file),
  });

  expect(data.metadata).toEqual(full.metadata);
  expect(data.linkageTerms.linkageFields).toEqual(
    full.linkageTerms.linkageFields,
  );
  expect(data.standardization).toEqual(full.standardization);
  const parseDate = (data.standardization ?? [])
    .flatMap((s) => s.steps ?? [])
    .find((s) => s.function === "parse_date");
  expect(
    (parseDate?.params as { inputFormat?: string } | undefined)?.inputFormat,
  ).toBe("MM/DD/YYYY");
});

test("buildTemplateData: an MMDDYYYY column's padding step is written and read back", async () => {
  const dir = scratchDir();
  const file = path.join(dir, "in.csv");
  fs.writeFileSync(
    file,
    "first_name,last_name,dob,ssn\n" +
      "Alice,Smith,3141990,123456789\n" +
      "Bob,Jones,11021985,234567891\n",
  );
  const data = await buildTemplateData(file, "Org");
  const written = parseExchangeSpec(
    YAML.parse(renderConfigTemplate(data)),
  ).standardization;

  expect(written).toEqual(data.standardization);
  expect(
    written
      ?.find((transformation) => transformation.input === "dob")
      ?.steps?.slice(2, 4),
  ).toMatchObject([
    { function: "pad_left", params: { length: 8 } },
    { function: "parse_date", params: { inputFormat: "MMDDYYYY" } },
  ]);
});

test("buildTemplateData: the header this read changed is named by position", async () => {
  // init's bounded read applies the same header sanitation as the exchange
  // reads, so the config it authors names the sanitized column. The operator is
  // told which position changed before that config is written, by the same line
  // the other CLI reads use -- and the name itself stays out of it.
  const dir = scratchDir();
  const file = path.join(dir, "in.csv");
  // U+202E RLO inside the last_name header, written as an escape so a fixture
  // about invisible characters is readable.
  fs.writeFileSync(
    file,
    "first_name,la\u202est_name,dob,ssn\n" +
      "Alice,Smith,1990-01-02,123456789\n",
  );
  const logged: Array<string> = [];
  const previousSink = getDiagnosticSink();
  const inputLog = getLogger("input");
  const previousLevel = inputLog.getLevel();
  let names: Array<string> | undefined;
  try {
    setDiagnosticSink((_method, _prefix, args) => {
      logged.push(args.map((arg) => String(arg)).join(" "));
    });
    inputLog.setLevel("info");
    const data = await buildTemplateData(file, "Org");
    names = data.metadata?.map((column) => column.name);
  } finally {
    setDiagnosticSink(previousSink);
    inputLog.setLevel(previousLevel);
  }

  expect(names).toContain("last_name");
  const line = logged.find((entry) =>
    entry.includes("invisible control characters"),
  );
  expect(line).toBeDefined();
  expect(line).toContain("column 2");
  expect(line).not.toContain("last_name");
  expect(line).not.toContain("\u202e");
});

test("buildTemplateData: a header the strip emptied names the removal", async () => {
  // A column whose whole name is direction characters comes back unnamed. The
  // read resolves rather than refusing under the parse, so the operator gets the
  // strip notice first and then a refusal naming the removal -- not the
  // trailing-comma cause, which is not what happened to their header.
  const dir = scratchDir();
  const file = path.join(dir, "in.csv");
  // U+202E RLO then U+2069 PDI, written as escapes so a fixture about invisible
  // characters is readable.
  fs.writeFileSync(file, "id,\u202e\u2069,city\n1,x,Springfield\n");
  const logged: Array<string> = [];
  const previousSink = getDiagnosticSink();
  const inputLog = getLogger("input");
  const previousLevel = inputLog.getLevel();
  let refusal: unknown;
  try {
    setDiagnosticSink((_method, _prefix, args) => {
      logged.push(args.map((arg) => String(arg)).join(" "));
    });
    inputLog.setLevel("info");
    refusal = await buildTemplateData(file, "Org").then(
      () => undefined,
      (error: unknown) => error,
    );
  } finally {
    setDiagnosticSink(previousSink);
    inputLog.setLevel(previousLevel);
  }

  expect(refusal).toBeInstanceOf(UsageError);
  const message = (refusal as Error).message;
  expect(message).toContain("input column 2 has an empty name");
  expect(message).toContain("nothing but invisible control characters");
  expect(message).not.toContain("trailing delimiter");
  const line = logged.find((entry) =>
    entry.includes("invisible control characters"),
  );
  expect(line).toBeDefined();
  expect(line).toContain("column 2");
});

test("buildTemplateData: `-` reads the CSV from stdin", async () => {
  const data = await withStdin(streamOf(SAMPLE_CSV), () =>
    buildTemplateData("-", "Org"),
  );
  expect(data.metadata?.map((m) => m.name)).toContain("ssn");
});

test("buildTemplateData: `-` at an interactive terminal with nothing piped is a usage error", async () => {
  await withStdin(ttyStream(), async () => {
    await expect(buildTemplateData("-", "Org")).rejects.toBeInstanceOf(
      UsageError,
    );
    await expect(buildTemplateData("-", "Org")).rejects.toThrow(/stdin/);
  });
});

test("buildTemplateData: an unreadable input file is a usage error (exit 64)", async () => {
  await expect(
    buildTemplateData("/nonexistent/alcove-init-input.csv", "Org"),
  ).rejects.toBeInstanceOf(UsageError);
});

// --- resolveInitPositionals --------------------------------------------------

test("resolveInitPositionals: no positional, a file, and `-` all resolve", () => {
  expect(resolveInitPositionals([])).toEqual({});
  expect(resolveInitPositionals(["data.csv"])).toEqual({ input: "data.csv" });
  expect(resolveInitPositionals(["-"])).toEqual({ input: "-" });
});

test("resolveInitPositionals: a leading URL is the connection, then the input", () => {
  const resolved = resolveInitPositionals(["sftp://h/drop", "data.csv"]);
  expect(resolved.url?.href).toBe("sftp://h/drop");
  expect(resolved.input).toBe("data.csv");
  expect(resolveInitPositionals(["file:///mnt/drop"]).input).toBeUndefined();
});

test("resolveInitPositionals: a further positional is a usage error", () => {
  expect(() => resolveInitPositionals(["data.csv", "out.csv"])).toThrow(
    UsageError,
  );
  expect(() =>
    resolveInitPositionals(["sftp://h/drop", "data.csv", "out.csv"]),
  ).toThrow(
    "too many arguments for alcove init; usage: alcove init [options] [URL] " +
      "[INPUT_FILE]",
  );
});

test.each(["C:/data/in.csv", "C:\\data\\in.csv", "c:/in.csv"])(
  "resolveInitPositionals: a Windows drive path %s is the input file, not a URL",
  (drivePath) => {
    expect(resolveInitPositionals([drivePath])).toEqual({ input: drivePath });
    expect(resolveInitPositionals(["sftp://h/drop", drivePath])).toMatchObject({
      input: drivePath,
    });
  },
);

test("resolveInitPositionals: an unparsable scheme-prefixed URL is refused without echo", () => {
  for (const bad of [
    "sftp://user:pwDISTINCT7@ho st/x",
    "sftp://user:pwDISTINCT7@host:99999/x",
  ]) {
    let message = "";
    try {
      resolveInitPositionals([bad]);
    } catch (error) {
      expect(error).toBeInstanceOf(UsageError);
      message = (error as Error).message;
    }
    expect(message).toBe(INIT_URL_UNREADABLE);
    expect(message).not.toContain("pwDISTINCT7");
  }
});

test.each([
  ["a file URL naming a remote host", "file://remote/pwDISTINCT7"],
  ["an sftp URL naming no host", "sftp:///pwDISTINCT7"],
  ["a single slash after the scheme", "sftp:/user:pwDISTINCT7@host/x"],
  [
    "a single slash after an upper-case scheme",
    "SFTP:/user:pwDISTINCT7@host/x",
  ],
])(
  "handler: %s is refused (exit 64) without echoing the argument",
  async (_label, url) => {
    onTestFinished(setPlatform("linux"));
    const dir = scratchDir();
    const logFile = path.join(dir, "init.log");
    const exit = captureProcessExit();
    const written: Array<string> = [];
    const capture = (chunk: unknown): boolean => {
      written.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture as never);
    vi.spyOn(process.stderr, "write").mockImplementation(capture as never);

    await expect(
      initHandler(
        argvFor({
          args: [url],
          "config-file": path.join(dir, "alcove.yaml"),
          "log-file": logFile,
          "log-level": "info",
        }),
      ),
    ).rejects.toThrow("exit:64");

    expect(exit).toHaveBeenCalledWith(64);
    for (const text of [written.join(""), fs.readFileSync(logFile, "utf8")])
      expect(text).not.toContain("pwDISTINCT7");
    expect(fs.readFileSync(logFile, "utf8")).toContain("could not use the URL");
  },
);

test("handler: a URL password beginning with @ is refused and nothing is written", async () => {
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  const logFile = path.join(dir, "init.log");
  const exit = captureProcessExit();

  const stderr: Array<string> = [];
  vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
    stderr.push(String(chunk));
    return true;
  }) as never);

  await expect(
    initHandler(
      argvFor({
        args: ["sftp://alice:%40pwDISTINCT7@h/drop"],
        "config-file": configFile,
        "log-file": logFile,
        "log-level": "info",
      }),
    ),
  ).rejects.toThrow("exit:64");

  expect(exit).toHaveBeenCalledWith(64);
  expect(fs.existsSync(configFile)).toBe(false);
  const logged = fs.readFileSync(logFile, "utf8");
  expect(logged).toContain(
    "the password in the URL begins with @, so it cannot be stored in the " +
      "configuration file",
  );
  expect(logged).toContain('password: "@./sftp-password.txt"');
  expect(logged).not.toContain("pwDISTINCT7");
  expect(stderr.join("")).not.toContain("pwDISTINCT7");
});

test("templateConnection: on Windows a network share URL fills the folder", () => {
  onTestFinished(setPlatform("win32"));
  expect(
    templateConnection(new URL("file://server/share/drop"), undefined),
  ).toEqual({ channel: "filedrop", path: "\\\\server\\share\\drop" });
});

test("templateConnection: a URL connectionFromURL refuses is reported without the URL", () => {
  onTestFinished(setPlatform("linux"));
  let message = "";
  try {
    templateConnection(new URL("file://remote/pwDISTINCT7"), undefined);
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    message = (error as Error).message;
  }
  expect(message).toContain("three slashes");
  expect(message).not.toContain("pwDISTINCT7");
  expect(message).not.toContain("got:");
});

// --- templateConnection ------------------------------------------------------

test("templateConnection: an sftp URL fills every field but the credential", () => {
  expect(
    templateConnection(
      new URL("sftp://alice@sftp.example.org/drop"),
      undefined,
    ),
  ).toEqual({
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      port: 22,
      username: "alice",
      path: "/drop",
    },
  });
});

test("templateConnection: a URL with no directory names the login directory", () => {
  const connection = templateConnection(new URL("ssh://bob@h:2200"), "sftp");
  expect(connection).toEqual({
    channel: "sftp",
    server: { host: "h", port: 2200, username: "bob" },
  });
});

test("templateConnection: a URL with no user keeps the username placeholder", () => {
  const connection = templateConnection(new URL("sftp://h/drop"), undefined);
  expect(connection.channel === "sftp" && connection.server.username).toBe(
    "REPLACE_WITH_SSH_USERNAME",
  );
});

test("templateConnection: a file URL and --channel filedrop write a filedrop block", () => {
  expect(
    templateConnection(platformFileUrl("/mnt/share/drop"), undefined),
  ).toEqual({
    channel: "filedrop",
    path: platformAbsolutePath("/mnt/share/drop"),
  });
  expect(templateConnection(undefined, "filedrop")).toEqual({
    channel: "filedrop",
    path: PLACEHOLDER_FILEDROP_PATH,
  });
});

test("templateConnection: no URL and no channel is the sftp placeholder block", () => {
  const connection = templateConnection(undefined, undefined);
  expect(connection.channel === "sftp" && connection.server.path).toBe(
    PLACEHOLDER_SFTP_PATH,
  );
  expect(templateConnection(undefined, "sftp")).toEqual(connection);
});

test("templateConnection: webrtc, an unknown channel, and a mismatch are refused", () => {
  expect(() => templateConnection(new URL("wss://h/peers"), undefined)).toThrow(
    INIT_WEBRTC_REFUSED,
  );
  expect(() => templateConnection(undefined, "webrtc")).toThrow(
    INIT_WEBRTC_REFUSED,
  );
  expect(() => templateConnection(undefined, "ftp")).toThrow(
    "unknown --channel ftp",
  );
  expect(() =>
    templateConnection(new URL("sftp://h/drop"), "filedrop"),
  ).toThrow("does not match the URL");
});

test("templateConnection: a URL password is written into the server block as given", () => {
  expect(
    templateConnection(new URL("sftp://alice:p%40ss@h/drop"), undefined),
  ).toEqual({
    channel: "sftp",
    server: {
      host: "h",
      port: 22,
      username: "alice",
      path: "/drop",
      password: "p@ss",
    },
  });
});

// --- decideOverwrite ---------------------------------------------------------

test("decideOverwrite: a free path is a create, without prompting", async () => {
  const dir = scratchDir();
  const confirm = vi.fn(async () => true);
  const decision = await decideOverwrite(path.join(dir, "alcove.yaml"), {
    interactive: true,
    confirm,
  });
  expect(decision).toBe("create");
  expect(confirm).not.toHaveBeenCalled();
});

test("decideOverwrite: an existing path is an overwrite on an interactive yes", async () => {
  const dir = scratchDir();
  const target = path.join(dir, "alcove.yaml");
  fs.writeFileSync(target, "old\n");
  const decision = await decideOverwrite(target, {
    interactive: true,
    confirm: async () => true,
  });
  expect(decision).toBe("overwrite");
});

test("decideOverwrite: declining preserves the file (skip)", async () => {
  const dir = scratchDir();
  const target = path.join(dir, "alcove.yaml");
  fs.writeFileSync(target, "old\n");
  const decision = await decideOverwrite(target, {
    interactive: true,
    confirm: async () => false,
  });
  expect(decision).toBe("skip");
});

test("decideOverwrite: an existing path with no interactive prompt fails closed (exit 64)", async () => {
  const dir = scratchDir();
  const target = path.join(dir, "alcove.yaml");
  fs.writeFileSync(target, "old\n");
  await expect(
    decideOverwrite(target, { interactive: false, confirm: async () => true }),
  ).rejects.toBeInstanceOf(UsageError);
});

// --- handler -----------------------------------------------------------------

// The handler applies its --log-level to every logger, so a run leaves the
// command's diagnostics on stderr unless it is asked for silence; default to
// silence here to keep the suite's output clean, and let a case that reads the
// command's own message override the level and capture stderr.
function argvFor(overrides: Record<string, unknown>): Arguments {
  return {
    _: [],
    $0: "alcove",
    "log-level": "silent",
    ...overrides,
  } as unknown as Arguments;
}

test("handler: writes a parseable template and no key file, then exits 0", async () => {
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  const exit = captureProcessExit();

  await initHandler(argvFor({ "config-file": configFile }));

  expect(exit).not.toHaveBeenCalled();
  expect(fs.existsSync(configFile)).toBe(true);
  // No key file is created by init.
  expect(fs.readdirSync(dir)).toEqual(["alcove.yaml"]);
  // The written file is a valid config skeleton.
  parseExchangeSpec(YAML.parse(fs.readFileSync(configFile, "utf8")));
});

test("handler: the identity it writes unasked is one no resolver accepts", async () => {
  // The drift tie, read off the written file rather than off the constant: the
  // template's own bytes have to be what the guard refuses, or a template
  // hand-edited everywhere but this field mints an invitation under it. Run
  // against a non-interactive stdin, which is what leaves the field unasked.
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  captureProcessExit();

  await withStdin(streamOf(""), () =>
    initHandler(argvFor({ "config-file": configFile })),
  );

  const written = parseExchangeSpec(
    YAML.parse(fs.readFileSync(configFile, "utf8")),
  );
  const identity = written.linkageTerms.identity;
  expect(identity).toBeDefined();
  expect(() => resolveIdentity(identity)).toThrow(UsageError);
  expect(() => optionalIdentity(identity)).toThrow(UsageError);
  expect(() => resolveInvitationIdentity(identity, configFile)).toThrow(
    UsageError,
  );

  // A template written WITH --identity has the operator's own label, and
  // that one resolves -- the guard refuses the placeholder, not the field.
  const named = path.join(dir, "named.yaml");
  await withStdin(streamOf(""), () =>
    initHandler(
      argvFor({ "config-file": named, identity: "Jane Smith, Agency A" }),
    ),
  );
  const namedTerms = parseExchangeSpec(
    YAML.parse(fs.readFileSync(named, "utf8")),
  ).linkageTerms;
  expect(resolveInvitationIdentity(namedTerms.identity, named)).toBe(
    "Jane Smith, Agency A",
  );
});

test("handler: at a terminal with no --identity, it asks and writes the answer", async () => {
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  promptFreeTextMock.mockResolvedValue("  Jane Smith, Agency A  ");
  const exit = captureProcessExit();
  const { stdoutWrites, stderrWrites, restore } = captureStdio();

  await withStdin(ttyStream(), () =>
    initHandler(argvFor({ "config-file": configFile })),
  );

  restore();
  expect(exit).not.toHaveBeenCalled();
  expect(promptFreeTextMock).toHaveBeenCalledTimes(1);
  expect(promptFreeTextMock).toHaveBeenCalledWith(INIT_IDENTITY_QUESTION);
  // Why Alcove asks rather than naming the party itself, on the terminal the
  // question is asked on -- and never on stdout, which holds result data.
  expect(stderrWrites.join("")).toContain(IDENTITY_PROMPT_PREAMBLE);
  expect(stdoutWrites.join("")).toBe("");
  const { identity } = parseExchangeSpec(
    YAML.parse(fs.readFileSync(configFile, "utf8")),
  ).linkageTerms;
  // Trimmed as a flag value is, and a label the resolvers take: the answer the
  // operator typed is what a later `alcove invite` over this file mints under.
  expect(identity).toBe("Jane Smith, Agency A");
  expect(resolveInvitationIdentity(identity, configFile)).toBe(
    "Jane Smith, Agency A",
  );
});

test("handler: with no terminal it asks nothing and writes the placeholder", async () => {
  // The unattended path -- a pipe, a container run without -t, CI -- is
  // untouched by the question: nothing is asked and the scaffold has the
  // placeholder, so a scripted init behaves as it did before there was a prompt.
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  const exit = captureProcessExit();

  await withStdin(streamOf(""), () =>
    initHandler(argvFor({ "config-file": configFile })),
  );

  expect(exit).not.toHaveBeenCalled();
  expect(promptFreeTextMock).not.toHaveBeenCalled();
  expect(
    parseExchangeSpec(YAML.parse(fs.readFileSync(configFile, "utf8")))
      .linkageTerms.identity,
  ).toBe(PLACEHOLDER_IDENTITY);
});

test("handler: --identity at a terminal is answered by the flag, not a question", async () => {
  // The flag stays the scripted path: supplying it is what keeps the question
  // from being asked, terminal or not.
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  const exit = captureProcessExit();

  await withStdin(ttyStream(), () =>
    initHandler(argvFor({ "config-file": configFile, identity: "Agency A" })),
  );

  expect(exit).not.toHaveBeenCalled();
  expect(promptFreeTextMock).not.toHaveBeenCalled();
  expect(
    parseExchangeSpec(YAML.parse(fs.readFileSync(configFile, "utf8")))
      .linkageTerms.identity,
  ).toBe("Agency A");
});

test("handler: a blank answer leaves the placeholder to fill in by hand", async () => {
  // Blank is absence, not a label -- and init's answer to absence is the
  // scaffold it has always written, so an operator who has not settled the
  // wording still gets a template rather than a refusal.
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  promptFreeTextMock.mockResolvedValue("   ");
  const exit = captureProcessExit();
  const { restore } = captureStdio();

  await withStdin(ttyStream(), () =>
    initHandler(argvFor({ "config-file": configFile })),
  );

  restore();
  expect(exit).not.toHaveBeenCalled();
  expect(promptFreeTextMock).toHaveBeenCalledTimes(1);
  expect(
    parseExchangeSpec(YAML.parse(fs.readFileSync(configFile, "utf8")))
      .linkageTerms.identity,
  ).toBe(PLACEHOLDER_IDENTITY);
});

test("handler: the placeholder typed at the question is refused, writing nothing", async () => {
  // An answer takes the treatment a flag value takes, so the one string that is
  // not a name is refused wherever it comes from -- typing it back at the
  // question is not a way around the guard.
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  promptFreeTextMock.mockResolvedValue(`  ${PLACEHOLDER_IDENTITY}  `);
  const exit = captureProcessExit();
  const { stderrWrites, restore } = captureStdio();

  await expect(
    withStdin(ttyStream(), () =>
      initHandler(argvFor({ "config-file": configFile, "log-level": "error" })),
    ),
  ).rejects.toThrow("exit:64");

  restore();
  expect(exit).toHaveBeenCalledWith(64);
  expect(stderrWrites.join("")).toContain(PLACEHOLDER_IDENTITY);
  expect(fs.existsSync(configFile)).toBe(false);
});

test("handler: declining the overwrite asks for no identity", async () => {
  // Nothing is asked on a path that writes no file: Alcove remembers an answer
  // only in the configuration it was already going to write, so a run that
  // leaves the existing one alone has nowhere to put one.
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  fs.writeFileSync(configFile, "old contents\n");
  promptConfirmMock.mockResolvedValue(false);
  const exit = captureProcessExit();

  await withStdin(ttyStream(), () =>
    initHandler(argvFor({ "config-file": configFile })),
  );

  expect(exit).not.toHaveBeenCalled();
  expect(promptConfirmMock).toHaveBeenCalled();
  expect(promptFreeTextMock).not.toHaveBeenCalled();
  expect(fs.readFileSync(configFile, "utf8")).toBe("old contents\n");
});

test("handler: --log-file is accepted and the config is still written", async () => {
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  const logFile = path.join(dir, "init.log");
  const exit = captureProcessExit();

  await initHandler(
    argvFor({ "config-file": configFile, "log-file": logFile }),
  );

  expect(exit).not.toHaveBeenCalled();
  expect(fs.existsSync(configFile)).toBe(true);
  // configureLogFile opens (creates) the file; the redirect lifecycle ran.
  expect(fs.existsSync(logFile)).toBe(true);
});

test("handler: an input file infers metadata and standardization into the file", async () => {
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, SAMPLE_CSV);
  const exit = captureProcessExit();

  await initHandler(argvFor({ "config-file": configFile, args: [input] }));

  expect(exit).not.toHaveBeenCalled();
  const parsed = parseExchangeSpec(
    YAML.parse(fs.readFileSync(configFile, "utf8")),
  );
  expect(parsed.metadata?.some((m) => m.name === "ssn")).toBe(true);
  expect(parsed.standardization?.some((s) => s.output === "ssn")).toBe(true);
});

test("handler: a file appearing after the check fails closed (exit 64)", async () => {
  // The post-decision exclusive-write race: decideOverwrite returns "create"
  // (path free), but a file appears before the write. writeFileOwnerOnly exposes
  // that as a FileExistsError, which the handler must map to a fail-closed usage
  // error rather than clobber. Forced via the write mock since a real filesystem
  // race is not reproducible in a unit test.
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  writeFileOwnerOnlyMock.mockImplementationOnce(() => {
    throw new FileExistsError(configFile);
  });
  const exit = captureProcessExit();
  // Read the message where the operator does: the handler's level reaches every
  // logger, so a logger method spied before the run is replaced by the one the
  // level installs.
  const { stderrWrites, restore } = captureStdio();

  await expect(
    initHandler(argvFor({ "config-file": configFile, "log-level": "error" })),
  ).rejects.toThrow("exit:64");

  restore();
  expect(exit).toHaveBeenCalledWith(64);
  expect(stderrWrites.join("")).toContain("after the overwrite check");
});

test("handler: an existing file with no terminal fails closed (exit 64), unchanged", async () => {
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  fs.writeFileSync(configFile, "old contents\n");
  const exit = captureProcessExit();

  // vitest's process.stdin is not a TTY, so the handler cannot prompt.
  await expect(
    initHandler(argvFor({ "config-file": configFile })),
  ).rejects.toThrow("exit:64");

  expect(exit).toHaveBeenCalledWith(64);
  expect(fs.readFileSync(configFile, "utf8")).toBe("old contents\n");
});

test("handler: declining the interactive overwrite leaves the file untouched", async () => {
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  fs.writeFileSync(configFile, "old contents\n");
  promptConfirmMock.mockResolvedValue(false);
  const exit = captureProcessExit();

  await withInteractiveStdin(async () => {
    await initHandler(argvFor({ "config-file": configFile }));
  });

  expect(promptConfirmMock).toHaveBeenCalled();
  expect(exit).not.toHaveBeenCalled();
  expect(fs.readFileSync(configFile, "utf8")).toBe("old contents\n");
});

test("handler: confirming the interactive overwrite replaces the file", async () => {
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  fs.writeFileSync(configFile, "old contents\n");
  promptConfirmMock.mockResolvedValue(true);
  const exit = captureProcessExit();
  // The confirmed overwrite goes on to ask for the identity, which writes its
  // preamble to stderr; capture it rather than leaking it into the runner's own.
  const { restore } = captureStdio();

  await withInteractiveStdin(async () => {
    await initHandler(argvFor({ "config-file": configFile }));
  });

  restore();
  expect(exit).not.toHaveBeenCalled();
  const written = fs.readFileSync(configFile, "utf8");
  expect(written).not.toBe("old contents\n");
  expect(written).toContain("linkage_terms:");
});

test("handler: a malformed input file exits 64", async () => {
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  const exit = captureProcessExit();

  await expect(
    initHandler(
      argvFor({
        "config-file": configFile,
        args: [path.join(dir, "does-not-exist.csv")],
      }),
    ),
  ).rejects.toThrow("exit:64");

  expect(exit).toHaveBeenCalledWith(64);
  expect(fs.existsSync(configFile)).toBe(false);
});

test("handler: an unrecognized --log-level exits 64", async () => {
  const dir = scratchDir();
  const exit = captureProcessExit();

  await expect(
    initHandler(
      argvFor({
        "config-file": path.join(dir, "alcove.yaml"),
        "log-level": "loud",
      }),
    ),
  ).rejects.toThrow("exit:64");

  expect(exit).toHaveBeenCalledWith(64);
});

test("handler: a mistyped --flag exits 64 naming it, writing no config", async () => {
  // init sets unknown-options-as-args, so a mistyped --identit lands in the
  // positionals; it must be rejected before any file is written, not absorbed as
  // an input path.
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  const exit = captureProcessExit();
  const { stderrWrites, restore } = captureStdio();

  await expect(
    initHandler(
      argvFor({
        "config-file": configFile,
        "log-level": "error",
        args: ["--identit", "x"],
      }),
    ),
  ).rejects.toThrow("exit:64");

  restore();
  expect(exit).toHaveBeenCalledWith(64);
  expect(stderrWrites.join("")).toContain("--identit");
  expect(fs.existsSync(configFile)).toBe(false);
  expect(writeFileOwnerOnlyMock).not.toHaveBeenCalled();
});

test("handler: a `-`-leading input positional is not treated as an option", async () => {
  // A single-`-`-leading token is a positional, not an option: it reaches
  // resolveInitInput/buildTemplateData, which rejects it as an unreadable file
  // (exit 64) -- not the unknown-option path, and never a silently-dropped flag.
  const dir = scratchDir();
  const configFile = path.join(dir, "alcove.yaml");
  const exit = captureProcessExit();
  const { stderrWrites, restore } = captureStdio();

  await expect(
    initHandler(
      argvFor({
        "config-file": configFile,
        "log-level": "error",
        args: ["-not-a-flag.csv"],
      }),
    ),
  ).rejects.toThrow("exit:64");

  restore();
  expect(exit).toHaveBeenCalledWith(64);
  expect(stderrWrites.join("")).not.toContain("Unknown argument");
  expect(stderrWrites.join("")).toContain("-not-a-flag.csv");
});

// --- helpers -----------------------------------------------------------------

/**
 * Extract a commented section's YAML example from OPTIONAL_SECTIONS and
 * un-comment it. Sections are blank-line-separated paragraphs of prose followed
 * by a commented YAML example; the example begins at the last `# <key>:` line in
 * the paragraph (the prose may mention the key earlier) and runs to its end.
 * `paragraphMarker` picks among paragraphs whose examples share a key.
 */
function uncommentOptionalSection(
  block: string,
  key: string,
  paragraphMarker = "",
): string {
  const header = new RegExp(`^#\\s*${key}:`);
  const paragraph = block
    .split("\n\n")
    .find(
      (p) =>
        p.includes(paragraphMarker) &&
        p.split("\n").some((l) => header.test(l)),
    );
  if (paragraph === undefined)
    throw new Error(`no commented section for ${key}`);
  const lines = paragraph.split("\n");
  let start = -1;
  lines.forEach((l, i) => {
    if (header.test(l)) start = i;
  });
  return lines
    .slice(start)
    .map((l) => l.replace(/^#\s?/, ""))
    .join("\n");
}

/** Run `fn` with process.stdin reporting as an interactive terminal. */
async function withInteractiveStdin(fn: () => Promise<void>): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", {
    value: true,
    configurable: true,
  });
  try {
    await fn();
  } finally {
    if (original) Object.defineProperty(process.stdin, "isTTY", original);
    else
      Object.defineProperty(process.stdin, "isTTY", {
        value: undefined,
        configurable: true,
      });
  }
}
