import { vi } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import {
  type ConnectionEndpoint,
  type InvitationToken,
} from "@alcove/exchange-file/invitation";
import { type LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getLogger } from "@alcove/untrusted-text/logger";

import { displayInvitation } from "../src/invitationDisplay";

// The columns satisfying the sample invitation's linkage keys, none of which is
// disclosed to the partner (inferMetadata gives a recognized linkage alias
// is_payload: false), so a CSV of these alone sends nothing.
export const LINKAGE_COLUMNS = ["first_name", "last_name", "dob", "ssn"];

const USABLE_VALUES: Readonly<Record<string, string>> = {
  first_name: "Alice",
  last_name: "Smith",
  dob: "1990-01-02",
  ssn: "223456789",
};

/** A value an exchange can match on for `column`, so a run whose input has it
 * is not refused over a blank column; filler for any other. */
export const fillerValue = (column: string): string =>
  USABLE_VALUES[column] ?? "x";

/**
 * The built-in rule set narrowed to the keys {@link LINKAGE_COLUMNS} supports, the
 * way a party's own file narrows it. Every terms fixture accept.test.ts and
 * invitationDisplay.test.ts build uses it, on both sides: an acceptance is
 * refused unless its CSV can satisfy every key the invitation declares, so terms
 * declaring a key no test CSV here holds would refuse every acceptance below.
 */
export function sampleTerms(identity: string): LinkageTerms {
  return getDefaultLinkageTerms(identity, inferMetadata(LINKAGE_COLUMNS, []));
}

/** An expiry an hour past the current time, always in the invitation's future. */
export const FUTURE = () => new Date(Date.now() + 3_600_000).toISOString();

/** A minimal, schema-valid invitation token for the given expiry and endpoint. */
export function sampleToken(
  expires?: string,
  connectionEndpoint?: ConnectionEndpoint,
): InvitationToken {
  return {
    version: "1",
    linkageTerms: sampleTerms("Inviter Org"),
    sharedSecret: generateSharedSecret(),
    expires,
    connectionEndpoint,
  };
}

/**
 * Renders displayInvitation into the joined info-log output, through the same
 * log-writing sink the unattended path renders to and spying on the given logger
 * so each test can assert against its own logger instance. The acceptor's own
 * outbound-send set defaults to undefined (the not-yet-known case), so a test
 * exercising an unrelated line need not supply one.
 */
export function renderDisplayInvitation(
  log: ReturnType<typeof getLogger>,
  token: InvitationToken,
  ownOutboundSend?: ReadonlyArray<string>,
  promptFollows = true,
): string {
  const infoSpy = vi.spyOn(log, "info");
  try {
    displayInvitation({
      token,
      ownOutboundSend,
      emit: (line) => {
        log.info(line);
      },
      promptFollows,
    });
    return infoSpy.mock.calls.map((c) => String(c[0])).join("\n");
  } finally {
    infoSpy.mockRestore();
  }
}

// The display's marked label for the acceptor's own outbound-send columns,
// spelled out rather than derived from CONSENT_FACTS, so a marker that silently
// changed vocabulary reddens the assertions using it instead of following the
// table.
export const OUTBOUND_SEND_LABEL = "columns you will send (enforced)";

// The two headings the repeated decision block can sit under. Only the framing
// differs: a prompt follows on one path and nothing does on the other.
export const REPEAT_HEADING = "Before you accept, repeated from above:";
export const REPEAT_HEADING_UNATTENDED = "Repeated from above:";
