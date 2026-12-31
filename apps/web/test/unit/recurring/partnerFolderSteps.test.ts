import { expect, test } from "vitest";

import { partnerFolderSteps } from "@recurring/partnerFolderSteps";

const commandIn = (steps: string) =>
  steps.split("\n").find((line) => line.startsWith("alcove config set"));

test("the steps for two folders give the partner this party's folders swapped, quoted for a shell in the command", () => {
  const steps = partnerFolderSteps({
    path: "/from partner",
    outboundPath: "/it's ours",
  });
  expect(steps).toContain(
    "Folder your partner writes to (you read from it): /it's ours\n" +
      "Folder you write to: /from partner\n",
  );
  expect(commandIn(steps)).toBe(
    "alcove config set --unset connection.server.path " +
      "'connection.server.inbound_path=/it'\\''s ours' " +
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
