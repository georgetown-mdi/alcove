/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  getDefaultLinkageTerms,
  precisionFloorLabel,
} from "@alcove/standardization/builtInLinkageTerms";
import { OLDER_KEY_FILE_NO_SHOW_REMEDY } from "@alcove/failure-causes/failureCause";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { unusedCommonIdNote } from "@alcove/standardization/standardization";

import { COMMON_ID_NEEDS_KEY_MESSAGE } from "@psi/authoring/advancedInviteValidation";
import { USE_BUILT_IN_RULES_LABEL } from "@psi/authoring/advancedInvite";
import { sharedKeyFolderAdvisory } from "@psi/receiptsModel";

import {
  CLOSE_CONFIGURATION_LABEL,
  CONFIGURATION_BUSY_HOLD,
  CONFIGURATION_SAVED,
  CONFIGURATION_SAVE_WARNED_TITLE,
  CREDENTIAL_SUPPLIED_FOR_RUN,
  EDITED_TERMS_TITLE,
  IN_PLACE_IDENTITY_FILE_NOTICE,
  IN_PLACE_IDENTITY_WRITTEN_NOTICE,
  NO_CONFIGURATION_IN_FOLDER,
  OPENED_ALLOWED_RELAYS_ONLY,
  OPENED_EXCHANGE_RUNS_IN_PLACE,
  OPENED_NO_ALLOWED_RELAYS,
  OPENED_RELAY_EDITED_NOTE,
  OPENED_SAVED_NOT_STARTED_TITLE,
  OPENED_SFTP_SERVER_EDITED_NOTE,
  OPENED_SFTP_SERVER_NOTE,
  OPENED_SIGNALING_SERVER_NOTE,
  OPEN_CONFIGURATION_LABEL,
  RELAY_ENROLLMENT_NOTICE,
  REOPEN_CONFIGURATION_LABEL,
  REOPEN_READS_FIRST,
  RUN_GOING_OR_FINISHED_HOLD,
  SAVE_CONFIGURATION_LABEL,
  SETTINGS_ALREADY_SAVED,
  SETTINGS_SAVED,
  SETTINGS_SAVED_REOPEN_REFUSED,
  SHARED_FOLDER_KEY_STOP,
  SHARED_FOLDER_UNCHECKED_STOP,
  START_OPENED_EXCHANGE_LABEL,
  UNCONFIRMED_WRITE_ALERTS,
  UNCONFIRMED_WRITE_HOLD,
  UNSAVED_CHANGES_HOLD,
  USE_CREDENTIAL_FOR_RUN_LABEL,
  applyOverUnsavedChangesHold,
  termsNotSavedLine,
  unreadableCredentialPrompt,
} from "@console/mountedConfiguration";
import {
  CONFIGURATION_CHECK_CLEAN,
  CONFIGURATION_CHECK_NOT_RUN,
  CONFIGURATION_CHECK_RUNNING,
  configurationProblemsTitle,
} from "@console/configurationCheck";
import {
  CREATE_INVITATION_LABEL,
  START_UNDER_WAY_HOLD,
} from "@psi/inviterModel";
import {
  OPENED_NO_OWN_RELAY,
  RELAY_ACCOUNT_KEPT,
} from "@console/openedRelayModel";
import {
  OPENED_SHARED_FOLDER_EXPOSURE,
  OPENED_SHARED_FOLDER_EXPOSURE_NOTICE,
} from "@console/filedropRendezvousChoice";
import { OWN_FOLDER_LABEL, PARTNER_FOLDER_LABEL } from "@psi/sftpServerFields";
import {
  RETAIN_FILES_LABEL,
  SPLIT_PAIR_RETAIN_LOCKED_REASON,
} from "@exchange/exchangeFilesModel";
import {
  SHARED_SIGNING_KEY_TITLE,
  SHARED_SIGNING_KEY_UNANSWERED,
} from "@console/sharedSigningKeyModel";
import {
  TERMS_APPLY_APPLIED_NOT_SHOWN_TEXT,
  TERMS_APPLY_APPLIED_TEXT,
  TERMS_APPLY_APPLIED_UNOPENED_TEXT,
  TERMS_APPLY_INPUT_LABEL,
  TERMS_APPLY_NOT_APPLIED_TEXT,
  TERMS_APPLY_OFFER_TEXT,
  TERMS_PREVIEW_CHECKING_TEXT,
  TERMS_PREVIEW_LEAD,
  TERMS_PREVIEW_RETRY_LABEL,
  TERMS_UPDATE_FILE_LABEL,
  TERMS_UPDATE_FILE_LISTING_TEXT,
  TERMS_UPDATE_NOT_MADE_TEXT,
  termsApplyWithheldReason,
  termsUpdateFileUseLabel,
} from "@console/termsUpdateModel";
import {
  TRUST_NOT_CONFIRMED,
  TRUST_PRESENTED_FINGERPRINT_LABEL,
} from "@console/partnerCertificateRefusal";
import { APPLY_TERMS_LABEL } from "@console/termsChangeRecoveryModel";
import { CONSOLE_ALGORITHM_GUIDE_URL } from "@exchange/userGuide";
import { ConsoleInviterScreen } from "@console/ConsoleInviterScreen";
import { LEFT_OUT_BY_ALLOWED_RELAYS } from "@exchange/keptConfigurationReviewModel";
import { RECORD_NOT_OFFERED_CONFIRM } from "@exchange/RunSurface";
import { SHARED_SIGNING_KEYS_TIMEOUT_MS } from "@psi/jobClient/signingIdentityClient";
import { TERMS_UPDATE_BROWSE_PURPOSE } from "@alcove/console-job-api/mountBrowsePurpose";
import { isolatedColumnName } from "@components/ColumnName";
import { writeAttachment } from "@psi/jobClient/consoleJobAttachment";

import {
  MAKE_TERMS_UPDATE_LABEL,
  SAVE_AND_MAKE_TERMS_UPDATE_LABEL,
} from "@psi/termsUpdateLabels";

import { checkBody, keyFileProblem } from "../utils/configurationCheckFixtures";

import {
  CERTIFICATE_REFUSED,
  expectChangedPartnerPin,
  stubChangedPartnerPin,
} from "./changedPartnerPin";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { disclosureToggle, openDisclosure } from "./collapsePanels";
import { expectConsole } from "./expectedConsole";
import { failureBox } from "./failureArea";
import { mintedInvitationResponse } from "./consoleMint";

import type { CheckProblem } from "@alcove/cli-contract";
import type { DisclosedOwnRelay } from "@alcove/console-job-api/disclosedConfiguration";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { OtherSetting } from "@alcove/console-job-api/otherSettings";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";
import type { SharedSigningKey } from "@psi/jobClient/signingIdentityClient";

// The load offer as the operator meets it on the file step: the three states the
// console's own route puts it in, and the notices beside an opened
// configuration. What each state SAYS is pinned in
// test/unit/console/mountedConfiguration.test.ts; this pins that the control
// reaches the step, reads the route, and renders the state it answered with.
//
// Each state's heading is in the DOM twice by design -- once in the polite live
// region, once in the visible alert -- so the assertions take the first match
// rather than asserting a single element.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// Counts the mints, delegating each to the real one.
const mintHarness = vi.hoisted(() => ({ mints: 0 }));
vi.mock("@psi/invitation", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    generateInvitation: (params: unknown) => {
      mintHarness.mints += 1;
      return (actual.generateInvitation as (p: unknown) => Promise<unknown>)(
        params,
      );
    },
  };
});

const CONFIG_DOCUMENT = {
  channel: "sftp",
  server: { host: "sftp.partner.example", username: "county" },
  linkageTerms: getDefaultLinkageTerms("County Health"),
};

const CLIENTS_FILE = {
  name: "clients.csv",
  sizeBytes: 4096,
  modifiedAt: 1_700_000_000_000,
};

const CLIENTS_PROFILE = {
  ...CLIENTS_FILE,
  rowCount: 2,
  columns: ["client_id", "first_name", "last_name", "dob", "program_code"],
  sanitizedColumnPositions: [],
  dateInputFormats: [],
  columnSamples: [
    { column: "client_id", values: ["1", "2"] },
    { column: "first_name", values: ["Ann", "Bo"] },
    { column: "last_name", values: ["Lee", "Ray"] },
    { column: "dob", values: ["01/02/1990", "03/04/1985"] },
    { column: "program_code", values: ["A", "B"] },
  ],
};

/** The document's own column set over that file: every column it has, with
 * `program_code` stated as one this party keeps to itself. */
const STATED_COLUMNS = [
  {
    name: "client_id",
    type: "identifier",
    role: "identifier",
    isPayload: false,
  },
  { name: "first_name", type: "first_name", role: "linkage", isPayload: false },
  { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
  { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
  { name: "program_code", type: "other", role: "ignored", isPayload: false },
];

/** The same column set with `program_code`, which inference leaves unsent,
 * stated as sent. */
const SENDING_COLUMNS = STATED_COLUMNS.map((column) =>
  column.name === "program_code"
    ? { ...column, role: "payload", isPayload: true }
    : column,
);

/** The body `GET /api/jobs/config` answers for an opened configuration. */
function openedBody(document: unknown): unknown {
  return {
    configured: true,
    present: true,
    document,
    carriedThrough: [],
    warnings: [],
  };
}

/** The update `POST /api/jobs/config/terms-update` answers. */
const TERMS_UPDATE = "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw";

/** Holds the answer of `POST /api/jobs/config/terms-update` until a test
 * releases it. */
const termsUpdateHold: { gate?: Promise<void>; release?: () => void } = {};

/** Hold the next terms update's answer; the returned function releases it and
 * waits for the page to have taken it in. */
function holdTermsUpdate(): () => Promise<void> {
  termsUpdateHold.gate = new Promise<void>((resolve) => {
    termsUpdateHold.release = resolve;
  });
  return async () => {
    termsUpdateHold.release?.();
    await new Promise((resolve) => setTimeout(resolve, 100));
  };
}

/** The body `POST /api/jobs/config/terms-update` answers, a made update
 * unless a test sets another, and how many updates were asked for. Where the
 * file changed after `changedAfterReads` reads of it, an update asked for
 * before the next read answers that it did, as the console answers. */
const termsUpdateAnswer: {
  body?: unknown;
  requests: number;
  changedAfterReads?: number;
} = {
  requests: 0,
};

/** Whether `GET /api/jobs/config` fails, and what it then answers where a
 * test sets it. */
const failingRead: {
  on: boolean;
  answer?: { status: number; body: unknown };
} = { on: false };

/** The jobs the page cancelled or deleted, where the test names its job: an
 * earlier test's discard of the default one can still be under way. */
const discardedJobs: Array<string> = [];

/** How many times the page asked the console to drop supplied credentials. */
const credentialDrops = { requests: 0 };

/** The refusal the next saves of `/api/jobs/config` answer, where a test sets
 * one after the screen opened. */
const laterSaveRefusal: { body?: { error: string } } = {};

/** What the next saves of `/api/jobs/config`, written, answer in place of the
 * stub's own, where a test sets it. */
const laterSaveAnswer: { answer?: { status: number; body: unknown } } = {};

/** Holds the answer of a `PUT` or `POST` to `/api/jobs/config` until a test
 * releases it. */
const saveHold: { gate?: Promise<void>; release?: () => void } = {};

/** Holds the answer of `POST /api/jobs/signing/shared` until a test releases
 * it. */
const sharedKeyHold: { gate?: Promise<void> } = {};

/** Holds the answers of `GET /api/jobs/config`, and of the request that drops
 * the credentials given for a run, until a test releases them. */
const readHold: { gate?: Promise<void> } = {};
const credentialDropHold: { gate?: Promise<void> } = {};

/** Holds the answer to a credential given for a run until a test releases it,
 * counts the credentials given, and lists the server each was given for.
 * `refusal` refuses each in the console's words. */
const credentialSupplyHold: {
  gate?: Promise<void>;
  refusal?: string;
  requests: number;
  servers: Array<unknown>;
} = {
  requests: 0,
  servers: [],
};

/** Hold the answers behind `hold`; the returned function releases them. */
function holdAnswers(hold: { gate?: Promise<void> }): () => void {
  let release = (): void => undefined;
  hold.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => release();
}

/** Hold the next save's answer; the returned function releases it. */
function holdSave(): () => void {
  saveHold.gate = new Promise<void>((resolve) => {
    saveHold.release = resolve;
  });
  return () => saveHold.release?.();
}

/** What `POST /api/jobs/config/apply-terms` answers, each request taking the
 * next of `answers` (applied once they run out), held until a test releases
 * it where `gate` is set. */
const applyTermsRoute: {
  answers: Array<unknown>;
  requests: number;
  /** The text of each update applied. */
  given: Array<string>;
  /** Each apply body, as sent. */
  bodies: Array<unknown>;
  gate?: Promise<void>;
  release?: () => void;
} = { answers: [], requests: 0, given: [], bodies: [] };

/** The update a preview body asks for: the pasted text, or `file:` and the
 * name of the file chosen. */
function updateGiven(body: BodyInit | null | undefined): string {
  const parsed = JSON.parse(String(body)) as {
    update?: string;
    updateFile?: string;
  };
  return parsed.update ?? `file:${String(parsed.updateFile)}`;
}

/** What the terms update browse of the working folder answers, no file
 * unless a test sets a body, how many times it was asked, and what each file
 * holds when the stubbed preview reads it ({@link fileTextOf}). */
const termsUpdateFolder: {
  body?: unknown;
  listings: number;
  contents: Map<string, string>;
} = { listings: 0, contents: new Map() };

/** The text the stubbed preview reads from the file `name`: what a test
 * set, else `FILE <name>`. */
function fileTextOf(name: string): string {
  return termsUpdateFolder.contents.get(name) ?? `FILE ${name}`;
}

/** The text a preview body has the console check: the pasted text, or the
 * chosen file's as it reads now. */
function textChecked(body: BodyInit | null | undefined): string {
  const parsed = JSON.parse(String(body)) as {
    update?: string;
    updateFile?: string;
  };
  return parsed.update ?? fileTextOf(String(parsed.updateFile));
}

/** The status of the answer to applying a run's terms proposal. */
const proposalApplyAnswer = { status: 200 };

/** The status of the answer to trusting a run's presented certificate, which
 * is written whatever the status. */
const certificateTrustAnswer = { status: 200 };

/** Each apply of a run's proposal and trust of its partner's certificate
 * sent. */
const runRewriteRequests: Array<"apply-terms" | "trust"> = [];

/** Holds that answer until a test releases it. */
const proposalApplyHold: { gate?: Promise<void> } = {};

/** Holds the answer to trusting a run's presented certificate until a test
 * releases it. */
const certificateTrustHold: { gate?: Promise<void> } = {};

/** Hold the next apply's answer; the returned function releases it and waits
 * for the page to have taken it in. */
function holdApplyTerms(): () => Promise<void> {
  applyTermsRoute.gate = new Promise<void>((resolve) => {
    applyTermsRoute.release = resolve;
  });
  return async () => {
    applyTermsRoute.release?.();
    await new Promise((resolve) => setTimeout(resolve, 100));
  };
}

/** The line the stubbed preview of `text` lists, naming the text so a test
 * can tell which paste a shown list is for. */
function previewLineFor(text: string): string {
  return `linkage terms: no change (${text.trim()})`;
}

/** The digest the stubbed preview of `given` answers: 64 hex digits from an
 * FNV-1a hash of it, so each update's list has its own. */
function previewDigestFor(given: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < given.length; index += 1) {
    hash ^= given.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0").repeat(8);
}

/** What `POST /api/jobs/config/preview-terms` answers: the answer a test set
 * for the pasted text, else a list naming it; each request is held on the
 * `gate` set when it arrived. `texts` is each text asked for, in order. */
const previewTermsRoute: {
  answers: Map<string, unknown>;
  texts: Array<string>;
  gate?: Promise<void>;
} = { answers: new Map(), texts: [] };

/** Hold the previews asked for from now until another hold; the returned
 * function releases them and waits for the page to have taken them in. */
function holdPreviewTerms(): () => Promise<void> {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  previewTermsRoute.gate = gate;
  return async () => {
    if (previewTermsRoute.gate === gate) previewTermsRoute.gate = undefined;
    release();
    await new Promise((resolve) => setTimeout(resolve, 100));
  };
}

/** Each body a `PUT` or `POST` to `/api/jobs/config` sent, in order. */
const savedBodies: Array<unknown> = [];

/** Each body a `POST /api/jobs` sent, in order. */
const createdBodies: Array<unknown> = [];

/** Each address a `PUT /api/jobs/webrtc` sent, in order. */
const serverAddresses: Array<string> = [];

/** The writes the job API received, in the order they arrived. */
const writes: Array<"save" | "create"> = [];

/** `alcove check` finding no key file beside the configuration. */
const KEYLESS_CHECK = checkBody([keyFileProblem("absent")]);

/** The answers `GET /api/jobs/config/check` gives before the stub's own, in
 * order, and the signal of each request. */
const checkRoute: {
  answers: Array<() => Promise<Response>>;
  signals: Array<AbortSignal>;
} = { answers: [], signals: [] };

/** Each read of `GET /api/jobs/config`. */
const configReads: Array<string> = [];

/** Each request for this party's signing key. */
const fingerprintRequests: Array<string> = [];

/** The bodies `POST /api/jobs/signing/shared` received. */
const sharedKeyRequests: Array<unknown> = [];

/** The coordination server `wss://signal.example.org/api/` as the console
 * answers it once set. */
const SIGNALING_PROJECTION = {
  configured: true,
  host: "signal.example.org",
  path: "/api/",
  secure: true,
  warnings: [],
};

/** Each body a `POST /api/jobs/invitation` sent, in order. */
const mintedBodies: Array<unknown> = [];

/** What the console answers of a shared folder the operator changed to. */
interface SharedFolderAnswers {
  opened: unknown;
  sharedKeys?: Array<SharedSigningKey> | "unanswered";
  /** The file already named the folder. */
  unchanged?: true;
  /** The console wrote the file and could not open it again, for this. */
  reopenRefusal?: string;
}

/** Answer the console's job API, with `GET /api/jobs/config` under this test's
 * control. The work directory is empty and nothing else is provisioned unless
 * the test says otherwise. */
function stubConfigRoute(
  answer: { status: number; body: unknown },
  mount: {
    files?: Array<unknown>;
    /** The profile of the listed file, the clients file's by default. */
    profile?: unknown;
    sftp?: unknown;
    saveRefusal?: { error: string; reason?: string; detail?: string };
    /** A save is written and its answer lost. */
    saveAnswerLost?: true;
    /** The body a written save answers, `{ written: true }` by default. */
    saveAnswer?: {
      written: true;
      unchanged?: true;
      warnings?: Array<string>;
      connection?: unknown;
      reopened?: unknown;
      reopenRefusal?: string;
    };
    createRefusal?: string;
    /** The body `GET /api/jobs/rendezvous` answers, no mount by default. */
    rendezvous?: unknown;
    /** The body `POST /api/jobs/inputs/coverage` answers, no field's coverage
     * by default. */
    coverage?: unknown;
    /** The keys `POST /api/jobs/signing/shared` names; none by default. */
    sharedKeys?: Array<SharedSigningKey>;
    /** The answers to a save that writes `connection.path` and to every read
     * after it, by the folder it writes. */
    folders?: Record<string, SharedFolderAnswers>;
    /** The body `GET /api/jobs/config` answers once a save was written. */
    afterSave?: unknown;
    /** The body `GET /api/jobs/config` answers once an apply was applied, or
     * its answer was lost. */
    afterApply?: unknown;
    /** The body `GET /api/jobs/config` answers once a run's refused
     * certificate was trusted. */
    afterTrust?: unknown;
    secretsEntries?: Array<{ name: string; kind: "dir" | "file" }>;
    /** The body `GET /api/jobs/config/values` answers, no file by default. */
    configShow?: unknown;
    /** What that route answers once a save was written. */
    configShowAfterSave?: unknown;
    /** The settings `GET /api/jobs/config/settings` lists; none by default. */
    otherSettings?: Array<OtherSetting>;
    /** The body `GET /api/jobs/config/check` answers, no problems by
     * default. */
    check?: unknown;
    /** The `error` event the run ends on; the run stays open by default. */
    runError?: object;
    /** The created run's job, `job-7` by default. */
    jobId?: string;
    /** Whether the run's event stream cannot be opened. */
    runLost?: boolean;
    /** The create, counted from 1, from which the console answers that the
     * job holds its slot. */
    busyFrom?: number;
    /** The status the job answers: by default `failed` for a run that ends on
     * `runError`, else `running`. A discard polls a running job for up to 15
     * seconds and then clears the stored run, a later test's by that time. */
    jobStatus?: "failed";
    /** When the run's exchange record was made; it left none by default. */
    recordCreatedAt?: string;
    /** The `alcove.yaml` the created run used, which the create states. */
    runConfiguration?: RunConfiguration;
  } = {},
): void {
  const realFetch = window.fetch.bind(window);
  const jobId = mount.jobId ?? "job-7";
  const jobRoute = `/api/jobs/${jobId}`;
  let signalingServerSet = false;
  let saved = false;
  let applied = false;
  let trusted = false;
  let folder: SharedFolderAnswers | undefined;
  let folderShown: unknown;
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (!url.startsWith("/api/jobs")) return realFetch(input, init);
      const json = (body: unknown, status = 200) =>
        Promise.resolve(
          new Response(JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" },
          }),
        );
      if (
        url === "/api/jobs/config" &&
        (init?.method === "PUT" || init?.method === "POST")
      ) {
        savedBodies.push(JSON.parse(String(init.body)) as unknown);
        return (saveHold.gate ?? Promise.resolve()).then(() => {
          const refusal = laterSaveRefusal.body ?? mount.saveRefusal;
          if (refusal !== undefined) return json(refusal, 400);
          writes.push("save");
          saved = true;
          if (mount.saveAnswerLost === true) return json({}, 500);
          const { answer: later } = laterSaveAnswer;
          if (later !== undefined) return json(later.body, later.status);
          const { otherSettings } = savedBodies.at(-1) as {
            otherSettings?: Record<string, string>;
          };
          const written = otherSettings?.["connection.path"];
          if (written !== undefined && mount.folders !== undefined) {
            folder = mount.folders[written];
            folderShown = {
              present: true,
              settings: [
                { key: "connection.path", source: "file", value: written },
              ],
            };
            return json(
              folder.unchanged === true
                ? { written: true, unchanged: true }
                : folder.reopenRefusal !== undefined
                  ? { written: true, reopenRefusal: folder.reopenRefusal }
                  : { written: true, reopened: folder.opened },
            );
          }
          if (folder !== undefined)
            return json({ written: true, unchanged: true });
          return json(mount.saveAnswer ?? { written: true });
        });
      }
      if (url === "/api/jobs/webrtc") {
        if (init?.method === "PUT") {
          serverAddresses.push(
            (JSON.parse(String(init.body)) as { address: string }).address,
          );
          signalingServerSet = true;
        }
        return json(
          signalingServerSet ? SIGNALING_PROJECTION : { configured: false },
        );
      }
      if (url === "/api/jobs/config/terms-update" && init?.method === "POST") {
        termsUpdateAnswer.requests += 1;
        if (configReads.length === termsUpdateAnswer.changedAfterReads)
          return json({ status: "configuration-changed" });
        return (termsUpdateHold.gate ?? Promise.resolve()).then(() =>
          json(
            termsUpdateAnswer.body ?? {
              status: "made",
              update: TERMS_UPDATE,
              file: {
                name: "terms-update-20261209T183306Z.txt",
                written: true,
              },
            },
          ),
        );
      }
      if (url === "/api/jobs/config/preview-terms" && init?.method === "POST") {
        const given = updateGiven(init.body);
        const checked = textChecked(init.body);
        previewTermsRoute.texts.push(given);
        const set = previewTermsRoute.answers.get(given) as
          { status?: string } | undefined;
        const previewAnswer =
          set === undefined
            ? {
                status: "preview",
                changes: { otherTerms: [], stated: [previewLineFor(given)] },
                update: checked,
                previewDigest: previewDigestFor(given),
              }
            : set.status === "preview"
              ? {
                  update: checked,
                  previewDigest: previewDigestFor(given),
                  ...set,
                }
              : set;
        return (previewTermsRoute.gate ?? Promise.resolve()).then(() =>
          json(previewAnswer),
        );
      }
      if (url === "/api/jobs/config/apply-terms" && init?.method === "POST") {
        applyTermsRoute.requests += 1;
        const applyBody = JSON.parse(String(init.body)) as { update: string };
        applyTermsRoute.bodies.push(applyBody);
        applyTermsRoute.given.push(applyBody.update);
        const applyAnswer = applyTermsRoute.answers.shift() ?? {
          status: "applied",
        };
        return (applyTermsRoute.gate ?? Promise.resolve()).then(() => {
          const { status } = applyAnswer as { status?: string };
          if (status === "applied" || status === "timeout") applied = true;
          return json(applyAnswer);
        });
      }
      if (url === "/api/jobs/config/check") {
        const held = checkRoute.answers.shift();
        const signal = init?.signal ?? undefined;
        if (signal !== undefined) checkRoute.signals.push(signal);
        return held === undefined ? json(mount.check ?? checkBody()) : held();
      }
      if (url === "/api/jobs/config") {
        configReads.push(url);
        const failing = () =>
          json(
            failingRead.answer?.body ?? {},
            failingRead.answer?.status ?? 500,
          );
        if (readHold.gate !== undefined)
          return readHold.gate.then(() =>
            failingRead.on ? failing() : json(folder?.opened ?? answer.body),
          );
        if (failingRead.on) return failing();
        if (applied && mount.afterApply !== undefined)
          return json(mount.afterApply);
        if (trusted && mount.afterTrust !== undefined)
          return json(mount.afterTrust);
        if (folder !== undefined) return json(folder.opened);
        return saved && mount.afterSave !== undefined
          ? json(mount.afterSave)
          : json(answer.body, answer.status);
      }
      if (
        url ===
        `/api/jobs/mounts/folder/entries?purpose=${TERMS_UPDATE_BROWSE_PURPOSE}`
      ) {
        termsUpdateFolder.listings += 1;
        return json(
          termsUpdateFolder.body ?? {
            configured: true,
            readable: true,
            entries: [],
          },
        );
      }
      if (url.startsWith("/api/jobs/mounts/secrets/entries"))
        return json({
          configured: true,
          readable: true,
          entries: mount.secretsEntries ?? [],
        });
      if (
        url === "/api/jobs/config/sftp-credential" &&
        init?.method === "DELETE"
      ) {
        credentialDrops.requests += 1;
        return (credentialDropHold.gate ?? Promise.resolve()).then(() =>
          json({}),
        );
      }
      if (url === "/api/jobs/config/sftp-credential") {
        const { setting, server } = JSON.parse(String(init?.body)) as {
          setting: string;
          server?: unknown;
        };
        credentialSupplyHold.requests += 1;
        credentialSupplyHold.servers.push(server);
        const { refusal } = credentialSupplyHold;
        return (credentialSupplyHold.gate ?? Promise.resolve()).then(() =>
          refusal !== undefined
            ? json({ error: refusal }, 400)
            : json({ supplied: [setting], warnings: [] }),
        );
      }
      if (url === "/api/jobs/signing/shared") {
        sharedKeyRequests.push(JSON.parse(String(init?.body)) as unknown);
        const sharedKeys = folder?.sharedKeys ?? mount.sharedKeys ?? [];
        const limit = init?.signal;
        const ended = new Promise<never>((_resolve, reject) => {
          const end = (): void => reject(limit?.reason as Error);
          if (limit?.aborted === true) end();
          else limit?.addEventListener("abort", end);
        });
        return Promise.race([
          sharedKeyHold.gate ?? Promise.resolve(),
          ended,
        ]).then(() =>
          sharedKeys === "unanswered" ? json({}, 500) : json({ sharedKeys }),
        );
      }
      if (url === "/api/jobs/signing/fingerprint") {
        fingerprintRequests.push(url);
        return json({
          status: "ok",
          fingerprint: "B".repeat(42) + "A",
          created: false,
          identityFileName: ".alcove-signing-identity.json",
          boundIdentity: "County Health",
        });
      }
      if (url === "/api/jobs/config/values")
        return json(
          (saved ? mount.configShowAfterSave : undefined) ??
            folderShown ??
            mount.configShow ?? { present: false },
        );
      if (url === "/api/jobs/config/settings")
        return json({ settings: mount.otherSettings ?? [] });
      if (url === "/api/jobs/invitation" && init?.method === "POST") {
        mintedBodies.push(JSON.parse(String(init.body)) as unknown);
        return mintedInvitationResponse(String(init.body));
      }
      if (url === "/api/jobs/inputs")
        return json({ configured: true, files: mount.files ?? [] });
      if (url.startsWith("/api/jobs/inputs/profile"))
        return json(mount.profile ?? CLIENTS_PROFILE);
      if (url === "/api/jobs/inputs/coverage")
        return json(mount.coverage ?? { rates: [] });
      if (url === "/api/jobs/sftp")
        return json(mount.sftp ?? { configured: false });
      if (url === "/api/jobs/rendezvous")
        return json(mount.rendezvous ?? { configured: false });
      if (url === "/api/jobs") {
        createdBodies.push(JSON.parse(String(init?.body)) as unknown);
        writes.push("create");
        if (mount.createRefusal !== undefined)
          return json({ reason: mount.createRefusal }, 400);
        if (createdBodies.length >= (mount.busyFrom ?? Infinity))
          return json({ id: jobId }, 409);
        return json({ id: jobId, ...mount.runConfiguration }, 201);
      }
      if (url === `${jobRoute}/events`)
        return Promise.resolve(
          new Response(
            mount.runError !== undefined
              ? `data: ${JSON.stringify(mount.runError)}\n\n`
              : new ReadableStream<Uint8Array>(),
            {
              status: mount.runLost === true ? 500 : 200,
              headers: { "Content-Type": "text/event-stream" },
            },
          ),
        );
      if (url === `${jobRoute}/apply-terms`) {
        runRewriteRequests.push("apply-terms");
        return (proposalApplyHold.gate ?? Promise.resolve()).then(() => {
          if (proposalApplyAnswer.status === 200) applied = true;
          return json({ status: "applied" }, proposalApplyAnswer.status);
        });
      }
      if (url === `${jobRoute}/trust-partner-certificate`) {
        runRewriteRequests.push("trust");
        return (certificateTrustHold.gate ?? Promise.resolve()).then(() => {
          trusted = true;
          return json({ status: "trusted" }, certificateTrustAnswer.status);
        });
      }
      if (
        url === `${jobRoute}/cancel` ||
        (url === jobRoute && init?.method === "DELETE")
      ) {
        if (mount.jobId !== undefined) discardedJobs.push(jobId);
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (url === jobRoute)
        return json({
          status:
            mount.jobStatus ??
            (mount.runError === undefined ? "running" : "failed"),
          recordAvailable: mount.recordCreatedAt !== undefined,
          recordCreatedAt: mount.recordCreatedAt,
          ...mount.runConfiguration,
        });
      return json({ configured: false });
    },
  );
}

/** Open the mounted configuration from the file step. */
async function openConfiguration(): Promise<void> {
  await page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL }).click();
  await expect
    .element(page.getByText("Configuration opened").first())
    .toBeInTheDocument();
}

/** Select the mounted file the console lists. */
async function commitFile(): Promise<void> {
  await page.getByRole("button", { name: /clients\.csv/ }).click();
  await expect.element(page.getByText("Selected")).toBeInTheDocument();
}

/** Read the mounted file held from before the configuration was closed. */
async function readFileAgain(): Promise<void> {
  await page.getByRole("button", { name: "Choose another file" }).click();
  await commitFile();
}

const app = createAppMount();

afterEach(() => {
  app.unmount();
  // A server-job run persists a strand-recovery record; clear it so the next
  // test's idle screen does not re-attach to a prior run's id.
  window.localStorage.clear();
  vi.unstubAllGlobals();
  savedBodies.splice(0);
  createdBodies.splice(0);
  mintedBodies.splice(0);
  serverAddresses.splice(0);
  writes.splice(0);
  checkRoute.answers.splice(0);
  checkRoute.signals.splice(0);
  configReads.splice(0);
  fingerprintRequests.splice(0);
  sharedKeyRequests.splice(0);
  termsUpdateHold.gate = undefined;
  termsUpdateHold.release = undefined;
  termsUpdateAnswer.body = undefined;
  termsUpdateAnswer.requests = 0;
  termsUpdateAnswer.changedAfterReads = undefined;
  failingRead.on = false;
  failingRead.answer = undefined;
  laterSaveRefusal.body = undefined;
  laterSaveAnswer.answer = undefined;
  discardedJobs.splice(0);
  credentialDrops.requests = 0;
  proposalApplyAnswer.status = 200;
  certificateTrustAnswer.status = 200;
  runRewriteRequests.splice(0);
  proposalApplyHold.gate = undefined;
  certificateTrustHold.gate = undefined;
  saveHold.gate = undefined;
  saveHold.release = undefined;
  sharedKeyHold.gate = undefined;
  readHold.gate = undefined;
  credentialDropHold.gate = undefined;
  credentialSupplyHold.gate = undefined;
  credentialSupplyHold.refusal = undefined;
  credentialSupplyHold.requests = 0;
  credentialSupplyHold.servers.splice(0);
  applyTermsRoute.answers.splice(0);
  applyTermsRoute.requests = 0;
  applyTermsRoute.given.splice(0);
  applyTermsRoute.bodies.splice(0);
  termsUpdateFolder.body = undefined;
  termsUpdateFolder.listings = 0;
  termsUpdateFolder.contents.clear();
  applyTermsRoute.gate = undefined;
  applyTermsRoute.release = undefined;
  previewTermsRoute.answers.clear();
  previewTermsRoute.texts.splice(0);
  previewTermsRoute.gate = undefined;
  mintHarness.mints = 0;
});

describe("the load offer on the file step", () => {
  test("of two reads asked for together, the one asked for last fills the steps, whichever answers last", async () => {
    const named = (name: string): unknown =>
      openedBody({
        ...CONFIG_DOCUMENT,
        linkageTerms: getDefaultLinkageTerms(name),
      });
    const answer = { status: 200, body: named("Second Read") };
    stubConfigRoute(answer, { files: [CLIENTS_FILE] });
    app.render(createElement(ConsoleInviterScreen));
    const releaseDrops = holdAnswers(credentialDropHold);
    const open = page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL });
    await open.click();
    await open.click();
    await expect.poll(() => credentialDrops.requests).toBe(2);
    let releaseFirst = (): void => undefined;
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const stubbed = window.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== "/api/jobs/config" || configReads.length > 0)
        return stubbed(input, init);
      configReads.push("first");
      return first.then(
        () =>
          new Response(JSON.stringify(named("First Read")), {
            headers: { "Content-Type": "application/json" },
          }),
      );
    });
    releaseDrops();
    const name = page.getByRole("textbox", { name: /name/i }).first();
    await expect.element(name).toHaveValue("Second Read");
    expect(configReads).toHaveLength(2);
    releaseFirst();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect.element(name).toHaveValue("Second Read");
    await expect
      .element(page.getByRole("button", { name: CLOSE_CONFIGURATION_LABEL }))
      .toBeEnabled();
  });

  test("a mount holding no configuration says so and keeps authoring here", async () => {
    stubConfigRoute({
      status: 200,
      body: {
        configured: true,
        present: false,
        carriedThrough: [],
        warnings: [],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL }).click();
    await expect
      .element(page.getByText(NO_CONFIGURATION_IN_FOLDER).first())
      .toBeInTheDocument();
  });

  test("an opened configuration reports both notices by setting name", async () => {
    stubConfigRoute({
      status: 200,
      body: {
        configured: true,
        present: true,
        document: CONFIG_DOCUMENT,
        carriedThrough: ["added_setting"],
        warnings: ["connection.server.password"],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL }).click();
    await expect
      .element(page.getByText("Configuration opened").first())
      .toBeInTheDocument();
    await expect.element(page.getByText(/added_setting/)).toBeInTheDocument();
    await expect
      .element(page.getByText(/connection\.server\.password/))
      .toBeInTheDocument();
  });

  // The run uses the folders the file names, so a console with no shared
  // folder of its own runs it.
  test("a shared-folder file opens to run with no folder mounted here", async () => {
    stubConfigRoute({
      status: 200,
      body: {
        configured: true,
        present: true,
        document: {
          channel: "filedrop",
          linkageTerms: CONFIG_DOCUMENT.linkageTerms,
        },
        carriedThrough: [],
        warnings: [],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL }).click();
    await expect
      .element(page.getByText("Configuration opened").first())
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/this console has none mounted/))
      .not.toBeInTheDocument();
  });

  test("a refusal shows the console's own text and offers no partial form", async () => {
    const error =
      "The alcove.yaml in your working folder is not an Alcove exchange " +
      "configuration. Check the file, then open it again.";
    stubConfigRoute({ status: 400, body: { error } });
    app.render(createElement(ConsoleInviterScreen));
    await page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL }).click();
    await expect
      .element(page.getByText("This configuration cannot be opened").first())
      .toBeInTheDocument();
    await expect.element(page.getByText(error).first()).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Configuration opened");
  });
});

describe("what alcove check finds in the opened configuration", () => {
  const SHARED_FOLDER_MISSING: CheckProblem = {
    setting: "connection.path",
    cause: { kind: "folderMissing", path: "/srv/exchange" },
    remedy: { kind: "mountFolder", folder: "/srv/exchange" },
  };
  const FOUND = /connection\.path: There is no folder at \/srv\/exchange\./;
  const BODY = openedBody({
    channel: "filedrop",
    linkageTerms: CONFIG_DOCUMENT.linkageTerms,
    metadata: STATED_COLUMNS,
  });
  const start = () =>
    page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL });

  /** An answer of `body` that waits for the returned release. */
  function heldAnswer(body: unknown): () => void {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    checkRoute.answers.push(() =>
      gate.then(() => new Response(JSON.stringify(body))),
    );
    return () => release();
  }

  async function toReview(): Promise<void> {
    await commitFile();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
  }

  test("a problem is shown with its remedy on the file step and beside Start, which stays available", async () => {
    stubConfigRoute(
      { status: 200, body: BODY },
      { check: checkBody([SHARED_FOLDER_MISSING]), files: [CLIENTS_FILE] },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await expect.element(page.getByText(FOUND)).toBeInTheDocument();
    await expect
      .element(page.getByText(/To fix, mount \/srv\/exchange so this process/))
      .toBeInTheDocument();
    await expect
      .element(page.getByTestId("mounted-configuration-announcement"))
      .toHaveTextContent(configurationProblemsTitle(1));
    await toReview();
    await expect.element(page.getByText(FOUND)).toBeInTheDocument();
    await expect.element(start()).toBeEnabled();
  });

  test("each setting a run does not use is a warning on the file step alone, and Start stays available", async () => {
    const MESSAGES = ["authentication.expires is not used.", "Remove it."];
    stubConfigRoute(
      { status: 200, body: BODY },
      {
        check: {
          ...checkBody(),
          warnings: MESSAGES.map((message) => ({
            setting: "authentication.expires",
            message,
          })),
        },
        files: [CLIENTS_FILE],
      },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    for (const message of MESSAGES)
      await expect.element(page.getByText(message)).toBeInTheDocument();
    await expect
      .element(page.getByTestId("mounted-configuration-announcement"))
      .toHaveTextContent("What this configuration needs from you");
    await toReview();
    await expect.element(start()).toBeEnabled();
    expect(page.getByText(MESSAGES[0]).elements()).toHaveLength(0);
  });

  const SIGNED_BODY = openedBody({
    channel: "filedrop",
    linkageTerms: CONFIG_DOCUMENT.linkageTerms,
    metadata: STATED_COLUMNS,
    signing: { mode: "certificate" },
  });
  const KEY_MISSING =
    /signing\.identity_file: There is no file at .*alcove-signing-identity\.json\./;

  const REPORTS = [
    ["in the container", { configured: false }, "/run/signing/"],
    ["on Windows", { configured: false, onWindows: true }, "C:\\alcove\\"],
  ] as const;

  test.each(REPORTS)(
    "%s, a check of a signing file that names no key is said to be clean",
    async (_name, rendezvous) => {
      stubConfigRoute(
        { status: 200, body: SIGNED_BODY },
        {
          files: [CLIENTS_FILE],
          rendezvous,
          check: checkBody([], { mode: "certificate" }),
        },
      );
      app.render(createElement(ConsoleInviterScreen));
      await openConfiguration();
      await expect
        .element(page.getByText(CONFIGURATION_CHECK_CLEAN))
        .toBeInTheDocument();
    },
  );

  test.each(REPORTS)(
    "%s, a missing default signing key is shown on the file step and beside Start",
    async (_name, rendezvous, folder) => {
      stubConfigRoute(
        { status: 200, body: SIGNED_BODY },
        {
          files: [CLIENTS_FILE],
          rendezvous,
          check: checkBody(
            [
              {
                setting: "signing.identity_file",
                cause: {
                  kind: "fileMissing",
                  path: `${folder}alcove-signing-identity.json`,
                },
                remedy: { kind: "runCommand", command: ["alcove", "signing"] },
              },
            ],
            { mode: "certificate" },
          ),
        },
      );
      app.render(createElement(ConsoleInviterScreen));
      await openConfiguration();
      await expect.element(page.getByText(KEY_MISSING)).toBeInTheDocument();
      await toReview();
      await expect.element(page.getByText(KEY_MISSING)).toBeInTheDocument();
    },
  );

  test("the settings show before the check answers", async () => {
    stubConfigRoute({ status: 200, body: BODY });
    const release = heldAnswer(checkBody());
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await expect
      .element(page.getByText(CONFIGURATION_CHECK_RUNNING))
      .toBeInTheDocument();
    release();
    await expect
      .element(page.getByText(CONFIGURATION_CHECK_CLEAN))
      .toBeInTheDocument();
  });

  test("a start before the check answers saves the settings, and the run is refused over the key file", async () => {
    stubConfigRoute(
      { status: 200, body: BODY },
      { files: [CLIENTS_FILE], createRefusal: "mounted-key-file-absent" },
    );
    heldAnswer(KEYLESS_CHECK);
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await toReview();
    await start().click();
    await vi.waitFor(() => expect(writes).toEqual(["save", "create"]));
  });

  test("a check that fails says so and withholds nothing", async () => {
    stubConfigRoute({ status: 200, body: BODY }, { files: [CLIENTS_FILE] });
    checkRoute.answers.push(() =>
      Promise.resolve(new Response(null, { status: 500 })),
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await expect
      .element(page.getByText(CONFIGURATION_CHECK_NOT_RUN).last())
      .toBeInTheDocument();
    await toReview();
    await expect
      .element(page.getByText(CONFIGURATION_CHECK_NOT_RUN))
      .toBeInTheDocument();
    await expect.element(start()).toBeEnabled();
  });

  test("a late answer for an earlier open is dropped, and its request given up", async () => {
    stubConfigRoute({ status: 200, body: BODY });
    const release = heldAnswer(checkBody([SHARED_FOLDER_MISSING]));
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await vi.waitFor(() => expect(checkRoute.signals).toHaveLength(1));
    await page.getByRole("button", { name: CLOSE_CONFIGURATION_LABEL }).click();
    expect(checkRoute.signals[0].aborted).toBe(true);
    await openConfiguration();
    await expect
      .element(page.getByText(CONFIGURATION_CHECK_CLEAN))
      .toBeInTheDocument();
    release();
    await flushPendingUpdates();
    await expect.element(page.getByText(FOUND)).not.toBeInTheDocument();
    await expect
      .element(page.getByText(CONFIGURATION_CHECK_CLEAN))
      .toBeInTheDocument();
  });

  test.each([
    ["save", "Save changes to alcove.yaml"],
    ["made terms update", MAKE_TERMS_UPDATE_LABEL],
  ])(
    "after a %s, a clean check is not repeated before the file's new check answers",
    async (_write, label) => {
      stubConfigRoute({ status: 200, body: BODY }, { files: [CLIENTS_FILE] });
      app.render(createElement(ConsoleInviterScreen));
      await openConfiguration();
      await expect
        .element(page.getByText(CONFIGURATION_CHECK_CLEAN))
        .toBeInTheDocument();
      const release = heldAnswer(checkBody());
      await toReview();
      await page.getByRole("button", { name: label, exact: true }).click();
      await vi.waitFor(() => expect(checkRoute.signals).toHaveLength(2));
      window.history.back();
      window.history.back();
      await expect
        .element(page.getByText(CONFIGURATION_CHECK_RUNNING))
        .toBeInTheDocument();
      expect(app.container.textContent).not.toContain(
        CONFIGURATION_CHECK_CLEAN,
      );
      release();
      await expect
        .element(page.getByText(CONFIGURATION_CHECK_CLEAN))
        .toBeInTheDocument();
    },
  );

  test("a save runs the check again", async () => {
    stubConfigRoute({ status: 200, body: BODY }, { files: [CLIENTS_FILE] });
    checkRoute.answers.push(() =>
      Promise.resolve(
        new Response(JSON.stringify(checkBody([SHARED_FOLDER_MISSING]))),
      ),
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await toReview();
    await expect.element(page.getByText(FOUND)).toBeInTheDocument();
    await page
      .getByRole("button", { name: "Save changes to alcove.yaml" })
      .click();
    await expect.element(page.getByText(FOUND)).not.toBeInTheDocument();
    expect(checkRoute.signals).toHaveLength(2);
  });
});

/** What a save of a configuration whose run is withheld says of edited terms. */
const EDITED_TERMS_LEFT_OUT = termsNotSavedLine({
  reopenRefused: false,
  runWithheld: true,
  termsEdited: true,
  placedInPart: false,
});

async function reviewKeylessWebrtcRun(): Promise<void> {
  stubConfigRoute(
    {
      status: 200,
      body: {
        ...(openedBody({
          channel: "webrtc",
          signalingServer: "wss://signal.example.org/api/",
          linkageTerms: CONFIG_DOCUMENT.linkageTerms,
          metadata: STATED_COLUMNS,
        }) as Record<string, unknown>),
      },
    },
    {
      check: KEYLESS_CHECK,
      files: [CLIENTS_FILE],
      sftp: {
        configured: true,
        host: "sftp.partner.example",
        port: 22,
        path: "/exchange",
      },
    },
  );
  app.render(createElement(ConsoleInviterScreen));
  await openConfiguration();
  await expect
    .element(
      page
        .getByText(/Your folder has no \.alcove\.key for this configuration/)
        .first(),
    )
    .toBeInTheDocument();
  await commitFile();
  await page
    .getByRole("button", { name: "Continue to matching & sharing" })
    .click();
  await page
    .getByRole("button", { name: "Continue to review & create" })
    .click();
  await expect
    .element(page.getByText(/without a usable \.alcove\.key beside it/).first())
    .toBeInTheDocument();
  expect(serverAddresses).toEqual([]);
  await expect
    .element(page.getByText(/WebRTC connection as your file states it/))
    .toBeInTheDocument();
  await expect
    .element(disclosureToggle(/Connection tuning/))
    .not.toBeInTheDocument();
}

/** Change who receives the matched results, a term the partner holds, and
 * return to the review step. */
async function changeTerms(): Promise<void> {
  const direction = page.getByLabelText("Who receives the matched results");
  await page.getByRole("button", { name: "Change results go to" }).click();
  const opened = (direction.element() as HTMLSelectElement).value;
  await userEvent.selectOptions(
    direction,
    opened === "inviter" ? "partner" : "inviter",
  );
  await page
    .getByRole("button", { name: "Continue to review & create" })
    .click();
}

// The open configuration is an input to the file step for as long as it is open,
// and the draft is derived from it at every commit -- the screen's own effect,
// driven here rather than transcribed by a unit test.
describe("the open configuration over the files it is derived across", () => {
  test("the column it sends is sent again after a void", async () => {
    stubConfigRoute(
      {
        status: 200,
        body: openedBody({ ...CONFIG_DOCUMENT, metadata: SENDING_COLUMNS }),
      },
      { files: [CLIENTS_FILE] },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await commitFile();

    // A delimiter change re-reads the file, so the commit made under the old
    // one is voided and the file is committed again once read.
    await userEvent.selectOptions(
      page.getByLabelText("How your file separates fields"),
      "Semicolon",
    );
    await expect.element(page.getByText("Selected")).toBeInTheDocument();

    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await expect
      .element(
        page.getByLabelText(
          `How ${isolatedColumnName("program_code")} is used`,
        ),
      )
      .toHaveValue("payload");
  });

  /** What the step's region for what an edit changed says to a screen reader,
   * undefined where the step is not shown. */
  const editNotice = () => {
    const region = document
      .querySelector(
        'table ~ p[aria-live="polite"], div:has(> table) ~ p[aria-live="polite"]',
      )
      ?.cloneNode(true) as Element | undefined;
    region?.querySelectorAll("[aria-hidden]").forEach((part) => part.remove());
    return region?.textContent;
  };
  const problemsListed = () =>
    Array.from(
      document.querySelectorAll('section[aria-label="Problems"] button'),
      (problem) => problem.textContent,
    );

  /** Open `document` over the clients file and go to its columns. */
  async function openOnColumns(
    document: Record<string, unknown>,
    coverage?: unknown,
  ): Promise<void> {
    stubConfigRoute(
      { status: 200, body: openedBody({ ...CONFIG_DOCUMENT, ...document }) },
      { files: [CLIENTS_FILE], ...(coverage !== undefined && { coverage }) },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await commitFile();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await expect.poll(editNotice).toBe("");
    expect(problemsListed()).toEqual([]);
  }

  test("the first edit says the problem it raises beside a blank column, which has its own region, and undoing it says none", async () => {
    await openOnColumns(
      { metadata: SENDING_COLUMNS },
      {
        rates: [
          { output: "dob", input: "dob", total: 2, produced: 0, rate: 0 },
          {
            output: "date_of_birth",
            input: "dob",
            total: 2,
            produced: 0,
            rate: 0,
          },
        ],
      },
    );
    const receives = page.getByLabelText("Who receives the matched results");
    await receives.selectOptions("inviter");
    await expect.poll(problemsListed).toHaveLength(2);
    const [problem, blank] = problemsListed();
    expect(problem).toContain("you chose that only you receive");
    expect(blank).toMatch(/^Column ".*" produces no date of birth in any row/);
    await expect
      .element(page.getByTestId("blank-columns-announcement"))
      .toHaveTextContent(`Problem: ${blank}`);
    await expect
      .poll(editNotice)
      .toBe(
        `A problem above must be resolved before you can start the exchange. The problem: ${problem}`,
      );

    await receives.selectOptions("both");
    await expect.poll(problemsListed).toEqual([]);
    expect(editNotice()).toBe("");
  });

  test("an edit that puts the file's terms back says no problem, since the page lists none", async () => {
    const terms = CONFIG_DOCUMENT.linkageTerms;
    await openOnColumns({
      linkageTerms: { ...terms, algorithm: "psi-c" },
      metadata: SENDING_COLUMNS,
    });
    const method = (name: string) => page.getByRole("radio", { name });
    await method("Reveal the matched identifiers (standard)").click();
    await expect
      .element(method("Reveal the matched identifiers (standard)"))
      .toBeChecked();
    expect(problemsListed()).toEqual([]);
    await method("Reveal only the count (psi-c)").click();
    await expect.element(method("Reveal only the count (psi-c)")).toBeChecked();
    expect(problemsListed()).toEqual([]);
    expect(editNotice()).toBe("");
  });

  test("a webrtc configuration with no usable key file beside it is saved back and its run held", async () => {
    await reviewKeylessWebrtcRun();
    await changeTerms();
    await page
      .getByRole("button", { name: "Save changes to alcove.yaml" })
      .click();
    await expect
      .element(page.getByText(CONFIGURATION_SAVED).first())
      .toBeInTheDocument();
    await expect
      .element(page.getByText(EDITED_TERMS_LEFT_OUT))
      .toBeInTheDocument();
    expect(savedBodies).toHaveLength(1);
    expect(savedBodies[0]).toMatchObject({ signing: { mode: "none" } });
    expect(savedBodies[0]).not.toHaveProperty("linkageTerms");
    expect(savedBodies[0]).not.toHaveProperty("metadata");
    expect(savedBodies[0]).not.toHaveProperty("standardization");
    expect(savedBodies[0]).not.toHaveProperty("connection");

    await openDisclosure(/Receipts and record keeping/);
    await userEvent.fill(
      page.getByLabelText("Retention note", { exact: true }),
      "Destroyed after 90 days.",
    );
    await expect
      .element(page.getByText(CONFIGURATION_SAVED).first())
      .not.toBeInTheDocument();
  });

  test("a plain save with no terms edit says nothing of the terms", async () => {
    await reviewKeylessWebrtcRun();
    await page
      .getByRole("button", { name: "Save changes to alcove.yaml" })
      .click();
    await expect
      .element(page.getByText(CONFIGURATION_SAVED).first())
      .toBeInTheDocument();
    expect(document.body.textContent).not.toContain(EDITED_TERMS_LEFT_OUT);
  });

  test("an sftp configuration with no usable key file beside it is saved back without its changed terms, which the step says", async () => {
    stubConfigRoute(
      {
        status: 200,
        body: openedBody({ ...CONFIG_DOCUMENT, metadata: STATED_COLUMNS }),
      },
      { check: KEYLESS_CHECK, files: [CLIENTS_FILE] },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await commitFile();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(
        page.getByText(/without a usable \.alcove\.key beside it/).first(),
      )
      .toBeInTheDocument();
    const save = page.getByRole("button", {
      name: "Save changes to alcove.yaml",
    });
    await save.click();
    await expect.element(page.getByText(SETTINGS_SAVED)).toBeInTheDocument();
    expect(page.getByText(EDITED_TERMS_LEFT_OUT).query()).toBeNull();

    await changeTerms();
    await save.click();
    await expect
      .element(page.getByText(EDITED_TERMS_LEFT_OUT))
      .toBeInTheDocument();
    expect(savedBodies).toEqual([{}, {}]);
  });

  test("a webrtc configuration's save and make a terms update sends the changed terms, which its plain save never does", async () => {
    await reviewInPlaceRun();
    await changeTerms();
    await expect
      .element(page.getByText(EDITED_TERMS_TITLE).first())
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: SAVE_AND_MAKE_TERMS_UPDATE_LABEL })
      .click();
    await expect
      .element(page.getByRole("button", { name: "Show full update" }))
      .toBeInTheDocument();
    expect(savedBodies).toHaveLength(1);
    expect(savedBodies[0]).toMatchObject({
      linkageTerms: { identity: "County Health" },
    });
    expect(termsUpdateAnswer.requests).toBe(1);
  });

  test("a refused save of a held run shows the refusal escaped", async () => {
    const refusal = "Change\u202e them\u200b.";
    stubConfigRoute(
      {
        status: 200,
        body: {
          ...(openedBody({
            channel: "webrtc",
            signalingServer: "wss://signal.example.org/api/",
            linkageTerms: CONFIG_DOCUMENT.linkageTerms,
            metadata: STATED_COLUMNS,
          }) as Record<string, unknown>),
        },
      },
      {
        check: KEYLESS_CHECK,
        files: [CLIENTS_FILE],
        saveRefusal: { error: refusal },
      },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await commitFile();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await page
      .getByRole("button", { name: "Save changes to alcove.yaml" })
      .click();
    await expect
      .element(page.getByText(sanitizeForDisplay(refusal), { exact: true }))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("\u202e");
    expect(app.container.textContent).not.toContain("\u200b");
  });

  /** The relay an in-place webrtc configuration states: none unless
   * `relayTurnUrls` names its TURN urls, and no `connection.allowed_relays`
   * unless `allowedRelays` is set. */
  interface InPlaceRelay {
    relayTurnUrls: Array<string>;
    relayRegistrarNamed?: true;
    allowedRelays?: Array<string>;
    ownRelay?: DisclosedOwnRelay;
  }

  /** The body the console answers a read of the in-place webrtc configuration
   * with, signed or not, and stating `relay`. */
  function inPlaceBody(
    signing?: {
      mode?: "certificate" | "none";
      inPlaceSigningIdentity?: unknown;
      partnerFingerprint?: string;
    },
    relay: InPlaceRelay = { relayTurnUrls: [] },
  ): Record<string, unknown> {
    return {
      ...(openedBody({
        channel: "webrtc",
        signalingServer: "wss://signal.example.org/api/",
        ...(relay.relayTurnUrls.length > 0
          ? { relayTurnUrls: relay.relayTurnUrls }
          : {}),
        ...(relay.allowedRelays !== undefined
          ? { allowedRelays: relay.allowedRelays }
          : {}),
        ...(relay.ownRelay !== undefined ? { ownRelay: relay.ownRelay } : {}),
        linkageTerms: CONFIG_DOCUMENT.linkageTerms,
        metadata: STATED_COLUMNS,
        ...(signing !== undefined
          ? {
              signing: {
                mode: signing.mode ?? "certificate",
                ...(signing.partnerFingerprint !== undefined
                  ? { partnerFingerprint: signing.partnerFingerprint }
                  : {}),
              },
            }
          : {}),
      }) as Record<string, unknown>),
      ...(relay.relayRegistrarNamed === true
        ? { relayRegistrarNamed: true }
        : {}),
      ...(signing?.inPlaceSigningIdentity !== undefined
        ? { inPlaceSigningIdentity: signing.inPlaceSigningIdentity }
        : {}),
    };
  }

  /** Open a webrtc configuration, stating no relay unless `relay` names its
   * TURN urls, and reach its review step. `afterSave` is what the file reads
   * as once the start's save wrote it. */
  async function reviewInPlaceRun(
    refusals: {
      saveRefusal?: { error: string; reason?: string; detail?: string };
      saveAnswer?: { written: true; reopened: Record<string, unknown> };
      saveAnswerLost?: true;
      createRefusal?: string;
      secretsEntries?: Array<{ name: string; kind: "dir" | "file" }>;
      rendezvous?: unknown;
      runError?: object;
      jobStatus?: "failed";
      jobId?: string;
      runLost?: boolean;
      busyFrom?: number;
      recordCreatedAt?: string;
      runConfiguration?: RunConfiguration;
      afterTrust?: unknown;
      afterApply?: unknown;
      otherSettings?: Array<OtherSetting>;
      configShow?: unknown;
    } = {},
    signing?: Parameters<typeof inPlaceBody>[0],
    afterSave?: Parameters<typeof inPlaceBody>[0],
    relay: InPlaceRelay = { relayTurnUrls: [] },
  ): Promise<void> {
    stubConfigRoute(
      { status: 200, body: inPlaceBody(signing, relay) },
      {
        files: [CLIENTS_FILE],
        ...refusals,
        ...(afterSave !== undefined
          ? { afterSave: inPlaceBody(afterSave, relay) }
          : {}),
      },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    if (relay.relayRegistrarNamed === true)
      await expect
        .element(page.getByText(RELAY_ENROLLMENT_NOTICE).first())
        .toBeInTheDocument();
    await commitFile();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
  }

  /** Open a webrtc configuration naming a coordination server, whose other
   * settings are that server's name and the run's timeout, and enter
   * `host` for the first. A save answers the file opened again. */
  async function editOtherHost(host: string): Promise<void> {
    const shown = (value: string) => ({
      present: true,
      settings: [
        { key: "connection.channel", source: "file", value: "webrtc" },
        { key: "connection.server.host", source: "file", value },
      ],
    });
    const { document, ...reopened } = inPlaceBody();
    stubConfigRoute(
      { status: 200, body: inPlaceBody() },
      {
        files: [CLIENTS_FILE],
        otherSettings: [
          {
            name: "connection.server.host",
            channels: ["webrtc"],
            forms: [{ kind: "text" }],
            help: "The server both parties connect through.",
          },
          {
            name: "connection.options.peer_timeout_ms",
            channels: ["webrtc"],
            forms: [{ kind: "integer", minimum: 1 }],
            help: "How long a run waits.",
          },
          {
            name: "connection.path",
            channels: ["filedrop"],
            forms: [{ kind: "text" }],
            help: "The shared folder.",
          },
        ],
        configShow: shown("signal.example.org"),
        configShowAfterSave: shown(host),
        saveAnswer: {
          written: true,
          reopened: {
            ...reopened,
            document: {
              ...(document as Record<string, unknown>),
              signalingServer: `wss://${host}/api/`,
            },
          },
        },
      },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await commitFile();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    expect(
      page.getByRole("button", { name: "Save changes to alcove.yaml" }).query(),
    ).toBeNull();
    await openDisclosure(/^Other settings in alcove\.yaml/);
    await openDisclosure(/^Server/);
    await expect
      .element(page.getByLabelText("connection.server.host", { exact: true }))
      .toHaveValue("signal.example.org");
    await page
      .getByLabelText("connection.server.host", { exact: true })
      .fill(host);
  }

  test("a webrtc configuration's other setting is saved on its own, and the step then shows the file as it is", async () => {
    await editOtherHost("signal2.example.org");
    await page
      .getByRole("button", { name: "Save changes to alcove.yaml" })
      .click();
    await expect.element(page.getByText(SETTINGS_SAVED)).toBeInTheDocument();
    expect(savedBodies).toHaveLength(1);
    expect(savedBodies[0]).toMatchObject({
      otherSettings: { "connection.server.host": "signal2.example.org" },
    });
    await expect
      .element(page.getByText("wss://signal2.example.org/api/"))
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText("connection.server.host", { exact: true }))
      .toHaveValue("signal2.example.org");
    await expect
      .element(page.getByLabelText("connection.server.host", { exact: true }))
      .toHaveAccessibleDescription(/Set in alcove\.yaml\.$/);
    await expect.element(page.getByText(SETTINGS_SAVED)).toBeInTheDocument();
    expect(page.getByText("connection.path").query()).toBeNull();
  });

  test("starting the exchange saves an edited other setting first", async () => {
    await editOtherHost("signal2.example.org");
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(writes).toEqual(["save", "create"]);
    expect(savedBodies[0]).toMatchObject({
      otherSettings: { "connection.server.host": "signal2.example.org" },
    });
  });

  test("an edited other setting's save waits while a save and make a terms update is saving", async () => {
    await editOtherHost("signal2.example.org");
    await changeTerms();
    const save = page.getByRole("button", {
      name: "Save changes to alcove.yaml",
    });
    await expect.element(save).toBeEnabled();
    const release = holdSave();
    await page
      .getByRole("button", { name: SAVE_AND_MAKE_TERMS_UPDATE_LABEL })
      .click();
    await expect.poll(() => savedBodies.length).toBe(1);
    await expect.element(save).toBeDisabled();
    release();
    await expect
      .element(page.getByRole("button", { name: "Show full update" }))
      .toBeInTheDocument();
    expect(savedBodies).toHaveLength(1);
  });

  test("a value an other setting cannot take holds the save and the start until it is corrected", async () => {
    await editOtherHost("signal2.example.org");
    await openDisclosure(/^Timeouts and retries/);
    const timeout = page.getByLabelText("connection.options.peer_timeout_ms", {
      exact: true,
    });
    await timeout.fill("soon");
    for (const name of [
      "Save changes to alcove.yaml",
      START_OPENED_EXCHANGE_LABEL,
    ])
      await expect.element(page.getByRole("button", { name })).toBeDisabled();
    await expect
      .element(
        page
          .getByText("Correct the other settings in alcove.yaml above", {
            exact: false,
          })
          .first(),
      )
      .toBeInTheDocument();
    await timeout.fill("60000");
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeEnabled();
  });

  test("a webrtc configuration stating no relay is saved and then run in place", async () => {
    await reviewInPlaceRun();
    const sidePanel = page.getByRole("complementary", {
      name: "This exchange",
    });
    await expect.element(sidePanel).toMatchTextContent("How it runs");
    await expect.element(sidePanel).not.toMatchTextContent("Expires");
    await expect
      .element(page.getByRole("radio", { name: /Over WebRTC, run here/ }))
      .toBeChecked();
    await expect
      .element(page.getByText("wss://signal.example.org/api/", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(OPENED_SIGNALING_SERVER_NOTE))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Change address or relay" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText(OPENED_EXCHANGE_RUNS_IN_PLACE).first())
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(/WebRTC connection as your file states it/).first(),
      )
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(writes).toEqual(["save", "create"]);
    expect(savedBodies[0]).not.toHaveProperty("linkageTerms");
    expect(createdBodies[0]).toMatchObject({
      channel: "webrtc",
      mountedConfigurationOpened: true,
    });
    expect(createdBodies[0]).not.toHaveProperty("signalingServer");
    expect(createdBodies[0]).not.toHaveProperty("sharedSecret");
    expect(serverAddresses).toEqual([]);
  });

  test.each([
    { keyStoreNamed: false, named: true },
    { keyStoreNamed: true, named: false },
  ])(
    "a no-show of an opened configuration names an older key file unless the file names a key store ($keyStoreNamed)",
    async ({ keyStoreNamed, named }) => {
      expectConsole("error", "RelayedTerminalError: no partner came");
      await reviewInPlaceRun({
        runConfiguration: { openedConfiguration: { keyStoreNamed } },
        runError: {
          v: 1,
          type: "error",
          category: "exchange",
          message: "no partner came",
          cause: {
            kind: "partner-never-arrived",
            channel: "webrtc",
            waitedMs: 90_000,
          },
        },
      });
      await page
        .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
        .click();
      await expect
        .element(page.getByText("Your partner did not arrive"))
        .toBeInTheDocument();
      expect(
        app.container.textContent.includes(OLDER_KEY_FILE_NO_SHOW_REMEDY),
      ).toBe(named);
    },
  );

  const OPENED_RUN: RunConfiguration = {
    openedConfiguration: { keyStoreNamed: false },
  };
  const TERMS_CHANGED = {
    v: 1,
    type: "error",
    category: "config",
    message: "the terms changed",
    termsChange: {
      proposalWritten: true,
      received: { added: ["enrollment_date"], removed: [] },
      otherTerms: [],
    },
  };

  const { pinned, presented } = CERTIFICATE_REFUSED.partnerCertificate;
  /** A signed file that pins the key the run refused another for, and what it
   * reads as once that other is trusted. */
  const PINNED = { partnerFingerprint: pinned };
  const afterTrust = inPlaceBody({ partnerFingerprint: presented });

  const FILE_KEYS = CONFIG_DOCUMENT.linkageTerms.linkageKeys;
  /** What the opened file reads as once the partner's terms, which hold one
   * matching key fewer, are applied to it. */
  const afterApply = {
    ...inPlaceBody(),
    document: {
      ...(inPlaceBody().document as Record<string, unknown>),
      linkageTerms: {
        ...CONFIG_DOCUMENT.linkageTerms,
        linkageKeys: FILE_KEYS.slice(1),
      },
    },
  };
  const keyCount = (count: number) =>
    page.getByText(`${count} keys, tried in order`);

  /** Release a held apply, and expect the review step to show the new terms
   * whenever it offers `start`, however briefly. */
  async function expectNewTermsBeforeStart(
    release: () => void,
    start: ReturnType<typeof page.getByRole>,
  ): Promise<void> {
    await expect.element(keyCount(FILE_KEYS.length)).toBeInTheDocument();
    await expect.element(start).toBeDisabled();
    const shownWithStart = new Set<string | undefined>();
    const observer = new MutationObserver(() => {
      const button = start.query();
      if (button instanceof HTMLButtonElement && !button.disabled)
        shownWithStart.add(
          /\d+ keys, tried in order/.exec(app.container.textContent)?.[0],
        );
    });
    observer.observe(app.container, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    onTestFinished(() => observer.disconnect());
    release();
    await expect.element(start).toBeEnabled();
    await expect.element(keyCount(FILE_KEYS.length - 1)).toBeInTheDocument();
    expect([...shownWithStart]).toEqual([
      `${FILE_KEYS.length - 1} keys, tried in order`,
    ]);
  }

  /** Create this party's signing key, which a signed run waits for. */
  async function createSigningKey(): Promise<void> {
    await openDisclosure(/Receipts and record keeping/);
    await page
      .getByRole("button", { name: "Create or show my fingerprint" })
      .click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
  }

  /** Expect the receipts card to name `fingerprint` as the pin on file. */
  async function expectPinShown(fingerprint: string): Promise<void> {
    await expect
      .element(page.getByText(`(signing.partner_fingerprint): ${fingerprint}.`))
      .toBeInTheDocument();
  }

  /** Start a run of the opened configuration, which stops on a change to the
   * partner's terms, or on `runError`; the start's button. */
  async function stopRun(runError: object = TERMS_CHANGED) {
    expectConsole(
      "error",
      runError === TERMS_CHANGED
        ? `RelayedTerminalError: ${TERMS_CHANGED.message}`
        : `RelayedSelfExplainingError: ${CERTIFICATE_REFUSED.message}`,
    );
    await reviewInPlaceRun(
      { runConfiguration: OPENED_RUN, runError, afterTrust, afterApply },
      runError === CERTIFICATE_REFUSED ? PINNED : undefined,
    );
    if (runError === CERTIFICATE_REFUSED) await createSigningKey();
    const start = page.getByRole("button", {
      name: START_OPENED_EXCHANGE_LABEL,
    });
    await start.click();
    return start;
  }

  test("starting over while a run's terms apply is unanswered holds the start, and the lost answer keeps it held", async () => {
    const start = await stopRun();
    const release = holdAnswers(proposalApplyHold);
    proposalApplyAnswer.status = 500;
    await page.getByRole("button", { name: APPLY_TERMS_LABEL }).click();
    const reads = configReads.length;
    await page.getByRole("button", { name: "Start over" }).click();
    await vi.waitFor(() => expect(configReads).toHaveLength(reads + 1));
    await flushPendingUpdates();
    const busy = page.getByText(CONFIGURATION_BUSY_HOLD).last();
    await expect.element(busy).toBeInTheDocument();
    await expect.element(start).toBeDisabled();

    release();
    const { title } = UNCONFIRMED_WRITE_ALERTS["terms-proposal"];
    await expect.element(page.getByText(title).first()).toBeInTheDocument();
    await expect.element(busy).not.toBeInTheDocument();
    await expect.element(start).toBeDisabled();
    expect(configReads).toHaveLength(reads + 1);

    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect.element(start).toBeEnabled();
    expect(createdBodies).toHaveLength(1);
  });

  test("starting over from a run whose terms apply was not confirmed reads the file only once the operator opens it", async () => {
    const start = await stopRun();
    proposalApplyAnswer.status = 500;
    await page.getByRole("button", { name: APPLY_TERMS_LABEL }).click();
    await expect
      .element(page.getByText(/did not confirm that their terms were applied/))
      .toBeInTheDocument();
    const reads = configReads.length;

    await page.getByRole("button", { name: "Start over" }).click();
    const { title } = UNCONFIRMED_WRITE_ALERTS["terms-proposal"];
    await expect.element(page.getByText(title).first()).toBeInTheDocument();
    await expect.element(start).toBeDisabled();
    expect(configReads.length).toBe(reads);

    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect.element(page.getByText(title).first()).not.toBeInTheDocument();
    await expect.element(start).toBeEnabled();
    expect(configReads.length).toBe(reads + 1);
  });

  /** What a stopped run's step offers to write is held, with the reason. */
  async function expectRewriteHeld(label: string): Promise<void> {
    const rewrite = page.getByRole("button", { name: label });
    await expect.element(rewrite).toBeDisabled();
    await expect
      .element(rewrite)
      .toHaveAccessibleDescription(UNCONFIRMED_WRITE_HOLD);
    await rewrite.click({ force: true });
    await flushPendingUpdates();
  }

  test("an unconfirmed apply of a run's proposal is not sent again before the file is opened", async () => {
    await stopRun();
    proposalApplyAnswer.status = 500;
    await page.getByRole("button", { name: APPLY_TERMS_LABEL }).click();
    await expect
      .element(page.getByText(/did not confirm that their terms were applied/))
      .toBeInTheDocument();
    await expectRewriteHeld(APPLY_TERMS_LABEL);
    expect(runRewriteRequests).toEqual(["apply-terms"]);
  });

  test("an unconfirmed trust of a run's refused certificate holds the start until the operator opens the file, which then shows the new pin", async () => {
    const start = await stopRun(CERTIFICATE_REFUSED);
    certificateTrustAnswer.status = 500;
    await page
      .getByRole("button", { name: TRUST_PRESENTED_FINGERPRINT_LABEL })
      .click();
    await expect
      .element(page.getByText(TRUST_NOT_CONFIRMED, { exact: true }))
      .toBeInTheDocument();
    await expectRewriteHeld(TRUST_PRESENTED_FINGERPRINT_LABEL);
    expect(runRewriteRequests).toEqual(["trust"]);
    const reads = configReads.length;

    await page.getByRole("button", { name: "Start over" }).click();
    const { title } = UNCONFIRMED_WRITE_ALERTS["partner-certificate"];
    await expect.element(page.getByText(title).first()).toBeInTheDocument();
    await expect.element(start).toBeDisabled();
    await expectPinShown(pinned);
    expect(configReads).toHaveLength(reads);

    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expectPinShown(presented);
    await expect.element(page.getByText(title).first()).not.toBeInTheDocument();
    await expect.element(start).toBeEnabled();
    expect(createdBodies).toHaveLength(1);
  });

  test.each<{ name: string; runError: object; label: string }>([
    {
      name: "an apply of its proposal",
      runError: TERMS_CHANGED,
      label: APPLY_TERMS_LABEL,
    },
    {
      name: "a trust of its partner's certificate",
      runError: CERTIFICATE_REFUSED,
      label: TRUST_PRESENTED_FINGERPRINT_LABEL,
    },
  ])(
    "after a review step's update is not confirmed, a stopped run's step holds $name, and the configuration can still be closed",
    async ({ runError, label }) => {
      const start = await stopRun(runError);
      const rewrite = page.getByRole("button", { name: label });
      await expect.element(rewrite).toBeEnabled();
      window.history.back();
      await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("update");
      await loseTermsApply();
      window.history.forward();
      await expect.element(start).not.toBeInTheDocument();
      await expectRewriteHeld(label);
      expect(runRewriteRequests).toEqual([]);

      await page.getByRole("button", { name: "Start over" }).click();
      await page.getByRole("button", { name: /Your file/ }).click();
      await page
        .getByRole("button", { name: CLOSE_CONFIGURATION_LABEL })
        .click();
      await expect
        .element(page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL }))
        .toBeEnabled();
    },
  );

  test.each<{ name: string; runError: object; label: string }>([
    {
      name: "applied to the file",
      runError: TERMS_CHANGED,
      label: APPLY_TERMS_LABEL,
    },
    {
      name: "trusted",
      runError: CERTIFICATE_REFUSED,
      label: TRUST_PRESENTED_FINGERPRINT_LABEL,
    },
  ])(
    "while a start saves, what a stopped run refused cannot be $name from its own step",
    async ({ runError, label }) => {
      const start = await stopRun(runError);
      const rewrite = page.getByRole("button", { name: label });
      await expect.element(rewrite).toBeEnabled();
      window.history.back();
      const release = holdSave();
      const saves = savedBodies.length;
      await start.click();
      await vi.waitFor(() => expect(savedBodies).toHaveLength(saves + 1));
      window.history.forward();
      // The review step has an Apply of the same name.
      await expect.element(start).not.toBeInTheDocument();
      await expect.element(rewrite).toBeDisabled();
      await expect
        .element(rewrite)
        .toHaveAccessibleDescription(START_UNDER_WAY_HOLD);
      expect(runRewriteRequests).toEqual([]);
      expect(createdBodies).toHaveLength(1);
      app.unmount();
      release();
    },
  );

  test("starting over while a run's terms apply is unanswered shows the new terms before the start is offered", async () => {
    const start = await stopRun();
    const release = holdAnswers(proposalApplyHold);
    await page.getByRole("button", { name: APPLY_TERMS_LABEL }).click();
    await page.getByRole("button", { name: "Start over" }).click();
    await expectNewTermsBeforeStart(release, start);
    expect(createdBodies).toHaveLength(1);
  });

  test("starting over while the trust of a run's refused certificate is unanswered holds the start until it is, then shows the new pin", async () => {
    const start = await stopRun(CERTIFICATE_REFUSED);
    const release = holdAnswers(certificateTrustHold);
    await page
      .getByRole("button", { name: TRUST_PRESENTED_FINGERPRINT_LABEL })
      .click();
    await page.getByRole("button", { name: "Start over" }).click();
    const busy = page.getByText(CONFIGURATION_BUSY_HOLD).last();
    await expect.element(busy).toBeInTheDocument();
    await expect.element(start).toBeDisabled();
    await expectPinShown(pinned);

    release();
    await expectPinShown(presented);
    await expect.element(start).toBeEnabled();
    await expect.element(busy).not.toBeInTheDocument();
    expect(createdBodies).toHaveLength(1);
  });

  /** Open a configuration on the file step, press `control` of the run found
   * there, and go on to the review step while `hold` holds its answer; what
   * releases it. */
  async function leaveFoundRun(
    runError: object,
    control: string,
    hold: { gate?: Promise<void> },
  ): Promise<() => void> {
    writeAttachment({ jobId: "job-7", seat: "inviter", channel: "webrtc" });
    stubConfigRoute(
      {
        status: 200,
        body: inPlaceBody(
          runError === CERTIFICATE_REFUSED ? PINNED : undefined,
        ),
      },
      {
        files: [CLIENTS_FILE],
        runConfiguration: OPENED_RUN,
        runError,
        afterTrust,
        afterApply,
      },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    const release = holdAnswers(hold);
    const act = page.getByRole("button", { name: control });
    await act.click();
    await commitFile();
    await expect.element(act).not.toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByText(CONFIGURATION_BUSY_HOLD).last())
      .toBeInTheDocument();
    await expect.element(startOpened()).toBeDisabled();
    return release;
  }
  const startOpened = () =>
    page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL });

  test("leaving a run found on the file step while applying its partner's terms is unanswered shows the new terms before the start is offered", async () => {
    const release = await leaveFoundRun(
      TERMS_CHANGED,
      APPLY_TERMS_LABEL,
      proposalApplyHold,
    );
    await expectNewTermsBeforeStart(release, startOpened());
    expect(createdBodies).toEqual([]);
  });

  test("an unconfirmed terms apply of a run found on the file step holds the start until the file is opened again", async () => {
    proposalApplyAnswer.status = 500;
    const release = await leaveFoundRun(
      TERMS_CHANGED,
      APPLY_TERMS_LABEL,
      proposalApplyHold,
    );
    release();
    const { title } = UNCONFIRMED_WRITE_ALERTS["terms-proposal"];
    await expect.element(page.getByText(title).first()).toBeInTheDocument();
    await expect.element(startOpened()).toBeDisabled();
    expect(configReads).toHaveLength(1);

    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect.element(startOpened()).toBeEnabled();
    expect(configReads).toHaveLength(2);
  });

  test("an unconfirmed terms apply of a run found on the file step is not sent again while a file is open", async () => {
    writeAttachment({ jobId: "job-7", seat: "inviter", channel: "webrtc" });
    stubConfigRoute(
      { status: 200, body: inPlaceBody() },
      { runConfiguration: OPENED_RUN, runError: TERMS_CHANGED },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    proposalApplyAnswer.status = 500;
    await page.getByRole("button", { name: APPLY_TERMS_LABEL }).click();
    await expectRewriteHeld(APPLY_TERMS_LABEL);
    expect(runRewriteRequests).toEqual(["apply-terms"]);
    await expect
      .element(page.getByRole("button", { name: CLOSE_CONFIGURATION_LABEL }))
      .toBeEnabled();
  });

  test.each<{ ends: string; status: number; body: unknown; shown: string }>([
    {
      ends: "found no file",
      status: 200,
      body: { configured: true, present: false },
      shown: NO_CONFIGURATION_IN_FOLDER,
    },
    {
      ends: "was refused",
      status: 400,
      body: { error: "Not an Alcove file." },
      shown: "This configuration cannot be opened",
    },
    {
      ends: "failed",
      status: 500,
      body: {},
      shown: "The console could not read your working folder",
    },
  ])(
    "an unconfirmed terms apply of a run found on the file step holds nothing where the only open $ends",
    async ({ status, body, shown }) => {
      writeAttachment({ jobId: "job-7", seat: "inviter", channel: "webrtc" });
      stubConfigRoute(
        { status, body },
        { runConfiguration: OPENED_RUN, runError: TERMS_CHANGED },
      );
      app.render(createElement(ConsoleInviterScreen));
      await page
        .getByRole("button", { name: OPEN_CONFIGURATION_LABEL })
        .click();
      await expect
        .element(page.getByText(shown, { exact: false }).first())
        .toBeInTheDocument();
      proposalApplyAnswer.status = 500;
      const apply = page.getByRole("button", { name: APPLY_TERMS_LABEL });
      await apply.click();
      await expect
        .element(
          page.getByText(/did not confirm that their terms were applied/),
        )
        .toBeInTheDocument();
      await expect.element(apply).toBeEnabled();
      await expect
        .element(page.getByText(UNCONFIRMED_WRITE_HOLD))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: CLOSE_CONFIGURATION_LABEL }))
        .not.toBeInTheDocument();
      await apply.click();
      await vi.waitFor(() =>
        expect(runRewriteRequests).toEqual(["apply-terms", "apply-terms"]),
      );
    },
  );

  test("leaving a run found on the file step while trusting the certificate it refused is unanswered holds the start until it is, then shows the new pin", async () => {
    const release = await leaveFoundRun(
      CERTIFICATE_REFUSED,
      TRUST_PRESENTED_FINGERPRINT_LABEL,
      certificateTrustHold,
    );
    await expectPinShown(pinned);
    release();
    await expectPinShown(presented);
    await createSigningKey();
    await expect.element(startOpened()).toBeEnabled();
    expect(createdBodies).toEqual([]);
  });

  const OWN_TURN = "turns:relay.example.org:443?transport=tcp";
  const ACCOUNT_TURN = "turn:paid.example.net:3478";
  const TURN_FIELD = "Relay (TURN) servers, optional";

  const tryAgainButton = () => page.getByRole("button", { name: "Try again" });

  const RECORD_CREATED_AT = "2026-01-02T03:04:05.000Z";

  const DROPPED_RUN = {
    jobId: "job-8",
    runConfiguration: OPENED_RUN,
    jobStatus: "failed" as const,
    runError: {
      v: 1,
      type: "error",
      category: "exchange",
      message: "the connection dropped",
    },
  };

  /** Start a run of the opened configuration, which stops on a dropped
   * connection, then go Back to the review step and give a terms update. */
  async function updateTermsBehindStoppedRun(
    recordCreatedAt?: string,
    file: { otherSettings?: Array<OtherSetting>; configShow?: unknown } = {},
  ): Promise<void> {
    expectConsole("error", "RelayedTerminalError: the connection dropped");
    await reviewInPlaceRun({
      ...DROPPED_RUN,
      ...file,
      ...(recordCreatedAt !== undefined ? { recordCreatedAt } : {}),
    });
    await startOpened().click();
    await expect.element(tryAgainButton()).toBeEnabled();
    window.history.back();
    await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("update");
  }

  const unconfirmedApply = () =>
    page.getByText(UNCONFIRMED_WRITE_ALERTS["terms-apply"].title).first();

  const reopenButton = () =>
    page.getByRole("button", { name: REOPEN_CONFIGURATION_LABEL });

  /** Apply the update given on the review step, whose answer is lost. */
  async function loseTermsApply(): Promise<void> {
    applyTermsRoute.answers.push({ status: "timeout" });
    await page
      .getByRole("button", { name: APPLY_TERMS_LABEL, exact: true })
      .click();
    await expect.element(unconfirmedApply()).toBeInTheDocument();
  }

  test("a stopped run cannot be tried again after an unconfirmed terms update, and opening the file again leaves it and starts from the file", async () => {
    await updateTermsBehindStoppedRun();
    await loseTermsApply();
    window.history.forward();
    await expect.element(tryAgainButton()).toBeDisabled();
    await expect
      .element(tryAgainButton())
      .toHaveAccessibleDescription(UNCONFIRMED_WRITE_HOLD);

    window.history.back();
    const reads = configReads.length;
    const drops = credentialDrops.requests;
    await reopenButton().click();
    await expect.element(unconfirmedApply()).not.toBeInTheDocument();
    expect(discardedJobs).toEqual(["job-8"]);
    expect(configReads).toHaveLength(reads + 1);
    expect(credentialDrops.requests).toBe(drops + 1);
    expect(createdBodies).toHaveLength(1);
    await expect.element(startOpened()).toBeEnabled();
    expectConsole("error", "RelayedTerminalError: the connection dropped");
    await startOpened().click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(2));
    await expect.element(tryAgainButton()).toBeEnabled();
  });

  test("while a start saves, a stopped run cannot be tried again from its own step", async () => {
    await updateTermsBehindStoppedRun();
    const release = holdSave();
    const saves = savedBodies.length;
    await startOpened().click();
    await vi.waitFor(() => expect(savedBodies).toHaveLength(saves + 1));
    window.history.forward();
    await expect.element(tryAgainButton()).toBeDisabled();
    await expect
      .element(tryAgainButton())
      .toHaveAccessibleDescription(START_UNDER_WAY_HOLD);
    await tryAgainButton().click({ force: true });
    await flushPendingUpdates();
    expect(createdBodies).toHaveLength(1);
    expect(discardedJobs).toEqual([]);
    expectConsole("error", "RelayedTerminalError: the connection dropped");
    release();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(2));
    await expect.element(tryAgainButton()).toBeEnabled();
  });

  test("while a start saves, a refused run's step cannot open the file again", async () => {
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 400",
    );
    await reviewInPlaceRun({ createRefusal: "sftp-server-changed" });
    await startOpened().click();
    await expect.element(reopenButton()).toBeEnabled();
    window.history.back();
    const release = holdSave();
    const saves = savedBodies.length;
    await startOpened().click();
    await vi.waitFor(() => expect(savedBodies).toHaveLength(saves + 1));
    const reads = configReads.length;
    window.history.forward();
    await expect.element(startOpened()).not.toBeInTheDocument();
    await expect.element(reopenButton()).toBeDisabled();
    await expect
      .element(reopenButton())
      .toHaveAccessibleDescription(START_UNDER_WAY_HOLD);
    await reopenButton().click({ force: true });
    await flushPendingUpdates();
    await expect.element(startOpened()).not.toBeInTheDocument();
    expect(configReads).toHaveLength(reads);
    app.unmount();
    release();
  });

  test.each<{ change: string; make: () => Promise<void>; saved: object }>([
    {
      change: "a relay",
      make: async () => {
        await page.getByRole("button", { name: "Set a relay" }).click();
        await page.getByLabelText(TURN_FIELD).fill(OWN_TURN);
      },
      saved: { relay: { turn: { urls: [OWN_TURN], removedAccounts: [] } } },
    },
    {
      change: "the retention note",
      make: async () => {
        await page
          .getByRole("button", { name: /Receipts and record keeping/ })
          .click();
        await page
          .getByLabelText("Retention note", { exact: true })
          .fill("binder 4");
      },
      saved: { retentionDisposition: "binder 4" },
    },
  ])(
    "a stopped run is not tried again while $change changed since is not in the file, and a start saves it",
    async ({ make, saved }) => {
      expectConsole("error", "RelayedTerminalError: the connection dropped");
      await reviewInPlaceRun(DROPPED_RUN);
      await startOpened().click();
      await expect.element(tryAgainButton()).toBeEnabled();
      window.history.back();
      await make();
      window.history.forward();
      await expect.element(tryAgainButton()).toBeDisabled();
      await expect
        .element(tryAgainButton())
        .toHaveAccessibleDescription(UNSAVED_CHANGES_HOLD);
      await tryAgainButton().click({ force: true });
      await flushPendingUpdates();
      expect(createdBodies).toHaveLength(1);

      window.history.back();
      expectConsole("error", "RelayedTerminalError: the connection dropped");
      await startOpened().click();
      await vi.waitFor(() => expect(createdBodies).toHaveLength(2));
      expect(savedBodies).toHaveLength(2);
      expect(savedBodies[1]).toMatchObject(saved);
      await expect.element(tryAgainButton()).toBeEnabled();
    },
  );

  test("opening the file again after an update it changed under leaves the stopped run", async () => {
    await updateTermsBehindStoppedRun();
    applyTermsRoute.answers.push({ status: "configuration-changed" });
    await page
      .getByRole("button", { name: APPLY_TERMS_LABEL, exact: true })
      .click();
    const reads = configReads.length;
    await reopenButton().click();
    await expect.element(startOpened()).toBeEnabled();
    expect(discardedJobs).toEqual(["job-8"]);
    expect(configReads).toHaveLength(reads + 1);
  });

  test("opening the file again over a stopped run that left an exchange record asks first", async () => {
    await updateTermsBehindStoppedRun(RECORD_CREATED_AT);
    await loseTermsApply();
    const reads = configReads.length;
    await expect.element(reopenButton()).toHaveAttribute("data-asks-first");
    await reopenButton().click();
    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByText(RECORD_NOT_OFFERED_CONFIRM.body))
      .toBeInTheDocument();
    await expect
      .element(dialog.getByText(REOPEN_READS_FIRST))
      .toBeInTheDocument();
    expect(discardedJobs).toEqual([]);
    expect(configReads).toHaveLength(reads);
    await dialog
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect.element(unconfirmedApply()).not.toBeInTheDocument();
    expect(discardedJobs).toEqual(["job-8"]);
    expect(configReads).toHaveLength(reads + 1);
  });

  test("a run kept at the confirm leaves the changed file unread, so no terms update is made from it", async () => {
    await updateTermsBehindStoppedRun(RECORD_CREATED_AT);
    applyTermsRoute.answers.push({ status: "configuration-changed" });
    const reads = configReads.length;
    termsUpdateAnswer.changedAfterReads = reads;
    await page
      .getByRole("button", { name: APPLY_TERMS_LABEL, exact: true })
      .click();
    await reopenButton().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(discardedJobs).toEqual([]);

    await page
      .getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL, exact: true })
      .click();
    await expect
      .element(
        page.getByText(TERMS_UPDATE_NOT_MADE_TEXT["configuration-changed"]),
      )
      .toBeInTheDocument();
    expect(configReads).toHaveLength(reads);
  });

  const NOT_SAVED_OVER_UNCERTAIN_STEPS =
    "These steps may not show what alcove.yaml holds, so nothing was saved. " +
    'Choose "Go back to editing" to read it again. Changes on the steps that ' +
    "are not saved are lost.";
  const NOT_MADE_OVER_UNCERTAIN_STEPS =
    "These steps may not show what alcove.yaml holds, so no update was made. " +
    'Choose "Go back to editing" to read it again.';

  /** Enter a note in the webrtc configuration's other setting, which offers
   * its save. */
  async function enterNote(note: string): Promise<void> {
    for (const name of [
      /^Other settings in alcove\.yaml/,
      /^Everything else/,
    ]) {
      const toggle = disclosureToggle(name);
      await expect.element(toggle).toBeInTheDocument();
      if (toggle.element().getAttribute("aria-expanded") !== "true")
        await openDisclosure(name);
    }
    await page.getByLabelText("about", { exact: true }).fill(note);
  }

  /** A webrtc file listing one other setting, a note (`enterNote`). */
  const NOTE_SETTING = {
    otherSettings: [
      {
        name: "about",
        channels: ["webrtc" as const],
        forms: [{ kind: "text" as const }],
        help: "A note.",
      },
    ],
    configShow: {
      present: true,
      settings: [
        { key: "connection.channel", source: "file", value: "webrtc" },
      ],
    },
  };

  test("while a stopped run's file is being read, its actions are held and no second read starts", async () => {
    await updateTermsBehindStoppedRun(undefined, NOTE_SETTING);
    const apply = page.getByRole("button", {
      name: APPLY_TERMS_LABEL,
      exact: true,
    });
    const make = page.getByRole("button", {
      name: MAKE_TERMS_UPDATE_LABEL,
      exact: true,
    });
    applyTermsRoute.answers.push({ status: "configuration-changed" });
    termsUpdateAnswer.body = { status: "configuration-changed" };
    await apply.click();
    await make.click();
    await expect.poll(() => reopenButton().elements().length).toBe(2);
    await enterNote("a note");
    const save = page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL });
    const saves = savedBodies.length;
    const reads = configReads.length;
    const release = holdAnswers(readHold);
    await reopenButton().first().click();
    await vi.waitFor(() => expect(configReads).toHaveLength(reads + 1));

    await expect.element(save).toBeDisabled();
    await expect.element(make).toBeDisabled();
    await expect.element(apply).toBeDisabled();
    await expect
      .element(apply)
      .toHaveAccessibleDescription(CONFIGURATION_BUSY_HOLD);
    await expect.element(startOpened()).toBeDisabled();
    for (const button of reopenButton().elements()) {
      await expect
        .element(button)
        .toHaveAccessibleDescription(CONFIGURATION_BUSY_HOLD);
      (button as HTMLButtonElement).click();
    }
    await flushPendingUpdates();
    expect(configReads).toHaveLength(reads + 1);
    expect(page.getByText(NOT_SAVED_OVER_UNCERTAIN_STEPS).query()).toBeNull();
    expect(page.getByText(NOT_MADE_OVER_UNCERTAIN_STEPS).query()).toBeNull();

    release();
    await expect.poll(() => discardedJobs).toEqual(["job-8"]);
    await expect.element(make).toBeEnabled();
    expect(configReads).toHaveLength(reads + 1);
    await enterNote("another note");
    await save.click();
    await vi.waitFor(() => expect(savedBodies).toHaveLength(saves + 1));
  });

  /** Expect the line on terms applied that the steps do not show to name the
   * button that opens the file again, which stands on the page with it. */
  async function expectAppliedNotShown(): Promise<void> {
    const line = page.getByText(TERMS_APPLY_APPLIED_NOT_SHOWN_TEXT);
    await expect.element(line).toBeVisible();
    await expect
      .element(line)
      .toMatchTextContent(`choose "${REOPEN_CONFIGURATION_LABEL}"`);
    await expect.element(reopenButton()).toBeVisible();
    await expect.element(reopenButton()).toBeEnabled();
  }

  test("an apply behind a stopped run whose read of the file is refused says the steps do not show the terms", async () => {
    await updateTermsBehindStoppedRun();
    const reads = configReads.length;
    failingRead.on = true;
    failingRead.answer = {
      status: 400,
      body: { error: "Set metadata[0].type to ssn." },
    };
    await page
      .getByRole("button", { name: APPLY_TERMS_LABEL, exact: true })
      .click();
    await vi.waitFor(() => expect(configReads).toHaveLength(reads + 1));
    await expectAppliedNotShown();
    expect(page.getByText(TERMS_APPLY_APPLIED_TEXT).query()).toBeNull();
    expect(discardedJobs).toEqual([]);
  });

  test("a read the stopped run drops after a lost read leaves a terms update held", async () => {
    await updateTermsBehindStoppedRun();
    const apply = page.getByRole("button", {
      name: APPLY_TERMS_LABEL,
      exact: true,
    });
    const make = page.getByRole("button", {
      name: MAKE_TERMS_UPDATE_LABEL,
      exact: true,
    });
    applyTermsRoute.answers.push({ status: "configuration-changed" });
    await apply.click();
    failingRead.on = true;
    await reopenButton().click();
    await expect
      .element(page.getByText(/it could not read your working folder/))
      .toBeVisible();
    failingRead.on = false;

    const reads = configReads.length;
    await apply.click();
    await expectAppliedNotShown();
    await vi.waitFor(() => expect(configReads).toHaveLength(reads + 1));
    await flushPendingUpdates();
    await make.click();
    await flushPendingUpdates();
    expect(termsUpdateAnswer.requests).toBe(0);
    const notMade = page.getByText(NOT_MADE_OVER_UNCERTAIN_STEPS);
    await expect.element(notMade).toBeVisible();

    await reopenButton().first().click();
    await expect.element(notMade).not.toBeInTheDocument();
    await make.click();
    await vi.waitFor(() => expect(termsUpdateAnswer.requests).toBe(1));
  });

  test.each([
    ["answers", false],
    ["gets no answer", true],
  ])(
    "after an apply behind a stopped run whose read of the file %s, neither a save nor a terms update is sent until the steps are filled",
    async (_, readLost) => {
      await updateTermsBehindStoppedRun(undefined, NOTE_SETTING);
      const reads = configReads.length;
      failingRead.on = readLost;
      await page
        .getByRole("button", { name: APPLY_TERMS_LABEL, exact: true })
        .click();
      await expectAppliedNotShown();
      await vi.waitFor(() => expect(configReads).toHaveLength(reads + 1));
      await flushPendingUpdates();
      failingRead.on = false;
      await enterNote("a note");
      const saves = savedBodies.length;
      const save = page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL });
      await save.click();
      await flushPendingUpdates();
      expect(savedBodies).toHaveLength(saves);
      const notSaved = page.getByText(NOT_SAVED_OVER_UNCERTAIN_STEPS).first();
      await expect.element(notSaved).toBeVisible();
      await page
        .getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL, exact: true })
        .click();
      await flushPendingUpdates();
      expect(termsUpdateAnswer.requests).toBe(0);
      await expect
        .element(page.getByText(NOT_MADE_OVER_UNCERTAIN_STEPS))
        .toBeVisible();

      await reopenButton().first().click();
      await expect.element(notSaved).not.toBeInTheDocument();
      expect(discardedJobs).toEqual(["job-8"]);
      await enterNote("another note");
      await save.click();
      await vi.waitFor(() => expect(savedBodies).toHaveLength(saves + 1));
    },
  );

  test("after an apply with no stopped run behind it, a save is sent", async () => {
    await reviewInPlaceRun(NOTE_SETTING);
    await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("update");
    const reads = configReads.length;
    await page
      .getByRole("button", { name: APPLY_TERMS_LABEL, exact: true })
      .click();
    await expect
      .element(page.getByText(TERMS_APPLY_APPLIED_TEXT))
      .toBeInTheDocument();
    await vi.waitFor(() => expect(configReads).toHaveLength(reads + 1));
    await flushPendingUpdates();
    await enterNote("a note");
    const saves = savedBodies.length;
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    await vi.waitFor(() => expect(savedBodies).toHaveLength(saves + 1));
    expect(page.getByText(NOT_SAVED_OVER_UNCERTAIN_STEPS).query()).toBeNull();
  });

  test("a read for a stopped run whose answer is lost holds a terms update and a save until the file is opened", async () => {
    await updateTermsBehindStoppedRun();
    applyTermsRoute.answers.push({ status: "configuration-changed" });
    await page
      .getByRole("button", { name: APPLY_TERMS_LABEL, exact: true })
      .click();
    failingRead.on = true;
    await reopenButton().click();
    await expect
      .element(page.getByText(/it could not read your working folder/))
      .toBeVisible();
    failingRead.on = false;

    await page
      .getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL, exact: true })
      .click();
    await expect
      .element(page.getByText(NOT_MADE_OVER_UNCERTAIN_STEPS))
      .toBeInTheDocument();
    expect(termsUpdateAnswer.requests).toBe(0);
    const saves = savedBodies.length;
    await startOpened().click();
    const notSaved = page.getByText(NOT_SAVED_OVER_UNCERTAIN_STEPS).first();
    await expect.element(notSaved).toBeVisible();
    expect(savedBodies).toHaveLength(saves);
    expect(createdBodies).toHaveLength(1);
    expect(discardedJobs).toEqual([]);

    await reopenButton().first().click();
    await expect.element(notSaved).not.toBeInTheDocument();
    expect(discardedJobs).toEqual(["job-8"]);
    await page
      .getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL, exact: true })
      .click();
    await vi.waitFor(() => expect(termsUpdateAnswer.requests).toBe(1));
  });

  test("a file that does not open after the confirm deletes nothing, and the button keeps the focus", async () => {
    await updateTermsBehindStoppedRun(RECORD_CREATED_AT);
    await loseTermsApply();
    failingRead.on = true;
    failingRead.answer = { status: 200, body: { present: false } };
    const release = holdAnswers(readHold);
    await reopenButton().click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect.element(dialog).not.toBeInTheDocument();
    await flushPendingUpdates();
    release();
    await expect
      .element(
        page.getByText('Put it back, then choose "Go back to editing" again.'),
      )
      .toBeVisible();
    await expect.element(reopenButton()).toHaveFocus();
    expect(discardedJobs).toEqual([]);
  });

  test("a page left while a stopped run's file is read keeps the run", async () => {
    await updateTermsBehindStoppedRun();
    await loseTermsApply();
    const reads = configReads.length;
    const release = holdAnswers(readHold);
    await reopenButton().click();
    await vi.waitFor(() => expect(configReads).toHaveLength(reads + 1));
    app.unmount();
    release();
    await flushPendingUpdates();
    expect(discardedJobs).toEqual([]);
  });

  const BUSY_CREATE =
    "JobApiRequestError: POST /api/jobs failed with status 409";
  const LOST_EVENTS =
    "JobApiRequestError: GET /api/jobs/job-8/events failed with status 500";
  const FINISHED_WITHOUT_RESULTS = {
    v: 1,
    type: "error",
    category: "output",
    message: "the results were not written",
  };

  test.each([
    ["is still going", {}, []],
    [
      "finished without its results written",
      { jobStatus: "failed" as const, runError: FINISHED_WITHOUT_RESULTS },
      ["RelayedTerminalError: the results were not written"],
    ],
  ])("the review step does not leave a run that %s", async (_, run, logged) => {
    expectConsole("error", ...logged);
    await reviewInPlaceRun({
      jobId: "job-8",
      runConfiguration: OPENED_RUN,
      ...run,
    });
    await startOpened().click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    if (logged.length > 0)
      await expect.element(failureBox()).toBeInTheDocument();
    window.history.back();
    await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("update");
    await loseTermsApply();
    await expect.element(reopenButton()).toBeDisabled();
    await expect
      .element(reopenButton())
      .toHaveAccessibleDescription(RUN_GOING_OR_FINISHED_HOLD);
    expect(discardedJobs).toEqual([]);
  });

  test.each([
    [
      "of its own that this page lost contact with",
      { runLost: true, busyFrom: 2, recordCreatedAt: RECORD_CREATED_AT },
      [LOST_EVENTS],
    ],
    [
      "it re-attached to, which stopped",
      {
        ...DROPPED_RUN,
        busyFrom: 1,
        recordCreatedAt: RECORD_CREATED_AT,
      },
      [BUSY_CREATE, "RelayedTerminalError: the connection dropped"],
    ],
    [
      "it re-attached to, which this page then lost contact with",
      { runLost: true, busyFrom: 1 },
      [BUSY_CREATE, LOST_EVENTS],
    ],
  ])(
    "opening the file again leaves a run %s on the console, and the next start is shown it",
    async (_, run, logged) => {
      expectConsole("error", ...logged);
      await reviewInPlaceRun({
        jobId: "job-8",
        runConfiguration: OPENED_RUN,
        ...run,
      });
      await startOpened().click();
      await expect.element(failureBox()).toBeInTheDocument();
      window.history.back();
      await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("update");
      await loseTermsApply();
      const reads = configReads.length;
      const drops = credentialDrops.requests;
      await expect
        .element(reopenButton())
        .not.toHaveAttribute("data-asks-first");
      await reopenButton().click();
      await expect.element(unconfirmedApply()).not.toBeInTheDocument();
      expect(configReads).toHaveLength(reads + 1);
      expect(credentialDrops.requests).toBe(drops + 1);

      expectConsole("error", BUSY_CREATE);
      await expect.element(startOpened()).toBeEnabled();
      await startOpened().click();
      await expect
        .element(
          page.getByRole("heading", {
            name: "This console already held another exchange",
          }),
        )
        .toBeInTheDocument();
      expect(createdBodies).toHaveLength(2);
      expect(discardedJobs).toEqual([]);
    },
  );

  test.each([
    [
      "fails",
      undefined,
      "The console could not open alcove.yaml again, because it could not " +
        "read your working folder.",
    ],
    [
      "finds no file",
      { status: 200, body: { present: false } },
      "The console could not open alcove.yaml again. There is no alcove.yaml " +
        "in your working folder.",
    ],
  ])(
    "a read that %s before the stopped run is left keeps that run and the held start, and can be asked for again",
    async (_, answer, reason) => {
      await updateTermsBehindStoppedRun();
      await loseTermsApply();
      failingRead.on = true;
      if (answer !== undefined) failingRead.answer = answer;
      await reopenButton().click();
      await expect.element(page.getByText(reason)).toBeInTheDocument();
      expect(discardedJobs).toEqual([]);
      await expect.element(unconfirmedApply()).toBeInTheDocument();
      await expect.element(startOpened()).toBeDisabled();
      expect(createdBodies).toHaveLength(1);

      failingRead.on = false;
      await reopenButton().click();
      await expect.element(unconfirmedApply()).not.toBeInTheDocument();
      await expect.element(startOpened()).toBeEnabled();
      expect(discardedJobs).toEqual(["job-8"]);
    },
  );

  test("a stopped run cannot be tried again until the console has applied a terms update", async () => {
    await updateTermsBehindStoppedRun();
    const tryAgain = tryAgainButton();
    const release = holdApplyTerms();
    await page
      .getByRole("button", { name: APPLY_TERMS_LABEL, exact: true })
      .click();
    await vi.waitFor(() => expect(applyTermsRoute.requests).toBe(1));
    window.history.forward();
    await expect.element(tryAgain).toBeDisabled();
    await expect
      .element(tryAgain)
      .toHaveAccessibleDescription(CONFIGURATION_BUSY_HOLD);
    expect(createdBodies).toHaveLength(1);

    await release();
    await expect.element(tryAgain).toBeEnabled();
    await expect
      .element(page.getByText(CONFIGURATION_BUSY_HOLD))
      .not.toBeInTheDocument();
    expectConsole("error", "RelayedTerminalError: the connection dropped");
    await tryAgain.click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(2));
  });

  test("a trust answered on its run's own step reads the file no further", async () => {
    await stopRun(CERTIFICATE_REFUSED);
    const trust = page.getByRole("button", {
      name: TRUST_PRESENTED_FINGERPRINT_LABEL,
    });
    await expect.element(trust).toBeInTheDocument();
    const reads = configReads.length;
    await trust.click();
    await expect.element(trust).not.toBeInTheDocument();
    await flushPendingUpdates();
    expect(configReads).toHaveLength(reads);
  });

  test("a trust answered once the file is closed does not open it again", async () => {
    const release = holdAnswers(certificateTrustHold);
    await stopRun(CERTIFICATE_REFUSED);
    await page
      .getByRole("button", { name: TRUST_PRESENTED_FINGERPRINT_LABEL })
      .click();
    await page.getByRole("button", { name: "Start over" }).click();
    await expectPinShown(pinned);
    await page.getByRole("button", { name: /Your file/ }).click();
    await page.getByRole("button", { name: CLOSE_CONFIGURATION_LABEL }).click();
    const open = page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL });
    await expect.element(open).toBeEnabled();
    const reads = configReads.length;
    release();
    await flushPendingUpdates();
    await expect.element(open).toBeEnabled();
    expect(configReads).toHaveLength(reads);
  });

  test("a pin changed since a run of the opened configuration ends in Try again", async () => {
    await reviewInPlaceRun({
      runConfiguration: { openedConfiguration: { keyStoreNamed: false } },
      runError: CERTIFICATE_REFUSED,
    });
    stubChangedPartnerPin();
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await expectChangedPartnerPin("opened", ["Try again", "Check relays"]);
  });

  test("a webrtc configuration whose terms changed on the steps is saved with them before its run", async () => {
    await reviewInPlaceRun();
    await changeTerms();
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(writes).toEqual(["save", "create"]);
    const { linkageTerms } = savedBodies[0] as {
      linkageTerms: { identity: string; output: unknown };
    };
    expect(linkageTerms.identity).toBe("County Health");
    expect(linkageTerms.output).not.toEqual(
      CONFIG_DOCUMENT.linkageTerms.output,
    );
    expect(createdBodies[0]).toMatchObject({
      linkageTerms: { output: linkageTerms.output },
    });
  });

  test("a signed run of a file naming no identity file starts, and the save names the card's identity", async () => {
    await reviewInPlaceRun({}, {});
    await openDisclosure(/Receipts and record keeping/);
    await expect
      .element(page.getByText(IN_PLACE_IDENTITY_WRITTEN_NOTICE))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Create or show my fingerprint" })
      .click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(savedBodies[0]).toMatchObject({ signing: { mode: "certificate" } });
  });

  /** The answer for a file naming a key at no place of the console's own. */
  const NAMED_KEY = {
    inPlaceSigningIdentity: {
      identityFile: "keys/agency.json",
      consoleLocation: {
        mount: "configuration",
        identityFile: "keys/agency.json",
      },
    },
  };

  test("a signed run of a file naming a key of any name shows that file and starts with it", async () => {
    await reviewInPlaceRun({}, NAMED_KEY);
    await openDisclosure(/Receipts and record keeping/);
    await expect
      .element(page.getByTestId("signing-identity-location"))
      .toHaveTextContent("keys/agency.json");
    await page.getByRole("button", { name: "Show my fingerprint" }).click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(createdBodies[0]).toMatchObject({
      signing: {
        mode: "certificate",
        identityLocation: NAMED_KEY.inPlaceSigningIdentity.consoleLocation,
      },
    });
  });

  test("a signed run of a file signing with another identity than the card's is withheld until the receipt is off", async () => {
    await reviewInPlaceRun({}, NAMED_KEY);
    await openDisclosure(/Receipts and record keeping/);
    await page.getByRole("button", { name: "Use your folder" }).click();
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeDisabled();
    await expect
      .element(
        page
          .getByText(/names a signing key file other than the one in use here/)
          .first(),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByTestId("signing-identity-location"))
      .toHaveTextContent("keys/agency.json");
    await page
      .getByRole("button", { name: "Create or show my fingerprint" })
      .click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeDisabled();
    await userEvent.selectOptions(
      page.getByLabelText("What this exchange produces"),
      "none",
    );
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(savedBodies[0]).toMatchObject({ signing: { mode: "none" } });
    expect(writes).toEqual(["save", "create"]);
  });

  const START_OVER_LABEL = "Start over";

  test("a start whose save wrote the identity re-reads the file, so the card is judged against what was saved", async () => {
    await reviewInPlaceRun(
      {
        createRefusal: "mounted-signing-identity-mismatch",
        secretsEntries: [{ name: "other-id.json", kind: "file" }],
      },
      {},
      {
        inPlaceSigningIdentity: {
          identityFile: "/work/.alcove-signing-identity.json",
          consoleLocation: { mount: "folder" },
        },
      },
    );
    await openDisclosure(/Receipts and record keeping/);
    await expect
      .element(page.getByText(IN_PLACE_IDENTITY_WRITTEN_NOTICE))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Create or show my fingerprint" })
      .click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await expect
      .element(page.getByText("This configuration names its own signing key"))
      .toBeInTheDocument();
    expect(configReads).toHaveLength(2);
    await page.getByRole("button", { name: START_OVER_LABEL }).click();
    await openDisclosure(/Receipts and record keeping/);
    await expect
      .element(page.getByTestId("signing-identity-location"))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      IN_PLACE_IDENTITY_WRITTEN_NOTICE,
    );
    await page
      .getByRole("button", { name: "Choose a file from the secrets folder" })
      .click();
    await page.getByRole("button", { name: "Use other-id.json" }).click();
    await expect
      .element(page.getByText(IN_PLACE_IDENTITY_FILE_NOTICE))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeDisabled();
  });

  test("turning the receipt off and on again after a start saved no identity shows no stale mismatch", async () => {
    await reviewInPlaceRun(
      { createRefusal: "opened-configuration-not-runnable" },
      NAMED_KEY,
      { mode: "none" },
    );
    await openDisclosure(/Receipts and record keeping/);
    await userEvent.selectOptions(
      page.getByLabelText("What this exchange produces"),
      "none",
    );
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    await expect
      .element(page.getByRole("button", { name: START_OVER_LABEL }))
      .toBeInTheDocument();
    expect(configReads).toHaveLength(2);
    await page.getByRole("button", { name: START_OVER_LABEL }).click();
    await openDisclosure(/Receipts and record keeping/);
    await userEvent.selectOptions(
      page.getByLabelText("What this exchange produces"),
      "certificate",
    );
    await expect
      .element(page.getByText(IN_PLACE_IDENTITY_WRITTEN_NOTICE))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      IN_PLACE_IDENTITY_FILE_NOTICE,
    );
  });

  test("a webrtc configuration stating a relay runs in place, its relay and enrollment step shown", async () => {
    await reviewInPlaceRun({}, undefined, undefined, {
      relayTurnUrls: ["turns:relay.example.org:443?transport=tcp"],
      relayRegistrarNamed: true,
    });
    await expect
      .element(
        page.getByText("turns:relay.example.org:443?transport=tcp", {
          exact: true,
        }),
      )
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(writes).toEqual(["save", "create"]);
    expect(createdBodies[0]).toMatchObject({
      channel: "webrtc",
      mountedConfigurationOpened: true,
    });
  });

  const pageText = (): string => app.container.textContent;

  /** Open a webrtc configuration naming `own` relays, on its review step;
   * a save answers the file opened again naming `saved`. */
  async function reviewOwnRelay(
    own: DisclosedOwnRelay | undefined,
    saved: DisclosedOwnRelay | undefined,
    others: { allowedRelays?: Array<string> } = {},
  ): Promise<void> {
    await reviewInPlaceRun(
      {
        saveAnswer: {
          written: true,
          reopened: inPlaceBody(undefined, {
            relayTurnUrls: [],
            ...others,
            ownRelay: saved,
          }),
        },
      },
      undefined,
      undefined,
      { relayTurnUrls: [], ...others, ownRelay: own },
    );
  }

  const saveChanges = () =>
    page.getByRole("button", { name: "Save changes to alcove.yaml" });

  test("a relay is set on an opened webrtc configuration, and saved on its own", async () => {
    await reviewOwnRelay(undefined, { turn: [{ url: OWN_TURN }] });
    await expect.element(page.getByText(OPENED_NO_OWN_RELAY)).toBeVisible();
    await expect.element(saveChanges()).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Set a relay" }).click();
    await page.getByLabelText(TURN_FIELD).fill("https://relay.example.org");
    await expect.element(saveChanges()).toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeDisabled();
    await expect
      .element(page.getByText("Correct the relay settings above to continue."))
      .toBeInTheDocument();
    await page.getByLabelText(TURN_FIELD).fill(OWN_TURN);
    await page.getByRole("button", { name: "Done" }).click();
    await expect
      .element(page.getByText(OPENED_RELAY_EDITED_NOTE))
      .toBeVisible();
    await expect
      .element(page.getByText("Enroll this exchange at your relay"))
      .toBeVisible();
    await saveChanges().click();
    await expect.element(page.getByText(SETTINGS_SAVED)).toBeInTheDocument();
    expect(savedBodies).toHaveLength(1);
    expect(savedBodies[0]).toMatchObject({
      relay: { turn: { urls: [OWN_TURN], removedAccounts: [] } },
    });
    expect(createdBodies).toEqual([]);
    await expect
      .element(page.getByText(OPENED_RELAY_EDITED_NOTE))
      .not.toBeInTheDocument();
    expect(pageText()).toContain(`Relay: ${OWN_TURN}.`);
    expect(pageText()).toContain("Enroll this exchange at your relay");
  });

  test("a refused relay keeps its fields open while it is corrected, until Done, also after leaving the step", async () => {
    await reviewOwnRelay(undefined, undefined);
    const field = page.getByLabelText(TURN_FIELD);
    const correct = async (): Promise<void> => {
      for (let typed = 1; typed <= OWN_TURN.length; typed += 1) {
        await field.fill(OWN_TURN.slice(0, typed));
        await expect.element(field).toHaveValue(OWN_TURN.slice(0, typed));
      }
      await page.getByRole("button", { name: "Done" }).click();
      await expect.element(field).not.toBeInTheDocument();
      expect(pageText()).toContain(`Relay: ${OWN_TURN}.`);
    };
    await page.getByRole("button", { name: "Set a relay" }).click();
    await field.fill("https://relay.example.org");
    await page.getByRole("button", { name: "Done" }).click();
    await expect.element(field).toBeVisible();
    await correct();

    await page.getByRole("button", { name: "Change relay" }).click();
    await field.fill("https://relay.example.org");
    window.history.back();
    await expect.element(field).not.toBeInTheDocument();
    window.history.forward();
    await expect.element(field).toHaveValue("https://relay.example.org");
    await correct();
  });

  test("a relay changed on an opened webrtc configuration is saved by the start, and its account entry is kept", async () => {
    const own: DisclosedOwnRelay = {
      turn: [{ url: ACCOUNT_TURN, account: true }, { url: OWN_TURN }],
    };
    await reviewOwnRelay(own, own);
    await expect
      .element(page.getByText(ACCOUNT_TURN, { exact: true }))
      .toBeVisible();
    expect(pageText()).toContain(RELAY_ACCOUNT_KEPT);
    await page.getByRole("button", { name: "Change relay" }).click();
    await expect.element(page.getByLabelText(TURN_FIELD)).toHaveValue(OWN_TURN);
    await page
      .getByLabelText("WebSocket relay url, optional")
      .fill("wss://wsrelay.example.org/relay");
    await page.getByRole("button", { name: "Done" }).click();
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(writes).toEqual(["save", "create"]);
    expect((savedBodies[0] as { relay: unknown }).relay).toEqual({
      websocket: "wss://wsrelay.example.org/relay",
    });
  });

  test("the relay fields are read-only while a start saves, and editable again where the save is refused", async () => {
    const refusal = "The console could not write alcove.yaml.";
    await reviewInPlaceRun(
      { saveRefusal: { error: refusal } },
      undefined,
      undefined,
      {
        relayTurnUrls: [],
        ownRelay: {
          turn: [{ url: ACCOUNT_TURN, account: true }, { url: OWN_TURN }],
        },
      },
    );
    const field = page.getByLabelText(TURN_FIELD);
    const removeAccount = page.getByRole("button", {
      name: `Remove relay ${ACCOUNT_TURN}`,
    });
    await page.getByRole("button", { name: "Change relay" }).click();
    await field.fill("turn:relay2.example.org:3478");
    const release = holdSave();
    await startOpened().click();
    await vi.waitFor(() => expect(savedBodies).toHaveLength(1));
    await expect.element(field).toHaveAttribute("readonly");
    await expect
      .element(page.getByLabelText("WebSocket relay url, optional"))
      .toHaveAttribute("readonly");
    await expect
      .element(page.getByRole("button", { name: "Done" }))
      .toBeDisabled();
    await expect.element(removeAccount).toBeDisabled();
    release();
    await expect.element(page.getByText(refusal).first()).toBeInTheDocument();
    await expect.element(field).not.toHaveAttribute("readonly");
    await expect.element(removeAccount).toBeEnabled();
    await page.getByRole("button", { name: "Done" }).click();
    const second = holdSave();
    await startOpened().click();
    await vi.waitFor(() => expect(savedBodies).toHaveLength(2));
    await expect
      .element(page.getByRole("button", { name: "Change relay" }))
      .not.toBeInTheDocument();
    second();
    await expect
      .element(page.getByRole("button", { name: "Change relay" }))
      .toBeInTheDocument();
    expect(createdBodies).toEqual([]);
  });

  test("an account entry is removed on its own, and Keep takes the removal back", async () => {
    await reviewOwnRelay(
      { turn: [{ url: ACCOUNT_TURN, account: true }, { url: OWN_TURN }] },
      { turn: [{ url: OWN_TURN }] },
    );
    const remove = page.getByRole("button", {
      name: `Remove relay ${ACCOUNT_TURN}`,
    });
    await remove.click();
    await expect.element(saveChanges()).toBeEnabled();
    await page
      .getByRole("button", { name: `Keep relay ${ACCOUNT_TURN}` })
      .click();
    await expect.element(saveChanges()).not.toBeInTheDocument();
    await remove.click();
    await saveChanges().click();
    await expect.element(page.getByText(SETTINGS_SAVED)).toBeInTheDocument();
    expect((savedBodies[0] as { relay: unknown }).relay).toEqual({
      turn: {
        urls: [OWN_TURN],
        removedAccounts: [{ place: 0, url: ACCOUNT_TURN }],
      },
    });
    expect(page.getByText(ACCOUNT_TURN).query()).toBeNull();
  });

  test("no relay is changed or removed while the file is read again", async () => {
    await reviewInPlaceRun({ saveAnswerLost: true }, undefined, undefined, {
      relayTurnUrls: [],
      ownRelay: { turn: [{ url: ACCOUNT_TURN, account: true }] },
    });
    const remove = page.getByRole("button", {
      name: `Remove relay ${ACCOUNT_TURN}`,
    });
    await remove.click();
    await saveChanges().click();
    await expect
      .element(page.getByText(UNCONFIRMED_WRITE_ALERTS.save.title).first())
      .toBeInTheDocument();
    const release = holdAnswers(readHold);
    await reopenButton().click();
    await expect.element(remove).toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Set a relay" }))
      .not.toBeInTheDocument();
    readHold.gate = undefined;
    release();
    await expect.element(remove).toBeEnabled();
    expect(pageText()).toContain(RELAY_ACCOUNT_KEPT);
  });

  test("a relay and its registrar are removed from an opened webrtc configuration together", async () => {
    await reviewOwnRelay(
      {
        turn: [{ url: OWN_TURN }],
        relayRegistrar: {
          url: "https://registrar.example.org",
          exchangeId: "q3-linkage-7f2c",
        },
      },
      undefined,
    );
    await expect
      .element(page.getByText(/run alcove relay enroll in your working folder/))
      .toBeVisible();
    await page.getByRole("button", { name: "Remove relay" }).click();
    await expect.element(page.getByText(OPENED_NO_OWN_RELAY)).toBeVisible();
    await saveChanges().click();
    await expect.element(page.getByText(SETTINGS_SAVED)).toBeInTheDocument();
    expect((savedBodies[0] as { relay: unknown }).relay).toEqual({
      turn: { urls: [], removedAccounts: [] },
      relayRegistrar: null,
    });
  });

  test("a relay the allowed relays leave out is named beside them, and is still saved", async () => {
    await reviewOwnRelay(
      undefined,
      { turn: [{ url: OWN_TURN }] },
      { allowedRelays: ["other.example.net"] },
    );
    await page.getByRole("button", { name: "Set a relay" }).click();
    await page.getByLabelText(TURN_FIELD).fill(OWN_TURN);
    await page.getByRole("button", { name: "Done" }).click();
    expect(pageText()).toContain(
      `Your relay ${OWN_TURN}${LEFT_OUT_BY_ALLOWED_RELAYS}`,
    );
    await expect.element(saveChanges()).toBeEnabled();
  });

  test("a run of an opened configuration that finds no direct connection leads back to the relay fields", async () => {
    expectConsole("error", "RelayedTerminalError: no direct connection");
    await reviewInPlaceRun({
      runConfiguration: { openedConfiguration: { keyStoreNamed: false } },
      runError: {
        v: 1,
        type: "error",
        category: "exchange",
        message: "no direct connection",
        cause: { kind: "no-direct-connection", relay: "none" },
      },
    });
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await expect
      .element(page.getByText(/and choose "Set a relay"/))
      .toBeInTheDocument();
    expect(pageText()).not.toContain("connection.turn");
    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Start over" }).click();
    await page.getByRole("button", { name: "Set a relay" }).click();
    await expect.element(page.getByLabelText(TURN_FIELD)).toBeVisible();
  });

  test("a webrtc configuration stating allowed relays shows them beside its relay, not as a field, and its run sends none", async () => {
    await reviewInPlaceRun({}, undefined, undefined, {
      relayTurnUrls: ["turns:relay.example.org:443?transport=tcp"],
      allowedRelays: ["relay.example.org", "other.example.net:443"],
    });
    await expect
      .element(
        page.getByText("relay.example.org, other.example.net:443", {
          exact: true,
        }),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      `Allowed relays: relay.example.org, other.example.net:443. ${OPENED_ALLOWED_RELAYS_ONLY}`,
    );
    expect(OPENED_SIGNALING_SERVER_NOTE).toContain("allowed relays");
    await expect
      .element(page.getByText(OPENED_SIGNALING_SERVER_NOTE))
      .toBeInTheDocument();
    expect(
      page.getByRole("textbox", { name: "Allowed relays" }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: "Set Allowed relays" }).query(),
    ).toBeNull();
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(createdBodies[0]).not.toHaveProperty("allowedRelays");
  });

  test("a webrtc configuration whose allowed relays list none says its run uses no relay server", async () => {
    await reviewInPlaceRun({}, undefined, undefined, {
      relayTurnUrls: [],
      allowedRelays: [],
    });
    await expect
      .element(page.getByText(OPENED_NO_ALLOWED_RELAYS))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(OPENED_ALLOWED_RELAYS_ONLY);
  });

  test("a webrtc configuration stating no allowed relays shows no line for them", async () => {
    await reviewInPlaceRun();
    await expect
      .element(page.getByText(OPENED_SIGNALING_SERVER_NOTE))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("Allowed relays:");
  });

  test("a save refused over a changed file starts no run and offers to open it again", async () => {
    const refusal =
      "The alcove.yaml in your working folder changed since you opened it.";
    await reviewInPlaceRun({
      saveRefusal: { error: refusal, reason: "configuration-changed" },
    });
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await expect
      .element(
        page.getByText("Your changes were not saved to alcove.yaml").first(),
      )
      .toBeInTheDocument();
    await expect.element(page.getByText(refusal).first()).toBeInTheDocument();
    expect(createdBodies).toEqual([]);
    const reads = configReads.length;
    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await vi.waitFor(() => expect(configReads.length).toBe(reads + 1));
    await expect
      .element(page.getByText("Your changes were not saved to alcove.yaml"))
      .not.toBeInTheDocument();
  });

  test("a refused save at the start shows the refusal escaped", async () => {
    const refusal = "Change\u202e them\u200b.";
    await reviewInPlaceRun({ saveRefusal: { error: refusal } });
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await expect
      .element(page.getByText(sanitizeForDisplay(refusal)).first())
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("\u202e");
    expect(app.container.textContent).not.toContain("\u200b");
  });

  test("any other refused save offers no reopening", async () => {
    await reviewInPlaceRun({ saveRefusal: { error: "Change them." } });
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await expect
      .element(page.getByText("Change them.").first())
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: REOPEN_CONFIGURATION_LABEL }))
      .not.toBeInTheDocument();
  });

  test("starting over after the run opens the configuration again", async () => {
    await reviewInPlaceRun({
      createRefusal: "opened-configuration-not-runnable",
    });
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await expect
      .element(page.getByText("The console did not run your alcove.yaml"))
      .toBeInTheDocument();
    const reads = configReads.length;
    await page.getByRole("button", { name: "Start over" }).click();
    await vi.waitFor(() => expect(configReads.length).toBe(reads + 1));
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeInTheDocument();
  });

  /** Open a mounted configuration on `channel`, on a console with an SFTP
   * connection and a shared folder, and reach its review step. `answered`
   * adds to the open's answer, and `rendezvous` is the console's report on its
   * own shared folder. */
  async function reviewOpenedRun(
    channel: "sftp" | "filedrop",
    createRefusal?: string,
    saveRefusal?: { error: string; reason?: string; detail?: string },
    answered: Record<string, unknown> = {},
    rendezvous: unknown = { configured: true, locator: "rendezvous-folder" },
    saveAnswer?: {
      written: true;
      connection?: unknown;
      reopenRefusal?: string;
    },
    sharedKeys: Array<SharedSigningKey> = [],
  ): Promise<void> {
    stubConfigRoute(
      {
        status: 200,
        body: {
          ...(openedBody(
            channel === "sftp"
              ? { ...CONFIG_DOCUMENT, metadata: STATED_COLUMNS }
              : {
                  channel: "filedrop",
                  linkageTerms: CONFIG_DOCUMENT.linkageTerms,
                  metadata: STATED_COLUMNS,
                },
          ) as Record<string, unknown>),
          ...answered,
        },
      },
      {
        files: [CLIENTS_FILE],
        sftp: {
          configured: true,
          host: "sftp.partner.example",
          port: 22,
          path: "/exchange",
        },
        rendezvous,
        sharedKeys,
        ...(createRefusal !== undefined ? { createRefusal } : {}),
        ...(saveRefusal !== undefined ? { saveRefusal } : {}),
        ...(saveAnswer !== undefined ? { saveAnswer } : {}),
      },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await commitFile();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByText(OPENED_EXCHANGE_RUNS_IN_PLACE).first())
      .toBeInTheDocument();
  }

  /** Open the mounted sftp configuration, review its run, and start it. */
  async function startOpenedSftpRun(createRefusal?: string): Promise<void> {
    await reviewOpenedRun("sftp", createRefusal);
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
  }

  test.each([
    {
      channel: "sftp",
      offered: /Over SFTP, run here/,
      withheld: /Over a shared folder, run here/,
      runsOver: "your alcove.yaml runs over SFTP",
    },
    {
      channel: "filedrop",
      offered: /Over a shared folder, run here/,
      withheld: /Over SFTP, run here/,
      runsOver: "your alcove.yaml runs over a shared folder",
    },
  ] as const)(
    "an open $channel configuration offers only its own channel on the review step",
    async ({ channel, offered, withheld, runsOver }) => {
      await reviewOpenedRun(channel);
      await expect
        .element(page.getByRole("radio", { name: offered }))
        .toBeChecked();
      await expect
        .element(page.getByRole("radio", { name: offered }))
        .toBeEnabled();
      await expect
        .element(page.getByRole("radio", { name: withheld }))
        .toBeDisabled();
      await expect
        .element(page.getByRole("radio", { name: /Over WebRTC, run here/ }))
        .toBeDisabled();
      await expect
        .element(page.getByText(runsOver).first())
        .toBeInTheDocument();
      await expect
        .element(
          page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }),
        )
        .toBeEnabled();
    },
  );

  test("a shared-folder file whose folder holds the working folder is warned of before Start, which stays available", async () => {
    await reviewOpenedRun("filedrop", undefined, undefined, {
      sharedFolderHoldsWorkingFolder: true,
    });
    const notice = page.getByRole("note").filter({
      hasText: "The shared folder holds your own files",
    });
    await expect
      .element(notice.getByText(OPENED_SHARED_FOLDER_EXPOSURE_NOTICE))
      .toBeInTheDocument();
    expect(
      notice.getByText("--env JOB_RENDEZVOUS_NAME", { exact: false }).query(),
    ).toBeNull();
    const start = page.getByRole("button", {
      name: START_OPENED_EXCHANGE_LABEL,
    });
    await expect.element(start).toBeEnabled();
    start.element().scrollIntoView({ block: "end" });
    await expect.element(start).toBeInViewport();
    await expect.element(notice).toBeInViewport();
  });

  test("a shared-folder file whose folder is apart from the working folder is not warned of", async () => {
    await reviewOpenedRun("filedrop");
    expect(
      page.getByText(OPENED_SHARED_FOLDER_EXPOSURE_NOTICE).query(),
    ).toBeNull();
    expect(
      page
        .getByRole("note")
        .filter({ hasText: "The shared folder holds your own files" })
        .query(),
    ).toBeNull();
  });

  test("choosing the signed receipt for a shared-folder file whose folder holds the signing key's folder warns, and only the button makes the key", async () => {
    await reviewOpenedRun("filedrop", undefined, undefined, {
      sharedFolderHoldsKeyFolder: true,
    });
    await openDisclosure(/Receipts and record keeping/);
    await userEvent.selectOptions(
      page.getByLabelText("What this exchange produces"),
      "certificate",
    );
    await expect
      .element(
        page.getByText(sharedKeyFolderAdvisory("opened", { onWindows: false })),
      )
      .toBeInTheDocument();
    await flushPendingUpdates();
    expect(fingerprintRequests).toEqual([]);

    await page
      .getByRole("button", { name: "Create or show my fingerprint" })
      .click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    expect(fingerprintRequests).toHaveLength(1);
  });

  test("a file naming a key in its shared folder opens signed with it, warns of it before Start, and starts", async () => {
    const identityLocation = {
      mount: "configuration",
      identityFile: "/run/signing/ours.json",
    };
    await reviewOpenedRun(
      "filedrop",
      undefined,
      undefined,
      {
        document: {
          channel: "filedrop",
          linkageTerms: CONFIG_DOCUMENT.linkageTerms,
          metadata: STATED_COLUMNS,
          signing: { mode: "certificate" },
        },
        inPlaceSigningIdentity: {
          identityFile: "/run/signing/ours.json",
          consoleLocation: identityLocation,
        },
      },
      undefined,
      undefined,
      [{ place: "configuration" }],
    );
    await expect
      .element(page.getByText(SHARED_SIGNING_KEY_TITLE))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "holds your signing key: /run/signing/ours.json.",
    );
    expect(sharedKeyRequests).toContainEqual({
      sharedFolders: "configuration",
      identityLocation,
    });
    await openDisclosure(/Receipts and record keeping/);
    await page.getByRole("button", { name: "Show my fingerprint" }).click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(createdBodies[0]).toMatchObject({
      signing: { mode: "certificate", identityLocation },
    });
  });

  test("choosing the signed receipt for a shared-folder file whose folder is apart from the working folder makes the key, with no warning", async () => {
    await reviewOpenedRun("filedrop");
    await openDisclosure(/Receipts and record keeping/);
    await userEvent.selectOptions(
      page.getByLabelText("What this exchange produces"),
      "certificate",
    );
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    expect(fingerprintRequests).toHaveLength(1);
    expect(
      page
        .getByText(sharedKeyFolderAdvisory("opened", { onWindows: false }))
        .query(),
    ).toBeNull();
  });

  /** Open a configuration on `channel` where the console's shared folder holds
   * its working folder, mounted for it or standing in for one, then choose the
   * signed receipt. */
  async function chooseReceiptWithWorkingFolderShared(
    channel: "sftp" | "webrtc",
    hasOwnSharedFolder: boolean,
  ): Promise<void> {
    const rendezvous = {
      configured: true,
      locator: "work",
      sharesDataRoot: true,
      sharesDataRootUncertain: false,
      hasOwnSharedFolder,
    };
    if (channel === "sftp")
      await reviewOpenedRun("sftp", undefined, undefined, {}, rendezvous);
    else await reviewInPlaceRun({ rendezvous });
    await openDisclosure(/Receipts and record keeping/);
    await userEvent.selectOptions(
      page.getByLabelText("What this exchange produces"),
      "certificate",
    );
  }

  test.each(["sftp", "webrtc"] as const)(
    "choosing the signed receipt for an open %s configuration, with a shared folder mounted that holds the working folder, warns, and only the button makes the key",
    async (channel) => {
      await chooseReceiptWithWorkingFolderShared(channel, true);
      await expect
        .element(
          page.getByText(
            sharedKeyFolderAdvisory("console", { onWindows: false }),
          ),
        )
        .toBeInTheDocument();
      await flushPendingUpdates();
      expect(fingerprintRequests).toEqual([]);

      await page
        .getByRole("button", { name: "Create or show my fingerprint" })
        .click();
      await expect
        .element(page.getByLabelText("Your signing key fingerprint"))
        .toBeInTheDocument();
      expect(fingerprintRequests).toHaveLength(1);
    },
  );

  test.each(["sftp", "webrtc"] as const)(
    "choosing the signed receipt for an open %s configuration makes the key with no warning, where the working folder stands in for a shared folder",
    async (channel) => {
      await chooseReceiptWithWorkingFolderShared(channel, false);
      await expect
        .element(page.getByLabelText("Your signing key fingerprint"))
        .toBeInTheDocument();
      expect(fingerprintRequests).toHaveLength(1);
      expect(page.getByText("Before you start this run").query()).toBeNull();
    },
  );

  test("an sftp configuration shows the server its file names, and is saved and then run in place", async () => {
    await reviewOpenedRun("sftp");
    await expect
      .element(page.getByText(/Connects to sftp\.partner\.example as county/))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(OPENED_SFTP_SERVER_NOTE))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(writes).toEqual(["save", "create"]);
    expect(createdBodies[0]).toMatchObject({
      channel: "sftp",
      mountedConfigurationOpened: true,
    });
  });

  const PINNED_SERVER = {
    host: "sftp.partner.example",
    username: "county",
    hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
    credentialMethod: "password",
  };
  /** The fingerprint entered for a server that takes its place. */
  const NEW_SERVER_FINGERPRINT = `SHA256:${"E".repeat(43)}`;

  /** Review an opened sftp configuration naming {@link PINNED_SERVER} and
   * enter `host` and its fingerprint for its server, not yet saved. */
  async function editOpenedHost(
    host: string,
    answered: Record<string, unknown> = {},
    saveAnswer?: {
      written: true;
      connection?: unknown;
      reopenRefusal?: string;
    },
  ): Promise<void> {
    await reviewOpenedRun(
      "sftp",
      undefined,
      undefined,
      {
        document: {
          ...CONFIG_DOCUMENT,
          server: PINNED_SERVER,
          metadata: STATED_COLUMNS,
        },
        ...answered,
      },
      undefined,
      saveAnswer,
    );
    await page.getByRole("button", { name: "Edit connection" }).click();
    await page.getByLabelText("SFTP server address").fill(host);
    await expect
      .element(page.getByLabelText("Server fingerprint"))
      .toHaveValue("");
    await page
      .getByLabelText("Server fingerprint")
      .fill(NEW_SERVER_FINGERPRINT);
    await page.getByRole("button", { name: "Use this connection" }).click();
    await expect
      .element(page.getByText(OPENED_SFTP_SERVER_EDITED_NOTE))
      .toBeInTheDocument();
    expect(savedBodies).toEqual([]);
  }

  const applyUpdate = () =>
    page.getByRole("button", { name: APPLY_TERMS_LABEL, exact: true });
  const retentionNote = async (note: string): Promise<void> => {
    const toggle = disclosureToggle(/Receipts and record keeping/);
    await expect.element(toggle).toBeInTheDocument();
    if (toggle.element().getAttribute("aria-expanded") !== "true")
      await openDisclosure(/Receipts and record keeping/);
    await page.getByLabelText("Retention note", { exact: true }).fill(note);
  };
  const ownColumns = async (choice: "all" | "none"): Promise<void> => {
    window.history.back();
    await userEvent.selectOptions(
      page.getByLabelText(
        "What your result file holds beside your partner's values",
      ),
      choice,
    );
    window.history.forward();
    await expect.element(startOpened()).toBeInTheDocument();
  };
  const editServer = async (): Promise<void> => {
    await page.getByRole("button", { name: "Edit connection" }).click();
    await page.getByLabelText("SFTP server address").fill("other.example.org");
    await page
      .getByLabelText("Server fingerprint")
      .fill(NEW_SERVER_FINGERPRINT);
    await page.getByRole("button", { name: "Use this connection" }).click();
  };
  const signalingHost = (host: string) =>
    page.getByLabelText("connection.server.host", { exact: true }).fill(host);

  test.each<{
    name: string;
    open: () => Promise<void>;
    change: () => Promise<void>;
    undo: () => Promise<void>;
  }>([
    {
      name: "the removal of a webrtc file's relay account",
      open: () =>
        reviewOwnRelay(
          { turn: [{ url: ACCOUNT_TURN, account: true }, { url: OWN_TURN }] },
          { turn: [{ url: OWN_TURN }] },
        ),
      change: () =>
        page
          .getByRole("button", { name: `Remove relay ${ACCOUNT_TURN}` })
          .click(),
      undo: () =>
        page
          .getByRole("button", { name: `Keep relay ${ACCOUNT_TURN}` })
          .click(),
    },
    {
      name: "a webrtc file's other setting",
      open: async () => {
        await editOtherHost("signal2.example.org");
        await signalingHost("signal.example.org");
      },
      change: () => signalingHost("signal2.example.org"),
      undo: () => signalingHost("signal.example.org"),
    },
    {
      name: "a webrtc file's retention note",
      open: () => reviewInPlaceRun(),
      change: () => retentionNote("binder 4"),
      undo: () => retentionNote(""),
    },
    {
      name: "a webrtc file's own-column choice",
      open: () => reviewInPlaceRun(),
      change: () => ownColumns("all"),
      undo: () => ownColumns("none"),
    },
    {
      name: "an sftp file's server",
      open: () =>
        reviewOpenedRun("sftp", undefined, undefined, {
          document: {
            ...CONFIG_DOCUMENT,
            server: PINNED_SERVER,
            metadata: STATED_COLUMNS,
          },
        }),
      change: editServer,
      undo: () =>
        page.getByRole("button", { name: "Undo connection changes" }).click(),
    },
    {
      name: "an sftp file's own-column choice",
      open: () => reviewOpenedRun("sftp"),
      change: () => ownColumns("all"),
      undo: () => ownColumns("none"),
    },
    {
      name: "a shared-folder file's retention note",
      open: () => reviewOpenedRun("filedrop"),
      change: () => retentionNote("binder 4"),
      undo: () => retentionNote(""),
    },
  ])(
    "a terms update is not applied over $name changed and not saved",
    async ({ open, change, undo }) => {
      await open();
      await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("update");
      await expect.element(applyUpdate()).toBeEnabled();
      await change();
      await expect
        .element(applyUpdate())
        .toHaveAccessibleDescription(
          applyOverUnsavedChangesHold({ terms: false, placedInPart: false }),
        );
      await expect.element(applyUpdate()).toBeDisabled();
      await applyUpdate().click({ force: true });
      await flushPendingUpdates();
      expect(applyTermsRoute.requests).toBe(0);
      await expect.element(startOpened()).toBeEnabled();

      await undo();
      await expect.element(applyUpdate()).toBeEnabled();
      await change();
      await expect.element(applyUpdate()).toBeDisabled();
      await saveChanges().click();
      await expect.element(applyUpdate()).toBeEnabled();
      expect(savedBodies).toHaveLength(1);
      await applyUpdate().click();
      await expect.poll(() => applyTermsRoute.requests).toBe(1);
      await expect
        .element(page.getByText(TERMS_APPLY_APPLIED_TEXT))
        .toBeInTheDocument();
    },
  );

  const SAVE_REFUSAL = "The console could not write alcove.yaml.";
  const REOPEN_REFUSAL = "Set metadata[0].type to ssn.";
  const unsavedHold = () =>
    applyOverUnsavedChangesHold({ terms: false, placedInPart: false });

  test.each(
    [
      {
        change: "a webrtc file's retention note",
        make: async () => {
          await reviewInPlaceRun();
          await retentionNote("binder 4");
        },
      },
      {
        change: "an sftp file's retention note",
        make: async () => {
          await reviewOpenedRun("sftp");
          await retentionNote("binder 4");
        },
      },
      {
        change: "an sftp file's server",
        make: () => editOpenedHost("sftp2.partner.example"),
        note: OPENED_SFTP_SERVER_EDITED_NOTE,
      },
      {
        change: "a webrtc file's other setting",
        make: () => editOtherHost("signal2.example.org"),
      },
      {
        change: "a webrtc file's relay",
        make: async () => {
          await reviewOwnRelay(undefined, { turn: [{ url: OWN_TURN }] });
          await page.getByRole("button", { name: "Set a relay" }).click();
          await page.getByLabelText(TURN_FIELD).fill(OWN_TURN);
        },
        note: OPENED_RELAY_EDITED_NOTE,
      },
      {
        change: "the removal of a webrtc file's relay account",
        make: async () => {
          await reviewOwnRelay(
            { turn: [{ url: ACCOUNT_TURN, account: true }] },
            {},
          );
          await page
            .getByRole("button", { name: `Remove relay ${ACCOUNT_TURN}` })
            .click();
        },
        note: OPENED_RELAY_EDITED_NOTE,
      },
    ].flatMap((kind) => [
      { ...kind, end: "saved", line: SETTINGS_SAVED, unsaved: false },
      {
        ...kind,
        end: "saved, and not opened again",
        answer: {
          status: 200,
          body: {
            written: true,
            warnings: ["the identity file is outside this folder"],
            reopenRefusal: REOPEN_REFUSAL,
          },
        },
        line: `${SETTINGS_SAVED_REOPEN_REFUSED} ${REOPEN_REFUSAL}`,
        unsaved: false,
      },
      {
        ...kind,
        end: "refused",
        refusal: { error: SAVE_REFUSAL },
        line: SAVE_REFUSAL,
        unsaved: true,
      },
      {
        ...kind,
        end: "not answered",
        answer: { status: 500, body: {} },
        line: UNCONFIRMED_WRITE_ALERTS.save.title,
        unsaved: true,
        hold: UNCONFIRMED_WRITE_HOLD,
      },
    ]),
  )(
    "a save of $change that is $end says so, and what is not in the file",
    async (row) => {
      await row.make();
      await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("update");
      await expect
        .element(applyUpdate())
        .toHaveAccessibleDescription(unsavedHold());
      if (row.note !== undefined)
        await expect.element(page.getByText(row.note)).toBeVisible();
      laterSaveRefusal.body = "refusal" in row ? row.refusal : undefined;
      laterSaveAnswer.answer = "answer" in row ? row.answer : undefined;
      await saveChanges().click();
      await expect
        .element(page.getByText(row.line, { exact: true }))
        .toBeVisible();
      expect(savedBodies).toHaveLength(1);

      if (row.unsaved)
        await expect
          .element(applyUpdate())
          .toHaveAccessibleDescription(
            "hold" in row ? row.hold : unsavedHold(),
          );
      else await expect.element(applyUpdate()).toBeEnabled();
      if (row.note !== undefined)
        expect(page.getByText(row.note).query() !== null).toBe(row.unsaved);
      if ("answer" in row) {
        await expect
          .element(
            page.getByRole("button", { name: REOPEN_CONFIGURATION_LABEL }),
          )
          .toBeVisible();
        if (!row.unsaved)
          await expect
            .element(page.getByText(CONFIGURATION_SAVE_WARNED_TITLE))
            .toBeVisible();
      }
    },
  );

  test("a relay put back as it was after a save the console could not open again is counted as not in the file", async () => {
    await reviewOwnRelay({ turn: [{ url: OWN_TURN }] }, undefined);
    laterSaveAnswer.answer = {
      status: 200,
      body: { written: true, reopenRefusal: REOPEN_REFUSAL },
    };
    const line = page.getByText(
      `${SETTINGS_SAVED_REOPEN_REFUSED} ${REOPEN_REFUSAL}`,
    );
    const note = page.getByText(OPENED_RELAY_EDITED_NOTE);
    await page.getByRole("button", { name: "Change relay" }).click();
    const field = page.getByLabelText(TURN_FIELD);
    await field.fill("turn:relay2.example.org:3478");
    await saveChanges().click();
    await expect.element(line).toBeVisible();
    await expect.element(note).not.toBeInTheDocument();
    await field.fill(OWN_TURN);
    await expect.element(note).toBeVisible();
    await expect.element(line).not.toBeInTheDocument();
    await field.fill("turn:relay2.example.org:3478");
    await expect.element(line).toBeVisible();
    await expect.element(note).not.toBeInTheDocument();
  });

  test.each<{ name: string; runError: object; label: string }>([
    {
      name: "its partner's terms",
      runError: TERMS_CHANGED,
      label: APPLY_TERMS_LABEL,
    },
    {
      name: "the certificate it refused",
      runError: CERTIFICATE_REFUSED,
      label: TRUST_PRESENTED_FINGERPRINT_LABEL,
    },
  ])(
    "a stopped run does not write $name over a change not saved, until it is undone",
    async ({ runError, label }) => {
      const start = await stopRun(runError);
      const rewrite = page.getByRole("button", { name: label });
      await expect.element(rewrite).toBeEnabled();
      window.history.back();
      await retentionNote("binder 4");
      window.history.forward();
      // The review step has an Apply of the same name.
      await expect.element(start).not.toBeInTheDocument();
      await expect.element(rewrite).toBeDisabled();
      await expect
        .element(rewrite)
        .toHaveAccessibleDescription(UNSAVED_CHANGES_HOLD);
      await rewrite.click({ force: true });
      await flushPendingUpdates();
      expect(runRewriteRequests).toEqual([]);

      window.history.back();
      await expect.element(start).toBeEnabled();
      await retentionNote("");
      window.history.forward();
      await expect.element(start).not.toBeInTheDocument();
      await rewrite.click();
      await expect.poll(() => runRewriteRequests).toHaveLength(1);
    },
  );

  test("settings the file states anew once it is opened again are no change to it", async () => {
    await reviewOpenedRun("filedrop");
    await retentionNote("binder 4");
    await saveChanges().click();
    await expect.element(saveChanges()).toBeEnabled();
    await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("update");
    await expect.element(applyUpdate()).toBeEnabled();
    await applyUpdate().click();
    await expect
      .element(page.getByText(TERMS_APPLY_APPLIED_TEXT))
      .toBeInTheDocument();
    // The stubbed read answers the file without the note.
    await expect
      .element(page.getByLabelText("Retention note", { exact: true }))
      .toHaveValue("");
    await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("another update");
    await expect.element(applyUpdate()).toBeEnabled();
  });

  test("an sftp file's other settings save with the steps', and none a card edits is among them", async () => {
    stubConfigRoute(
      {
        status: 200,
        body: openedBody({ ...CONFIG_DOCUMENT, metadata: STATED_COLUMNS }),
      },
      {
        files: [CLIENTS_FILE],
        otherSettings: [
          {
            name: "signing.partner_fingerprint",
            channels: ["sftp", "filedrop", "webrtc"],
            forms: [{ kind: "text" }],
            help: "The partner's fingerprint.",
          },
          {
            name: "connection.options.peer_timeout_ms",
            channels: ["webrtc"],
            forms: [{ kind: "integer" }],
            help: "How long a run waits.",
          },
        ],
        configShow: {
          present: true,
          settings: [
            { key: "connection.channel", source: "file", value: "sftp" },
          ],
        },
      },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await commitFile();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await openDisclosure(/^Other settings in alcove\.yaml/);
    await openDisclosure(/^Signing/);
    const pin = `${"C".repeat(42)}A`;
    await page
      .getByLabelText("signing.partner_fingerprint", { exact: true })
      .fill(pin);
    expect(
      page.getByText("connection.options.peer_timeout_ms").query(),
    ).toBeNull();
    await page
      .getByRole("button", { name: "Save changes to alcove.yaml" })
      .click();
    await expect.element(page.getByText(SETTINGS_SAVED)).toBeInTheDocument();
    expect(savedBodies).toEqual([
      { otherSettings: { "signing.partner_fingerprint": pin } },
    ]);
  });

  test("a changed connection is saved with the other settings, and only what changed", async () => {
    await editOpenedHost(
      "sftp2.partner.example",
      {},
      {
        written: true,
        connection: {
          server: { ...PINNED_SERVER, host: "sftp2.partner.example" },
          warnings: [],
        },
      },
    );
    await page
      .getByRole("button", { name: "Save changes to alcove.yaml" })
      .click();
    await expect.element(page.getByText(SETTINGS_SAVED)).toBeInTheDocument();
    expect(savedBodies).toEqual([
      {
        server: {
          host: "sftp2.partner.example",
          hostKeyFingerprint: NEW_SERVER_FINGERPRINT,
        },
      },
    ]);
    await expect
      .element(page.getByText(/Connects to sftp2\.partner\.example as county/))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(OPENED_SFTP_SERVER_NOTE))
      .toBeInTheDocument();
  });

  test("starting the exchange saves a changed connection first", async () => {
    await editOpenedHost("sftp2.partner.example");
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(writes).toEqual(["save", "create"]);
    expect(savedBodies).toEqual([
      {
        server: {
          host: "sftp2.partner.example",
          hostKeyFingerprint: NEW_SERVER_FINGERPRINT,
        },
      },
    ]);
  });

  test("an undone connection change is not sent", async () => {
    await editOpenedHost("sftp2.partner.example");
    await page.getByRole("button", { name: "Undo connection changes" }).click();
    await expect
      .element(page.getByText(/Connects to sftp\.partner\.example as county/))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await vi.waitFor(() => expect(savedBodies).toEqual([{}]));
  });

  test("a changed server that drops the credential chosen for this run starts no run", async () => {
    const setting = "connection.server.password";
    await editOpenedHost(
      "sftp2.partner.example",
      { unreadableCredentials: [setting], suppliedCredentials: [setting] },
      {
        written: true,
        connection: {
          server: { ...PINNED_SERVER, host: "sftp2.partner.example" },
          warnings: [],
          unreadableCredentials: [setting],
        },
      },
    );
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await expect
      .element(page.getByText(OPENED_SAVED_NOT_STARTED_TITLE).first())
      .toBeInTheDocument();
    expect(writes).toEqual(["save"]);
  });

  const FILEDROP_DOCUMENT = {
    channel: "filedrop",
    linkageTerms: CONFIG_DOCUMENT.linkageTerms,
    metadata: STATED_COLUMNS,
  };
  const openedFolder = (flags: Record<string, unknown> = {}) => ({
    ...(openedBody(FILEDROP_DOCUMENT) as Record<string, unknown>),
    ...flags,
  });

  /** Open a filedrop configuration, reach its review step, and show the
   * fields of its other settings. `folders` answers for each folder a save
   * writes. */
  async function reviewSharedFolder(
    folders: Record<string, SharedFolderAnswers>,
    initial: SharedFolderAnswers = { opened: openedFolder() },
    saveRefusal?: { error: string; reason?: string },
  ): Promise<void> {
    stubConfigRoute(
      { status: 200, body: initial.opened },
      {
        files: [CLIENTS_FILE],
        rendezvous: { configured: true, locator: "rendezvous-folder" },
        folders,
        ...(saveRefusal !== undefined ? { saveRefusal } : {}),
        otherSettings: [
          {
            name: "connection.path",
            channels: ["filedrop"],
            forms: [{ kind: "text" }],
            help: "The shared folder.",
          },
          {
            name: "about",
            channels: ["filedrop"],
            forms: [{ kind: "text" }],
            help: "A note.",
          },
        ],
        configShow: {
          present: true,
          settings: [
            { key: "connection.channel", source: "file", value: "filedrop" },
            { key: "connection.path", source: "file", value: "/first" },
          ],
        },
      },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await commitFile();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await vi.waitFor(() => expect(sharedKeyRequests).not.toHaveLength(0));
    await openDisclosure(/^Other settings in alcove\.yaml/);
    await openDisclosure(/^Connection(?! tuning)/);
  }

  async function changeFolder(folder: string): Promise<void> {
    await page.getByLabelText("connection.path", { exact: true }).fill(folder);
  }

  const startButton = () =>
    page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL });

  test("saving another shared folder asks again whether it holds the signing key", async () => {
    await reviewSharedFolder({
      "/keys": {
        opened: openedFolder(),
        sharedKeys: [{ place: "workingFolder" }],
      },
      "/first": { opened: openedFolder() },
    });
    const warning = page.getByText(SHARED_SIGNING_KEY_TITLE);
    expect(warning.query()).toBeNull();
    const save = page.getByRole("button", {
      name: "Save changes to alcove.yaml",
    });
    await changeFolder("/keys");
    await save.click();
    await expect.element(warning).toBeInTheDocument();
    await changeFolder("/first");
    await save.click();
    await expect.element(warning).not.toBeInTheDocument();
    expect(writes).toEqual(["save", "save"]);
  });

  /** Start, and expect the start to save the changed folder and stop, saying
   * `stop`. */
  async function startStopsOnce(stop: string): Promise<void> {
    await startButton().click();
    await expect
      .element(page.getByRole("status").filter({ hasText: stop }))
      .toBeVisible();
    await expect.element(startButton()).toBeEnabled();
    await flushPendingUpdates();
    expect(writes).toEqual(["save"]);
  }

  async function startRuns(): Promise<void> {
    await startButton().click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
  }

  test.each<{ name: string; opened: unknown; readFails?: true }>([
    { name: "a shared folder", opened: openedFolder() },
    {
      name: "a shared folder, the file no longer read,",
      opened: openedFolder(),
      readFails: true,
    },
  ])(
    "a start that saves $name runs in one click once the signing key check finds nothing",
    async ({ opened, readFails }) => {
      await reviewSharedFolder({ "/new": { opened } });
      await changeFolder("/new");
      if (readFails === true) failingRead.on = true;
      await startRuns();
      expect(writes).toEqual(["save", "create"]);
      expect(createdBodies).toEqual([
        expect.objectContaining({ mountedConfigurationOpened: true }),
      ]);
    },
  );

  test.each<{
    name: string;
    sharedKeys: SharedFolderAnswers["sharedKeys"];
    readFails?: true;
    holdsWorkingFolder?: true;
    stop: string;
    shown: string;
  }>([
    {
      name: "holds the working folder",
      sharedKeys: [],
      holdsWorkingFolder: true,
      stop:
        `${OPENED_SHARED_FOLDER_EXPOSURE} Read the warning above Start ` +
        "exchange, then choose Start exchange again if you still want to start.",
      shown: OPENED_SHARED_FOLDER_EXPOSURE_NOTICE,
    },
    {
      name: "holds the working folder and a signing key",
      sharedKeys: [{ place: "workingFolder" }],
      holdsWorkingFolder: true,
      stop: `${OPENED_SHARED_FOLDER_EXPOSURE} ${SHARED_FOLDER_KEY_STOP}`,
      shown: OPENED_SHARED_FOLDER_EXPOSURE_NOTICE,
    },
    {
      name: "holds the working folder and cannot be checked for a signing key",
      sharedKeys: "unanswered",
      holdsWorkingFolder: true,
      stop: `${OPENED_SHARED_FOLDER_EXPOSURE} ${SHARED_FOLDER_UNCHECKED_STOP}`,
      shown: OPENED_SHARED_FOLDER_EXPOSURE_NOTICE,
    },
    {
      name: "holds a signing key",
      sharedKeys: [{ place: "workingFolder" }],
      stop: SHARED_FOLDER_KEY_STOP,
      shown: SHARED_SIGNING_KEY_TITLE,
    },
    {
      name: "holds a signing key, the file no longer read,",
      sharedKeys: [{ place: "workingFolder" }],
      readFails: true,
      stop: SHARED_FOLDER_KEY_STOP,
      shown: SHARED_SIGNING_KEY_TITLE,
    },
    {
      name: "cannot be checked for a signing key",
      sharedKeys: "unanswered",
      stop: SHARED_FOLDER_UNCHECKED_STOP,
      shown: SHARED_SIGNING_KEY_UNANSWERED,
    },
  ])(
    "a start that saves a shared folder that $name stops once, and the next one runs",
    async ({ sharedKeys, readFails, holdsWorkingFolder, stop, shown }) => {
      await reviewSharedFolder({
        "/new": {
          opened: openedFolder(
            holdsWorkingFolder === true
              ? { sharedFolderHoldsWorkingFolder: true }
              : {},
          ),
          sharedKeys,
        },
      });
      await changeFolder("/new");
      if (readFails === true) failingRead.on = true;
      const asked = sharedKeyRequests.length;
      await startStopsOnce(stop);
      await expect.element(page.getByText(shown)).toBeInViewport();
      expect(sharedKeyRequests.slice(asked)).toEqual([
        { sharedFolders: "configuration" },
      ]);
      expect(configReads).toHaveLength(1);
      await startRuns();
      expect(writes).toEqual(["save", "save", "create"]);
    },
  );

  test("while the signing key check runs, nothing starts and nothing else is saved, and an edit made then is not in the run", async () => {
    await reviewSharedFolder({
      "/new": { opened: openedFolder() },
      "/later": { opened: openedFolder() },
    });
    await changeFolder("/new");
    const save = page.getByRole("button", {
      name: "Save changes to alcove.yaml",
    });
    await expect.element(save).toBeEnabled();
    const release = holdAnswers(sharedKeyHold);
    const asked = sharedKeyRequests.length;
    await startButton().click();
    await vi.waitFor(() => expect(sharedKeyRequests).toHaveLength(asked + 1));
    await expect.element(startButton()).toBeDisabled();
    await expect.element(startButton()).toHaveAttribute("data-loading", "true");
    await changeFolder("/later");
    await expect.element(save).toBeDisabled();
    await flushPendingUpdates();
    expect(writes).toEqual(["save"]);
    release();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(writes).toEqual(["save", "create"]);
    expect(savedBodies).toEqual([
      { otherSettings: { "connection.path": "/new" } },
    ]);
  });

  const makeButton = () =>
    page.getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL, exact: true });
  const applyTermsButton = () =>
    page.getByRole("button", { name: APPLY_TERMS_LABEL });
  const saveButton = () =>
    page.getByRole("button", { name: "Save changes to alcove.yaml" });
  const closeButton = () =>
    page.getByRole("button", { name: CLOSE_CONFIGURATION_LABEL });
  const goToFileStep = () =>
    page.getByRole("button", { name: /Your file/ }).click();

  async function continueToReviewStep(): Promise<void> {
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
  }

  async function editNote(): Promise<void> {
    await openDisclosure(/^Everything else/);
    await page.getByLabelText("about", { exact: true }).fill("a note");
  }

  /** Paste an update whose check finds that the file changed, and make one
   * that answers the same, so both sections offer to open the file again. */
  async function offerReopening(): Promise<void> {
    const changed = { status: "configuration-changed" };
    previewTermsRoute.answers.set("stale", changed);
    termsUpdateAnswer.body = changed;
    await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("stale");
    await makeButton().click();
    await expect.poll(() => reopenButtons().elements().length).toBe(2);
  }
  const reopenButtons = () =>
    page.getByRole("button", { name: REOPEN_CONFIGURATION_LABEL });

  test.each<{
    phase: string;
    edit: () => Promise<void>;
    hold: () => () => void;
    requests: Array<unknown>;
  }>([
    {
      phase: "save",
      edit: () => changeFolder("/new"),
      hold: holdSave,
      requests: savedBodies,
    },
    {
      phase: "signing key check",
      edit: () => changeFolder("/new"),
      hold: () => holdAnswers(sharedKeyHold),
      requests: sharedKeyRequests,
    },
  ])(
    "while a start waits for the $phase, nothing closes, opens again, or rewrites the configuration, and the run is of it",
    async ({ edit, hold, requests }) => {
      await reviewSharedFolder({ "/new": { opened: openedFolder() } });
      await edit();
      await offerReopening();
      const release = hold();
      const before = requests.length;
      await startButton().click();
      await vi.waitFor(() => expect(requests).toHaveLength(before + 1));
      await expect.element(startButton()).toBeDisabled();
      await expect.element(saveButton()).toBeDisabled();
      await expect.element(makeButton()).toBeDisabled();
      await expect.element(applyTermsButton()).toBeDisabled();
      await expect
        .element(applyTermsButton())
        .toHaveAccessibleDescription(START_UNDER_WAY_HOLD);
      for (const reopen of reopenButtons().elements())
        await expect.element(reopen).toBeDisabled();
      await goToFileStep();
      await expect
        .element(closeButton())
        .toHaveAccessibleDescription(START_UNDER_WAY_HOLD);
      await expect
        .element(closeButton())
        .toHaveAttribute("aria-disabled", "true");
      const close = closeButton().element() as HTMLButtonElement;
      close.focus();
      expect(document.activeElement).toBe(close);
      await userEvent.keyboard("{Enter}");
      close.click();
      await flushPendingUpdates();
      await expect.element(closeButton()).toBeInTheDocument();
      release();
      await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
      expect(createdBodies).toEqual([
        expect.objectContaining({ mountedConfigurationOpened: true }),
      ]);
      expect(writes).toEqual(["save", "create"]);
      expect(configReads).toHaveLength(1);
      expect(termsUpdateAnswer.requests).toBe(1);
    },
  );

  test("while a start reads the file again, nothing opens or closes it, and the run is of it", async () => {
    await reviewSharedFolder({});
    await editNote();
    const release = holdAnswers(readHold);
    await startButton().click();
    await vi.waitFor(() => expect(configReads).toHaveLength(2));
    for (const button of [
      makeButton(),
      applyTermsButton(),
      reopenButtons(),
      saveButton(),
    ])
      expect(button.query()).toBeNull();
    await goToFileStep();
    expect(closeButton().query()).toBeNull();
    await expect
      .element(page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL }))
      .toBeDisabled();
    release();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(createdBodies).toEqual([
      expect.objectContaining({ mountedConfigurationOpened: true }),
    ]);
    expect(configReads).toHaveLength(2);
  });

  /** What a start held is offered again, and Close closes the file. */
  async function expectOfferedAgain(): Promise<void> {
    await expect.element(startButton()).toBeEnabled();
    await expect.element(makeButton()).toBeEnabled();
    await expect
      .element(applyTermsButton())
      .not.toHaveAccessibleDescription(START_UNDER_WAY_HOLD);
    for (const reopen of reopenButtons().elements())
      await expect.element(reopen).toBeEnabled();
    await goToFileStep();
    await expect.element(closeButton()).not.toHaveAttribute("aria-disabled");
    await closeButton().click();
    await expect
      .element(page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL }))
      .toBeEnabled();
  }

  test("a start that stops offers again what it held", async () => {
    await reviewSharedFolder({
      "/new": {
        opened: openedFolder(),
        sharedKeys: [{ place: "workingFolder" }],
      },
    });
    await changeFolder("/new");
    await offerReopening();
    await startStopsOnce(SHARED_FOLDER_KEY_STOP);
    await expectOfferedAgain();
  });

  /** Start with a new folder that holds a signing key; the folder's
   * answers. */
  async function startOnKeyFolder(): Promise<SharedFolderAnswers> {
    const folder: SharedFolderAnswers = {
      opened: openedFolder(),
      sharedKeys: [{ place: "workingFolder" }],
    };
    await reviewSharedFolder({ "/new": folder });
    await changeFolder("/new");
    await startButton().click();
    return folder;
  }

  test("a review step returned to during a start's signing key check shows the answer the start stops on", async () => {
    const release = holdAnswers(sharedKeyHold);
    await startOnKeyFolder();
    await vi.waitFor(() => expect(sharedKeyRequests).toHaveLength(2));
    await goToFileStep();
    await expect.element(startButton()).not.toBeInTheDocument();
    await continueToReviewStep();
    await expect.element(startButton()).toBeDisabled();
    release();
    await expect
      .element(
        page.getByRole("status").filter({ hasText: SHARED_FOLDER_KEY_STOP }),
      )
      .toBeVisible();
    await expect
      .element(page.getByText(SHARED_SIGNING_KEY_TITLE))
      .toBeInTheDocument();
    await flushPendingUpdates();
    expect(sharedKeyRequests).toHaveLength(2);
  });

  test("a review step returned to after a start stopped on a signing key asks again whether the folder holds one", async () => {
    const release = holdSave();
    const folder = await startOnKeyFolder();
    await goToFileStep();
    await expect
      .element(closeButton())
      .toHaveAttribute("aria-disabled", "true");
    release();
    await expect.element(closeButton()).not.toHaveAttribute("aria-disabled");
    folder.sharedKeys = [];
    const asked = sharedKeyRequests.length;
    await continueToReviewStep();
    await vi.waitFor(() => expect(sharedKeyRequests).toHaveLength(asked + 1));
    await flushPendingUpdates();
    expect(page.getByText(SHARED_SIGNING_KEY_TITLE).query()).toBeNull();
  });

  test("a start whose save fails offers again what it held", async () => {
    const error = "The console could not write alcove.yaml.";
    await reviewSharedFolder({}, undefined, { error });
    await changeFolder("/new");
    await startButton().click();
    await expect
      .element(page.getByRole("status").filter({ hasText: error }))
      .toBeVisible();
    expect(writes).toEqual([]);
    await expectOfferedAgain();
  });

  test("a signing key check the console never answers ends in the stop at its time limit", async () => {
    await reviewSharedFolder({ "/new": { opened: openedFolder() } });
    await changeFolder("/new");
    const limit = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(limit.signal);
    onTestFinished(() => timeout.mockRestore());
    holdAnswers(sharedKeyHold);
    const asked = sharedKeyRequests.length;
    await startButton().click();
    await vi.waitFor(() => expect(sharedKeyRequests).toHaveLength(asked + 1));
    await flushPendingUpdates();
    expect(timeout.mock.calls).toEqual([[SHARED_SIGNING_KEYS_TIMEOUT_MS]]);
    await expect.element(startButton()).toBeDisabled();
    limit.abort(new DOMException("time limit", "TimeoutError"));
    await expect
      .element(
        page
          .getByRole("status")
          .filter({ hasText: SHARED_FOLDER_UNCHECKED_STOP }),
      )
      .toBeVisible();
    expect(writes).toEqual(["save"]);
    await expectOfferedAgain();
  });

  test("a page left during a start's save starts nothing", async () => {
    await reviewSharedFolder({ "/new": { opened: openedFolder() } });
    await changeFolder("/new");
    const release = holdSave();
    await startButton().click();
    await vi.waitFor(() => expect(savedBodies).toHaveLength(1));
    app.unmount();
    release();
    await vi.waitFor(() => expect(writes).toContain("save"));
    await flushPendingUpdates();
    expect(writes).toEqual(["save"]);
  });

  test.each<{
    action: string;
    hold: () => () => void;
    begin: () => Promise<void>;
  }>([
    {
      action: "made a terms update",
      hold: holdTermsUpdate,
      begin: () => makeButton().click(),
    },
    {
      action: "applied a terms update",
      hold: holdApplyTerms,
      begin: async () => {
        await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("update");
        await applyTermsButton().click();
      },
    },
    {
      action: "saved the file",
      hold: holdSave,
      begin: async () => {
        await editNote();
        await saveButton().click();
      },
    },
    {
      action: "opened the file again",
      hold: () => holdAnswers(credentialDropHold),
      begin: async () => {
        await offerReopening();
        await reopenButtons().first().click();
      },
    },
  ])(
    "a start is not offered until the console has $action",
    async ({ hold, begin }) => {
      await reviewSharedFolder({ "/new": { opened: openedFolder() } });
      await expect.element(startButton()).toBeEnabled();
      const release = hold();
      await begin();
      const held = page.getByText(CONFIGURATION_BUSY_HOLD).last();
      await expect.element(held).toBeInTheDocument();
      await expect.element(startButton()).toBeDisabled();
      release();
      await expect.element(startButton()).toBeEnabled();
      await expect.element(held).not.toBeInTheDocument();
      expect(writes).not.toContain("create");
    },
  );

  test("a file being closed or opened on the file step holds the review step's action until it is", async () => {
    await reviewSharedFolder({});
    await goToFileStep();
    const releaseClose = holdAnswers(credentialDropHold);
    await closeButton().click();
    await page.getByLabelText("Your name").fill("Dana Okafor");
    await continueToReviewStep();
    const held = page.getByText(CONFIGURATION_BUSY_HOLD).last();
    await expect.element(held).toBeInTheDocument();
    releaseClose();
    await expect.element(held).not.toBeInTheDocument();
    await goToFileStep();
    const releaseOpen = holdAnswers(credentialDropHold);
    await page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL }).click();
    await continueToReviewStep();
    await expect.element(held).toBeInTheDocument();
    releaseOpen();
    await expect.element(startButton()).toBeEnabled();
    await expect.element(held).not.toBeInTheDocument();
  });

  test("a start stopped over the signing key check opens the receipts card, whose warning the old folder drew too", async () => {
    const signedOver = {
      opened: {
        ...(openedBody({
          ...FILEDROP_DOCUMENT,
          signing: { mode: "certificate" },
        }) as Record<string, unknown>),
        sharedFolderHoldsKeyFolder: true,
      },
      sharedKeys: [{ place: "workingFolder" as const }],
    };
    await reviewSharedFolder({ "/new": signedOver }, signedOver);
    await openDisclosure(/Receipts and record keeping/);
    await page
      .getByRole("button", { name: "Create or show my fingerprint" })
      .click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    const receipts = disclosureToggle(/Receipts and record keeping/);
    await receipts.click();
    const warning = page.getByText(
      sharedKeyFolderAdvisory("opened", { onWindows: false }),
    );
    await expect.element(warning).not.toBeVisible();
    await changeFolder("/new");
    await startStopsOnce(SHARED_FOLDER_KEY_STOP);
    await expect.element(warning).toBeVisible();
    await startRuns();
  });

  test("a start that saved changed terms into a file the console cannot open does not say they were left out", async () => {
    const reopenRefusal = "Set metadata[0].type to ssn.";
    await reviewSharedFolder({
      "/new": { opened: openedFolder(), reopenRefusal },
    });
    await changeTerms();
    await openDisclosure(/^Other settings in alcove\.yaml/);
    await openDisclosure(/^Connection(?! tuning)/);
    await changeFolder("/new");
    await startButton().click();
    await expect
      .element(
        page.getByText(`${SETTINGS_SAVED_REOPEN_REFUSED} ${reopenRefusal}`, {
          exact: true,
        }),
      )
      .toBeVisible();
    expect(savedBodies).toHaveLength(1);
    expect(savedBodies[0]).toHaveProperty("linkageTerms");
    expect(app.container.textContent).not.toContain("not in alcove.yaml yet");
    expect(createdBodies).toEqual([]);
  });

  test("a start whose save of a shared folder leaves a file the console cannot open says why and starts nothing", async () => {
    const reopenRefusal = "Set metadata[0].type to ssn.";
    await reviewSharedFolder({
      "/new": { opened: openedFolder(), reopenRefusal },
    });
    await changeFolder("/new");
    await startButton().click();
    await expect
      .element(
        page.getByText(`${SETTINGS_SAVED_REOPEN_REFUSED} ${reopenRefusal}`),
      )
      .toBeVisible();
    await expect.element(startButton()).toBeEnabled();
    expect(page.getByText(OPENED_SAVED_NOT_STARTED_TITLE).query()).toBeNull();
    expect(writes).toEqual(["save"]);
    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await vi.waitFor(() => expect(configReads).toHaveLength(2));
    await flushPendingUpdates();
    expect(createdBodies).toEqual([]);
  });

  test.each<{
    name: string;
    answer?: { status: number; body: unknown };
    message: string;
    reason: string;
  }>([
    {
      name: "does not answer",
      message:
        "The console could not open alcove.yaml again, because it could not " +
        'read your working folder. Choose "Go back to editing" to try again.',
      reason:
        'The console could not read your working folder. Choose "Go back ' +
        'to editing" to try again.',
    },
    {
      name: "is refused",
      answer: { status: 400, body: { error: "Set metadata[0].type to ssn." } },
      message:
        "The console could not open alcove.yaml again. " +
        "Set metadata[0].type to ssn.",
      reason: "Set metadata[0].type to ssn.",
    },
    {
      name: "finds no file",
      answer: { status: 200, body: { present: false } },
      message:
        "The console could not open alcove.yaml again. There is no " +
        "alcove.yaml in your working folder. Put it back, then choose " +
        '"Go back to editing" again.',
      reason:
        "There is no alcove.yaml in your working folder. Put it back, then " +
        'choose "Go back to editing" again.',
    },
  ])(
    "a start whose read after its save $name says the save was made, starts nothing, says why a reopening fails, and runs once the file is opened again",
    async ({ answer, message, reason }) => {
      await reviewSharedFolder({});
      await openDisclosure(/^Everything else/);
      await page.getByLabelText("about", { exact: true }).fill("a note");
      failingRead.on = true;
      failingRead.answer = answer;
      await startButton().click();
      const spoken = page
        .getByRole("status")
        .filter({ hasText: OPENED_SAVED_NOT_STARTED_TITLE });
      await expect
        .element(page.getByText(message, { exact: true }))
        .toBeVisible();
      await expect.element(spoken).toMatchTextContent(message);
      await flushPendingUpdates();
      expect(writes).toEqual(["save"]);
      expect(createdBodies).toEqual([]);
      const reopen = page.getByRole("button", {
        name: REOPEN_CONFIGURATION_LABEL,
      });
      await reopen.click();
      const notReopened = page.getByRole("status").filter({
        hasText: "The console could not open alcove.yaml again",
      });
      await expect
        .element(page.getByText(reason, { exact: true }))
        .toBeVisible();
      await expect.element(notReopened).toMatchTextContent(reason);
      await expect.element(spoken).not.toBeInTheDocument();
      failingRead.on = false;
      await reopen.click();
      await expect.element(notReopened).not.toBeInTheDocument();
      await startRuns();
      expect(createdBodies).toEqual([
        expect.objectContaining({ mountedConfigurationOpened: true }),
      ]);
    },
  );

  test("a start whose save of a shared folder changes nothing runs in one click", async () => {
    await reviewSharedFolder({
      "/new": { opened: openedFolder(), unchanged: true },
    });
    await changeFolder("/new");
    await startRuns();
    expect(writes).toEqual(["save", "create"]);
  });

  test("a start that saves another setting runs in one click", async () => {
    await reviewSharedFolder({});
    await openDisclosure(/^Everything else/);
    await page.getByLabelText("about", { exact: true }).fill("a note");
    await startRuns();
    expect(writes).toEqual(["save", "create"]);
    expect(savedBodies).toEqual([{ otherSettings: { about: "a note" } }]);
  });

  test("a changed key passphrase stops Start waiting for the one the file names", async () => {
    const setting = "connection.server.private_key_passphrase";
    await reviewOpenedRun("sftp", undefined, undefined, {
      document: {
        ...CONFIG_DOCUMENT,
        server: { ...PINNED_SERVER, credentialMethod: "private_key" },
        metadata: STATED_COLUMNS,
      },
      unreadableCredentials: [setting],
    });
    const start = page.getByRole("button", {
      name: START_OPENED_EXCHANGE_LABEL,
    });
    const prompt = page.getByText(unreadableCredentialPrompt(setting));
    await expect.element(prompt).toBeInTheDocument();
    await expect.element(start).toBeDisabled();

    await page.getByRole("button", { name: "Edit connection" }).click();
    await page
      .getByRole("group", { name: "Key passphrase" })
      .getByLabelText("File reference")
      .fill("@/secrets/phrase.txt");
    await page.getByRole("button", { name: "Use this connection" }).click();
    await expect.element(start).toBeEnabled();
    expect(prompt.query()).toBeNull();

    await start.click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(savedBodies).toEqual([
      {
        server: {
          privateKeyPassphrase: { kind: "ref", ref: "@/secrets/phrase.txt" },
        },
      },
    ]);
  });

  test("a saved SFTP server stands as the file's where the console could not open the file again", async () => {
    const reopenRefusal = "Set metadata[0].type to ssn.";
    await editOpenedHost(
      "new-server.example.org",
      {},
      {
        written: true,
        reopenRefusal,
      },
    );
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    await expect
      .element(page.getByText(reopenRefusal, { exact: false }))
      .toBeVisible();
    expect(savedBodies).toEqual([
      {
        server: {
          host: "new-server.example.org",
          hostKeyFingerprint: NEW_SERVER_FINGERPRINT,
        },
      },
    ]);
    await expect
      .element(page.getByRole("button", { name: "Undo connection changes" }))
      .not.toBeInTheDocument();
    expect(app.container.textContent).toContain("new-server.example.org");
    expect(app.container.textContent).not.toContain(PINNED_SERVER.host);
  });

  test("a saved SFTP server whose file did not open again asks again for the credential chosen for the old one", async () => {
    const setting = "connection.server.password";
    await editOpenedHost(
      "new-server.example.org",
      { unreadableCredentials: [setting], suppliedCredentials: [setting] },
      {
        written: true,
        reopenRefusal: "Set metadata[0].type to ssn.",
      },
    );
    const held = page.getByText(CREDENTIAL_SUPPLIED_FOR_RUN);
    await expect.element(held).toBeInTheDocument();
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    await expect
      .element(page.getByText(unreadableCredentialPrompt(setting)))
      .toBeInTheDocument();
    await expect.element(held).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeDisabled();
  });

  test("the late answer to a credential given for a run is ignored once the configuration was opened again", async () => {
    const setting = "connection.server.password";
    await reviewOpenedRun("sftp", undefined, undefined, {
      unreadableCredentials: [setting],
    });
    const giveCredential = async (): Promise<void> => {
      await page
        .getByLabelText("File reference")
        .fill("@/secrets/password.txt");
      await page
        .getByRole("button", { name: USE_CREDENTIAL_FOR_RUN_LABEL })
        .click();
    };
    const release = holdAnswers(credentialSupplyHold);
    await giveCredential();
    await vi.waitFor(() => expect(credentialSupplyHold.requests).toBe(1));
    await goToFileStep();
    await closeButton().click();
    await openConfiguration();
    await continueToReviewStep();
    const prompt = page.getByText(unreadableCredentialPrompt(setting));
    await expect.element(prompt).toBeInTheDocument();

    release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect.element(prompt).toBeInTheDocument();
    await expect.element(startButton()).toBeDisabled();

    await giveCredential();
    await expect
      .element(page.getByText(CREDENTIAL_SUPPLIED_FOR_RUN))
      .toBeInTheDocument();
    await expect.element(startButton()).toBeEnabled();
  });

  test.each<{
    name: string;
    label: RegExp;
    value: string;
    server: { host?: string; path?: string; hostKeyFingerprint?: string };
    taken: boolean;
    reopenRefusal?: string;
  }>([
    {
      name: "ignored once a new host is saved",
      label: /^SFTP server address/,
      value: "sftp2.partner.example",
      server: {
        host: "sftp2.partner.example",
        hostKeyFingerprint: NEW_SERVER_FINGERPRINT,
      },
      taken: false,
    },
    {
      name: "ignored once a new host is saved and not reopened",
      label: /^SFTP server address/,
      value: "sftp2.partner.example",
      server: {
        host: "sftp2.partner.example",
        hostKeyFingerprint: NEW_SERVER_FINGERPRINT,
      },
      taken: false,
      reopenRefusal: "alcove.yaml could not be read",
    },
    {
      name: "taken once a new folder is saved",
      label: /^Folder$/,
      value: "/exchange2",
      server: { path: "/exchange2" },
      taken: true,
    },
  ])(
    "the late answer to a credential given for a run is $name",
    async ({ label, value, server, taken, reopenRefusal }) => {
      const setting = "connection.server.password";
      await reviewOpenedRun(
        "sftp",
        undefined,
        undefined,
        {
          document: {
            ...CONFIG_DOCUMENT,
            server: PINNED_SERVER,
            metadata: STATED_COLUMNS,
          },
          unreadableCredentials: [setting],
        },
        undefined,
        {
          written: true,
          ...(reopenRefusal !== undefined
            ? { reopenRefusal }
            : {
                connection: {
                  server: { ...PINNED_SERVER, ...server },
                  warnings: [],
                  unreadableCredentials: [setting],
                },
              }),
        },
      );
      const release = holdAnswers(credentialSupplyHold);
      await page
        .getByLabelText("File reference")
        .fill("@/secrets/password.txt");
      await page
        .getByRole("button", { name: USE_CREDENTIAL_FOR_RUN_LABEL })
        .click();
      await vi.waitFor(() => expect(credentialSupplyHold.requests).toBe(1));
      await page.getByRole("button", { name: "Edit connection" }).click();
      await page.getByLabelText(label).fill(value);
      if (server.hostKeyFingerprint !== undefined)
        await page
          .getByLabelText("Server fingerprint")
          .fill(server.hostKeyFingerprint);
      await page.getByRole("button", { name: "Use this connection" }).click();
      await page
        .getByRole("button", { name: "Save changes to alcove.yaml" })
        .click();
      await vi.waitFor(() => expect(writes).toEqual(["save"]));
      expect(savedBodies).toEqual([{ server }]);
      await expect
        .element(page.getByText(OPENED_SFTP_SERVER_EDITED_NOTE))
        .not.toBeInTheDocument();
      const prompt = page.getByText(unreadableCredentialPrompt(setting));
      await expect.element(prompt).toBeInTheDocument();
      await expect.element(startButton()).toBeDisabled();

      release();
      if (taken) {
        await expect
          .element(page.getByText(CREDENTIAL_SUPPLIED_FOR_RUN))
          .toBeInTheDocument();
        await expect.element(startButton()).toBeEnabled();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      await expect.element(prompt).toBeInTheDocument();
      await expect.element(startButton()).toBeDisabled();
    },
  );

  test("a credential for a run waits while a save runs, which can change the server it is for", async () => {
    const setting = "connection.server.password";
    const host = "sftp2.partner.example";
    await editOpenedHost(
      host,
      { unreadableCredentials: [setting] },
      {
        written: true,
        connection: {
          server: { ...PINNED_SERVER, host },
          warnings: [],
          unreadableCredentials: [setting],
        },
      },
    );
    await page.getByLabelText("File reference").fill("@/secrets/password.txt");
    const use = page.getByRole("button", {
      name: USE_CREDENTIAL_FOR_RUN_LABEL,
    });
    await expect.element(use).toBeEnabled();
    const release = holdSave();
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    await expect.element(use).toBeDisabled();
    await expect
      .element(use)
      .toHaveAccessibleDescription(CONFIGURATION_BUSY_HOLD);
    expect(credentialSupplyHold.requests).toBe(0);

    release();
    await expect.element(use).toBeEnabled();
    await expect.element(startButton()).toBeDisabled();
    await use.click();
    await expect
      .element(page.getByText(CREDENTIAL_SUPPLIED_FOR_RUN))
      .toBeInTheDocument();
    await expect.element(startButton()).toBeEnabled();
    expect(credentialSupplyHold.servers).toEqual([
      { host, username: PINNED_SERVER.username },
    ]);
  });

  test("a credential for a run names the server shown, and one the console refuses over another is not shown as given", async () => {
    const setting = "connection.server.password";
    await reviewOpenedRun("sftp", undefined, undefined, {
      document: {
        ...CONFIG_DOCUMENT,
        server: { ...PINNED_SERVER, port: 2222 },
        metadata: STATED_COLUMNS,
      },
      unreadableCredentials: [setting],
    });
    credentialSupplyHold.refusal = "alcove.yaml names another server.";
    await page.getByLabelText("File reference").fill("@/secrets/password.txt");
    await page
      .getByRole("button", { name: USE_CREDENTIAL_FOR_RUN_LABEL })
      .click();
    await expect
      .element(page.getByText(credentialSupplyHold.refusal))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: USE_CREDENTIAL_FOR_RUN_LABEL }))
      .toHaveFocus();
    expect(credentialSupplyHold.servers).toEqual([
      {
        host: PINNED_SERVER.host,
        port: 2222,
        username: PINNED_SERVER.username,
      },
    ]);
    await expect
      .element(page.getByText(unreadableCredentialPrompt(setting)))
      .toBeInTheDocument();
    await expect.element(startButton()).toBeDisabled();
  });

  test("a credential for a run waits after a save the console did not confirm, until the file is opened again", async () => {
    const setting = "connection.server.password";
    await editOpenedHost("sftp2.partner.example", {
      unreadableCredentials: [setting],
    });
    await page.getByLabelText("File reference").fill("@/secrets/password.txt");
    const use = page.getByRole("button", {
      name: USE_CREDENTIAL_FOR_RUN_LABEL,
    });
    await expect.element(use).toBeEnabled();
    laterSaveAnswer.answer = { status: 500, body: {} };
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    await expect
      .element(page.getByText(UNCONFIRMED_WRITE_ALERTS.save.title).first())
      .toBeInTheDocument();
    await expect.element(use).toBeDisabled();
    await expect
      .element(use)
      .toHaveAccessibleDescription(UNCONFIRMED_WRITE_HOLD);
    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect.element(use).toBeEnabled();
  });

  test("separate folders on an opened file's connection keep every file, locked until it names one folder again", async () => {
    await reviewOpenedRun("sftp", undefined, undefined, {
      document: {
        ...CONFIG_DOCUMENT,
        server: PINNED_SERVER,
        metadata: STATED_COLUMNS,
      },
    });
    await page.getByRole("button", { name: "Edit connection" }).click();
    await page.getByRole("button", { name: "Use separate folders" }).click();
    const own = page.getByRole("textbox", { name: OWN_FOLDER_LABEL });
    await expect
      .element(own)
      .toHaveAccessibleDescription(
        "Alcove then keeps every exchange file on the server.",
      );
    await page.getByRole("textbox", { name: PARTNER_FOLDER_LABEL }).fill("/in");
    await own.fill("/out");
    await page.getByRole("button", { name: "Use this connection" }).click();

    await openDisclosure(/How files are handled/);
    const retain = page.getByRole("checkbox", { name: RETAIN_FILES_LABEL });
    const lockedReason = page.getByText(SPLIT_PAIR_RETAIN_LOCKED_REASON);
    await expect.element(retain).toBeChecked();
    await expect.element(retain).toBeDisabled();
    await expect.element(lockedReason).toBeInTheDocument();

    await page.getByRole("button", { name: "Undo connection changes" }).click();
    await expect.element(retain).not.toBeChecked();
    await expect.element(retain).toBeEnabled();
    expect(lockedReason.query()).toBeNull();

    await page.getByRole("button", { name: "Edit connection" }).click();
    await page.getByRole("button", { name: "Use separate folders" }).click();
    await page.getByRole("textbox", { name: PARTNER_FOLDER_LABEL }).fill("/in");
    await own.fill("/out");
    await page.getByRole("button", { name: "Use this connection" }).click();
    const start = page.getByRole("button", {
      name: START_OPENED_EXCHANGE_LABEL,
    });
    await start.click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(savedBodies[0]).toMatchObject({
      retainFiles: true,
      server: { inboundPath: "/in", outboundPath: "/out" },
    });
  });

  test("an sftp configuration whose save is refused at the start starts no run", async () => {
    const refusal =
      "The alcove.yaml in your working folder changed since you opened it.";
    await reviewOpenedRun("sftp", undefined, {
      error: refusal,
      reason: "configuration-changed",
    });
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    await expect
      .element(
        page.getByText("Your changes were not saved to alcove.yaml").first(),
      )
      .toBeInTheDocument();
    await expect.element(page.getByText(refusal).first()).toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: REOPEN_CONFIGURATION_LABEL }))
      .toBeInTheDocument();
    expect(createdBodies).toEqual([]);
  });

  test("a run started while it is open withholds both controls and sends no invitation", async () => {
    await startOpenedSftpRun();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Waiting for your partner");
    expect(
      page.getByRole("heading", { name: "Share this invitation" }).query(),
    ).toBeNull();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(createdBodies[0]).toMatchObject({
      mountedConfigurationOpened: true,
    });
    expect(createdBodies[0]).not.toHaveProperty("sharedSecret");
    expect(mintHarness.mints).toBe(0);

    // Back to the step the load sits on: the terms it filled are sealed, so
    // neither opening another configuration nor closing this one is offered.
    window.history.back();
    window.history.back();
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your file");
    expect(
      page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: CLOSE_CONFIGURATION_LABEL }).query(),
    ).toBeNull();
  });
});

// The CLI judges an opened file against the input, so the page holds nothing on
// whether the two can be matched.
describe("an opened configuration over an input no built-in key covers", () => {
  /** An input whose column names no built-in key reads, and none of the
   * opened file's keys either. */
  const UNCOVERED_PROFILE = {
    ...CLIENTS_PROFILE,
    columns: ["member_code", "enrollment_ref"],
    columnSamples: [
      { column: "member_code", values: ["1", "2"] },
      { column: "enrollment_ref", values: ["A", "B"] },
    ],
  };
  const DOCUMENTS = {
    sftp: { ...CONFIG_DOCUMENT, metadata: STATED_COLUMNS },
    filedrop: {
      channel: "filedrop",
      linkageTerms: CONFIG_DOCUMENT.linkageTerms,
      metadata: STATED_COLUMNS,
    },
    webrtc: {
      channel: "webrtc",
      signalingServer: "wss://signal.example.org/api/",
      linkageTerms: CONFIG_DOCUMENT.linkageTerms,
      metadata: STATED_COLUMNS,
    },
  };
  const unmatchable = () =>
    page.getByText("This file cannot be matched").query();
  const start = () =>
    page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL });
  const columnsShared = () =>
    page.getByRole("row", { name: /Columns shared/ }).element().textContent;
  const CHANNELS = ["sftp", "filedrop", "webrtc"] as const;
  const FILE_KEYS = CONFIG_DOCUMENT.linkageTerms.linkageKeys;

  async function openOverUncoveredInput(
    channel: keyof typeof DOCUMENTS,
    answered: Record<string, unknown> = {},
    profile: unknown = UNCOVERED_PROFILE,
    sftp?: unknown,
    check?: unknown,
    answers: Pick<
      NonNullable<Parameters<typeof stubConfigRoute>[1]>,
      "createRefusal" | "saveAnswer"
    > = {},
  ): Promise<void> {
    stubConfigRoute(
      {
        status: 200,
        body: {
          ...(openedBody(DOCUMENTS[channel]) as Record<string, unknown>),
          ...answered,
        },
      },
      {
        files: [CLIENTS_FILE],
        profile,
        ...(sftp !== undefined ? { sftp } : {}),
        ...(check !== undefined ? { check } : {}),
        ...answers,
      },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await commitFile();
  }

  async function continueToReview(): Promise<void> {
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
  }

  test.each(CHANNELS)(
    "an unedited %s file is run as written, with nothing on the steps held",
    async (channel) => {
      await openOverUncoveredInput(channel);
      expect(unmatchable()).toBeNull();
      await continueToReview();
      await expect.element(start()).toBeEnabled();
      expect(
        document.querySelector('section[aria-label="Problems"]'),
      ).toBeNull();

      await start().click();
      await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
      expect(unmatchable()).toBeNull();
      expect(writes).toEqual(["save", "create"]);
      for (const block of ["linkageTerms", "metadata", "standardization"])
        expect(savedBodies[0]).not.toHaveProperty(block);
      expect(createdBodies[0]).toMatchObject({
        channel,
        mountedConfigurationOpened: true,
        linkageTerms: CONFIG_DOCUMENT.linkageTerms,
      });
    },
  );

  test.each(CHANNELS)(
    "a name typed after the input is picked holds nothing on a %s file, and its start writes the file's terms under that name",
    async (channel) => {
      await openOverUncoveredInput(channel);
      const name = page.getByLabelText("Your name");
      await expect.element(name).toHaveValue("County Health");
      await userEvent.fill(name, "Dana Okafor");
      expect(unmatchable()).toBeNull();
      await continueToReview();
      await expect.element(start()).toBeEnabled();

      await start().click();
      await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
      const linkageTerms = {
        ...CONFIG_DOCUMENT.linkageTerms,
        identity: "Dana Okafor",
      };
      expect(savedBodies).toHaveLength(1);
      expect(savedBodies[0]).toMatchObject({
        linkageTerms,
        metadata: STATED_COLUMNS,
      });
      expect(savedBodies[0]).not.toHaveProperty("standardization");
      expect(createdBodies[0]).toMatchObject({ linkageTerms });
    },
  );

  test("the summary, the answers and the Customize facts state the file's keys", async () => {
    await openOverUncoveredInput("sftp");
    await continueToReview();
    await expect
      .element(page.getByText(`${FILE_KEYS.length} keys, tried in order`))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: /Matching keys/ }))
      .toHaveTextContent(`Matching keys ${FILE_KEYS.length} keys`);
    expect(app.container.textContent).toContain(`1. ${FILE_KEYS[0].name}`);
    expect(app.container.textContent).not.toContain("No keys");
  });

  test("the Customize tabs show no check of the file's terms", async () => {
    await openOverUncoveredInput("sftp");
    await continueToReview();
    for (const tab of [/Cleaning/, /Matching keys/, /Legal agreement/]) {
      await page.getByRole("button", { name: tab }).click();
      const back = page.getByRole("button", {
        name: /Back to Review & create/,
      });
      await expect.element(back).toBeInTheDocument();
      expect(app.container.querySelector('[role="alert"]')).toBeNull();
      expect(app.container.querySelector('[aria-invalid="true"]')).toBeNull();
      await back.click();
    }
  });

  test.each(CHANNELS)(
    "a %s file opened again without its metadata sends nothing the first open sent",
    async (channel) => {
      const document = {
        ...DOCUMENTS[channel],
        metadata: SENDING_COLUMNS as typeof STATED_COLUMNS | undefined,
      };
      const mount: Parameters<typeof stubConfigRoute>[1] = {
        files: [CLIENTS_FILE],
        profile: CLIENTS_PROFILE,
        saveRefusal: {
          error: "The alcove.yaml in your working folder changed.",
          reason: "configuration-changed",
        },
      };
      stubConfigRoute({ status: 200, body: openedBody(document) }, mount);
      app.render(createElement(ConsoleInviterScreen));
      await openConfiguration();
      await commitFile();
      await continueToReview();
      await expect.poll(columnsShared).toContain("program_code");

      document.metadata = undefined;
      await start().click();
      await page
        .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
        .click();
      await expect.poll(columnsShared).toContain("None");
      mount.saveRefusal = undefined;
      savedBodies.splice(0);

      await start().click();
      await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
      expect(savedBodies).toHaveLength(1);
      for (const block of ["linkageTerms", "metadata", "standardization"])
        expect(savedBodies[0]).not.toHaveProperty(block);
      expect(createdBodies[0]).toMatchObject({
        mountedConfigurationOpened: true,
      });
      expect(createdBodies[0]).not.toHaveProperty("metadata");
      expect(JSON.stringify(createdBodies[0])).not.toContain("program_code");
    },
  );

  test.each([
    ["absent", 200, { configured: true, present: false }],
    ["unavailable", 500, {}],
    ["refused", 400, { error: "This alcove.yaml is not a configuration." }],
  ] as const)(
    "an open again that ends %s shows and checks the steps' terms before an invitation is created",
    async (_ending, status, body) => {
      const answer: Parameters<typeof stubConfigRoute>[0] = {
        status: 200,
        body: openedBody(DOCUMENTS.sftp),
      };
      stubConfigRoute(answer, {
        files: [CLIENTS_FILE],
        profile: UNCOVERED_PROFILE,
        sftp: {
          configured: true,
          host: "sftp.partner.example",
          port: 22,
          path: "/exchange",
        },
        saveRefusal: {
          error: "The alcove.yaml in your working folder changed.",
          reason: "configuration-changed",
        },
      });
      app.render(createElement(ConsoleInviterScreen));
      await openConfiguration();
      await commitFile();
      await continueToReview();
      await expect
        .element(page.getByRole("button", { name: /Matching keys/ }))
        .toHaveTextContent(`Matching keys ${FILE_KEYS.length} keys`);
      await start().click();
      answer.status = status;
      answer.body = body;
      await page
        .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
        .click();

      await expect
        .element(page.getByRole("button", { name: CREATE_INVITATION_LABEL }))
        .toBeDisabled();
      await expect
        .poll(() => document.querySelector('section[aria-label="Problems"]'))
        .not.toBeNull();
      await expect
        .element(page.getByRole("button", { name: /Matching keys/ }))
        .toHaveTextContent("Matching keys 0 keys");
      expect(app.container.textContent).not.toContain(FILE_KEYS[0].name);
      expect(mintHarness.mints).toBe(0);
    },
  );

  const CHANGE_WITH_SELECTS =
    'You can change these with the "How it is used" selects above.';

  /** A file with two record identifiers, the first sent: the steps hold one,
   * so the open leaves `client_id` unused there. */
  const TWO_IDENTIFIERS = STATED_COLUMNS.map((column) =>
    column.name === "client_id"
      ? { ...column, isPayload: true }
      : column.name === "program_code"
        ? { ...column, type: "identifier", role: "identifier" }
        : column,
  );

  test.each(CHANNELS)(
    "a %s file whose sent identifier the steps cannot hold is named as sent, until an edit, which its start saves though set back",
    async (channel) => {
      await openOverUncoveredInput(
        channel,
        { document: { ...DOCUMENTS[channel], metadata: TWO_IDENTIFIERS } },
        CLIENTS_PROFILE,
      );
      await page
        .getByRole("button", { name: "Continue to matching & sharing" })
        .click();
      const noneSent = page.getByText("No columns are sent to your partner");
      const chips = () =>
        [...document.querySelectorAll("li")].map((item) => item.textContent);
      const use = page.getByLabelText(/How .*client_id.* is used/);
      await expect.element(use).toHaveValue("ignored");
      expect(chips()).toContain("client_id");
      expect(noneSent.query()).toBeNull();
      expect(app.container.textContent).not.toContain(CHANGE_WITH_SELECTS);

      await userEvent.selectOptions(use, "payload");
      await userEvent.selectOptions(use, "ignored");
      await expect.element(noneSent).toBeInTheDocument();
      await page
        .getByRole("button", { name: "Continue to review & create" })
        .click();
      expect(columnsShared()).toContain("None");
      await expect
        .element(page.getByText(EDITED_TERMS_TITLE).first())
        .toBeInTheDocument();

      await start().click();
      await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
      expect(savedBodies).toHaveLength(1);
      const { metadata } = savedBodies[0] as {
        metadata: typeof STATED_COLUMNS;
      };
      expect(metadata.find(({ name }) => name === "client_id")).toMatchObject({
        role: "ignored",
        isPayload: false,
      });
    },
  );

  test.each(CHANNELS)(
    "a %s file sending a column the input lacks warns of the partner's terms only after an edit, whose start saves none of that column",
    async (channel) => {
      const office = {
        name: "office",
        type: "other",
        role: "payload",
        isPayload: true,
      };
      await openOverUncoveredInput(
        channel,
        {
          document: {
            ...DOCUMENTS[channel],
            metadata: [...STATED_COLUMNS, office],
          },
        },
        CLIENTS_PROFILE,
      );
      await continueToReview();
      await expect.poll(columnsShared).toContain("office");
      expect(app.container.textContent).not.toContain(EDITED_TERMS_TITLE);

      window.history.back();
      const use = page.getByLabelText(/How .*program_code.* is used/);
      await expect.element(use).toBeInTheDocument();
      expect(app.container.textContent).not.toContain(CHANGE_WITH_SELECTS);
      await userEvent.selectOptions(use, "payload");
      expect(app.container.textContent).toContain(CHANGE_WITH_SELECTS);
      await userEvent.selectOptions(use, "ignored");
      await page
        .getByRole("button", { name: "Continue to review & create" })
        .click();
      expect(columnsShared()).toContain("None");
      await expect
        .element(page.getByText(EDITED_TERMS_TITLE).first())
        .toBeInTheDocument();
      expect(app.container.textContent).toContain(
        "close the configuration and open it again before you start",
      );

      await start().click();
      await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
      expect(savedBodies).toHaveLength(1);
      expect(savedBodies[0]).toHaveProperty("linkageTerms");
      expect(JSON.stringify(savedBodies[0])).not.toContain("office");
    },
  );

  test.each(CHANNELS)(
    "a column role changed and set back over a %s file the steps hold whole is no edit",
    async (channel) => {
      await openOverUncoveredInput(channel, {}, CLIENTS_PROFILE);
      await page
        .getByRole("button", { name: "Continue to matching & sharing" })
        .click();
      const use = page.getByLabelText(/How .*program_code.* is used/);
      await userEvent.selectOptions(use, "payload");
      await userEvent.selectOptions(use, "ignored");
      await page
        .getByRole("button", { name: "Continue to review & create" })
        .click();
      await start().click();
      await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
      for (const block of ["linkageTerms", "metadata", "standardization"])
        expect(savedBodies[0]).not.toHaveProperty(block);
    },
  );

  test.each(CHANNELS)(
    "a start after a cleaning-only edit writes the cleaning into a %s file",
    async (channel) => {
      const linkageTerms = getDefaultLinkageTerms(
        "County Health",
        STATED_COLUMNS as Metadata,
      );
      await openOverUncoveredInput(
        channel,
        { document: { ...DOCUMENTS[channel], linkageTerms } },
        CLIENTS_PROFILE,
      );
      await continueToReview();
      await page.getByRole("button", { name: /Cleaning/ }).click();
      await page.getByTestId("field-card-toggle").first().click();
      await page
        .getByRole("button", { name: /^Remove / })
        .first()
        .click();
      await page
        .getByRole("button", { name: /Back to Review & create/ })
        .click();
      expect(app.container.textContent).not.toContain(EDITED_TERMS_TITLE);

      await start().click();
      await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
      const { standardization } = createdBodies[0] as {
        standardization: Array<unknown>;
      };
      expect(standardization.length).toBeGreaterThan(0);
      expect(savedBodies).toHaveLength(1);
      expect(savedBodies[0]).toMatchObject({ standardization });
    },
  );

  /** Remove the first cleaning step of the first cleaned field. */
  async function removeCleaningStep(): Promise<void> {
    await page.getByRole("button", { name: /Cleaning/ }).click();
    await page.getByTestId("field-card-toggle").first().click();
    await page
      .getByRole("button", { name: /^Remove / })
      .first()
      .click();
    await page.getByRole("button", { name: /Back to Review & create/ }).click();
  }

  /** On the matching step, choose `value` in the select `label` names. */
  async function chooseOnMatching(
    label: string | RegExp,
    value: string,
  ): Promise<void> {
    window.history.back();
    await userEvent.selectOptions(page.getByLabelText(label), value);
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect.element(start()).toBeInTheDocument();
  }
  const OWN_COLUMNS_LABEL =
    "What your result file holds beside your partner's values";
  const IDENTIFIER_USE = /How .*client_id.* is used/;

  test.each(
    CHANNELS.flatMap((channel) =>
      [
        {
          edit: "a cleaning step",
          make: removeCleaningStep,
          saved: ["standardization"],
        },
        {
          edit: "a cleaning step and the own-column choice",
          make: async () => {
            await chooseOnMatching(OWN_COLUMNS_LABEL, "all");
            await removeCleaningStep();
          },
          saved: ["standardization", "includeOwnColumns"],
        },
        {
          edit: "the role of a column not sent",
          make: () => chooseOnMatching(IDENTIFIER_USE, "ignored"),
          undo: () => chooseOnMatching(IDENTIFIER_USE, "identifier"),
          saved: ["metadata"],
        },
      ].map((change) => ({ channel, ...change })),
    ),
  )(
    "a terms update is not applied to a $channel file over $edit changed, which a start saves",
    async ({ channel, make, saved, ...change }) => {
      const linkageTerms = getDefaultLinkageTerms(
        "County Health",
        STATED_COLUMNS as Metadata,
      );
      await openOverUncoveredInput(
        channel,
        { document: { ...DOCUMENTS[channel], linkageTerms } },
        CLIENTS_PROFILE,
      );
      await continueToReview();
      const apply = page.getByRole("button", {
        name: APPLY_TERMS_LABEL,
        exact: true,
      });
      await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("update");
      await expect.element(apply).toBeEnabled();
      await make();
      await expect.element(apply).toBeDisabled();
      await expect
        .element(apply)
        .toHaveAccessibleDescription(
          applyOverUnsavedChangesHold({ terms: true, placedInPart: false }),
        );
      await apply.click({ force: true });
      await flushPendingUpdates();
      expect(applyTermsRoute.requests).toBe(0);
      if ("undo" in change && change.undo !== undefined) {
        await change.undo();
        await expect.element(apply).toBeEnabled();
        await make();
        await expect.element(apply).toBeDisabled();
      }

      await start().click();
      await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
      expect(savedBodies).toHaveLength(1);
      for (const block of saved) expect(savedBodies[0]).toHaveProperty(block);
    },
  );

  test.each(
    CHANNELS.flatMap((channel) =>
      [START_OPENED_EXCHANGE_LABEL, SAVE_AND_MAKE_TERMS_UPDATE_LABEL].map(
        (action) => [channel, action] as const,
      ),
    ),
  )(
    "edited terms a transform check refuses are not written into a %s file by %s",
    async (channel, action) => {
      const linkageTerms = {
        ...CONFIG_DOCUMENT.linkageTerms,
        linkageKeys: FILE_KEYS.map((key) => ({
          ...key,
          elements: key.elements.map((element) => ({
            ...element,
            transform: [{ function: "pad_left", params: {} }],
          })),
        })),
      };
      await openOverUncoveredInput(
        channel,
        { document: { ...DOCUMENTS[channel], linkageTerms } },
        CLIENTS_PROFILE,
      );
      await continueToReview();
      await changeTerms();
      await page.getByRole("button", { name: action }).click();
      await expect
        .element(page.getByText("A transform step cannot be built").first())
        .toBeInTheDocument();
      expect(savedBodies).toEqual([]);
      expect(createdBodies).toEqual([]);
      expect(termsUpdateAnswer.requests).toBe(0);
      await expect
        .element(page.getByRole("button", { name: action }))
        .toBeEnabled();
      await expect.element(start()).toBeEnabled();
    },
  );

  const cleanedTerms = () => ({
    linkageTerms: getDefaultLinkageTerms(
      "County Health",
      STATED_COLUMNS as Metadata,
    ),
  });
  const saveSteps = () =>
    page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL });

  test.each(
    CHANNELS.flatMap((channel) => [
      { channel, answer: "written", line: SETTINGS_SAVED },
      { channel, answer: "unchanged", line: SETTINGS_ALREADY_SAVED },
    ]),
  )(
    "a save ($answer) of a $channel file says it left a cleaning step out, until a start writes it",
    async ({ channel, answer, line }) => {
      await openOverUncoveredInput(
        channel,
        { document: { ...DOCUMENTS[channel], ...cleanedTerms() } },
        CLIENTS_PROFILE,
        undefined,
        undefined,
        {
          createRefusal: "opened-configuration-not-runnable",
          saveAnswer: {
            written: true,
            ...(answer === "unchanged" ? { unchanged: true } : {}),
          },
        },
      );
      await continueToReview();
      const leftOut = termsNotSavedLine({
        reopenRefused: false,
        runWithheld: false,
        termsEdited: false,
        placedInPart: false,
      });
      await openDisclosure(/Receipts and record keeping/);
      const note = page.getByLabelText("Retention note", { exact: true });
      await userEvent.fill(note, "Destroyed after 90 days.");
      await saveSteps().click();
      await expect
        .element(page.getByText(line, { exact: true }))
        .toBeInTheDocument();

      await userEvent.fill(note, "Destroyed after 30 days.");
      await removeCleaningStep();
      await saveSteps().click();
      await expect
        .element(page.getByText(`${line} ${leftOut}`, { exact: true }))
        .toBeInTheDocument();
      expect(savedBodies[1]).not.toHaveProperty("standardization");

      await start().click();
      await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
      expect(savedBodies[2]).toHaveProperty("standardization");
      await page.getByRole("button", { name: "Start over" }).click();
      await expect.element(start()).toBeEnabled();
      expect(app.container.textContent).not.toContain(leftOut);
    },
  );

  test.each([
    { channel: "webrtc", line: CONFIGURATION_SAVED },
    { channel: "sftp", line: SETTINGS_SAVED },
  ] as const)(
    "a save of a $channel file whose run is held says it left a cleaning step out",
    async ({ channel, line }) => {
      await openOverUncoveredInput(
        channel,
        { document: { ...DOCUMENTS[channel], ...cleanedTerms() } },
        CLIENTS_PROFILE,
        undefined,
        KEYLESS_CHECK,
      );
      await continueToReview();
      await removeCleaningStep();
      await saveSteps().click();
      const leftOut = termsNotSavedLine({
        reopenRefused: false,
        runWithheld: true,
        termsEdited: false,
        placedInPart: false,
      });
      await expect
        .element(page.getByText(`${line} ${leftOut}`, { exact: true }))
        .toBeInTheDocument();
      expect(savedBodies).toHaveLength(1);
      expect(savedBodies[0]).not.toHaveProperty("standardization");
    },
  );

  test("a save that leaves a file the console cannot open says to make a cleaning step's change again, and advises no start", async () => {
    const reopenRefusal = "Set metadata[0].type to ssn.";
    await openOverUncoveredInput(
      "sftp",
      { document: { ...DOCUMENTS.sftp, ...cleanedTerms() } },
      CLIENTS_PROFILE,
      undefined,
      undefined,
      { saveAnswer: { written: true, reopenRefusal } },
    );
    await continueToReview();
    await removeCleaningStep();
    await saveSteps().click();
    const leftOut = termsNotSavedLine({
      reopenRefused: true,
      runWithheld: false,
      termsEdited: false,
      placedInPart: false,
    });
    await expect
      .element(
        page.getByText(
          `${SETTINGS_SAVED_REOPEN_REFUSED} ${reopenRefusal} ${leftOut}`,
          { exact: true },
        ),
      )
      .toBeInTheDocument();
    expect(leftOut).not.toContain(START_OPENED_EXCHANGE_LABEL);
    expect(savedBodies[0]).not.toHaveProperty("standardization");
  });

  test.each([
    {
      end: "refused",
      refusal: { error: "The console could not write alcove.yaml." },
      line: "The console could not write alcove.yaml.",
      hold: applyOverUnsavedChangesHold({ terms: true, placedInPart: false }),
    },
    {
      end: "not answered",
      answer: { status: 500, body: {} },
      line: UNCONFIRMED_WRITE_ALERTS.save.title,
      hold: UNCONFIRMED_WRITE_HOLD,
    },
  ])(
    "a save over a removed cleaning step that is $end does not say what a save left out, and the step stays unsaved",
    async ({ line, hold, refusal, answer }) => {
      await openOverUncoveredInput(
        "sftp",
        { document: { ...DOCUMENTS.sftp, ...cleanedTerms() } },
        CLIENTS_PROFILE,
      );
      await continueToReview();
      await removeCleaningStep();
      await page.getByLabelText(TERMS_APPLY_INPUT_LABEL).fill("update");
      laterSaveRefusal.body = refusal;
      laterSaveAnswer.answer = answer;
      await saveSteps().click();
      await expect.element(page.getByText(line, { exact: true })).toBeVisible();
      await expect
        .element(
          page.getByRole("button", { name: APPLY_TERMS_LABEL, exact: true }),
        )
        .toHaveAccessibleDescription(hold);
      expect(app.container.textContent).not.toContain(
        termsNotSavedLine({
          reopenRefused: false,
          runWithheld: false,
          termsEdited: false,
          placedInPart: false,
        }),
      );
    },
  );

  test("a cleaning step removed after a save and make a terms update is said not to be in the file", async () => {
    await openOverUncoveredInput(
      "sftp",
      { document: { ...DOCUMENTS.sftp, ...cleanedTerms() } },
      CLIENTS_PROFILE,
    );
    await continueToReview();
    await changeTerms();
    await page
      .getByRole("button", { name: SAVE_AND_MAKE_TERMS_UPDATE_LABEL })
      .click();
    await expect
      .element(page.getByRole("button", { name: "Show full update" }))
      .toBeInTheDocument();
    expect(savedBodies).toHaveLength(1);
    expect(savedBodies[0]).toHaveProperty("linkageTerms");
    await expect
      .element(page.getByText(SETTINGS_SAVED, { exact: true }))
      .toBeInTheDocument();

    await removeCleaningStep();
    const leftOut = termsNotSavedLine({
      reopenRefused: false,
      runWithheld: false,
      termsEdited: false,
      placedInPart: false,
    });
    await expect
      .element(page.getByText(`${SETTINGS_SAVED} ${leftOut}`, { exact: true }))
      .toBeInTheDocument();
  });

  test("a file whose run is held is still saved, with no terms", async () => {
    await openOverUncoveredInput(
      "webrtc",
      {},
      UNCOVERED_PROFILE,
      undefined,
      KEYLESS_CHECK,
    );
    await continueToReview();
    await page
      .getByRole("button", { name: "Save changes to alcove.yaml" })
      .click();
    await expect
      .element(page.getByText(CONFIGURATION_SAVED).first())
      .toBeInTheDocument();
    expect(savedBodies).toHaveLength(1);
    expect(savedBodies[0]).not.toHaveProperty("linkageTerms");
  });

  test("terms edited on the steps are still checked before they are saved into the file", async () => {
    await openOverUncoveredInput("sftp");
    await continueToReview();
    await expect.element(start()).toBeEnabled();
    await changeTerms();
    await expect.element(start()).toBeDisabled();
    await expect
      .poll(() => document.querySelector('section[aria-label="Problems"]'))
      .not.toBeNull();
  });

  /** An input holding a common ID beside `columns`. */
  const commonIdProfile = (...columns: Array<string>) => ({
    ...CLIENTS_PROFILE,
    columns: ["Medicaid ID", ...columns],
    columnSamples: ["Medicaid ID", ...columns].map((column) => ({
      column,
      values: ["1", "2"],
    })),
  });

  test.each(CHANNELS)(
    "a %s file whose key reads a Common ID runs as written, and the page asks for no key",
    async (channel) => {
      const linkageTerms = {
        ...CONFIG_DOCUMENT.linkageTerms,
        linkageFields: [{ name: "member", type: "common_id" }],
        linkageKeys: [{ name: "Member", elements: [{ field: "member" }] }],
      };
      const { metadata: _metadata, ...unstated } = DOCUMENTS[channel];
      const spoken: Array<string> = [];
      const observer = new MutationObserver(() => {
        for (const region of document.querySelectorAll("[aria-live]"))
          spoken.push(region.textContent);
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      try {
        await openOverUncoveredInput(
          channel,
          { document: { ...unstated, linkageTerms } },
          commonIdProfile("last_name", "dob"),
        );
        expect(unmatchable()).toBeNull();
        await page
          .getByRole("button", { name: "Continue to matching & sharing" })
          .click();
        await expect
          .element(page.getByRole("heading", { name: "Matching & sharing" }))
          .toBeInTheDocument();
        expect(page.getByText(/^No matching key uses/).query()).toBeNull();
        await page
          .getByRole("button", { name: "Continue to review & create" })
          .click();
        await expect.element(start()).toBeEnabled();
        expect(page.getByText(COMMON_ID_NEEDS_KEY_MESSAGE).query()).toBeNull();
        await start().click();
        await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
      } finally {
        observer.disconnect();
      }
      expect(spoken.join("\n")).toContain(
        "Loaded the configuration's matching terms",
      );
      expect(spoken.join("\n")).not.toContain(COMMON_ID_NEEDS_KEY_MESSAGE);
      expect(savedBodies[0]).not.toHaveProperty("linkageTerms");
      expect(createdBodies[0]).toMatchObject({ channel, linkageTerms });
    },
  );

  test("a Common ID no key of the file reads is named on the columns step and holds nothing", async () => {
    const { metadata: _metadata, ...unstated } = DOCUMENTS.sftp;
    await openOverUncoveredInput(
      "sftp",
      { document: unstated },
      commonIdProfile("first_name", "last_name", "dob"),
    );
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await expect
      .element(
        page.getByText(
          unusedCommonIdNote(
            "matching key",
            isolatedColumnName("Medicaid ID"),
            "expert authoring under Customize > Matching keys",
          ),
        ),
      )
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect.element(start()).toBeEnabled();
  });

  test("an sftp file with separate folders runs as written, with keeping its files locked on", async () => {
    const { server } = DOCUMENTS.sftp;
    await openOverUncoveredInput("sftp", {
      document: {
        ...DOCUMENTS.sftp,
        server: { ...server, inboundPath: "/in", outboundPath: "/out" },
        options: { retainFiles: true },
      },
    });
    await continueToReview();
    await expect.element(start()).toBeEnabled();
    await openDisclosure(/How files are handled/);
    const retain = page.getByRole("checkbox", {
      name: RETAIN_FILES_LABEL,
    });
    await expect.element(retain).toBeChecked();
    await expect.element(retain).toBeDisabled();
    await expect
      .element(page.getByText(SPLIT_PAIR_RETAIN_LOCKED_REASON))
      .toBeInTheDocument();

    await start().click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(savedBodies).toEqual([{}]);
    expect(createdBodies[0]).toMatchObject({ options: { retainFiles: true } });
  });

  test("separate folders on the console's own connection do not keep the files of an opened one-folder file", async () => {
    await openOverUncoveredInput("sftp", {}, UNCOVERED_PROFILE, {
      configured: true,
      host: "other.example.org",
      port: 22,
      inboundPath: "/in",
      outboundPath: "/out",
    });
    await continueToReview();
    await openDisclosure(/How files are handled/);
    const retain = page.getByRole("checkbox", {
      name: RETAIN_FILES_LABEL,
    });
    await expect.element(retain).not.toBeChecked();
    await expect.element(retain).toBeEnabled();

    await start().click();
    await vi.waitFor(() => expect(createdBodies).toHaveLength(1));
    expect(JSON.stringify([savedBodies[0], createdBodies[0]])).not.toContain(
      '"retainFiles":true',
    );
  });

  test("closing the configuration checks the input again", async () => {
    await openOverUncoveredInput("sftp");
    expect(unmatchable()).toBeNull();
    await expect
      .element(page.getByLabelText("Your name"))
      .toHaveValue("County Health");
    await page.getByRole("button", { name: CLOSE_CONFIGURATION_LABEL }).click();
    await expect
      .element(page.getByText("This file cannot be matched"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: "Continue to matching & sharing" }),
      )
      .toBeDisabled();
  });
});

// The partner holds the terms the opened configuration states, so a change to
// them here is warned of before the run; the run makes no invitation, so the
// review step offers no duration for one.
describe("the review step of an opened configuration's run", () => {
  async function goToReview(
    stated: object = {},
    afterApply?: unknown,
    saveAnswer?: {
      written: true;
      unchanged?: true;
      warnings?: Array<string>;
      connection?: unknown;
    },
    saveRefusal?: { error: string; reason?: string; detail?: string },
    others: Parameters<typeof stubConfigRoute>[1] = {},
  ): Promise<void> {
    stubConfigRoute(
      {
        status: 200,
        body: openedBody({
          ...CONFIG_DOCUMENT,
          metadata: STATED_COLUMNS,
          ...stated,
        }),
      },
      {
        files: [CLIENTS_FILE],
        sftp: {
          configured: true,
          host: "sftp.partner.example",
          port: 22,
          path: "/exchange",
        },
        ...(afterApply !== undefined ? { afterApply } : {}),
        ...(saveAnswer !== undefined ? { saveAnswer } : {}),
        ...(saveRefusal !== undefined ? { saveRefusal } : {}),
        ...others,
      },
    );
    app.render(createElement(ConsoleInviterScreen));
    await openConfiguration();
    await commitFile();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeInTheDocument();
  }

  test("a stopped SFTP run is tried again as it is, and not over a setting changed since", async () => {
    expectConsole("error", "RelayedTerminalError: the connection dropped");
    await goToReview({ tokenMaxAgeDays: 30 }, undefined, undefined, undefined, {
      jobId: "job-8",
      runConfiguration: { openedConfiguration: { keyStoreNamed: false } },
      jobStatus: "failed",
      runError: {
        v: 1,
        type: "error",
        category: "exchange",
        message: "the connection dropped",
      },
    });
    await page
      .getByRole("button", { name: START_OPENED_EXCHANGE_LABEL })
      .click();
    const tryAgain = page.getByRole("button", { name: "Try again" });
    await expect.element(tryAgain).toBeEnabled();
    window.history.back();
    await page
      .getByRole("button", { name: /Receipts and record keeping/ })
      .click();
    const days = page.getByLabelText("Days of inactivity");
    await userEvent.fill(days, "45");
    window.history.forward();
    await expect.element(tryAgain).toBeDisabled();
    window.history.back();
    await page
      .getByRole("button", { name: /Receipts and record keeping/ })
      .click();
    await userEvent.fill(days, "30");
    window.history.forward();
    await expect.element(tryAgain).toBeEnabled();
    expect(createdBodies).toHaveLength(1);
  });

  test("offers no invitation duration, and warns of nothing unchanged", async () => {
    await goToReview();
    expect(page.getByLabelText("Invitation duration").query()).toBeNull();
    expect(app.container.textContent).not.toContain(EDITED_TERMS_TITLE);
  });

  test("the shared secret's inactivity limit starts from the file's", async () => {
    await goToReview({ tokenMaxAgeDays: 30 });
    await expect
      .element(
        page.getByText(/shared secret expires after 30 days of inactivity/),
      )
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: /Receipts and record keeping/ })
      .click();
    await expect
      .element(page.getByLabelText("Shared secret expires after inactivity"))
      .toBeChecked();
    await expect
      .element(page.getByLabelText("Days of inactivity"))
      .toHaveValue("30");
  });

  test("a changed term is warned of until it is undone", async () => {
    await goToReview();
    const makeTermsUpdate = page.getByRole("button", {
      name: MAKE_TERMS_UPDATE_LABEL,
      exact: true,
    });
    await makeTermsUpdate.click();
    await page.getByRole("button", { name: "Show full update" }).click();
    await expect
      .element(page.getByLabelText("Terms update", { exact: true }))
      .toHaveValue(TERMS_UPDATE);
    const direction = page.getByLabelText("Who receives the matched results");
    const continueToReview = page.getByRole("button", {
      name: "Continue to review & create",
    });
    // The console's Matching & sharing opens with the same choices of what the
    // exchange produces as the web app's.
    await page.getByRole("button", { name: "Change results go to" }).click();
    await expect.element(direction).toBeInTheDocument();
    await expect
      .element(
        page.getByRole("radio", { name: "Reveal only the count (psi-c)" }),
      )
      .toBeInTheDocument();
    // The count-only choice links to the configuration key it is written into.
    await expect
      .element(
        page.getByRole("link", {
          name: "In a configuration file, this is algorithm: psi-c. (opens in a new tab)",
        }),
      )
      .toHaveAttribute("href", CONSOLE_ALGORITHM_GUIDE_URL);
    const opened = (direction.element() as HTMLSelectElement).value;
    await userEvent.selectOptions(
      direction,
      opened === "inviter" ? "partner" : "inviter",
    );
    await continueToReview.click();
    await expect
      .element(page.getByText(EDITED_TERMS_TITLE).first())
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeEnabled();
    // The update states the file's terms, so it is not offered for these.
    await expect.element(makeTermsUpdate).not.toBeInTheDocument();

    await page.getByRole("button", { name: "Change results go to" }).click();
    await userEvent.selectOptions(direction, opened);
    await continueToReview.click();
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeInTheDocument();
    await expect.element(makeTermsUpdate).toBeInTheDocument();
    expect(app.container.textContent).not.toContain(EDITED_TERMS_TITLE);
    // The update made before the change is not shown again.
    expect(
      page.getByLabelText("Terms update", { exact: true }).query(),
    ).toBeNull();
  });

  test("an update still being made when the terms change is not shown once they are undone", async () => {
    await goToReview();
    const release = holdTermsUpdate();
    const makeTermsUpdate = page.getByRole("button", {
      name: MAKE_TERMS_UPDATE_LABEL,
      exact: true,
    });
    await makeTermsUpdate.click();
    const direction = page.getByLabelText("Who receives the matched results");
    const continueToReview = page.getByRole("button", {
      name: "Continue to review & create",
    });
    await page.getByRole("button", { name: "Change results go to" }).click();
    const opened = (direction.element() as HTMLSelectElement).value;
    await userEvent.selectOptions(
      direction,
      opened === "inviter" ? "partner" : "inviter",
    );
    await continueToReview.click();
    await expect
      .element(page.getByText(EDITED_TERMS_TITLE).first())
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Change results go to" }).click();
    await userEvent.selectOptions(direction, opened);
    await continueToReview.click();
    await expect.element(makeTermsUpdate).toBeEnabled();
    await release();
    expect(
      page.getByRole("button", { name: "Show full update" }).query(),
    ).toBeNull();
    await expect.element(makeTermsUpdate).toBeInTheDocument();
  });

  test("an update still being made when the configuration is closed and opened again is not shown", async () => {
    await goToReview();
    const release = holdTermsUpdate();
    await page
      .getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL, exact: true })
      .click();
    window.history.back();
    window.history.back();
    await page.getByRole("button", { name: CLOSE_CONFIGURATION_LABEL }).click();
    await openConfiguration();
    await release();
    await readFileAgain();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(
        page.getByRole("button", {
          name: MAKE_TERMS_UPDATE_LABEL,
          exact: true,
        }),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Show full update" }).query(),
    ).toBeNull();
  });

  /** Paste `update` into the review step's field, wait for its list of
   * changes, and apply it. */
  async function applyPasted(update: string): Promise<void> {
    await userEvent.fill(page.getByLabelText(TERMS_APPLY_INPUT_LABEL), update);
    await expect
      .element(page.getByText(previewLineFor(update)))
      .toBeInTheDocument();
    await page.getByRole("button", { name: APPLY_TERMS_LABEL }).click();
  }

  const applyButton = () =>
    page.getByRole("button", { name: APPLY_TERMS_LABEL });

  /** The status region whose text is `text`. */
  const statusSaying = (text: string) =>
    page.getByRole("status").filter({ hasText: text });

  test("Apply is withheld until the list for the pasted text arrives, then shown with it", async () => {
    await goToReview();
    await expect.element(applyButton()).toBeDisabled();
    const release = holdPreviewTerms();
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect
      .element(statusSaying(TERMS_PREVIEW_CHECKING_TEXT))
      .toBeInTheDocument();
    await expect.poll(() => previewTermsRoute.texts).toEqual(["PASTED-UPDATE"]);
    await expect.element(applyButton()).toBeDisabled();
    await expect
      .element(applyButton())
      .toHaveAccessibleDescription(
        termsApplyWithheldReason({ status: "checking" }) ?? "",
      );
    await release();
    await expect
      .element(
        page
          .getByRole("group", { name: TERMS_PREVIEW_LEAD })
          .getByText(previewLineFor("PASTED-UPDATE")),
      )
      .toBeInTheDocument();
    await expect.element(statusSaying(TERMS_PREVIEW_LEAD)).toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
    await expect.element(applyButton()).not.toHaveAttribute("aria-describedby");
    expect(applyTermsRoute.requests).toBe(0);
  });

  test("an apply the console checked again shows the new list in place of the old, and Apply sends that list's digest", async () => {
    await goToReview();
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect.element(applyButton()).toBeEnabled();
    const NEW_LINE = "columns you send: change (alcove.yaml was rewritten)";
    const NEW_DIGEST = "e".repeat(64);
    const changed = {
      changes: { otherTerms: [], stated: [NEW_LINE] },
      previewDigest: NEW_DIGEST,
    };
    applyTermsRoute.answers.push({
      status: "preview-changed",
      update: "PASTED-UPDATE",
      ...changed,
    });
    previewTermsRoute.answers.set("PASTED-UPDATE", {
      status: "preview",
      ...changed,
    });
    const releaseApply = holdApplyTerms();
    await applyButton().click();
    await expect.poll(() => applyTermsRoute.requests).toBe(1);
    expect(applyTermsRoute.bodies[0]).toStrictEqual({
      update: "PASTED-UPDATE",
      previewDigest: previewDigestFor("PASTED-UPDATE"),
    });
    expect(app.container.textContent).not.toContain(NEW_LINE);
    // The check the page asks for once the apply ends is held, so the list
    // and Apply shown come from the apply's own answer.
    const releasePreview = holdPreviewTerms();
    await releaseApply();
    await expect
      .element(
        page
          .getByRole("group", { name: TERMS_PREVIEW_LEAD })
          .getByText(NEW_LINE),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      previewLineFor("PASTED-UPDATE"),
    );
    await expect
      .element(page.getByText(TERMS_APPLY_NOT_APPLIED_TEXT["preview-changed"]))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
    await releasePreview();
    await applyButton().click();
    await expect
      .element(page.getByText(TERMS_APPLY_APPLIED_TEXT))
      .toBeInTheDocument();
    expect(applyTermsRoute.bodies[1]).toStrictEqual({
      update: "PASTED-UPDATE",
      previewDigest: NEW_DIGEST,
    });
  });

  test("a made terms update drops the list held for the pasted text and checks it again", async () => {
    await goToReview();
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect
      .element(page.getByText(previewLineFor("PASTED-UPDATE")))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
    expect(previewTermsRoute.texts).toEqual(["PASTED-UPDATE"]);
    const release = holdPreviewTerms();
    await page
      .getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL, exact: true })
      .click();
    await expect
      .element(page.getByRole("button", { name: "Show full update" }))
      .toBeInTheDocument();
    await expect
      .element(statusSaying(TERMS_PREVIEW_CHECKING_TEXT))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      previewLineFor("PASTED-UPDATE"),
    );
    await expect.element(applyButton()).toBeDisabled();
    await expect
      .poll(() => previewTermsRoute.texts)
      .toEqual(["PASTED-UPDATE", "PASTED-UPDATE"]);
    await release();
    await expect
      .element(page.getByText(previewLineFor("PASTED-UPDATE")))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
  });

  /** Paste `PASTED-UPDATE` and wait for its list and Apply, which the review
   * step then holds. */
  async function showPastedPreview(): Promise<void> {
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect
      .element(page.getByText(previewLineFor("PASTED-UPDATE")))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
    expect(previewTermsRoute.texts).toEqual(["PASTED-UPDATE"]);
  }

  /** Save the settings with the list shown, and check the list is dropped and
   * asked for again. */
  async function expectSaveDropsPreview(saved: string): Promise<void> {
    await showPastedPreview();
    const release = holdPreviewTerms();
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    await expect.element(page.getByText(saved).first()).toBeInTheDocument();
    await expect
      .element(statusSaying(TERMS_PREVIEW_CHECKING_TEXT))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      previewLineFor("PASTED-UPDATE"),
    );
    await expect.element(applyButton()).toBeDisabled();
    await expect
      .poll(() => previewTermsRoute.texts)
      .toEqual(["PASTED-UPDATE", "PASTED-UPDATE"]);
    await release();
    await expect
      .element(page.getByText(previewLineFor("PASTED-UPDATE")))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
  }

  /** Save the settings with the list shown, and check the same list stays and
   * no new check starts. */
  async function expectSaveKeepsPreview(saved: string): Promise<void> {
    await showPastedPreview();
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    await expect.element(page.getByText(saved).first()).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(previewTermsRoute.texts).toEqual(["PASTED-UPDATE"]);
    await expect
      .element(page.getByText(previewLineFor("PASTED-UPDATE")))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
  }

  test("a settings save that changed alcove.yaml drops the list held for the pasted text and checks it again", async () => {
    await goToReview({}, undefined, { written: true });
    await expectSaveDropsPreview(SETTINGS_SAVED);
  });

  test("a settings save that changed nothing keeps the list held for the pasted text", async () => {
    await goToReview({}, undefined, { written: true, unchanged: true });
    await expectSaveKeepsPreview(SETTINGS_ALREADY_SAVED);
  });

  test("a settings save shows what the edit of alcove.yaml warned of", async () => {
    await goToReview({}, undefined, {
      written: true,
      warnings: ["the identity file is\u001b[31m outside this folder"],
    });
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    await expect
      .element(page.getByText(CONFIGURATION_SAVE_WARNED_TITLE))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/^The identity file is.* outside this folder\.$/))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("\u001b");
  });

  test("a start whose save is refused shows no warning of an earlier start's save", async () => {
    await goToReview({}, undefined, {
      written: true,
      warnings: ["the identity file is outside this folder"],
    });
    failingRead.on = true;
    await startButton().click();
    const warned = page.getByText(CONFIGURATION_SAVE_WARNED_TITLE);
    await expect.element(warned).toBeInTheDocument();
    failingRead.on = false;
    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect.element(startButton()).toBeEnabled();
    expect(warned.query()).toBeNull();

    laterSaveRefusal.body = { error: "The file changed since you opened it." };
    await startButton().click();
    await expect
      .element(
        page.getByText("Your changes were not saved to alcove.yaml").first(),
      )
      .toBeInTheDocument();
    expect(warned.query()).toBeNull();
    expect(createdBodies).toEqual([]);
  });

  test("a refused settings save shows why after the console's line", async () => {
    await goToReview({}, undefined, undefined, {
      error: "Your changes were not saved to alcove.yaml.",
      detail: "peer_timeout_ms takes whole seconds.",
    });
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    await expect
      .element(
        page
          .getByText(
            "Your changes were not saved to alcove.yaml. " +
              "Peer_timeout_ms takes whole seconds.",
          )
          .first(),
      )
      .toBeInTheDocument();
  });

  /** Change the terms and return to the review step, which warns of it. */
  async function editTerms(): Promise<void> {
    await changeTerms();
    await expect
      .element(page.getByText(EDITED_TERMS_TITLE).first())
      .toBeInTheDocument();
  }

  const saveAndMakeButton = () =>
    page.getByRole("button", { name: SAVE_AND_MAKE_TERMS_UPDATE_LABEL });

  test("a plain save over changed terms writes no terms, and the warning and its action stay", async () => {
    await goToReview();
    await editTerms();
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    await expect.poll(() => savedBodies.length).toBe(1);
    expect(savedBodies[0]).not.toHaveProperty("linkageTerms");
    expect(savedBodies[0]).not.toHaveProperty("metadata");
    await expect
      .element(page.getByText(SETTINGS_SAVED).first())
      .toBeInTheDocument();
    await expect
      .element(page.getByText(EDITED_TERMS_TITLE).first())
      .toBeInTheDocument();
    await expect.element(saveAndMakeButton()).toBeEnabled();
    expect(termsUpdateAnswer.requests).toBe(0);
  });

  test("save and make: a refused save makes no update and shows why in the warning", async () => {
    await goToReview({}, undefined, undefined, {
      error: "The console could not write alcove.yaml.",
    });
    await editTerms();
    await saveAndMakeButton().click();
    await expect
      .element(page.getByText("The console could not write alcove.yaml."))
      .toBeInTheDocument();
    expect(savedBodies[0]).toHaveProperty("linkageTerms");
    await expect
      .element(page.getByText(EDITED_TERMS_TITLE).first())
      .toBeInTheDocument();
    expect(termsUpdateAnswer.requests).toBe(0);
  });

  test("save and make: a save whose file the console cannot open makes no update and says so in the warning", async () => {
    const reopenRefusal = "Set metadata[0].type to ssn.";
    await goToReview();
    await editTerms();
    laterSaveAnswer.answer = {
      status: 200,
      body: { written: true, reopenRefusal },
    };
    await saveAndMakeButton().click();
    await expect
      .element(
        page.getByText(`${SETTINGS_SAVED_REOPEN_REFUSED} ${reopenRefusal}`),
      )
      .toBeVisible();
    expect(savedBodies[0]).toHaveProperty("linkageTerms");
    expect(app.container.textContent).not.toContain("not in alcove.yaml yet");
    await expect
      .element(page.getByRole("button", { name: REOPEN_CONFIGURATION_LABEL }))
      .toBeVisible();
    expect(termsUpdateAnswer.requests).toBe(0);
  });

  test("save and make: a written save whose update is refused shows the refusal, with the warning gone", async () => {
    termsUpdateAnswer.body = {
      status: "refused",
      cliMessage: "alcove.yaml names no signing identity.",
    };
    await goToReview();
    await editTerms();
    await saveAndMakeButton().click();
    await expect
      .element(page.getByText(/The command line did not make the terms update/))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/names no signing identity/))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(EDITED_TERMS_TITLE);
    expect(savedBodies[0]).toHaveProperty("linkageTerms");
    expect(termsUpdateAnswer.requests).toBe(1);
  });

  test("save and make: the footer save waits while it saves, then the update is made and shown", async () => {
    await goToReview();
    await editTerms();
    const release = holdSave();
    await saveAndMakeButton().click();
    await expect.poll(() => savedBodies.length).toBe(1);
    await expect
      .element(page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeDisabled();
    release();
    await page.getByRole("button", { name: "Show full update" }).click();
    await expect
      .element(page.getByLabelText("Terms update", { exact: true }))
      .toHaveValue(TERMS_UPDATE);
    expect(app.container.textContent).not.toContain(EDITED_TERMS_TITLE);
    expect(savedBodies[0]).toHaveProperty("linkageTerms");
    expect(termsUpdateAnswer.requests).toBe(1);
    await expect
      .element(page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }))
      .toBeEnabled();
  });

  test("save and make: terms edited while it saves make no update, and the warning offers the action again", async () => {
    await goToReview();
    await editTerms();
    const release = holdSave();
    await saveAndMakeButton().click();
    await expect.poll(() => savedBodies.length).toBe(1);
    await editTerms();
    release();
    await expect
      .element(page.getByText(SETTINGS_SAVED).first())
      .toBeInTheDocument();
    await expect
      .element(page.getByText(EDITED_TERMS_TITLE).first())
      .toBeInTheDocument();
    await expect.element(saveAndMakeButton()).toBeEnabled();
    expect(savedBodies[0]).toHaveProperty("linkageTerms");
    expect(termsUpdateAnswer.requests).toBe(0);
  });

  test("save and make: an edit undone and made again while it saves leaves the action waiting, and sends no second save", async () => {
    await goToReview();
    const direction = page.getByLabelText("Who receives the matched results");
    const stepsOn = page.getByRole("button", {
      name: "Continue to review & create",
    });
    const change = page.getByRole("button", { name: "Change results go to" });
    await change.click();
    const opened = (direction.element() as HTMLSelectElement).value;
    await stepsOn.click();
    await editTerms();
    const release = holdSave();
    await saveAndMakeButton().click();
    await expect.poll(() => savedBodies.length).toBe(1);

    await change.click();
    await userEvent.selectOptions(direction, opened);
    await stepsOn.click();
    await expect.element(startButton()).toBeInTheDocument();
    await expect
      .element(page.getByText(EDITED_TERMS_TITLE).first())
      .not.toBeInTheDocument();
    await editTerms();
    await expect.element(saveAndMakeButton()).toHaveAttribute("data-loading");
    await saveAndMakeButton().click({ force: true });
    await flushPendingUpdates();
    expect(savedBodies).toHaveLength(1);
    // The steps hold the terms that save wrote, so the update is made of them.
    release();
    await expect
      .element(page.getByRole("button", { name: "Show full update" }))
      .toBeInTheDocument();
    expect(saveAndMakeButton().query()).toBeNull();
    expect(savedBodies).toHaveLength(1);
  });

  /** A file the terms update browse lists. */
  const UPDATE_FILE = "terms-update-20261209T183307Z.txt";

  const useFileButton = () =>
    page.getByRole("button", { name: termsUpdateFileUseLabel(UPDATE_FILE) });

  test("the paste field is described by the lead, and Apply by why it waits", async () => {
    await goToReview();
    await expect
      .element(page.getByLabelText(TERMS_APPLY_INPUT_LABEL))
      .toHaveAccessibleDescription(TERMS_APPLY_OFFER_TEXT);
    await expect
      .element(page.getByRole("group", { name: TERMS_UPDATE_FILE_LABEL }))
      .toBeInTheDocument();
    await expect
      .element(applyButton())
      .toHaveAccessibleDescription(
        termsApplyWithheldReason({ status: "empty" }) ?? "",
      );
  });

  test("a file chosen in the folder is checked by its name, the text its check read is applied, and it is unchosen", async () => {
    termsUpdateFolder.body = {
      configured: true,
      readable: true,
      entries: [{ name: UPDATE_FILE, kind: "file" }],
    };
    await goToReview();
    await expect
      .element(useFileButton())
      .toHaveAttribute("aria-pressed", "false");
    await useFileButton().click();
    await expect
      .element(useFileButton())
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(useFileButton()).toHaveTextContent("Chosen");
    await expect
      .poll(() => previewTermsRoute.texts)
      .toEqual([`file:${UPDATE_FILE}`]);
    await expect
      .element(page.getByText(previewLineFor(`file:${UPDATE_FILE}`)))
      .toBeInTheDocument();
    await applyButton().click();
    await expect
      .element(page.getByText(TERMS_APPLY_APPLIED_TEXT))
      .toBeInTheDocument();
    expect(applyTermsRoute.bodies).toStrictEqual([
      {
        update: fileTextOf(UPDATE_FILE),
        previewDigest: previewDigestFor(`file:${UPDATE_FILE}`),
      },
    ]);
    await expect
      .element(useFileButton())
      .toHaveAttribute("aria-pressed", "false");
  });

  test("a chosen file rewritten after its check has the text the check read applied", async () => {
    termsUpdateFolder.body = {
      configured: true,
      readable: true,
      entries: [{ name: UPDATE_FILE, kind: "file" }],
    };
    termsUpdateFolder.contents.set(UPDATE_FILE, "CHECKED-TEXT");
    await goToReview();
    await useFileButton().click();
    await expect.element(applyButton()).toBeEnabled();
    termsUpdateFolder.contents.set(UPDATE_FILE, "REWRITTEN-TEXT");
    await applyButton().click();
    await expect
      .element(page.getByText(TERMS_APPLY_APPLIED_TEXT))
      .toBeInTheDocument();
    expect(applyTermsRoute.given).toEqual(["CHECKED-TEXT"]);
  });

  test.each([
    ["choosing the same file again", () => useFileButton().click()],
    [
      "refreshing the list",
      () =>
        page
          .getByRole("group", { name: TERMS_UPDATE_FILE_LABEL })
          .getByRole("button", { name: "Refresh" })
          .click(),
    ],
  ])(
    "%s checks the file again, withholding Apply until the new check's list arrives",
    async (_name, again) => {
      termsUpdateFolder.body = {
        configured: true,
        readable: true,
        entries: [{ name: UPDATE_FILE, kind: "file" }],
      };
      termsUpdateFolder.contents.set(UPDATE_FILE, "CHECKED-TEXT");
      await goToReview();
      await useFileButton().click();
      await expect.element(applyButton()).toBeEnabled();
      termsUpdateFolder.contents.set(UPDATE_FILE, "REWRITTEN-TEXT");
      const release = holdPreviewTerms();
      await again();
      await expect
        .poll(() => previewTermsRoute.texts)
        .toEqual([`file:${UPDATE_FILE}`, `file:${UPDATE_FILE}`]);
      await expect.element(applyButton()).toBeDisabled();
      await expect
        .element(useFileButton())
        .toHaveAttribute("aria-pressed", "true");
      await release();
      await expect.element(applyButton()).toBeEnabled();
      await applyButton().click();
      await expect
        .element(page.getByText(TERMS_APPLY_APPLIED_TEXT))
        .toBeInTheDocument();
      expect(applyTermsRoute.given).toEqual(["REWRITTEN-TEXT"]);
    },
  );

  test("refreshing the list with pasted text and no file chosen keeps the shown list and Apply, and checks nothing again", async () => {
    await goToReview();
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect
      .element(page.getByText(previewLineFor("PASTED-UPDATE")))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
    const listings = termsUpdateFolder.listings;
    await page
      .getByRole("group", { name: TERMS_UPDATE_FILE_LABEL })
      .getByRole("button", { name: "Refresh" })
      .click();
    await expect.poll(() => termsUpdateFolder.listings).toBe(listings + 1);
    await expect
      .element(page.getByText(previewLineFor("PASTED-UPDATE")))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
    expect(previewTermsRoute.texts).toEqual(["PASTED-UPDATE"]);
  });

  test("typing in the field unchooses the file, and choosing a file empties the field", async () => {
    termsUpdateFolder.body = {
      configured: true,
      readable: true,
      entries: [{ name: UPDATE_FILE, kind: "file" }],
    };
    await goToReview();
    await useFileButton().click();
    await expect
      .poll(() => previewTermsRoute.texts)
      .toEqual([`file:${UPDATE_FILE}`]);
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect
      .element(useFileButton())
      .toHaveAttribute("aria-pressed", "false");
    await expect
      .element(page.getByText(previewLineFor("PASTED-UPDATE")))
      .toBeInTheDocument();
    await useFileButton().click();
    await expect
      .element(page.getByLabelText(TERMS_APPLY_INPUT_LABEL))
      .toHaveValue("");
    await expect
      .element(page.getByText(previewLineFor(`file:${UPDATE_FILE}`)))
      .toBeInTheDocument();
  });

  test("a chosen file the console could not read says so and offers no Apply", async () => {
    termsUpdateFolder.body = {
      configured: true,
      readable: true,
      entries: [{ name: UPDATE_FILE, kind: "file" }],
    };
    previewTermsRoute.answers.set(`file:${UPDATE_FILE}`, {
      status: "file-unavailable",
    });
    await goToReview();
    await useFileButton().click();
    await expect
      .element(page.getByText(/is no longer in the folder that holds/))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeDisabled();
  });

  test("an empty folder and an unreadable one say what to do, and the paste field stays", async () => {
    await goToReview();
    await expect
      .element(statusSaying(TERMS_UPDATE_FILE_LISTING_TEXT.empty.title).first())
      .toBeInTheDocument();
    await expect
      .element(page.getByText(TERMS_UPDATE_FILE_LISTING_TEXT.empty.body))
      .toBeInTheDocument();
    termsUpdateFolder.body = { configured: true, readable: false, entries: [] };
    const listings = termsUpdateFolder.listings;
    await page
      .getByRole("group", { name: TERMS_UPDATE_FILE_LABEL })
      .getByRole("button", { name: "Refresh" })
      .click();
    await expect.poll(() => termsUpdateFolder.listings).toBe(listings + 1);
    await expect
      .element(
        statusSaying(TERMS_UPDATE_FILE_LISTING_TEXT.unreadable.title).first(),
      )
      .toBeInTheDocument();
    await expect
      .element(
        statusSaying(TERMS_UPDATE_FILE_LISTING_TEXT.unreadable.body).first(),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText(TERMS_APPLY_INPUT_LABEL))
      .toBeEnabled();
  });

  test("editing the pasted text drops its list and withholds Apply until the new text's list arrives", async () => {
    await goToReview();
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect.element(applyButton()).toBeEnabled();
    const release = holdPreviewTerms();
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "NEWER-UPDATE",
    );
    expect(app.container.textContent).not.toContain(
      previewLineFor("PASTED-UPDATE"),
    );
    await expect.element(applyButton()).toBeDisabled();
    await release();
    await expect
      .element(page.getByText(previewLineFor("NEWER-UPDATE")))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
  });

  test("a refused preview shows the CLI's reason and no Apply", async () => {
    await goToReview();
    previewTermsRoute.answers.set("PASTED-UPDATE", {
      status: "refused",
      cliMessage: "the update was refused by its MAC check",
    });
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect
      .element(page.getByText(/refused by its MAC check/))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeDisabled();
  });

  test("a refused preview offers to check again, which runs the preview again", async () => {
    await goToReview();
    previewTermsRoute.answers.set("PASTED-UPDATE", {
      status: "refused",
      cliMessage: "the shared secret in the key file has expired",
    });
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect
      .element(page.getByText(/shared secret in the key file has expired/))
      .toBeInTheDocument();
    expect(previewTermsRoute.texts).toEqual(["PASTED-UPDATE"]);
    previewTermsRoute.answers.delete("PASTED-UPDATE");
    await page.getByRole("button", { name: TERMS_PREVIEW_RETRY_LABEL }).click();
    await expect
      .poll(() => previewTermsRoute.texts)
      .toEqual(["PASTED-UPDATE", "PASTED-UPDATE"]);
    await expect
      .element(page.getByText(previewLineFor("PASTED-UPDATE")))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
  });

  test("partner text with markup or escaped control characters is shown as text", async () => {
    await goToReview();
    previewTermsRoute.answers.set("PASTED-UPDATE", {
      status: "preview",
      changes: {
        received: { added: ["<img src=x onerror=alert(1)>"], removed: [] },
        otherTerms: [],
        stated: [
          "columns you send: change",
          "  before:",
          "    <b>\\x1b[31m</b>",
        ],
      },
    });
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect
      .element(page.getByText("<img src=x onerror=alert(1)>"))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain("<b>\\x1b[31m</b>");
    expect(app.container.querySelector("img")).toBeNull();
    expect(app.container.querySelector("pre b")).toBeNull();
    await expect.element(applyButton()).toBeEnabled();
  });

  test("the command line's sentences are shown in place of its comparison, as text", async () => {
    await goToReview();
    const sentences = {
      removed: ["Matching no longer uses Social Security number."],
      received: [
        "With these terms, you also receive these columns from your partner: " +
          '"<b>caf\\xe9</b>".',
      ],
    };
    previewTermsRoute.answers.set("PASTED-UPDATE", {
      status: "preview",
      changes: {
        otherTerms: ["linkage keys do not match"],
        stated: ["columns you send: change"],
        summary: {
          added: [],
          changed: [],
          sent: [],
          results: [],
          other: [],
          ...sentences,
        },
      },
    });
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    for (const sentence of [...sentences.removed, ...sentences.received])
      await expect.element(page.getByText(sentence)).toBeVisible();
    expect(app.container.textContent).not.toContain(
      "linkage keys do not match",
    );
    expect(app.container.textContent).not.toContain("columns you send: change");
    await expect.element(applyButton()).toBeEnabled();
  });

  test("closing and opening the configuration again drops the list until the reopened file's list arrives", async () => {
    await goToReview();
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect.element(applyButton()).toBeEnabled();
    await closeFromReview();
    await openConfiguration();
    const release = holdPreviewTerms();
    await returnToReview();
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    expect(app.container.textContent).not.toContain(
      previewLineFor("PASTED-UPDATE"),
    );
    await expect.element(applyButton()).toBeDisabled();
    await release();
    await expect.element(applyButton()).toBeEnabled();
  });

  test("a reopen while a preview is in flight shows nothing until the reopened file's own answer", async () => {
    await goToReview();
    const releaseFirst = holdPreviewTerms();
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect.poll(() => previewTermsRoute.texts).toHaveLength(1);
    termsUpdateAnswer.body = { status: "configuration-changed" };
    await page
      .getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL, exact: true })
      .click();
    const releaseSecond = holdPreviewTerms();
    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect.poll(() => previewTermsRoute.texts).toHaveLength(2);
    await releaseFirst();
    expect(app.container.textContent).not.toContain(
      previewLineFor("PASTED-UPDATE"),
    );
    await expect.element(applyButton()).toBeDisabled();
    await releaseSecond();
    await expect
      .element(page.getByText(previewLineFor("PASTED-UPDATE")))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
  });

  test("a reopen while an apply is in flight drops the list and asks for none until the apply ends", async () => {
    await goToReview();
    applyTermsRoute.answers.push({
      status: "refused",
      cliMessage: "the update was refused by its MAC check",
    });
    const release = await applyHeldThenReopen("PASTED-UPDATE");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(app.container.textContent).not.toContain(
      previewLineFor("PASTED-UPDATE"),
    );
    expect(previewTermsRoute.texts).toEqual(["PASTED-UPDATE"]);
    await release();
    await expect.poll(() => previewTermsRoute.texts).toHaveLength(2);
    await expect
      .element(page.getByText(previewLineFor("PASTED-UPDATE")))
      .toBeInTheDocument();
  });

  /** From the review step, close the configuration on the file step. */
  async function closeFromReview(): Promise<void> {
    window.history.back();
    window.history.back();
    await page.getByRole("button", { name: CLOSE_CONFIGURATION_LABEL }).click();
  }

  /** From the file step with the configuration open, back to review. */
  async function returnToReview(): Promise<void> {
    await readFileAgain();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByLabelText(TERMS_APPLY_INPUT_LABEL))
      .toBeInTheDocument();
  }

  test("a pasted update the file changed under stays in the field once it is opened again, and the message goes", async () => {
    await goToReview();
    applyTermsRoute.answers.push({ status: "configuration-changed" });
    await applyPasted("PASTED-UPDATE");
    await expect
      .element(
        page.getByText(TERMS_APPLY_NOT_APPLIED_TEXT["configuration-changed"]),
      )
      .toBeInTheDocument();
    const reads = configReads.length;
    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect.poll(() => configReads.length).toBe(reads + 1);
    await expect
      .element(page.getByLabelText(TERMS_APPLY_INPUT_LABEL))
      .toHaveValue("PASTED-UPDATE");
    expect(app.container.textContent).not.toContain(
      TERMS_APPLY_NOT_APPLIED_TEXT["configuration-changed"],
    );
    expect(
      page.getByRole("button", { name: REOPEN_CONFIGURATION_LABEL }).query(),
    ).toBeNull();
  });

  const appliedKeysLine = () =>
    page.getByText("1 key, tried in order", { exact: true });

  const startButton = () =>
    page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL });

  test("an apply whose answer is lost holds the steps until the operator opens the file, which then shows its terms", async () => {
    await goToReview({ tokenMaxAgeDays: 30 }, openedBody(appliedTerms()));
    await page
      .getByRole("button", { name: /Receipts and record keeping/ })
      .click();
    const days = page.getByLabelText("Days of inactivity");
    const reads = configReads.length;
    const checks = checkRoute.signals.length;
    applyTermsRoute.answers.push({ status: "timeout" });
    const releaseApply = holdApplyTerms();
    await applyPasted("PASTED-UPDATE");
    await userEvent.fill(days, "45");
    await releaseApply();
    const { title } = UNCONFIRMED_WRITE_ALERTS["terms-apply"];
    await expect.element(page.getByText(title).first()).toBeInTheDocument();
    await expect.element(startButton()).toBeDisabled();
    await expect.element(applyButton()).toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }))
      .toBeDisabled();
    await expect
      .element(
        page.getByRole("button", {
          name: MAKE_TERMS_UPDATE_LABEL,
          exact: true,
        }),
      )
      .toBeDisabled();
    await expect.element(days).toHaveValue("45");
    expect(configReads.length).toBe(reads);
    expect(checkRoute.signals).toHaveLength(checks);
    expect(previewTermsRoute.texts).toEqual(["PASTED-UPDATE"]);

    failingRead.on = true;
    const reopen = page.getByRole("button", {
      name: REOPEN_CONFIGURATION_LABEL,
    });
    await reopen.click();
    await expect
      .element(
        page.getByText(/console could not read your working folder/).first(),
      )
      .toBeInTheDocument();
    expect(configReads.length).toBe(reads + 1);
    await expect.element(page.getByText(title).first()).toBeInTheDocument();
    await expect.element(startButton()).toBeDisabled();
    await expect.element(days).toHaveValue("45");

    failingRead.on = false;
    await reopen.click();
    await expect.element(appliedKeysLine()).toBeInTheDocument();
    await expect.element(page.getByText(title).first()).not.toBeInTheDocument();
    await expect.element(startButton()).toBeEnabled();
    await expect
      .element(page.getByLabelText(TERMS_APPLY_INPUT_LABEL))
      .toHaveValue("PASTED-UPDATE");
    expect(createdBodies).toEqual([]);
  });

  test.each<{ name: string; together: boolean }>([
    { name: "after the save's", together: false },
    { name: "with the save's", together: true },
  ])(
    "an applied update answered $name lost answer opens nothing and says the file must be opened",
    async ({ together }) => {
      await goToReview({}, openedBody(appliedTerms()), undefined, undefined, {
        saveAnswerLost: true,
      });
      const releaseSave = holdSave();
      const releaseApply = holdApplyTerms();
      await userEvent.fill(
        page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
        "PASTED-UPDATE",
      );
      await expect.element(applyButton()).toBeEnabled();
      await page
        .getByRole("button", { name: SAVE_CONFIGURATION_LABEL })
        .click();
      await expect.poll(() => savedBodies.length).toBe(1);
      await applyButton().click();
      await expect.poll(() => applyTermsRoute.requests).toBe(1);
      const unconfirmed = page
        .getByText(UNCONFIRMED_WRITE_ALERTS.save.title)
        .first();
      const reads = configReads.length;
      releaseSave();
      if (!together) await expect.element(unconfirmed).toBeInTheDocument();
      await releaseApply();
      await expect
        .element(page.getByText(TERMS_APPLY_APPLIED_UNOPENED_TEXT).first())
        .toBeInTheDocument();
      expect(app.container.textContent).not.toContain(TERMS_APPLY_APPLIED_TEXT);
      await expect.element(unconfirmed).toBeInTheDocument();
      await expect.element(startButton()).toBeDisabled();
      expect(configReads.length).toBe(reads);

      await page
        .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
        .click();
      await expect.element(appliedKeysLine()).toBeInTheDocument();
      await expect.element(startButton()).toBeEnabled();
      expect(app.container.textContent).not.toContain(
        TERMS_APPLY_APPLIED_UNOPENED_TEXT,
      );
    },
  );

  test("an update applied while the operator's read is under way has the file read again before it fills the steps", async () => {
    await goToReview({}, openedBody(appliedTerms()), undefined, undefined, {
      saveAnswerLost: true,
    });
    const releaseSave = holdSave();
    const releaseApply = holdApplyTerms();
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    await expect.element(applyButton()).toBeEnabled();
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    await applyButton().click();
    await expect.poll(() => applyTermsRoute.requests).toBe(1);
    releaseSave();
    const reads = configReads.length;
    // The held read answers the file as it was before the update.
    const releaseRead = holdAnswers(readHold);
    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect.poll(() => configReads.length).toBe(reads + 1);
    await releaseApply();
    readHold.gate = undefined;
    releaseRead();
    await expect.element(appliedKeysLine()).toBeInTheDocument();
    await expect.element(startButton()).toBeEnabled();
    expect(configReads.length).toBe(reads + 2);
    await expect
      .element(page.getByText(TERMS_APPLY_APPLIED_TEXT))
      .toBeInTheDocument();
  });

  const OPEN_SERVER = { host: "open.example", username: "county" };

  test("a save answered after the configuration was closed and opened again leaves the open file's server, and reads the file again", async () => {
    await goToReview({ server: OPEN_SERVER }, undefined, {
      written: true,
      connection: {
        server: { ...OPEN_SERVER, host: "earlier.example" },
        warnings: [],
      },
    });
    const release = holdSave();
    const saveButton = page.getByRole("button", {
      name: SAVE_CONFIGURATION_LABEL,
    });
    await saveButton.click();
    await expect.poll(() => savedBodies.length).toBe(1);
    await closeFromReview();
    await openConfiguration();
    await returnToReview();
    const reads = configReads.length;
    release();
    await expect.poll(() => configReads.length).toBe(reads + 1);
    await expect.element(startButton()).toBeEnabled();
    await expect.element(saveButton).toBeEnabled();
    expect(app.container.textContent).toContain("open.example");
    expect(app.container.textContent).not.toContain("earlier.example");
  });

  test("a save whose answer is lost after the configuration was closed and opened again holds the steps", async () => {
    await goToReview({}, undefined, undefined, undefined, {
      saveAnswerLost: true,
    });
    const release = holdSave();
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    await expect.poll(() => savedBodies.length).toBe(1);
    await closeFromReview();
    await openConfiguration();
    await returnToReview();
    const reads = configReads.length;
    release();
    await expect
      .element(page.getByText(UNCONFIRMED_WRITE_ALERTS.save.title).first())
      .toBeInTheDocument();
    await expect.element(startButton()).toBeDisabled();
    expect(configReads.length).toBe(reads);
  });

  test.each<{ ends: string; close: boolean }>([
    { ends: "opened again", close: false },
    { ends: "closed", close: true },
  ])(
    "a save whose answer is lost after a reopen that failed holds everything until the file is $ends",
    async ({ close }) => {
      await goToReview({}, undefined, undefined, undefined, {
        saveAnswerLost: true,
      });
      const release = holdSave();
      await page
        .getByRole("button", { name: SAVE_CONFIGURATION_LABEL })
        .click();
      await expect.poll(() => savedBodies.length).toBe(1);
      termsUpdateAnswer.body = { status: "configuration-changed" };
      await page
        .getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL, exact: true })
        .click();
      failingRead.on = true;
      failingRead.answer = {
        status: 200,
        body: { configured: true, present: false },
      };
      const reopen = page.getByRole("button", {
        name: REOPEN_CONFIGURATION_LABEL,
      });
      await reopen.click();
      const create = page.getByRole("button", { name: /^Create invitation/ });
      await expect.element(create).toBeInTheDocument();
      release();
      const alert = page.getByText(UNCONFIRMED_WRITE_ALERTS.save.title).first();
      await expect.element(alert).toBeInTheDocument();
      const main = page.getByRole("button", {
        name: /^(Create invitation|Start exchange)/,
      });
      await expect.element(main).toBeDisabled();
      await reopen.click();
      await expect
        .element(
          page.getByText(/close the configuration on the file step/).first(),
        )
        .toBeInTheDocument();
      await expect.element(alert).toBeInTheDocument();

      if (close) {
        await closeFromReview();
        await page
          .getByRole("textbox", { name: /name/i })
          .first()
          .fill("County Health");
        await readFileAgain();
        await page
          .getByRole("button", { name: "Continue to matching & sharing" })
          .click();
        await page
          .getByRole("button", { name: "Continue to review & create" })
          .click();
        await expect.element(main).toBeInTheDocument();
        await expect.element(main).not.toBeDisabled();
      } else {
        failingRead.on = false;
        await reopen.click();
        await expect.element(startButton()).toBeEnabled();
      }
      await expect.element(alert).not.toBeInTheDocument();
    },
  );

  test("save and make: an answer from before the configuration was closed and opened again leaves both saves waiting", async () => {
    await goToReview();
    await editTerms();
    const releaseEarlier = holdAnswers(saveHold);
    await saveAndMakeButton().click();
    await expect.poll(() => savedBodies.length).toBe(1);
    await page.getByRole("button", { name: /Your file/ }).click();
    await page.getByRole("button", { name: CLOSE_CONFIGURATION_LABEL }).click();
    await openConfiguration();
    await returnToReview();
    await editTerms();
    laterSaveRefusal.body = { error: "The console could not write it." };
    const releaseOpen = holdAnswers(saveHold);
    await saveAndMakeButton().click();
    await expect.poll(() => savedBodies.length).toBe(2);
    const footer = page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL });
    releaseEarlier();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect.element(saveAndMakeButton()).toHaveAttribute("data-loading");
    await expect.element(footer).toBeDisabled();
    releaseOpen();
    await expect.element(saveAndMakeButton()).toBeEnabled();
    await expect.element(footer).toBeEnabled();
  });

  test("a refused apply reads nothing again and keeps an unsaved edit", async () => {
    await goToReview({ tokenMaxAgeDays: 30 }, openedBody(appliedTerms()));
    await page
      .getByRole("button", { name: /Receipts and record keeping/ })
      .click();
    const days = page.getByLabelText("Days of inactivity");
    const reads = configReads.length;
    applyTermsRoute.answers.push({ status: "refused", cliMessage: "expired" });
    const releaseApply = holdApplyTerms();
    await applyPasted("PASTED-UPDATE");
    await userEvent.fill(days, "45");
    await releaseApply();
    await expect
      .element(page.getByText(/did not apply the terms update/))
      .toBeInTheDocument();
    expect(configReads.length).toBe(reads);
    await expect.element(days).toHaveValue("45");
  });

  test.each<
    [
      string,
      keyof typeof UNCONFIRMED_WRITE_ALERTS,
      () => ReturnType<typeof page.getByRole>,
    ]
  >([
    [
      "a made update",
      "terms-update",
      () =>
        page.getByRole("button", {
          name: MAKE_TERMS_UPDATE_LABEL,
          exact: true,
        }),
    ],
    [
      "a save",
      "save",
      () => page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }),
    ],
    ["a start's save", "save", startButton],
  ])(
    "%s whose answer is lost starts and reads nothing until the file is opened again",
    async (_name, write, action) => {
      termsUpdateAnswer.body = { status: "timeout" };
      await goToReview({}, undefined, undefined, undefined, {
        saveAnswerLost: true,
      });
      const reads = configReads.length;
      await action().click();
      await expect
        .element(page.getByText(UNCONFIRMED_WRITE_ALERTS[write].title).first())
        .toBeInTheDocument();
      await expect.element(startButton()).toBeDisabled();
      expect(configReads.length).toBe(reads);
      expect(createdBodies).toEqual([]);
      await page
        .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
        .click();
      await expect.element(startButton()).toBeEnabled();
      await expect
        .element(page.getByText(UNCONFIRMED_WRITE_ALERTS[write].title).first())
        .not.toBeInTheDocument();
    },
  );

  test("an opening again that fails the way the last one did is spoken again", async () => {
    await goToReview({}, undefined, undefined, undefined, {
      saveAnswerLost: true,
    });
    await page.getByRole("button", { name: SAVE_CONFIGURATION_LABEL }).click();
    const reopen = page.getByRole("button", {
      name: REOPEN_CONFIGURATION_LABEL,
    });
    const spoken = page
      .getByRole("status")
      .filter({ hasText: UNCONFIRMED_WRITE_ALERTS.save.title });
    const timeout = 5000;
    failingRead.on = true;
    await reopen.click();
    await expect
      .element(spoken, { timeout })
      .toMatchTextContent("The console could not read your working folder.");
    const region = spoken.element();
    const said = region.textContent;

    const release = holdAnswers(readHold);
    await reopen.click();
    await expect.poll(() => region.textContent).toBe("");
    release();
    await expect.poll(() => region.textContent, { timeout }).toBe(said);
  });

  test("a refused update's message goes once the configuration is opened again, and the pasted text stays", async () => {
    await goToReview();
    applyTermsRoute.answers.push({
      status: "refused",
      cliMessage: "the update was refused by its MAC check",
    });
    await applyPasted("PASTED-UPDATE");
    await expect
      .element(page.getByText(/refused by its MAC check/))
      .toBeInTheDocument();
    termsUpdateAnswer.body = { status: "configuration-changed" };
    await page
      .getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL, exact: true })
      .click();
    const reads = configReads.length;
    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect.poll(() => configReads.length).toBe(reads + 1);
    await expect
      .element(page.getByLabelText(TERMS_APPLY_INPUT_LABEL))
      .toHaveValue("PASTED-UPDATE");
    expect(app.container.textContent).not.toContain("refused by its MAC check");
  });

  test("an applied update empties the field and says so once the file is opened again", async () => {
    await goToReview();
    const reads = configReads.length;
    await applyPasted("PASTED-UPDATE");
    await expect.poll(() => configReads.length).toBe(reads + 1);
    await expect
      .element(page.getByText(TERMS_APPLY_APPLIED_TEXT))
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText(TERMS_APPLY_INPUT_LABEL))
      .toHaveValue("");
  });

  test("an applied update the CLI warned about shows the warning once the file is opened again", async () => {
    await goToReview();
    applyTermsRoute.answers.push({
      status: "applied",
      cliWarning: "every run will be refused",
    });
    const reads = configReads.length;
    await applyPasted("PASTED-UPDATE");
    await expect.poll(() => configReads.length).toBe(reads + 1);
    await expect
      .element(page.getByText(TERMS_APPLY_APPLIED_TEXT))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "The command line warned while applying the update. Every run will " +
            "be refused.",
        ),
      )
      .toBeInTheDocument();
  });

  test("a preview the CLI warned about shows the warning above Apply, with its list", async () => {
    await goToReview();
    previewTermsRoute.answers.set("PASTED-UPDATE", {
      status: "preview",
      changes: { otherTerms: [], stated: ["legal agreement: change"] },
      cliWarning:
        "the terms update can be applied to alcove.yaml, but every exchange " +
        "under its terms would be refused",
    });
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "PASTED-UPDATE",
    );
    const warning = page.getByText(
      "The command line warned while checking the update. The terms update " +
        "can be applied to alcove.yaml, but every exchange under its terms " +
        "would be refused.",
    );
    await expect.element(warning).toBeInTheDocument();
    await expect
      .element(page.getByText("legal agreement: change"))
      .toBeInTheDocument();
    await expect.element(applyButton()).toBeEnabled();
    expect(
      warning.element().compareDocumentPosition(applyButton().element()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("an apply answered after the configuration was closed shows nothing and opens nothing", async () => {
    await goToReview();
    const release = holdApplyTerms();
    await applyPasted("PASTED-UPDATE");
    await closeFromReview();
    const reads = configReads.length;
    await release();
    expect(configReads.length).toBe(reads);
    await expect
      .element(page.getByRole("button", { name: OPEN_CONFIGURATION_LABEL }))
      .toBeInTheDocument();
    await openConfiguration();
    await returnToReview();
    await expect
      .element(page.getByLabelText(TERMS_APPLY_INPUT_LABEL))
      .toHaveValue("");
    expect(app.container.textContent).not.toContain(TERMS_APPLY_APPLIED_TEXT);
  });

  /** The terms the file states once an apply changed it: one key only. */
  function appliedTerms(): object {
    const terms = getDefaultLinkageTerms("County Health");
    return {
      ...CONFIG_DOCUMENT,
      metadata: STATED_COLUMNS,
      linkageTerms: { ...terms, linkageKeys: terms.linkageKeys.slice(0, 1) },
    };
  }

  /** From the review step with an apply of `update` held, make a terms update
   * the file has changed under and open the configuration again from it. */
  async function applyHeldThenReopen(
    update: string,
  ): Promise<() => Promise<void>> {
    const release = holdApplyTerms();
    await applyPasted(update);
    termsUpdateAnswer.body = { status: "configuration-changed" };
    await page
      .getByRole("button", { name: MAKE_TERMS_UPDATE_LABEL, exact: true })
      .click();
    const reads = configReads.length;
    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect.poll(() => configReads.length).toBe(reads + 1);
    return release;
  }

  test("an apply that applied after the configuration was opened again reads the file again and says so", async () => {
    await goToReview({}, openedBody(appliedTerms()));
    await expect
      .element(
        page.getByText(
          `${CONFIG_DOCUMENT.linkageTerms.linkageKeys.length} keys, tried in order`,
        ),
      )
      .toBeInTheDocument();
    const release = await applyHeldThenReopen("PASTED-UPDATE");
    const reads = configReads.length;
    await release();
    await expect.poll(() => configReads.length).toBe(reads + 1);
    await expect
      .element(page.getByText(TERMS_APPLY_APPLIED_TEXT))
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText(TERMS_APPLY_INPUT_LABEL))
      .toHaveValue("");
    await expect
      .element(page.getByText("1 key, tried in order", { exact: true }))
      .toBeInTheDocument();
  });

  test("an apply still running keeps Apply loading after the configuration was opened again, and starts no second apply", async () => {
    await goToReview();
    const release = await applyHeldThenReopen("PASTED-UPDATE");
    const apply = page.getByRole("button", { name: APPLY_TERMS_LABEL });
    await expect.element(apply).toHaveAttribute("data-loading");
    await apply.click({ force: true });
    await release();
    expect(applyTermsRoute.requests).toBe(1);
    await expect.element(apply).not.toHaveAttribute("data-loading");
  });

  test("a refused answer arriving after the configuration was opened again shows nothing and keeps the pasted text", async () => {
    await goToReview();
    applyTermsRoute.answers.push({
      status: "refused",
      cliMessage: "the update was refused by its MAC check",
    });
    const release = await applyHeldThenReopen("PASTED-UPDATE");
    await release();
    expect(app.container.textContent).not.toContain("refused by its MAC check");
    await expect
      .element(page.getByLabelText(TERMS_APPLY_INPUT_LABEL))
      .toHaveValue("PASTED-UPDATE");
  });

  test("text pasted after the configuration was opened again stays when the earlier apply applied", async () => {
    await goToReview();
    const release = await applyHeldThenReopen("PASTED-UPDATE");
    await userEvent.fill(
      page.getByLabelText(TERMS_APPLY_INPUT_LABEL),
      "NEWER-UPDATE",
    );
    await release();
    await expect
      .element(page.getByText(TERMS_APPLY_APPLIED_TEXT))
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText(TERMS_APPLY_INPUT_LABEL))
      .toHaveValue("NEWER-UPDATE");
  });

  test("Matching keys offers Use built-in rules over the configuration's keys, before and after an edit, in no note", async () => {
    await goToReview();
    const useBuiltInRules = page.getByRole("button", {
      name: USE_BUILT_IN_RULES_LABEL,
    });

    await page.getByRole("button", { name: /Matching keys/ }).click();
    await expect.element(useBuiltInRules).toBeInTheDocument();
    expect(useBuiltInRules.element().closest('[role="note"]')).toBeNull();

    await page.getByRole("button", { name: /Back to Review & create/ }).click();
    await page.getByRole("button", { name: "Reset to defaults" }).click();
    await page
      .getByRole("dialog", { name: "Reset to defaults?" })
      .getByRole("button", { name: "Reset to defaults" })
      .click();
    await expect
      .element(page.getByText("Reset to the default settings."))
      .toBeInTheDocument();

    await page.getByRole("button", { name: /Matching keys/ }).click();
    await expect.element(useBuiltInRules).toBeInTheDocument();
    expect(
      page.getByRole("radio", { name: precisionFloorLabel(95) }).query(),
    ).toBeNull();

    await page.getByRole("switch", { name: "Expert authoring" }).click();
    await page.getByRole("button", { name: "Add a key" }).click();
    const removeAdded = page.getByRole("button", {
      name: "Remove key New key",
    });
    await expect.element(removeAdded).toBeInTheDocument();
    await expect.element(useBuiltInRules).toBeInTheDocument();

    await removeAdded.click();
    await expect.element(removeAdded).not.toBeInTheDocument();
    await expect.element(useBuiltInRules).toBeInTheDocument();
  });

  test("using the built-in rules on the configuration's keys draws the edited-terms warning", async () => {
    const terms = getDefaultLinkageTerms("County Health");
    await goToReview({
      linkageTerms: {
        ...terms,
        linkageKeys: [...terms.linkageKeys].reverse(),
      },
    });
    expect(app.container.textContent).not.toContain(EDITED_TERMS_TITLE);

    await page.getByRole("button", { name: /Matching keys/ }).click();
    await page.getByRole("button", { name: USE_BUILT_IN_RULES_LABEL }).click();
    await page
      .getByRole("dialog", { name: `${USE_BUILT_IN_RULES_LABEL}?` })
      .getByRole("button", { name: USE_BUILT_IN_RULES_LABEL })
      .click();
    await expect
      .element(page.getByRole("radio", { name: precisionFloorLabel(95) }))
      .toBeChecked();

    await page.getByRole("button", { name: /Back to Review & create/ }).click();
    await expect
      .element(page.getByText(EDITED_TERMS_TITLE).first())
      .toBeInTheDocument();
  });
});
