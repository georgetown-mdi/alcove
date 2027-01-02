import { hostedBuildConfig } from "../../vite.hosted.config.ts";

import { TEST_EMERGENCY_FILE_ID } from "./incidentFileIds.ts";

/** The hosted build as an incident deploys it, for incidentBuilds.ts to run. */
export default hostedBuildConfig(["serviceWorker.js"], TEST_EMERGENCY_FILE_ID);
