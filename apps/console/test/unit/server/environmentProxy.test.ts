import path from "node:path";


import {
  PROXY_VARIABLES,
  startConnectProxy,
} from "@alcove/testkit/connectProxy";
import { afterAll, expect, test, vi } from "vitest";
import {
  getDiagnosticSink,
  setDiagnosticSink,
} from "@alcove/untrusted-text/logger";

import {
  SignalingServerUnreachableError,
  resolveAuthoredSignalingServer,
} from "@jobs/signalingServer";

import { createConsoleId, isAnswering } from "../../../src/server/nativeRecord";
import { jobRoutes } from "../../../src/server/routeTable";
import { startConsoleServer } from "../../../src/server/start";

import {
  enableJobApi,
  resetConsoleServerTests,
  scratchDir,
} from "./serverHarness";
import type { AddressInfo } from "node:net";

const PASSWORD = "pr0xy-secret";

afterAll(resetConsoleServerTests);

// One test: a process uses its proxy from the first server it starts on.
test("the console server reads a web app through the proxy and states it once, without its password", async () => {
  const proxy = await startConnectProxy({ refuse: true });
  for (const name of PROXY_VARIABLES) vi.stubEnv(name, undefined);
  vi.stubEnv("HTTPS_PROXY", `http://proxyuser:${PASSWORD}@${proxy.address}`);
  vi.stubEnv("HTTP_PROXY", `http://proxyuser:${PASSWORD}@${proxy.address}`);
  vi.stubEnv("LOG_LEVEL", "info");
  vi.stubEnv("PORT", "0");
  vi.stubEnv("HOST", "127.0.0.1");
  vi.stubEnv(
    "JOB_SFTP_CREDENTIAL_DIR",
    path.join(scratchDir("console-proxy-scratch"), "credentials"),
  );
  enableJobApi();
  const logged: Array<string> = [];
  const sink = getDiagnosticSink();
  setDiagnosticSink((_method, _prefix, args) => logged.push(args.join(" ")));

  const id = createConsoleId();
  const { server } = await startConsoleServer({ routes: jobRoutes });
  try {
    // How a second native start finds this console still running.
    const { port } = server.address() as AddressInfo;
    const address = `http://127.0.0.1:${port}`;
    expect(await isAnswering({ id, folder: "unused", address })).toBe(true);
    expect(proxy.reached).toEqual([]);

    const failures = await Promise.all(
      [1, 2].map(() =>
        resolveAuthoredSignalingServer({ address: "https://app.invalid" }).then(
          () => expect.unreachable("the web app cannot be read"),
          (error: unknown) => error,
        ),
      ),
    );

    expect(proxy.reached).toContain("app.invalid:443");
    for (const failure of failures) {
      expect(failure).toBeInstanceOf(SignalingServerUnreachableError);
      const { message } = failure as Error;
      expect(message).toContain(
        "The connection to app.invalid:443 went through the proxy " +
          `${proxy.address}, which HTTPS_PROXY names.`,
      );
      expect(message).toContain("list it in NO_PROXY");
      expect(message).not.toContain(PASSWORD);
    }
    const stated = logged.filter((line) => line.includes("NO_PROXY"));
    expect(stated).toHaveLength(1);
    expect(logged.join("\n")).not.toContain(PASSWORD);
  } finally {
    setDiagnosticSink(sink);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await proxy.close();
  }
});
