/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createElement } from "react";

import {
  PartnerNoShowError,
  waitForIncomingConnection,
} from "@psi/transport/waitForConnection";
import { generateInvitation } from "@psi/invitation";
import { initialRun } from "@exchange/exchangeRun";
import { listenAsInviter } from "@psi/transport/rendezvous";
import { useConsoleInviterExchange } from "@console/useConsoleInviterExchange";
import { useWebInviterExchange } from "@exchange/useWebInviterExchange";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectConsole } from "./expectedConsole";

import type * as WaitForConnectionModule from "@psi/transport/waitForConnection";
import type { ConsoleInviterExchange } from "@console/useConsoleInviterExchange";
import type { GeneratedInvitation } from "@psi/invitation";
import type Peer from "peerjs";
import type { WebInviterExchange } from "@exchange/useWebInviterExchange";

// Which attempt an event belongs to, in each app's invite run: what one the
// person retried or left says late changes nothing, and leaving a run ends it.

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

vi.mock("@psi/transport/waitForConnection", async (importOriginal) => ({
  ...(await importOriginal<typeof WaitForConnectionModule>()),
  waitForIncomingConnection: vi.fn(),
}));

const app = createAppMount();

let invitation: GeneratedInvitation;

beforeEach(async () => {
  invitation = await generateInvitation({
    allowedRelays: undefined,
    inviterName: "Dana Okafor",
    file: new File(
      ["first_name,last_name,dob\nAnn,Lee,1990-01-02\n"],
      "clients.csv",
      { type: "text/csv" },
    ),
    location: {
      origin: window.location.origin,
      signaling: {
        host: window.location.hostname,
        port: 443,
        path: "/api/",
        secure: true,
      },
    },
  });
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("a run in this browser", () => {
  /** One attempt's wait for the partner, as the run left it. */
  interface PartnerWait {
    options: NonNullable<Parameters<typeof waitForIncomingConnection>[1]>;
    fail: (error: Error) => void;
  }

  const waits: Array<PartnerWait> = [];
  const dropToken = vi.fn();
  let current: WebInviterExchange;

  function WebRun(props: { invitation: GeneratedInvitation | undefined }) {
    current = useWebInviterExchange({
      invitation: props.invitation,
      inviterName: "Dana Okafor",
      channel: "browser",
      turnToken: { token: "typed", dropToken },
    });
    return null;
  }

  async function waitNumber(count: number): Promise<PartnerWait> {
    await vi.waitFor(() => expect(waits).toHaveLength(count), {
      timeout: 10_000,
    });
    await vi.waitFor(() => expect(current.listeningUntil).toBeDefined());
    return waits[count - 1];
  }

  beforeEach(() => {
    waits.length = 0;
    vi.mocked(listenAsInviter).mockImplementation(() =>
      Promise.resolve({ destroy: vi.fn() } as unknown as Peer),
    );
    vi.mocked(waitForIncomingConnection).mockImplementation(
      (_peer, options = {}) =>
        new Promise((_resolve, reject) => {
          waits.push({ options, fail: reject });
        }),
    );
  });

  test("a retry listens again, and the attempt before it changes nothing", async () => {
    expectConsole("error", "PartnerNoShowError: nobody came");
    app.render(createElement(WebRun, { invitation: invitation }));
    const first = await waitNumber(1);
    first.fail(new PartnerNoShowError("nobody came"));
    await vi.waitFor(() => expect(current.failure?.retry).toBe("offered"));
    expect(current.run.failed).toBe(true);
    expect(dropToken).toHaveBeenCalledTimes(1);

    current.tryAgain();
    const second = await waitNumber(2);
    expect(first.options.signal?.aborted).toBe(true);
    expect(second.options.signal?.aborted).toBe(false);
    expect(current.failure).toBeUndefined();

    first.options.onPartnerReached?.();
    await flushPendingUpdates();
    const waiting = current.run;
    expect(waiting.failed).toBe(false);
    second.options.onPartnerReached?.();
    await vi.waitFor(() => expect(current.run).not.toEqual(waiting));
  });

  test("leaving ends the wait, and its late failure is not shown", async () => {
    app.render(createElement(WebRun, { invitation: invitation }));
    const wait = await waitNumber(1);

    current.abandonRun();
    app.render(createElement(WebRun, { invitation: undefined }));
    await vi.waitFor(() => expect(wait.options.signal?.aborted).toBe(true));
    wait.fail(new PartnerNoShowError("nobody came"));
    await flushPendingUpdates();

    expect(current.failure).toBeUndefined();
    expect(current.run).toEqual(initialRun());
    expect(current.listeningUntil).toBeUndefined();
    expect(current.relayWatch).toBeUndefined();
    expect(dropToken).not.toHaveBeenCalled();
    expect(waits).toHaveLength(1);
  });
});

describe("a run on the console", () => {
  let current: ConsoleInviterExchange;

  function ConsoleRun(props: { invitation: GeneratedInvitation | undefined }) {
    current = useConsoleInviterExchange({
      invitation: props.invitation,
      channel: "filedrop",
      inputSource: { kind: "workFile", name: "clients.csv" },
    });
    return null;
  }

  /** The job API, giving each create the next job id. A job's event stream and
   * a held status read ignore the page's abort, so a test can answer late. */
  function stubJobs() {
    const requests: Array<string> = [];
    const streams = new Map<
      string,
      ReadableStreamDefaultController<Uint8Array>
    >();
    const statuses = new Map<string, string>();
    const heldReads = new Map<string, Promise<Response>>();
    const realFetch = window.fetch.bind(window);
    let created = 0;
    const answer = (url: string, method: string): Response => {
      if (url === "/api/jobs") {
        created += 1;
        statuses.set(`job-${created}`, "running");
        return Response.json({ id: `job-${created}` }, { status: 201 });
      }
      const [, id = "", route] = /^\/api\/jobs\/([^/]+)(?:\/(.+))?$/.exec(
        url,
      ) as unknown as Array<string | undefined>;
      if (route === "events")
        return new Response(
          new ReadableStream<Uint8Array>({
            start: (controller) => void streams.set(id, controller),
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      if (route === "cancel") statuses.set(id, "cancelled");
      if (route === "cancel" || method === "DELETE")
        return new Response(null, { status: 204 });
      return Response.json({
        status: statuses.get(id),
        recordAvailable: false,
        recordUnavailableReason: "no-record",
      });
    };
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith("/api/jobs")) return realFetch(input, init);
      const method = init?.method ?? "GET";
      if (method !== "GET") requests.push(`${method} ${url}`);
      const held = method === "GET" ? heldReads.get(url) : undefined;
      if (held === undefined) return Promise.resolve(answer(url, method));
      heldReads.delete(url);
      return held;
    });
    return {
      requests,
      setStatus: (id: string, status: string) => statuses.set(id, status),
      /** Leave the next read of the job's status waiting for `answerWith`. */
      holdNextStatusRead: (id: string) => {
        const url = `/api/jobs/${id}`;
        let answerWith: (body: object) => void = () => {};
        heldReads.set(
          url,
          new Promise((resolve) => {
            answerWith = (body) => resolve(Response.json(body));
          }),
        );
        return { started: () => !heldReads.has(url), answerWith };
      },
      emit: (id: string, ...events: Array<object>) => {
        const lines = events.map(
          (event) => `data: ${JSON.stringify({ v: 1, ...event })}\n\n`,
        );
        streams.get(id)?.enqueue(new TextEncoder().encode(lines.join("")));
      },
      streaming: (id: string) =>
        vi.waitFor(() => {
          expect(current.jobId).toBe(id);
          expect(streams.has(id)).toBe(true);
        }),
    };
  }

  const RESULT = { type: "result", resultWritten: true };

  test("a retry deletes the failed job first, and its late warning is not shown", async () => {
    expectConsole("error", "RelayedTerminalError: temporary problem");
    const api = stubJobs();
    app.render(createElement(ConsoleRun, { invitation: invitation }));
    await api.streaming("job-1");
    api.setStatus("job-1", "failed");
    // A failed job is asked once more whether its transport closed in time.
    const teardownRead = api.holdNextStatusRead("job-1");
    api.emit("job-1", {
      type: "error",
      category: "exchange",
      message: "temporary problem",
    });
    await vi.waitFor(() => expect(current.failure?.retry).toBe("offered"));
    await vi.waitFor(() => expect(teardownRead.started()).toBe(true));
    expect(current.ownRunStopped).toBe(true);

    current.tryAgain();
    await api.streaming("job-2");
    expect(api.requests).toEqual([
      "POST /api/jobs",
      "DELETE /api/jobs/job-1",
      "POST /api/jobs",
    ]);
    expect(current.failure).toBeUndefined();
    expect(current.ownRunStopped).toBe(false);

    teardownRead.answerWith({
      status: "failed",
      transportTeardownOverran: true,
    });
    api.emit("job-2", RESULT);
    await vi.waitFor(() => expect(current.outputs).toBeDefined());
    expect(current.warnings).toEqual([]);
  });

  test("a new invitation starts a new job, and the late warning of the one before it is not shown", async () => {
    const api = stubJobs();
    app.render(createElement(ConsoleRun, { invitation }));
    await api.streaming("job-1");
    app.render(createElement(ConsoleRun, { invitation: { ...invitation } }));
    await api.streaming("job-2");

    api.emit("job-1", { type: "warning", message: "said too late" });
    api.emit("job-2", RESULT);
    await vi.waitFor(() => expect(current.outputs).toBeDefined());
    expect(current.warnings).toEqual([]);
  });

  test("leaving stops and deletes the job, and its late result is not shown", async () => {
    const api = stubJobs();
    app.render(createElement(ConsoleRun, { invitation: invitation }));
    await api.streaming("job-1");

    current.abandonRun();
    app.render(createElement(ConsoleRun, { invitation: undefined }));
    await vi.waitFor(() => expect(current.jobId).toBeUndefined());
    api.emit("job-1", RESULT);
    await vi.waitFor(() =>
      expect(api.requests).toEqual([
        "POST /api/jobs",
        "POST /api/jobs/job-1/cancel",
        "DELETE /api/jobs/job-1",
      ]),
    );
    expect(current.outputs).toBeUndefined();
    expect(current.failure).toBeUndefined();
    expect(current.run).toEqual(initialRun());

    current.abandonRun();
    await flushPendingUpdates();
    expect(api.requests).toHaveLength(3);
  });

  test("leaving a released run leaves its job on the console", async () => {
    const api = stubJobs();
    app.render(createElement(ConsoleRun, { invitation: invitation }));
    await api.streaming("job-1");

    current.releaseRun();
    current.abandonRun();
    app.render(createElement(ConsoleRun, { invitation: undefined }));
    await vi.waitFor(() => expect(current.jobId).toBeUndefined());
    await flushPendingUpdates();
    expect(api.requests).toEqual(["POST /api/jobs"]);
  });
});
