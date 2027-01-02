import { hostedBuildConfig } from "../../vite.hosted.config.ts";

import { TEST_RETURNED_FILE_ID } from "./incidentFileIds.ts";

/** The hosted build that brings the normal worker back after an incident, for
 * incidentBuilds.ts to run. */
export default hostedBuildConfig([], TEST_RETURNED_FILE_ID);
