import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  identifiersIn,
  isPublicIpv4,
  maskCommands,
} from "./tofu-log-masks.mjs";

describe("finding identifiers in OpenTofu output", () => {
  it("masks the account id inside an ARN and leaves the rest of it", () => {
    expect(
      identifiersIn(
        'role_arn = "arn:aws:iam::123456789012:role/alcove-relay-instance"',
      ),
    ).toEqual(["123456789012"]);
  });

  it.each([
    [
      "an instance",
      "aws_instance.relay: Refreshing state... [id=i-0e2d3c839a4736dc8]",
      "i-0e2d3c839a4736dc8",
    ],
    ["a VPC", 'vpc_id = "vpc-0a1b2c3d4e5f60718"', "vpc-0a1b2c3d4e5f60718"],
    [
      "a VPC CIDR association",
      'ipv6_association_id = "vpc-cidr-assoc-0123456789abcdef0"',
      "vpc-cidr-assoc-0123456789abcdef0",
    ],
    [
      "a subnet CIDR association",
      'ipv6_cidr_block_association_id = "subnet-cidr-assoc-0123456789abcdef0"',
      "subnet-cidr-assoc-0123456789abcdef0",
    ],
    [
      "a network interface attachment",
      'attachment_id = "eni-attach-0123456789abcdef0"',
      "eni-attach-0123456789abcdef0",
    ],
    ["a security group", 'id = "sg-0123abcd"', "sg-0123abcd"],
    [
      "an Elastic IP allocation",
      'allocation_id = "eipalloc-0abc1234def567890"',
      "eipalloc-0abc1234def567890",
    ],
    [
      "an IAM unique id",
      'unique_id = "AROAEXAMPLEEXAMPLE1234"',
      "AROAEXAMPLEEXAMPLE1234",
    ],
    [
      "a Cloudflare id",
      'zone_id = "0123456789abcdef0123456789abcdef"',
      "0123456789abcdef0123456789abcdef",
    ],
    [
      "a Cloudflare Pages deployment id",
      '~ id = "01234567-89ab-4cde-8f01-23456789abcd" -> (known after apply)',
      "01234567-89ab-4cde-8f01-23456789abcd",
    ],
    ["an email address", 'endpoint = "owner@example.org"', "owner@example.org"],
    [
      "an EC2 host name",
      'public_dns = "ec2-203-0-113-5.us-west-2.compute.amazonaws.com"',
      "ec2-203-0-113-5",
    ],
    [
      "an IPv6 prefix",
      'ipv6_cidr_block = "2600:1f14:abc:de00::/56"',
      "2600:1f14:abc:de00::/56",
    ],
    [
      "a global IPv6 address",
      'ipv6_address = "2600:1f14:abc:de00:8a2f:4b1c:9d3e:7f60"',
      "2600:1f14:abc:de00:8a2f:4b1c:9d3e:7f60",
    ],
  ])("masks %s", (_label, line, identifier) => {
    expect(identifiersIn(line)).toContain(identifier);
  });

  it("masks a public address, alone or in a CIDR", () => {
    expect(
      identifiersIn('content = "203.0.113.5"\ncidr = "198.51.100.7/32"'),
    ).toEqual(["203.0.113.5", "198.51.100.7"]);
  });

  it("leaves private, wildcard and reserved addresses readable", () => {
    expect(
      identifiersIn(
        'cidr_blocks = ["0.0.0.0/0", "10.0.0.0/16", "172.16.4.0/24", "192.168.1.1", "169.254.169.254", "127.0.0.1", "100.64.0.1"]\nipv6 = "::/0"',
      ),
    ).toEqual([]);
  });

  it("leaves names, versions, ports, timestamps and provider hashes readable", () => {
    expect(
      identifiersIn(
        [
          "- Installing hashicorp/aws v6.28.0...",
          '"zh:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"',
          "from_port = 49152",
          "Apply complete at 2026-12-14T10:11:12Z",
          'name = "alcove-relay-busy-refusals"',
          'instance_type = "t4g.small"',
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it.each([["256.1.1.1"], ["10.1.2.3"], ["0.1.2.3"], ["224.0.0.1"]])(
    "does not count %s as a public address",
    (address) => {
      expect(isPublicIpv4(address)).toBe(false);
    },
  );

  it("writes one mask command per distinct identifier across every file", () => {
    expect(
      maskCommands([
        "id=i-0123456789abcdef0",
        "again i-0123456789abcdef0 203.0.113.9",
      ]),
    ).toEqual(["::add-mask::i-0123456789abcdef0", "::add-mask::203.0.113.9"]);
  });
});

describe("the command line", () => {
  it("prints the masks when run through a symlink to the script", () => {
    const dir = mkdtempSync(join(tmpdir(), "tofu-log-masks-"));
    try {
      const link = join(dir, "masks.mjs");
      symlinkSync(
        fileURLToPath(new URL("./tofu-log-masks.mjs", import.meta.url)),
        link,
      );
      const output = join(dir, "plan.log");
      writeFileSync(output, "id=i-0123456789abcdef0\n");
      const run = spawnSync(process.execPath, [link, output], {
        encoding: "utf8",
      });
      expect(run.status).toBe(0);
      expect(run.stdout).toContain("::add-mask::i-0123456789abcdef0");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
