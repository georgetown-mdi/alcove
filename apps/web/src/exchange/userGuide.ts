import { PROJECT_SITE_URL } from "@components/projectLinks";

export {
  CONSOLE_INSTRUCTIONS_URL,
  INSTRUCTIONS_URL,
  userGuideUrl,
} from "@components/projectLinks";

/** The instructions for accepting an invitation in the console. */
export const CONSOLE_ACCEPT_GUIDE_URL = `${PROJECT_SITE_URL}/console-accept`;

/** The instructions for installing the command line app. */
export const COMMAND_LINE_INSTALL_GUIDE_URL = `${PROJECT_SITE_URL}/cli-install`;

/** The instructions for accepting an invitation on the command line. */
export const COMMAND_LINE_ACCEPT_GUIDE_URL = `${PROJECT_SITE_URL}/cli-accept`;

/** How the built-in rules behind each Built-in rules choice were chosen. */
export const BUILT_IN_RULES_GUIDE_URL = `${PROJECT_SITE_URL}/docs/EXCHANGE_REFERENCE#choosing-the-built-in-rules`;

/** What an exchange's Allowed relays decide in the browser, and what they do
 * not. */
export const ALLOWED_RELAYS_GUIDE_URL = `${PROJECT_SITE_URL}/docs/WEB_APP#allowed-relays`;

/** What each field of an exchange's Connection settings does. */
export const CONNECTION_SETTINGS_GUIDE_URL = `${PROJECT_SITE_URL}/docs/WEB_APP#connection-settings`;

/** How each party changes a saved exchange's SFTP server, relay or folders. */
export const CHANGE_SFTP_SERVER_GUIDE_URL = `${PROJECT_SITE_URL}/docs/MANAGED_EXCHANGE#changing-the-sftp-server-or-relay`;

/** The `linkage_terms.algorithm` key the console writes the matching method
 * into. */
export const CONSOLE_ALGORITHM_GUIDE_URL = `${PROJECT_SITE_URL}/docs/EXCHANGE_REFERENCE#linkage_termsalgorithm`;

/** The `connection.allowed_relays` key the console writes a run's Allowed
 * relays into. */
export const CONSOLE_ALLOWED_RELAYS_GUIDE_URL = `${PROJECT_SITE_URL}/docs/EXCHANGE_REFERENCE#connectionallowed_relays`;
