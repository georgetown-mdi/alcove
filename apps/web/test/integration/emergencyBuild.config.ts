import { hostedBuildConfig } from "../../vite.hosted.config.ts";

import { TEST_EMERGENCY_BUILD_ID } from "./emergencyBuildId.ts";

/** The hosted build as an incident deploys it, for emergencyBuild.ts to run. */
export default hostedBuildConfig(["serviceWorker.js"], TEST_EMERGENCY_BUILD_ID);
