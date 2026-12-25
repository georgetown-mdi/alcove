import { describe, expect, test } from "vitest";

import {
  EMPTY_SAVE_FIELDS,
  credentialAlertCopy,
  endpointRequestFor,
  exchangeFileInputFor,
  exchangeFileName,
  liveRunLedgerFooter,
  runCommand,
  saveCapabilityCopy,
  saveClosingCopy,
  saveExchangeError,
  saveFieldsFromSftpStep,
  saveLeadCopy,
  saveRetainsFiles,
} from "@exchange/saveExchangeModel";
import {
  OWN_FOLDER_LABEL,
  PARTNER_FOLDER_LABEL,
} from "@recurring/managedDetailModel";
import {
  PRE_RUN_TRUST_FOOTER,
  settledTrustFooter,
} from "@exchange/trustFooter";
import { BARE_HOST_REQUIREMENT } from "@console/sftpConnectionForm";

import { RETAIN_MODE_OPTIONS } from "@alcove/core/config/invitationFileHandling";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { mintExchangeFile } from "@alcove/core/config/exchangeFile";

import type { GeneratedInvitation } from "@psi/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { SaveExchangeFields } from "@exchange/saveExchangeModel";

const terms = {
  identity: "Dana",
  linkageKeys: [{ name: "key 1", elements: [] }],
} as unknown as LinkageTerms;

// Two columns, one disclosed (`program_code`, isPayload) and one match-only
// (`dob`).
const metadata = [
  { name: "program_code", role: "payload", isPayload: true },
  { name: "dob", role: "match", isPayload: false },
] as unknown as Metadata;

function invitationStub(
  overrides: Partial<GeneratedInvitation> = {},
): GeneratedInvitation {
  return {
    encoded: "ENCODED_TOKEN",
    deepLink: "https://example.org/accept#ENCODED_TOKEN",
    sharedSecret: "secret",
    expires: "2026-07-08T19:32:00.000Z",
    linkageTerms: terms,
    rawRows: [],
    columns: ["program_code", "dob"],
    metadata,
    standardization: undefined,
    ...overrides,
  };
}

const sftpFields: SaveExchangeFields = {
  ...EMPTY_SAVE_FIELDS,
  host: "sftp.riverbend.example.gov",
  remoteDirectory: "/exchanges/alcove",
};

const filedropFields: SaveExchangeFields = {
  ...EMPTY_SAVE_FIELDS,
  sharedDirectory: "/exchanges/alcove",
};

/** Separate folders, which the SFTP step's own fields named. */
const splitFields: SaveExchangeFields = {
  ...EMPTY_SAVE_FIELDS,
  host: "sftp.riverbend.example.gov",
  remoteDirectory: "/exchanges/from-partner",
  outboundDirectory: "/exchanges/to-partner",
};

describe("the SFTP step's choices on the save surface", () => {
  test("its folders and file handling replace the save fields' own, and the host stays", () => {
    expect(
      saveFieldsFromSftpStep(
        sftpFields,
        {
          path: "/exchanges/from-partner",
          outboundPath: "/exchanges/to-partner",
        },
        true,
      ),
    ).toEqual({ ...splitFields, retainFiles: true });
    expect(
      saveFieldsFromSftpStep(
        { ...splitFields, retainFiles: true },
        { path: "/exchanges/alcove", outboundPath: undefined },
        false,
      ),
    ).toEqual(sftpFields);
  });

  test("the files are kept where chosen or where the folders are separate, over SFTP only", () => {
    expect(saveRetainsFiles("sftp", sftpFields)).toBe(false);
    expect(saveRetainsFiles("sftp", { ...sftpFields, retainFiles: true })).toBe(
      true,
    );
    expect(saveRetainsFiles("sftp", splitFields)).toBe(true);
    expect(
      saveRetainsFiles("filedrop", { ...splitFields, retainFiles: true }),
    ).toBe(false);
  });
});

describe("save-surface field validation", () => {
  test("SFTP requires a non-empty host; directory is optional", () => {
    expect(saveExchangeError("sftp", EMPTY_SAVE_FIELDS)?.field).toBe("host");
    expect(
      saveExchangeError("sftp", { ...EMPTY_SAVE_FIELDS, host: "   " })?.field,
    ).toBe("host");
    expect(
      saveExchangeError("sftp", { ...EMPTY_SAVE_FIELDS, host: "sftp.example" }),
    ).toBeUndefined();
    expect(saveExchangeError("sftp", sftpFields)).toBeUndefined();
  });

  test("an SFTP host holding a login or a URL is refused, so neither goes into the invitation", () => {
    for (const host of [
      "dana:hunter2@sftp.example.gov",
      "sftp://dana:hunter2@sftp.example.gov/ex",
      "dana@sftp.example.gov",
    ])
      expect(saveExchangeError("sftp", { ...sftpFields, host })).toEqual({
        field: "host",
        message: BARE_HOST_REQUIREMENT,
      });
    for (const host of [
      "sftp.example.gov",
      " sftp.example.gov ",
      "2001:db8::1",
      "[2001:db8::1]",
    ])
      expect(
        saveExchangeError("sftp", { ...sftpFields, host }),
      ).toBeUndefined();
    expect(
      saveExchangeError("filedrop", {
        ...filedropFields,
        host: "dana@sftp.example.gov",
      }),
    ).toBeUndefined();
  });

  test("separate SFTP folders are both required and differ", () => {
    expect(saveExchangeError("sftp", splitFields)).toBeUndefined();
    for (const [folders, field] of [
      [{ remoteDirectory: "" }, "remoteDirectory"],
      [{ outboundDirectory: "" }, "outboundDirectory"],
      [{ remoteDirectory: "", outboundDirectory: "" }, "remoteDirectory"],
    ] as const)
      expect(
        saveExchangeError("sftp", { ...splitFields, ...folders })?.field,
      ).toBe(field);
    expect(
      saveExchangeError("sftp", {
        ...splitFields,
        outboundDirectory: splitFields.remoteDirectory,
      }),
    ).toBeDefined();
  });

  test("a blank SFTP folder is asked for by its label on the page", () => {
    for (const [folders, field, label] of [
      [{ remoteDirectory: "  " }, "remoteDirectory", PARTNER_FOLDER_LABEL],
      [{ outboundDirectory: "  " }, "outboundDirectory", OWN_FOLDER_LABEL],
      [
        { remoteDirectory: "", outboundDirectory: "" },
        "remoteDirectory",
        PARTNER_FOLDER_LABEL,
      ],
    ] as const)
      expect(saveExchangeError("sftp", { ...splitFields, ...folders })).toEqual(
        {
          field,
          message: `Enter the ${label.toLowerCase()}.`,
        },
      );
  });

  test("no message names a control the save page does not have", () => {
    const folders = ["", "  ", ".", "a", "/a", "/a/", "/b", "C:\\a"];
    const messages = new Set<string>();
    for (const transport of ["sftp", "filedrop"] as const)
      for (const host of ["", "sftp.example"])
        for (const directory of folders)
          for (const outboundDirectory of [undefined, ...folders]) {
            const error = saveExchangeError(transport, {
              ...EMPTY_SAVE_FIELDS,
              host,
              remoteDirectory: directory,
              outboundDirectory,
              sharedDirectory: directory,
            });
            if (error !== undefined) messages.add(error.message);
          }
    expect(messages).toContain("Choose two different folders.");
    for (const message of messages)
      expect(message).not.toContain("Use one folder");
  });

  test("filedrop requires an absolute shared directory", () => {
    expect(saveExchangeError("filedrop", EMPTY_SAVE_FIELDS)?.field).toBe(
      "sharedDirectory",
    );
    const relative = saveExchangeError("filedrop", {
      ...EMPTY_SAVE_FIELDS,
      sharedDirectory: "exchanges/alcove",
    });
    expect(relative?.field).toBe("sharedDirectory");
    expect(relative?.message).toContain("absolute");
    expect(saveExchangeError("filedrop", filedropFields)).toBeUndefined();
    expect(
      saveExchangeError("filedrop", {
        ...EMPTY_SAVE_FIELDS,
        sharedDirectory: "C:\\exchanges",
      }),
    ).toBeUndefined();
  });
});

describe("filename derivation", () => {
  test("stamps the local calendar day of the mint moment", () => {
    expect(exchangeFileName(new Date(2026, 6, 8, 15, 32))).toBe(
      "alcove-exchange-2026-07-08.yaml",
    );
    expect(exchangeFileName(new Date(2026, 11, 1, 0, 0))).toBe(
      "alcove-exchange-2026-12-01.yaml",
    );
  });
});

describe("copy is transport-specific", () => {
  test("lead names the transport and the capability statement is explicit", () => {
    expect(saveLeadCopy("sftp")).toContain("over SFTP");
    expect(saveLeadCopy("filedrop")).toContain("over a shared folder");
    expect(saveCapabilityCopy("sftp", false)).toBe(
      "This file runs the SFTP exchange in the Alcove command-line tool, " +
        "not in this browser.",
    );
    expect(saveCapabilityCopy("filedrop", false)).toContain(
      "does not run shared-folder",
    );
  });

  test("an SFTP file that keeps every exchange file says so", () => {
    expect(saveCapabilityCopy("sftp", true)).toBe(
      saveCapabilityCopy("sftp", false) +
        " It keeps every exchange file on the server, and so does your " +
        "partner's side.",
    );
    expect(saveCapabilityCopy("filedrop", true)).toBe(
      saveCapabilityCopy("filedrop", false),
    );
  });

  test("the closing copy names each folder the file uses", () => {
    expect(saveClosingCopy(sftpFields, "sftp")).toContain("/exchanges/alcove");
    expect(saveClosingCopy(splitFields, "sftp")).toContain(
      "/exchanges/from-partner and /exchanges/to-partner",
    );
  });

  test("the SFTP credential alert names what the operator actually supplies", () => {
    const copy = credentialAlertCopy("sftp");
    expect(copy).toContain("Credentials are never stored in this file");
    expect(copy).toContain("SSH username");
    expect(copy).toContain("@file reference");
    expect(copy).toContain("exchange secret");
    expect(copy).not.toMatch(/supplies them at run time from its own key/);
  });

  test("the filedrop credential alert is untouched: no credentials at all", () => {
    expect(credentialAlertCopy("filedrop")).toBe(
      "A shared-folder exchange has no credentials at all. The file " +
        "names only the folder both parties can reach.",
    );
  });
});

describe("live-run ledger footer by driver", () => {
  test("states the pre-run footer until a result lands, whatever the driver", () => {
    expect(liveRunLedgerFooter(false, false, "matched")).toBe(
      PRE_RUN_TRUST_FOOTER,
    );
    expect(liveRunLedgerFooter(true, false, "none")).toBe(PRE_RUN_TRUST_FOOTER);
  });

  test("states the settled footer for the driver and the partner's result once a result lands", () => {
    expect(liveRunLedgerFooter(false, true, "matched")).toBe(
      settledTrustFooter(false, "matched"),
    );
    expect(liveRunLedgerFooter(true, true, "count-only")).toBe(
      settledTrustFooter(true, "count-only"),
    );
  });
});

describe("the run command names the minted config file", () => {
  test("interpolates the exact filename with --config-file, ahead of --invitation", () => {
    expect(runCommand("alcove-exchange-2026-07-10.yaml")).toBe(
      "alcove exchange your-data.csv --config-file " +
        'alcove-exchange-2026-07-10.yaml --invitation "@invitation.txt"',
    );
  });

  test("a re-save's new date-derived filename flows straight through", () => {
    expect(runCommand(exchangeFileName(new Date(2026, 11, 25)))).toBe(
      "alcove exchange your-data.csv --config-file " +
        'alcove-exchange-2026-12-25.yaml --invitation "@invitation.txt"',
    );
  });
});

describe("endpoint and config derive from one locator", () => {
  test("SFTP request and config hold the authored host and path", () => {
    const request = endpointRequestFor("sftp", sftpFields);
    expect(request).toEqual({
      channel: "sftp",
      host: "sftp.riverbend.example.gov",
      path: "/exchanges/alcove",
    });
    const input = exchangeFileInputFor("sftp", sftpFields, invitationStub());
    expect(input.connection).toEqual({
      channel: "sftp",
      host: "sftp.riverbend.example.gov",
      path: "/exchanges/alcove",
    });
    // The config's terms and metadata are read off the same minted invitation
    // the code came from -- config and token agree.
    expect(input.linkageTerms).toBe(terms);
    expect(input.metadata).toBe(metadata);
  });

  test("an empty remote directory is omitted, not sent as an empty path", () => {
    const fields = { ...sftpFields, remoteDirectory: "" };
    expect(endpointRequestFor("sftp", fields)).toEqual({
      channel: "sftp",
      host: "sftp.riverbend.example.gov",
    });
    expect(
      exchangeFileInputFor("sftp", fields, invitationStub()).connection,
    ).toEqual({ channel: "sftp", host: "sftp.riverbend.example.gov" });
  });

  test("separate folders are in the request and the config, and the retain options in the config alone", () => {
    const folders = {
      channel: "sftp",
      host: "sftp.riverbend.example.gov",
      inboundPath: "/exchanges/from-partner",
      outboundPath: "/exchanges/to-partner",
    };
    expect(endpointRequestFor("sftp", splitFields)).toEqual(folders);
    expect(
      exchangeFileInputFor("sftp", splitFields, invitationStub()).connection,
    ).toEqual({ ...folders, options: RETAIN_MODE_OPTIONS });
  });

  test("kept files in one folder are in the config alone", () => {
    const fields = { ...sftpFields, retainFiles: true };
    expect(endpointRequestFor("sftp", fields)).toEqual(
      endpointRequestFor("sftp", sftpFields),
    );
    expect(
      exchangeFileInputFor("sftp", fields, invitationStub()).connection,
    ).toEqual({
      ...endpointRequestFor("sftp", sftpFields),
      options: RETAIN_MODE_OPTIONS,
    });
  });

  test("the minted file states the folders and the kept files", () => {
    const yaml = mintExchangeFile(
      exchangeFileInputFor(
        "sftp",
        splitFields,
        invitationStub({
          linkageTerms: getDefaultLinkageTerms("Dana"),
          metadata: undefined,
        }),
      ),
    );
    for (const line of [
      "inbound_path: /exchanges/from-partner",
      "outbound_path: /exchanges/to-partner",
      "retain_files: true",
      "lockless_rendezvous: true",
      "timestamp_in_filename: true",
    ])
      expect(yaml).toContain(line);
  });

  test("filedrop request and config hold the shared directory only", () => {
    expect(endpointRequestFor("filedrop", filedropFields)).toEqual({
      channel: "filedrop",
      path: "/exchanges/alcove",
    });
    // The SFTP step's choices, left from a switch of transport, are not its.
    for (const fields of [
      filedropFields,
      { ...filedropFields, retainFiles: true, outboundDirectory: "/other" },
    ])
      expect(
        exchangeFileInputFor("filedrop", fields, invitationStub()).connection,
      ).toEqual({ channel: "filedrop", path: "/exchanges/alcove" });
  });
});
