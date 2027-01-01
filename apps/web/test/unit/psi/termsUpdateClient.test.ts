import { describe, expect, test } from "vitest";

import { MAX_ENCODED_TERMS_UPDATE_LENGTH } from "@alcove/exchange-file/termsUpdate";

import {
  applyConsoleTermsUpdate,
  makeConsoleTermsUpdate,
  previewConsoleTermsUpdate,
} from "@psi/jobClient/termsUpdateClient";
import { MAX_TERMS_UPDATE_TEXT_LENGTH } from "@alcove/console-job-api/termsUpdate";

// The console's terms-update answer is re-validated on the way in, and
// anything malformed is the client's `error`, never a throw or an update the
// page would show for copying.

const UPDATE = "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw";

const PASTED_UPDATE = { kind: "pasted", update: UPDATE } as const;

/** A preview's digest, as the console answers it. */
const DIGEST = "0123456789abcdef".repeat(4);

/** Another preview's digest. */
const OTHER_DIGEST = "f".repeat(64);

/** The file a made update was written to, as the console answers it. */
const WRITTEN = { name: "terms-update-20261209T183307Z.txt", written: true };

/** A fetch answering every request with `body` as JSON at `status`, or with
 * no body where `body` is undefined. */
function answering(body: unknown, status = 200): typeof fetch {
  const text = body === undefined ? null : JSON.stringify(body);
  return () => Promise.resolve(new Response(text, { status }));
}

const failing: typeof fetch = () => Promise.reject(new TypeError("offline"));

describe("makeConsoleTermsUpdate", () => {
  test("posts no body to the route", async () => {
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    await makeConsoleTermsUpdate((input, init) => {
      seen = { url: String(input), init };
      return Promise.resolve(new Response(null, { status: 409 }));
    });
    expect(seen?.url).toBe("/api/jobs/config/terms-update");
    expect(seen?.init?.method).toBe("POST");
    expect(seen?.init?.body).toBeUndefined();
  });

  test.each<[string, typeof fetch, unknown]>([
    [
      "a made update",
      answering({ status: "made", update: UPDATE, file: WRITTEN }),
      { kind: "made", update: UPDATE, file: WRITTEN },
    ],
    [
      "a made update the command saved to no file",
      answering({ status: "made", update: UPDATE, file: { written: false } }),
      { kind: "made", update: UPDATE, file: { written: false } },
    ],
    [
      "a made update with no file",
      answering({ status: "made", update: UPDATE }),
      { kind: "unconfirmed" },
    ],
    [
      "a made update whose file is not one the command line names",
      answering({
        status: "made",
        update: UPDATE,
        file: { name: "../alcove.yaml", written: true },
      }),
      { kind: "unconfirmed" },
    ],
    [
      "a made update whose written file has no name",
      answering({ status: "made", update: UPDATE, file: { written: true } }),
      { kind: "unconfirmed" },
    ],
    [
      "a made update whose file is neither written nor not",
      answering({
        status: "made",
        update: UPDATE,
        file: { ...WRITTEN, written: "yes" },
      }),
      { kind: "unconfirmed" },
    ],
    [
      "a made update the CLI warned about",
      answering({
        status: "made",
        update: UPDATE,
        file: WRITTEN,
        cliWarning: "alcove terms update: payload.send is rewritten",
      }),
      {
        kind: "made",
        update: UPDATE,
        file: WRITTEN,
        cliWarning: "alcove terms update: payload.send is rewritten",
      },
    ],
    [
      "a made update whose warning is not text",
      answering({
        status: "made",
        update: UPDATE,
        file: WRITTEN,
        cliWarning: null,
      }),
      { kind: "unconfirmed" },
    ],
    [
      "a refusal with the CLI's message",
      answering({
        status: "refused",
        cliMessage: "alcove terms update: expired",
      }),
      { kind: "refused", cliMessage: "alcove terms update: expired" },
    ],
    [
      "a refusal with none",
      answering({ status: "refused", cliMessage: null }),
      { kind: "refused", cliMessage: null },
    ],
    [
      "a changed file",
      answering({ status: "configuration-changed" }),
      { kind: "configuration-changed" },
    ],
    [
      "a running exchange",
      answering({ reason: "exchange-running" }, 409),
      { kind: "exchange-running" },
    ],
    ["another request", answering(undefined, 409), { kind: "busy" }],
    ["a timeout", answering({ status: "timeout" }), { kind: "unconfirmed" }],
    ["an error", answering({ status: "error" }), { kind: "unconfirmed" }],
    ["a shutdown", answering(undefined, 503), { kind: "unconfirmed" }],
    ["a request turned down", answering(undefined, 404), { kind: "error" }],
    ["no answer", failing, { kind: "unconfirmed" }],
    [
      "an update with padding",
      answering({ status: "made", update: `${UPDATE}=`, file: WRITTEN }),
      { kind: "unconfirmed" },
    ],
    [
      "an update over the bound",
      answering({
        status: "made",
        update: `${"A".repeat(MAX_ENCODED_TERMS_UPDATE_LENGTH)}.B`,
        file: WRITTEN,
      }),
      { kind: "unconfirmed" },
    ],
    [
      "a refusal whose message is not text",
      answering({ status: "refused", cliMessage: 7 }),
      { kind: "unconfirmed" },
    ],
    [
      "an unknown status",
      answering({ status: "applied" }),
      { kind: "unconfirmed" },
    ],
  ])("%s", async (_name, fetchImpl, outcome) => {
    expect(await makeConsoleTermsUpdate(fetchImpl)).toEqual(outcome);
  });
});

describe("applyConsoleTermsUpdate", () => {
  test("posts the text and the preview's digest it is given, and only those", async () => {
    const checked = `\n  ${UPDATE}\r\n\n`;
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    await applyConsoleTermsUpdate(
      { update: checked, previewDigest: DIGEST },
      (input, init) => {
        seen = { url: String(input), init };
        return Promise.resolve(new Response(null, { status: 409 }));
      },
    );
    expect(seen?.url).toBe("/api/jobs/config/apply-terms");
    expect(seen?.init?.method).toBe("POST");
    expect(JSON.parse(String(seen?.init?.body))).toStrictEqual({
      update: checked,
      previewDigest: DIGEST,
    });
  });

  const CHANGED = {
    received: { added: ["county"], removed: [] },
    otherTerms: [],
    stated: [],
  };

  test.each<[string, typeof fetch, unknown]>([
    [
      "an applied update",
      answering({ status: "applied" }),
      { kind: "applied" },
    ],
    [
      "an applied update the CLI warned about",
      answering({ status: "applied", cliWarning: "every run is refused" }),
      { kind: "applied", cliWarning: "every run is refused" },
    ],
    [
      "an applied update with a warning that is no string",
      answering({ status: "applied", cliWarning: 7 }),
      { kind: "applied" },
    ],
    [
      "a changed list, with its digest",
      answering({
        status: "preview-changed",
        changes: CHANGED,
        update: UPDATE,
        previewDigest: OTHER_DIGEST,
      }),
      {
        kind: "preview-changed",
        preview: {
          delta: {
            received: CHANGED.received,
            sent: undefined,
            partnerDeduplicate: undefined,
            otherTerms: [],
          },
          stated: [],
        },
        update: UPDATE,
        previewDigest: OTHER_DIGEST,
      },
    ],
    [
      "a changed list of another text than the one sent",
      answering({
        status: "preview-changed",
        changes: CHANGED,
        update: `${UPDATE}A`,
        previewDigest: OTHER_DIGEST,
      }),
      { kind: "error" },
    ],
    [
      "a changed list with no digest",
      answering({
        status: "preview-changed",
        changes: CHANGED,
        update: UPDATE,
      }),
      { kind: "error" },
    ],
    [
      "a changed list holding a control character",
      answering({
        status: "preview-changed",
        changes: { ...CHANGED, stated: ["\u001b[31mred"] },
        update: UPDATE,
        previewDigest: OTHER_DIGEST,
      }),
      { kind: "error" },
    ],
    [
      "a refusal with the CLI's message",
      answering({
        status: "refused",
        cliMessage: "alcove terms apply: MAC check",
      }),
      { kind: "refused", cliMessage: "alcove terms apply: MAC check" },
    ],
    [
      "a refusal with none",
      answering({ status: "refused", cliMessage: null }),
      { kind: "refused", cliMessage: null },
    ],
    [
      "a refusal whose message is not text",
      answering({ status: "refused", cliMessage: 7 }),
      { kind: "unconfirmed" },
    ],
    [
      "a changed file",
      answering({ status: "configuration-changed" }),
      { kind: "configuration-changed" },
    ],
    [
      "a running exchange",
      answering({ reason: "exchange-running" }, 409),
      { kind: "exchange-running" },
    ],
    ["another request", answering(undefined, 409), { kind: "busy" }],
    ["a timeout", answering({ status: "timeout" }), { kind: "unconfirmed" }],
    ["an error", answering({ status: "error" }), { kind: "unconfirmed" }],
    ["a shutdown", answering(undefined, 503), { kind: "unconfirmed" }],
    ["a body over the cap", answering(undefined, 413), { kind: "error" }],
    ["a malformed body", answering(undefined, 400), { kind: "error" }],
    [
      "a file status the apply never answers",
      answering({ status: "file-unavailable" }),
      { kind: "unconfirmed" },
    ],
    ["no answer", failing, { kind: "unconfirmed" }],
    [
      "an unknown status",
      answering({ status: "made" }),
      { kind: "unconfirmed" },
    ],
  ])("%s", async (_name, fetchImpl, outcome) => {
    expect(
      await applyConsoleTermsUpdate(
        { update: UPDATE, previewDigest: DIGEST },
        fetchImpl,
      ),
    ).toEqual(outcome);
  });
});

describe("a chosen terms update file", () => {
  test("its preview posts the file's name and nothing else", async () => {
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    const fetchImpl: typeof fetch = (input, init) => {
      seen = { url: String(input), init };
      return Promise.resolve(new Response(null, { status: 409 }));
    };
    await previewConsoleTermsUpdate(
      { kind: "file", name: "from-partner.txt" },
      undefined,
      fetchImpl,
    );
    expect(seen?.url).toBe("/api/jobs/config/preview-terms");
    expect(JSON.parse(String(seen?.init?.body))).toStrictEqual({
      updateFile: "from-partner.txt",
    });
  });
});

describe("previewConsoleTermsUpdate", () => {
  const CHANGES = {
    sent: { added: ["county"], removed: ["notes"] },
    partnerDeduplicate: { expected: false, presented: true },
    otherTerms: ["linkage keys do not match"],
    stated: ["columns you will receive: change", "  before:", "    notes"],
  };

  const SUMMARY = {
    added: [],
    removed: ['Linkage key "caf\\xe9": SSN.'],
    changed: [],
    sent: [],
    received: [],
    results: [],
    other: [],
  };

  test("posts the pasted text as it was pasted, with the caller's signal", async () => {
    const pasted = `\n  ${UPDATE}\r\n\n`;
    const request = new AbortController();
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    await previewConsoleTermsUpdate(
      { kind: "pasted", update: pasted },
      request.signal,
      (input, init) => {
        seen = { url: String(input), init };
        return Promise.resolve(new Response(null, { status: 409 }));
      },
    );
    expect(seen?.url).toBe("/api/jobs/config/preview-terms");
    expect(seen?.init?.method).toBe("POST");
    expect(seen?.init?.signal).toBe(request.signal);
    expect(JSON.parse(String(seen?.init?.body))).toEqual({ update: pasted });
  });

  test.each<[string, typeof fetch, unknown]>([
    [
      "a listed preview, with the text it checked and its digest",
      answering({
        status: "preview",
        changes: CHANGES,
        update: UPDATE,
        previewDigest: DIGEST,
      }),
      {
        kind: "preview",
        preview: {
          delta: {
            received: undefined,
            sent: CHANGES.sent,
            partnerDeduplicate: CHANGES.partnerDeduplicate,
            otherTerms: CHANGES.otherTerms,
          },
          stated: CHANGES.stated,
        },
        update: UPDATE,
        previewDigest: DIGEST,
      },
    ],
    [
      "a listed preview with the CLI's sentences",
      answering({
        status: "preview",
        changes: { otherTerms: [], stated: [], summary: SUMMARY },
        update: UPDATE,
        previewDigest: DIGEST,
      }),
      {
        kind: "preview",
        preview: {
          delta: {
            received: undefined,
            sent: undefined,
            partnerDeduplicate: undefined,
            otherTerms: [],
          },
          stated: [],
          summary: SUMMARY,
        },
        update: UPDATE,
        previewDigest: DIGEST,
      },
    ],
    [
      "a listed preview with part of the CLI's sentences",
      answering({
        status: "preview",
        changes: { otherTerms: [], stated: [], summary: { added: [] } },
        update: UPDATE,
        previewDigest: DIGEST,
      }),
      { kind: "error" },
    ],
    [
      "a listed preview the CLI warned about",
      answering({
        status: "preview",
        changes: { otherTerms: [], stated: [] },
        update: UPDATE,
        previewDigest: DIGEST,
        cliWarning: "every exchange would be refused",
      }),
      {
        kind: "preview",
        preview: {
          delta: {
            received: undefined,
            sent: undefined,
            partnerDeduplicate: undefined,
            otherTerms: [],
          },
          stated: [],
        },
        update: UPDATE,
        previewDigest: DIGEST,
        cliWarning: "every exchange would be refused",
      },
    ],
    [
      "a listed preview whose warning is not text",
      answering({
        status: "preview",
        changes: CHANGES,
        update: UPDATE,
        previewDigest: DIGEST,
        cliWarning: null,
      }),
      { kind: "error" },
    ],
    [
      "a listed preview naming no text it checked",
      answering({ status: "preview", changes: CHANGES, previewDigest: DIGEST }),
      { kind: "error" },
    ],
    [
      "a listed preview with no digest",
      answering({ status: "preview", changes: CHANGES, update: UPDATE }),
      { kind: "error" },
    ],
    [
      "a listed preview whose digest is not one",
      answering({
        status: "preview",
        changes: CHANGES,
        update: UPDATE,
        previewDigest: DIGEST.toUpperCase(),
      }),
      { kind: "error" },
    ],
    [
      "a listed preview whose text is not a string",
      answering({
        status: "preview",
        changes: CHANGES,
        update: 7,
        previewDigest: DIGEST,
      }),
      { kind: "error" },
    ],
    [
      "a listed preview whose text is longer than an update can be",
      answering({
        status: "preview",
        changes: CHANGES,
        update: "A".repeat(MAX_TERMS_UPDATE_TEXT_LENGTH + 1),
        previewDigest: DIGEST,
      }),
      { kind: "error" },
    ],
    [
      "a preview holding a control character",
      answering({
        status: "preview",
        changes: { ...CHANGES, stated: ["\u001b[31mred"] },
        update: UPDATE,
        previewDigest: DIGEST,
      }),
      { kind: "error" },
    ],
    [
      "a preview with no list",
      answering({ status: "preview" }),
      { kind: "error" },
    ],
    [
      "a refusal with the CLI's message",
      answering({
        status: "refused",
        cliMessage: "alcove terms apply: MAC check",
      }),
      { kind: "refused", cliMessage: "alcove terms apply: MAC check" },
    ],
    [
      "a refusal whose message is not text",
      answering({ status: "refused", cliMessage: 7 }),
      { kind: "error" },
    ],
    [
      "a changed file",
      answering({ status: "configuration-changed" }),
      { kind: "configuration-changed" },
    ],
    [
      "a running exchange",
      answering({ reason: "exchange-running" }, 409),
      { kind: "exchange-running" },
    ],
    ["an apply or another write", answering(undefined, 409), { kind: "busy" }],
    [
      "a chosen file no longer there",
      answering({ status: "file-unavailable" }),
      { kind: "file-unavailable" },
    ],
    [
      "a chosen file the console may not read",
      answering({ status: "file-unreadable" }),
      { kind: "file-unreadable" },
    ],
    [
      "a chosen file too large",
      answering({ status: "file-too-large" }),
      { kind: "file-too-large" },
    ],
    ["a timeout", answering({ status: "timeout" }), { kind: "error" }],
    ["no answer", failing, { kind: "error" }],
    ["an applied status", answering({ status: "applied" }), { kind: "error" }],
  ])("%s", async (_name, fetchImpl, outcome) => {
    expect(
      await previewConsoleTermsUpdate(PASTED_UPDATE, undefined, fetchImpl),
    ).toEqual(outcome);
  });
});
