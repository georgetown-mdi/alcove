import { PROJECT_SITE_URL, SOURCE_CODE_URL } from "@alcove/errors/projectLinks";

/** A section of a page under `docs/`, as the project site serves it. */
function docsSectionUrl(page: string, anchor: string): string {
  return `${PROJECT_SITE_URL}/docs/${page}#${anchor}`;
}

/** The failures page's account of re-establishing a shared secret. */
export const OUT_OF_SYNC_TOKENS_DOC_URL = docsSectionUrl(
  "WHEN_A_RUN_FAILS",
  "out-of-sync-tokens",
);

/** The CLI guide's section on `alcove doctor probe` and `doctor mount`. */
export const SHARED_FOLDER_CHECK_DOC_URL = docsSectionUrl(
  "CLI",
  "checking-a-network-shared-folder",
);

/** The CLI guide's section on changing an established partnership's terms. */
export const TERMS_CHANGE_DOC_URL = docsSectionUrl(
  "CLI",
  "changing-the-terms-of-an-established-partnership",
);

/** The CLI guide's section on `alcove config show`. */
export const CONFIG_SHOW_DOC_URL = docsSectionUrl(
  "CLI",
  "showing-a-configurations-settings",
);

/** The CLI guide's section on `alcove check`. */
export const CHECK_DOC_URL = docsSectionUrl(
  "CLI",
  "checking-a-configuration-before-a-run",
);

/** The CLI guide's section on `alcove config set`. */
export const OWN_SETTINGS_DOC_URL = docsSectionUrl(
  "CLI",
  "changing-your-own-settings",
);

/** The CLI guide's section on `alcove config move-key`. */
export const KEY_MOVE_DOC_URL = docsSectionUrl(
  "CLI",
  "moving-a-key-file-into-vault",
);

/** The CLI guide's section on `connection.turn`. */
export const TURN_RELAY_DOC_URL = docsSectionUrl("CLI", "turn");

/** The CLI guide's section on `alcove relay check`. */
export const RELAY_CHECK_DOC_URL = docsSectionUrl(
  "CLI",
  "checking-the-relay-of-a-webrtc-exchange",
);

/** The CLI guide's section on `alcove doctor key-store`. */
export const KEY_STORE_CHECK_DOC_URL = docsSectionUrl(
  "CLI",
  "checking-the-vault-key-store",
);

/** The CLI guide's section on declaring a column's type in a metadata block. */
export const DECLARE_COLUMN_TYPE_DOC_URL = docsSectionUrl(
  "CLI",
  "declaring-a-columns-type",
);

/** The CLI guide's section on the columns and cleaning a run saves. */
export const SAVED_COLUMNS_DOC_URL = docsSectionUrl(
  "CLI",
  "the-columns-and-cleaning-a-run-saves",
);

/** The CLI guide's section on stating the layout of a column's dates. */
export const DATE_LAYOUT_DOC_URL = docsSectionUrl(
  "CLI",
  "setting-the-date-layout-yourself",
);

/** The configuration reference's section on a field whose column a run finds by
 * its name. */
export const FOUND_COLUMN_DOC_URL = docsSectionUrl(
  "EXCHANGE_REFERENCE",
  "a-field-no-listed-column-serves",
);

/** The configuration reference's section on the cleaning of each field. */
export const CLEANING_DOC_URL = docsSectionUrl(
  "EXCHANGE_REFERENCE",
  "data-standardizing-transformations",
);

/** The CLI guide's section on a run that matches on the slower engine. */
export const SLOWER_MATCHING_DOC_URL = docsSectionUrl(
  "CLI",
  "when-the-faster-matching-engine-does-not-load",
);

/** The native install page's section on `alcove doctor mount` for a share. */
export const NATIVE_SHARE_CHECK_DOC_URL = docsSectionUrl(
  "NATIVE_INSTALL",
  "check-a-network-shared-folder",
);

/**
 * The native install page's section on a file server `alcove doctor probe`
 * cannot find or connect to.
 */
export const NATIVE_FILE_SERVER_DOC_URL = docsSectionUrl(
  "NATIVE_INSTALL",
  "when-the-file-server-cannot-be-reached",
);

/**
 * The Windows file-drop troubleshooting page. It lives under `support/`, which
 * the project site does not publish, so it is linked in the repository.
 */
export const WINDOWS_TROUBLESHOOTING_URL =
  `${SOURCE_CODE_URL}/blob/main/support/windows-network-filedrop/` +
  "troubleshooting.md";

/**
 * A pointer to one section of {@link WINDOWS_TROUBLESHOOTING_URL}, by its
 * heading, ending in the URL so no punctuation follows it.
 */
export function windowsTroubleshootingSection(heading: string): string {
  return `'${heading}' on the troubleshooting page, ${WINDOWS_TROUBLESHOOTING_URL}`;
}
