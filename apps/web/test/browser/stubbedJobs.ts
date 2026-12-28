import { expect, vi } from "vitest";

/** The event a console job that wrote its result ends with. */
export const RESULT_EVENT = { type: "result", resultWritten: true };

/** The job API, giving each create the next job id. A job's event stream and
 * a held request ignore the page's abort, so a test can answer late.
 * `shownJobId` reads the job the run under test shows. */
export function stubJobs(shownJobId: () => string | undefined) {
  const requests: Array<string> = [];
  const streams = new Map<
    string,
    ReadableStreamDefaultController<Uint8Array>
  >();
  const statuses = new Map<string, string>();
  const held = new Map<string, Promise<Response>>();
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
    const request = `${method} ${url}`;
    if (method !== "GET") requests.push(request);
    const heldAnswer = held.get(request);
    if (heldAnswer === undefined) return Promise.resolve(answer(url, method));
    held.delete(request);
    return heldAnswer;
  });
  /** Leave the next `request` ("GET /api/jobs/job-1") waiting for
   * `answerWith`. */
  const holdNext = (request: string) => {
    let answerWith: (response: Response) => void = () => {};
    held.set(
      request,
      new Promise((resolve) => {
        answerWith = resolve;
      }),
    );
    return { started: () => !held.has(request), answerWith };
  };
  return {
    requests,
    holdNext,
    setStatus: (id: string, status: string) => statuses.set(id, status),
    emit: (id: string, ...events: Array<object>) => {
      const lines = events.map(
        (event) => `data: ${JSON.stringify({ v: 1, ...event })}\n\n`,
      );
      streams.get(id)?.enqueue(new TextEncoder().encode(lines.join("")));
    },
    streaming: (id: string) =>
      vi.waitFor(() => {
        expect(shownJobId()).toBe(id);
        expect(streams.has(id)).toBe(true);
      }),
  };
}
