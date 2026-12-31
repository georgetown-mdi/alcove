import { expect, test } from "vitest";

import { partnerFolderSteps } from "@recurring/partnerFolderSteps";

const commandIn = (steps: string) =>
  steps.split("\n").find((line) => line.startsWith("alcove config set"));

test("the steps for two folders give the partner this party's folders swapped, quoted for a shell in the command", () => {
  const steps = partnerFolderSteps({
    path: "/from partner",
    outboundPath: "/ours",
  });
  expect(steps).toContain(
    "Folder your partner writes to (you read from it): /ours\n" +
      "Folder you write to: /from partner\n",
  );
  expect(commandIn(steps)).toBe(
    "alcove config set --unset connection.server.path " +
      "connection.server.inbound_path=/ours " +
      "'connection.server.outbound_path=/from partner' " +
      "connection.options.retain_files=true",
  );
  expect(steps).toContain(
    'Under How files are handled, set "Timestamped filenames" and ' +
      '"Lockless rendezvous" to "Automatic" if either is "Off"',
  );
  expect(steps).toMatch(
    /\n\nIn the console or on the command line, if alcove\.yaml sets a peer_id /,
  );
});

test("the steps for one folder name it, or the account's home folder for a blank one", () => {
  const unset =
    "alcove config set --unset connection.server.inbound_path " +
    "--unset connection.server.outbound_path " +
    "--unset connection.options.retain_files " +
    "--unset connection.options.lockless_rendezvous ";
  const named = partnerFolderSteps({ path: "/next" });
  expect(named).toContain("\nFolder: /next\n");
  expect(commandIn(named)).toBe(`${unset}connection.server.path=/next`);
  const home = partnerFolderSteps({ path: "" });
  expect(home).toContain("our SFTP account's home folder");
  expect(commandIn(home)).toBe(`${unset}--unset connection.server.path`);
});

test("a folder is sent as it is, but for control and invisible characters", () => {
  expect(partnerFolderSteps({ path: "/R\u00e9sultats" })).toContain(
    "Folder: /R\u00e9sultats\n",
  );
  expect(partnerFolderSteps({ path: "/a\n\u202eb" })).toContain(
    "Folder: /a\\x0a\\u202eb\n",
  );
});

const POWERSHELL = "\nOn Windows, run it in PowerShell.";
const BY_HAND = "On the command line: edit alcove.yaml in a text editor. ";
const ESCAPED =
  "folder above holds characters that cannot be seen, shown as codes that start with a backslash. Enter the character itself where a code stands.";
const SET_TWO =
  "Remove connection.server.path. Set connection.server.inbound_path to the folder you read from and connection.server.outbound_path to the folder you write to, both as listed above. Set connection.options.retain_files, connection.options.lockless_rendezvous and connection.options.timestamp_in_filename to true.";
const SET_ONE =
  "Set connection.server.path to the folder above. Remove connection.server.inbound_path, connection.server.outbound_path, connection.options.retain_files and connection.options.lockless_rendezvous.";

test.each<[string, string, "bare" | "powershell" | "by hand" | "escaped"]>([
  ["a plain folder", "/next", "bare"],
  ["a folder with a space", "/next one", "powershell"],
  ["a folder ending in a backslash", "\\next\\", "powershell"],
  ["a folder with a space, ending in a backslash", "\\next one\\", "by hand"],
  ["a folder with an apostrophe", "/county's", "by hand"],
  ["a folder with a typographic apostrophe", "/county\u2019s", "by hand"],
  ["a folder with a double quote", '/the "next"', "by hand"],
  ["a folder with a zero-width character", "/n\u00e9\u200bxt", "escaped"],
])(
  "for %s, give the command or say what to set, going to two folders or to one",
  (_name, folder, form) => {
    for (const [steps, words, count] of [
      [
        partnerFolderSteps({ path: folder, outboundPath: "/ours" }),
        SET_TWO,
        "A",
      ],
      [partnerFolderSteps({ path: folder }), SET_ONE, "The"],
    ] as const) {
      const command = commandIn(steps);
      if (form === "bare" || form === "powershell") {
        expect(command).toContain(folder);
        expect(steps.includes(`${command}${POWERSHELL}`)).toBe(
          form === "powershell",
        );
        expect(steps).not.toContain(BY_HAND);
      } else {
        expect(command).toBeUndefined();
        expect(steps).toContain(`${BY_HAND}${words}`);
        expect(steps).not.toContain("PowerShell");
      }
      if (form === "escaped") {
        expect(steps).toContain("/n\u00e9\\u200bxt\n");
        expect(steps).toContain(`\n${count} ${ESCAPED}\n`);
      } else {
        expect(steps).toContain(folder);
        expect(steps).not.toContain(ESCAPED);
      }
    }
  },
);
