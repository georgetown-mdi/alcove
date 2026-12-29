import {
  isSeparateInputDir,
  listJobInputs,
  useJobInputDir,
} from "@jobs/workInputs";
import { jobJsonResponse, readJobApiConfig } from "@jobs/gate";
import { gateJobRoute } from "@jobs/routeSupport";

import { defineJobRoute } from "../../jobRoute";

import type { JobInputListing } from "@alcove/console-job-api/workInputResponses";

/**
 * `GET /api/jobs/inputs` -- list the operator-mounted input CSVs the console reads
 * (name, size, modified time). Shares `gateJobRoute` (404 when the API is disabled,
 * no-store, no CORS).
 *
 * The body is `{ configured, readable, files }`. The input directory defaults to
 * `JOB_DATA_ROOT` when `JOB_INPUT_DIR` is unset, so once the job API is enabled the
 * listing is `configured: true` and reads out of the resolved directory; a
 * configured-but-unreadable mount is `readable: false` with an empty list, distinct
 * from an empty-but-readable directory, so the console tells the operator to check the
 * mount rather than to place a file that may already be there.
 *
 * The listing leaves out the files in the folder that are not inputs: the
 * configuration and the other files the console or an exchange writes, and the
 * credential files the authored connection or opened configuration reference.
 * The files a run writes its output under are among them only in the working
 * folder.
 * `separateFromWorkingFolder` says whether the folder is other than the
 * working folder ({@link isSeparateInputDir}), never which path it is.
 */
export const route = defineJobRoute({
  path: "/api/jobs/inputs",
  handlers: {
    GET: ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const inputDir = useJobInputDir();
      const { dataRoot } = readJobApiConfig();
      return jobJsonResponse({
        ...listJobInputs(
          inputDir,
          gate.manager.referencedCredentialPaths(),
          dataRoot,
        ),
        separateFromWorkingFolder: isSeparateInputDir(inputDir, dataRoot),
      } satisfies JobInputListing);
    },
  },
});
