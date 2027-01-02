/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real
// geometry: without it the Stepper's completed-step icon has no size
// bound and blankets the top bar, intercepting unrelated clicks.
import "@mantine/core/styles.css";

import {
  OperatorConfigError,
  PartnerProtocolRefusalError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { COUNT_ONLY_DISCLOSURE_STATEMENT } from "@alcove/consent/consentFacts";
import { DEFAULT_PEER_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import { LEGAL_AGREEMENT_LABELS } from "@alcove/consent/termsSettingLabels";
import { NO_MATCH_ADVICE } from "@alcove/exchange/noMatchAdvice";
import { SAMPLE_INVITER_FILE_NAME } from "@alcove/sample-data/sampleData";
import { assertTransformsCompile } from "@alcove/standardization/linkageSatisfiability";
import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { describeResolvedMatching } from "@alcove/exchange/pairTableProjection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { minimalPreparedExchange } from "@alcove/exchange/testing/minimalExchange";

import { STEP_STATE_KEY } from "@exchange/stepHistory";

import {
  SAMPLE_INVITATIONS_STORAGE_KEY,
  createdFromSampleInThisBrowser,
} from "@web/sampleInvitationRecord";

import { ATTACH_AGREEMENT_DESCRIPTION } from "@exchange/AgreementTab";
import { WebLobby } from "@web/WebLobby";

import {
  LIVE_INVITATION_KEPT,
  SAVED_INVITATION_KEPT,
  SAVED_INVITATION_REPLACED,
  SAVED_LATE_REPLACED,
  SEPARATOR_PROBLEM,
} from "@web/webInviterScreenModel";
import {
  SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT,
  UNREADABLE_HOST_PASTE,
} from "@psi/sftpServerFields";
import { COUNT_ONLY_CHOICE_CAVEAT } from "@psi/formatting";
import { InvitationFileError } from "@psi/invitation";
import { WebInviterScreen as InviterScreen } from "@web/WebInviterScreen";
import { stagesFor } from "@exchange/exchangeRun";
import styles from "@styles/app.module.css";

import { emptySftpSignIn, sftpSignInError } from "@exchange/sftpSignIn";
import { BrowserHostKeyFirstUseRefusedError } from "@psi/transport/browserSsh/browserHostKeyTrust";
import { BrowserSshPasswordRefusedError } from "@psi/transport/browserSsh/browserSshErrors";
import { SFTP_PASSWORD_LABEL } from "@web/SftpSignInFields";
import { SFTP_SIGN_IN_REFUSED_TITLE } from "@exchange/runFailure";
import { writeSftpRelaySetting } from "@psi/transport/sftpRelaySetting";

// The ledger and demotion-notice expectations derive their form from this
// function, so they pin that those sinks have the same form step 2's chips do,
// not what that form is; the literal FSI/PDI expectations live in
// apps/web/test/unit/components/columnNameDisplay.test.ts.
import {
  AFTER_FILE_DIALOG_MS,
  AFTER_FILE_NAMED_MS,
} from "@components/useDeferredAnnouncement";
import { CSV_DELIMITER_LOCAL_NOTICE } from "@components/CsvDelimiterField";
import { CSV_DELIMITER_OTHER } from "@components/csvDelimiterChoice";
import { isolatedColumnName } from "@components/ColumnName";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { pasteText, shownAndHeldText } from "./pasteText";
import { captureDownloads } from "./captureDownloads";
import { expectConsole } from "./expectedConsole";
import { expectSharedFolderPartnerNote } from "./sharedFolderPartnerNote";
import { failureArea } from "./failureArea";
import { listenForStatus } from "./spokenStatus";
import { openDisclosure } from "./collapsePanels";
import { reachReviewCreate as reachSharedReviewCreate } from "./acceptFixtures";
import { tabTo } from "./keyboardOnly";

import {
  TEST_RUN_COMPLETION,
  lifecycleCall,
  lifecycleCalls,
} from "./moduleMocks";

import type {
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { HostedSftpRunState } from "@exchange/hostedSftpRun";
import type { PreparedExchange } from "@alcove/exchange/exchange";

// The hosted build's instructions link, written out so a changed target fails.
const INSTRUCTIONS_HOME_URL = "https://alcoveproject.org/instructions";

// The grid's control labels isolate the header they name (the treatment
// MetadataGrid applies), so selectors derive the label from the
// same function rather than restating its output.
const typeLabel = (name: string) => `Type for ${isolatedColumnName(name)}`;
const usedLabel = (name: string) =>
  `How it is used: ${isolatedColumnName(name)}`;

// The exchange screens touch the router boundary (the lobby's Links). This
// suite asserts the screen's structure, landmarks, and tokens, not navigation.
const navigations = vi.hoisted(() => [] as Array<unknown>);
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock({
    onNavigate: (options) => navigations.push(options),
  }),
);

// Swap the mint per-test to drive the create action's failure paths, which a
// real (validated-before-arming) mint cannot reach deterministically. With
// `fail` unset it delegates to the real generateInvitation, so the happy-path
// create below runs against the real mint boundary (the csvLoad pattern from
// fileAcquire.test.ts).
const mintHarness = vi.hoisted(() => ({
  fail: undefined as Error | undefined,
  /** What a mint waits for before it starts. */
  hold: undefined as Promise<void> | undefined,
}));
vi.mock("@psi/invitation", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    generateInvitation: async (params: unknown) => {
      await mintHarness.hold;
      if (mintHarness.fail !== undefined) throw mintHarness.fail;
      return (actual.generateInvitation as (p: unknown) => Promise<unknown>)(
        params,
      );
    },
  };
});

// The hosted SFTP run's connection, which loads by dynamic import: the probe
// records each check of the server's key and presents a fixed key, and the
// open records what the run signs in with and stops there, so nothing dials.
const PRESENTED_KEY = {
  fingerprint: `SHA256:${"B".repeat(43)}`,
  keyType: "ssh-ed25519",
};
const sftpRunHarness = vi.hoisted(() => ({
  probedWith: [] as Array<unknown>,
  openedWith: [] as Array<Record<string, unknown>>,
}));
vi.mock("@psi/transport/sftpRunConnection", () => ({
  browserSftpHostKeyProbe: (endpoint: unknown) => () => {
    sftpRunHarness.probedWith.push(endpoint);
    return Promise.resolve({
      fingerprint: `SHA256:${"B".repeat(43)}`,
      keyType: "ssh-ed25519",
    });
  },
  openSftpRunConnection: (options: Record<string, unknown>) => {
    sftpRunHarness.openedWith.push(options);
    return Promise.reject(new Error("the test stops at the open"));
  },
}));

// What each hosted SFTP run state on the page last held to sign in with.
const sftpSignInHarness = vi.hoisted(() => ({
  held: new Map<string, unknown>(),
}));
vi.mock("@exchange/hostedSftpRun", async (importOriginal) => {
  const actual = await importOriginal<{
    useHostedSftpRun: () => HostedSftpRunState;
  }>();
  const { useId } = await import("react");
  return {
    ...actual,
    useHostedSftpRun: () => {
      const state = actual.useHostedSftpRun();
      sftpSignInHarness.held.set(useId(), state.signIn);
      return state;
    },
  };
});

// Defer or fail the CSV parse per-test to observe in-flight state (the
// Continue gate, the abort signal) and the read-failure path, which a real
// parse of an inline File cannot reach deterministically. With both settings
// unset it delegates to the real loader.
const csvLoadHarness = vi.hoisted(() => ({
  defer: false,
  fail: undefined as Error | undefined,
  lastSignal: undefined as AbortSignal | undefined,
  /** The file and separator of the last read. */
  lastRead: undefined as { name: string; delimiter?: string } | undefined,
  resolve: undefined as ((value: unknown) => void) | undefined,
}));
vi.mock("@psi/workers/csvParseController", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    loadCSVFileOffMainThread: (
      file: File,
      options?: { signal?: AbortSignal; delimiter?: string },
    ) => {
      csvLoadHarness.lastRead = {
        name: file.name,
        ...(options?.delimiter !== undefined && {
          delimiter: options.delimiter,
        }),
      };
      csvLoadHarness.lastSignal = options?.signal;
      if (csvLoadHarness.fail !== undefined)
        return Promise.reject(csvLoadHarness.fail);
      if (!csvLoadHarness.defer)
        return (
          actual.loadCSVFileOffMainThread as (
            f: unknown,
            o?: unknown,
          ) => Promise<unknown>
        )(file, options);
      return new Promise((resolve) => {
        csvLoadHarness.resolve = resolve;
      });
    },
  };
});

// The rendezvous listen runs only inside the run lifecycle's acquire closure,
// which the lifecycle stub below never invokes.
vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// Stub the run lifecycle so creating an invitation never dials: record each
// invocation's options so a test can drive the captured onStages/onStage/
// onResult/onError callbacks -- the same callbacks the real lifecycle fires --
// and assert the post-create screens against them.
vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

// The ledger's empty-value mark: a hyphen hidden from a screen reader, then the
// words it reads instead.
const NOT_SET_MARK = "-Not set yet";

const app = createAppMount();

/** The invitation link in a revealed message, whose lines hold more than it. */
function linkInMessage(revealed: HTMLTextAreaElement): string {
  const link = /\S+\/accept#\S+/.exec(revealed.value)?.[0];
  expect(link).toBeDefined();
  return link as string;
}

afterEach(async () => {
  // Safety check for the fake-Date test below: a failure between useFakeTimers
  // and its finally must not leak a frozen clock into the rest of the suite.
  vi.useRealTimers();
  app.unmount();
  mintHarness.fail = undefined;
  mintHarness.hold = undefined;
  csvLoadHarness.defer = false;
  csvLoadHarness.fail = undefined;
  csvLoadHarness.lastSignal = undefined;
  csvLoadHarness.lastRead = undefined;
  csvLoadHarness.resolve = undefined;
  lifecycleCalls.length = 0;
  sftpSignInHarness.held.clear();
  // The screen reads the viewport width to choose its wide vs narrow layout, so
  // a test that narrows the page must not leak that width into the next:
  // restore the browser project's configured wide default (vite.config.ts).
  await page.viewport(1280, 800);
});

// Walk the spine to a sealed invitation: name, file, straight through to
// Review & create, then the real mint (the lifecycle beneath it is stubbed,
// so nothing dials).
async function createSealedInvitation() {
  app.render(createElement(InviterScreen));
  await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
  await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
  const fileInput = document.querySelector('input[type="file"]');
  await userEvent.upload(
    page.elementLocator(fileInput as HTMLElement),
    new File(
      [
        "client_id,first_name,last_name,dob,program_code\n" +
          "1,Ann,Lee,01/02/1990,A\n2,Bo,Ray,03/04/1985,B\n",
      ],
      "clients.csv",
      { type: "text/csv" },
    ),
  );
  await expect
    .element(page.getByText("clients.csv", { exact: true }))
    .toBeInTheDocument();
  await page
    .getByRole("button", { name: "Continue to matching & sharing" })
    .click();
  await page
    .getByRole("button", { name: "Continue to review & create" })
    .click();
  await page.getByRole("button", { name: "Create invitation" }).click();
  await expect
    .element(page.getByRole("heading", { level: 1 }))
    .toMatchTextContent("Your invitation is ready");
  // The run starts from an effect after the invitation lands; wait for it so
  // callers can drive the captured lifecycle callbacks right away.
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
}

async function reachReviewCreate() {
  app.render(createElement(InviterScreen));
  await reachSharedReviewCreate({ console: false });
}

/** What the save surface adds where the file keeps every exchange file. */
const FILES_KEPT = "It keeps every exchange file on the server";

// A hosted build runs SFTP in this tab unless the operator saves a file for
// their own command-line tool, which reaches the save surface.
async function chooseSftpSaveFile() {
  await page.getByLabelText("Over SFTP, in this browser").click();
  await page
    .getByRole("button", { name: "Run it in my own command-line tool instead" })
    .click();
  await expect
    .element(
      page.getByLabelText("Over SFTP, run by the Alcove command-line tool"),
    )
    .toBeChecked();
}

// The refusals the mint's transform check raises, built by driving the real
// check rather than written by hand: what the screen has to map is what the mint
// throws. The marker is planted at every site an imported document names -- the
// key's name, the element's field, the step's function, and a param's name and
// value -- so a rendered alert can be measured against the document it refused:
// an imported one may be partner-authored, and none of its bytes may reach the
// copy.
const REFUSAL_MARKER = "ZZTRANSFORMMARK";

const MARKED_PARAMS: Record<string, unknown> = {
  [`${REFUSAL_MARKER}_setting`]: REFUSAL_MARKER,
};

function markedTerms(transform: Array<TransformStep>): LinkageTerms {
  return {
    ...getDefaultLinkageTerms("Refusal fixture"),
    linkageKeys: [
      {
        name: `${REFUSAL_MARKER} key`,
        elements: [{ field: `${REFUSAL_MARKER}_field`, transform }],
      },
    ],
  };
}

function refusalFrom(
  terms: LinkageTerms,
  budget: { totalBudgetMs?: number } | undefined,
  what: string,
): Error {
  try {
    assertTransformsCompile(terms, undefined, budget);
  } catch (error) {
    return error as Error;
  }
  throw new Error(`expected the transform check to refuse: ${what}`);
}

function transformCheckRefusal(
  reason: "uncompilable-step" | "unrecognized-function" | "too-many-steps",
): Error {
  // A multi-character pad fill throws where the step compiles, as does a
  // function name this build does not have; 600 steps is over the check's
  // 512-step count bound, which it answers before any compile.
  const transform: Array<TransformStep> =
    reason === "uncompilable-step"
      ? [
          {
            function: "pad_left",
            params: { ...MARKED_PARAMS, length: 4, char: REFUSAL_MARKER },
          },
        ]
      : reason === "unrecognized-function"
        ? [{ function: `${REFUSAL_MARKER}_function`, params: MARKED_PARAMS }]
        : Array.from({ length: 600 }, () => ({
            function: "to_upper_case",
            params: MARKED_PARAMS,
          }));
  return refusalFrom(markedTerms(transform), undefined, reason);
}

// The check's third refusal, driven at a zero budget: it reports what the walk
// did not check rather than a fault in the document, so it holds no tag and has
// to read as the generic failure at both clicks.
function budgetRefusal(): Error {
  return refusalFrom(
    markedTerms([{ function: "to_upper_case", params: MARKED_PARAMS }]),
    { totalBudgetMs: 0 },
    "the compile budget",
  );
}

// A well-formed refusal held as a plain property on a cause link. The library
// reads a refusal only from the annotation its own check writes, so this
// reaches the screen as a generic failure; were the property read, it would
// render as the too-many-steps refusal.
function propertyRefusalChain(): Error {
  return new Error("mint failed", {
    cause: {
      alcoveTransformRefusal: {
        reason: "too-many-steps",
        declaredSteps: 600,
        maxSteps: 500,
      },
    },
  });
}

// stagesFor reads only the linkage terms off the prepared exchange (the unit
// suite's stand-in), so the tests can hand the captured onStages the real
// derived tree.
function preparedWith(
  linkageStrategy: "cascade" | "single-pass",
  keyCount: number,
): PreparedExchange {
  return minimalPreparedExchange({
    linkageTerms: {
      ...getDefaultLinkageTerms("Exchange-page fixture"),
      linkageStrategy,
      linkageKeys: Array.from({ length: keyCount }, (_, i) => ({
        name: `key ${i + 1}`,
        elements: [],
      })),
    },
  });
}

/** A small file whose columns build matching keys. */
const SAMPLE_CSV = new File(
  [
    "client_id,first_name,last_name,dob,program_code\n" +
      "1,Ann,Lee,01/02/1990,A\n2,Bo,Ray,03/04/1985,B\n",
  ],
  "clients.csv",
  { type: "text/csv" },
);

describe("quick path", () => {
  test("renders the quick-path structure with one main and one h1", async () => {
    app.render(createElement(WebLobby));

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Alcove - encrypted matching and sharing");

    expect(document.querySelectorAll("main").length).toBe(1);
    expect(document.querySelectorAll("h1").length).toBe(1);

    const cardHeadings = Array.from(document.querySelectorAll("h3")).map(
      (heading) => heading.textContent,
    );
    expect(cardHeadings).toEqual(["Invite a partner", "Have an invitation?"]);

    // How it works states what leaves the browser and in what form; assert the
    // exact copy so a rewording is an intentional change.
    expect(
      page.getByRole("heading", { name: "How it works", exact: true }).element()
        .nextElementSibling,
    ).toHaveTextContent(
      "Alcove encrypts the fields you match on and compares " +
        "them using a method called private set intersection, so neither " +
        "of you sees the other's records that don't match. Your file is " +
        "never uploaded to our servers. What is sent to your partner is " +
        "encrypted first. A coordination server helps the two sides find " +
        "each other. It never sees your data.",
    );

    const setUpLink = Array.from(document.querySelectorAll("a")).find(
      (anchor) => anchor.textContent === "Create an invitation",
    );
    expect(setUpLink?.getAttribute("href")).toBe("/exchange");

    const guide = page.getByRole("link", {
      name: "step-by-step instructions (opens in a new tab)",
      exact: true,
    });
    await expect.element(guide).toHaveAttribute("href", INSTRUCTIONS_HOME_URL);
    await expect.element(guide).toHaveAttribute("target", "_blank");

    await expect.element(page.getByLabelText("Invitation")).toBeInTheDocument();
  });

  test("applies the app surface tokens", async () => {
    app.render(createElement(WebLobby));

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toBeInTheDocument();

    const surface = document.querySelector(`.${styles.page}`);
    expect(surface).not.toBeNull();
    // Light-scheme --app-surface (#f6f5f1): the warm paper ground. Proves
    // tokens.css is wired through the module, not just present on disk.
    expect(getComputedStyle(surface as Element).backgroundColor).toBe(
      "rgb(246, 245, 241)",
    );
  });

  test("the sample-data line sits at the small-print size", async () => {
    app.render(createElement(WebLobby));

    const demoLink = page.getByRole("button", {
      name: "See how it works with example data",
    });
    await expect.element(demoLink).toBeInTheDocument();

    // The link's enclosing small-print paragraph and the link itself share one
    // font size: the `inherit` fix keeps the Anchor from rendering larger.
    const demoElement = demoLink.element() as HTMLElement;
    const paragraphSize = (element: HTMLElement) =>
      getComputedStyle(element.closest("p") as Element).fontSize;
    const linkSize = (element: HTMLElement) =>
      getComputedStyle(element).fontSize;

    expect(paragraphSize(demoElement)).toBe("14px");
    expect(linkSize(demoElement)).toBe(paragraphSize(demoElement));
  });

  test("the example-data link opens the invite screen and downloads nothing", async () => {
    const downloads = captureDownloads();
    navigations.length = 0;
    try {
      app.render(createElement(WebLobby));
      const demoLink = page.getByRole("button", {
        name: "See how it works with example data",
      });
      await expect.element(demoLink).toBeInTheDocument();
      expect(demoLink.element().closest("p")?.textContent).toBe(
        "See how it works with example data",
      );

      await demoLink.click();
      await vi.waitFor(() =>
        expect(navigations).toEqual([{ to: "/exchange", search: { demo: 1 } }]),
      );
      expect(downloads.captured).toEqual([]);
    } finally {
      downloads.restore();
    }
  });
});

describe("inviter screen", () => {
  test("renders the empty spine: landmarks, placeholder ledger, quiet facts", async () => {
    app.render(createElement(InviterScreen));

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your file");

    expect(document.querySelectorAll("main").length).toBe(1);

    const nav = document.querySelector('nav[aria-label="Exchange setup"]');
    expect(nav).not.toBeNull();

    // The wordmark is a full-page link home, so leaving through it unloads
    // the page and meets the armed unload prompt; Help opens in a new tab.
    await expect
      .element(page.getByRole("link", { name: "Alcove home" }))
      .toHaveAttribute("href", "/");
    const help = page.getByRole("link", { name: "Help (opens in a new tab)" });
    await expect.element(help).toHaveAttribute("href", INSTRUCTIONS_HOME_URL);
    await expect.element(help).toHaveAttribute("target", "_blank");

    // The step indicators share the button's text content, so the current
    // step's identity is read off its label node.
    const currentSteps = Array.from(
      (nav as Element).querySelectorAll(
        '[aria-current="step"] .mantine-Stepper-stepLabel',
      ),
    );
    expect(currentSteps.map((step) => step.textContent)).toEqual(["Your file"]);

    const ledger = document.querySelector('aside[aria-label="This exchange"]');
    expect(ledger).not.toBeNull();

    // The ledger hosts the Customize group pre-create; with no file yet each
    // fact renders the not-set mark on a not-yet-reachable row.
    expect((ledger as Element).textContent).toContain("Customize");
    const facts = Array.from(
      (ledger as Element).querySelectorAll(`.${styles.val}`),
    );
    expect(facts.map((fact) => fact.textContent)).toEqual([
      NOT_SET_MARK,
      NOT_SET_MARK,
      NOT_SET_MARK,
    ]);

    const rowLabels = Array.from(
      (ledger as Element).querySelectorAll("dt"),
    ).map((label) => label.childNodes[0].childNodes[0].textContent);
    expect(rowLabels).toEqual([
      "You will send",
      "You will receive",
      "Matched on",
      "Expires",
      "Results go to",
      "Agreement",
      "How it runs",
    ]);

    // Every undecided ledger value is the muted not-set mark, its hyphen
    // hidden from a screen reader.
    const valueCells = Array.from((ledger as Element).querySelectorAll("dd"));
    expect(valueCells.map((value) => value.textContent)).toEqual(
      Array.from({ length: 7 }, () => NOT_SET_MARK),
    );
    for (const cell of valueCells)
      expect(cell.querySelector('[aria-hidden="true"]')?.textContent).toBe("-");
  });

  test("derives terms on read and tracks step-2 edits in the ledger", async () => {
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");

    const fileInput = document.querySelector('input[type="file"]');
    expect(fileInput).not.toBeNull();
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        [
          "client_id,first_name,last_name,dob,program_code\n" +
            "1,Ann,Lee,01/02/1990,A\n2,Bo,Ray,03/04/1985,B\n",
        ],
        "clients.csv",
        { type: "text/csv" },
      ),
    );

    // The file card appears on read, with the default-terms text for a screen
    // reader only, and the ledger fills in while still on step 1: derivation
    // happens at read time.
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Using defaults", { exact: false }))
      .toBeInTheDocument();

    const ledger = () =>
      document.querySelector('aside[aria-label="This exchange"]') as Element;
    const ledgerRow = (label: string) =>
      Array.from(ledger().querySelectorAll(`.${styles.ledgerRow}`)).find(
        (row) =>
          row.querySelector("dt")?.childNodes[0].childNodes[0].textContent ===
          label,
      );
    // program_code is not recognized, so the seed lists it as not sent.
    expect(
      ledgerRow("You will send")?.querySelector("dd")?.textContent,
    ).not.toContain("program_code");
    expect(ledgerRow("Expires")?.querySelector("dd")?.textContent).toBe(
      "1 hour after you share",
    );

    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching & sharing");

    // The grid's two control labels, asserted before anything selects through
    // them: a label regression is a named expectation here rather than a locator
    // timeout on the selects below, which is treated as flake.
    await expect
      .element(page.getByLabelText(typeLabel("program_code")))
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText(usedLabel("program_code")))
      .toBeInTheDocument();

    // Marks the column sent, then undiscloses it again: the ledger and the
    // empty-state inset track each edit.
    await page
      .getByLabelText(usedLabel("program_code"))
      .selectOptions("payload");
    await expect
      .poll(() => ledgerRow("You will send")?.querySelector("dd")?.textContent)
      .toBe(`Matched row numbers + ${isolatedColumnName("program_code")}`);
    await page
      .getByLabelText(usedLabel("program_code"))
      .selectOptions("ignored");
    await expect
      .element(page.getByText("Matched row numbers only"))
      .toBeInTheDocument();
    // The debounced disclosure summary voices the new (empty) send set.
    await expect
      .element(page.getByText("No columns will be sent to your partner."))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("No columns are sent to your partner", {
          exact: true,
        }),
      )
      .toBeInTheDocument();

    // Retyping the ignored column to the record identifier displaces the inferred
    // one; the displacement is announced.
    await page
      .getByLabelText(typeLabel("program_code"))
      .selectOptions("identifier");
    await expect
      .element(
        page.getByText(
          `${isolatedColumnName("client_id")} changed to ignored - only one ` +
            "column can be the record identifier.",
        ),
      )
      .toBeInTheDocument();

    // The narrow layout arrives on a media-query listener and the re-render it
    // schedules, neither of which the viewport call awaits: the share bar is
    // that layout's own control, so its arrival is the signal that the width
    // being measured is the narrow layout's.
    await page.viewport(400, 800);
    await expect
      .element(page.getByRole("button", { name: "What you will share" }))
      .toBeInTheDocument();
    await expect
      .poll(() => document.documentElement.scrollWidth)
      .toBeLessThanOrEqual(400);
  });

  test("a file with two identifier columns opens with the first as the record identifier, neither sent", async () => {
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana");

    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        ["id,identifier,first_name,last_name,dob\n1,2,Ann,Lee,01/02/1990\n"],
        "twoids.csv",
        { type: "text/csv" },
      ),
    );
    await expect
      .element(page.getByText("twoids.csv", { exact: true }))
      .toBeInTheDocument();

    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching & sharing");
    await expect
      .element(page.getByLabelText(usedLabel("id")))
      .toHaveValue("identifier");
    await expect
      .element(page.getByLabelText(usedLabel("identifier")))
      .toHaveValue("ignored");
    expect(document.querySelector('section[aria-label="Problems"]')).toBeNull();
  });

  test("count-only is chosen first on Matching & sharing and restated at review", async () => {
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        ["client_id,first_name,last_name,dob\n1,Ann,Lee,01/02/1990\n"],
        "clients.csv",
        { type: "text/csv" },
      ),
    );
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching & sharing");

    // The section opens the step, ahead of the column grid it constrains.
    const produces = page.getByRole("heading", {
      level: 2,
      name: "What the exchange produces",
    });
    await expect.element(produces).toBeInTheDocument();
    const grid = document.querySelector("table") as Element;
    expect(
      (produces.element() as Element).compareDocumentPosition(grid) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect
      .element(
        page.getByRole("radio", {
          name: "Reveal the matched identifiers (standard)",
        }),
      )
      .toBeChecked();
    await expect
      .element(page.getByLabelText("Who receives the matched results"))
      .toHaveValue("both");
    // The count-only choice states its caveats where it is made.
    await expect
      .element(page.getByRole("radio", { name: "Count only" }))
      .toHaveAccessibleDescription(COUNT_ONLY_CHOICE_CAVEAT);

    await page
      .getByLabelText(usedLabel("client_id"))
      .selectOptions("identifier-sent");
    await page.getByRole("radio", { name: "Count only" }).click();
    const ledger = document.querySelector(
      'aside[aria-label="This exchange"]',
    ) as Element;
    await expect
      .poll(() => ledger.textContent)
      .toContain("How many records you have in common");

    // The step's live region names the identifier the choice stopped sending.
    // The seeded keys, candidate sets included, run under count-only, so the
    // choice raises no problem.
    const politeText = () =>
      Array.from(
        document.querySelectorAll('p[aria-live="polite"]'),
        (region) => region.textContent,
      ).join("\n");
    await expect
      .poll(politeText)
      .toContain(
        `${isolatedColumnName("client_id")} is no longer sent to your partner.`,
      );
    expect(politeText()).not.toContain("A problem above");
    await expect
      .element(page.getByLabelText(usedLabel("client_id")))
      .toHaveValue("identifier");
    expect(document.querySelector('section[aria-label="Problems"]')).toBeNull();

    // A column set to be sent under it does raise one, which is said.
    await page
      .getByLabelText(usedLabel("client_id"))
      .selectOptions("identifier-sent");
    await expect
      .poll(politeText)
      .toMatch(
        /^A problem above must be resolved before you can create\. The problem: Some columns are set to be sent to your partner, but a count-only exchange sends none\./m,
      );
    // On screen the problem is stated once, above the heading, and the line
    // under the table points there.
    await expect
      .element(
        page.getByText(
          "Your last change caused a problem. See Problems at the top of this page.",
        ),
      )
      .toBeVisible();
    const statements = page
      .getByText(/a count-only exchange sends none/)
      .elements()
      .filter((element) => element.getBoundingClientRect().width > 1);
    expect(statements).toHaveLength(1);
    expect(
      document
        .querySelector('section[aria-label="Problems"]')
        ?.contains(statements[0]),
    ).toBe(true);
    await expect
      .element(page.getByRole("region", { name: "Problems" }))
      .toBeInTheDocument();
    await page
      .getByLabelText(usedLabel("client_id"))
      .selectOptions("identifier");
    await expect.poll(politeText).not.toContain("A problem above");

    // So does keeping the results from a partner who is sent a column.
    await page
      .getByRole("radio", {
        name: "Reveal the matched identifiers (standard)",
      })
      .click();
    await page
      .getByLabelText(usedLabel("client_id"))
      .selectOptions("identifier-sent");
    const receives = page.getByLabelText("Who receives the matched results");
    await receives.selectOptions("inviter");
    await expect
      .poll(politeText)
      .toMatch(/^A problem above must be resolved before you can create\./m);
    await receives.selectOptions("both");
    await expect.poll(politeText).not.toContain("A problem above");
    await page.getByRole("radio", { name: "Count only" }).click();
    await expect.poll(politeText).toContain("no longer sent");

    // Switching back clears the notice rather than leaving it stale.
    await page
      .getByRole("radio", {
        name: "Reveal the matched identifiers (standard)",
      })
      .click();
    await expect.poll(politeText).not.toContain("no longer sent");

    // A choice that does both says what it stopped sending, then the problem.
    const lastName = page.getByLabelText(usedLabel("last_name"));
    const lastNameUse = (lastName.element() as HTMLSelectElement).value;
    await page
      .getByLabelText(usedLabel("client_id"))
      .selectOptions("identifier-sent");
    await lastName.selectOptions("match-sent");
    await page.getByRole("radio", { name: "Count only" }).click();
    await expect
      .poll(politeText)
      .toContain(
        `${isolatedColumnName("client_id")} is no longer sent to your partner. ` +
          "A problem above must be resolved before you can create.",
      );

    // A choice that puts one problem in place of another says the new one.
    const problems = page.getByRole("region", { name: "Problems" });
    await receives.selectOptions("inviter");
    await expect.poll(politeText).not.toContain("above must be resolved");
    await expect
      .element(problems)
      .toMatchTextContent("but a count-only exchange sends none");
    await page
      .getByRole("radio", {
        name: "Reveal the matched identifiers (standard)",
      })
      .click();
    await expect
      .poll(politeText)
      .toMatch(
        /^A problem above must be resolved before you can create\. The problem: Some columns are set to be sent to your partner, but you chose that only you receive/m,
      );
    expect(problems.getByRole("button").elements()).toHaveLength(1);

    // The next edit clears a problem's sentence, and so does leaving the step,
    // while the problem is still listed.
    const raise = async () => {
      await receives.selectOptions("both");
      await expect.poll(politeText).not.toContain("above must be resolved");
      await receives.selectOptions("inviter");
      await expect.poll(politeText).toContain("above must be resolved");
    };
    await raise();
    await page
      .getByLabelText(
        "What your result file holds beside your partner's values",
      )
      .selectOptions("all");
    await expect.poll(politeText).not.toContain("above must be resolved");
    await expect.element(problems).toBeInTheDocument();
    await raise();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await page.getByRole("button", { name: "Change matching method" }).click();
    await expect.element(lastName).toHaveValue("match-sent");
    expect(politeText()).not.toContain("above must be resolved");
    await expect.element(problems).toBeInTheDocument();
    await receives.selectOptions("both");
    await lastName.selectOptions(lastNameUse);
    await page.getByRole("radio", { name: "Count only" }).click();

    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
    const methodRow = Array.from(document.querySelectorAll("tr")).find(
      (row) => row.querySelector("th")?.textContent === "Matching method",
    );
    const methodCell = methodRow?.querySelector("td");
    expect(methodCell?.firstChild?.textContent).toBe("Count only");
    expect(
      Array.from(methodCell?.querySelectorAll("p") ?? [], (p) => p.textContent),
    ).toContain(COUNT_ONLY_DISCLOSURE_STATEMENT);

    // Its Change link returns to the section, where the choice stands.
    await page.getByRole("button", { name: "Change matching method" }).click();
    await expect
      .element(page.getByRole("radio", { name: "Count only" }))
      .toBeChecked();
  });

  test("typing a Common ID name says nothing of the problems listed", async () => {
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        ["Medicaid ID,case,last_name,dob\n7,A,Lee,01/02/1990\n"],
        "clients.csv",
        { type: "text/csv" },
      ),
    );
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();

    const politeText = () =>
      Array.from(
        document.querySelectorAll('p[aria-live="polite"]'),
        (region) => region.textContent,
      ).join("\n");
    await page.getByLabelText(usedLabel("case")).selectOptions("payload");
    await page
      .getByLabelText("Who receives the matched results")
      .selectOptions("inviter");
    await expect.poll(politeText).toContain("above must be resolved");

    const name = page.getByLabelText("Common ID name for Medicaid ID");
    await userEvent.fill(name, "Member number");
    await expect.poll(politeText).not.toContain("above must be resolved");

    await userEvent.fill(name, "");
    await expect
      .element(page.getByRole("region", { name: "Problems" }))
      .toMatchTextContent("Common ID name");
    expect(politeText()).not.toContain("above must be resolved");
    await userEvent.tab();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Enter a Common ID name.");
  });

  test("a May be blank choice leaves its problem to the region for blank columns", async () => {
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        ["first_name,last_name,dob,ssn\nAnn,Lee,01/02/1990,\n"],
        "clients.csv",
        { type: "text/csv" },
      ),
    );
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();

    const editNotice = () =>
      Array.from(
        document.querySelectorAll('p[aria-live="polite"]'),
        (region) => region.textContent,
      ).join("\n");
    const blankRegion = page.getByTestId("blank-columns-announcement");
    const blankProblem = "produces no Social Security number in any row";
    const mayBeBlank = page.getByRole("checkbox", { name: /May be blank/ });
    await expect.element(blankRegion).toMatchTextContent(blankProblem);

    await mayBeBlank.click();
    await expect.element(blankRegion).toHaveTextContent("");
    await page.getByLabelText(usedLabel("first_name")).selectOptions("payload");
    await page
      .getByLabelText("Who receives the matched results")
      .selectOptions("inviter");
    await expect.poll(editNotice).toContain("above must be resolved");

    const problems = page.getByRole("region", { name: "Problems" });
    const spokenIn = () =>
      Array.from(
        document.querySelectorAll(
          '[aria-live], [role="status"], [role="alert"]',
        ),
      )
        .filter((region) => region.textContent.includes(blankProblem))
        .map((region) => region.getAttribute("data-testid"));
    await mayBeBlank.click();
    await expect.element(blankRegion).toMatchTextContent(blankProblem);
    await expect.element(problems).toMatchTextContent(blankProblem);
    expect(editNotice()).not.toContain("above must be resolved");
    expect(spokenIn()).toEqual(["blank-columns-announcement"]);

    // So does an edit that has the keys match on the blank column again.
    const ssnUse = page.getByLabelText(usedLabel("ssn"));
    await ssnUse.selectOptions("ignored");
    await expect.element(blankRegion).toHaveTextContent("");
    await ssnUse.selectOptions("match");
    await expect.element(blankRegion).toMatchTextContent(blankProblem);
    await expect.element(problems).toMatchTextContent(blankProblem);
    expect(editNotice()).not.toContain("above must be resolved");
    expect(spokenIn()).toEqual(["blank-columns-announcement"]);
  });

  test("review restates the proposal, gates on problems, and create seals", async () => {
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        [
          "client_id,first_name,last_name,dob,program_code\n" +
            "1,Ann,Lee,01/02/1990,A\n2,Bo,Ray,03/04/1985,B\n",
        ],
        "clients.csv",
        { type: "text/csv" },
      ),
    );
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    // program_code is not recognized, so it is marked sent here for the
    // direction check below to have a sent column to refuse.
    await page
      .getByLabelText(usedLabel("program_code"))
      .selectOptions("payload");
    // An incoherent direction (payload to a partner receiving no results),
    // chosen on this step, shows up in the work column's Problems block.
    await page
      .getByLabelText("Who receives the matched results")
      .selectOptions("inviter");
    await expect
      .poll(() => document.querySelector('section[aria-label="Problems"]'))
      .not.toBeNull();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
    expect(
      page.getByLabelText("Who receives the matched results").query(),
    ).toBeNull();

    await expect
      .element(page.getByText("clients.csv - 2 rows"))
      .toBeInTheDocument();
    const radios = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    );
    expect(radios).toHaveLength(3);
    expect(radios[0].checked).toBe(true);
    expect(radios.every((radio) => !radio.disabled)).toBe(true);
    expect(
      page.getByText("This browser runs", { exact: false }).query(),
    ).toBeNull();

    // The direction problem refuses to arm the create button, and the
    // answers table's Change link returns to the step that holds the choice.
    await expect
      .element(page.getByText("Resolve the problem above to continue."))
      .toBeInTheDocument();
    const createButton = page.getByRole("button", {
      name: "Create invitation",
    });
    await expect.element(createButton).toBeDisabled();

    await page.getByRole("button", { name: "Change results go to" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching & sharing");
    await page
      .getByLabelText("Who receives the matched results")
      .selectOptions("both");
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByText("Ready to create the invitation."))
      .toBeInTheDocument();

    // Create mints the real invitation and seals the terms: the rail becomes
    // the protocol timeline (no step links back into editing) and the
    // ledger's expiry turns absolute.
    await createButton.click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");

    const nav = document.querySelector('nav[aria-label="Exchange progress"]');
    expect(nav).not.toBeNull();
    const current = (nav as Element).querySelector(
      '[aria-current="step"] .mantine-Stepper-stepLabel',
    );
    expect(current?.textContent).toBe("Share");
    // No step links back into editing: every step button is out of tab order.
    expect(
      (nav as Element).querySelectorAll('button[tabindex="0"]'),
    ).toHaveLength(0);

    // Sealed terms: the ledger's Customize group is gone post-create.
    const ledger = document.querySelector('aside[aria-label="This exchange"]');
    expect((ledger as Element).textContent).not.toContain("Customize");
    const expiresRow = Array.from(
      (ledger as Element).querySelectorAll(`.${styles.ledgerRow}`),
    ).find(
      (row) =>
        row.querySelector("dt")?.childNodes[0].childNodes[0].textContent ===
        "Expires",
    );
    expect(expiresRow?.querySelector("dd")?.textContent).not.toBe(
      "1 hour after you share",
    );
    expect(expiresRow?.querySelector("dd")?.textContent).toMatch(/20\d\d/);
  });

  test("a silent-empty cleaning field shows up from anywhere on the screen", async () => {
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana");
    const fileInput = document.querySelector('input[type="file"]');
    // The dob column cannot parse as a date, so the date_of_birth pipeline
    // produces no value in any row -- a silent-empty collapse -- while the name
    // fields cover fully, so the file is still linkable.
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        [
          "first_name,last_name,dob\n" +
            "Ann,Lee,NOTADATE\nBo,Ray,ALSONOTADATE\n",
        ],
        "clients.csv",
        { type: "text/csv" },
      ),
    );
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");

    // The ledger's Customize Cleaning row is a button whose first span is its
    // label and whose fact span has the amber attention class when failing.
    const cleaningCustomizeRow = () =>
      Array.from(
        document.querySelectorAll(
          `aside[aria-label="This exchange"] .${styles.customizeRow}`,
        ),
      ).find((row) => row.querySelector("span")?.textContent === "Cleaning");

    // The coverage sweep is debounced (AGGREGATE_DEBOUNCE_MS), so poll until it
    // settles: the Customize Cleaning fact turns amber and names the failing count.
    await vi.waitFor(() => {
      expect(
        cleaningCustomizeRow()?.querySelector(`.${styles.valAttention}`)
          ?.textContent,
      ).toBe("1 field failing");
    });

    // The work column's Problems block names the column and Create refuses to
    // arm while it is open.
    const problems = document.querySelector('section[aria-label="Problems"]');
    expect(problems?.textContent).toContain(
      'Column "\u2068dob\u2069" produces no date of birth in any row',
    );
    await expect
      .element(page.getByText("Resolve the problem above to continue."))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Create invitation" }))
      .toBeDisabled();

    // On the Cleaning tab the per-field alarm and the polite coverage
    // announcement report the same collapse.
    await page.elementLocator(cleaningCustomizeRow() as HTMLElement).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Cleaning");
    await vi.waitFor(() => {
      expect(
        document.querySelector('[data-testid="coverage-silent-empty"]'),
      ).not.toBeNull();
    });
    expect(
      document.querySelector('[role="status"][aria-live="polite"]')
        ?.textContent,
    ).toContain("Coverage warning: Date of birth");
  });

  test("browser Back walks exchange steps in place, preserving the file and terms", async () => {
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        [
          "client_id,first_name,last_name,dob,program_code\n" +
            "1,Ann,Lee,01/02/1990,A\n2,Bo,Ray,03/04/1985,B\n",
        ],
        "clients.csv",
        { type: "text/csv" },
      ),
    );
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();

    // Walk two steps forward: Your file -> Matching & sharing -> Review &
    // create. Each Continue pushes a history entry.
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    // On step 2, mark the unsent column sent so there is an in-progress edit to
    // pin as surviving the Back.
    await page
      .getByLabelText(usedLabel("program_code"))
      .selectOptions("payload");
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");

    // Browser Back moves to the previous step in place -- the screen never
    // unmounts, so the file and the step-2 edit are intact.
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching & sharing");
    await expect
      .element(page.getByLabelText(usedLabel("program_code")))
      .toHaveValue("payload");

    // Back again lands on step 1 with the loaded file still shown -- not a
    // remount to an empty Your file step.
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your file");
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();
    expect(document.querySelector(`.${styles.fileCard}`)).not.toBeNull();
    await expect
      .element(page.getByLabelText("Your name"))
      .toHaveValue("Dana Okafor");

    // Forward reverses the same transition: back to Matching & sharing with the
    // edit still present.
    window.history.forward();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching & sharing");
    await expect
      .element(page.getByLabelText(usedLabel("program_code")))
      .toHaveValue("payload");
  });

  test("the read file's first rows show on request, and shut on another file", async () => {
    app.render(createElement(InviterScreen));
    await expect
      .element(page.getByText("Drag your CSV here", { exact: false }))
      .toBeInTheDocument();
    const fileInput = page.elementLocator(
      document.querySelector('input[type="file"]') as HTMLElement,
    );
    const upload = (content: string, name: string) =>
      userEvent.upload(
        fileInput,
        new File([content], name, { type: "text/csv" }),
      );
    const rows = Array.from({ length: 8 }, (_unused, i) => `Row${i},Smith\n`);
    await upload(`first_name,last_name\n${rows.join("")}`, "first.csv");
    const firstRows = page.getByRole("button", { name: "Show the first rows" });
    await expect.element(firstRows).toHaveAttribute("aria-expanded", "false");
    await firstRows.click();
    await expect
      .element(page.getByRole("cell", { name: "Row4" }))
      .toBeInTheDocument();
    expect(page.getByRole("cell", { name: /^Row/ }).elements()).toHaveLength(5);

    await upload("first_name,last_name\nCara,Cole\n", "second.csv");
    await expect
      .element(page.getByText("second.csv", { exact: true }))
      .toBeInTheDocument();
    await expect.element(firstRows).toHaveAttribute("aria-expanded", "false");
    expect(document.body.textContent).not.toContain("Cara");

    await userEvent.selectOptions(
      page.getByLabelText("How your file separates fields"),
      "other",
    );
    await expect.element(firstRows).not.toBeInTheDocument();
    await expect
      .element(page.getByText("second.csv", { exact: true }))
      .toBeInTheDocument();
  });

  test("navigation never writes the file to storage or disk", async () => {
    // The participant CSV is memory-only by design; walking the exchange steps
    // (including the History-integrated Back) must not spill it to IndexedDB,
    // localStorage, or a network write. Assert the runtime invariant rather
    // than trust a comment.
    const SENTINEL = "Quillfeatherxyz";
    const fileText =
      "client_id,first_name,last_name,dob,program_code\n" +
      `1,Zephyrine,${SENTINEL},01/02/1990,A\n`;
    const localWrites: Array<string> = [];
    const sessionWrites: Array<string> = [];
    const originalLocalSet = Storage.prototype.setItem;
    const indexedDbOpen = indexedDB.open.bind(indexedDB);
    let indexedDbOpened = 0;
    Storage.prototype.setItem = function setItem(
      this: Storage,
      key: string,
      value: string,
    ) {
      (this === window.localStorage ? localWrites : sessionWrites).push(value);
      return originalLocalSet.call(this, key, value);
    };
    indexedDB.open = (...args: Parameters<typeof indexedDbOpen>) => {
      indexedDbOpened += 1;
      return indexedDbOpen(...args);
    };
    try {
      app.render(createElement(InviterScreen));
      await expect
        .element(page.getByLabelText("Your name"))
        .toBeInTheDocument();
      await userEvent.fill(page.getByLabelText("Your name"), "Dana");
      const fileInput = document.querySelector('input[type="file"]');
      await userEvent.upload(
        page.elementLocator(fileInput as HTMLElement),
        new File([fileText], "clients.csv", { type: "text/csv" }),
      );
      await expect
        .element(page.getByText("clients.csv", { exact: true }))
        .toBeInTheDocument();
      await page
        .getByRole("button", { name: "Continue to matching & sharing" })
        .click();
      window.history.back();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Your file");

      // No storage write anywhere contains the file's contents (a unique cell
      // value stands in for the CSV bytes), and the file's rows never reach
      // IndexedDB (no database was even opened).
      const carries = (value: string) =>
        value.includes(SENTINEL) || value.includes(fileText);
      expect(localWrites.some(carries)).toBe(false);
      expect(sessionWrites.some(carries)).toBe(false);
      expect(indexedDbOpened).toBe(0);
      // The screen pushes only its own marked step entries; none holds the
      // file's contents in the serialized history state.
      expect(JSON.stringify(window.history.state ?? {})).not.toContain(
        SENTINEL,
      );
    } finally {
      Storage.prototype.setItem = originalLocalSet;
      indexedDB.open = indexedDbOpen;
    }
  });

  test.each(["retired-section", "toString", "constructor", "__proto__"])(
    "a history entry naming %s, which is no section, is ignored, not rendered blank",
    async (step) => {
      app.render(createElement(InviterScreen));

      await expect
        .element(page.getByLabelText("Your name"))
        .toBeInTheDocument();
      await userEvent.fill(page.getByLabelText("Your name"), "Dana");
      const fileInput = document.querySelector('input[type="file"]');
      await userEvent.upload(
        page.elementLocator(fileInput as HTMLElement),
        new File(["first_name,last_name,dob\nAnn,Lee,01/02/1990\n"], "a.csv", {
          type: "text/csv",
        }),
      );
      await expect
        .element(page.getByText("a.csv", { exact: true }))
        .toBeInTheDocument();
      await page
        .getByRole("button", { name: "Continue to matching & sharing" })
        .click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Matching & sharing");

      // A popstate into a step entry whose step no build knows (a tab surviving
      // a deploy that renamed a section), or one named as a property every
      // object has, must not clear the work column: the
      // restore is refused and the current section keeps rendering.
      window.dispatchEvent(
        new PopStateEvent("popstate", {
          state: { [STEP_STATE_KEY]: step },
        }),
      );
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Matching & sharing");
      // The section's own controls keep rendering with their edited state intact.
      await expect
        .element(page.getByLabelText(usedLabel("first_name")))
        .toBeInTheDocument();
    },
  );

  test("a Customize page keeps the step it was opened from, and its link goes back there", async () => {
    app.render(createElement(InviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await userEvent.upload(page.getByLabelText("Your data file"), SAMPLE_CSV);
    const heading = page.getByRole("heading", { level: 1 });
    const currentStep = () =>
      document.querySelector('[aria-current="step"] .mantine-Stepper-stepLabel')
        ?.textContent;
    const open = async (row: RegExp, shown: string) => {
      await page.getByRole("button", { name: row }).click();
      await expect.element(heading).toMatchTextContent(shown);
    };

    for (const [row, shown] of [
      [/^Cleaning/, "Cleaning"],
      [/^Matching keys/, "Matching keys"],
      [/^Legal agreement/, "Legal agreement"],
    ] as const) {
      await open(row, shown);
      expect(currentStep()).toBe("Your file");
      expect(page.getByText(/completed/).query()).toBeNull();
      await page
        .getByRole("button", { name: "Back to Your file", exact: false })
        .click();
      await expect.element(heading).toMatchTextContent("Your file");
      expect(currentStep()).toBe("Your file");
    }

    // The same from step 2. Going back past it to the page opened from step 1
    // brings that page's own step back with it.
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await open(/^Matching keys/, "Matching keys");
    expect(currentStep()).toBe("Matching & sharing");
    await expect
      .element(page.getByRole("button", { name: /Back to Matching & sharing/ }))
      .toBeVisible();
    for (const shown of [
      "Matching & sharing",
      "Your file",
      "Legal agreement",
    ]) {
      window.history.back();
      await expect.element(heading).toMatchTextContent(shown);
    }
    expect(currentStep()).toBe("Your file");
    await page.getByRole("button", { name: /Back to Your file/ }).click();
    await expect.element(heading).toMatchTextContent("Your file");
  });

  test("Back after a start-over lands on review, not a blank share column", async () => {
    expectConsole("error", "Error: kex failed");
    // Reaching the share screen pushes a `share` history entry; start-over then
    // clears the invitation the share work column reads and routes to a fresh
    // review. The `share` entry is now backed by nothing -- pressing Back must
    // not restore a blank share column.
    await createSealedInvitation();
    lifecycleCall(0).onError({
      category: "security",
      error: new Error("kex failed"),
    });
    await page
      .getByRole("button", { name: "Start over with a fresh invitation" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");

    // Back lands on the clamped review, not the dead `share` entry: the heading
    // is Review & create and the share surface never appears.
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
    expect(page.getByText("Share this invitation").query()).toBeNull();
    await expect
      .element(page.getByText("Ready to create the invitation."))
      .toBeInTheDocument();
    // The entry was rewritten to review, so Forward then Back does not resurrect
    // the dead share entry either.
    window.history.forward();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
    expect(page.getByText("Share this invitation").query()).toBeNull();
  });

  test("Back from a live invitation says that creating again replaces it", async () => {
    await createSealedInvitation();
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
    await expect
      .element(
        page.getByRole("status").filter({ hasText: LIVE_INVITATION_KEPT }),
      )
      .toBeInTheDocument();

    // Creating again does what the notice says: another run, and the first one
    // stopped.
    await page.getByRole("button", { name: "Create invitation" }).click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    expect(lifecycleCall(0).signal.aborted).toBe(true);
  });

  const backToReview = async () => {
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
  };

  test("Back from a failure that can be tried again still says the invitation is open", async () => {
    expectConsole("error", "Error: transport");
    await createSealedInvitation();
    lifecycleCall(0).onError({
      category: "exchange",
      error: new Error("transport"),
    });
    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .toBeInTheDocument();
    await backToReview();
    await expect
      .element(page.getByText(LIVE_INVITATION_KEPT))
      .toBeInTheDocument();
  });

  test("Back from a failure that ended the invitation does not call it open", async () => {
    expectConsole("error", "Error: kex failed");
    await createSealedInvitation();
    lifecycleCall(0).onError({
      category: "security",
      error: new Error("kex failed"),
    });
    await expect
      .element(
        page.getByRole("button", {
          name: "Start over with a fresh invitation",
        }),
      )
      .toBeInTheDocument();
    await backToReview();
    expect(page.getByText(LIVE_INVITATION_KEPT).query()).toBeNull();
  });

  test("the review step stops calling an invitation open once it expires", async () => {
    await createSealedInvitation();
    await backToReview();
    await expect
      .element(page.getByText(LIVE_INVITATION_KEPT))
      .toBeInTheDocument();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 2 * 3600 * 1000);
    // A shown page checks the expiry again, as it does after a suspended tab.
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() =>
      expect(page.getByText(LIVE_INVITATION_KEPT).query()).toBeNull(),
    );
    vi.useRealTimers();
  });

  test("Back from a finished exchange says nothing of the used invitation", async () => {
    await createSealedInvitation();
    lifecycleCall(0).onResult(
      {
        kind: "matched" as const,
        resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
        matchedRecordCount: 12,
      },
      TEST_RUN_COMPLETION,
    );
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
    expect(page.getByText(LIVE_INVITATION_KEPT).query()).toBeNull();
  });

  test("the unload prompt arms with the file and lets go once the invitation exists and its run is over", async () => {
    expectConsole("error", "Error: kex failed");
    // A cancelable beforeunload dispatched at the window is answered by the
    // same listener the browser consults on a real unload; dispatchEvent
    // returning false means the guard called preventDefault (prompt armed).
    const unloadPrompted = () =>
      !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

    app.render(createElement(InviterScreen));
    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    // No file yet: leaving loses nothing, so no prompt.
    expect(unloadPrompted()).toBe(false);

    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        [
          "client_id,first_name,last_name,dob,program_code\n" +
            "1,Ann,Lee,01/02/1990,A\n",
        ],
        "clients.csv",
        { type: "text/csv" },
      ),
    );
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();
    // A file is loaded and nothing is created yet: leaving would lose it. The
    // guard's listener attaches in a passive effect, so poll past the commit
    // the file-card locator resolved on.
    await vi.waitFor(() => expect(unloadPrompted()).toBe(true));

    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
    // The mint releases this guard -- the file's terms are sealed into an
    // invitation -- and in the same moment starts the browser listening for the
    // partner, which the live run's own guard covers
    // (test/browser/runUnloadGuard.test.ts). So the release shows once that
    // run is over: nothing re-arms over the loaded file (again polled past the
    // commit, for the detach effect).
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    lifecycleCall(0).onError({
      category: "security",
      error: new Error("kex failed"),
    });
    await expect
      .element(
        page.getByRole("button", {
          name: "Start over with a fresh invitation",
        }),
      )
      .toBeInTheDocument();
    await vi.waitFor(() => expect(unloadPrompted()).toBe(false));
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange stopped");
    expect(page.getByRole("region", { name: "Status" }).query()).toBeNull();
  });

  test("the sample-data entry shows only until a file is read, then disappears", async () => {
    app.render(createElement(InviterScreen));

    // On the empty step 1 the under-dropzone entry is present.
    const sampleEntry = page.getByRole("button", {
      name: "load it into this exchange",
    });
    await expect.element(sampleEntry).toBeInTheDocument();

    // Reading any file removes it -- it is a no-file-state affordance only.
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(["first_name,last_name,dob\nAnn,Lee,01/02/1990\n"], "mine.csv", {
        type: "text/csv",
      }),
    );
    await expect
      .element(page.getByText("mine.csv", { exact: true }))
      .toBeInTheDocument();
    expect(sampleEntry.query()).toBeNull();
  });

  test("?recurring=1 opens on the line saying where saving happens; a plain visit does not", async () => {
    const note = "You can save this exchange to run again once it finishes.";
    const before = window.location.href;
    window.history.replaceState(
      window.history.state,
      "",
      "/exchange?recurring=1",
    );
    try {
      app.render(createElement(InviterScreen));
      await expect.element(page.getByText(note)).toBeInTheDocument();
    } finally {
      app.unmount();
      window.history.replaceState(window.history.state, "", before);
    }

    app.render(createElement(InviterScreen));
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your file");
    expect(page.getByText(note).query()).toBeNull();
  });

  test("?demo=1 seeds the sample, strips the param, and walks through to a real mint", async () => {
    const before = window.location.href;
    window.history.replaceState(window.history.state, "", "/exchange?demo=1");
    try {
      app.render(createElement(InviterScreen));

      // The seed lands on step 1 with the sample file read, the sample name
      // filled, and the default-terms text there for a screen reader only --
      // Continue is enabled.
      await expect
        .element(page.getByText("alcove-sample-inviter.csv", { exact: true }))
        .toBeInTheDocument();
      await expect
        .element(page.getByLabelText("Your name"))
        .toHaveValue("Sample County Agency");
      await expect
        .element(page.getByText("Using defaults", { exact: false }))
        .toBeInTheDocument();
      await expect
        .element(
          page.getByRole("button", { name: "Continue to matching & sharing" }),
        )
        .toBeEnabled();

      // The demo param is stripped without adding a history entry (replaceState).
      expect(window.location.search).toBe("");

      // The visitor drives the real spine by hand from the seeded step 1 through
      // to minting a real invitation -- no demo branch on the mint path.
      await page
        .getByRole("button", { name: "Continue to matching & sharing" })
        .click();
      await page
        .getByRole("button", { name: "Continue to review & create" })
        .click();

      // The coverage sweep is debounced, so a click on Create can come before
      // it settles. Open Cleaning and wait for its readout, so the mint below
      // follows a settled check that found a value for every field.
      const cleaningCustomizeRow = Array.from(
        document.querySelectorAll(
          `aside[aria-label="This exchange"] .${styles.customizeRow}`,
        ),
      ).find((row) => row.querySelector("span")?.textContent === "Cleaning");
      await page.elementLocator(cleaningCustomizeRow as HTMLElement).click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Cleaning");
      await vi.waitFor(() => {
        expect(
          document.querySelectorAll('[data-testid="coverage-rate"]').length,
        ).toBeGreaterThan(0);
      });
      expect(
        document.querySelector('[data-testid="coverage-silent-empty"]'),
      ).toBeNull();
      await page
        .getByRole("button", { name: "Back to Review & create" })
        .click();
      const create = page.getByRole("button", {
        name: "Create invitation",
      });
      await expect.element(create).toBeEnabled();
      await create.click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Your invitation is ready");
      await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));

      // Post-mint the synthetic-data reminder persists (the live invitation
      // was minted from sample records), but the one-click Clear is withheld
      // once the terms seal: startOver tears down a listening run by design.
      const ledger = document.querySelector(
        'aside[aria-label="This exchange"]',
      ) as Element;
      expect(ledger.textContent).toContain("Sample data (synthetic records)");
      expect(page.getByRole("button", { name: "Clear" }).query()).toBeNull();
      expect(
        page.getByRole("button", { name: "download the partner CSV" }).query(),
      ).toBeNull();

      // The mint is noted in this browser, so the accept screen in another
      // of its tabs offers the sample partner file for this invitation.
      await page.getByRole("button", { name: "Show full message" }).click();
      const deepLink = linkInMessage(
        document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement,
      );
      const encoded = deepLink.slice(deepLink.indexOf("#") + 1);
      await vi.waitFor(async () =>
        expect(await createdFromSampleInThisBrowser(encoded)).toBe(true),
      );
    } finally {
      window.history.replaceState(window.history.state, "", before);
      window.localStorage.removeItem(SAMPLE_INVITATIONS_STORAGE_KEY);
    }
  });

  test("the sample leaves a typed name, and a real file takes the sample's away", async () => {
    app.render(createElement(InviterScreen));
    const name = page.getByLabelText("Your name");
    const load = page.getByRole("button", {
      name: "load it into this exchange",
    });
    await userEvent.fill(name, "Dana Okafor");
    await load.click();
    await expect
      .element(page.getByText("alcove-sample-inviter.csv", { exact: true }))
      .toBeInTheDocument();
    await expect.element(name).toHaveValue("Dana Okafor");
    await page.getByRole("button", { name: "Clear" }).click();
    await expect.element(name).toHaveValue("Dana Okafor");

    await userEvent.fill(name, "");
    await load.click();
    await expect.element(name).toHaveValue("Sample County Agency");
    await userEvent.upload(page.getByLabelText("Your data file"), SAMPLE_CSV);
    await expect.element(name).toHaveValue("");
    await expect
      .element(
        page.getByRole("button", { name: "Continue to matching & sharing" }),
      )
      .toBeDisabled();
  });

  test("the sample indicator persists across steps and Clear resets to a fresh exchange", async () => {
    const before = window.location.href;
    window.history.replaceState(window.history.state, "", "/exchange?demo=1");
    try {
      app.render(createElement(InviterScreen));
      await expect
        .element(page.getByText("alcove-sample-inviter.csv", { exact: true }))
        .toBeInTheDocument();

      const ledger = () =>
        document.querySelector('aside[aria-label="This exchange"]') as Element;
      expect(ledger().textContent).toContain("Sample data (synthetic records)");

      // The indicator rides along as the visitor advances steps.
      await page
        .getByRole("button", { name: "Continue to matching & sharing" })
        .click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Matching & sharing");
      expect(ledger().textContent).toContain("Sample data (synthetic records)");

      // Clear resets to a fresh step 1: no file read, the sample name gone, the
      // indicator gone.
      await page.getByRole("button", { name: "Clear" }).click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Your file");
      expect(
        page.getByText("alcove-sample-inviter.csv", { exact: true }).query(),
      ).toBeNull();
      await expect.element(page.getByLabelText("Your name")).toHaveValue("");
      expect(ledger().textContent).not.toContain(
        "Sample data (synthetic records)",
      );
      // The sample-data entry is offered again on the fresh step 1.
      await expect
        .element(
          page.getByRole("button", {
            name: "load it into this exchange",
          }),
        )
        .toBeInTheDocument();
    } finally {
      window.history.replaceState(window.history.state, "", before);
    }
  });

  test.each([
    { when: "spoken", wait: true },
    { when: "still pending", wait: false },
  ])(
    "the sample loaded after a refused file, its refusal $when, takes the refusal away and is spoken",
    async ({ wait }) => {
      const warned = 'rejected 1 file(s): ["file-invalid-type"]';
      expectConsole("warn", warned, warned);
      app.render(createElement(InviterScreen));
      const refusal = page.getByText(/^That file is not a supported/);
      const refusalsShown = () =>
        refusal
          .elements()
          .filter((element) => element.closest('[role="status"]') === null);
      const sample = page.getByRole("button", {
        name: "load it into this exchange",
      });
      await expect.element(sample).toBeInTheDocument();
      const listening = listenForStatus();
      onTestFinished(() => listening.stop());
      const heard = (part: string) =>
        listening.heard().filter((text) => text.includes(part));
      const refuse = () =>
        userEvent.upload(
          page.elementLocator(document.querySelector('input[type="file"]')!),
          new File(["x"], "image.png", { type: "image/png" }),
        );
      await refuse();
      await expect.poll(refusalsShown).toHaveLength(1);
      if (wait) await expect.poll(() => heard("That file is")).toHaveLength(1);

      await sample.click();
      // On a slow machine the refusal may be spoken before the choice, but not
      // once the choice has taken it away.
      await expect.poll(refusalsShown).toEqual([]);
      await flushPendingUpdates();
      const refusalsHeard = heard("That file is").length;
      if (wait) expect(refusalsHeard).toBe(1);
      await expect
        .poll(() => heard("You chose"))
        .toEqual([`You chose ${SAMPLE_INVITER_FILE_NAME}.`]);
      expect(heard("That file is")).toHaveLength(refusalsHeard);

      // One refused over the sample stands beside it, and names no file.
      await refuse();
      await expect
        .poll(() => heard("That file is"))
        .toHaveLength(refusalsHeard + 1);
      expect(refusalsShown()).toHaveLength(1);
      expect(heard("You chose")).toHaveLength(1);
    },
  );

  test("each sample link downloads one file, and loading the sample downloads nothing", async () => {
    const downloads = captureDownloads();
    try {
      app.render(createElement(InviterScreen));
      const fileNames = () => downloads.captured.map((entry) => entry.fileName);

      await expect
        .element(
          page.getByRole("button", { name: "load it into this exchange" }),
        )
        .toBeInTheDocument();
      expect(
        page
          .getByRole("button", { name: "load it into this exchange" })
          .element()
          .closest("p"),
      ).toHaveTextContent(
        "Use sample data: load it into this exchange. You can also " +
          "download the inviter sample CSV or download the partner sample CSV.",
      );

      await page
        .getByRole("button", {
          name: "download the inviter sample CSV",
          exact: true,
        })
        .click();
      expect(fileNames()).toEqual(["alcove-sample-inviter.csv"]);
      await page
        .getByRole("button", {
          name: "download the partner sample CSV",
          exact: true,
        })
        .click();
      expect(fileNames()).toEqual([
        "alcove-sample-inviter.csv",
        "alcove-sample-partner.csv",
      ]);

      await page
        .getByRole("button", { name: "load it into this exchange" })
        .click();
      await expect
        .element(page.getByText("alcove-sample-inviter.csv", { exact: true }))
        .toBeInTheDocument();
      expect(fileNames()).toEqual([
        "alcove-sample-inviter.csv",
        "alcove-sample-partner.csv",
      ]);
    } finally {
      downloads.restore();
    }
  });

  test("while the sample is loaded, the ledger offers the partner CSV until a real file replaces it", async () => {
    const line =
      "Another tab of this browser can accept the invitation with the sample partner file it offers. A different browser needs the partner CSV, alcove-sample-partner.csv. To get it, download the partner CSV.";
    const downloadPartner = () =>
      page.getByRole("button", {
        name: "download the partner CSV",
        exact: true,
      });
    const downloads = captureDownloads();
    const fileNames = () => downloads.captured.map((entry) => entry.fileName);
    const before = window.location.href;
    window.history.replaceState(window.history.state, "", "/exchange?demo=1");
    try {
      // The lobby's seed.
      app.render(createElement(InviterScreen));
      await expect.element(downloadPartner()).toBeInTheDocument();
      expect(fileNames()).toEqual([]);
      await downloadPartner().click();
      expect(fileNames()).toEqual(["alcove-sample-partner.csv"]);
      app.unmount();
    } finally {
      window.history.replaceState(window.history.state, "", before);
    }

    try {
      // The in-place load, announced politely.
      app.render(createElement(InviterScreen));
      await expect
        .element(
          page.getByRole("button", { name: "load it into this exchange" }),
        )
        .toBeInTheDocument();
      expect(downloadPartner().query()).toBeNull();
      await page
        .getByRole("button", { name: "load it into this exchange" })
        .click();
      await expect.element(downloadPartner()).toBeInTheDocument();
      await expect
        .element(page.getByRole("status").filter({ hasText: line }))
        .toHaveAttribute("aria-live", "polite");
      expect(fileNames()).toEqual(["alcove-sample-partner.csv"]);
      await downloadPartner().click();
      expect(fileNames()).toEqual([
        "alcove-sample-partner.csv",
        "alcove-sample-partner.csv",
      ]);

      // A real file replaces the sample, and the line goes with it.
      const fileInput = document.querySelector('input[type="file"]');
      await userEvent.upload(
        page.elementLocator(fileInput as HTMLElement),
        new File(
          ["first_name,last_name,dob\nAnn,Lee,01/02/1990\n"],
          "mine.csv",
          { type: "text/csv" },
        ),
      );
      await expect
        .element(page.getByText("mine.csv", { exact: true }))
        .toBeInTheDocument();
      expect(downloadPartner().query()).toBeNull();
    } finally {
      downloads.restore();
    }
  });

  test("the ?demo=1 seed downloads nothing", async () => {
    const downloads = captureDownloads();
    const before = window.location.href;
    window.history.replaceState(window.history.state, "", "/exchange?demo=1");
    try {
      app.render(createElement(InviterScreen));
      await expect
        .element(page.getByText("alcove-sample-inviter.csv", { exact: true }))
        .toBeInTheDocument();
      expect(downloads.captured).toEqual([]);
    } finally {
      window.history.replaceState(window.history.state, "", before);
      downloads.restore();
    }
  });

  test("the guard stays disarmed for the sample (pristine and edited) and re-arms on a real swap", async () => {
    const unloadPrompted = () =>
      !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const before = window.location.href;
    window.history.replaceState(window.history.state, "", "/exchange?demo=1");
    try {
      app.render(createElement(InviterScreen));
      await expect
        .element(page.getByText("alcove-sample-inviter.csv", { exact: true }))
        .toBeInTheDocument();

      // The sample is loaded but nothing regrets losing it: the guard never arms
      // (the listener attaches in a passive effect, so give it a beat first).
      await flushPendingUpdates();
      expect(unloadPrompted()).toBe(false);

      // Editing the sample's terms (undisclose the sent identifier on step 2)
      // does not arm it -- it is still the sample.
      await page
        .getByRole("button", { name: "Continue to matching & sharing" })
        .click();
      await page
        .getByLabelText(usedLabel("record_id"))
        .selectOptions("ignored");
      await flushPendingUpdates();
      expect(unloadPrompted()).toBe(false);

      // Swapping in a real file re-arms the guard: there is now unsaved work.
      window.history.back();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Your file");
      const fileInput = document.querySelector('input[type="file"]');
      await userEvent.upload(
        page.elementLocator(fileInput as HTMLElement),
        new File(
          ["first_name,last_name,dob\nAnn,Lee,01/02/1990\n"],
          "mine.csv",
          { type: "text/csv" },
        ),
      );
      await expect
        .element(page.getByText("mine.csv", { exact: true }))
        .toBeInTheDocument();
      await vi.waitFor(() => expect(unloadPrompted()).toBe(true));
    } finally {
      window.history.replaceState(window.history.state, "", before);
    }
  });

  test("customize tabs: reorder keys, author an agreement, the gated setting stays inert", async () => {
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana");
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        [
          "client_id,first_name,last_name,dob,program_code\n" +
            "1,Ann,Lee,01/02/1990,A\n",
        ],
        "clients.csv",
        { type: "text/csv" },
      ),
    );
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();

    const ledgerRow = (label: string) =>
      Array.from(
        document.querySelectorAll(
          `aside[aria-label="This exchange"] .${styles.ledgerRow}`,
        ),
      ).find(
        (row) =>
          row.querySelector("dt")?.childNodes[0].childNodes[0].textContent ===
          label,
      );

    // The ledger's Customize rows are plain buttons once the file is read;
    // the open tab's row has aria-current="true" (spine steps use "step"),
    // and each row's accessible name includes its quiet fact.
    await page.getByRole("button", { name: /Matching keys/ }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching keys");
    expect(
      document.querySelector(
        `aside[aria-label="This exchange"] button[aria-current="true"]`,
      )?.textContent,
    ).toContain("Matching keys");

    // Reordering the guided list reorders the ledger's matched-on keys.
    const orderBefore = ledgerRow("Matched on")?.querySelector("dd")
      ?.textContent as string;
    await page
      .getByRole("button", { name: /^Move .+ later$/ })
      .first()
      .click();
    const orderAfter = ledgerRow("Matched on")?.querySelector("dd")
      ?.textContent as string;
    expect(orderAfter).not.toBe(orderBefore);

    // Selecting single-pass flows through the schema-parse guard and
    // shows the disclosure warning at the point of choice.
    await page.getByLabelText("All keys at once").click();
    await expect
      .element(
        page.getByText(
          "Trying all keys at once widens what one of you can observe",
        ),
      )
      .toBeInTheDocument();

    // The deduplication control is live: the exchange applies a deduplicating
    // term, which an invitation states to the accepting party as the inviting
    // party's own side of the cardinality. The matching method is chosen on
    // Matching & sharing, not here.
    expect(page.getByText("Matching method").query()).toBeNull();
    await expect
      .element(
        page.getByLabelText(
          "Allow several of your records to match one partner record",
        ),
      )
      .not.toBeDisabled();

    // The agreement authored in its tab reaches the ledger and the review
    // table.
    await page.getByRole("button", { name: /Legal agreement/ }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Legal agreement");
    // The checkbox says only that the partner sees the values, and attaching
    // opens the fields with no note above them.
    expect(ATTACH_AGREEMENT_DESCRIPTION).toBe(
      "Shown to your partner before they accept",
    );
    const attach = page.getByLabelText("Attach a legal agreement");
    await expect
      .element(attach)
      .toHaveAccessibleDescription(ATTACH_AGREEMENT_DESCRIPTION);
    await attach.click();
    await expect
      .element(page.getByLabelText("Agreement reference"))
      .toBeVisible();
    expect(document.querySelector(".mantine-Alert-root")).toBeNull();
    await expect
      .element(page.getByLabelText("Agreement reference"))
      .toBeRequired();
    await expect
      .element(page.getByLabelText(LEGAL_AGREEMENT_LABELS.purpose))
      .not.toBeRequired();
    await expect
      .element(page.getByLabelText(LEGAL_AGREEMENT_LABELS.expirationDate))
      .not.toBeRequired();
    await userEvent.fill(
      page.getByLabelText("Agreement reference"),
      "MOU-2025-0042",
    );
    await userEvent.fill(
      page.getByLabelText(LEGAL_AGREEMENT_LABELS.purpose),
      "Program evaluation",
    );
    // A partly typed date reads as an empty value, and blocks Generate; a
    // cleared one is an omitted expiry.
    const expirationField = page.getByLabelText(
      LEGAL_AGREEMENT_LABELS.expirationDate,
    );
    const dateMessage = "Enter a valid date (YYYY-MM-DD).";
    (expirationField.element() as HTMLInputElement).focus();
    await userEvent.keyboard("12");
    expect((expirationField.element() as HTMLInputElement).value).toBe("");
    await userEvent.click(page.getByRole("heading", { level: 1 }));
    await expect
      .element(page.getByRole("alert").getByText(dateMessage))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: dateMessage }))
      .toBeInTheDocument();
    // The partly typed segments live only in the date input, so leaving the
    // tab and returning shows an empty field with no message and no blocker.
    await page.getByRole("button", { name: /Back to Review & create/ }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
    await page.getByRole("button", { name: /Legal agreement/ }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Legal agreement");
    expect((expirationField.element() as HTMLInputElement).value).toBe("");
    expect(page.getByText(dateMessage).query()).toBeNull();
    expect(page.getByRole("button", { name: dateMessage }).query()).toBeNull();
    (expirationField.element() as HTMLInputElement).focus();
    await userEvent.keyboard("12");
    await userEvent.click(page.getByRole("heading", { level: 1 }));
    await expect
      .element(page.getByRole("button", { name: dateMessage }))
      .toBeInTheDocument();
    (expirationField.element() as HTMLInputElement).focus();
    await userEvent.keyboard("{Backspace}");
    await userEvent.click(page.getByRole("heading", { level: 1 }));
    await expect
      .element(page.getByRole("button", { name: dateMessage }))
      .not.toBeInTheDocument();
    await userEvent.fill(expirationField, "2099-12-31");
    expect(ledgerRow("Agreement")?.querySelector("dd")?.textContent).toBe(
      "MOU-2025-0042",
    );

    // The ported input contracts survive the screen: the expiry is a real
    // date input and the reference keeps its length bound.
    const expiration = document.querySelector('input[type="date"]');
    expect(expiration).not.toBeNull();
    const reference = document.querySelector(
      'input[placeholder="MOU-2025-0042"]',
    );
    expect(reference?.getAttribute("maxlength")).toBe("256");

    await page.getByRole("button", { name: /Back to Review & create/ }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");

    await expect
      .element(page.getByText("Ready to create the invitation."))
      .toBeInTheDocument();
    const agreementRow = Array.from(document.querySelectorAll("th")).find(
      (heading) => heading.textContent === LEGAL_AGREEMENT_LABELS.reference,
    )?.parentElement;
    expect(agreementRow?.textContent).toContain("MOU-2025-0042");

    // Reset discards the authored terms, after a confirm naming what it
    // replaces, and announces it politely.
    await page.getByRole("button", { name: "Reset to defaults" }).click();
    await page
      .getByRole("dialog", { name: "Reset to defaults?" })
      .getByRole("button", { name: "Reset to defaults" })
      .click();
    await expect
      .element(page.getByText("Reset to the default settings."))
      .toBeInTheDocument();
    expect(
      Array.from(document.querySelectorAll("th")).find(
        (heading) => heading.textContent === "Legal agreement",
      )?.parentElement?.textContent,
    ).toContain("None");
  });

  test("a column edit that empties the key list under highest precision announces why", async () => {
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana");
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        [
          "client_id,first_name,last_name,dob,ssn4\n" +
            "1,Ann,Lee,01/02/1990,1234\n",
        ],
        "clients.csv",
        { type: "text/csv" },
      ),
    );
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");

    await page.getByRole("button", { name: /Matching keys/ }).click();
    await page.getByRole("radio", { name: "Highest precision" }).click();
    await expect
      .element(page.getByRole("radio", { name: "Highest precision" }))
      .toBeChecked();
    await page.getByRole("button", { name: /Back to Review & create/ }).click();
    await page
      .getByRole("navigation")
      .getByRole("button", { name: /Matching & sharing/ })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching & sharing");

    const emptied = page.getByText(
      "The key list shows no built-in rules. Highest precision needs " +
        "stronger identifiers in your file, such as an SSN, ZIP code, or " +
        "phone number.",
      { exact: true },
    );
    await page.getByLabelText(usedLabel("ssn4")).selectOptions("ignored");
    await expect.element(emptied).toBeInTheDocument();
    expect(emptied.element().closest('[aria-live="polite"]')).not.toBeNull();

    await page.getByLabelText(usedLabel("ssn4")).selectOptions("match");
    await expect.element(emptied).not.toBeInTheDocument();
    await page.getByLabelText(usedLabel("ssn4")).selectOptions("ignored");
    await expect.element(emptied).toBeInTheDocument();
  });

  test("intake reports rejections and gates on an in-flight parse", async () => {
    expectConsole("warn", 'rejected 1 file(s): ["file-invalid-type"]');
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana");
    const fileInput = () =>
      document.querySelector('input[type="file"]') as HTMLElement;

    // A refused drop names its reason instead of flashing an icon.
    await userEvent.upload(
      page.elementLocator(fileInput()),
      new File(["x"], "image.png", { type: "image/png" }),
    );
    await expect
      .element(
        page
          .getByRole("paragraph")
          .filter({ hasText: "not a supported file type" }),
      )
      .toBeInTheDocument();

    // While a parse is in flight Continue stays gated and the read has an
    // abort signal; unmounting aborts it so the worker tears down.
    csvLoadHarness.defer = true;
    await userEvent.upload(
      page.elementLocator(fileInput()),
      new File(["first_name,last_name,dob\nAnn,Lee,01/02/1990\n"], "a.csv", {
        type: "text/csv",
      }),
    );
    await expect
      .element(
        page.getByRole("button", { name: "Continue to matching & sharing" }),
      )
      .toBeDisabled();
    const signal = csvLoadHarness.lastSignal;
    expect(signal).toBeDefined();
    expect((signal as AbortSignal).aborted).toBe(false);

    app.unmount();
    expect((signal as AbortSignal).aborted).toBe(true);
  });

  test("a failed mint leaves the terms editable and create retryable", async () => {
    expectConsole(
      "error",
      "invitation creation failed (detail): Error: internal mint failure",
      "invitation creation failed: Error",
    );
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana");
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        ["first_name,last_name,dob\nAnn,Lee,01/02/1990\n"],
        "clients.csv",
        { type: "text/csv" },
      ),
    );
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();

    // An internal mint failure shows the fixed message (no internals echoed
    // into a secret-bearing flow) and seals nothing: the spine rail survives,
    // so every term is still editable.
    mintHarness.fail = new Error("internal mint failure");
    const createButton = page.getByRole("button", {
      name: "Create invitation",
    });
    await createButton.click();
    await expect
      .element(page.getByText("Could not create the invitation").first())
      .toBeInTheDocument();
    expect(
      document.querySelector('nav[aria-label="Exchange setup"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('nav[aria-label="Exchange progress"]'),
    ).toBeNull();

    // A mint-time file error shows the shared user-actionable alert.
    mintHarness.fail = new InvitationFileError({
      kind: "unreadable",
      cause: new Error("gone"),
    });
    await createButton.click();
    await expect
      .element(page.getByText("Could not read your file").first())
      .toBeInTheDocument();

    // Clearing the failure retries cleanly: the terms were never sealed.
    mintHarness.fail = undefined;
    await createButton.click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
  });

  test("a refused transform names the step and the change at the create click", async () => {
    // Neither refusal is cleared by retrying the same click: the terms hold the
    // fault and the operator holds the terms, so each says which term and what
    // to change instead of the fixed message an internal failure gets.
    await reachReviewCreate();
    const createButton = page.getByRole("button", {
      name: "Create invitation",
    });

    mintHarness.fail = transformCheckRefusal("uncompilable-step");
    await createButton.click();
    await expect
      .element(page.getByText("A transform step cannot be built").first())
      .toBeInTheDocument();
    await expect
      .element(
        page
          .getByText('One transform step ("pad_left")', { exact: false })
          .first(),
      )
      .toBeInTheDocument();

    mintHarness.fail = transformCheckRefusal("unrecognized-function");
    await createButton.click();
    await expect
      .element(
        page
          .getByText(
            "One transform step (a function this build does not recognize)",
            { exact: false },
          )
          .first(),
      )
      .toBeInTheDocument();

    mintHarness.fail = transformCheckRefusal("too-many-steps");
    await createButton.click();
    await expect
      .element(
        page.getByText("These terms declare too many transform steps").first(),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page
          .getByText("600 transform steps together, more than the limit", {
            exact: false,
          })
          .first(),
      )
      .toBeInTheDocument();

    // No alert is the generic dead end, and none echoes a byte of the document
    // that was refused -- as rendered text or as markup around it.
    await expect
      .element(
        page.getByText("Something went wrong while creating", { exact: false }),
      )
      .not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(REFUSAL_MARKER);
    expect(document.body.innerHTML).not.toContain(REFUSAL_MARKER);

    // The terms were never sealed, so a corrected document still mints.
    mintHarness.fail = undefined;
    await createButton.click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
  });

  test("a refused transform names the step and the change at the save click", async () => {
    // The second mint boundary, whose refusal has to read the same: a
    // command-line transport mints nothing at Create and everything at Save.
    await reachReviewCreate();
    await chooseSftpSaveFile();
    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Save your exchange file");
    await userEvent.fill(
      page.getByLabelText("SFTP server address"),
      "sftp.riverbend.example.gov",
    );
    const save = page.getByRole("button", { name: "Save exchange file" });

    mintHarness.fail = transformCheckRefusal("uncompilable-step");
    await save.click();
    await expect
      .element(page.getByText("A transform step cannot be built").first())
      .toBeInTheDocument();
    await expect
      .element(
        page
          .getByText('One transform step ("pad_left")', { exact: false })
          .first(),
      )
      .toBeInTheDocument();

    mintHarness.fail = transformCheckRefusal("unrecognized-function");
    await save.click();
    await expect
      .element(
        page
          .getByText(
            "One transform step (a function this build does not recognize)",
            { exact: false },
          )
          .first(),
      )
      .toBeInTheDocument();

    mintHarness.fail = transformCheckRefusal("too-many-steps");
    await save.click();
    await expect
      .element(
        page.getByText("These terms declare too many transform steps").first(),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page
          .getByText("600 transform steps together, more than the limit", {
            exact: false,
          })
          .first(),
      )
      .toBeInTheDocument();

    await expect
      .element(
        page.getByText("Something went wrong while saving", { exact: false }),
      )
      .not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(REFUSAL_MARKER);
    expect(document.body.innerHTML).not.toContain(REFUSAL_MARKER);
  });

  // The three mint failures that look like a refusal and are not: the check's
  // budget refusal, which judges the machine rather than the document; a config
  // error the check never marked; and a refusal held as a plain property, which
  // the library does not read. Each has to take the fixed message, since none
  // tells the author a term to change, and none may echo the text it holds.
  const untaggedFailures = (): Array<[string, Error]> => [
    ["the compile budget refusal", budgetRefusal()],
    [
      "an untagged config error",
      new OperatorConfigError(`config fault ${REFUSAL_MARKER}`),
    ],
    ["a refusal held as a property", propertyRefusalChain()],
  ];

  test("a mint failure the check did not tag keeps the fixed message at the create click", async () => {
    expectConsole(
      "error",
      "invitation creation failed (detail): Error: mint failed",
      "invitation creation failed (detail): OperatorConfigError: config fault ZZTRANSFORMMARK",
      /^invitation creation failed \(detail\): UsageError: checking that every transform /,
      "invitation creation failed: Error",
      "invitation creation failed: OperatorConfigError",
      "invitation creation failed: UsageError",
    );
    await reachReviewCreate();
    const createButton = page.getByRole("button", {
      name: "Create invitation",
    });

    for (const [what, failure] of untaggedFailures()) {
      mintHarness.fail = failure;
      await createButton.click();
      await expect
        .element(page.getByText("Could not create the invitation").first())
        .toBeInTheDocument();
      await expect
        .element(
          page
            .getByText(
              "Something went wrong while creating the invitation. Your terms are unchanged - try again.",
            )
            .first(),
        )
        .toBeInTheDocument();
      await expect
        .element(page.getByText("A transform step cannot be built"))
        .not.toBeInTheDocument();
      await expect
        .element(
          page
            .getByText("These terms declare too many transform steps")
            .first(),
        )
        .not.toBeInTheDocument();
      expect(document.body.textContent, what).not.toContain(REFUSAL_MARKER);
      expect(document.body.innerHTML, what).not.toContain(REFUSAL_MARKER);
    }
  });

  test("a mint failure the check did not tag keeps the fixed message at the save click", async () => {
    expectConsole(
      "error",
      "exchange file save failed (detail): Error: mint failed",
      "exchange file save failed (detail): OperatorConfigError: config fault ZZTRANSFORMMARK",
      /^exchange file save failed \(detail\): UsageError: checking that every transform /,
      "exchange file save failed: Error",
      "exchange file save failed: OperatorConfigError",
      "exchange file save failed: UsageError",
    );
    await reachReviewCreate();
    await chooseSftpSaveFile();
    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Save your exchange file");
    await userEvent.fill(
      page.getByLabelText("SFTP server address"),
      "sftp.riverbend.example.gov",
    );
    const save = page.getByRole("button", { name: "Save exchange file" });

    for (const [what, failure] of untaggedFailures()) {
      mintHarness.fail = failure;
      await save.click();
      await expect
        .element(page.getByText("Could not save the exchange file").first())
        .toBeInTheDocument();
      await expect
        .element(
          page
            .getByText(
              "Something went wrong while saving. Your terms are unchanged - try again.",
            )
            .first(),
        )
        .toBeInTheDocument();
      await expect
        .element(page.getByText("A transform step cannot be built"))
        .not.toBeInTheDocument();
      await expect
        .element(
          page
            .getByText("These terms declare too many transform steps")
            .first(),
        )
        .not.toBeInTheDocument();
      expect(document.body.textContent, what).not.toContain(REFUSAL_MARKER);
      expect(document.body.innerHTML, what).not.toContain(REFUSAL_MARKER);
    }
  });

  test("a header the strip emptied is refused by that cause, notice beside it", async () => {
    // The inviter's own browser read, driven through the real parser. A refused
    // file never reaches the terms step, so the notice for what that read
    // changed has to stand beside the refusal the same read caused -- and the
    // refusal names the removal, not the trailing comma, which is not what
    // happened to this header.
    app.render(createElement(InviterScreen));
    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana");
    await userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"]') as HTMLElement,
      ),
      // U+202E RLO then U+2069 PDI: the whole of column 2's name, so the strip
      // leaves it unnamed. Written as escapes so a fixture about invisible
      // characters is itself readable.
      new File(
        ["id,\u202E\u2069,city\n1,x,Springfield\n"],
        "only-controls.csv",
        { type: "text/csv" },
      ),
    );
    await expect
      .element(page.getByText("This file has an unnamed column"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("That name held nothing but", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("trailing comma", { exact: false }))
      .not.toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "An invisible control character was removed from a column name",
        ),
      )
      .toBeInTheDocument();
    // The read is discarded with it: no file card, and no way forward.
    expect(document.querySelector(`.${styles.fileCard}`)).toBeNull();
    await expect
      .element(
        page.getByRole("button", { name: "Continue to matching & sharing" }),
      )
      .toBeDisabled();
  });

  describe("the focus on the notice of a refused file", () => {
    const unnamed = () =>
      new File(["a,,b\n1,2,3\n"], "unnamed.csv", { type: "text/csv" });
    const notice = () =>
      page.getByRole("group", { name: "This file has an unnamed column" });
    const input = () =>
      document.querySelector<HTMLInputElement>('input[type="file"]')!;

    test("waits for the file dialog the file was chosen in to close", async () => {
      app.render(createElement(InviterScreen));
      await expect.poll(input).not.toBeNull();
      input().focus();
      const chosenAt = performance.now();
      await userEvent.upload(page.elementLocator(input()), unnamed());
      await expect.element(notice()).toBeVisible();
      await expect.element(notice(), { timeout: 3000 }).toHaveFocus();
      expect(performance.now() - chosenAt).toBeGreaterThanOrEqual(
        AFTER_FILE_DIALOG_MS,
      );
    });

    function drop(file: File) {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);
      page
        .getByText("Drag your CSV here, or select to browse")
        .element()
        .dispatchEvent(
          new DragEvent("drop", {
            dataTransfer,
            bubbles: true,
            cancelable: true,
          }),
        );
    }

    test("does not wait for a file dropped on the page", async () => {
      app.render(createElement(InviterScreen));
      await expect.poll(input).not.toBeNull();
      const focusedAt = new Promise<number>((resolve) =>
        document.addEventListener("focusin", () => resolve(performance.now()), {
          once: true,
        }),
      );
      const droppedAt = performance.now();
      drop(unnamed());
      await expect.element(notice()).toHaveFocus();
      expect((await focusedAt) - droppedAt).toBeLessThan(AFTER_FILE_DIALOG_MS);
    });

    describe("of a file that is kept, which cannot be matched", () => {
      const unmatched = () =>
        new File(["other\n1\n"], "other.csv", { type: "text/csv" });
      const cannotBeMatched = () =>
        page.getByRole("group", { name: "This file cannot be matched" });

      /** Notes when the file's name is spoken and when the notice takes the
       * focus. */
      async function renderNoted() {
        app.render(createElement(InviterScreen));
        await expect.poll(input).not.toBeNull();
        input().focus();
        const status = listenForStatus();
        const at: { named?: number; focused?: number } = {};
        const named = new MutationObserver(() => {
          const spoken = [...document.querySelectorAll('[role="status"]')];
          if (spoken.some((region) => region.textContent.startsWith("You")))
            at.named ??= performance.now();
        });
        named.observe(document.body, { childList: true, subtree: true });
        const focused = ({ target }: FocusEvent) => {
          if (target === cannotBeMatched().query())
            at.focused ??= performance.now();
        };
        document.addEventListener("focusin", focused);
        onTestFinished(() => {
          status.stop();
          named.disconnect();
          document.removeEventListener("focusin", focused);
        });
        return { at, heard: status.heard };
      }

      test.each(["chosen in a file dialog", "dropped on the page"])(
        "follows the file's name, where the file is %s",
        async (how) => {
          const { at, heard } = await renderNoted();
          const chosenAt = performance.now();
          if (how === "dropped on the page") drop(unmatched());
          else
            await userEvent.upload(page.elementLocator(input()), unmatched());
          await expect.element(cannotBeMatched()).toBeVisible();
          await expect.poll(() => at.focused).toBeDefined();
          expect(at.named! - chosenAt).toBeGreaterThanOrEqual(
            AFTER_FILE_DIALOG_MS,
          );
          expect(at.focused! - chosenAt).toBeGreaterThanOrEqual(
            AFTER_FILE_NAMED_MS,
          );
          expect(at.focused! - at.named!).toBeGreaterThan(
            AFTER_FILE_DIALOG_MS / 2,
          );
          // The focus alone speaks the notice.
          await new Promise((resolve) => setTimeout(resolve, 1500));
          expect(heard()).toEqual(["You chose other.csv."]);
        },
      );

      test("leaves the focus on the heading when the step is shown again", async () => {
        app.render(createElement(InviterScreen));
        await expect.poll(input).not.toBeNull();
        await userEvent.upload(page.elementLocator(input()), unmatched());
        await expect.element(cannotBeMatched()).toHaveFocus();
        await page.getByRole("button", { name: /^Cleaning/ }).click();
        await page.getByRole("button", { name: /Your file/ }).click();
        const heading = page.getByRole("heading", { level: 1 });
        await expect.element(heading).toMatchTextContent("Your file");
        await expect.element(heading).toHaveFocus();
        await expect.element(cannotBeMatched()).toBeVisible();
        await new Promise((resolve) =>
          setTimeout(resolve, AFTER_FILE_NAMED_MS),
        );
        await expect.element(heading).toHaveFocus();
      });

      test("follows the file's name after a slow read, which is spoken as the read ends", async () => {
        const { at } = await renderNoted();
        csvLoadHarness.defer = true;
        await userEvent.upload(page.elementLocator(input()), unmatched());
        await vi.waitFor(() => expect(csvLoadHarness.resolve).toBeDefined());
        await new Promise((resolve) =>
          setTimeout(resolve, AFTER_FILE_NAMED_MS + 200),
        );
        expect(at).toEqual({});
        const readAt = performance.now();
        csvLoadHarness.resolve?.({
          data: [{ other: "1" }],
          errors: [],
          meta: { fields: ["other"], sanitizedColumnPositions: [] },
        });
        await expect.poll(() => at.focused).toBeDefined();
        expect(at.named! - readAt).toBeLessThan(AFTER_FILE_DIALOG_MS);
        expect(at.focused! - readAt).toBeGreaterThanOrEqual(
          AFTER_FILE_DIALOG_MS,
        );
        expect(at.focused! - at.named!).toBeGreaterThan(
          AFTER_FILE_DIALOG_MS / 2,
        );
      });
    });
  });

  test("the name of a file slow to read is spoken before the line that the step can be left", async () => {
    app.render(createElement(InviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana");
    const input = page.getByLabelText("Your data file");
    (input.element() as HTMLElement).focus();
    const status = listenForStatus();
    onTestFinished(status.stop);
    csvLoadHarness.defer = true;
    await userEvent.upload(
      input,
      new File(["first_name,last_name,dob\n"], "a.csv", { type: "text/csv" }),
    );
    await vi.waitFor(() => expect(csvLoadHarness.resolve).toBeDefined());
    await new Promise((resolve) =>
      setTimeout(resolve, AFTER_FILE_DIALOG_MS + 200),
    );
    csvLoadHarness.resolve?.({
      data: [{ first_name: "Ann", last_name: "Lee", dob: "01/02/1990" }],
      errors: [],
      meta: {
        fields: ["first_name", "last_name", "dob"],
        sanitizedColumnPositions: [],
      },
    });
    await expect
      .poll(status.heard)
      .toEqual(["You chose a.csv.", "Ready to continue."]);
  });

  test("a failed re-read discards the prior file; a good re-read swaps it", async () => {
    app.render(createElement(InviterScreen));

    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana");
    const fileInput = () =>
      document.querySelector('input[type="file"]') as HTMLElement;
    const continueButton = page.getByRole("button", {
      name: "Continue to matching & sharing",
    });
    const goodFile = (name: string) =>
      new File(["first_name,last_name,dob\nAnn,Lee,01/02/1990\n"], name, {
        type: "text/csv",
      });

    await userEvent.upload(page.elementLocator(fileInput()), goodFile("a.csv"));
    await expect
      .element(page.getByText("a.csv", { exact: true }))
      .toBeInTheDocument();
    await expect.element(continueButton).toBeEnabled();

    // A good re-read swaps to the new file.
    await userEvent.upload(page.elementLocator(fileInput()), goodFile("b.csv"));
    await expect
      .element(page.getByText("b.csv", { exact: true }))
      .toBeInTheDocument();
    expect(document.querySelector(`.${styles.fileName}`)?.textContent).toBe(
      "b.csv",
    );
    await expect.element(continueButton).toBeEnabled();

    // An unnameable-columns re-read discards the prior read: no file card, no
    // recommended-terms callout, Continue disabled, facts back to quiet.
    await userEvent.upload(
      page.elementLocator(fileInput()),
      new File(["a,,b\n1,2,3\n"], "unnamed.csv", { type: "text/csv" }),
    );
    await expect
      .element(page.getByText("This file has an unnamed column"))
      .toBeInTheDocument();
    expect(document.querySelector(`.${styles.fileCard}`)).toBeNull();
    expect(document.querySelector(`.${styles.callout}`)).toBeNull();
    await expect.element(continueButton).toBeDisabled();
    const facts = Array.from(document.querySelectorAll(`.${styles.val}`));
    expect(facts.map((fact) => fact.textContent)).toEqual([
      NOT_SET_MARK,
      NOT_SET_MARK,
      NOT_SET_MARK,
    ]);

    // Readiness comes back with the next good read.
    await userEvent.upload(page.elementLocator(fileInput()), goodFile("c.csv"));
    await expect
      .element(page.getByText("c.csv", { exact: true }))
      .toBeInTheDocument();
    await expect.element(continueButton).toBeEnabled();

    // A parse failure discards the prior read the same way.
    csvLoadHarness.fail = new Error("torn mid-read");
    await userEvent.upload(page.elementLocator(fileInput()), goodFile("d.csv"));
    await expect
      .element(page.getByText("The file could not be read"))
      .toBeInTheDocument();
    expect(document.querySelector(`.${styles.fileCard}`)).toBeNull();
    expect(document.querySelector(`.${styles.callout}`)).toBeNull();
    await expect.element(continueButton).toBeDisabled();
  });

  test("changing the separator reads the file again and leaves the focus on it", async () => {
    app.render(createElement(InviterScreen));
    await userEvent.upload(
      page.getByLabelText("Your data file"),
      new File(["first_name,last_name,dob\nAnn,Lee,01/02/1990\n"], "a.csv", {
        type: "text/csv",
      }),
    );
    const fileName = page.getByText("a.csv", { exact: true });
    await expect.element(fileName).toBeInTheDocument();
    const separator = page.getByRole("combobox", {
      name: "How your file separates fields",
    });
    (separator.element() as HTMLElement).focus();

    // Read by a character it does not use, the file is one column that matches
    // nothing: the alert says so without taking the focus.
    for (const choice of ["|", ","]) {
      await separator.selectOptions(choice);
      expect(document.activeElement).toBe(separator.element());
      if (choice === "|")
        await expect
          .element(
            page.getByRole("group", { name: "This file cannot be matched" }),
          )
          .toBeInTheDocument();
      else await expect.element(fileName).toBeInTheDocument();
      expect(document.activeElement).toBe(separator.element());
      expect(separator.element().hasAttribute("disabled")).toBe(false);
    }
  });

  test("the separator is asked under the chosen file, a one-column one included, and not before", async () => {
    app.render(createElement(InviterScreen));
    await expect.element(page.getByLabelText("Your name")).toBeVisible();
    const separator = page.getByRole("combobox", {
      name: "How your file separates fields",
    });
    expect(separator.query()).toBeNull();

    // Semicolons under the comma the intake starts on: one column.
    await userEvent.upload(
      page.getByLabelText("Your data file"),
      new File(["first_name;last_name\nAnn;Lee\n"], "a.csv", {
        type: "text/csv",
      }),
    );
    const fileName = page.getByText("a.csv", { exact: true });
    await expect.element(fileName).toBeVisible();
    await expect.element(separator).toBeVisible();
    await expect
      .element(page.getByText(CSV_DELIMITER_LOCAL_NOTICE, { exact: true }))
      .toBeVisible();
    expect(
      fileName.element().compareDocumentPosition(separator.element()),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  describe("the separator changed while a file is read", () => {
    const separator = () =>
      page.getByRole("combobox", { name: "How your file separates fields" });
    async function choose(name: string, content: string) {
      await expect.element(page.getByLabelText("Your name")).toBeVisible();
      await userEvent.upload(
        page.elementLocator(
          document.querySelector('input[type="file"]') as HTMLElement,
        ),
        new File([content], name, { type: "text/csv" }),
      );
    }
    /** Chooses a file whose read does not end by itself. */
    async function chooseHeldOpen(name: string, content: string) {
      csvLoadHarness.defer = true;
      await choose(name, content);
      await vi.waitFor(() =>
        expect(csvLoadHarness.lastRead).toEqual({ name, delimiter: "," }),
      );
      csvLoadHarness.defer = false;
    }
    const chosen = (name: string) => page.getByText(name, { exact: true });

    test("a first file is read by the separator shown", async () => {
      app.render(createElement(InviterScreen));
      await chooseHeldOpen("a.csv", "first_name;last_name\nAnn;Lee\n");
      const signal = csvLoadHarness.lastSignal;
      expect(separator().element().hasAttribute("disabled")).toBe(false);
      (separator().element() as HTMLElement).focus();

      await separator().selectOptions(";");
      expect(signal?.aborted).toBe(true);
      await expect.element(chosen("a.csv")).toBeInTheDocument();
      expect(csvLoadHarness.lastRead).toEqual({
        name: "a.csv",
        delimiter: ";",
      });
      await expect.element(separator()).toHaveFocus();
    });

    test("a file replacing a loaded one is read, not the loaded one", async () => {
      app.render(createElement(InviterScreen));
      await choose("a.csv", "first_name,last_name\nAnn,Lee\n");
      await expect.element(chosen("a.csv")).toBeInTheDocument();
      await chooseHeldOpen("b.csv", "first_name;last_name\nCara;Cole\n");

      await separator().selectOptions(";");
      await expect.element(chosen("b.csv")).toBeInTheDocument();
      expect(csvLoadHarness.lastRead).toEqual({
        name: "b.csv",
        delimiter: ";",
      });
      await page.getByRole("button", { name: "Show the first rows" }).click();
      await expect
        .element(page.getByRole("cell", { name: "Cara" }))
        .toBeInTheDocument();
    });

    test("an empty Other ends the read, and typing the character reads the file", async () => {
      app.render(createElement(InviterScreen));
      await choose("a.csv", "first_name,last_name\nAnn,Lee\n");
      await expect.element(chosen("a.csv")).toBeInTheDocument();
      await chooseHeldOpen("b.csv", "first_name~last_name\nCara~Cole\n");
      const signal = csvLoadHarness.lastSignal;

      await separator().selectOptions(CSV_DELIMITER_OTHER);
      expect(signal?.aborted).toBe(true);
      await expect.element(chosen("a.csv")).not.toBeInTheDocument();
      expect(document.querySelector(".mantine-LoadingOverlay-root")).toBeNull();

      await userEvent.fill(
        page.getByRole("textbox", { name: "Field separator character" }),
        "~",
      );
      await expect.element(chosen("b.csv")).toBeInTheDocument();
      expect(csvLoadHarness.lastRead).toEqual({
        name: "b.csv",
        delimiter: "~",
      });
    });
  });

  test("an empty Other separator holds Create when the browser's Back leads to it", async () => {
    await reachReviewCreate();
    await page.getByRole("button", { name: /Your file/ }).click();
    await page
      .getByRole("combobox", { name: "How your file separates fields" })
      .selectOptions(CSV_DELIMITER_OTHER);
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
    await expect
      .element(page.getByRole("button", { name: "Create invitation" }))
      .toBeDisabled();
    // The problem listed leads to the setting that clears it.
    await page.getByRole("button", { name: SEPARATOR_PROBLEM.message }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your file");
  });

  test("the first rows of a file leave the page while another is read", async () => {
    app.render(createElement(InviterScreen));
    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    const upload = (content: string, name: string) =>
      userEvent.upload(
        page.elementLocator(
          document.querySelector('input[type="file"]') as HTMLElement,
        ),
        new File([content], name, { type: "text/csv" }),
      );
    const control = page.getByRole("button", { name: "Show the first rows" });
    const table = page.getByRole("table", { name: "First rows of the file" });

    await upload("first_name,last_name\nAnn,Lee\n", "first.csv");
    await control.click();
    await expect.element(table).toBeInTheDocument();
    expect(app.container.textContent).toContain("Ann");

    csvLoadHarness.defer = true;
    await upload("first_name,last_name\nCara,Cole\n", "second.csv");
    await vi.waitFor(() => expect(csvLoadHarness.resolve).toBeDefined());
    await expect.poll(() => table.query()).toBeNull();
    expect(control.query()).toBeNull();
    expect(app.container.textContent).not.toContain("Ann");
    expect(app.container.textContent).not.toContain("Lee");

    csvLoadHarness.resolve?.({
      data: [{ first_name: "Cara", last_name: "Cole" }],
      errors: [],
      meta: {
        fields: ["first_name", "last_name"],
        sanitizedColumnPositions: [],
      },
    });
    await expect.element(control).toHaveAttribute("aria-expanded", "false");
    expect(app.container.textContent).not.toContain("Ann");
  });

  test("post-create: the share screen offers the artifacts while listening", async () => {
    await createSealedInvitation();

    // A browser partner accepts with the whole link, so the share screen
    // offers a message around it, then the link alone and the link saved as a
    // file in one row, and no bare-code row.
    expect(document.querySelectorAll(`.${styles.copyRow}`)).toHaveLength(2);
    await expect
      .element(page.getByRole("button", { name: "Download invitation.txt" }))
      .toHaveAccessibleDescription(
        "The file holds the invitation's one-time secret. Send it only to " +
          "your partner, and delete it once it is sent.",
      );
    await expect
      .element(page.getByText("A message to send", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Copy the link alone" }))
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Copy invitation as text" }).query(),
    ).toBeNull();

    // The reveal expands in place to a readonly textarea holding the full
    // message with the minted deep link; the toggle keeps focus and reports its state.
    const reveal = page.getByRole("button", { name: "Show full message" });
    await expect.element(reveal).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(`.${styles.revealArea}`)).toBeNull();
    await reveal.click();
    await expect.element(reveal).toHaveAttribute("aria-expanded", "true");
    const revealArea = document.querySelector(
      `.${styles.revealArea}`,
    ) as HTMLTextAreaElement;
    expect(revealArea.readOnly).toBe(true);
    const deepLink = linkInMessage(revealArea);

    // The visible preview is the real head/tail slices of the minted value:
    // the origin-and-route head in full, then the fragment's first and last
    // eight characters around an ellipsis.
    const hash = deepLink.indexOf("#");
    const fragment = deepLink.slice(hash + 1);
    expect(fragment.length).toBeGreaterThan(17);
    expect(document.querySelector(`.${styles.copyPreview}`)?.textContent).toBe(
      deepLink.slice(0, hash + 1) +
        fragment.slice(0, 8) +
        "\u2026" +
        fragment.slice(-8),
    );

    // Copying announces through the row's polite status region.
    await page.getByRole("button", { name: "Copy a message to send" }).click();
    await vi.waitFor(() => {
      expect(document.querySelector(`.${styles.copyStatus}`)?.textContent).toBe(
        "Copied to clipboard",
      );
    });

    await expect
      .element(
        page
          .getByText("It contains a one-time secret", { exact: false })
          .first(),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("This invitation expires", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Keep this tab open."))
      .toBeInTheDocument();
    // A hosted browser run: the callout names the browser listener, not a console
    // running the exchange.
    await expect
      .element(
        page.getByText(
          "Your browser is getting ready to wait for your partner",
          {
            exact: false,
          },
        ),
      )
      .toBeInTheDocument();

    // The run started as the responder on the minted secret the moment the
    // invitation existed, and the sealed ledger marks the frozen terms.
    expect(lifecycleCalls).toHaveLength(1);
    const call = lifecycleCall(0);
    expect(call.exchangeRole).toBe("responder");
    expect(call.sharedSecret.length).toBeGreaterThan(0);
    expect(call.expires).toBeDefined();
    expect(call.signal.aborted).toBe(false);
    await expect.element(page.getByText("Terms finalized")).toBeInTheDocument();

    // The status panel tracks the lifecycle's stage events; Share stays the
    // timeline's current step while the browser waits for the partner. (The
    // label and its history row repeat the text by design, so the assertion
    // reads the label node.)
    call.onStage("waiting for peer");
    await vi.waitFor(() => {
      expect(document.querySelector(`.${styles.stageLabel}`)?.textContent).toBe(
        "Waiting for your partner",
      );
    });
    const rail = document.querySelector('nav[aria-label="Exchange progress"]');
    expect(
      (rail as Element).querySelector(
        '[aria-current="step"] .mantine-Stepper-stepLabel',
      )?.textContent,
    ).toBe("Share");
  });

  test("post-create: the collapsed share screen never contains the full secret", async () => {
    await createSealedInvitation();

    // Read the full value through the explicit reveal, then collapse again.
    const reveal = page.getByRole("button", { name: "Show full message" });
    await reveal.click();
    const deepLink = linkInMessage(
      document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement,
    );
    await reveal.click();
    await expect.element(reveal).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(`.${styles.revealArea}`)).toBeNull();

    // Collapsed, neither the full link nor its whole fragment exists as text
    // anywhere in the document: the preview must be a real slice, never CSS
    // truncation over the full secret (which select-all and screen readers
    // would still receive).
    const fragment = deepLink.slice(deepLink.indexOf("#") + 1);
    expect(document.body.textContent).not.toContain(deepLink);
    expect(document.body.textContent).not.toContain(fragment);
  });

  test("post-create: the timeline advances with the exchange stages", async () => {
    await createSealedInvitation();
    const call = lifecycleCall(0);
    call.onStages(stagesFor(preparedWith("cascade", 2)));
    call.onStage("waiting for peer");

    // The partner connecting moves the run into the protocol stages: the
    // share block leaves (nothing left to share), the heading changes, and
    // the orphaned focus is recovered onto it.
    call.onStage("confirming protocol");
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    expect(page.getByText("Share this invitation").query()).toBeNull();
    await vi.waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Exchange in progress");
    });

    const rail = () =>
      document.querySelector('nav[aria-label="Exchange progress"]') as Element;
    const currentStepLabel = () =>
      rail().querySelector('[aria-current="step"] .mantine-Stepper-stepLabel')
        ?.textContent;
    expect(currentStepLabel()).toBe("Check settings");

    // Per-key stages sit under Match records; the history keeps the completed
    // stages with their times, and the progress bar tracks the position.
    call.onStage("stage 2 / 2");
    await vi.waitFor(() => {
      expect(document.querySelector(`.${styles.stageLabel}`)?.textContent).toBe(
        "Matching records (key 2 of 2)",
      );
    });
    expect(currentStepLabel()).toBe("Match records");
    await expect
      .element(page.getByText(/Waiting for your partner - done/))
      .toBeInTheDocument();
    expect(
      document
        .querySelector('[role="progressbar"]')
        ?.getAttribute("aria-valuenow"),
    ).toBe("80");
  });

  test("post-create: the resolved matching is readable before the run ends", async () => {
    // The pre-round statement is the timing half: an operator can read what
    // their partner presented while the exchange is still running, which is the
    // only point at which reading it can change what they do. It states the
    // run's own terms, so it is shown as plain run status, and the warnings
    // alert never mounts.
    const matching = {
      localDeduplicate: false,
      partnerDeduplicate: true,
      cardinality: "one-to-many" as const,
    };
    const sentence = describeResolvedMatching(matching) ?? "";
    expect(sentence).toContain("your partner turned it on");
    const paragraphsSaying = (text: string) =>
      Array.from(document.querySelectorAll("p")).filter(
        (el) => el.textContent === text,
      );

    await createSealedInvitation();
    const call = lifecycleCall(0);
    call.onStages(stagesFor(preparedWith("cascade", 2)));
    call.onStage("confirming protocol");
    call.onResolvedMatching!(matching);

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    await vi.waitFor(() => expect(paragraphsSaying(sentence)).toHaveLength(1));
    expect(paragraphsSaying(sentence)[0].closest('[role="status"]')).toBeNull();
    expect(
      page.getByText("The exchange reported a warning").query(),
    ).toBeNull();

    call.onResult(
      {
        kind: "matched" as const,
        resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
        matchedRecordCount: 12,
      },
      TEST_RUN_COMPLETION,
    );

    // The sentence leaves with the running screen: the completion panel does
    // not state it.
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    expect(paragraphsSaying(sentence)).toHaveLength(0);
    expect(
      page.getByText("The exchange reported a warning").query(),
    ).toBeNull();
  });

  test("post-create: completion offers the record and its keys, and says what the record holds", async () => {
    await createSealedInvitation();
    lifecycleCall(0).onResult(
      {
        kind: "withheld" as const,
        record: {
          recordUrl: URL.createObjectURL(new Blob(["{}"])),
          recordFileName: "alcove-record-2026-07-08T14-32.json",
          keysUrl: URL.createObjectURL(new Blob(["{}"])),
          keysFileName: "alcove-record-2026-07-08T14-32.keys.json",
        },
      },
      TEST_RUN_COMPLETION,
    );

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    const links = Array.from(
      document.querySelectorAll<HTMLAnchorElement>("a[download]"),
    );
    expect(links.map((link) => link.textContent)).toEqual([
      "alcove-record-2026-07-08T14-32.json",
      "alcove-record-2026-07-08T14-32.keys.json",
    ]);
    expect(
      document.querySelector(`.${styles.small}:has(a[href="/verify"])`)
        ?.textContent,
    ).toBe(
      "The record contains both parties' full terms, including column names " +
        "and matching rules. It contains no rows from either file. Check it " +
        "on the Verify page (opens in a new tab) with the keys.",
    );
  });

  test("post-create: completion offers the three downloads with caveats", async () => {
    await createSealedInvitation();
    const call = lifecycleCall(0);
    call.onStages(stagesFor(preparedWith("cascade", 2)));
    call.onStage("waiting for peer");
    call.onStage("confirming protocol");
    call.onResolvedMatching!({
      localDeduplicate: false,
      partnerDeduplicate: true,
      cardinality: "one-to-many",
    });
    call.onResult(
      {
        kind: "matched" as const,
        resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
        matchedRecordCount: 1847,
        partnerSentColumns: false,
        record: {
          recordUrl: URL.createObjectURL(new Blob(["{}"])),
          recordFileName: "alcove-record-2026-07-08T14-32.json",
          keysUrl: URL.createObjectURL(new Blob(["{}"])),
          keysFileName: "alcove-record-2026-07-08T14-32.keys.json",
        },
      },
      TEST_RUN_COMPLETION,
    );

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    await expect
      .element(page.getByText(/^Exchange complete.*1,847.*matched records/))
      .toBeInTheDocument();
    // The panel states no deduplicate pair, a deduplicating one included.
    expect(page.getByText(/Deduplication as agreed/).query()).toBeNull();
    await expect.element(page.getByText(/^Finished /)).toBeInTheDocument();
    // The heading says the run is complete, so its status is off the page.
    expect(document.querySelector(`.${styles.stageLabel}`)).toBeNull();

    // Three artifacts, three verbs: the result, the shareable record, the
    // private keys -- each caveat on the download row itself.
    const links = Array.from(
      document.querySelectorAll<HTMLAnchorElement>("a[download]"),
    );
    expect(links.map((link) => link.download)).toEqual([
      "results.csv",
      "alcove-record-2026-07-08T14-32.json",
      "alcove-record-2026-07-08T14-32.keys.json",
    ]);
    expect(links[2].getAttribute("aria-label")).toBe(
      "Download verification keys (keep private): " +
        "alcove-record-2026-07-08T14-32.keys.json",
    );

    // Under the downloads, where to check the record with the keys, and a link to the
    // Verify page that leaves this page and its downloads in place.
    expect(
      document.querySelector(`.${styles.small}:has(a[href="/verify"])`)
        ?.textContent,
    ).toBe(
      "The record contains both parties' full terms, including column names " +
        "and matching rules. It contains no rows from either file. Check it " +
        "on the Verify page (opens in a new tab) with the keys.",
    );
    expect(document.body.textContent).not.toContain(
      "store them with the record",
    );
    const verifyLink = page.getByRole("link", {
      name: "Verify page (opens in a new tab)",
    });
    await expect.element(verifyLink).toHaveAttribute("href", "/verify");
    await expect.element(verifyLink).toHaveAttribute("target", "_blank");

    // The timeline finishes whole, and the ledger fixes what happened: the
    // invitation is consumed and the receive row reports the actual count, with
    // no columns where the partner sent none.
    const rail = document.querySelector('nav[aria-label="Exchange progress"]');
    expect((rail as Element).querySelector('[aria-current="step"]')).toBeNull();
    const ledger = document.querySelector(
      'aside[aria-label="This exchange"]',
    ) as Element;
    const settledRows = Array.from(
      ledger.querySelectorAll(`.${styles.ledgerRow}`),
    );
    expect(
      settledRows.map(
        (row) =>
          row.querySelector("dt")?.childNodes[0].childNodes[0].textContent,
      ),
    ).toEqual([
      "You sent",
      "You received",
      "Matched on",
      "Results went to",
      "How it runs",
    ]);
    expect(settledRows[1].querySelector("dd")?.textContent).toBe(
      "1,847 matched rows",
    );
    expect(ledger.querySelector(`.${styles.ledgerRef}`)).toBeNull();
    expect(ledger.textContent).toContain(
      "Data was encrypted locally in your browser before being sent to your partner.",
    );

    // The downloads exist only in this page and none was taken, so leaving
    // asks first.
    await expect
      .element(page.getByRole("button", { name: "Set up another exchange" }))
      .toHaveAttribute("aria-haspopup", "dialog");
  });

  test("post-create: a run that matched nothing says so, and what to check", async () => {
    await createSealedInvitation();
    const call = lifecycleCall(0);
    call.onStage("waiting for peer");
    call.onResult(
      {
        kind: "matched" as const,
        resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
        matchedRecordCount: 0,
      },
      TEST_RUN_COMPLETION,
    );

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete - no records matched");
    await expect
      .element(page.getByText(NO_MATCH_ADVICE, { exact: true }))
      .toBeVisible();
  });

  test("post-create: a one-sided exchange states the withheld-result caveat", async () => {
    await createSealedInvitation();
    const call = lifecycleCall(0);
    call.onStage("waiting for peer");
    call.onResult(
      {
        kind: "withheld" as const,
        record: {
          recordUrl: URL.createObjectURL(new Blob(["{}"])),
          recordFileName: "alcove-record-x.json",
          keysUrl: URL.createObjectURL(new Blob(["{}"])),
          keysFileName: "alcove-record-x.keys.json",
        },
      },
      TEST_RUN_COMPLETION,
    );

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    // No results download and no count -- the caveat states the terms did
    // this, while the record downloads are still offered.
    await expect
      .element(
        page.getByText(
          "Your records contributed to the match. By the agreed terms, you " +
            "receive no result table.",
        ),
      )
      .toBeInTheDocument();
    const links = Array.from(
      document.querySelectorAll<HTMLAnchorElement>("a[download]"),
    ).map((link) => link.textContent);
    expect(links).toEqual([
      "alcove-record-x.json",
      "alcove-record-x.keys.json",
    ]);
    expect(
      document.querySelector('aside[aria-label="This exchange"]')?.textContent,
    ).toContain("No result table - withheld by the agreed terms");
  });

  test("post-create: a count-only exchange states its count, not the withheld copy", async () => {
    await createSealedInvitation();
    const call = lifecycleCall(0);
    call.onStage("waiting for peer");
    call.onResult(
      {
        kind: "counted" as const,
        intersectionCount: 1847,
        countReportedByPartner: false,
        record: {
          recordUrl: URL.createObjectURL(new Blob(["{}"])),
          recordFileName: "alcove-record-x.json",
          keysUrl: URL.createObjectURL(new Blob(["{}"])),
          keysFileName: "alcove-record-x.keys.json",
        },
      },
      TEST_RUN_COMPLETION,
    );

    // The count is the run's whole result, so it is stated -- once, in the
    // inset. The headline names the mode rather than repeating the figure.
    await expect
      .element(page.getByText("Count only", { exact: true }))
      .toBeInTheDocument();
    // Scoped to the inset: the settled ledger's receive row states the same count
    // in its own words, so a bare figure match resolves to both.
    await expect
      .element(page.getByText(/^1,847\s+records in common$/))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete - count only");
    // Nothing here displays as the withheld helper's outcome: this party received
    // exactly what its terms promised.
    expect(document.body.textContent).not.toContain(
      "Your records contributed to the match",
    );
    // And the count it computed itself has no partner caveat.
    expect(document.body.textContent).not.toContain(
      "Alcove does not check a count it is sent",
    );
    // No result download, and the record pair is still offered.
    const links = Array.from(
      document.querySelectorAll<HTMLAnchorElement>("a[download]"),
    ).map((link) => link.textContent);
    expect(links).toEqual([
      "alcove-record-x.json",
      "alcove-record-x.keys.json",
    ]);
    const ledger = document.querySelector(
      'aside[aria-label="This exchange"]',
    )?.textContent;
    expect(ledger).toContain(
      "1,847 records in common - the size of the overlap only",
    );
    // The receive row states a locally computed count with no provenance clause:
    // this party ran the round, so naming a partner for the number would be false.
    expect(ledger).not.toContain("reported by your partner");
  });

  test("post-create: a count of one is stated as one record", async () => {
    await createSealedInvitation();
    const call = lifecycleCall(0);
    call.onStage("waiting for peer");
    call.onResult(
      {
        kind: "counted" as const,
        intersectionCount: 1,
        countReportedByPartner: false,
      },
      TEST_RUN_COMPLETION,
    );
    await expect
      .element(page.getByText(/^1\s+record in common$/))
      .toBeInTheDocument();
  });

  test("post-create: a count the partner reported has the trust caveat", async () => {
    // The sender seat's number arrived over the partner's count-report leg and is
    // checked against no round of this party's own, so the reminder lands where the
    // number is read rather than only at consent time.
    await createSealedInvitation();
    const call = lifecycleCall(0);
    call.onStage("waiting for peer");
    call.onResult(
      {
        kind: "counted" as const,
        intersectionCount: 1847,
        countReportedByPartner: true,
      },
      TEST_RUN_COMPLETION,
    );

    await expect
      .element(page.getByText(/^1,847\s+records in common$/))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Your partner ran the match and sent you this number. Alcove does " +
            "not check a count it is sent against a run of its own, so the " +
            "figure is your partner's word for it.",
        ),
      )
      .toBeInTheDocument();
    // The ledger restates the count in its own words, so it has the row-sized
    // form of the same fact: the condensed summary must not be mistaken for a
    // number this party computed.
    expect(
      document.querySelector('aside[aria-label="This exchange"]')?.textContent,
    ).toContain(
      "1,847 records in common - the size of the overlap only, no matched " +
        "rows and no shared columns; reported by your partner",
    );
  });

  test("post-create: a retryable failure offers one more try on the same invitation", async () => {
    expectConsole("error", "Error: transport");
    await createSealedInvitation();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onError({
      category: "exchange",
      error: new Error("transport"),
    });

    // The alert takes focus, states the failure, and keeps the copy
    // artifacts on screen: the same link stays valid for another attempt. The
    // listening callout leaves, though -- the lifecycle tore down, so nothing
    // is listening while the alert shows.
    await expect
      .element(page.getByRole("heading", { name: "Exchange stopped" }))
      .toBeInTheDocument();
    await vi.waitFor(() => {
      expect(
        (document.activeElement as HTMLElement | null)?.textContent,
      ).toContain("The exchange stopped before it finished");
    });
    await expect
      .element(page.getByText("Share this invitation"))
      .toBeInTheDocument();
    expect(page.getByText("Keep this tab open.").query()).toBeNull();

    await page.getByRole("button", { name: "Try again" }).click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    expect(lifecycleCall(1).sharedSecret).toBe(lifecycleCall(0).sharedSecret);
    expect(page.getByText("Exchange stopped").query()).toBeNull();
    // The retry listens again, so the callout's claim is true once more.
    await expect
      .element(page.getByText("Keep this tab open."))
      .toBeInTheDocument();
    // The clicked Try again unmounted with its alert, orphaning focus onto
    // <body>; the recovery lands it back on the heading.
    await vi.waitFor(() => {
      expect(document.activeElement?.textContent).toBe(
        "Your invitation is ready",
      );
    });
  });

  test("post-create: an output failure offers no re-run, only a fresh setup", async () => {
    expectConsole("error", "Error: blob quota exceeded");
    await createSealedInvitation();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onStage("confirming protocol");
    lifecycleCall(0).onError({
      category: "output",
      error: new Error("blob quota exceeded"),
    });

    // The exchange already succeeded, so the alert must not invite running it
    // again: no Try again, no start-over-and-remint -- only the sanitized
    // detail and the way out to a new exchange.
    await expect
      .element(page.getByText("Results unavailable"))
      .toBeInTheDocument();
    // The build that failed is this browser's own, so its account finishes the
    // do-not-repeat sentences rather than standing under a label attributing it
    // to the exchange.
    await expect
      .element(page.getByText(/a local write failed: blob quota exceeded/))
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
    expect(
      page
        .getByRole("button", { name: "Start over with a fresh invitation" })
        .query(),
    ).toBeNull();
    const another = Array.from(document.querySelectorAll("a")).find(
      (anchor) => anchor.textContent === "Set up another exchange",
    );
    expect(another?.getAttribute("href")).toBe("/quick");
  });

  test("post-create: a finished run whose partner data could not be used says so, and offers no re-run", async () => {
    expectConsole(
      "error",
      "PartnerProtocolRefusalError: partner payload is missing rows",
    );
    await createSealedInvitation();
    lifecycleCall(0).onError({
      category: "output",
      error: new PartnerProtocolRefusalError("partner payload is missing rows"),
    });

    await expect
      .element(page.getByText("Your partner's data could not be used").first())
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/Do not run this exchange again until/))
      .toBeInTheDocument();
    expect(page.getByText(/a local write failed/).query()).toBeNull();
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
    expect(
      page
        .getByRole("button", { name: "Start over with a fresh invitation" })
        .query(),
    ).toBeNull();
  });

  test("post-create: a config failure shows its message and starts over", async () => {
    expectConsole(
      "error",
      "Error: standardization output name contradicts the terms",
    );
    await createSealedInvitation();
    lifecycleCall(0).onError({
      category: "config",
      error: new Error("standardization output name contradicts the terms"),
    });

    // The prepare-time fault names only local config, so the actionable
    // message is shown, and the recovery is the start-over path (a retry
    // would fail identically). Nothing will ever serve the link, so the copy
    // artifacts and the listening callout leave with the failure.
    await expect
      .element(page.getByText("Could not prepare the exchange"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("standardization output name contradicts the terms"),
      )
      .toBeInTheDocument();
    expect(page.getByText("Share this invitation").query()).toBeNull();
    expect(page.getByText("Keep this tab open.").query()).toBeNull();
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
    await page
      .getByRole("button", { name: "Start over with a fresh invitation" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
  });

  test("post-create: an expired invitation names itself, not the partner", async () => {
    expectConsole(
      "error",
      "Error: shared secret expired at 2026-07-08T19:32:00.000Z; obtain a new invitation",
    );
    await createSealedInvitation();
    lifecycleCall(0).onStage("waiting for peer");
    // The marked expiry error the handshake's guards raise (the mark flags its
    // message as locally-composed recovery guidance, safe to show).
    lifecycleCall(0).onError({
      category: "security",
      error: markStatesItsOwnNextStep(
        new Error(
          "shared secret expired at 2026-07-08T19:32:00.000Z; obtain a new invitation",
        ),
      ),
    });

    await expect
      .element(page.getByText("This invitation can no longer be used"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("expired at 2026-07-08T19:32:00.000Z", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
    await expect
      .element(
        page.getByRole("button", {
          name: "Start over with a fresh invitation",
        }),
      )
      .toBeInTheDocument();
  });

  test("post-create: an exchange failure past expiry swaps retry for start-over", async () => {
    expectConsole("error", "Error: transport");
    await createSealedInvitation();
    lifecycleCall(0).onStage("waiting for peer");

    // Jump past the invitation's 1-hour lifetime (Date only: timers stay real
    // so React scheduling and vi.waitFor's polling keep working), then land a
    // failure that would otherwise be retryable.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 2 * 3600 * 1000);
      lifecycleCall(0).onError({
        category: "exchange",
        error: new Error("transport"),
      });

      await vi.waitFor(() => {
        expect(
          Array.from(document.querySelectorAll("button")).some(
            (button) =>
              button.textContent === "Start over with a fresh invitation",
          ),
        ).toBe(true);
      });
      expect(
        Array.from(document.querySelectorAll("button")).some(
          (button) => button.textContent === "Try again",
        ),
      ).toBe(false);
      // The lapsed link is no longer advertised either.
      expect(
        Array.from(document.querySelectorAll("h2")).some(
          (heading) => heading.textContent === "Share this invitation",
        ),
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test("post-create: a security failure forces a fresh invitation, inputs intact", async () => {
    expectConsole("error", "Error: kex failed");
    await createSealedInvitation();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onError({
      category: "security",
      error: new Error("kex failed"),
    });

    // The copy artifacts leave the screen -- a link that failed
    // authentication must not keep being advertised -- and the alert forbids
    // a retry.
    await expect
      .element(page.getByText("Could not verify your partner"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Do not retry", { exact: false }))
      .toBeInTheDocument();
    expect(page.getByText("Share this invitation").query()).toBeNull();
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();

    // Start over lifts the seal with every input intact: back on Review &
    // create, the spine rail returns and the authored terms still mint.
    await page
      .getByRole("button", { name: "Start over with a fresh invitation" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
    expect(
      document.querySelector('nav[aria-label="Exchange setup"]'),
    ).not.toBeNull();
    await expect
      .element(page.getByText("Ready to create the invitation."))
      .toBeInTheDocument();
    expect(page.getByText("Terms finalized").query()).toBeNull();
  });

  test("choosing SFTP routes Create to the save surface without listening", async () => {
    await reachReviewCreate();

    // Choosing the SFTP transport reflects in the ledger's How it runs row and
    // the answers table before Create.
    await chooseSftpSaveFile();
    const ledger = document.querySelector(
      'aside[aria-label="This exchange"]',
    ) as Element;
    expect(ledger.textContent).toContain("SFTP");

    // Create seals the terms and routes to the save surface, and the browser
    // NEVER started a run for a command-line transport.
    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Save your exchange file");
    expect(lifecycleCalls).toHaveLength(0);
    // The save-flow top bar shows the four-step timeline with Save file
    // current.
    const rail = document.querySelector('nav[aria-label="Exchange progress"]');
    expect(
      (rail as Element).querySelector(
        '[aria-current="step"] .mantine-Stepper-stepLabel',
      )?.textContent,
    ).toBe("Save file");
    expect(rail?.textContent).toContain("You both run it");
    // The capability statement is explicit on the surface and in the ledger.
    await expect
      .element(
        page.getByText(
          "This file runs the SFTP exchange in the Alcove command-line tool",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(page.getByText(FILES_KEPT, { exact: false }).query()).toBeNull();
    expect(ledger.textContent).toContain(
      'The fields you match on are encrypted before they leave your machine. Your partner gets only what is listed under "You will send", and only for records you both hold.',
    );
  });

  test("an address pasted on the SFTP step or the save page never shows its password", async () => {
    await reachReviewCreate();
    await page.getByLabelText("Over SFTP, in this browser").click();
    const host = page.getByLabelText("SFTP server address");
    await userEvent.fill(host, "sftp.example.org");
    pasteText(host.element(), "ana:hunter2@sftp.example.org");
    await expect.element(host).toHaveValue("");
    await expect.element(page.getByText(UNREADABLE_HOST_PASTE)).toBeVisible();
    expect(shownAndHeldText()).not.toContain("hunter2");
    await userEvent.fill(host, "s");
    await expect
      .element(page.getByText(UNREADABLE_HOST_PASTE))
      .not.toBeInTheDocument();
    await userEvent.clear(host);

    await chooseSftpSaveFile();
    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Save your exchange file");
    pasteText(host.element(), "ana:hunter2@sftp.example.org");
    await expect.element(page.getByText(UNREADABLE_HOST_PASTE)).toBeVisible();
    await expect.element(host).toHaveValue("");
    expect(shownAndHeldText()).not.toContain("hunter2");

    pasteText(host.element(), "sftp://ana:hunter2@sftp.example.org:2222/drop");
    await expect.element(host).toHaveValue("sftp.example.org");
    await expect.element(page.getByLabelText("Port")).toHaveValue("2222");
    await expect
      .element(page.getByLabelText("Folder", { exact: true }))
      .toHaveValue("/drop");
    await expect.element(page.getByLabelText("Username")).toHaveValue("ana");
    expect(shownAndHeldText()).not.toContain("hunter2");
  });

  test("saving an SFTP exchange downloads a credential-free file and populates the code", async () => {
    const downloads = captureDownloads();
    try {
      await reachReviewCreate();
      await chooseSftpSaveFile();
      await page.getByRole("button", { name: "Create invitation" }).click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Save your exchange file");

      // Nothing was typed on the SFTP step, so the username is left to add too.
      await expect
        .element(
          page.getByText(
            "What is left to add to the file is your SFTP username and your " +
              "key or password",
            { exact: false },
          ),
        )
        .toBeInTheDocument();
      for (const label of ["Port", "Username", "Server fingerprint"])
        await expect.element(page.getByLabelText(label)).toHaveValue("");

      // Save is gated on the required host until it is filled.
      const save = page.getByRole("button", { name: "Save exchange file" });
      await expect.element(save).toBeDisabled();
      await userEvent.fill(
        page.getByLabelText("SFTP server address"),
        "sftp.riverbend.example.gov",
      );
      await userEvent.fill(
        page.getByLabelText("Folder", { exact: true }),
        "/exchanges/alcove",
      );
      await expect.element(save).toBeEnabled();
      await save.click();

      // The file card and the invitation copy row appear together.
      await expect
        .element(page.getByText("Your browser is saving this file"))
        .toBeInTheDocument();
      const fileName = document.querySelector(
        `.${styles.fileName}`,
      )?.textContent;
      expect(fileName).toMatch(/^alcove-exchange-\d{4}-\d{2}-\d{2}\.yaml$/);
      await expect
        .element(page.getByRole("button", { name: "Copy invitation as text" }))
        .toBeInTheDocument();
      // The run command names the just-minted file with --config-file (the
      // default `./alcove.yaml` would not match it) and includes the
      // --invitation flag.
      await expect
        .element(
          page.getByText(
            `alcove exchange your-data.csv ./ --config-file ${fileName} ` +
              '--invitation "@invitation.txt"',
          ),
        )
        .toBeInTheDocument();

      // What the page says of an SFTP file is still said once it is saved.
      for (const said of [
        "The linkage terms inside the exchange file are identical to a browser exchange - only the transport differs.",
        "What is left to add to the file is your SFTP username and your key or password",
        "This file runs the SFTP exchange in the Alcove command-line tool, not in this browser.",
        "the tool exchanges protocol messages through /exchanges/alcove and writes the same three result files you would download here.",
      ])
        await expect
          .element(page.getByText(said, { exact: false }))
          .toBeVisible();

      // The downloaded YAML names the SFTP host and path and contains no
      // credential material -- the file locates the rendezvous, never
      // authenticates to it.
      await vi.waitFor(() => {
        const download = downloads.captured.find((entry) =>
          entry.fileName.endsWith(".yaml"),
        );
        expect(download?.text.length).toBeGreaterThan(0);
      });
      const yaml = downloads.captured.find((entry) =>
        entry.fileName.endsWith(".yaml"),
      )?.text as string;
      expect(yaml).toContain("channel: sftp");
      expect(yaml).toContain("sftp.riverbend.example.gov");
      expect(yaml).toContain("/exchanges/alcove");
      expect(yaml).toContain("username: REPLACE_WITH_SSH_USERNAME");
      expect(yaml).not.toMatch(/port:|host_key_fingerprint/);
      expect(yaml).not.toMatch(/password/i);
      expect(yaml).not.toMatch(/private_key/i);
      expect(yaml).not.toMatch(/authentication/i);

      // The minted code re-parses through decodeInvitation with the SAME sftp
      // endpoint the file names -- the code and the config point at one
      // rendezvous. The full code lives behind the reveal, not in the row's
      // preview.
      await page.getByRole("button", { name: "Show full invitation" }).click();
      const encoded = (
        document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement
      ).value;
      const token = await decodeInvitation(encoded);
      expect(token.connectionEndpoint).toEqual({
        channel: "sftp",
        host: "sftp.riverbend.example.gov",
        path: "/exchanges/alcove",
      });

      // Back on Review & create the terms take changes again, and the step
      // says what one does to the invitation saved from them.
      await page
        .getByRole("button", { name: /Back to Review & create/ })
        .click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Review & create");
      expect(page.getByText("Terms finalized").query()).toBeNull();
      await expect
        .element(page.getByText(SAVED_INVITATION_KEPT))
        .toBeInTheDocument();

      // Looking alone keeps the saved file.
      await page.getByRole("button", { name: /^Your file/ }).click();
      await page.getByRole("button", { name: "Continue to matching" }).click();
      await page.getByRole("button", { name: "Continue to review" }).click();
      await expect
        .element(page.getByText(SAVED_INVITATION_KEPT))
        .toBeInTheDocument();

      // Another way of running is taken, and the saved invitation goes with it.
      const sharedFolder = page.getByRole("radio", {
        name: "Over a shared folder, run by the command-line tool",
      });
      await sharedFolder.click();
      await expect.element(sharedFolder).toBeChecked();
      await expect
        .element(
          page.getByRole("status").filter({
            hasText: SAVED_INVITATION_REPLACED,
          }),
        )
        .toBeInTheDocument();
      await page.getByRole("button", { name: "Create invitation" }).click();
      expect(
        page.getByText("Your browser is saving this file").query(),
      ).toBeNull();
      await userEvent.fill(
        page.getByLabelText("Shared folder"),
        "/exchanges/shared",
      );
      await save.click();
      await vi.waitFor(() => {
        const files = downloads.captured.filter((entry) =>
          entry.fileName.endsWith(".yaml"),
        );
        expect(files).toHaveLength(2);
        expect(files[1].text).toContain("channel: filedrop");
        expect(files[1].text).toContain("/exchanges/shared");
      });
    } finally {
      downloads.restore();
    }
  });

  test.each([
    ["on the review step", false, SAVED_INVITATION_REPLACED],
    ["on the save step", true, SAVED_LATE_REPLACED],
  ])(
    "a file saved after its terms were changed is said to be replaced, %s",
    async (_where, createAgain, words) => {
      const downloads = captureDownloads();
      let endHold = (): void => undefined;
      try {
        await reachReviewCreate();
        await page
          .getByLabelText("Over a shared folder, run by the command-line tool")
          .click();
        const create = page.getByRole("button", { name: "Create invitation" });
        await create.click();
        await userEvent.fill(
          page.getByLabelText("Shared folder"),
          "/exchanges/alcove",
        );
        mintHarness.hold = new Promise((resolve) => {
          endHold = resolve;
        });
        await page.getByRole("button", { name: "Save exchange file" }).click();
        await page
          .getByRole("button", { name: /Back to Review & create/ })
          .click();
        await chooseSftpSaveFile();
        if (createAgain) {
          await create.click();
          await expect
            .element(page.getByLabelText("SFTP server address"))
            .toBeInTheDocument();
        }
        expect(page.getByText(words).query()).toBeNull();

        endHold();
        await expect
          .element(page.getByRole("status").filter({ hasText: words }))
          .toBeInTheDocument();
        expect(downloads.captured).toHaveLength(1);
        expect(
          page.getByText("Your browser is saving this file").query(),
        ).toBeNull();
      } finally {
        endHold();
        downloads.restore();
      }
    },
  );

  test("a shared-directory exchange saves end to end", async () => {
    const downloads = captureDownloads();
    try {
      await reachReviewCreate();
      await page
        .getByLabelText("Over a shared folder, run by the command-line tool")
        .click();
      await page.getByRole("button", { name: "Create invitation" }).click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Save your exchange file");
      expect(lifecycleCalls).toHaveLength(0);
      await expectSharedFolderPartnerNote();

      // The filedrop field requires an absolute path.
      const save = page.getByRole("button", { name: "Save exchange file" });
      await userEvent.fill(
        page.getByLabelText("Shared folder"),
        "/exchanges/alcove",
      );
      await expect.element(save).toBeEnabled();
      const status = listenForStatus();
      await save.click();

      await expect
        .element(page.getByText("Your browser is saving this file"))
        .toBeInTheDocument();
      await expect
        .poll(() => status.heard().join("\n"))
        .toMatch(
          /Your browser is saving alcove-exchange-.+\.yaml\. The invitation for your partner and the command to run are below\./,
        );
      status.stop();
      await vi.waitFor(() => {
        const download = downloads.captured.find((entry) =>
          entry.fileName.endsWith(".yaml"),
        );
        expect(download?.text.length).toBeGreaterThan(0);
      });
      const yaml = downloads.captured.find((entry) =>
        entry.fileName.endsWith(".yaml"),
      )?.text as string;
      expect(yaml).toContain("channel: filedrop");
      expect(yaml).toContain("/exchanges/alcove");
      expect(yaml).not.toMatch(/password/i);
      expect(yaml).not.toMatch(/authentication/i);

      await page.getByRole("button", { name: "Show full invitation" }).click();
      const encoded = (
        document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement
      ).value;
      const token = await decodeInvitation(encoded);
      expect(token.connectionEndpoint?.channel).toBe("filedrop");
    } finally {
      downloads.restore();
    }
  });

  // The partner accept kit is a console affordance: it stands where the console
  // mints an invitation for a partner who accepts from the command line. The
  // hosted build mints no such invitation -- a WebRTC partner accepts in their
  // browser, and a CLI transport here saves an exchange file instead -- so
  // neither hosted surface offers it.
  const ACCEPT_KIT_BUTTON = "Download instructions for your partner";

  test("the hosted WebRTC share screen offers no partner accept kit", async () => {
    await createSealedInvitation();
    await expect
      .element(page.getByRole("heading", { name: "Share this invitation" }))
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: ACCEPT_KIT_BUTTON }).query()).toBe(
      null,
    );
  });

  test("the hosted save surface offers no partner accept kit", async () => {
    await reachReviewCreate();
    await chooseSftpSaveFile();
    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Save your exchange file");
    expect(page.getByRole("button", { name: ACCEPT_KIT_BUTTON }).query()).toBe(
      null,
    );
  });

  test("re-saving after an edit re-mints the code and file atomically", async () => {
    const downloads = captureDownloads();
    try {
      await reachReviewCreate();
      await chooseSftpSaveFile();
      await page.getByRole("button", { name: "Create invitation" }).click();
      await userEvent.fill(
        page.getByLabelText("SFTP server address"),
        "first.example.gov",
      );
      await page.getByRole("button", { name: "Save exchange file" }).click();
      await expect
        .element(page.getByText("Your browser is saving this file"))
        .toBeInTheDocument();
      await page.getByRole("button", { name: "Show full invitation" }).click();
      const codeValue = () =>
        document.querySelector<HTMLTextAreaElement>(`.${styles.revealArea}`)
          ?.value;
      const firstCode = codeValue();
      expect(firstCode?.length).toBeGreaterThan(0);
      await page
        .getByRole("button", { name: "Change SFTP connection" })
        .click();
      await expect
        .element(page.getByLabelText("SFTP server address"))
        .toHaveValue("first.example.gov");

      // Edit the host and save again: the code re-mints, so the old code is
      // gone -- the code and file update together.
      await userEvent.fill(
        page.getByLabelText("SFTP server address"),
        "second.example.gov",
      );
      await page.getByRole("button", { name: "Save exchange file" }).click();
      await vi.waitFor(() => {
        expect(codeValue()).not.toBe(firstCode);
      });
      const secondCode = codeValue() as string;
      const token = await decodeInvitation(secondCode);
      expect(
        (token.connectionEndpoint as { host?: string } | undefined)?.host,
      ).toBe("second.example.gov");
    } finally {
      downloads.restore();
    }
  });
});

describe("exchange screen at a narrow viewport", () => {
  // Mount already narrow so the layout hook renders the small-viewport IA from
  // the first paint, read the sample file so the ledger fills and the Customize
  // surfaces become reachable, then walk to Matching & sharing (spine step 2).
  /**
   * Scroll a control into view and click it once it is hittable.
   *
   * The spine's sticky step nav can overlay a row that is present, matched, and
   * visible, so a click at the row's centre lands on the nav instead and fails
   * silently -- showing up later as an unrelated timeout. Mantine's Collapse
   * animation compounds this by moving the row while it expands, so this polls
   * the actual hit test instead of sleeping.
   */
  async function clickWhenHittable(locator: {
    element: () => Element;
    click: () => Promise<void>;
  }): Promise<void> {
    const element = () => locator.element() as HTMLElement;
    element().scrollIntoView({ block: "center" });
    await expect
      .poll(
        () => {
          const rect = element().getBoundingClientRect();
          const atCentre = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
          return element().contains(atCentre)
            ? "the control"
            : `<${atCentre?.tagName.toLowerCase() ?? "none"}>`;
        },
        { message: "what a click at the control's centre would hit" },
      )
      .toBe("the control");
    await locator.click();
  }

  async function reachMatchingSharingNarrow() {
    await page.viewport(400, 800);
    app.render(createElement(InviterScreen));
    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      SAMPLE_CSV,
    );
    await expect
      .element(page.getByText("clients.csv", { exact: true }))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching & sharing");
  }

  test("Your file says where the Customize list is on this screen", async () => {
    await page.viewport(400, 800);
    app.render(createElement(InviterScreen));
    await userEvent.upload(page.getByLabelText("Your data file"), SAMPLE_CSV);
    const defaults = page.getByText(/^To change the data cleaning steps/);
    await expect
      .element(defaults)
      .toMatchTextContent("open Customize at the top of this page");
    await expect
      .element(page.getByRole("button", { name: "Customize" }))
      .toBeVisible();

    await page.viewport(1280, 800);
    await expect
      .element(defaults)
      .toMatchTextContent("use the Customize list in the This exchange panel");
  });

  test("the spine compresses to a step strip naming the current position", async () => {
    await reachMatchingSharingNarrow();

    // The setup nav no longer renders the full Mantine Stepper (no step-label
    // nodes, the selector the wide-layout tests read); it has the one-line
    // step strip naming step 2 of the three-step spine.
    const nav = document.querySelector('nav[aria-label="Exchange setup"]');
    expect(nav).not.toBeNull();
    expect(
      (nav as Element).querySelectorAll(".mantine-Stepper-stepLabel"),
    ).toHaveLength(0);
    expect((nav as Element).textContent).toContain(
      "Step 2 of 3 - Matching & sharing",
    );

    // The strip alone names the step: no "2/3" beside the sentence, and no
    // "Step 2 of 3" shown above the heading, as there is where the strip is not.
    expect((nav as Element).textContent).not.toContain("2/3");
    const eyebrow = page.getByText("Step 2 of 3", { exact: true });
    await expect.element(eyebrow).not.toBeVisible();
    await page.viewport(1280, 800);
    await expect.element(eyebrow).toBeVisible();

    // "Customize" in the same style stays at phone width.
    await page.viewport(400, 800);
    await page.getByRole("button", { name: "Customize" }).click();
    await page.getByRole("button", { name: /Matching keys/ }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching keys");
    await expect
      .element(
        page
          .getByText("Customize", { exact: true })
          .and(page.getByRole("paragraph")),
      )
      .toBeVisible();
    expect(nav?.textContent).toContain("Step 2 of 3 - Matching & sharing");
  });

  test("the Customize tabs fold behind a disclosure keeping each fact value", async () => {
    await reachMatchingSharingNarrow();

    // The optional surfaces are behind a collapsed "Customize" disclosure, not
    // the standing ledger group.
    const customizeToggle = page.getByRole("button", { name: "Customize" });
    await expect.element(customizeToggle).toBeInTheDocument();
    await expect
      .element(customizeToggle)
      .toHaveAttribute("aria-expanded", "false");

    // The group note and each surface's right-aligned fact are inside it.
    await customizeToggle.click();
    await expect
      .element(customizeToggle)
      .toHaveAttribute("aria-expanded", "true");
    await expect
      .element(page.getByText("Filled in from your file."))
      .toBeInTheDocument();
    const cleaningRow = page.getByRole("button", { name: /Cleaning/ });
    await expect.element(cleaningRow).toBeInTheDocument();
    expect((cleaningRow.element() as HTMLElement).textContent).toMatch(
      /Cleaning.*field/,
    );
    const keysRow = page.getByRole("button", { name: /Matching keys/ });
    expect((keysRow.element() as HTMLElement).textContent).toMatch(
      /Matching keys.*key/,
    );

    // Opening the disclosure reaches each tab: the matching-keys editor opens
    // its work column. clickWhenHittable guards the click against Mantine's
    // Collapse animation, which can still be moving the row when it fires.
    await clickWhenHittable(keysRow);
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching keys");
  });

  test("the share bar is the first interactive element and collapses", async () => {
    await reachMatchingSharingNarrow();

    // The first focusable control on the page is the share bar's toggle: it
    // sits ahead of every work-column control in DOM order, so tabbing from the
    // document start reaches it first. "Interactive" means tab-reachable
    // (tabIndex >= 0), enabled, and laid out -- excluding, e.g., the hidden
    // tabindex="-1" measurement textarea Mantine's autosize input parks on
    // document.body.
    const focusable = Array.from(
      document.querySelectorAll<HTMLElement>(
        "button, a[href], input, select, textarea, [tabindex]",
      ),
    ).filter(
      (element) =>
        element.tabIndex >= 0 &&
        !element.matches(":disabled") &&
        element.offsetParent !== null,
    );
    const shareToggle = page.getByRole("button", {
      name: "What you will share",
    });
    await expect.element(shareToggle).toBeInTheDocument();
    // It is the very first focusable control in the document -- nothing
    // interactive precedes the trust surface at any viewport.
    expect(focusable[0]).toBe(shareToggle.element() as HTMLElement);
    // And it precedes the first work-column control in DOM order.
    const firstWorkControl = document.querySelector<HTMLElement>(
      `main.${styles.work} button, main.${styles.work} select, main.${styles.work} input`,
    );
    expect(firstWorkControl).not.toBeNull();
    expect(
      focusable.indexOf(shareToggle.element() as HTMLElement),
    ).toBeLessThan(focusable.indexOf(firstWorkControl as HTMLElement));

    // Present but collapsed: one tap reveals the condensed subset.
    await expect.element(shareToggle).toHaveAttribute("aria-expanded", "false");
    await shareToggle.click();
    await expect.element(shareToggle).toHaveAttribute("aria-expanded", "true");

    // The share bar shows the condensed three-row subset, not the ledger's full
    // seven rows.
    const shareBar = document.querySelector(`.${styles.shareBar}`) as Element;
    const rows = Array.from(
      shareBar.querySelectorAll(`.${styles.ledgerRow}`),
    ).map(
      (row) => row.querySelector("dt")?.childNodes[0].childNodes[0].textContent,
    );
    expect(rows).toEqual(["You will send", "Matched on", "Expires"]);

    // Collapsing again reports the closed state.
    await shareToggle.click();
    await expect.element(shareToggle).toHaveAttribute("aria-expanded", "false");
  });

  test("Help is reached by Tab from the share bar, ahead of the work column", async () => {
    await reachMatchingSharingNarrow();

    const help = page.getByRole("link", { name: "Help (opens in a new tab)" });
    await expect.element(help).toHaveAttribute("href", INSTRUCTIONS_HOME_URL);
    await expect.element(help).toHaveAttribute("target", "_blank");
    expect(
      document.querySelector('nav[aria-label="Exchange setup"] a[href]'),
    ).toBeNull();

    const shareToggle = page
      .getByRole("button", { name: "What you will share" })
      .element() as HTMLElement;
    shareToggle.focus();
    await tabTo(help.element());

    const firstWorkControl = document.querySelector<HTMLElement>(
      `main.${styles.work} button, main.${styles.work} select, main.${styles.work} input`,
    );
    expect(firstWorkControl).not.toBeNull();
    expect(
      help.element().compareDocumentPosition(firstWorkControl as HTMLElement) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("the narrow layout holds without horizontal overflow", async () => {
    await reachMatchingSharingNarrow();

    // Expanding both disclosures must not push the document past the viewport.
    await page.getByRole("button", { name: "What you will share" }).click();
    await page.getByRole("button", { name: "Customize" }).click();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(400);
  });

  test("a live breakpoint crossing preserves the work column's state", async () => {
    // Mounted wide (the project's default viewport) and sealed, with
    // component-local state armed in the work column: the reveal toggle's
    // open textarea, whose state lives inside the copy row, not the screen.
    await createSealedInvitation();
    const reveal = page.getByRole("button", { name: "Show full message" });
    await reveal.click();
    await expect.element(reveal).toHaveAttribute("aria-expanded", "true");
    const revealArea = document.querySelector(
      `.${styles.revealArea}`,
    ) as HTMLTextAreaElement;
    expect(revealArea).not.toBeNull();
    const deepLink = revealArea.value;

    // Crossing to narrow reorders the regions as a keyed move, not a
    // remount: the reveal stays open, on the very same DOM node, while the
    // ledger folds to the share bar.
    await page.viewport(400, 800);
    await expect
      .element(page.getByRole("button", { name: "What you will share" }))
      .toBeInTheDocument();
    await expect.element(reveal).toHaveAttribute("aria-expanded", "true");
    expect(document.querySelector(`.${styles.revealArea}`)).toBe(revealArea);
    expect(revealArea.value).toBe(deepLink);

    // And back out to wide: the full ledger aside returns, the reveal still
    // open on the same node.
    await page.viewport(1280, 800);
    await expect
      .element(page.getByRole("heading", { name: "This exchange" }))
      .toBeInTheDocument();
    await expect.element(reveal).toHaveAttribute("aria-expanded", "true");
    expect(document.querySelector(`.${styles.revealArea}`)).toBe(revealArea);
  });
});

describe("a hosted SFTP invite run in this tab", () => {
  const RELAY_URL = "wss://sftp-relay.riverbend.example.gov/sftp";
  const PASSWORD = "first-typed-password";
  const RETYPED = "second-typed-password";

  afterEach(() => {
    writeSftpRelaySetting(undefined);
    sftpRunHarness.probedWith.length = 0;
    sftpRunHarness.openedWith.length = 0;
  });

  /** Run a captured run's acquire up to its open and return what the open was
   * given. The first run on an invitation checks the server's key, which the
   * screen asks about and this trusts; a later one uses the key kept in the
   * page, with no check and no question. */
  async function acquireUpToTheOpen(
    index: number,
    { confirm = index === 0 }: { confirm?: boolean } = {},
  ) {
    const opened = sftpRunHarness.openedWith.length;
    const probed = sftpRunHarness.probedWith.length;
    const acquired = lifecycleCall(index)
      .acquire({
        signal: new AbortController().signal,
        onCloseOutcome: () => {},
        onStage: () => {},
        onPsiProgress: () => {},
        onStages: () => {},
        onRunNotice: () => {},
        onExchangePath: () => {},
        onPartnerReached: () => {},
      })
      .catch((error: unknown) => error);
    if (confirm)
      await page
        .getByRole("button", { name: "Trust this fingerprint" })
        .click();
    expect(await acquired).toEqual(new Error("the test stops at the open"));
    expect(sftpRunHarness.probedWith).toHaveLength(probed + (confirm ? 1 : 0));
    expect(page.getByRole("dialog").query()).toBeNull();
    expect(sftpRunHarness.openedWith).toHaveLength(opened + 1);
    expect(sftpRunHarness.openedWith[opened]).toMatchObject({
      connection: {
        server: { hostKeyFingerprint: PRESENTED_KEY.fingerprint },
      },
    });
    return sftpRunHarness.openedWith[opened];
  }

  /** Set this browser's SFTP relay, fill the connection and the password,
   * create the invitation, and return the run it starts. */
  async function createHostedSftpInvitation() {
    await reachReviewCreate();
    await page.getByLabelText("Over SFTP, in this browser").click();
    const create = page.getByRole("button", { name: "Create invitation" });
    await expect.element(create).toBeDisabled();
    await expect
      .element(
        page
          .getByText("Set the SFTP relay above to create the invitation.")
          .last(),
      )
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Set SFTP relay" }).click();
    await userEvent.fill(page.getByLabelText("SFTP relay url"), RELAY_URL);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await userEvent.fill(
      page.getByLabelText("SFTP server address"),
      "sftp.riverbend.example.gov",
    );
    await userEvent.fill(
      page.getByLabelText("Folder", { exact: true }),
      "/exchanges/alcove",
    );
    await userEvent.fill(page.getByLabelText("Username"), "ana");
    await expect.element(create).toBeDisabled();
    await expect
      .element(
        page
          .getByText("Enter the password above to create the invitation.")
          .last(),
      )
      .toBeInTheDocument();
    await userEvent.fill(
      page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
      PASSWORD,
    );
    await create.click();

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    return lifecycleCall(0);
  }

  /** Every string this origin keeps in storage, with the page's URL. */
  function storedAndAddressed(): string {
    const stored = [localStorage, sessionStorage].flatMap((storage) =>
      Array.from({ length: storage.length }, (_, index) => {
        const key = storage.key(index) ?? "";
        return `${key}=${storage.getItem(key) ?? ""}`;
      }),
    );
    return [...stored, location.href].join("\n");
  }

  test("names the party's relay in the invitation, runs here, and takes a refused password again on the same invitation", async () => {
    expectConsole(
      "error",
      /^BrowserSshPasswordRefusedError: The SFTP server refused the password/,
    );
    const first = await createHostedSftpInvitation();

    await page.getByRole("button", { name: "Show full invitation" }).click();
    const encoded = (
      document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement
    ).value;
    const token = await decodeInvitation(encoded);
    expect(token.version).toBe("2");
    expect(token.connectionEndpoint).toEqual({
      channel: "sftp",
      host: "sftp.riverbend.example.gov",
      path: "/exchanges/alcove",
      relayUrl: RELAY_URL,
    });
    expect(encoded).not.toContain(PASSWORD);
    expect(storedAndAddressed()).not.toContain(PASSWORD);

    // The run signs in by the typed password alone, through the party's own
    // relay, with the key the operator trusted pinned, and waits for the
    // partner no longer than the file-sync peer wait.
    const opened = await acquireUpToTheOpen(0);
    expect(sftpRunHarness.probedWith).toEqual([
      { relayUrl: RELAY_URL, password: PASSWORD },
    ]);
    expect(opened).toMatchObject({
      relayUrl: RELAY_URL,
      password: PASSWORD,
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.riverbend.example.gov",
          path: "/exchanges/alcove",
          username: "ana",
          hostKeyFingerprint: PRESENTED_KEY.fingerprint,
        },
      },
    });
    expect(opened).not.toHaveProperty("key");
    // The peer wait is the run's one option: no side name, retained or swept
    // files, or direct writes, which the web app binds no remedy for.
    const { options } = opened.connection as {
      options: { peerTimeoutMs: number };
    };
    expect(Object.keys(options)).toEqual(["peerTimeoutMs"]);
    expect(options.peerTimeoutMs).toBeGreaterThan(0);
    expect(options.peerTimeoutMs).toBeLessThanOrEqual(DEFAULT_PEER_TIMEOUT_MS);

    first.onError({
      category: "exchange",
      error: new BrowserSshPasswordRefusedError("ana"),
    });
    await expect
      .element(page.getByText(SFTP_SIGN_IN_REFUSED_TITLE))
      .toBeInTheDocument();
    const retype = (await failureArea()).getByLabelText(SFTP_PASSWORD_LABEL, {
      exact: true,
    });
    await expect.element(retype).toHaveValue("");
    await userEvent.fill(retype, RETYPED);
    // The kept key lives in this page's memory, so it lasts only while Try
    // again leaves the page loaded: a marker on the window outlives the retry.
    const marker = {};
    (window as unknown as { tryAgainMarker?: object }).tryAgainMarker = marker;
    await page.getByRole("button", { name: "Try again" }).click();

    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    expect(lifecycleCall(1).sharedSecret).toBe(first.sharedSecret);
    expect(await acquireUpToTheOpen(1)).toMatchObject({ password: RETYPED });
    expect(
      (window as unknown as { tryAgainMarker?: object }).tryAgainMarker,
    ).toBe(marker);
    delete (window as unknown as { tryAgainMarker?: object }).tryAgainMarker;
    expect(storedAndAddressed()).not.toContain(RETYPED);
    expect(storedAndAddressed()).not.toContain(PRESENTED_KEY.fingerprint);
  });

  /** Raise `fail` and wait for the alert's `action`, returning every value
   * the alert's password field held from its first render on. A mutation
   * record keeps the attribute value it replaced, so a value an effect cleared
   * after the first render is among them whenever the effect ran. */
  async function retryPasswordsThrough(fail: () => void, action: string) {
    const records: Array<MutationRecord> = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ["value"],
    });
    fail();
    await expect
      .element(page.getByRole("button", { name: action }))
      .toBeInTheDocument();
    records.push(...observer.takeRecords());
    observer.disconnect();
    const field = (await failureArea())
      .getByLabelText(SFTP_PASSWORD_LABEL, { exact: true })
      .element() as HTMLInputElement;
    return [
      field.getAttribute("value"),
      field.value,
      ...records
        .filter((record) => record.target === field)
        .map((record) => record.oldValue),
    ];
  }

  // The password is dropped when a run ends, so a retry after any failure
  // takes it again, and its action waits until it is typed.
  const noShowCause = {
    kind: "partner-never-arrived",
    channel: "sftp",
    waitedMs: DEFAULT_PEER_TIMEOUT_MS,
  } as const;
  const retryableFailures = [
    {
      name: "a declined host key",
      error: () => new BrowserHostKeyFirstUseRefusedError(),
      console: /^UsageError: This run did not sign in to the SFTP server\.$/,
      action: "Try again",
    },
    {
      name: "a partner that never arrived",
      error: () =>
        markFailureCause(
          new Error(failureCauseSentence(noShowCause)),
          noShowCause,
        ),
      console: /^Error: Your partner did not /,
      action: "Keep waiting",
    },
    {
      name: "a dropped session",
      error: () => new Error("The SFTP session closed."),
      console: /^Error: The SFTP session closed\.$/,
      action: "Try again",
    },
    {
      name: "a refused password",
      error: () => new BrowserSshPasswordRefusedError("ana"),
      console: /^BrowserSshPasswordRefusedError: /,
      action: "Try again",
    },
  ] as const;

  for (const { name, error, console: logged, action } of retryableFailures)
    test(`after ${name}, ${action} takes the password again and runs with it`, async () => {
      expectConsole("error", logged);
      const first = await createHostedSftpInvitation();
      expect(await acquireUpToTheOpen(0)).toMatchObject({ password: PASSWORD });

      // From the first render that shows the failure, the field is empty, so
      // no press of the retry can carry the earlier password.
      const held = await retryPasswordsThrough(
        () => first.onError({ category: "exchange", error: error() }),
        action,
      );
      expect(held.filter((value) => value !== null && value !== "")).toEqual(
        [],
      );
      const password = (await failureArea()).getByLabelText(
        SFTP_PASSWORD_LABEL,
        { exact: true },
      );
      const retry = page.getByRole("button", { name: action });
      const missing = sftpSignInError(emptySftpSignIn("password")) ?? "";
      await retry.click();
      await expect.element(page.getByText(missing)).toBeVisible();
      expect(lifecycleCalls).toHaveLength(1);
      await userEvent.fill(password, RETYPED);
      expect(page.getByText(missing).query()).toBeNull();
      await retry.click();

      await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
      expect(lifecycleCall(1).sharedSecret).toBe(first.sharedSecret);
      expect(await acquireUpToTheOpen(1)).toMatchObject({ password: RETYPED });
    });

  const heldSignIns = () =>
    JSON.stringify([...sftpSignInHarness.held.values()]);

  test("a password typed for SFTP lasts a switch back and forth, and is dropped once an invitation is created that runs over WebRTC", async () => {
    await reachReviewCreate();
    await page.getByLabelText("Over SFTP, in this browser").click();
    const password = page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true });
    await userEvent.fill(password, PASSWORD);
    await page.getByLabelText("Live, in this browser").click();
    await expect.element(password).not.toBeInTheDocument();
    await page.getByLabelText("Over SFTP, in this browser").click();
    await expect.element(password).toHaveValue(PASSWORD);
    await page.getByLabelText("Live, in this browser").click();
    expect(heldSignIns()).toContain(PASSWORD);

    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
    expect(heldSignIns()).not.toContain(PASSWORD);
  });

  test("a password typed for a run here is dropped once a file is saved for the command-line tool", async () => {
    await reachReviewCreate();
    await page.getByLabelText("Over SFTP, in this browser").click();
    await userEvent.fill(
      page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
      PASSWORD,
    );
    await chooseSftpSaveFile();
    await page.getByRole("button", { name: "Create invitation" }).click();
    await userEvent.fill(
      page.getByLabelText("SFTP server address"),
      "sftp.riverbend.example.gov",
    );
    await userEvent.fill(
      page.getByLabelText("Folder", { exact: true }),
      "/exchanges/alcove",
    );
    expect(heldSignIns()).toContain(PASSWORD);

    await page.getByRole("button", { name: "Save exchange file" }).click();
    await expect
      .element(page.getByText("Your browser is saving this file"))
      .toBeInTheDocument();
    expect(heldSignIns()).not.toContain(PASSWORD);
  });

  /** Keep an SFTP invitation, then load the page anew, which offers it back. */
  async function reopenToTheOffer() {
    await createHostedSftpInvitation();
    app.unmount();
    lifecycleCalls.length = 0;
    sftpSignInHarness.held.clear();
    app.render(createElement(InviterScreen));
    await expect
      .element(
        page.getByRole("heading", { name: "Your invitation is still open" }),
      )
      .toBeInTheDocument();
  }

  const fileAgain = () =>
    new File(
      [
        "client_id,first_name,last_name,dob,program_code\n" +
          "1,Ann,Lee,01/02/1990,A\n2,Bo,Ray,03/04/1985,B\n",
      ],
      "clients.csv",
      { type: "text/csv" },
    );

  const chooseAgainInput = () =>
    page.getByLabelText("Choose clients.csv again");

  for (const { name, notice } of [
    {
      name: "while its offer is on screen",
      // A shown page checks the expiry again, as after a suspended tab.
      notice: () => void window.dispatchEvent(new Event("focus")),
    },
    {
      name: "before its file is chosen again",
      notice: () => userEvent.upload(chooseAgainInput(), fileAgain()),
    },
  ])
    test(`a password typed for a kept invitation is dropped once the invitation expires ${name}`, async () => {
      await reopenToTheOffer();
      await userEvent.fill(
        page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
        RETYPED,
      );
      await expect
        .element(page.getByRole("button", { name: "Choose file again" }))
        .toBeEnabled();
      expect(heldSignIns()).toContain(RETYPED);

      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 365 * 24 * 3600 * 1000);
      await notice();
      await expect
        .element(page.getByText(/Your earlier invitation has expired/))
        .toBeInTheDocument();
      expect(heldSignIns()).not.toContain(RETYPED);
    });

  test("a resumed invitation takes another username after a refused sign-in, asks about the server's key again for it, and a second reload offers that one", async () => {
    expectConsole("error", /^BrowserSshPasswordRefusedError: /);
    await reopenToTheOffer();
    const typePassword = () =>
      userEvent.fill(
        page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
        RETYPED,
      );
    await typePassword();
    await userEvent.upload(chooseAgainInput(), fileAgain());
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    await acquireUpToTheOpen(0);
    lifecycleCall(0).onError({
      category: "exchange",
      error: new BrowserSshPasswordRefusedError("ana"),
    });
    const username = (await failureArea()).getByLabelText("Username");
    await expect.element(username).toHaveValue("ana");
    await userEvent.fill(username, "ana.silva");
    await typePassword();
    await page.getByRole("button", { name: "Try again" }).click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    expect(await acquireUpToTheOpen(1, { confirm: true })).toMatchObject({
      connection: { server: { username: "ana.silva" } },
    });

    app.unmount();
    app.render(createElement(InviterScreen));
    await expect
      .element(page.getByText("ana.silva", { exact: true }))
      .toBeInTheDocument();
  });

  test("a password typed at the review is dropped once an earlier invitation is resumed in its place", async () => {
    await reopenToTheOffer();
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await userEvent.upload(
      page.elementLocator(
        document.querySelector(
          'input[type="file"]:not([aria-label="Choose clients.csv again"])',
        ) as HTMLElement,
      ),
      fileAgain(),
    );
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await page.getByLabelText("Over SFTP, in this browser").click();
    await userEvent.fill(
      page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
      PASSWORD,
    );
    for (const step of ["Matching & sharing", "Your file"]) {
      window.history.back();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent(step);
    }
    await userEvent.fill(
      page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
      RETYPED,
    );
    expect(heldSignIns()).toContain(PASSWORD);

    await userEvent.upload(chooseAgainInput(), fileAgain());
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    expect(heldSignIns()).not.toContain(PASSWORD);
    expect(await acquireUpToTheOpen(0)).toMatchObject({ password: RETYPED });
  });

  /** Reach the SFTP card with this browser's relay set and every field of a
   * single shared folder filled in. */
  async function fillHostedSftpCard() {
    writeSftpRelaySetting(RELAY_URL);
    await reachReviewCreate();
    await fillHostedSftpFields();
    await openDisclosure(/How files are handled/);
  }

  async function fillHostedSftpFields() {
    await page.getByLabelText("Over SFTP, in this browser").click();
    await userEvent.fill(
      page.getByLabelText("SFTP server address"),
      "sftp.riverbend.example.gov",
    );
    await userEvent.fill(
      page.getByLabelText("Folder", { exact: true }),
      "/exchanges/from-partner",
    );
    await userEvent.fill(page.getByLabelText("Username"), "ana");
    await userEvent.fill(
      page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
      PASSWORD,
    );
  }

  test("names in the invitation the relay the page names, where another tab has changed this browser's own since", async () => {
    writeSftpRelaySetting(RELAY_URL);
    await reachReviewCreate();
    writeSftpRelaySetting("wss://relay.lakeside.example.org/sftp");
    await fillHostedSftpFields();
    await expect
      .element(page.getByText(/^SFTP relay: /))
      .toHaveTextContent(`SFTP relay: ${RELAY_URL}`);
    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    await page.getByRole("button", { name: "Show full invitation" }).click();
    const token = await decodeInvitation(
      (document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement)
        .value,
    );
    expect(token.connectionEndpoint).toMatchObject({ relayUrl: RELAY_URL });
    expect(await acquireUpToTheOpen(0)).toMatchObject({ relayUrl: RELAY_URL });
  });

  test("names no relay and creates nothing where another tab has set one since the page opened", async () => {
    await reachReviewCreate();
    writeSftpRelaySetting(RELAY_URL);
    await fillHostedSftpFields();
    await expect
      .element(page.getByText("No SFTP relay set."))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Create invitation" }))
      .toBeDisabled();
  });

  const keep = () => page.getByLabelText("Keep every exchange file");

  async function keepEveryFile() {
    await keep().click();
    await expect.element(keep()).toBeChecked();
  }

  test("separate folders turn keeping every file on for the invitation and the run", async () => {
    await fillHostedSftpCard();
    await expect.element(keep()).not.toBeChecked();
    await page.getByRole("button", { name: "Use separate folders" }).click();

    await expect
      .element(page.getByLabelText("Folder your partner writes to"))
      .toHaveValue("/exchanges/from-partner");
    expect(page.getByLabelText("Folder", { exact: true }).query()).toBeNull();
    await userEvent.fill(
      page.getByLabelText("Folder you write to"),
      "/exchanges/to-partner",
    );
    await expect.element(keep()).not.toBeInTheDocument();
    expect(
      page.getByRole("button", { name: /How files are handled/ }).query(),
    ).toBeNull();
    await expect
      .element(
        page.getByText("Alcove then keeps every exchange file on the server."),
      )
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Create invitation" }).click();
    await page.getByRole("button", { name: "Show full invitation" }).click();
    const token = await decodeInvitation(
      (document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement)
        .value,
    );
    expect(token.inviterRetainsFiles).toBe(true);
    expect(token.connectionEndpoint).toEqual({
      channel: "sftp",
      host: "sftp.riverbend.example.gov",
      inboundPath: "/exchanges/from-partner",
      outboundPath: "/exchanges/to-partner",
      relayUrl: RELAY_URL,
    });
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    expect(await acquireUpToTheOpen(0)).toMatchObject({
      connection: {
        server: {
          inboundPath: "/exchanges/from-partner",
          outboundPath: "/exchanges/to-partner",
        },
        options: {
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
        },
      },
    });
  });

  test("separate folders hold Create until the folder to write to is entered", async () => {
    await fillHostedSftpCard();
    const create = page.getByRole("button", { name: "Create invitation" });
    const missing = page
      .getByRole("alert")
      .filter({ hasText: SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT });
    await expect.element(create).toBeEnabled();

    await page.getByRole("button", { name: "Use separate folders" }).click();
    await expect.element(create).toBeDisabled();
    await expect
      .element(
        page.getByRole("paragraph").filter({
          hasText:
            "Enter the folder you write to above to create the invitation.",
        }),
      )
      .toBeVisible();
    expect(missing.query()).toBeNull();
    await page.getByLabelText("Folder you write to").click();
    await userEvent.tab();
    await expect.element(missing).toBeVisible();

    await page.getByRole("button", { name: "Use one folder" }).click();
    await expect.element(create).toBeEnabled();
    expect(missing.query()).toBeNull();

    await page.getByRole("button", { name: "Use separate folders" }).click();
    await expect.element(create).toBeDisabled();
    await userEvent.fill(
      page.getByLabelText("Folder you write to"),
      "/exchanges/to-partner",
    );
    await expect.element(create).toBeEnabled();
    expect(missing.query()).toBeNull();
  });

  test.each([
    ["off", false],
    ["on", true],
  ])(
    "going back to one folder restores keeping every file %s, as the person had it",
    async (_label, chosen) => {
      await fillHostedSftpCard();
      if (chosen) await keepEveryFile();
      await page.getByRole("button", { name: "Use separate folders" }).click();
      await userEvent.fill(
        page.getByLabelText("Folder you write to"),
        "/exchanges/to-partner",
      );
      await expect.element(keep()).not.toBeInTheDocument();

      await page.getByRole("button", { name: "Use one folder" }).click();
      await expect
        .element(page.getByLabelText("Folder", { exact: true }))
        .toHaveValue("/exchanges/from-partner");
      await openDisclosure(/How files are handled/);
      await expect.element(keep()).toBeEnabled();
      expect((keep().element() as HTMLInputElement).checked).toBe(chosen);
    },
  );

  test.each([
    [
      "separate folders",
      async () => {
        await page
          .getByRole("button", { name: "Use separate folders" })
          .click();
        await userEvent.fill(
          page.getByLabelText("Folder you write to"),
          "/exchanges/to-partner",
        );
      },
      {
        inboundPath: "/exchanges/from-partner",
        outboundPath: "/exchanges/to-partner",
      },
      [
        "inbound_path: /exchanges/from-partner",
        "outbound_path: /exchanges/to-partner",
      ],
    ],
    [
      "keeping every file",
      keepEveryFile,
      { path: "/exchanges/from-partner" },
      ["path: /exchanges/from-partner"],
    ],
  ])(
    "the exchange file and its invitation state %s chosen for this browser",
    async (_label, choose, folders, folderLines) => {
      const downloads = captureDownloads();
      try {
        await fillHostedSftpCard();
        await choose();
        await page
          .getByRole("button", {
            name: "Run it in my own command-line tool instead",
          })
          .click();
        await page.getByRole("button", { name: "Create invitation" }).click();
        await expect
          .element(page.getByText(FILES_KEPT, { exact: false }))
          .toBeInTheDocument();
        await expect
          .element(page.getByLabelText("SFTP server address"))
          .toHaveValue("sftp.riverbend.example.gov");
        await page.getByRole("button", { name: "Save exchange file" }).click();
        await expect
          .element(page.getByText("Your browser is saving this file"))
          .toBeInTheDocument();
        await downloads.settled();
        const yaml = downloads.captured.find((entry) =>
          entry.fileName.endsWith(".yaml"),
        )?.text;
        for (const line of [
          ...folderLines,
          "retain_files: true",
          "lockless_rendezvous: true",
          "timestamp_in_filename: true",
        ])
          expect(yaml).toContain(line);

        await page
          .getByRole("button", { name: "Show full invitation" })
          .click();
        const token = await decodeInvitation(
          (
            document.querySelector(
              `.${styles.revealArea}`,
            ) as HTMLTextAreaElement
          ).value,
        );
        expect(token.inviterRetainsFiles).toBe(true);
        expect(token.connectionEndpoint).toEqual({
          channel: "sftp",
          host: "sftp.riverbend.example.gov",
          ...folders,
        });
      } finally {
        downloads.restore();
      }
    },
  );

  test("the exchange file states the connection typed for this browser, all but the password", async () => {
    const downloads = captureDownloads();
    const fingerprint = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";
    try {
      await fillHostedSftpCard();
      await userEvent.fill(page.getByLabelText("Port"), "99999");
      await userEvent.fill(
        page.getByLabelText("Server fingerprint"),
        fingerprint,
      );
      await page
        .getByRole("button", {
          name: "Run it in my own command-line tool instead",
        })
        .click();
      await page.getByRole("button", { name: "Create invitation" }).click();

      const save = page.getByRole("button", { name: "Save exchange file" });
      await expect
        .element(page.getByLabelText("Port"))
        .toHaveAccessibleDescription(
          expect.stringContaining("Enter a port number between 1 and 65535."),
        );
      await expect.element(save).toBeDisabled();
      await expect
        .element(save)
        .toHaveAccessibleDescription(
          "Enter a port number between 1 and 65535.",
        );
      await userEvent.fill(page.getByLabelText("Port"), "2222");
      await expect
        .element(
          page.getByText(
            "What is left to add to the file is your SFTP key or password",
            { exact: false },
          ),
        )
        .toBeVisible();
      expect(document.body.innerHTML).not.toContain(PASSWORD);
      await save.click();
      await expect
        .element(page.getByText("Your browser is saving this file"))
        .toBeInTheDocument();
      await downloads.settled();
      const yaml = downloads.captured.find((entry) =>
        entry.fileName.endsWith(".yaml"),
      )?.text;
      for (const line of [
        "host: sftp.riverbend.example.gov",
        "port: 2222",
        "path: /exchanges/from-partner",
        "username: ana",
        `host_key_fingerprint: ${fingerprint}`,
      ])
        expect(yaml).toContain(line);
      expect(yaml).not.toContain(PASSWORD);
      expect(yaml).not.toMatch(/password|private_key/);

      await page.getByRole("button", { name: "Show full invitation" }).click();
      const token = await decodeInvitation(
        (document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement)
          .value,
      );
      expect(token.connectionEndpoint).toEqual({
        channel: "sftp",
        host: "sftp.riverbend.example.gov",
        port: 2222,
        path: "/exchanges/from-partner",
      });
      expect(JSON.stringify(token)).not.toContain(PASSWORD);
    } finally {
      downloads.restore();
    }
  });

  test("a server typed on the save page alone is in the file and the invitation with its port", async () => {
    const downloads = captureDownloads();
    try {
      await reachReviewCreate();
      await chooseSftpSaveFile();
      await page.getByRole("button", { name: "Create invitation" }).click();
      await userEvent.fill(
        page.getByLabelText("SFTP server address"),
        "sftp.riverbend.example.gov",
      );
      await userEvent.fill(page.getByLabelText("Port"), "2222");
      await userEvent.fill(page.getByLabelText("Username"), "ana");
      await expect
        .element(
          page.getByText(
            "What is left to add to the file is your SFTP key or password",
            { exact: false },
          ),
        )
        .toBeVisible();
      await page.getByRole("button", { name: "Save exchange file" }).click();
      await expect
        .element(page.getByText("Your browser is saving this file"))
        .toBeInTheDocument();
      await downloads.settled();
      const yaml = downloads.captured.find((entry) =>
        entry.fileName.endsWith(".yaml"),
      )?.text;
      expect(yaml).toContain("port: 2222");
      expect(yaml).toContain("username: ana");

      await page.getByRole("button", { name: "Show full invitation" }).click();
      const token = await decodeInvitation(
        (document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement)
          .value,
      );
      expect(token.connectionEndpoint).toEqual({
        channel: "sftp",
        host: "sftp.riverbend.example.gov",
        port: 2222,
      });
    } finally {
      downloads.restore();
    }
  });

  test("saves an SFTP exchange file instead when the operator chooses their own command-line tool", async () => {
    await reachReviewCreate();
    await chooseSftpSaveFile();
    expect(
      page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }).query(),
    ).toBeNull();
    await page
      .getByRole("button", { name: "Run it in this browser instead" })
      .click();
    await expect
      .element(page.getByLabelText("Over SFTP, in this browser"))
      .toBeChecked();
  });
});
