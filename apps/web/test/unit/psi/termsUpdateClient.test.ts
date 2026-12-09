import { describe, expect, test } from "vitest";

import { MAX_ENCODED_TERMS_UPDATE_LENGTH } from "@alcove/core";

import {
  applyConsoleTermsUpdate,
  makeConsoleTermsUpdate,
  previewConsoleTermsUpdate,
} from "@psi/jobClient/termsUpdateClient";

// The console's terms-update answer is re-validated on the way in, and
// anything malformed is the client's `error`, never a throw or an update the
// page would show for copying.

const UPDATE = "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw";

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
      answering({ status: "made", update: UPDATE }),
      { kind: "made", update: UPDATE },
    ],
    [
      "a made update the CLI warned about",
      answering({
        status: "made",
        update: UPDATE,
        cliWarning: "alcove update: payload.send is rewritten",
      }),
      {
        kind: "made",
        update: UPDATE,
        cliWarning: "alcove update: payload.send is rewritten",
      },
    ],
    [
      "a made update whose warning is not text",
      answering({ status: "made", update: UPDATE, cliWarning: null }),
      { kind: "error" },
    ],
    [
      "a refusal with the CLI's message",
      answering({ status: "refused", cliMessage: "alcove update: expired" }),
      { kind: "refused", cliMessage: "alcove update: expired" },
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
    ["a timeout", answering({ status: "timeout" }), { kind: "error" }],
    ["an error", answering({ status: "error" }), { kind: "error" }],
    ["a shutdown", answering(undefined, 503), { kind: "error" }],
    ["no answer", failing, { kind: "error" }],
    [
      "an update with padding",
      answering({ status: "made", update: `${UPDATE}=` }),
      { kind: "error" },
    ],
    [
      "an update over the bound",
      answering({
        status: "made",
        update: `${"A".repeat(MAX_ENCODED_TERMS_UPDATE_LENGTH)}.B`,
      }),
      { kind: "error" },
    ],
    [
      "a refusal whose message is not text",
      answering({ status: "refused", cliMessage: 7 }),
      { kind: "error" },
    ],
    ["an unknown status", answering({ status: "applied" }), { kind: "error" }],
  ])("%s", async (_name, fetchImpl, outcome) => {
    expect(await makeConsoleTermsUpdate(fetchImpl)).toEqual(outcome);
  });
});

describe("applyConsoleTermsUpdate", () => {
  test("posts the pasted text as it was pasted", async () => {
    const pasted = `\n  ${UPDATE}\r\n\n`;
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    await applyConsoleTermsUpdate(pasted, (input, init) => {
      seen = { url: String(input), init };
      return Promise.resolve(new Response(null, { status: 409 }));
    });
    expect(seen?.url).toBe("/api/jobs/config/apply-terms");
    expect(seen?.init?.method).toBe("POST");
    expect(JSON.parse(String(seen?.init?.body))).toEqual({ update: pasted });
  });

  test.each<[string, typeof fetch, unknown]>([
    [
      "an applied update",
      answering({ status: "applied" }),
      { kind: "applied" },
    ],
    [
      "a refusal with the CLI's message",
      answering({ status: "refused", cliMessage: "alcove apply: MAC check" }),
      { kind: "refused", cliMessage: "alcove apply: MAC check" },
    ],
    [
      "a refusal with none",
      answering({ status: "refused", cliMessage: null }),
      { kind: "refused", cliMessage: null },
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
    ["another request", answering(undefined, 409), { kind: "busy" }],
    ["a timeout", answering({ status: "timeout" }), { kind: "error" }],
    ["a malformed body", answering(undefined, 400), { kind: "error" }],
    ["no answer", failing, { kind: "error" }],
    ["an unknown status", answering({ status: "made" }), { kind: "error" }],
  ])("%s", async (_name, fetchImpl, outcome) => {
    expect(await applyConsoleTermsUpdate(UPDATE, fetchImpl)).toEqual(outcome);
  });
});

describe("previewConsoleTermsUpdate", () => {
  const CHANGES = {
    sent: { added: ["county"], removed: ["notes"] },
    partnerDeduplicate: { expected: false, presented: true },
    otherTerms: ["linkage keys do not match"],
    stated: ["columns you will receive: change", "  before:", "    notes"],
  };

  test("posts the pasted text as it was pasted, with the caller's signal", async () => {
    const pasted = `\n  ${UPDATE}\r\n\n`;
    const request = new AbortController();
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    await previewConsoleTermsUpdate(pasted, request.signal, (input, init) => {
      seen = { url: String(input), init };
      return Promise.resolve(new Response(null, { status: 409 }));
    });
    expect(seen?.url).toBe("/api/jobs/config/preview-terms");
    expect(seen?.init?.method).toBe("POST");
    expect(seen?.init?.signal).toBe(request.signal);
    expect(JSON.parse(String(seen?.init?.body))).toEqual({ update: pasted });
  });

  test.each<[string, typeof fetch, unknown]>([
    [
      "a listed preview",
      answering({ status: "preview", changes: CHANGES }),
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
      },
    ],
    [
      "a preview holding a control character",
      answering({
        status: "preview",
        changes: { ...CHANGES, stated: ["\u001b[31mred"] },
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
      answering({ status: "refused", cliMessage: "alcove apply: MAC check" }),
      { kind: "refused", cliMessage: "alcove apply: MAC check" },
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
    ["a timeout", answering({ status: "timeout" }), { kind: "error" }],
    ["no answer", failing, { kind: "error" }],
    ["an applied status", answering({ status: "applied" }), { kind: "error" }],
  ])("%s", async (_name, fetchImpl, outcome) => {
    expect(
      await previewConsoleTermsUpdate(UPDATE, undefined, fetchImpl),
    ).toEqual(outcome);
  });
});
