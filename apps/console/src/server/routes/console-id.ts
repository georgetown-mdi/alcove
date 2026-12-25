import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { gateJobRoute } from "@jobs/routeSupport";

import { CONSOLE_ID_PATH, consoleId } from "../nativeRecord";
import { defineJobRoute } from "../jobRoute";

/**
 * `GET /api/jobs/console-id` -- the id a console of the native Windows install
 * made at its start, `{ id }`, which a later start compares with its record
 * before it opens this console's page. It admits nobody to anything. `404`
 * where the native launcher did not start this console.
 */
export const route = defineJobRoute({
  path: CONSOLE_ID_PATH,
  handlers: {
    GET: ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const id = consoleId();
      return id === undefined ? jobEmptyResponse(404) : jobJsonResponse({ id });
    },
  },
});
