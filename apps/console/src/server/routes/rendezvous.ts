import path from "node:path";

import {
  defaultSigningIdentity,
  signingIdentityDirectories,
} from "@jobs/signingIdentity";
import { jobJsonResponse, readJobApiConfig } from "@jobs/gate";
import {
  jobRendezvousDirs,
  rendezvousHoldsAnyDirectory,
  useJobRendezvousProvisioning,
} from "@jobs/jobRendezvous";
import { gateJobRoute } from "@jobs/routeSupport";

import { defineJobRoute } from "../jobRoute";

/**
 * What the body says of the machine and of the default signing identity:
 * `onWindows` on Windows, and where the identity is in the signing folder
 * rather than the working folder, or will be, its folder and file name, whether
 * that folder is the one the image names (`mountedInImage`), whether a shared
 * folder holds it, or the folder of the file a link there names, with the same
 * two booleans `sharesDataRoot` has, and whether the working folder holds a
 * different identity. Read per request, since a key can appear between one and
 * the next.
 */
function signingFields(
  sharedFolders: ReadonlyArray<string>,
): Record<string, unknown> {
  const windows = process.platform === "win32" ? { onWindows: true } : {};
  const identity = defaultSigningIdentity(readJobApiConfig().dataRoot);
  if (!identity.inSigningFolder) return windows;
  const { holds, uncertain } = rendezvousHoldsAnyDirectory(
    sharedFolders,
    signingIdentityDirectories(identity.path),
  );
  return {
    ...windows,
    signingFolderIdentity: {
      folder: path.dirname(identity.path),
      fileName: path.basename(identity.path),
      ...(identity.folderInImage ? { mountedInImage: true } : {}),
      inSharedFolder: holds,
      inSharedFolderUncertain: uncertain,
      alsoInWorkingFolder: identity.alsoInWorkingFolder,
    },
  };
}

/**
 * `GET /api/jobs/rendezvous` -- report whether a filedrop exchange can run here, how
 * the invitation it mints may name each shared folder, and whether this console
 * rendezvouses over one folder or a split inbound/outbound pair. Shares
 * `gateJobRoute` (404 when the API is disabled, no-store, no CORS).
 *
 * The body is `{ configured, split?, locator?, folderName?, outboundLocator?,
 * outboundFolderName?, sharesDataRoot?, sharesDataRootUncertain?,
 * hasOwnSharedFolder?, onWindows?, signingFolderIdentity?, problem? }`.
 * `configured` reports the mount alone: the rendezvous mount defaults to
 * `JOB_DATA_ROOT` when `JOB_RENDEZVOUS_DIR` is unset, so once the job API is
 * enabled the filedrop transport is available.
 *
 * `locator` is the advisory locator the invitation holds and `folderName` the
 * shared folder's own name, present only where the console can name it (see
 * `resolveJobRendezvousFolderName`); `outboundLocator` and `outboundFolderName` are
 * their counterparts for the outbound leg of a split console, which reports
 * `split: true`.
 *
 * `sharesDataRoot` says whether a rendezvous leg holds the mounted working
 * directory, so the folder the partner syncs is also the folder this party's
 * signing key lives in, unless `signingFolderIdentity` names another. Always
 * present on a `configured: true` body, and a boolean
 * ONLY -- never the path that decided it, which stays server-side with the rest of
 * them. It signals the single-mount layout that the surfaces warning about the
 * key's location cannot otherwise tell from a separately provisioned rendezvous.
 * `sharesDataRootUncertain` says whether that verdict was positively established
 * rather than defaulted because a real path in the comparison could not be read;
 * likewise always present and a boolean only, and meaningful only alongside
 * `sharesDataRoot: true`.
 *
 * `hasOwnSharedFolder` says whether a shared folder was set or mounted for this
 * console, rather than the rendezvous falling back to `JOB_DATA_ROOT`: the first
 * is synced whatever exchange runs. Always present on a `configured: true` body,
 * and a boolean only.
 *
 * `onWindows` is `true` on every body of a console running on Windows,
 * `configured: false` ones included, and on none elsewhere.
 * `signingFolderIdentity` is on every body where the default signing identity
 * is in the signing folder ({@link signingFields}).
 *
 * `problem` is why a filedrop exchange cannot run as provisioned. It rides a
 * `configured: false` body, because the console cannot run one: it is what turns
 * "no shared directory is mounted" into the variable the operator must set. The
 * resolved shared-folder paths themselves are not in the body: the browser needs
 * them only for a native console's quick exchange, whose hand-off names them, and
 * leaving them out here keeps them out of an invitation rather than relying on
 * every consumer to reduce them before minting.
 */
export const route = defineJobRoute({
  path: "/api/jobs/rendezvous",
  handlers: {
    GET: ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const rendezvous = useJobRendezvousProvisioning();
      const signing = signingFields(jobRendezvousDirs(rendezvous));
      if (rendezvous.problem !== undefined)
        return jobJsonResponse({
          configured: false,
          problem: rendezvous.problem,
          ...signing,
        });
      if (rendezvous.dir === undefined)
        return jobJsonResponse({ configured: false, ...signing });
      const { folderName, locator, outboundFolderName, outboundLocator } =
        rendezvous;
      return jobJsonResponse({
        configured: true,
        sharesDataRoot: rendezvous.sharesDataRoot === true,
        sharesDataRootUncertain: rendezvous.sharesDataRootUncertain === true,
        hasOwnSharedFolder: rendezvous.hasOwnSharedFolder === true,
        ...(rendezvous.outboundDir === undefined ? {} : { split: true }),
        ...(locator === undefined ? {} : { locator }),
        ...(folderName === undefined ? {} : { folderName }),
        ...(outboundLocator === undefined ? {} : { outboundLocator }),
        ...(outboundFolderName === undefined ? {} : { outboundFolderName }),
        ...signing,
      });
    },
  },
});
