import { firstRowsOfJobInput } from "@jobs/workInputs";

import { answerInputRead } from "../../inputReadRequest";
import { defineJobRoute } from "../../jobRoute";

/**
 * `GET /api/jobs/inputs/first-rows?name=...` -- the columns and the first five
 * rows of one mounted input CSV, for the page's "Show the first rows". Reads
 * only a file the input listing offers. Parameters and refusals:
 * {@link answerInputRead}.
 */
export const route = defineJobRoute({
  path: "/api/jobs/inputs/first-rows",
  handlers: {
    GET: ({ request }) =>
      answerInputRead(
        request,
        (resolvedDir, name, csvDelimiter, credentialPaths) =>
          firstRowsOfJobInput(
            resolvedDir,
            name,
            credentialPaths(),
            csvDelimiter,
          ),
      ),
  },
});
