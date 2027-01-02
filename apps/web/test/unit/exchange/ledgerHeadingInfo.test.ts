import { describe, expect, test } from "vitest";

import {
  LEDGER_HEADING_INFO,
  PARTNER_INVITATION_EXPIRES_INFO,
} from "@exchange/ledgerHeadingInfo";

describe("the ledger's heading explanations", () => {
  test("the send rows have no explanation, so they render without an info icon", () => {
    expect(LEDGER_HEADING_INFO["You will send"]).toBeUndefined();
    expect(LEDGER_HEADING_INFO["You sent"]).toBeUndefined();
  });

  test("the receive rows name the columns the partner sends", () => {
    expect(LEDGER_HEADING_INFO["You will receive"]).toBe(
      "What you get when the exchange finishes, if anything: the records " +
        "you both hold and any columns your partner sends, or only how many " +
        "records you have in common.",
    );
    expect(LEDGER_HEADING_INFO["You received"]).toBe(
      "What arrived when the exchange finished, if anything: the records " +
        "you both hold and any columns your partner sent, or only how many " +
        "records you have in common.",
    );
  });

  test("only the accepting party is told of an invitation that stops early", () => {
    const shared =
      "When the invitation stops working. If it expires before the exchange " +
      "runs, a new invitation is needed.";
    expect(LEDGER_HEADING_INFO.Expires).toBe(shared);
    expect(PARTNER_INVITATION_EXPIRES_INFO).toBe(
      `${shared} If your partner made it with a command that waits for you, ` +
        "it stops working when that command does, which can be sooner.",
    );
  });

  test("the matched-on row says its entries are the names of keys", () => {
    expect(LEDGER_HEADING_INFO["Matched on"]).toMatch(
      /^The names of the matching keys .* tried in order\. /,
    );
  });
});
