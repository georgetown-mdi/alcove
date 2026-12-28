/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createElement } from "react";

import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorLaunchPayload,
} from "@exchange/acceptorColumnsModel";
import { PartnerNoShowError } from "@psi/transport/waitForConnection";
import { dialAsAcceptor } from "@psi/transport/rendezvous";
import { failureFor } from "@exchange/runFailure";
import { initialRun } from "@exchange/exchangeRun";
import { useConsoleAcceptorExchange } from "@console/useConsoleAcceptorExchange";
import { useWebAcceptorExchange } from "@exchange/useWebAcceptorExchange";

import { RESULT_EVENT, stubJobs } from "./stubbedJobs";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { acceptorTerms } from "./acceptFixtures";
import { expectConsole } from "./expectedConsole";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { AcceptorLaunch } from "@exchange/useAcceptorExchange";
import type { WebAcceptorExchange } from "@exchange/useWebAcceptorExchange";

// Which attempt an event belongs to, in each app's accept run: what one the
// person retried or left says late changes nothing, and leaving a run ends it.

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const app = createAppMount();

const COLUMNS = ["first_name", "last_name"];
const ROWS = [{ first_name: "Ann", last_name: "Lee" }];
const TERMS = {
  version: "1" as const,
  linkageTerms: acceptorTerms,
  expires: new Date(Date.now() + 3_600_000).toISOString(),
};
const WEBRTC_ENDPOINT = {
  channel: "webrtc" as const,
  host: "127.0.0.1",
  port: 3000,
  path: "/api/",
};

function launchOf(
  invitation: AcceptableInvitation,
  added: Partial<AcceptorLaunch> = {},
): AcceptorLaunch {
  return {
    invitation,
    acceptorName: "Sam Alvarez",
    rawRows: ROWS,
    columns: COLUMNS,
    ...acceptorLaunchPayload(
      acceptorColumnsEditorState(
        acceptorInitialColumnsState(COLUMNS),
        acceptorTerms,
        ROWS,
      ),
    ),
    deduplicate: false,
    allowedRelays: undefined,
    defaultRelayOn: false,
    ...added,
  };
}

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("a run in this browser", () => {
  /** One attempt's dial, as the run left it. */
  interface Dial {
    options: NonNullable<Parameters<typeof dialAsAcceptor>[2]>;
    fail: (error: Error) => void;
  }

  const dials: Array<Dial> = [];
  const dropToken = vi.fn();
  let current: WebAcceptorExchange;

  function WebRun({ launch }: { launch: AcceptorLaunch | undefined }) {
    current = useWebAcceptorExchange({
      launch,
      turnToken: { token: "typed", dropToken },
    });
    return null;
  }

  function webLaunch(
    endpoint: AcceptableInvitation["endpoint"] = WEBRTC_ENDPOINT,
  ): AcceptorLaunch {
    const token = {
      ...TERMS,
      sharedSecret: generateSharedSecret(),
      connectionEndpoint: endpoint,
    };
    return launchOf({
      source: "decoded",
      token,
      encoded: "",
      terms: token,
      endpoint,
    });
  }

  async function dialNumber(count: number): Promise<Dial> {
    await vi.waitFor(() => expect(dials).toHaveLength(count), {
      timeout: 10_000,
    });
    return dials[count - 1];
  }

  beforeEach(() => {
    dials.length = 0;
    vi.mocked(dialAsAcceptor).mockImplementation(
      (_secret, _endpoint, options = {}) =>
        new Promise((_resolve, reject) => {
          dials.push({ options, fail: reject });
        }),
    );
  });

  test("a retry dials again, and the attempt before it changes nothing", async () => {
    expectConsole("error", "PartnerNoShowError: nobody came");
    app.render(createElement(WebRun, { launch: webLaunch() }));
    const first = await dialNumber(1);
    first.fail(new PartnerNoShowError("nobody came"));
    await vi.waitFor(() => expect(current.failure?.retry).toBe("offered"));
    expect(current.run.failed).toBe(true);
    expect(dropToken).toHaveBeenCalledTimes(1);

    current.tryAgain();
    const second = await dialNumber(2);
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

  test("leaving ends the dial, and its late failure is not shown", async () => {
    app.render(createElement(WebRun, { launch: webLaunch() }));
    const dial = await dialNumber(1);
    expect(current.run).not.toEqual(initialRun("acceptor"));

    current.abandonRun();
    app.render(createElement(WebRun, { launch: undefined }));
    await vi.waitFor(() => expect(dial.options.signal?.aborted).toBe(true));
    dial.fail(new PartnerNoShowError("nobody came"));
    await flushPendingUpdates();

    expect(current.failure).toBeUndefined();
    expect(current.run).toEqual(initialRun("acceptor"));
    expect(dropToken).not.toHaveBeenCalled();
    expect(dials).toHaveLength(1);
  });

  test("a file-drop launch is refused as one this build cannot run", async () => {
    const refusal = new Error("this build cannot run the accepted exchange");
    expectConsole("error", `Error: ${refusal.message}`);
    app.render(
      createElement(WebRun, {
        launch: webLaunch({ channel: "filedrop", path: "/mnt/shared" }),
      }),
    );
    await vi.waitFor(() =>
      expect(current.failure).toEqual(failureFor("config", refusal)),
    );
    expect(current.run.failed).toBe(true);
    expect(dials).toHaveLength(0);
  });
});

describe("a run on the console", () => {
  let current: ReturnType<typeof useConsoleAcceptorExchange>;

  function ConsoleRun({ launch }: { launch: AcceptorLaunch | undefined }) {
    current = useConsoleAcceptorExchange(launch);
    return null;
  }

  function consoleLaunch(
    endpoint: AcceptableInvitation["endpoint"] = {
      channel: "filedrop",
      path: "/mnt/shared",
    },
    added?: Partial<AcceptorLaunch>,
  ): AcceptorLaunch {
    return launchOf(
      {
        source: "reviewed",
        invitationReference: "reference-1",
        terms: TERMS,
        endpoint,
      },
      { inputSource: { kind: "workFile", name: "clients.csv" }, ...added },
    );
  }

  /** Runs a job to its failure, which offers the retry. */
  async function failJob(api: ReturnType<typeof stubJobs>, id = "job-1") {
    expectConsole("error", "RelayedTerminalError: temporary problem");
    await api.streaming(id);
    api.setStatus(id, "failed");
    api.emit(id, {
      type: "error",
      category: "exchange",
      message: "temporary problem",
    });
    await vi.waitFor(() => expect(current.failure?.retry).toBe("offered"));
  }

  test("a retry deletes the failed job first, and its late warning is not shown", async () => {
    const api = stubJobs(() => current.jobId);
    app.render(createElement(ConsoleRun, { launch: consoleLaunch() }));
    await api.streaming("job-1");
    // A failed job is asked once more whether its transport closed in time.
    const teardownRead = api.holdNext("GET /api/jobs/job-1");
    await failJob(api);
    await vi.waitFor(() => expect(teardownRead.started()).toBe(true));

    current.tryAgain();
    await api.streaming("job-2");
    expect(api.requests).toEqual([
      "POST /api/jobs",
      "DELETE /api/jobs/job-1",
      "POST /api/jobs",
    ]);
    expect(current.failure).toBeUndefined();

    teardownRead.answerWith(
      Response.json({ status: "failed", transportTeardownOverran: true }),
    );
    api.emit("job-2", RESULT_EVENT);
    await vi.waitFor(() => expect(current.outputs).toBeDefined());
    expect(current.warnings).toEqual([]);
  });

  test("a second press while the failed job is being deleted starts nothing more", async () => {
    const api = stubJobs(() => current.jobId);
    app.render(createElement(ConsoleRun, { launch: consoleLaunch() }));
    await failJob(api);
    const deletion = api.holdNext("DELETE /api/jobs/job-1");
    current.tryAgain();
    await vi.waitFor(() => expect(deletion.started()).toBe(true));
    current.tryAgain();
    await flushPendingUpdates();
    expect(api.requests).toEqual(["POST /api/jobs", "DELETE /api/jobs/job-1"]);

    deletion.answerWith(new Response(null, { status: 204 }));
    await failJob(api, "job-2");
    expect(api.requests).toEqual([
      "POST /api/jobs",
      "DELETE /api/jobs/job-1",
      "POST /api/jobs",
    ]);

    current.tryAgain();
    await api.streaming("job-3");
    expect(api.requests.slice(3)).toEqual([
      "DELETE /api/jobs/job-2",
      "POST /api/jobs",
    ]);
  });

  test("a retry runs even where the failed job could not be deleted", async () => {
    expectConsole(
      "warn",
      "server job delete failed: JobApiRequestError: DELETE /api/jobs/job-1 failed with status 500",
    );
    const api = stubJobs(() => current.jobId);
    app.render(createElement(ConsoleRun, { launch: consoleLaunch() }));
    await failJob(api);
    const deletion = api.holdNext("DELETE /api/jobs/job-1");
    current.tryAgain();
    deletion.answerWith(new Response(null, { status: 500 }));
    await api.streaming("job-2");
    expect(current.failure).toBeUndefined();
  });

  test("leaving while the failed job is being deleted starts no other", async () => {
    const api = stubJobs(() => current.jobId);
    app.render(createElement(ConsoleRun, { launch: consoleLaunch() }));
    await failJob(api);
    const deletion = api.holdNext("DELETE /api/jobs/job-1");
    current.tryAgain();
    await vi.waitFor(() => expect(deletion.started()).toBe(true));
    current.tryAgain();

    current.abandonRun();
    deletion.answerWith(new Response(null, { status: 204 }));
    await flushPendingUpdates();
    expect(api.requests).toEqual(["POST /api/jobs", "DELETE /api/jobs/job-1"]);
  });

  test("a new launch starts a new job, and the late warning of the one before it is not shown", async () => {
    const api = stubJobs(() => current.jobId);
    app.render(createElement(ConsoleRun, { launch: consoleLaunch() }));
    await api.streaming("job-1");
    app.render(createElement(ConsoleRun, { launch: consoleLaunch() }));
    await api.streaming("job-2");

    api.emit("job-1", { type: "warning", message: "said too late" });
    api.emit("job-2", RESULT_EVENT);
    await vi.waitFor(() => expect(current.outputs).toBeDefined());
    expect(current.warnings).toEqual([]);
  });

  test("leaving stops and deletes the job, and its late result is not shown", async () => {
    const api = stubJobs(() => current.jobId);
    app.render(createElement(ConsoleRun, { launch: consoleLaunch() }));
    await api.streaming("job-1");

    current.abandonRun();
    app.render(createElement(ConsoleRun, { launch: undefined }));
    await vi.waitFor(() => expect(current.jobId).toBeUndefined());
    api.emit("job-1", RESULT_EVENT);
    await vi.waitFor(() =>
      expect(api.requests).toEqual([
        "POST /api/jobs",
        "POST /api/jobs/job-1/cancel",
        "DELETE /api/jobs/job-1",
      ]),
    );
    expect(current.outputs).toBeUndefined();
    expect(current.failure).toBeUndefined();
    expect(current.run).toEqual(initialRun("acceptor"));
  });

  describe("a WebRTC accept, which sets the console's coordination server first", () => {
    const SET_SERVER = "PUT /api/jobs/webrtc";
    const signalingServer = {
      address: "wss://127.0.0.1:3000/api/",
      signalingServer: { host: "127.0.0.1", port: 3000, path: "/api/" },
    };
    const webrtcLaunch = () =>
      consoleLaunch(WEBRTC_ENDPOINT, { signalingServer });

    test("creates its job once the server is set", async () => {
      const api = stubJobs(() => current.jobId);
      const setting = api.holdNext(SET_SERVER);
      app.render(createElement(ConsoleRun, { launch: webrtcLaunch() }));
      await vi.waitFor(() => expect(setting.started()).toBe(true));
      expect(api.requests).toEqual([SET_SERVER]);

      setting.answerWith(serverHeld());
      await api.streaming("job-1");
      expect(api.requests).toEqual([SET_SERVER, "POST /api/jobs"]);
    });

    test("left while the server is being set, creates no job", async () => {
      const api = stubJobs(() => current.jobId);
      const setting = api.holdNext(SET_SERVER);
      app.render(createElement(ConsoleRun, { launch: webrtcLaunch() }));
      await vi.waitFor(() => expect(setting.started()).toBe(true));

      app.render(createElement(ConsoleRun, { launch: undefined }));
      await flushPendingUpdates();
      setting.answerWith(serverHeld());
      await flushPendingUpdates();
      expect(api.requests).toEqual([SET_SERVER]);
    });

    test("left while the server is being set, shows no late refusal", async () => {
      const api = stubJobs(() => current.jobId);
      const setting = api.holdNext(SET_SERVER);
      app.render(createElement(ConsoleRun, { launch: webrtcLaunch() }));
      await vi.waitFor(() => expect(setting.started()).toBe(true));

      app.render(createElement(ConsoleRun, { launch: undefined }));
      await flushPendingUpdates();
      setting.answerWith(new Response(null, { status: 409 }));
      await flushPendingUpdates();
      expect(current.failure).toBeUndefined();
      expect(current.run).toEqual(initialRun("acceptor"));
    });

    /** The console's answer once it holds the server. */
    function serverHeld(): Response {
      return Response.json({
        configured: true,
        host: "127.0.0.1",
        port: 3000,
        path: "/api/",
        secure: true,
        warnings: [],
      });
    }
  });
});
