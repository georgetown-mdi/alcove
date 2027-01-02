import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, test } from "vitest";

import {
  BARE_TERMS_VALUE_PATTERN,
  MAX_BARE_TERMS_VALUE_LENGTH,
  TERMS_VALUE_DELIMITER,
  bareTermsValue,
  compatibilityMessage,
  quoteTermsValue,
  quoteTermsValueList,
} from "@alcove/linkage-terms/compatibilityMessage";
import { validateCompatibility } from "../src/linkageTermsNegotiation.ts";
import {
  MAX_NAME_LENGTH,
  parseLinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  redactAndSanitizeForDisplay,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  controlCharacterMarker,
  replaceControlCharactersForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { readMessage } from "./compatibilityMessageReader.ts";

// --- Reading a composed diagnostic back --------------------------------------

test("the reader recovers exactly what the boundary delimited", () => {
  // The assertions below are only as good as this reader, so pin it against the
  // constructor it reads: quoting is injective, and the reader inverts it.
  for (const value of [
    "",
    "plain",
    'has a " quote',
    '"leading and trailing"',
    '""',
    'ends with a quote"',
    "a, b, c",
    "] and [",
  ]) {
    const read = readMessage(`local is ${quoteTermsValue(value)}.`);
    expect(read.values).toEqual([value]);
    expect(read.skeleton).toBe("local is <value>.");
  }
});

// --- The delimiting constructors ---------------------------------------------

describe("quoteTermsValue", () => {
  test("no value can close its own run", () => {
    // The attack the delimiting exists for: a value that, undelimited, would end
    // Alcove's quoted token and open a second clause of its own.
    const hostile = 'MOU-001", partner is "MOU-666';
    const message = compatibilityMessage`legal agreement reference mismatch: local is ${quoteTermsValue("MOU-001")}, partner is ${quoteTermsValue(hostile)}`;
    const read = readMessage(message);
    expect(read.skeleton).toBe(
      "legal agreement reference mismatch: local is <value>, partner is <value>",
    );
    expect(read.values).toEqual(["MOU-001", hostile]);
  });
});

describe("bareTermsValue", () => {
  test("falls back to the delimited form for anything else", () => {
    // The assumption "the schema constrains this field" is CHECKED on the value
    // in hand rather than assumed of the caller: validateCompatibility's
    // signature takes two LinkageTerms objects and nothing in it makes them
    // schema-parsed.
    for (const value of [
      "",
      "psi",
      "psi-c",
      "single-pass",
      '1.0.0", partner is "9.9.9',
      "1.0.0, partner is 9.9.9",
      "1.0.0 9.9.9",
      "2030-01-01\x1b[31m",
      "0".repeat(MAX_BARE_TERMS_VALUE_LENGTH + 1),
    ]) {
      expect(bareTermsValue(value)).toBe(quoteTermsValue(value));
      // Recovered as the delimiting boundary renders it, which is the raw
      // value but for the control characters the quoted branch treats:
      // the bare branch is where a value would otherwise reach a clause
      // both undelimited and untreated, so the ANSI case above is what
      // pins that it cannot.
      expect(readMessage(bareTermsValue(value)).values).toEqual([
        replaceControlCharactersForDisplay(value),
      ]);
    }
  });
});

describe("quoteTermsValueList", () => {
  test("keeps the element partition the comparison used visible", () => {
    // One column named `a,b` and two named `a` and `b` are a genuine mismatch
    // (the comparison is element-wise), and the rendering has to show that rather
    // than print the same `[a,b]` for both.
    expect(quoteTermsValueList(["a,b"])).toBe('"a,b"');
    expect(quoteTermsValueList(["a", "b"])).toBe('"a","b"');
    expect(readMessage(quoteTermsValueList(["a,b"])).values).toEqual(["a,b"]);
    expect(readMessage(quoteTermsValueList(["a", "b"])).values).toEqual([
      "a",
      "b",
    ]);
  });
});

// --- The vocabulary a bare value must not be able to spell --------------------

/** `validateCompatibility`'s own module, and the one it takes the words for a
 * difference from. */
const DIAGNOSTIC_MODULE_PATHS = [
  "../src/linkageTermsNegotiation.ts",
  "../../linkage-terms/src/termsDifferenceWords.ts",
].map((path) => fileURLToPath(new URL(path, import.meta.url)));

/**
 * The fixed first-party spans of every `compatibilityMessage` template in
 * the module at `path`, one string per template with each interpolation
 * replaced by a space.
 *
 * Parsed with the compiler API rather than matched with a regex over the source
 * text: a template's fixed spans are what the compiler hands the tag, so a
 * template that nests a backtick -- escaped, or inside a nested literal in one of
 * its own interpolations -- is read whole instead of silently truncated at that
 * backtick, which would drop the copy behind it from the vocabulary below without
 * failing anything.
 */
const diagnosticTemplates = (path: string): string[] => {
  const source = readFileSync(path, "utf8");
  const parsed = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const templates: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isTaggedTemplateExpression(node) &&
      ts.isIdentifier(node.tag) &&
      node.tag.text === "compatibilityMessage"
    )
      templates.push(
        ts.isNoSubstitutionTemplateLiteral(node.template)
          ? node.template.text
          : [
              node.template.head.text,
              ...node.template.templateSpans.map((span) => span.literal.text),
            ].join(" "),
      );
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  // A call site the walk failed to reach would shrink the vocabulary without
  // failing anything, so the count is tied back to the call sites as the source
  // text spells them -- an independent count of the same thing.
  expect(templates).toHaveLength(
    source.split("compatibilityMessage`").length - 1,
  );
  return templates;
};

/**
 * Every token of first-party copy the compatibility diagnostics are built from.
 *
 * Read out of the templates rather than restated here, so the vocabulary cannot
 * fall behind a template edit: a diagnostic reworded to include a digit in its
 * prose fails the assertion below instead of silently reopening the bare form's
 * connective position.
 */
const firstPartyTokens = (): string[] =>
  [
    ...new Set(
      DIAGNOSTIC_MODULE_PATHS.flatMap(diagnosticTemplates).flatMap((template) =>
        template.split(/\s+/),
      ),
    ),
  ].filter((token) => token.length > 0);

test("no connective or label the diagnostics are built from is bare-shaped", () => {
  // The argument the bare form rests on, as a check rather than as prose. A bare
  // value has no space, so it is exactly one token wherever the template
  // drops it; if no token the templates are built from can meet the bare shape,
  // then no bare value can be read as a connective or a label this function
  // wrote, whatever the partner chose. The digit requirement is what makes the
  // two vocabularies disjoint, so a pattern relaxed to admit a digit-free value
  // -- or a connective reworded to include a digit -- fails here.
  const tokens = firstPartyTokens();
  expect(tokens).toEqual(
    expect.arrayContaining([
      "partner's",
      "is",
      "chose",
      "do",
      "not",
      "match",
      "payload.receive:",
    ]),
  );
  for (const token of tokens)
    expect(BARE_TERMS_VALUE_PATTERN.test(token), token).toBe(false);
});

// --- The swept diagnostics ---------------------------------------------------

const sharedFields: LinkageTerms["linkageFields"] = [
  { name: "ssn", type: "ssn" },
];
const sharedKeys: LinkageTerms["linkageKeys"] = [
  { name: "SSN", elements: [{ field: "ssn" }] },
];

const base: LinkageTerms = {
  version: "1.0.0",
  identity: "Party A",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: sharedFields,
  linkageKeys: sharedKeys,
};

const withAgreement = (
  terms: LinkageTerms,
  reference: string,
  purpose: string,
  expirationDate = "2030-01-01",
): LinkageTerms => ({
  ...terms,
  legalAgreement: { reference, purpose, expirationDate },
});

const withPayload = (
  terms: LinkageTerms,
  payload: LinkageTerms["payload"],
): LinkageTerms => ({ ...terms, payload });

const columns = (...names: string[]) => names.map((name) => ({ name }));

/** The single diagnostic a case is about, located by its opening clause. */
const only = (
  produced: readonly string[],
  marker: string,
  id: string,
): string => {
  const matched = produced.filter((message) => message.startsWith(marker));
  expect(
    matched,
    `${id}: expected exactly one diagnostic opening "${marker}"`,
  ).toHaveLength(1);
  return matched[0];
};

/**
 * A diagnostic together with the accumulator it arrived on. The route travels
 * with the message because it decides the display pipeline that sends it to an
 * operator, and the two differ in how many times the escape runs. It is produced
 * by the two helpers below rather than declared per entry, so a case is rendered
 * through the route `validateCompatibility` actually put it on.
 */
interface RoutedDiagnostic {
  readonly route: "errors" | "warnings";
  readonly message: string;
}

const errorStartingWith = (
  local: LinkageTerms,
  partner: LinkageTerms,
  marker: string,
  id: string,
): RoutedDiagnostic => ({
  route: "errors",
  message: only(validateCompatibility(local, partner).errors, marker, id),
});

const warningStartingWith = (
  local: LinkageTerms,
  partner: LinkageTerms,
  marker: string,
  id: string,
): RoutedDiagnostic => ({
  route: "warnings",
  message: only(validateCompatibility(local, partner).warnings, marker, id),
});

/**
 * Render a diagnostic through the pipeline its own route has in production,
 * which is what the display-side assertions below have to hold on.
 *
 * An `errors` diagnostic is composed RAW and becomes an `Error` message where
 * the terms exchange refuses (`protocolSetup.ts` joins the list behind this same
 * lead-in), so the escape runs once, at the renderer that shows the chain. A
 * `warnings` diagnostic is composed ESCAPED -- `validateCompatibility` wraps each
 * value in `redactAndSanitizeForDisplay` -- and is handed to `runExchange`'s
 * `onWarning` as display text, whose CLI sink escapes the whole composed warning
 * a second time: at the stderr log line (`apps/cli/src/protocol.ts`) and at the
 * fd-3 warning event (`buildWarningEvent` in `apps/cli/src/eventStream.ts`,
 * whose whole-warning budget is the cap taken here). That two-pass route is one
 * DISPLAY_ESCAPE.md records rather than closes.
 */
const renderForRoute = ({ route, message }: RoutedDiagnostic): string =>
  route === "errors"
    ? sanitizeErrorForDisplay(
        new Error(`Your partner's linkage terms and yours differ. ${message}`),
      )
    : redactAndSanitizeForDisplay(message, {
        maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
      });

/**
 * A code point outside printable ASCII that is NOT a control character, which is
 * what the escape-count assertions below count passes with.
 *
 * The escape rewrites it and the delimiting boundary's control-character
 * treatment does not, so it is the one class of byte that still reaches
 * the display boundary from inside a value: a control character would be
 * replaced at composition and count no passes at all.
 */
const NON_ASCII_CODE_POINT = "é";

/** What ONE escape pass writes for {@link NON_ASCII_CODE_POINT}. */
const ONCE_ESCAPED_NON_ASCII = "\\xe9";

/**
 * What a SECOND pass writes over that, the first pass's backslash doubled. It
 * CONTAINS the once-escaped form, so an assertion that only looks for that form
 * is satisfied by either: a single-pass route is pinned by the absence of this
 * one, and the two-pass route by its presence.
 */
const TWICE_ESCAPED_NON_ASCII = "\\\\xe9";

/**
 * How a COMPOSITION's own control character renders once a route has escaped it,
 * for the ESC the hostile values below hold -- the token a value must not be
 * able to produce, since a composition builds its structure (a block's line
 * breaks) out of exactly these.
 */
const ESCAPED_ESC = "\\x1b";

/** What a SECOND escape pass writes over that, the first pass's backslash doubled. */
const TWICE_ESCAPED_ESC = "\\\\x1b";

/** The same ESC as the delimiting boundary's treatment renders it, read off the
 * constructor. */
const TREATED_ESC = controlCharacterMarker(0x1b);

/**
 * Every VALUE SLOT of every compatibility diagnostic that names a terms value,
 * with the value under test threaded through it: one entry per slot, so both
 * sides of a two-slot comparison are driven rather than one standing in for
 * the other -- the two sides
 * of a slot pair are separate interpolations, and a delimiter dropped from
 * either is a separate defect. Each entry supplies a benign token the case would
 * have anyway, and the adversarial shapes below are built AROUND that token, so
 * a benign run and a hostile run of the same entry differ in nothing but the
 * value.
 *
 * The compile-time half of the sweep is separate and stronger -- the brand on
 * validateCompatibility's accumulators, exercised above -- so this table does not
 * have to be exhaustive on its own; it shows the delimiting actually holds on
 * each message an operator can be shown.
 */
interface SweptDiagnostic {
  readonly id: string;
  /** A value of the shape this diagnostic legitimately has. */
  readonly benign: string;
  /**
   * Produce the diagnostic with `value` in the partner-chosen position, on the
   * accumulator `validateCompatibility` returned it on.
   */
  readonly compose: (value: string) => RoutedDiagnostic;
  /**
   * Whether the value reaches the message byte-for-byte. False only where the
   * message names the value through another encoding of its own -- the canonical
   * encoder's JSON-quoted path -- which re-escapes before the delimiting
   * boundary sees it.
   */
  readonly verbatim?: false;
  /**
   * Whether `value` can reach this diagnostic at all.
   *
   * Declared by the one entry whose branch is a PREDICATE on the value -- the
   * expiry check fires for a date that sorts before today -- where every other
   * branch compares the two documents and fires for any two values that differ.
   * A shape whose value misses the predicate would leave the diagnostic unraised
   * rather than restructured, which is not what these assertions are about, so it
   * is held out by name in the test listing. The hold-out is bounded to a single
   * entry per shape by the assertion below, so it cannot grow into a way to
   * silence a shape that fails.
   */
  readonly reachedBy?: (value: string) => boolean;
}

const SWEPT: readonly SweptDiagnostic[] = [
  {
    id: "legal agreement reference mismatch, local side",
    benign: "MOU-001",
    compose: (value) =>
      errorStartingWith(
        withAgreement(base, value, "Care coordination"),
        withAgreement(base, "MOU-999", "Care coordination"),
        "your legal agreement reference is",
        "legal agreement reference mismatch, local side",
      ),
  },
  {
    id: "legal agreement reference mismatch, partner side",
    benign: "MOU-001",
    compose: (value) =>
      errorStartingWith(
        withAgreement(base, "MOU-999", "Care coordination"),
        withAgreement(base, value, "Care coordination"),
        "your legal agreement reference is",
        "legal agreement reference mismatch, partner side",
      ),
  },
  {
    id: "legal agreement purpose mismatch, local side",
    benign: "Care coordination",
    compose: (value) =>
      errorStartingWith(
        withAgreement(base, "MOU-001", value),
        withAgreement(base, "MOU-001", "Program audit"),
        "your legal agreement purpose is",
        "legal agreement purpose mismatch, local side",
      ),
  },
  {
    id: "legal agreement purpose mismatch, partner side",
    benign: "Care coordination",
    compose: (value) =>
      errorStartingWith(
        withAgreement(base, "MOU-001", "Program audit"),
        withAgreement(base, "MOU-001", value),
        "your legal agreement purpose is",
        "legal agreement purpose mismatch, partner side",
      ),
  },
  {
    id: "legal agreement expiration date mismatch, local side",
    benign: "2031-06-30",
    compose: (value) =>
      errorStartingWith(
        withAgreement(base, "MOU-001", "Care coordination", value),
        withAgreement(base, "MOU-001", "Care coordination", "2030-01-01"),
        "your legal agreement expiration date is",
        "legal agreement expiration date mismatch, local side",
      ),
  },
  {
    id: "legal agreement expiration date mismatch, partner side",
    benign: "2031-06-30",
    compose: (value) =>
      errorStartingWith(
        withAgreement(base, "MOU-001", "Care coordination", "2030-01-01"),
        withAgreement(base, "MOU-001", "Care coordination", value),
        "your legal agreement expiration date is",
        "legal agreement expiration date mismatch, partner side",
      ),
  },
  {
    id: "legal agreement expired on",
    benign: "2020-01-01",
    reachedBy: (value) => value < new Date().toISOString().slice(0, 10),
    compose: (value) =>
      errorStartingWith(
        withAgreement(base, "MOU-001", "Care coordination", value),
        withAgreement(base, "MOU-001", "Care coordination", value),
        "legal agreement expired on",
        "legal agreement expired on",
      ),
  },
  {
    id: "algorithm mismatch, local side",
    benign: "unknown-method",
    compose: (value) =>
      errorStartingWith(
        { ...base, algorithm: value as LinkageTerms["algorithm"] },
        base,
        "you chose",
        "algorithm mismatch, local side",
      ),
  },
  {
    id: "algorithm mismatch, partner side",
    benign: "unknown-method",
    compose: (value) =>
      errorStartingWith(
        base,
        { ...base, algorithm: value as LinkageTerms["algorithm"] },
        "you chose",
        "algorithm mismatch, partner side",
      ),
  },
  {
    id: "mismatch in how keys are tried, local side",
    benign: "unknown-strategy",
    compose: (value) =>
      errorStartingWith(
        {
          ...base,
          linkageStrategy: value as LinkageTerms["linkageStrategy"],
        },
        base,
        "you chose",
        "mismatch in how keys are tried, local side",
      ),
  },
  {
    id: "mismatch in how keys are tried, partner side",
    benign: "unknown-strategy",
    compose: (value) =>
      errorStartingWith(
        base,
        {
          ...base,
          linkageStrategy: value as LinkageTerms["linkageStrategy"],
        },
        "you chose",
        "mismatch in how keys are tried, partner side",
      ),
  },
  {
    id: "date mismatch warning, local side",
    benign: "2025-06-01",
    compose: (value) =>
      warningStartingWith(
        { ...base, date: value },
        base,
        "The dates of the two parties' linkage terms differ",
        "date mismatch warning, local side",
      ),
  },
  {
    id: "date mismatch warning, partner side",
    benign: "2025-06-01",
    compose: (value) =>
      warningStartingWith(
        base,
        { ...base, date: value },
        "The dates of the two parties' linkage terms differ",
        "date mismatch warning, partner side",
      ),
  },
  {
    id: "payload mismatch, local send against partner receive",
    benign: "case_id",
    compose: (value) =>
      errorStartingWith(
        withPayload(base, { send: columns(value) }),
        withPayload(base, { receive: columns("expected_col") }),
        "you do not send the column",
        "payload mismatch, local send against partner receive",
      ),
  },
  {
    id: "payload mismatch, partner receive against local send",
    benign: "case_id",
    compose: (value) =>
      errorStartingWith(
        withPayload(base, { send: columns("sent_col") }),
        withPayload(base, { receive: columns(value) }),
        "you do not send the column",
        "payload mismatch, partner receive against local send",
      ),
  },
  {
    id: "payload mismatch, partner declared an empty receive",
    benign: "case_id",
    compose: (value) =>
      errorStartingWith(
        withPayload(base, { send: columns(value) }),
        withPayload(base, { receive: [] }),
        "you send the column",
        "payload mismatch, partner declared an empty receive",
      ),
  },
  {
    id: "payload mismatch, local receive against partner send",
    benign: "case_id",
    compose: (value) =>
      errorStartingWith(
        withPayload(base, { receive: columns(value) }),
        withPayload(base, { send: columns("sent_col") }),
        "you expect the column",
        "payload mismatch, local receive against partner send",
      ),
  },
  {
    id: "payload mismatch, partner send against local receive",
    benign: "case_id",
    compose: (value) =>
      errorStartingWith(
        withPayload(base, { receive: columns("expected_col") }),
        withPayload(base, { send: columns(value) }),
        "you expect the column",
        "payload mismatch, partner send against local receive",
      ),
  },
  {
    id: "payload mismatch, local declared an empty receive",
    benign: "case_id",
    compose: (value) =>
      errorStartingWith(
        withPayload(base, { receive: [] }),
        withPayload(base, { send: columns(value) }),
        "you do not expect the column",
        "payload mismatch, local declared an empty receive",
      ),
  },
  {
    id: "your partner's linkage keys cannot be canonically encoded",
    benign: "big",
    verbatim: false,
    compose: (value) =>
      errorStartingWith(
        base,
        {
          ...base,
          linkageKeys: [
            {
              name: "SSN",
              elements: [
                {
                  field: "ssn",
                  // A transform param beyond 2^53, which every parse refuses,
                  // in terms built past the schema: it fails to canonicalize,
                  // and the encoder's message names the offending JSON path,
                  // whose last segment is this key.
                  transform: [
                    { function: "noop", params: { [value]: 2 ** 53 } },
                  ],
                },
              ],
            },
          ],
        },
        "your partner's linkage keys cannot be canonically encoded",
        "your partner's linkage keys cannot be canonically encoded",
      ),
  },
];

/**
 * The adversarial value shapes, each built around the benign token the
 * diagnostic would have anyway. The first three reach the delimiting
 * boundary's DELIMITED branch, whose hostile case is a value holding a
 * delimiter or a space; the last two reach its BARE branch, whose hostile case
 * is a value the checked bare shape admits and the template then surrounds
 * with spaces of its own.
 */
const ADVERSARIAL_SHAPES: ReadonlyArray<{
  readonly name: string;
  readonly shape: (benign: string) => string;
  /** A token the shape plants that must not survive as first-party structure. */
  readonly marker?: string;
}> = [
  {
    // A value holding the delimiter itself: undelimited, it closes Alcove's
    // own quoted token and opens a second clause.
    name: "a double quote",
    shape: (benign) => `${benign}", partner is "${benign}-forged`,
    marker: "forged",
  },
  {
    // A value holding the clause separators these diagnostics are built from --
    // every connective at once, including the payload list's punctuation.
    name: "the clause separator",
    shape: (benign) =>
      `${benign}, partner is forged, partner names forged over forged] do not match partner send columns [forged,also_forged`,
    marker: "forged",
  },
  {
    // A value that displays as a name followed by a version, so an undelimited
    // one passes off a version nobody stated.
    name: "a space-joined version",
    shape: (benign) => `${benign} 9.9.9 over forged-substrate`,
    marker: "forged",
  },
  {
    // A bare connective, which the other three cannot be: each has a space or
    // a comma, so each is delimited whatever the value slot does with it. This
    // one is the delimiting boundary's charset throughout and spells the
    // mismatch clauses' own " is " with none of the space -- the template
    // supplies that -- so it is the shape the digit requirement exists for, and
    // it takes the delimited branch only because it has no digit. It plants no
    // marker: it IS a token the templates are built from, which is the whole of
    // the attack.
    name: "a bare connective",
    shape: () => "is",
  },
  {
    // The bare branch's own hostile case: still the delimiting boundary's
    // charset, and this one DOES have a digit, so it renders undelimited into
    // a slot the template spaces on both sides. What holds there is the
    // vocabulary argument rather than a delimiter -- one token, and not one
    // the templates are built from.
    name: "a bare digit-carrying connective",
    shape: (benign) => `${benign}9over-forged`,
    marker: "forged",
  },
];

/**
 * The clause skeleton `rendered` shows an operator, with the terms value `value`
 * collapsed to one placeholder whichever of the delimiting boundary's two
 * forms it took.
 *
 * A delimited run is collapsed by {@link readMessage} itself. A value that meets
 * the checked bare shape leaves no run to collapse -- which is what that shape
 * licenses -- so its own text is collapsed here instead. Normalizing both forms
 * to the same placeholder keeps the comparison about STRUCTURE: which branch
 * the delimiting boundary took for a given value is the control choosing a
 * rendering, not a difference to fail on. What makes collapsing the bare
 * form sound is the vocabulary check above -- a bare value is one token,
 * and no token these templates are built from can be bare-shaped -- so a
 * bare value cannot be standing where a connective would.
 *
 * The bare form is collapsed ONCE, at the slot the template rendered it into,
 * rather than everywhere it occurs. A slot is driven by exactly one entry above,
 * so one occurrence is what a correct message holds; collapsing every copy would
 * erase a second one the composition wrote -- a value echoed into a slot beside
 * its own -- from both the skeleton comparison and the marker assertion, which is
 * the whole of what either has to say about a value rendered bare.
 */
const clauseSkeleton = (rendered: string, value: string): string => {
  const { skeleton } = readMessage(rendered);
  return bareTermsValue(value) === value
    ? skeleton.replace(value, "<value>")
    : skeleton;
};

/**
 * The value the display-route assertions use: the shape with an ANSI control
 * sequence and a non-ASCII code point appended, so the route they run through
 * contains one byte the delimiting boundary treats and one the escape acts on.
 */
const withControlSequence = (shaped: string): string =>
  `${shaped}\x1b[31m${NON_ASCII_CODE_POINT}`;

/** The shapes that reach `diagnostic` at all, by its own stated predicate. */
const shapesReaching = (
  diagnostic: SweptDiagnostic,
  asValue: (shaped: string) => string = (shaped) => shaped,
) =>
  ADVERSARIAL_SHAPES.filter(
    ({ shape }) =>
      diagnostic.reachedBy?.(asValue(shape(diagnostic.benign))) !== false,
  );

test("every adversarial shape is swept across all but one diagnostic", () => {
  // The bound on the hold-out above: a shape may miss at most the single
  // value-predicated branch, so `reachedBy` cannot become a way to drop a shape
  // from the sweep it fails.
  for (const shape of ADVERSARIAL_SHAPES)
    for (const asValue of [(shaped: string) => shaped, withControlSequence])
      expect(
        SWEPT.filter((diagnostic) =>
          shapesReaching(diagnostic, asValue).includes(shape),
        ).length,
        shape.name,
      ).toBeGreaterThanOrEqual(SWEPT.length - 1);
});

test("a hostile value does reach the boundary's bare branch", () => {
  // Otherwise the shapes above would say nothing about the branch the digit
  // requirement governs: every slot could quote every one of them and the sweep
  // would still pass. A value is rendered bare where the message holds it
  // undelimited, which is exactly where readMessage recovers no run for it.
  const bareShapes = ADVERSARIAL_SHAPES.filter(
    ({ shape }) => bareTermsValue(shape("1.0.0")) === shape("1.0.0"),
  );
  expect(bareShapes.length).toBeGreaterThan(0);
  for (const { name, shape } of bareShapes) {
    const carriedBare = SWEPT.filter((diagnostic) => {
      const hostile = shape(diagnostic.benign);
      if (bareTermsValue(hostile) !== hostile) return false;
      const message = diagnostic.compose(hostile).message;
      return (
        message.includes(hostile) &&
        !readMessage(message).values.includes(hostile)
      );
    });
    expect(carriedBare.length, name).toBeGreaterThan(0);
  }
});

describe.each(SWEPT)("$id", (diagnostic) => {
  const composed = (value: string): string => diagnostic.compose(value).message;
  const displayed = (value: string): string =>
    renderForRoute(diagnostic.compose(value));

  test.each(shapesReaching(diagnostic))(
    "is not restructured by $name",
    ({ shape, marker }) => {
      const hostile = shape(diagnostic.benign);
      const hostileMessage = composed(hostile);
      const hostileSkeleton = clauseSkeleton(hostileMessage, hostile);

      // The whole claim: an operator reading the hostile run is shown exactly the
      // clause structure this function wrote for the benign one. Nothing the
      // partner chose became prose.
      expect(hostileSkeleton).toBe(
        clauseSkeleton(composed(diagnostic.benign), diagnostic.benign),
      );
      // And the value is rendered whole rather than mangled or split, so the
      // delimiting costs the operator no fidelity: inside one run, or -- where
      // the checked bare shape let it through -- verbatim in the clause.
      if (diagnostic.verbatim !== false)
        expect(
          readMessage(hostileMessage).values.includes(hostile) ||
            (bareTermsValue(hostile) === hostile &&
              hostileMessage.includes(hostile)),
          `the value is not carried whole: ${hostileMessage}`,
        ).toBe(true);
      if (marker !== undefined) expect(hostileSkeleton).not.toContain(marker);
      expect(hostileSkeleton).not.toContain("<unterminated>");
    },
  );

  test.each(shapesReaching(diagnostic, withControlSequence))(
    "survives its own display route intact under $name",
    ({ shape, marker }) => {
      // The delimiting is composed in validateCompatibility and the escape runs
      // on the route that sends the diagnostic away from it, so the structure
      // has to hold on what the operator actually sees -- with a control
      // sequence in the value for the escape to act on.
      const hostile = withControlSequence(shape(diagnostic.benign));
      const routed = diagnostic.compose(hostile);
      const rendered = renderForRoute(routed);

      const renderedSkeleton = clauseSkeleton(rendered, hostile);
      expect(renderedSkeleton).toBe(
        clauseSkeleton(displayed(diagnostic.benign), diagnostic.benign),
      );
      if (marker !== undefined) expect(renderedSkeleton).not.toContain(marker);
      if (diagnostic.verbatim !== false) {
        // The control character is gone from the operator's text, and gone in a
        // form a composition's own control character cannot be confused with.
        // Which form differs by route, because the two escape in a different
        // ORDER, and each is what the property rests on there.
        expect(rendered).not.toContain("\x1b");
        if (routed.route === "errors") {
          // Composed raw and escaped once at the renderer, so a composition's
          // own control character IS the once-escaped token. The delimiting
          // boundary's treatment is what keeps a value from spelling it.
          expect(rendered).not.toContain(ESCAPED_ESC);
          expect(rendered).toContain(TREATED_ESC);
        } else {
          // Escaped at composition, ahead of the delimiting boundary,
          // so nothing is left for the treatment to act on and the sink's
          // second pass doubles the backslash the first wrote. The value's
          // control character therefore arrives one backslash wider than
          // a composition's own would -- the doubling DISPLAY_ESCAPE.md
          // records for this route, standing here as the same distinction.
          expect(rendered).toContain(TWICE_ESCAPED_ESC);
        }
        // The escape acted inside the run and left the run's boundaries
        // untouched, and it ran as many times as this route escapes: once at
        // the error renderer, or -- on the warnings route -- once at composition
        // and once at the sink. Counted on a non-ASCII code point rather than a
        // control character, which the delimiting boundary replaces ahead of
        // the escape on the errors route. That doubling is reachable here
        // because validateCompatibility's signature admits terms no schema
        // parsed; a date that came through the terms schema has no byte the
        // escape rewrites at all, which linkageTermsSchema.test.ts pins.
        if (routed.route === "errors") {
          expect(rendered).toContain(ONCE_ESCAPED_NON_ASCII);
          expect(rendered).not.toContain(TWICE_ESCAPED_NON_ASCII);
        } else {
          expect(rendered).toContain(TWICE_ESCAPED_NON_ASCII);
        }
      }
    },
  );
});

// --- Diagnostics that name no value ------------------------------------------

test("the value-free diagnostics contain no delimiter at all", () => {
  // The rest of the class: fixed first-party copy, which the brand covers the
  // same way but which has no value to delimit. Pinned so a later edit that
  // interpolates a terms value into one of them has to come through the
  // delimiting boundary --
  // and shows up here as well as at the compiler.
  const valueFree = [
    validateCompatibility(base, {
      ...base,
      output: { expectsOutput: true, shareWithPartner: false },
    }).errors,
    validateCompatibility(
      { ...base, output: { expectsOutput: false, shareWithPartner: false } },
      { ...base, output: { expectsOutput: false, shareWithPartner: false } },
    ).errors,
    validateCompatibility(
      withAgreement(base, "MOU-001", "Care coordination"),
      base,
    ).errors,
    validateCompatibility(
      base,
      withAgreement(base, "MOU-001", "Care coordination"),
    ).errors,
  ].flat();

  expect(valueFree.length).toBeGreaterThan(0);
  for (const message of valueFree)
    expect(message).not.toContain(TERMS_VALUE_DELIMITER);
});

test("a field or key mismatch names, delimited, each entry that differs", () => {
  const withDob: LinkageTerms = {
    ...base,
    linkageFields: [...sharedFields, { name: "dob", type: "date_of_birth" }],
    linkageKeys: [
      ...sharedKeys,
      { name: "SSN + DOB", elements: [{ field: "ssn" }, { field: "dob" }] },
    ],
  };
  expect(validateCompatibility(withDob, base).errors).toEqual([
    'linkage fields do not match: only you declare "dob"',
    'linkage keys do not match: only you declare "SSN + DOB"',
  ]);
  expect(validateCompatibility(base, withDob).errors).toEqual([
    'linkage fields do not match: only your partner declares "dob"',
    'linkage keys do not match: only your partner declares "SSN + DOB"',
  ]);

  const withSsn4: LinkageTerms = {
    ...base,
    linkageFields: [...sharedFields, { name: "ssn4", type: "ssn4" }],
  };
  expect(validateCompatibility(withDob, withSsn4).errors[0]).toBe(
    'linkage fields do not match: only you declare "dob"; only your partner declares "ssn4"',
  );
  expect(validateCompatibility(withSsn4, withDob).errors[0]).toBe(
    'linkage fields do not match: only you declare "ssn4"; only your partner declares "dob"',
  );

  const retyped: LinkageTerms = {
    ...base,
    linkageFields: [{ name: "ssn", type: "ssn4" }],
    linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
  };
  expect(validateCompatibility(base, retyped).errors).toEqual([
    'linkage fields do not match: you and your partner declare "ssn" differently',
  ]);

  const reordered: LinkageTerms = {
    ...withDob,
    linkageKeys: [...withDob.linkageKeys].reverse(),
  };
  expect(validateCompatibility(withDob, reordered).errors).toEqual([
    "linkage keys do not match: you and your partner declare the same keys in a different order",
  ]);

  // A name that spells the clause structure stays inside its own run.
  const forged: LinkageTerms = {
    ...base,
    linkageFields: [
      ...sharedFields,
      { name: 'x"; only your partner declares "y', type: "first_name" },
    ],
  };
  expect(validateCompatibility(forged, base).errors[0]).toBe(
    'linkage fields do not match: only you declare "x""; only your partner declares ""y"',
  );
});

test("a name at the length ceiling holding a quote and a backslash is quoted as one element", () => {
  const hostile = 'a"\\' + "b".repeat(MAX_NAME_LENGTH - 3);
  expect(hostile).toHaveLength(MAX_NAME_LENGTH);
  const withHostile: LinkageTerms = {
    ...base,
    linkageFields: [...sharedFields, { name: hostile, type: "first_name" }],
  };
  expect(() => parseLinkageTerms(withHostile)).not.toThrow();
  const [message] = validateCompatibility(withHostile, base).errors;
  expect(message).toContain("only you declare");
  expect(readMessage(message!).values).toEqual([hostile]);
  expect(message).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
});

test("each output difference displays as a whole sentence", () => {
  // The four readings are spelled out rather than assembled from interpolated
  // phrases, which is what keeps a first-party fragment out of the brand's way.
  const outputErrors = (
    local: LinkageTerms["output"],
    partner: LinkageTerms["output"],
  ): string[] =>
    validateCompatibility(
      { ...base, output: local },
      { ...base, output: partner },
    ).errors;

  expect(
    outputErrors(
      { expectsOutput: true, shareWithPartner: true },
      { expectsOutput: false, shareWithPartner: true },
    ),
  ).toEqual([
    "you give your partner the results, and your partner does not expect them",
  ]);
  expect(
    outputErrors(
      { expectsOutput: true, shareWithPartner: false },
      { expectsOutput: true, shareWithPartner: true },
    ),
  ).toEqual([
    "you do not give your partner the results, and your partner expects them",
  ]);
  expect(
    outputErrors(
      { expectsOutput: true, shareWithPartner: true },
      { expectsOutput: true, shareWithPartner: false },
    ),
  ).toEqual([
    "you expect the results, and your partner does not give them to you",
  ]);
  expect(
    outputErrors(
      { expectsOutput: false, shareWithPartner: true },
      { expectsOutput: true, shareWithPartner: true },
    ),
  ).toEqual([
    "you do not expect the results, and your partner gives them to you",
  ]);
});
