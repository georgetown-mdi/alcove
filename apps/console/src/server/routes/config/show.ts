import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { ConsoleShuttingDownError } from "@jobs/jobErrors";
import { gateJobRoute } from "@jobs/routeSupport";
import { refusalCliMessage } from "@jobs/consoleRelayRewrite";

import { defineJobRoute } from "../../jobRoute";

/** What leads the CLI's own reason when `alcove config show` refused. */
const CONFIG_SHOW_REFUSED_MESSAGE =
  "alcove config show could not read the alcove.yaml in your working folder.";

/** The cause link's head for the CLI's reason. */
const CONFIG_SHOW_CAUSE_HEAD = "alcove config show";

/**
 * `GET /api/jobs/config/show` -- the settings of the `alcove.yaml` in the
 * working folder, as `alcove config show --json` run there prints them.
 * Shares `gateJobRoute` (404 when the API is disabled, no-store, no CORS).
 *
 * The body is `{ present: false }` where the name holds nothing, and
 * otherwise `{ present: true, ...line }`, the CLI's line passed through as
 * printed. A refusal by the command is a `400 { error, cliMessage }`,
 * `cliMessage` its labelled stderr tail or null where it wrote none, and a
 * child that could not run or printed no line this console reads is a
 * `500`. The static `config` segment cannot be captured as a job id: ids
 * are validated as canonical v4 UUIDs before any use, which `config` is
 * not.
 */
export const route = defineJobRoute({
  path: "/api/jobs/config/show",
  handlers: {
    GET: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      let result: Awaited<
        ReturnType<typeof gate.manager.showWorkingFolderConfiguration>
      >;
      try {
        result = await gate.manager.showWorkingFolderConfiguration();
      } catch (error) {
        if (error instanceof ConsoleShuttingDownError)
          return jobEmptyResponse(503);
        throw error;
      }
      switch (result.kind) {
        case "absent":
          return jobJsonResponse({ present: false });
        case "shown":
          return jobJsonResponse({ present: true, ...result.output });
        case "refused":
          return jobJsonResponse(
            {
              error: CONFIG_SHOW_REFUSED_MESSAGE,
              cliMessage: refusalCliMessage(
                CONFIG_SHOW_CAUSE_HEAD,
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
