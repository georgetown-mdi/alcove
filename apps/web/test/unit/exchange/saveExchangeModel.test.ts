import { describe, expect, test } from "vitest";

import {
  BARE_HOST_REQUIREMENT,
  OWN_FOLDER_LABEL,
  PARTNER_FOLDER_LABEL,
} from "@psi/sftpServerFields";
import {
  EMPTY_HOSTED_SFTP_CONNECTION,
  hostedSftpConnectionErrors,
} from "@exchange/hostedSftpConnection";
import {
  EMPTY_SAVE_FIELDS,
  WINDOWS_PATH_NOT_OPENED_BY_IMAGE,
  credentialAlertCopy,
  endpointRequestFor,
  exchangeFileInputFor,
  exchangeFileName,
  installedRunCommand,
  liveRunLedgerFooter,
  saveCapabilityCopy,
  saveClosingCopy,
  saveExchangeError,
  saveFieldsFromSftpStep,
  saveFieldsPasted,
  saveLeadCopy,
  saveRetainsFiles,
  savedRunCommands,
} from "@exchange/saveExchangeModel";
import {
  PRE_RUN_TRUST_FOOTER,
  settledTrustFooter,
} from "@exchange/trustFooter";
import { generateInvitation } from "@psi/invitation";

import { PLACEHOLDER_SSH_USERNAME } from "@alcove/exchange-file/endpointProducer";
import { RETAIN_MODE_OPTIONS } from "@alcove/exchange-file/invitationFileHandling";
import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { mintExchangeFile } from "@alcove/exchange-file/exchangeFile";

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

const FINGERPRINT = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";
const NEXT_FINGERPRINT = `SHA256:${"B".repeat(42)}A`;

/** Everything the SFTP step takes but the password, typed. */
const typedFields: SaveExchangeFields = {
  ...sftpFields,
  port: "2222",
  username: "ana",
  hostKeyFingerprint: FINGERPRINT,
};

describe("the SFTP step's choices on the save surface", () => {
  test("what was typed there replaces the save fields, blank fields included", () => {
    expect(
      saveFieldsFromSftpStep(
        EMPTY_SAVE_FIELDS,
        {
          host: "sftp.riverbend.example.gov",
          port: "2222",
          path: "/exchanges/alcove",
          outboundPath: undefined,
          username: "ana",
          hostKeyFingerprint: FINGERPRINT,
        },
        false,
      ),
    ).toEqual(typedFields);
    expect(
      saveFieldsFromSftpStep(
        typedFields,
        {
          ...EMPTY_HOSTED_SFTP_CONNECTION,
          host: "sftp.riverbend.example.gov",
          path: "/exchanges/alcove",
        },
        false,
      ),
    ).toEqual(sftpFields);
  });

  test("a step naming no host keeps the server typed on the save page", () => {
    for (const blank of ["", "  "])
      expect(
        saveFieldsFromSftpStep(
          typedFields,
          {
            ...EMPTY_HOSTED_SFTP_CONNECTION,
            host: blank,
            port: blank,
            username: "ben",
            hostKeyFingerprint: blank,
          },
          false,
        ),
      ).toEqual({ ...typedFields, username: "ben", remoteDirectory: "" });
  });

  test("its folders and file handling replace the save fields' own, and a host typed only there stays", () => {
    expect(
      saveFieldsFromSftpStep(
        sftpFields,
        {
          ...EMPTY_HOSTED_SFTP_CONNECTION,
          path: "/exchanges/from-partner",
          outboundPath: "/exchanges/to-partner",
        },
        true,
      ),
    ).toEqual({ ...splitFields, retainFiles: true });
    expect(
      saveFieldsFromSftpStep(
        { ...splitFields, retainFiles: true },
        { ...EMPTY_HOSTED_SFTP_CONNECTION, path: "/exchanges/alcove" },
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

  test("a pasted address fills the fields it states and keeps the others", () => {
    expect(
      saveFieldsPasted(typedFields, {
        host: "other.example.gov",
        directory: "/drop",
      }),
    ).toEqual({
      ...typedFields,
      host: "other.example.gov",
      remoteDirectory: "/drop",
    });
  });

  test("a port or fingerprint the SFTP step refuses is refused in its words", () => {
    for (const [field, typed] of [
      ["port", "99999"],
      ["port", "0"],
      ["port", "1e1"],
      ["port", "twenty-two"],
      ["hostKeyFingerprint", "MD5:00:11"],
      ["hostKeyFingerprint", "@fingerprint.txt"],
      ["hostKeyFingerprint", `${FINGERPRINT}, nonsense`],
    ] as const) {
      const message = hostedSftpConnectionErrors({
        ...EMPTY_HOSTED_SFTP_CONNECTION,
        [field]: typed,
      })[field];
      expect(message, typed).toBeDefined();
      expect(
        saveExchangeError("sftp", { ...typedFields, [field]: typed }),
      ).toEqual({ field, message });
      expect(
        saveExchangeError("filedrop", { ...filedropFields, [field]: typed }),
      ).toBeUndefined();
    }
    expect(saveExchangeError("sftp", typedFields)).toBeUndefined();
  });

  test("a blank port, username, or fingerprint is not required", () => {
    expect(
      saveExchangeError("sftp", {
        ...sftpFields,
        port: " ",
        username: " ",
        hostKeyFingerprint: " ",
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
  test("the lead names the transport, and for SFTP says the terms are the same", () => {
    expect(saveLeadCopy("sftp")).toBe(
      "You chose to run this exchange over SFTP with the Alcove command-line " +
        "tool. The linkage terms inside the exchange file are identical to a " +
        "browser exchange - only the transport differs.",
    );
    expect(saveLeadCopy("filedrop")).toBe(
      "You chose to run this exchange over a shared folder with the Alcove " +
        "command-line tool.",
    );
  });

  test("an SFTP file is said to run in the command-line tool", () => {
    expect(saveCapabilityCopy(false)).toBe(
      "This file runs the SFTP exchange in the Alcove command-line tool, " +
        "not in this browser.",
    );
  });

  test("an SFTP file that keeps every exchange file says so", () => {
    expect(saveCapabilityCopy(true)).toBe(
      saveCapabilityCopy(false) +
        " It keeps every exchange file on the server, and so does your " +
        "partner's side.",
    );
  });

  test("the closing copy of a shared folder says what the run writes", () => {
    expect(saveClosingCopy(filedropFields, "filedrop")).toBe(
      "Run it on a machine that reaches the shared folder. Your partner " +
        "accepts with the same invitation and their own exchange file. The " +
        "run writes the same three result files you would download here.",
    );
  });

  test("the closing copy of an SFTP file names each folder it uses", () => {
    expect(saveClosingCopy(sftpFields, "sftp")).toBe(
      "Run it with the Alcove command-line tool on the machine that reaches " +
        "your SFTP server. Your partner accepts with the same invitation and " +
        "their own exchange file; the tool exchanges protocol messages " +
        "through /exchanges/alcove and writes the same three result files " +
        "you would download here.",
    );
    expect(saveClosingCopy(splitFields, "sftp")).toContain(
      "/exchanges/from-partner and /exchanges/to-partner",
    );
  });

  test("the SFTP credential alert names what is left to add, and how", () => {
    expect(credentialAlertCopy(typedFields)).toBe(
      "What is left to add to the file is your SFTP key or password: under " +
        'server, add private_key: "@/path/to/key" or password: ' +
        '"@/path/to/password-file".',
    );
    for (const username of ["", " "])
      expect(credentialAlertCopy({ ...typedFields, username })).toBe(
        "What is left to add to the file is your SFTP username and your key " +
          "or password: under server, replace REPLACE_WITH_SSH_USERNAME with " +
          'the username and add private_key: "@/path/to/key" or password: ' +
          '"@/path/to/password-file".',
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

describe("the commands that run a saved file", () => {
  const FILE = "alcove-exchange-2026-07-10.yaml";
  const IMAGE = "docker.io/gumdi/alcove:1.2.3";
  const INSTALLED =
    `alcove exchange your-data.csv ./ --config-file ${FILE} ` +
    '--invitation "@invitation.txt"';
  const commandsFor = (sharedDirectory: string) =>
    savedRunCommands(
      "filedrop",
      { ...EMPTY_SAVE_FIELDS, sharedDirectory },
      FILE,
      IMAGE,
    );

  test("the installed form names the file, writes its results beside it, and reads the invitation from a file", () => {
    expect(installedRunCommand(FILE)).toBe(INSTALLED);
  });

  test("the Docker form mounts the shared folder at the path the file names", () => {
    expect(commandsFor("/exchanges/alcove ")).toEqual({
      docker: {
        command:
          'docker run --rm --user "$(id -u):$(id -g)" ' +
          '--mount "type=bind,src=/path/to/your/exchange-folder,dst=/work" ' +
          "--mount type=bind,src=/exchanges/alcove,dst=/exchanges/alcove " +
          `${IMAGE} exchange your-data.csv ./ --config-file ${FILE} ` +
          "--invitation @invitation.txt",
        replace:
          "Replace /path/to/your/exchange-folder with the folder that holds " +
          "those files.",
      },
      installed: INSTALLED,
    });
  });

  test("a folder path with a space stays one argument", () => {
    expect(commandsFor("/Volumes/Agency share").docker?.command).toContain(
      "'type=bind,src=/Volumes/Agency share,dst=/Volumes/Agency share'",
    );
  });

  test("the image's shared folder path has a command for Linux and macOS and one for Windows", () => {
    const { docker, dockerWindows, notice } = commandsFor("/rendezvous");
    expect(notice).toBeUndefined();
    expect(docker?.command).toContain(
      '"type=bind,src=/path/to/your/shared-directory,dst=/rendezvous"',
    );
    expect(docker?.replace).toBe(
      "Replace /path/to/your/exchange-folder with the folder that holds " +
        "those files, and /path/to/your/shared-directory with the shared " +
        "folder.",
    );
    expect(dockerWindows).toEqual({
      command:
        "docker run --rm " +
        '--mount "type=bind,src=C:\\path\\to\\your\\exchange-folder,dst=/work" ' +
        '--mount "type=bind,src=C:\\path\\to\\your\\shared-directory,dst=/rendezvous" ' +
        `${IMAGE} exchange your-data.csv ./ --config-file ${FILE} ` +
        '--invitation "@invitation.txt"',
      replace:
        "Replace C:\\path\\to\\your\\exchange-folder with the folder that " +
        "holds those files, and C:\\path\\to\\your\\shared-directory with " +
        "the shared folder.",
    });
  });

  test.each([
    "/exchanges/alcove",
    "/rendezvous-out",
    "/rendezvous/agency",
    "/mnt/rendezvous",
  ])("another path, %s, has no command for Windows", (folder) => {
    const { docker, dockerWindows } = commandsFor(folder);
    expect(docker).toBeDefined();
    expect(dockerWindows).toBeUndefined();
  });

  test.each(["C:\\Shared\\alcove", "C:/Shared/alcove", "\\\\server\\share"])(
    "a folder on Windows, %s, has the installed form alone, and the reason",
    (folder) => {
      expect(commandsFor(folder)).toEqual({
        notice: WINDOWS_PATH_NOT_OPENED_BY_IMAGE,
        installed: INSTALLED,
      });
    },
  );

  test("the reason on Windows says how to use the image", () => {
    expect(WINDOWS_PATH_NOT_OPENED_BY_IMAGE).toBe(
      "Alcove's Docker image cannot open a folder by its Windows path. To " +
        "use the image, choose Change, enter /rendezvous as the shared " +
        "folder, and save again: the command then has a place for your " +
        "folder. Send your partner the new invitation.",
    );
  });

  test("a folder Docker cannot mount has the installed form alone, and the reason", () => {
    const { docker, notice, installed } = commandsFor("/exchanges/a,b");
    expect(docker).toBeUndefined();
    expect(notice).toContain("/exchanges/a,b contains a comma");
    expect(installed).toBe(INSTALLED);
  });

  test("a folder path with a control character has no command", () => {
    const commands = commandsFor("/exchanges/a\u202eb");
    expect(Object.keys(commands)).toEqual(["notice"]);
    expect(commands.notice).not.toContain("\u202e");
  });

  test("an SFTP file has the installed form alone", () => {
    expect(savedRunCommands("sftp", sftpFields, FILE, IMAGE)).toEqual({
      installed: INSTALLED,
    });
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

  test("the port is in both, and the username and fingerprint in the config alone", () => {
    expect(endpointRequestFor("sftp", typedFields)).toEqual({
      ...endpointRequestFor("sftp", sftpFields),
      port: 2222,
    });
    expect(
      exchangeFileInputFor("sftp", typedFields, invitationStub()).connection,
    ).toEqual({
      ...endpointRequestFor("sftp", sftpFields),
      port: 2222,
      username: "ana",
      hostKeyFingerprint: FINGERPRINT,
    });
  });

  test("port 22 as typed is in the config, and the invitation leaves it out", () => {
    const fields = { ...sftpFields, port: "22" };
    expect(endpointRequestFor("sftp", fields)).toEqual(
      endpointRequestFor("sftp", sftpFields),
    );
    expect(
      exchangeFileInputFor("sftp", fields, invitationStub()).connection,
    ).toEqual({ ...endpointRequestFor("sftp", sftpFields), port: 22 });
  });

  test("the minted file states each typed value, and a blank step the placeholder username alone", () => {
    const mint = (fields: SaveExchangeFields) =>
      mintExchangeFile(
        exchangeFileInputFor(
          "sftp",
          fields,
          invitationStub({
            linkageTerms: getDefaultLinkageTerms("Dana"),
            metadata: undefined,
          }),
        ),
      );
    const typed = mint({
      ...typedFields,
      hostKeyFingerprint: `${FINGERPRINT}, ${NEXT_FINGERPRINT}`,
    });
    for (const line of [
      "host: sftp.riverbend.example.gov",
      "port: 2222",
      "username: ana",
      `- ${FINGERPRINT}`,
      `- ${NEXT_FINGERPRINT}`,
    ])
      expect(typed).toContain(line);
    expect(typed).not.toMatch(/password|private_key/);

    const blank = mint(
      saveFieldsFromSftpStep(sftpFields, EMPTY_HOSTED_SFTP_CONNECTION, false),
    );
    expect(blank).toContain(`username: ${PLACEHOLDER_SSH_USERNAME}`);
    expect(blank).not.toMatch(/port:|host_key_fingerprint/);
  });

  test("an invitation from every field differs from one from the host and folder in the port alone", async () => {
    const tokenFor = async (fields: SaveExchangeFields) =>
      decodeInvitation(
        (
          await generateInvitation({
            inviterName: "Dana",
            profiledColumns: ["ssn", "first_name", "last_name", "dob"],
            location: { origin: "https://example.org", signaling: undefined },
            connectionEndpoint: endpointRequestFor("sftp", fields),
            retainsFiles: saveRetainsFiles("sftp", fields),
            allowedRelays: undefined,
          })
        ).encoded,
      );
    const fromHostAndFolder = await tokenFor(sftpFields);
    const fromEveryField = await tokenFor(typedFields);

    expect(fromHostAndFolder.connectionEndpoint).toEqual({
      channel: "sftp",
      host: "sftp.riverbend.example.gov",
      path: "/exchanges/alcove",
    });
    expect(fromEveryField.connectionEndpoint).toEqual({
      ...fromHostAndFolder.connectionEndpoint,
      port: 2222,
    });
    expect(Object.keys(fromEveryField).sort()).toEqual(
      Object.keys(fromHostAndFolder).sort(),
    );
    // The secret and the expiry are made fresh for each invitation.
    const minted = { sharedSecret: "", expires: "", connectionEndpoint: {} };
    expect({ ...fromEveryField, ...minted }).toEqual({
      ...fromHostAndFolder,
      ...minted,
    });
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
      { ...typedFields, sharedDirectory: "/exchanges/alcove" },
    ])
      expect(
        exchangeFileInputFor("filedrop", fields, invitationStub()).connection,
      ).toEqual({ channel: "filedrop", path: "/exchanges/alcove" });
  });
});
