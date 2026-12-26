/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { ConnectionError } from "@alcove/errors/errors";

import "@mantine/core/styles.css";

import { AcceptorExchangeSection } from "@exchange/AcceptorExchangeSection";
import { InviterExchangeSection } from "@exchange/InviterExchangeSection";
import { failureFor } from "@exchange/runFailure";
import { initialRun } from "@exchange/exchangeRun";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { GeneratedInvitation } from "@psi/invitation";
import type { RunFailure } from "@exchange/runFailure";

// The failure alert after the browser's registration with the coordination
// server fails offers what the cause allows, in each seat. A refused key meets
// the same refusal on every retry, so Try again is withheld and a fresh
// invitation, where the Coordination server is changed, is the way on. A
// connection that failed, or a role a stale registration still holds, can
// succeed on a retry, which stays the only offer.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

const EXPIRES = new Date(Date.now() + 60 * 60 * 1000).toISOString();

const FRESH_INVITATION = "Start over with a fresh invitation";

/** The error the browser's rendezvous raises for `cause`. */
function registrationError(cause: FailureCause, kind: "transport" | "usage") {
  return markFailureCause(
    new ConnectionError(failureCauseSentence(cause), kind),
    cause,
  );
}

const KINDS: Array<{
  name: string;
  cause: FailureCause;
  kind: "transport" | "usage";
  retryOffered: boolean;
}> = [
  {
    name: "coordination-key-refused",
    cause: { kind: "coordination-key-refused" },
    kind: "usage",
    retryOffered: false,
  },
  {
    name: "coordination-server-connection-failed",
    cause: {
      kind: "coordination-server-connection-failed",
      failure: "server-error",
    },
    kind: "transport",
    retryOffered: true,
  },
  {
    name: "role-taken",
    cause: { kind: "role-taken", at: "coordination-server" },
    kind: "usage",
    retryOffered: true,
  },
];

function renderInviter(failure: RunFailure): void {
  const invitation: Pick<
    GeneratedInvitation,
    "encoded" | "deepLink" | "expires"
  > = {
    encoded: "TOKEN",
    deepLink: "https://psi.alcoveproject.org/accept#TOKEN",
    expires: EXPIRES,
  };
  app.render(
    createElement(InviterExchangeSection, {
      invitation: invitation as GeneratedInvitation,
      inviterName: "County Health Department",
      run: initialRun("inviter"),
      outputs: undefined,
      failure,
      runRecord: undefined,
      warnings: [],
      partnerAcceptsByCli: false,
      serverJob: false,
      jobId: undefined,
      reattached: undefined,
      reattaching: false,
      onTryAgain: () => {},
      onStartOver: () => {},
      onReopenConfiguration: () => {},
      onPartnerCertificateAnswered: () => {},
      onAbandon: () => {},
    }),
  );
}

function renderAcceptor(failure: RunFailure): void {
  const endpoint = { channel: "sftp", host: "sftp.example.org" } as const;
  const invitation = {
    source: "reviewed",
    terms: { expires: EXPIRES, connectionEndpoint: endpoint },
    endpoint,
    invitationReference: "00000000-0000-4000-8000-000000000001",
  } as unknown as AcceptableInvitation;
  app.render(
    createElement(AcceptorExchangeSection, {
      invitation,
      run: initialRun("acceptor"),
      outputs: undefined,
      failure,
      runRecord: undefined,
      runWarnings: [],
      serverJob: false,
      peerTimeoutMs: undefined,
      jobId: undefined,
      reattached: undefined,
      reattaching: false,
      onTryAgain: () => {},
      onTryAgainWithDefaultRelay: () => {},
      onFixColumns: () => {},
      onChangeConnectionSettings: () => {},
      onPartnerCertificateAnswered: () => {},
      onAbandon: () => {},
    }),
  );
}

/** Whether the alert offers a control named `name`. */
function offers(name: string): boolean {
  return Array.from(
    app.container.querySelectorAll('[role="alert"] button, [role="alert"] a'),
    (control) => control.textContent.trim(),
  ).includes(name);
}

describe.each(KINDS)("a $name registration failure", (spec) => {
  const failure = (seat: "inviter" | "acceptor") =>
    failureFor("exchange", registrationError(spec.cause, spec.kind), {
      channel: "browser",
      seat,
    });

  test(`in the inviter's alert ${spec.retryOffered ? "offers Try again alone" : "withholds Try again and offers a fresh invitation"}`, async () => {
    renderInviter(failure("inviter"));

    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(offers("Try again")).toBe(spec.retryOffered);
    expect(offers(FRESH_INVITATION)).toBe(!spec.retryOffered);
  });

  test(`in the acceptor's alert ${spec.retryOffered ? "offers Try again alone" : "withholds Try again and offers a fresh invitation"}`, async () => {
    renderAcceptor(failure("acceptor"));

    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(offers("Try again")).toBe(spec.retryOffered);
    expect(offers(FRESH_INVITATION)).toBe(!spec.retryOffered);
  });
});
