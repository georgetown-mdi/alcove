import { gateJobRoute } from "@jobs/routeSupport";
import { profileJobInput } from "@jobs/workInputs";
import { readJobApiConfig } from "@jobs/gate";

import { answerInputRead } from "../../inputReadRequest";
import { defineJobRoute } from "../../jobRoute";

/**
 * `GET /api/jobs/inputs/profile?name=...` -- profile one mounted input CSV in a
 * single streaming, constant-memory pass: columns, row count, inferred date-input
 * format, and the first few non-empty values per column. Reads only a file the
 * input listing offers. Parameters and refusals: {@link answerInputRead}.
 */
export const route = defineJobRoute({
  path: "/api/jobs/inputs/profile",
  handlers: {
    GET: async ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      return answerInputRead(request, (resolvedDir, name, csvDelimiter) =>
        profileJobInput(
          resolvedDir,
          name,
          gate.manager.referencedCredentialPaths(),
          csvDelimiter,
          readJobApiConfig().dataRoot,
        ),
      );
    },
  },
});
