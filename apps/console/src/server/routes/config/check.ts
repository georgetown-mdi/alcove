import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { gateJobRoute } from "@jobs/routeSupport";
import { refusalCliMessage } from "@jobs/consoleRelayRewrite";

import { defineJobRoute } from "../../jobRoute";

/** What leads the CLI's own reason when `alcove check` refused. */
const CHECK_REFUSED_MESSAGE =
  "alcove check could not check the alcove.yaml in your working folder.";

/** The cause link's head for the CLI's reason. */
const CHECK_CAUSE_HEAD = "alcove check";

/**
 * `GET /api/jobs/config/check` -- what `alcove check --json` run in the
 * working folder finds in its `alcove.yaml`. Shares `gateJobRoute` (404 when
 * the API is disabled, no-store, no CORS).
 *
 * The body is `{ present: false }` where the name holds nothing, and
 * otherwise `{ present: true, ...line }`, the CLI's line passed through as
 * printed. A refusal by the command is a `400 { error, cliMessage }`,
 * `cliMessage` its labelled stderr tail or null where it wrote none, and a
 * child that could not run or printed no line this console reads is a
 * `500`. A request the browser gives up stops the child.
 */
export const route = defineJobRoute({
  path: "/api/jobs/config/check",
  handlers: {
    GET: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      let result: Awaited<
        ReturnType<typeof gate.manager.checkWorkingFolderConfiguration>
      >;
      try {
        result = await gate.manager.checkWorkingFolderConfiguration(
          request.signal,
        );
      } catch (error) {
        if (error instanceof ConsoleShuttingDownError)
          return jobEmptyResponse(503);
        throw error;
      }
      switch (result.kind) {
        case "absent":
          return jobJsonResponse({ present: false });
        case "checked":
          return jobJsonResponse({ present: true, ...result.output });
        case "refused":
          return jobJsonResponse(
            {
              error: CHECK_REFUSED_MESSAGE,
              cliMessage: refusalCliMessage(
                CHECK_CAUSE_HEAD,
                result.stderrTail,
              ),
            },
            400,
          );
        case "failed":
          return jobEmptyResponse(500);
      }
    },
  },
});
