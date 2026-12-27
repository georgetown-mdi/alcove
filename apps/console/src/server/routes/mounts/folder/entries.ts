import path from "node:path";

import {
  INVITATION_BROWSE_PURPOSE,
  TERMS_UPDATE_BROWSE_PURPOSE,
  VERIFY_BROWSE_PURPOSE,
} from "@alcove/console-job-api/mountBrowsePurpose";
import { jobJsonResponse, readJobApiConfig } from "@jobs/gate";
import { gateJobRoute } from "@jobs/routeSupport";
import { isConsoleOwnedFolderName } from "@jobs/consoleOwnedFiles";
import { listMountEntries } from "@jobs/mountBrowse";
import { resolveWorkingFolderFileChoice } from "@jobs/workingFolderFileChoice";
import { signingIdentityEntryTest } from "@jobs/signingIdentity";

import { defineJobRoute } from "../../../jobRoute";

/**
 * `GET /api/jobs/mounts/folder/entries?subPath=...&subPath=...` -- list the
 * console's mounted working folder (`JOB_DATA_ROOT`), which the credential
 * picker browses when no separate secrets directory is mounted. Shares
 * `gateJobRoute`, and the browse contract of the secrets listing beside it:
 * `subPath` is a repeated query parameter, one segment per value, each admitted
 * by the single-segment shape rule and re-confined to the folder by realpath
 * before any read.
 *
 * The body is `{ configured: true, readable, entries }`, the secrets listing's
 * shape; the working folder is always configured while the API is on. No file
 * bytes are read. The console's own top-level files -- the key file, the
 * configuration and its saved copy, the signing identity and its certificate,
 * and the job working directories -- are left out, so the picker never offers
 * one of them as a credential, and so, at any level, are the signing folder's
 * identity and the one `alcove.yaml` names
 * ({@link signingIdentityEntryTest}). A listing
 * asked with `purpose=verify`
 * ({@link VERIFY_BROWSE_PURPOSE}) keeps them: a run's exchange record is in
 * its job working directory. One asked with `purpose=terms-update`
 * ({@link TERMS_UPDATE_BROWSE_PURPOSE}) or `purpose=invitation`
 * ({@link INVITATION_BROWSE_PURPOSE}) lists the top level's files the
 * operator may choose ({@link resolveWorkingFolderFileChoice}) and nothing
 * else, and a `subPath` makes it `readable: false`.
 */
export const route = defineJobRoute({
  path: "/api/jobs/mounts/folder/entries",
  handlers: {
    GET: ({ request }) => {
      const gate = gateJobRoute(request);
      if (gate.kind === "response") return gate.response;
      const params = new URL(request.url).searchParams;
      const subPath = params.getAll("subPath");
      const purpose = params.get("purpose");
      const { dataRoot } = readJobApiConfig();
      if (
        purpose === TERMS_UPDATE_BROWSE_PURPOSE ||
        purpose === INVITATION_BROWSE_PURPOSE
      ) {
        if (subPath.length > 0)
          return jobJsonResponse({
            configured: true,
            readable: false,
            entries: [],
          });
        const listing = listMountEntries(dataRoot, []);
        const isSigningIdentity = signingIdentityEntryTest(dataRoot, dataRoot);
        return jobJsonResponse({
          configured: true,
          readable: listing.readable,
          entries: listing.entries.filter(
            (entry) =>
              entry.kind === "file" &&
              resolveWorkingFolderFileChoice(
                dataRoot,
                entry.name,
                isSigningIdentity,
              ).kind !== "file-unavailable",
          ),
        });
      }
      const listing = listMountEntries(dataRoot, subPath);
      if (purpose === VERIFY_BROWSE_PURPOSE)
        return jobJsonResponse({
          configured: true,
          readable: listing.readable,
          entries: listing.entries,
        });
      const isSigningIdentity = signingIdentityEntryTest(
        dataRoot,
        path.join(dataRoot, ...subPath),
      );
      return jobJsonResponse({
        configured: true,
        readable: listing.readable,
        entries: listing.entries.filter(
          ({ name }) =>
            !isSigningIdentity(name) &&
            (subPath.length > 0 || !isConsoleOwnedFolderName(name)),
        ),
      });
    },
  },
});
