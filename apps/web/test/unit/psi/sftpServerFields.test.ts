import { describe, expect, test } from "vitest";

import {
  BARE_HOST_REQUIREMENT,
  readPastedSftpAddress,
  sftpPortError,
  sftpServerAddressError,
} from "@psi/sftpServerFields";

describe("readPastedSftpAddress", () => {
  test.each([
    "sftp://",
    "sftp://u:secret@host/a?b",
    "sftp://u:se@cret@host/a?b",
    "sftp://u:se/cret@host/a",
    "u:secret@host",
    "sftp://host:0/drop",
    "sftp://host/bad%zz",
  ])("refuses %s, which the parser does not take", (pasted) => {
    expect(readPastedSftpAddress(pasted)).toBe("refused");
  });

  test.each([
    "sftp://u:22/secret@host/drop",
    "sftp://u:a@22/secret@host/drop",
    "ssh://u:/secret@host",
    "  SFTP://u:22/secret@host",
    "sftp://u:22/sec\nret@host",
    "sftp://ana@sftp.example.org/drop\nPassword: hunter2",
    "sftp://ana@sftp.example.org\nhunter2",
    "sftp://ana@sftp.example.org/drop\r\n\thunter2",
    "sftp.example.org\nhunter2",
    "sftp://ana@sftp.example.org/drop\u2028hunter2",
    "sftp.example.org\u2029hunter2",
  ])("refuses %j, whose password would end up in a field", (pasted) => {
    expect(readPastedSftpAddress(pasted)).toBe("refused");
  });

  test.each([
    ["ana@sftp.example.org", "ana", "sftp.example.org"],
    ["  ana@sftp.example.org\n", "ana", "sftp.example.org"],
    ["partner@sftp.example.org", "partner", "sftp.example.org"],
    ["partner@10.0.0.5", "partner", "10.0.0.5"],
    ["ana@0.0.0.0", "ana", "0.0.0.0"],
    ["ana@255.249.199.99", "ana", "255.249.199.99"],
    ["ana@sftp--a.my-agency.example", "ana", "sftp--a.my-agency.example"],
    ["ana@1.2.3.4.example.org", "ana", "1.2.3.4.example.org"],
    [
      "ana.lee_2+drop-x@sftp-1.example.org",
      "ana.lee_2+drop-x",
      "sftp-1.example.org",
    ],
    [
      "agency.container.ana@agency.blob.example.net",
      "agency.container.ana",
      "agency.blob.example.net",
    ],
    ["jos\u00e9@sftp.example.org", "jos\u00e9", "sftp.example.org"],
  ])("splits %j into the username and server", (pasted, username, host) => {
    expect(readPastedSftpAddress(pasted)).toEqual({ username, host });
  });

  test("known limit: splits a password shaped like user@host", () => {
    expect(readPastedSftpAddress("P@ss.word")).toEqual({
      username: "P",
      host: "ss.word",
    });
  });

  test.each([
    "ana:hunter2@sftp.example.org",
    "ana%3Ahunter2@sftp.example.org",
    "ana/hunter2@sftp.example.org",
    "ana hunter2@sftp.example.org",
    "ana\thunter2@sftp.example.org",
    "ana,hunter2@sftp.example.org",
    "ana;hunter2@sftp.example.org",
    "ana|hunter2@sftp.example.org",
    "ana\\hunter2@sftp.example.org",
    "ana=hunter2@sftp.example.org",
    "ana\u200bhunter2@sftp.example.org",
    "ana@hunter2@sftp.example.org",
    "ana@sftp.example.org@hunter2",
    "ssh ana@sftp.example.org",
    "ana@sftp.example.org hunter2",
    "ana@sftp.example.org\nhunter2",
    "ana@sftp.example.org\u2028hunter2",
    "ana@sftp.example.org:hunter2",
    "ana@sftp.example.org:22",
    "ana@sftp.example.org/drop",
    "ana@sftp.example.org,hunter2",
    "ana@sftp.example.org?hunter2",
    "//ana@sftp.example.org",
    "mailto:ana@sftp.example.org",
    "ana@[2001:db8::1]",
    "ana@2001:db8::1",
    "P@ssw0rd",
    "P@ss.w0rd",
    "Summer@2024.Q1",
    "p@55.99-Blue",
    "a@1.2",
    "a@-.-",
    "a@999.1.1.1",
    "a@256.1.1.1",
    "a@1.1.1.256",
    "a@10.0.0.05",
    "a@10.0.0",
    "a@10.0.0.5.",
    "a@10.0.0.5.6",
    "ana@-sftp.example.org",
    "ana@sftp-.example.org",
    "ana@sftp..example.org",
    "ana@sftp.example.o",
    "ana@sftp.example.xn--p1ai",
    "ana@sftp",
    "ana@.example.org",
    "ana@sftp.example.org.",
    "@sftp.example.org",
    "ana@",
    "@",
  ])("refuses %j, which may hold a password or names no server", (pasted) => {
    expect(readPastedSftpAddress(pasted)).toBe("refused");
  });

  test("splits an sftp URL into the server, port, user and directory", () => {
    expect(
      readPastedSftpAddress("sftp://linkage@sftp.example.gov:2022/drop"),
    ).toEqual({
      host: "sftp.example.gov",
      username: "linkage",
      port: "2022",
      directory: "/drop",
    });
  });

  test("leaves a password in the address out of what the form is given", () => {
    expect(
      readPastedSftpAddress("sftp://linkage:hunter2@sftp.example.gov/drop"),
    ).toEqual({
      host: "sftp.example.gov",
      username: "linkage",
      directory: "/drop",
    });
  });

  test("decodes the directory, relative under /~/, as the CLI does", () => {
    expect(readPastedSftpAddress("sftp://host/my%20dir")).toMatchObject({
      directory: "/my dir",
    });
    expect(readPastedSftpAddress("sftp://host/~/in%25box")).toMatchObject({
      directory: "in%box",
    });
  });

  test("takes an IPv6 literal without its brackets", () => {
    expect(readPastedSftpAddress("sftp://[2001:db8::1]:22/x")).toMatchObject({
      host: "2001:db8::1",
      port: "22",
    });
  });

  test("leaves text with no sftp scheme and no login details to the input", () => {
    for (const pasted of [
      "https://example.gov",
      "sftp.example.gov",
      " sftp.example.gov\n",
    ])
      expect(readPastedSftpAddress(pasted), pasted).toBeUndefined();
  });
});

describe("sftpServerAddressError", () => {
  test("asks for a server", () => {
    expect(sftpServerAddressError(" ")).toBe("Enter the SFTP server address.");
  });

  test("takes a bare address alone", () => {
    expect(sftpServerAddressError(" sftp.example.org ")).toBeUndefined();
    expect(sftpServerAddressError("ana@sftp.example.org")).toBe(
      BARE_HOST_REQUIREMENT,
    );
  });
});

describe("sftpPortError", () => {
  test.each(["", " ", "22", " 2222 ", "65535"])("takes %j", (typed) => {
    expect(sftpPortError(typed)).toBeUndefined();
  });

  test.each(["1e1", "0x16", "22.0", "+22", "-22", "0", "65536", "ssh"])(
    "refuses %j",
    (typed) => {
      expect(sftpPortError(typed)).toBe(
        "Enter a port number between 1 and 65535.",
      );
    },
  );
});
