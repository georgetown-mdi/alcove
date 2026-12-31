/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { ConnectionError } from "@alcove/errors/errors";

import "@mantine/core/styles.css";

import { AcceptorExchangeSection } from "@exchange/AcceptorExchangeSection";
import { InviterExchangeSection } from "@exchange/InviterExchangeSection";
import { WebAcceptorExchangeSection } from "@web/WebAcceptorExchangeSection";
import { WebInviterExchangeSection } from "@web/WebInviterExchangeSection";
import { failureFor } from "@exchange/runFailure";
import { initialRun } from "@exchange/exchangeRun";

import { RelayedTerminalError } from "@psi/jobClient/serverJobExchangeDriver";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import {
  failureArea,
  failureBox,
  failureControlNames,
  failureControls,
} from "./failureArea";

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

const START_PAGE = "Go to start page";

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

const INVITER_INVITATION = {
  encoded: "TOKEN",
  deepLink: "https://psi.alcoveproject.org/accept#TOKEN",
  expires: EXPIRES,
} satisfies Pick<
  GeneratedInvitation,
  "encoded" | "deepLink" | "expires"
> as GeneratedInvitation;

const ENDPOINT = { channel: "sftp", host: "sftp.example.org" } as const;

const ACCEPTOR_INVITATION = {
  source: "reviewed",
  terms: { expires: EXPIRES, connectionEndpoint: ENDPOINT },
  endpoint: ENDPOINT,
  invitationReference: "00000000-0000-4000-8000-000000000001",
} as unknown as AcceptableInvitation;

function renderInviter(
  failure: RunFailure,
  onAbandon: () => void = () => {},
): void {
  app.render(
    createElement(WebInviterExchangeSection, {
      invitation: INVITER_INVITATION,
      inviterName: "County Health Department",
      run: initialRun("inviter"),
      outputs: undefined,
      failure,
      runRecord: undefined,
      warnings: [],
      partnerAcceptsByCli: false,
      onTryAgain: () => {},
      onStartOver: () => {},
      onAbandon,
    }),
  );
}

function renderAcceptor(
  failure: RunFailure,
  onAbandon: () => void = () => {},
): void {
  app.render(
    createElement(WebAcceptorExchangeSection, {
      invitation: ACCEPTOR_INVITATION,
      run: initialRun("acceptor"),
      outputs: undefined,
      failure,
      runRecord: undefined,
      runWarnings: [],
      onTryAgain: () => {},
      onTryAgainWithDefaultRelay: () => {},
      onFixColumns: () => {},
      onChangeConnectionSettings: () => {},
      onAbandon,
    }),
  );
}

/** Whether the failure offers a control named `name`. */
function offers(name: string): boolean {
  return failureControlNames().includes(name);
}

const SEATS = [
  { seat: "inviter", render: renderInviter },
  { seat: "acceptor", render: renderAcceptor },
] as const;

function relayedError(report: string, cause: FailureCause | undefined) {
  return Object.assign(new RelayedTerminalError(report), {
    failureCause: cause,
  });
}

function relayedSecurityFailure(
  seat: "inviter" | "acceptor",
  cause?: FailureCause,
): RunFailure {
  return failureFor(
    "security",
    relayedError("a message failed its integrity check", cause),
    { channel: "sftp", seat },
  );
}

// A security failure the console relays with no cause it knows may say nothing
// about the partner or the invitation, so neither seat offers a new one. The
// top bar has no link on a narrow screen, so the start page is offered.
describe.each(SEATS)(
  "a relayed security failure, $seat",
  ({ seat, render }) => {
    test("with no cause offers the start page alone", async () => {
      const onAbandon = vi.fn();
      render(relayedSecurityFailure(seat), onAbandon);

      await expect.element(failureBox()).toBeVisible();
      expect(failureControlNames()).toEqual([START_PAGE]);
      const [startPage] = failureControls();
      expect(startPage.getAttribute("href")).toBe("/quick");
      expect((await failureArea()).element().textContent).not.toMatch(
        /invitation/i,
      );

      startPage.addEventListener("click", (event) => event.preventDefault());
      await userEvent.click(startPage);
      expect(onAbandon).toHaveBeenCalledTimes(1);
    });

    test("with a failed partner check offers a fresh invitation", async () => {
      render(relayedSecurityFailure(seat, { kind: "partner-not-verified" }));

      const alert = failureBox();
      await expect.element(alert).toBeVisible();
      await expect.element(alert).toHaveFocus();
      expect(failureControlNames()).toEqual([FRESH_INVITATION]);
      expect(
        alert.element().querySelector("button, a"),
        "a change to an offer would have the whole alert spoken again",
      ).toBeNull();
    });

    test("leaves another failure whose step is outside this app with no action", async () => {
      const cause = {
        kind: "coordination-certificate-unverified",
        check: "failed",
      } as const;
      render(
        failureFor(
          "exchange",
          relayedError(failureCauseSentence(cause), cause),
          {
            channel: "browser",
            seat,
          },
        ),
      );

      await expect.element(failureBox()).toBeVisible();
      expect(failureControlNames()).toEqual([]);
    });
  },
);

describe("the start page offered over a record not downloaded", () => {
  const onAbandon = vi.fn();
  const shared = {
    run: initialRun("inviter"),
    outputs: undefined,
    onTryAgain: () => {},
    onAbandon,
    keepOpen: [],
    runFiles: undefined,
    recordConfirm: { title: "Leave this record?", body: "It is deleted." },
  };
  test.each([
    {
      seat: "inviter",
      section: () =>
        createElement(InviterExchangeSection, {
          ...shared,
          invitation: INVITER_INVITATION,
          failure: relayedSecurityFailure("inviter"),
          warnings: [],
          partnerAcceptsByCli: true,
          onStartOver: () => {},
        }),
    },
    {
      seat: "acceptor",
      section: () =>
        createElement(AcceptorExchangeSection, {
          ...shared,
          invitation: ACCEPTOR_INVITATION,
          failure: relayedSecurityFailure("acceptor"),
          runWarnings: [],
          onFixColumns: () => {},
          freshInvitationNote: "a note on the next invitation",
        }),
    },
  ])("is confirmed first in the $seat's seat", async ({ section }) => {
    onAbandon.mockClear();
    app.render(section());

    await expect.element(failureBox()).toBeVisible();
    expect(failureControlNames()).toEqual([START_PAGE]);
    expect(page.getByText("a note on the next invitation").query()).toBeNull();
    await userEvent.click(page.getByRole("button", { name: START_PAGE }));
    await expect.element(page.getByText("It is deleted.")).toBeVisible();
    expect(onAbandon).not.toHaveBeenCalled();
  });
});

describe("a stopped accept whose way on is its files, once the invitation expired", () => {
  test.each([
    { retry: "offered" as const, names: [FRESH_INVITATION] },
    { retry: "withheld" as const, names: [] },
  ])("with its retry $retry offers $names", async ({ retry, names }) => {
    app.render(
      createElement(AcceptorExchangeSection, {
        invitation: {
          ...ACCEPTOR_INVITATION,
          terms: {
            ...ACCEPTOR_INVITATION.terms,
            expires: new Date(Date.now() - 1000).toISOString(),
          },
        },
        run: initialRun("acceptor"),
        outputs: undefined,
        failure: {
          category: "exchange",
          title: "The exchange stopped",
          message: "Change alcove.yaml.",
          retry,
          opensFilesAgain: true,
        },
        runWarnings: [],
        onTryAgain: () => {},
        onFixColumns: () => {},
        onAbandon: () => {},
        keepOpen: [],
        runFiles: undefined,
      }),
    );

    await expect.element(failureBox()).toBeVisible();
    expect(failureControlNames()).toEqual(names);
  });
});

test("a refused key's step in the inviter's alert names the button beside it", async () => {
  renderInviter(
    failureFor(
      "exchange",
      registrationError({ kind: "coordination-key-refused" }, "usage"),
      { channel: "browser", seat: "inviter" },
    ),
  );

  await expect
    .element(failureBox())
    .toMatchTextContent(
      `Choose ${FRESH_INVITATION}, change the Coordination server under ` +
        "Connection settings, and send your partner the new invitation.",
    );
  expect(offers(FRESH_INVITATION)).toBe(true);
});

describe.each(KINDS)("a $name registration failure", (spec) => {
  const failure = (seat: "inviter" | "acceptor") =>
    failureFor("exchange", registrationError(spec.cause, spec.kind), {
      channel: "browser",
      seat,
    });

  test(`in the inviter's alert ${spec.retryOffered ? "offers Try again alone" : "withholds Try again and offers a fresh invitation"}`, async () => {
    renderInviter(failure("inviter"));

    await expect.element(failureBox()).toBeVisible();
    expect(offers("Try again")).toBe(spec.retryOffered);
    expect(offers(FRESH_INVITATION)).toBe(!spec.retryOffered);
  });

  test(`in the acceptor's alert ${spec.retryOffered ? "offers Try again alone" : "withholds Try again and offers a fresh invitation"}`, async () => {
    renderAcceptor(failure("acceptor"));

    await expect.element(failureBox()).toBeVisible();
    expect(offers("Try again")).toBe(spec.retryOffered);
    expect(offers(FRESH_INVITATION)).toBe(!spec.retryOffered);
  });
});
