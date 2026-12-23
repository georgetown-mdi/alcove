import { normalizeFiledropPath } from "@alcove/core/connection/fileSyncConnection";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";

/**
 * What named each shared folder a run opens -- a configuration setting, a
 * flag, or the URL the run was given -- keyed by the folder as the run opens
 * it ({@link normalizeFiledropPath}). A folder with no entry is named by its
 * path alone.
 */
export type FolderSources = ReadonlyMap<string, string>;

/** The folders of a `filedrop` connection, by the fields that hold them. */
interface FiledropFolders {
  path?: string;
  inboundPath?: string;
  outboundPath?: string;
}

/** The setting each folder field of a `filedrop` connection is written at. */
const FOLDER_SETTINGS = [
  ["path", "connection.path"],
  ["inboundPath", "connection.inbound_path"],
  ["outboundPath", "connection.outbound_path"],
] as const;

export const OUTBOUND_PATH_FLAG_SOURCE = "--outbound-path";
export const FILE_URL_SOURCE = "the file:// URL";

/**
 * The sources of a run's folders when `written` is the connection as its
 * configuration file writes it, and `outboundPathFlag` the `--outbound-path`
 * the run was given, which names the folder it writes to in place of any the
 * file names.
 */
export function folderSourcesFromConfiguration(
  written: FiledropFolders,
  outboundPathFlag: string | undefined,
): FolderSources {
  const sources = new Map<string, string>();
  for (const [field, setting] of FOLDER_SETTINGS) {
    const folder = written[field];
    if (folder !== undefined)
      sources.set(normalizeFiledropPath(folder), setting);
  }
  if (outboundPathFlag !== undefined)
    sources.set(
      normalizeFiledropPath(outboundPathFlag),
      OUTBOUND_PATH_FLAG_SOURCE,
    );
  return sources;
}

/**
 * The sources of a run's folders when `connection` was built from a `file://`
 * URL and `outboundPathFlag` is the `--outbound-path` the run was given, which
 * makes the URL's folder the one it reads from.
 */
export function folderSourcesFromUrl(
  connection: FiledropFolders,
  outboundPathFlag: string | undefined,
): FolderSources {
  const sources = new Map<string, string>();
  const urlFolder = connection.inboundPath ?? connection.path;
  if (urlFolder !== undefined)
    sources.set(normalizeFiledropPath(urlFolder), FILE_URL_SOURCE);
  if (outboundPathFlag !== undefined)
    sources.set(
      normalizeFiledropPath(outboundPathFlag),
      OUTBOUND_PATH_FLAG_SOURCE,
    );
  return sources;
}

const FOLDER_SOURCE = annotationKey<string>("what named the shared folder");

/** Record on `err` what named the folder it reports. */
export function markFolderSource<E extends object>(err: E, source: string): E {
  return annotate(err, FOLDER_SOURCE, source);
}

/** What named the folder `err` reports, where recorded. */
export function folderSourceOf(err: unknown): string | undefined {
  return annotationOf(err, FOLDER_SOURCE);
}
