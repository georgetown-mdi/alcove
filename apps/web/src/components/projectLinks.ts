import { PROJECT_SITE_URL } from "@alcove/errors/projectLinks";

import { isConsoleBuild } from "@utils/clientConfig";

export { PROJECT_SITE_URL, SOURCE_CODE_URL } from "@alcove/errors/projectLinks";

/** The Massive Data Institute's page for its privacy-enhancing technologies work. */
export const MDI_PETS_URL = "https://mdi.georgetown.edu/pets/";

/** The documentation index on the project site. */
export const DOCUMENTATION_URL = `${PROJECT_SITE_URL}/docs/`;

/** The privacy statement for the hosted site. */
export const PRIVACY_URL = `${PROJECT_SITE_URL}/PRIVACY`;

/** The security policy and how to report a vulnerability. */
export const SECURITY_URL = `${PROJECT_SITE_URL}/SECURITY`;

/** Where to get help. */
export const SUPPORT_URL = `${PROJECT_SITE_URL}/SUPPORT`;

/** The step-by-step instructions' home page, which sets out the web app, the
 * console and the command line and links each one's instructions. The site
 * redirects /instructions to it. */
export const INSTRUCTIONS_URL = `${PROJECT_SITE_URL}/instructions`;

/** The step-by-step instructions for starting the console container. */
export const CONSOLE_INSTRUCTIONS_URL = `${PROJECT_SITE_URL}/console-start`;

/** The release page the setup script is downloaded from; the same URL the
 * script itself holds. */
const ALCOVE_RELEASES_URL = "https://github.com/georgetown-mdi/alcove/releases";

/** The release page the setup script is downloaded from: this build's own
 * release when it holds a version, so the script comes from the release the
 * operator's build does, else the index whose newest entry is what the floating
 * tag resolves to. Release tags are `vX.Y.Z` (`docs/RELEASES.md`). */
export function releasePageUrl(version: string | undefined): string {
  return version === undefined
    ? ALCOVE_RELEASES_URL
    : `${ALCOVE_RELEASES_URL}/tag/v${version}`;
}

/** The instructions for the build this page is: starting the console on a
 * console build, the instructions' home page otherwise. */
export function userGuideUrl(): string {
  return isConsoleBuild() ? CONSOLE_INSTRUCTIONS_URL : INSTRUCTIONS_URL;
}
