import { DEFAULT_SERVER_CONNECT_TIMEOUT_MS } from "@alcove/connection-settings/connection";
import { withTimeout } from "@alcove/connection-settings/promise";
import { normalizeFiledropPath } from "@alcove/core/connection/fileSyncConnection";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import { checkFiledropDirectory } from "./localFSClient";
import { folderSourcesFromUrl } from "./folderSources";
import type { FolderSources } from "./folderSources";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";

/**
 * Refuse a `filedrop` connection whose folder is missing, with the failure the
 * run's own connect gives ({@link checkFiledropDirectory}), so a command can
 * say it before it prints the terms. Any other failure, a folder that does not
 * answer in time included, is left to that connect, which retries it.
 */
export async function refuseMissingFolders(
  connection: ConnectionConfig,
  sources: FolderSources,
): Promise<void> {
  if (connection.channel !== "filedrop") return;
  const folders = [
    connection.path,
    connection.inboundPath,
    connection.outboundPath,
  ].filter((folder) => folder !== undefined);
  for (const folder of folders) {
    const opened = normalizeFiledropPath(folder);
    try {
      await withTimeout(
        checkFiledropDirectory(opened, sources.get(opened)),
        connection.options?.serverConnectTimeoutMs ??
          DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
        "the shared folder did not answer",
      );
    } catch (error) {
      if (failureCauseOf(error)?.kind === "folder-missing") throw error;
      return;
    }
  }
}

/**
 * {@link refuseMissingFolders} for a connection built from the URL and the
 * `--outbound-path` a command was given. Two folders without that flag are the
 * invitation's, which nothing the operator typed names.
 */
export async function refuseMissingUrlFolders(
  connection: ConnectionConfig,
  outboundPathFlag: string | undefined,
): Promise<void> {
  if (connection.channel !== "filedrop") return;
  await refuseMissingFolders(
    connection,
    connection.path === undefined && outboundPathFlag === undefined
      ? new Map()
      : folderSourcesFromUrl(connection, outboundPathFlag),
  );
}
