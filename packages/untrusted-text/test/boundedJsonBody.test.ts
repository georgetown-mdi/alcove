import { describe, expect, test } from "vitest";

import { readBoundedJsonBody } from "../src/boundedJsonBody.ts";

// What is pinned here is the read itself: the cap is enforced on the running
// byte total rather than on a header, and an unreadable body never reaches a
// caller as a value.

const encoder = new TextEncoder();

/** A Response whose body is a stream of `chunks` bytes each, `count` of them, so
 * the cap is decided by the running total with no Content-Length to consult. */
function streamedResponse(
  chunkBytes: number,
  count: number,
  headers?: Record<string, string>,
): Response {
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent === count) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(new Uint8Array(chunkBytes).fill(0x20));
    },
  });
  return new Response(stream, { headers });
}

/** A Response whose body enqueues one chunk and then errors, the state a dropped
 * connection or a reset response leaves the read in. */
function failingStreamResponse(): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('{"status":"suc'));
      controller.error(new Error("connection reset"));
    },
  });
  return new Response(stream);
}

/** A Response carrying exactly `bytes`, with no Content-Length claim of its own. */
function byteResponse(bytes: Uint8Array): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return new Response(stream);
}

describe("readBoundedJsonBody caps the read, not Content-Length", () => {
  test("a body exceeding the cap is too-large, without a Content-Length header", async () => {
    const result = await readBoundedJsonBody(streamedResponse(16, 4), 32);
    expect(result.kind).toBe("too-large");
  });

  test("a body exceeding the cap is too-large even when Content-Length understates it", async () => {
    const response = streamedResponse(16, 8, { "content-length": "1" });
    expect(await readBoundedJsonBody(response, 32)).toEqual({
      kind: "too-large",
    });
  });

  test("the read stops at the cap rather than draining the body first", async () => {
    // An endless body: only a read that stops the moment the running total
    // crosses the cap returns at all, so this case would hang on a form that
    // buffered the body before measuring it.
    let enqueued = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        enqueued += 1;
        controller.enqueue(new Uint8Array(64).fill(0x20));
      },
    });
    const result = await readBoundedJsonBody(new Response(endless), 128);
    expect(result.kind).toBe("too-large");
    // Three 64-byte chunks is the first running total past a 128-byte cap.
    expect(enqueued).toBe(3);
  });

  test("a body at the cap is read and parsed", async () => {
    const bytes = encoder.encode(JSON.stringify({ ok: true }));
    const result = await readBoundedJsonBody(
      byteResponse(bytes),
      bytes.byteLength,
    );
    expect(result).toEqual({ kind: "parsed", value: { ok: true } });
  });

  test("an unparseable body is invalid", async () => {
    const result = await readBoundedJsonBody(
      byteResponse(encoder.encode("}{ not json")),
      1024,
    );
    expect(result.kind).toBe("invalid");
  });

  test("a body holding an invalid UTF-8 byte is invalid, never parsed with U+FFFD substituted", async () => {
    // The bytes reach the bounded parse undecoded, so its UTF-8-fatal decode
    // rejects the body rather than a lenient decode handing the caller a value
    // the console never sent.
    const bytes = Uint8Array.from([
      ...encoder.encode('{"id":"a'),
      0xff,
      ...encoder.encode('b"}'),
    ]);
    const result = await readBoundedJsonBody(byteResponse(bytes), 1024);
    expect(result.kind).toBe("invalid");
  });

  test("a body under the byte cap but past the structural bound is invalid", async () => {
    // Nesting far deeper than any console answer, well inside the byte cap: the
    // structural rejection reaches the caller as `invalid`, never as a thrown
    // error escaping the read.
    const depth = 100_000;
    const body = "[".repeat(depth) + "]".repeat(depth);
    const bytes = encoder.encode(body);
    const result = await readBoundedJsonBody(
      byteResponse(bytes),
      bytes.byteLength,
    );
    expect(result.kind).toBe("invalid");
  });

  test("a body that fails part-way through the stream is invalid", async () => {
    // The stream errors after a partial chunk, so the failure lands inside the
    // read rather than at the parse: it is a refusal the caller handles, not a
    // rejection escaping the read.
    const result = await readBoundedJsonBody(failingStreamResponse(), 1024);
    expect(result).toEqual({ kind: "invalid", readFailed: true });
  });

  test("a body that reads whole but does not parse is invalid with no read failure", async () => {
    const result = await readBoundedJsonBody(
      byteResponse(encoder.encode('{"status":"suc')),
      1024,
    );
    expect(result).toEqual({ kind: "invalid" });
  });

  test("a bodyless response is invalid", async () => {
    const result = await readBoundedJsonBody(
      new Response(null, { status: 204 }),
      1024,
    );
    expect(result.kind).toBe("invalid");
  });

  test("a Request body reads under the same cap as a Response body", async () => {
    const request = new Request("http://localhost/api/jobs", {
      method: "POST",
      body: JSON.stringify({ ok: true }),
    });
    expect(await readBoundedJsonBody(request, 1024)).toEqual({
      kind: "parsed",
      value: { ok: true },
    });
  });
});

describe("readBoundedJsonBody stops on its abort signal", () => {
  test("a body that never ends and ignores the abort is invalid once the signal fires, its stream cancelled", async () => {
    let cancelled = false;
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"host":'));
      },
      cancel() {
        cancelled = true;
      },
    });
    const controller = new AbortController();
    const read = readBoundedJsonBody(new Response(stalled), 1024, {
      signal: controller.signal,
    });
    controller.abort();
    expect(await read).toEqual({ kind: "invalid" });
    expect(cancelled).toBe(true);
  });

  test("a body over the cap whose cancel never settles is too-large without waiting for it", async () => {
    let cancelled = false;
    const overCap = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(64).fill(0x20));
      },
      cancel() {
        cancelled = true;
        return new Promise<void>(() => {});
      },
    });
    expect(await readBoundedJsonBody(new Response(overCap), 32)).toEqual({
      kind: "too-large",
    });
    expect(cancelled).toBe(true);
  });

  test("a signal already aborted refuses the read before any byte", async () => {
    const response = byteResponse(encoder.encode('{"ok":true}'));
    expect(
      await readBoundedJsonBody(response, 1024, {
        signal: AbortSignal.abort(),
      }),
    ).toEqual({ kind: "invalid" });
  });

  test("a signal that never fires leaves a complete body parsed", async () => {
    const response = byteResponse(encoder.encode('{"ok":true}'));
    expect(
      await readBoundedJsonBody(response, 1024, {
        signal: new AbortController().signal,
      }),
    ).toEqual({ kind: "parsed", value: { ok: true } });
  });
});
