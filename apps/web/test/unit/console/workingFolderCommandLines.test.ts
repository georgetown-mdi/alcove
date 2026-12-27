import { execFileSync } from "node:child_process";

import { describe, expect, test } from "vitest";

import {
  IDENTITY_NAME_PLACEHOLDER,
  SECRETS_FOLDER_PLACEHOLDER,
  SIGNING_FOLDER_PLACEHOLDER,
  WORKING_FOLDER_PATH_PLACEHOLDERS,
  WORKING_FOLDER_PLACEHOLDER,
  buildImageReference,
  workingFolderCommand,
} from "@alcove/printed-run-commands/dockerRunCommand";
import {
  PICKED_IDENTITY_CREATE_COMMAND,
  fingerprintCommand,
  identityRegenerationNotice,
} from "@psi/receiptsModel";
import { PASTED_TEXT_ESCAPING_NOTE } from "@recurring/scheduledRunCommand";
import { alcoveVersion } from "@utils/clientConfig";

import type { SigningKeyInUse } from "@psi/receiptsModel";
import type { WorkingFolderCommandLines } from "@alcove/printed-run-commands/dockerRunCommand";

/** The file name a picked-identity command names inside the secrets folder. */
const FILE_PLACEHOLDER = "FILE";

const PICKED: SigningKeyInUse = {
  location: { mount: "secrets", subPath: ["id.json"] },
  onWindows: false,
};
const MOUNTED: SigningKeyInUse = {
  account: {
    folder: "/run/signing",
    fileName: "alcove-signing-identity.json",
    mountedInImage: true,
    inSharedFolder: false,
    inSharedFolderUncertain: false,
    alsoInWorkingFolder: false,
  },
  onWindows: false,
};
const REPLACE = ["--force", "--identity", IDENTITY_NAME_PLACEHOLDER];

/** The image's lines for a command on `key`. */
function imageCommand(
  key: SigningKeyInUse,
  args: ReadonlyArray<string> = [],
): WorkingFolderCommandLines {
  const command = fingerprintCommand(key, args);
  if (command === undefined || "installedCommand" in command)
    throw new Error("expected the image's command");
  return command;
}

/** Each one-off command the console's copy names, by what it does. */
const COMMANDS: Record<string, WorkingFolderCommandLines> = {
  update: workingFolderCommand(["terms", "update"], {
    image: buildImageReference(alcoveVersion()),
  }),
  "apply a run's proposal": workingFolderCommand(
    ["terms", "apply", "@job-1/alcove.proposed-terms"],
    { interactive: true, image: buildImageReference(alcoveVersion()) },
  ),
  "fingerprint the working folder's identity": imageCommand({
    onWindows: false,
  }),
  "fingerprint the mounted signing folder's identity": imageCommand(MOUNTED),
  "replace the mounted signing folder's identity": imageCommand(
    MOUNTED,
    REPLACE,
  ),
  "fingerprint a picked identity": imageCommand(PICKED),
  "create a picked identity": PICKED_IDENTITY_CREATE_COMMAND,
  "replace a picked identity": imageCommand(PICKED, REPLACE),
};

/** What an operator puts in place of each placeholder: a space and a single
 * quote in each. */
const REPLACEMENTS: ReadonlyArray<[string, string]> = [
  [WORKING_FOLDER_PLACEHOLDER, "/home/pat/Alcove Working's"],
  [SECRETS_FOLDER_PLACEHOLDER, "/home/pat/Alcove Secrets's"],
  [SIGNING_FOLDER_PLACEHOLDER, "/home/pat/Alcove Signing's"],
  [FILE_PLACEHOLDER, "pat's key.json"],
  [IDENTITY_NAME_PLACEHOLDER, "Pat O'Neil, Example Agency"],
];

/** The arguments `/bin/sh` splits `line` into. */
function shellArguments(line: string): Array<string> {
  return execFileSync("/bin/sh", ["-c", `printf '%s\\n' ${line}`], {
    encoding: "utf8",
  })
    .split("\n")
    .slice(0, -1);
}

const POSIX_LINES = Object.entries(COMMANDS).flatMap(
  ([name, { runCommand, podmanRunCommand }]) => [
    [`${name} with Docker`, runCommand],
    [`${name} with rootless Podman`, podmanRunCommand],
  ],
);

describe("a command on the signing key names the folder in use", () => {
  const FILE = "alcove-signing-identity.json";

  test("a mounted signing folder is mounted at its path, writable only for a command that writes", () => {
    const shown = imageCommand(MOUNTED);
    expect(shown.runCommand).toContain(
      '--mount "type=bind,src=/path/to/your/signing-folder,dst=/run/signing,readonly"',
    );
    expect(shown.windowsRunCommand).toContain(
      "src=C:\\path\\to\\your\\signing-folder,dst=/run/signing,readonly",
    );
    for (const args of [REPLACE, ["--identity", "NAME"]])
      expect(imageCommand(MOUNTED, args).runCommand).toContain(
        'src=/path/to/your/signing-folder,dst=/run/signing"',
      );
    for (const line of Object.values(shown))
      expect(line).toContain(`--identity-file /run/signing/${FILE}`);
  });

  test("a key the file names in the signing folder is named there", () => {
    expect(
      imageCommand({
        location: {
          mount: "configuration",
          identityFile: "/run/signing/ours/id.json",
        },
        onWindows: false,
      }).runCommand,
    ).toMatch(
      /dst=\/run\/signing.*--identity-file \/run\/signing\/ours\/id.json/s,
    );
  });

  test("a key the file names in the working folder is named as it is there", () => {
    const location = {
      mount: "configuration" as const,
      identityFile: "keys/our id.json",
    };
    const { runCommand } = imageCommand({ ...MOUNTED, location });
    expect(runCommand).toContain("--identity-file 'keys/our id.json'");
    expect(runCommand).not.toContain("/run/signing");
    expect(fingerprintCommand({ location, onWindows: true })).toEqual({
      installedCommand:
        'alcove signing fingerprint --identity-file "keys/our id.json"',
      powerShell: true,
    });
  });

  test.each([
    ["/keys/agency.json", "/keys"],
    ["/run/secrets/ours/id.json", "/run/secrets/ours"],
  ])(
    "a key the file names at %s has its folder mounted there, writable only for a command that writes",
    (identityFile, folder) => {
      const key: SigningKeyInUse = {
        ...MOUNTED,
        location: { mount: "configuration", identityFile },
      };
      const shown = imageCommand(key);
      for (const line of [shown.runCommand, shown.podmanRunCommand])
        expect(line).toContain(
          `--mount "type=bind,src=/path/to/your/signing-folder,dst=${folder},readonly"`,
        );
      expect(shown.windowsRunCommand).toContain(
        `src=C:\\path\\to\\your\\signing-folder,dst=${folder},readonly`,
      );
      for (const line of Object.values(shown)) {
        expect(line).toContain(`--identity-file ${identityFile}`);
        expect(line).not.toContain("dst=/run/signing");
      }
      expect(imageCommand(key, REPLACE).runCommand).toContain(
        `src=/path/to/your/signing-folder,dst=${folder}"`,
      );
    },
  );

  test("a key the file names by its full path in the working folder needs no other mount", () => {
    const { runCommand } = imageCommand({
      ...MOUNTED,
      location: { mount: "configuration", identityFile: "/work/keys/id.json" },
    });
    expect(runCommand).toContain("--identity-file /work/keys/id.json");
    expect(runCommand.match(/--mount/g)).toHaveLength(1);
  });

  test.each([
    "~/keys/id.json",
    "../keys/id.json",
    "keys/../../id.json",
    "/work/../keys/id.json",
    "/run/signing/../keys/id.json",
    "/keys,old/id.json",
    "/id.json",
  ])("a key the file names at %s has no container command", (identityFile) => {
    const key = {
      ...MOUNTED,
      location: { mount: "configuration" as const, identityFile },
    };
    expect(fingerprintCommand(key)).toBeUndefined();
    const { message, command } = identityRegenerationNotice(key);
    expect(command).toBeUndefined();
    expect(message).not.toMatch(/below|NAME/);
    expect(message).toContain(
      "change signing.identity_file in your alcove.yaml to a full path in " +
        "the container, such as /keys/my-key.json",
    );
  });

  test("a home path is named as it is to an installed Alcove", () => {
    expect(
      fingerprintCommand({
        location: { mount: "configuration", identityFile: "~/keys/id.json" },
        onWindows: true,
      }),
    ).toEqual({
      installedCommand:
        'alcove signing fingerprint --identity-file "~/keys/id.json"',
      powerShell: true,
    });
  });

  test("an installed Alcove takes the file's own path", () => {
    const { mountedInImage: _image, ...account } = MOUNTED.account!;
    expect(
      fingerprintCommand({
        account: { ...account, folder: "C:\\Users\\pat\\alcove" },
        onWindows: true,
      }),
    ).toEqual({
      installedCommand: `alcove signing fingerprint --identity-file "C:\\Users\\pat\\alcove\\${FILE}"`,
      powerShell: true,
    });
    expect(
      fingerprintCommand({
        account: { ...account, folder: "/home/pat/.config/alcove" },
        onWindows: false,
      }),
    ).toEqual({
      installedCommand: `alcove signing fingerprint --identity-file /home/pat/.config/alcove/${FILE}`,
      powerShell: false,
    });
    expect(fingerprintCommand({ onWindows: true })).toEqual({
      installedCommand:
        "alcove signing fingerprint --identity-file .alcove-signing-identity.json",
      powerShell: true,
    });
  });
});

describe("a one-off command over the working folder", () => {
  test.each(POSIX_LINES)(
    "%s keeps each pasted path and name one argument under sh",
    (_name, line) => {
      const placeholderArguments = shellArguments(line);
      for (const [placeholder, replacement] of REPLACEMENTS) {
        expect(
          shellArguments(line.replaceAll(placeholder, replacement)),
          placeholder,
        ).toEqual(
          placeholderArguments.map((argument) =>
            argument.replaceAll(placeholder, replacement),
          ),
        );
      }
    },
  );

  test('a pasted path keeps its $, `, \\, and " under sh when each has the \\ the guide names', () => {
    const path = '/home/pat/a$HOME`id`\\b"c';
    const escaped = path.replace(/["$`\\]/g, "\\$&");
    const line = COMMANDS.update.runCommand.replaceAll(
      WORKING_FOLDER_PLACEHOLDER,
      escaped,
    );
    expect(PASTED_TEXT_ESCAPING_NOTE).toContain('$, `, \\, or "');
    expect(shellArguments(line)).toContain(`type=bind,src=${path},dst=/work`);
  });

  test('a pasted path keeps its ! under sh and an interactive bash when each is written as "\\!"', () => {
    const path = "/home/pat/a!b!";
    const lineFor = (pasted: string) =>
      COMMANDS.update.runCommand.replaceAll(WORKING_FOLDER_PLACEHOLDER, pasted);
    const interactiveBash = (line: string) =>
      execFileSync("bash", ["--norc", "-i"], {
        input: `printf '%s\\n' ${line}\n`,
        env: { ...process.env, HISTFILE: "/dev/null" },
        encoding: "utf8",
        stdio: ["pipe", "pipe", "ignore"],
      }).split("\n");
    const line = lineFor(path.replaceAll("!", '"\\!"'));
    const mount = `type=bind,src=${path},dst=/work`;
    expect(PASTED_TEXT_ESCAPING_NOTE).toContain(
      'replace each ! with "\\!", quotes included',
    );
    expect(shellArguments(line)).toContain(mount);
    expect(interactiveBash(line)).toContain(mount);
    expect(interactiveBash(lineFor(path))).not.toContain(mount);
  });

  test("names no placeholder the quoting does not know", () => {
    const known = new Set([
      ...WORKING_FOLDER_PATH_PLACEHOLDERS,
      FILE_PLACEHOLDER,
      IDENTITY_NAME_PLACEHOLDER,
    ]);
    const placeholderShaped =
      /\/path\/to\/your\/[\w-]+|C:\\path\\to\\your\\[\w-]+|\b[A-Z]{2,}\b/g;
    for (const lines of Object.values(COMMANDS))
      for (const line of Object.values(lines))
        for (const [found] of line.matchAll(placeholderShaped))
          expect(known, line).toContain(found);
  });

  // No PowerShell runs here, so the Windows line is checked by its quotes.
  test.each(Object.entries(COMMANDS))(
    "%s on Windows double-quotes each token holding a placeholder",
    (_name, { windowsRunCommand }) => {
      const tokens = windowsRunCommand.match(/"(?:[^"]|"")*"|[^\s"]+/g) ?? [];
      for (const token of tokens)
        if (
          REPLACEMENTS.some(([placeholder]) => token.includes(placeholder)) ||
          WORKING_FOLDER_PATH_PLACEHOLDERS.some((placeholder) =>
            token.includes(placeholder),
          )
        )
          expect(token, windowsRunCommand).toMatch(/^".*"$/);
    },
  );
});
