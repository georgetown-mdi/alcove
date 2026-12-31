import { describe, expect, test } from "vitest";

import {
  AuthenticationError,
  ConnectionError,
  LocalCopyBehindError,
} from "@alcove/errors/errors";
import {
  KEY_EXCHANGE_ABORT,
  markPartnerAbortedKeyExchange,
  markUnencryptedMessageRefused,
} from "@alcove/connection/keyExchangeAbort";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { MESSAGE_ENDED_RUN_TITLE, failureFor } from "@exchange/runFailure";
import { authenticateExchange } from "@psi/authenticateExchange";

import type { HandshakeRole } from "@alcove/connection/handshakeRole";

/** The failure of a key exchange whose first message from the other side is
 * the abort a partner that starts again sends. */
async function stoppedByPartner(role: HandshakeRole): Promise<unknown> {
  const [own, partner] = createMessagePipe();
  await partner.send(KEY_EXCHANGE_ABORT);
  return authenticateExchange(own, role, generateSharedSecret()).then(
    () => {
      throw new Error("the key exchange completed");
    },
    (error: unknown) => error,
  );
}

/** Both sides' failures where they hold different secrets. */
async function differentSecrets(): Promise<Array<unknown>> {
  const [a, b] = createMessagePipe();
  const settled = await Promise.allSettled([
    authenticateExchange(a, "initiator", generateSharedSecret()),
    authenticateExchange(b, "responder", generateSharedSecret()),
  ]);
  return settled.map((side) =>
    side.status === "rejected" ? (side.reason as unknown) : undefined,
  );
}

describe("a key exchange the other side's abort ended", () => {
  test.each(["initiator", "responder"] as const)(
    "over SFTP offers the acceptor the retry on the same invitation, as the %s",
    async (role) => {
      const error = await stoppedByPartner(role);
      const failure = failureFor("security", error, {
        channel: "sftp",
        seat: "acceptor",
      });
      expect(failure).toMatchObject({
        category: "exchange",
        retry: "offered",
        title: MESSAGE_ENDED_RUN_TITLE,
      });
      expect(failure.message).toContain(
        "This can happen when your partner starts their run again.",
      );
      expect(failure.message).not.toContain("invitation");
      expect(failure.retryStep).toContain("with the same invitation");
    },
  );

  test.each(["initiator", "responder"] as const)(
    "over SFTP offers the inviter the retry beside a fresh invitation, as the %s",
    async (role) => {
      const error = await stoppedByPartner(role);
      const failure = failureFor("security", error, {
        channel: "sftp",
        seat: "inviter",
      });
      expect(failure).toMatchObject({
        category: "exchange",
        retry: "offered",
        title: MESSAGE_ENDED_RUN_TITLE,
        freshInvitationBesideRetry: true,
      });
      expect(failure.retryStep).toContain("Start over with a fresh invitation");
    },
  );

  test.each(["browser", "filedrop", undefined] as const)(
    "on the %s channel keeps the partner check's copy",
    async (channel) => {
      const error = await stoppedByPartner("initiator");
      expect(
        failureFor("security", error, { channel, seat: "acceptor" }),
      ).toMatchObject({
        category: "security",
        retry: "withheld",
        title: "Could not verify your partner",
      });
    },
  );
});

test.each(["acceptor", "inviter"] as const)(
  "different secrets keep the partner check's copy over SFTP for the %s",
  async (seat) => {
    const failures = await differentSecrets();
    for (const error of failures)
      expect(
        failureFor("security", error, { channel: "sftp", seat }),
      ).toMatchObject({
        category: "security",
        retry: "withheld",
        title: "Could not verify your partner",
      });
  },
);

test("an abort that states something keeps the copy it had over SFTP", () => {
  expect(
    failureFor(
      "security",
      markPartnerAbortedKeyExchange(new AuthenticationError("refused")),
      { channel: "sftp", seat: "acceptor" },
    ).title,
  ).toBe("Could not verify your partner");
  const behind = failureFor(
    "security",
    markPartnerAbortedKeyExchange(new LocalCopyBehindError()),
    { channel: "sftp", seat: "acceptor" },
  );
  expect(behind.retry).toBe("withheld");
  expect(behind.message).toContain("older than the one on the other side");
});

describe("an unencrypted message refused after the key exchange", () => {
  const refused = () =>
    new ConnectionError("the exchange failed", "transport", {
      cause: markUnencryptedMessageRefused(
        new ConnectionError("an unencrypted message was refused", "security"),
      ),
    });

  test.each([
    ["acceptor", "ask your partner for a new invitation", undefined],
    ["inviter", "choose Start over with a fresh invitation", true],
  ] as const)(
    "over SFTP offers the %s the retry on the same invitation",
    (seat, after, freshInvitationBesideRetry) => {
      const failure = failureFor("security", refused(), {
        channel: "sftp",
        seat,
      });
      expect(failure).toMatchObject({
        category: "exchange",
        retry: "offered",
        title: MESSAGE_ENDED_RUN_TITLE,
      });
      expect(failure.freshInvitationBesideRetry).toBe(
        freshInvitationBesideRetry,
      );
      expect(failure.message).toBe(
        "The run read a message in the folder that it could not accept. This " +
          "can happen when your partner starts their run again.",
      );
      expect(failure.retryStep).toBe(
        "Choose Try again to run with the same invitation. If that run ends " +
          `the same way, ${after}.`,
      );
    },
  );

  test.each(["browser", "filedrop", undefined] as const)(
    "on the %s channel keeps the partner check's copy",
    (channel) => {
      expect(
        failureFor("security", refused(), { channel, seat: "acceptor" }),
      ).toMatchObject({
        category: "security",
        retry: "withheld",
        title: "Could not verify your partner",
      });
    },
  );
});
