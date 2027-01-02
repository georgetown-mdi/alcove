import { describe, expect, it } from "vitest";

import { UsageError } from "@alcove/errors/errors";

import {
  displaySpansOf,
  keepOperatorSuppliedText,
  holdsOperatorSuppliedText,
  markOwnValue,
  markOwnValues,
  messageFromReceivedSpans,
  messageOfError,
  messageWithOperatorText,
  operatorUsageError,
  type MessageWithOperatorText,
  operatorSuppliedSpans,
  operatorSuppliedText,
} from "../src/operatorSuppliedText.ts";
import {
  keepFirstPartyLineBreaks,
  redactAndRenderOperatorSuppliedText,
  redactAndRenderWarning,
  sanitizeErrorChainLinks,
  sanitizeErrorForDisplay,
  sanitizeKeepingLineBreaks,
  sanitizeSpansKeepingLineBreaks,
} from "../src/sanitizeErrorForDisplay.ts";
import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
  operatorDisplayMarker,
  renderOperatorSuppliedText,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "../src/sanitizeForDisplay.ts";
import { partnerOriginText } from "../src/partnerOriginText.ts";

// The fragment boundary the display escape is assigned to: bytes somebody else
// chose are escaped, and bytes the operator supplied are rendered as they typed
// them. The escape doubles a literal backslash to keep its \xHH tokens
// unambiguous, so escaping a path the operator typed hands them back a path
// they cannot copy. These cases hold both sides of that boundary at the
// rendered output, where the operator reads it.

const WINDOWS_PATH = "C:\\Users\\operator\\exchange\\input.csv";
/** The same path as a fragment nobody marked reaches the operator. */
const ESCAPED_WINDOWS_PATH = WINDOWS_PATH.replaceAll("\\", "\\\\");

describe("a message partitioned by origin", () => {
  it("renders the operator's path as typed and escapes the partner's value", () => {
    const message = messageWithOperatorText`could not read ${operatorSuppliedText(
      WINDOWS_PATH,
    )} named by the partner as ${"share\\inbox"}`;
    const rendered = sanitizeErrorForDisplay(
      keepOperatorSuppliedText(new Error(message.text), message),
    );

    expect(rendered).toContain(WINDOWS_PATH);
    expect(rendered).toContain("share\\\\inbox");
    expect(rendered).toBe(
      `could not read ${WINDOWS_PATH} named by the partner as share\\\\inbox`,
    );
  });

  it("keeps the origins of a message composed into another message", () => {
    // A label one call site partitioned -- the file label the sensitive-parse
    // chokepoint reports -- interpolates as its own spans, so the path inside
    // it stays the operator's rather than flattening to escaped text.
    const label = messageWithOperatorText`config file ${operatorSuppliedText(
      WINDOWS_PATH,
    )}`;
    const message = messageWithOperatorText`${label} could not be parsed as YAML`;

    expect(message.text).toBe(
      `config file ${WINDOWS_PATH} could not be parsed as YAML`,
    );
    expect(
      sanitizeErrorForDisplay(
        keepOperatorSuppliedText(new Error(message.text), message),
      ),
    ).toBe(`config file ${WINDOWS_PATH} could not be parsed as YAML`);
  });

  it("escapes a nested message's unmarked spans", () => {
    const label = messageWithOperatorText`entry ${"share\\inbox"}`;
    const message = messageWithOperatorText`${label} is unreadable`;

    expect(
      sanitizeErrorForDisplay(
        keepOperatorSuppliedText(new Error(message.text), message),
      ),
    ).toBe("entry share\\\\inbox is unreadable");
  });

  it("escapes a parsed value spelling the shape of a composed message", () => {
    // What tells a composed message is the brand messageWithOperatorText puts
    // on what it returns, a symbol-keyed property no parse produces -- so a
    // value that spells the shape claims origins it does not hold, and its
    // text is escaped like any fragment nobody marked.
    const forged = JSON.parse(
      JSON.stringify({
        text: WINDOWS_PATH,
        spans: [{ text: WINDOWS_PATH, operatorSupplied: true }],
      }),
    ) as MessageWithOperatorText;
    const message = messageWithOperatorText`could not read ${forged}`;

    expect(message.spans).toStrictEqual([
      { text: "could not read ", operatorSupplied: false },
      { text: WINDOWS_PATH, operatorSupplied: false },
    ]);
    expect(
      sanitizeErrorForDisplay(
        keepOperatorSuppliedText(new Error(message.text), message),
      ),
    ).toBe(`could not read ${ESCAPED_WINDOWS_PATH}`);
  });

  it("escapes a value inheriting the composed shape from its prototype", () => {
    // The brand and the fields are read as OWN properties: a message in a
    // value's prototype chain must not lend the treatment to everything built
    // from it.
    const lending = messageWithOperatorText`config file ${operatorSuppliedText(
      WINDOWS_PATH,
    )}`;
    const inheriting = Object.create(lending) as MessageWithOperatorText;
    const message = messageWithOperatorText`${inheriting} could not be read`;

    expect(
      sanitizeErrorForDisplay(
        keepOperatorSuppliedText(new Error(message.text), message),
      ),
    ).toBe(`config file ${ESCAPED_WINDOWS_PATH} could not be read`);
  });

  it("escapes the text of a message whose spans no longer join it", () => {
    // A message this module composed and something edited afterwards: the
    // spans no longer describe the text, so they are not honoured -- and what
    // the operator reads is still the diagnosis, escaped, rather than a value
    // naming nothing they can act on.
    const edited = messageWithOperatorText`config file ${operatorSuppliedText(
      WINDOWS_PATH,
    )}`;
    (edited as { text: string }).text = `config file ${WINDOWS_PATH} (edited)`;

    const message = messageWithOperatorText`${edited} could not be read`;

    expect(message.spans).toStrictEqual([
      {
        text: `config file ${WINDOWS_PATH} (edited)`,
        operatorSupplied: false,
      },
      { text: " could not be read", operatorSupplied: false },
    ]);
  });

  it("holds an object it can read no text off as [object Object]", () => {
    const spansOnly = { spans: [] } as unknown as MessageWithOperatorText;

    expect(messageWithOperatorText`could not read ${spansOnly}`.text).toBe(
      "could not read [object Object]",
    );
  });

  it("escapes the same path on a message nobody marked", () => {
    const rendered = sanitizeErrorForDisplay(
      new Error(`could not read ${WINDOWS_PATH}`),
    );

    expect(rendered).toContain("C:\\\\Users\\\\operator");
    expect(rendered).not.toContain(WINDOWS_PATH);
  });

  it("escapes the whole message when the mark describes other text", () => {
    const message = messageWithOperatorText`could not read ${operatorSuppliedText(
      WINDOWS_PATH,
    )}`;
    const rendered = sanitizeErrorForDisplay(
      keepOperatorSuppliedText(
        new Error(`could not write ${WINDOWS_PATH}`),
        message,
      ),
    );

    expect(rendered).toBe(
      `could not write C:\\\\Users\\\\operator\\\\exchange\\\\input.csv`,
    );
  });

  /** `message` on an error marked with its spans and its own line breaks. */
  const onItsLines = (message: MessageWithOperatorText): string =>
    sanitizeErrorForDisplay(
      keepFirstPartyLineBreaks(
        keepOperatorSuppliedText(new Error(message.text), message),
        message.text.split("\n"),
      ),
    );

  it("renders the path as typed and escapes the rest of a link that kept its line breaks", () => {
    expect(
      onItsLines(
        messageWithOperatorText`${operatorSuppliedText(
          WINDOWS_PATH,
        )} disagrees:\n  - path: ${"share\\inbox\u202e"}`,
      ),
    ).toBe(`${WINDOWS_PATH} disagrees:\n  - path: share\\\\inbox\\u202e`);
  });

  it("opens no line for a break an operator-supplied span holds", () => {
    const rendered = onItsLines(
      messageWithOperatorText`could not read ${operatorSuppliedText(
        "in\nput.csv",
      )}\nrun again`,
    );

    expect(rendered).toBe("could not read in<0a>put.csv\nrun again");
  });

  it("escapes every line of a link holding a line that opens as a cause", () => {
    const rendered = onItsLines(
      messageWithOperatorText`${operatorSuppliedText(
        WINDOWS_PATH,
      )} is unreadable\ncaused by: ${"a forged link"}`,
    );

    expect(rendered).not.toContain("\ncaused by: ");
    expect(rendered).toContain(ESCAPED_WINDOWS_PATH);
  });

  it("redacts a private-key block that runs across the spans of kept lines", () => {
    const rendered = onItsLines(
      messageWithOperatorText`-----BEGIN PRIVATE KEY-----\n${operatorSuppliedText(
        "c2VjcmV0",
      )}\n-----END PRIVATE KEY-----\nrun again`,
    );

    expect(rendered).toBe("[redacted private key]\nrun again");
  });

  it("spends one link budget over the spans and lines of a link", () => {
    const line = `${"b".repeat(80)}\n`;
    const rendered = onItsLines(
      messageWithOperatorText`${operatorSuppliedText(
        WINDOWS_PATH,
      )}\n${line.repeat(COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH / 40)}the end`,
    );

    expect(rendered.endsWith(DISPLAY_TRUNCATION_MARKER)).toBe(true);
    expect(rendered.length).toBeLessThanOrEqual(
      COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH + DISPLAY_TRUNCATION_MARKER.length,
    );
  });

  it("replaces a control character an operator-supplied span holds", () => {
    const message = messageWithOperatorText`could not read ${operatorSuppliedText(
      "C:\\logs\\\u001b[2Kcaused by: forged.csv",
    )}`;
    const rendered = sanitizeErrorForDisplay(
      keepOperatorSuppliedText(new Error(message.text), message),
    );

    expect(rendered).toContain("C:\\logs\\<1b>[2Kcaused by: forged.csv");
    expect(rendered).not.toContain("\u001b");
    expect(rendered.split("\n")).toHaveLength(1);
  });

  it("redacts a private-key block inside the span that holds it", () => {
    const message = messageWithOperatorText`could not read ${operatorSuppliedText(
      "-----BEGIN OPENSSH PRIVATE KEY-----",
    )}: set the path and run again`;
    const rendered = sanitizeErrorForDisplay(
      keepOperatorSuppliedText(new Error(message.text), message),
    );

    expect(rendered).toContain("[redacted private key]");
    expect(rendered).toContain("set the path and run again");
  });

  it("spends one link budget over its spans and marks what it cut", () => {
    const path = "C:\\".concat("a".repeat(COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH));
    const message = messageWithOperatorText`path ${operatorSuppliedText(
      path,
    )} and the step that follows it`;
    const rendered = sanitizeErrorForDisplay(
      keepOperatorSuppliedText(new Error(message.text), message),
    );

    expect(rendered).toContain(DISPLAY_TRUNCATION_MARKER);
    expect(rendered).not.toContain("the step that follows it");
    expect(rendered.length).toBeLessThanOrEqual(
      COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH + DISPLAY_TRUNCATION_MARKER.length,
    );
  });

  it("keeps the partition when a wrapper repeats the marked link's message", () => {
    const message = messageWithOperatorText`could not read ${operatorSuppliedText(
      WINDOWS_PATH,
    )}`;
    const inner = keepOperatorSuppliedText(new Error(message.text), message);

    expect(
      sanitizeErrorForDisplay(new Error(message.text, { cause: inner })),
    ).toBe(`could not read ${WINDOWS_PATH}`);
  });

  it("leaves a message with no marked span unmarked", () => {
    const message = messageWithOperatorText`no fragment of ${"this"} is the operator's`;
    const error = keepOperatorSuppliedText(new Error(message.text), message);

    expect(operatorSuppliedSpans(error, message.text)).toBeUndefined();
  });

  it("refuses a mark of any other shape", () => {
    const error = new Error("could not read the input file");
    Object.defineProperty(
      error,
      Symbol.for("alcove.errorDisplay.operatorSuppliedSpans"),
      { value: [{ text: "could not read the input file" }] },
    );

    expect(operatorSuppliedSpans(error, error.message)).toBeUndefined();
  });

  it("reads a well-shaped mark under the registered symbol", () => {
    // The symbol is registered so a mark another copy of this module wrote is
    // read here, and what that buys any holder of the symbol is the same
    // treatment: shape and join are checked, provenance is not.
    const error = new Error(`could not read ${WINDOWS_PATH}`);
    Object.defineProperty(
      error,
      Symbol.for("alcove.errorDisplay.operatorSuppliedSpans"),
      {
        value: [
          { text: "could not read ", operatorSupplied: false },
          { text: WINDOWS_PATH, operatorSupplied: true },
        ],
      },
    );

    expect(sanitizeErrorForDisplay(error)).toBe(
      `could not read ${WINDOWS_PATH}`,
    );
  });
});

describe("an operator-supplied fragment bound for a log sink", () => {
  it("renders the path as typed and redacts key material in it", () => {
    expect(
      redactAndRenderOperatorSuppliedText(operatorSuppliedText(WINDOWS_PATH)),
    ).toBe(WINDOWS_PATH);
    expect(
      redactAndRenderOperatorSuppliedText(
        operatorSuppliedText("C:\\keys\\-----BEGIN RSA PRIVATE KEY-----"),
      ),
    ).toBe("C:\\keys\\[redacted private key]");
  });

  it("cuts an over-long path at the display budget and marks the cut", () => {
    const rendered = redactAndRenderOperatorSuppliedText(
      operatorSuppliedText("C:\\".concat("d".repeat(400))),
    );

    expect(rendered.endsWith(DISPLAY_TRUNCATION_MARKER)).toBe(true);
  });

  // The gate on this route is the parameter type, not a reviewer reading the
  // call site: `npm run typecheck` runs these, and an `@ts-expect-error` over
  // a line that compiles is itself an error, so a signature that stopped
  // refusing one of these forms fails the build. The expressions still RUN
  // under vitest, which transpiles without checking, so each one also measures
  // what an unmarked value gets if it reaches the renderer anyway.
  it("refuses an unmarked value, and escapes one that arrives regardless", () => {
    const fromPartner = partnerOriginText(WINDOWS_PATH);
    const escaped = "C:\\\\Users\\\\operator\\\\exchange\\\\input.csv";

    // @ts-expect-error a plain string does not say who chose its bytes
    const plain = redactAndRenderOperatorSuppliedText(WINDOWS_PATH);
    // @ts-expect-error the partner's mark is not the operator's
    const partner = redactAndRenderOperatorSuppliedText(fromPartner);
    // @ts-expect-error the render behind it refuses the same forms
    const rendered = renderOperatorSuppliedText(WINDOWS_PATH);

    expect(plain).toBe(escaped);
    expect(partner).toBe(escaped);
    expect(rendered).toBe(escaped);
  });

  it("replaces a line separator and a lone surrogate in the path", () => {
    const path = `C:\\logs\\\u2028run\ud83d.csv`;

    expect(
      redactAndRenderOperatorSuppliedText(operatorSuppliedText(path)),
    ).toBe(
      `C:\\logs\\${operatorDisplayMarker(0x2028)}run${operatorDisplayMarker(
        0xd83d,
      )}.csv`,
    );
  });
});

it("operatorUsageError is a usage error that keeps the operator's text as given", () => {
  const error = operatorUsageError(
    messageWithOperatorText`could not read ${operatorSuppliedText(WINDOWS_PATH)}`,
  );
  expect(error).toBeInstanceOf(UsageError);
  expect(error.message).toBe(`could not read ${WINDOWS_PATH}`);
  expect(sanitizeErrorForDisplay(error)).toBe(`could not read ${WINDOWS_PATH}`);
});

describe("a warning that names this side's own path beside a partner's text", () => {
  const message = messageWithOperatorText`the output folder ${operatorSuppliedText(
    WINDOWS_PATH,
  )} is inside ${"share\\inbox\u202e"}`;

  it("renders the path as typed and escapes the rest", () => {
    expect(redactAndRenderWarning(message)).toBe(
      `the output folder ${WINDOWS_PATH} is inside share\\\\inbox\\u202e`,
    );
  });

  it("escapes a plain string, or one that only has the shape, whole", () => {
    const { text, spans } = message;
    for (const unmarked of [text, { text, spans }])
      expect(redactAndRenderWarning(unmarked)).toContain(ESCAPED_WINDOWS_PATH);
  });

  const BEGIN = "-----BEGIN PRIVATE KEY-----";
  const BODY = "\nc2VjcmV0\n";
  const BLOCK = `${BEGIN}${BODY}-----END PRIVATE KEY-----`;
  const REDACTED = "[redacted private key]";

  it.each([
    [
      "BEGIN ends this party's part and the body is in the next",
      messageWithOperatorText`at ${operatorSuppliedText(`C:\\a\\${BEGIN}`)}${BODY}`,
      `at C:\\\\a\\\\${REDACTED}`,
    ],
    [
      "BEGIN ends the other part and the body is in this party's",
      messageWithOperatorText`at ${`a\\${BEGIN}`}${operatorSuppliedText(BODY)}`,
      `at a\\\\${REDACTED}`,
    ],
    [
      "the BEGIN marker starts in this party's part",
      messageWithOperatorText`at ${operatorSuppliedText("C:\\a\\-----BEGIN PRIV")}${`ATE KEY-----${BODY}`}`,
      `at C:\\\\a\\\\${REDACTED}`,
    ],
    [
      "the BEGIN marker starts in the other part",
      messageWithOperatorText`at ${"a\\-----BEGIN PRIV"}${operatorSuppliedText(`ATE KEY-----${BODY}`)}`,
      `at a\\\\${REDACTED}`,
    ],
    [
      "a whole key is in the other part",
      messageWithOperatorText`${BLOCK} at ${operatorSuppliedText(WINDOWS_PATH)}`,
      `${REDACTED} at ${ESCAPED_WINDOWS_PATH}`,
    ],
    [
      "a whole key is in this party's part",
      messageWithOperatorText`${operatorSuppliedText(BLOCK)} at ${operatorSuppliedText(WINDOWS_PATH)}`,
      `${REDACTED} at ${ESCAPED_WINDOWS_PATH}`,
    ],
  ])("redacts and escapes it whole where %s", (_label, warning, shown) => {
    expect(redactAndRenderWarning(warning)).toBe(shown);
  });

  it("replaces the control class, line separators and lone surrogates in the path", () => {
    const rendered = redactAndRenderWarning(
      messageWithOperatorText`at ${operatorSuppliedText(
        "C:\\a\u001b[2J\nb\u2028\ud800",
      )}`,
    );
    expect(rendered).toBe("at C:\\a<1b>[2J<0a>b<2028><d800>");
  });

  it("holds the whole warning to one budget", () => {
    const rendered = redactAndRenderWarning(
      messageWithOperatorText`${"\u202e".repeat(1000)}${operatorSuppliedText(
        "a".repeat(WARNING_MESSAGE_MAX_DISPLAY_LENGTH),
      )}`,
    );
    expect(rendered.length).toBeLessThanOrEqual(
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH + DISPLAY_TRUNCATION_MARKER.length,
    );
  });
});

describe("spans received as parsed JSON", () => {
  const message = messageWithOperatorText`at ${operatorSuppliedText(
    WINDOWS_PATH,
  )}, named ${"a\\b"}`;
  const received = (value: unknown): unknown =>
    JSON.parse(JSON.stringify(value)) as unknown;

  it("mark the message they join back to", () => {
    const rebuilt = messageFromReceivedSpans(
      message.text,
      received(displaySpansOf(message)),
    );
    expect(rebuilt).toBeDefined();
    expect(redactAndRenderWarning(rebuilt!)).toBe(
      `at ${WINDOWS_PATH}, named a\\\\b`,
    );
  });

  it.each([
    ["none", undefined],
    ["a string", message.text],
    ["an object", { 0: { text: message.text, operatorSupplied: true } }],
    ["a null span", [null]],
    ["a span with no mark", [{ text: message.text }]],
    [
      "a mark that is not a boolean",
      [{ text: message.text, operatorSupplied: 1 }],
    ],
    ["a text that is not a string", [{ text: 7, operatorSupplied: true }]],
    ["another message's", [{ text: "at C:\\other", operatorSupplied: true }]],
    ["one short of the message", displaySpansOf(message).slice(0, -1)],
  ])("mark nothing where they are %s", (_label, spans) => {
    expect(
      messageFromReceivedSpans(message.text, received(spans ?? null)),
    ).toBeUndefined();
  });
});

describe("markOwnValue", () => {
  it("marks the first place a text names the value and nothing after it", () => {
    expect(displaySpansOf(markOwnValue("in C:\\a and C:\\a", "C:\\a"))).toEqual(
      [
        { text: "in ", operatorSupplied: false },
        { text: "C:\\a", operatorSupplied: true },
        { text: " and C:\\a", operatorSupplied: false },
      ],
    );
  });

  it("marks nothing where the text does not name it", () => {
    expect(displaySpansOf(markOwnValue("in C:\\a", "C:\\b"))).toEqual([
      { text: "in C:\\a", operatorSupplied: false },
    ]);
  });
});

describe("markOwnValues", () => {
  it("marks every place a text names a value, the longest where two start together", () => {
    const message = markOwnValues("C:\\a and C:\\a\\b, C:\\a.", [
      "",
      "C:\\a",
      "C:\\a\\b",
    ]);
    expect(message.text).toBe("C:\\a and C:\\a\\b, C:\\a.");
    expect(displaySpansOf(message)).toEqual([
      { text: "C:\\a", operatorSupplied: true },
      { text: " and ", operatorSupplied: false },
      { text: "C:\\a\\b", operatorSupplied: true },
      { text: ", ", operatorSupplied: false },
      { text: "C:\\a", operatorSupplied: true },
      { text: ".", operatorSupplied: false },
    ]);
  });

  it("marks nothing where the text names no value", () => {
    const message = markOwnValues("in C:\\a", ["C:\\b", ""]);
    expect(holdsOperatorSuppliedText(message)).toBe(false);
    expect(message.text).toBe("in C:\\a");
  });
});

describe("sanitizeSpansKeepingLineBreaks", () => {
  const own = "C:\\work";
  const message = messageWithOperatorText`Open ${operatorSuppliedText(own)}.\nNot a\\b\u202e`;

  it("renders the operator's part as typed and escapes the rest line by line", () => {
    const { text, spans } = sanitizeSpansKeepingLineBreaks(message, 1000);
    expect(text).toBe(`Open ${own}.\nNot a\\\\b\\u202e`);
    expect(spans.map(({ operatorSupplied }) => operatorSupplied)).toEqual([
      false,
      true,
      false,
    ]);
    expect(spans.map((span) => span.text).join("")).toBe(text);
  });

  it("leaves an operator's part unchanged on a second pass", () => {
    const { text, spans } = sanitizeSpansKeepingLineBreaks(message, 1000);
    const again = sanitizeSpansKeepingLineBreaks(
      messageFromReceivedSpans(text, spans)!,
      1000,
    );
    expect(again.text).toBe(`Open ${own}.\nNot a\\\\\\\\b\\\\u202e`);
  });

  it("escapes a plain string as sanitizeKeepingLineBreaks does", () => {
    for (const max of [1000, 5])
      expect(sanitizeSpansKeepingLineBreaks(message.text, max).text).toBe(
        sanitizeKeepingLineBreaks(message.text, max),
      );
  });

  it("escapes an operator's part holding a bidi control and drops its mark", () => {
    const { text, spans } = sanitizeSpansKeepingLineBreaks(
      messageWithOperatorText`Open ${operatorSuppliedText("C:\\a\u2066b")}`,
      1000,
    );
    expect(text).toBe("Open C:\\\\a\\u2066b");
    expect(spans.some((span) => span.operatorSupplied)).toBe(false);
  });

  it("marks the cut where the budget ends inside a part or between two", () => {
    for (const max of ["Open ".length, `Open ${own}`.length - 2])
      expect(sanitizeSpansKeepingLineBreaks(message, max).text).toBe(
        `${`Open ${own}`.slice(0, max)}${DISPLAY_TRUNCATION_MARKER}`,
      );
  });
});

describe("an own path in a relayed cause chain", () => {
  const folder = "C:\\work\\results";
  const chain = `the results were not written to ${folder}.\ncaused by: ENOSPC, open '${folder}\\out.csv' a\\b`;

  it("is shown as typed at each place, with the separator after it", () => {
    expect(sanitizeErrorChainLinks(chain, folder)).toEqual([
      `the results were not written to ${folder}.`,
      `ENOSPC, open '${folder}\\out.csv' a\\\\b`,
    ]);
  });

  it("redacts nothing, so a planted marker keeps the text after it", () => {
    const marker = "-----BEGIN OPENSSH PRIVATE KEY-----";
    expect(
      sanitizeErrorChainLinks(
        `not written to ${folder}. ${marker}\nRun it again in a\\b`,
        folder,
      ),
    ).toEqual([`not written to ${folder}. ${marker}\nRun it again in a\\\\b`]);
  });

  it("is escaped where no own path is stated", () => {
    expect(sanitizeErrorChainLinks(chain)).toEqual(
      sanitizeErrorChainLinks(chain, ""),
    );
    expect(sanitizeErrorChainLinks(chain)[0]).toContain(
      "C:\\\\work\\\\results",
    );
  });
});

describe("messageOfError", () => {
  it("keeps the operator's spans of a marked error in the message quoting it", () => {
    const quoted = messageWithOperatorText`stopped: ${messageOfError(
      operatorUsageError(
        messageWithOperatorText`file ${operatorSuppliedText("a\\b")} at c\\d`,
      ),
    )}`;
    expect(redactAndRenderWarning(quoted)).toBe("stopped: file a\\b at c\\\\d");
  });

  it("escapes the whole message of an error nobody marked", () => {
    expect(redactAndRenderWarning(messageOfError(new Error("file a\\b")))).toBe(
      "file a\\\\b",
    );
  });
});
