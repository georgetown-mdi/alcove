#!/usr/bin/env node
// Prints a GitHub Actions `::add-mask::` command for every identifier in the
// OpenTofu output files it is given, so that tofu_root.yaml can print the
// output to a public log and job summary with those values replaced by `***`.
//
//   node scripts/tofu-log-masks.mjs <output file>...
//
// What it masks, by shape (IDENTIFIER_PATTERNS): a 12-digit AWS account id,
// an AWS resource id (`i-...`, `vpc-...`, `sg-...` and the rest of
// AWS_ID_PREFIXES), an IAM unique id, a public IPv4 address and the EC2
// host name built from it, a global IPv6 address or prefix, a 32-character
// hex Cloudflare id, a UUID (the id of a Pages deployment and its project), and
// an email address.
//
// What it cannot see: a value of any other shape, such as a resource name, a
// tag, a private or wildcard CIDR, or a port. Those stay readable, which is
// what a reviewer of a plan needs; anything sensitive in another shape is not
// masked.

import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The prefixes of the AWS resource ids masked, each followed by hex. */
export const AWS_ID_PREFIXES = [
  "acl",
  "aclassoc",
  "ami",
  "dopt",
  "eigw",
  "eipalloc",
  "eipassoc",
  "eni",
  "eni-attach",
  "i",
  "igw",
  "lt",
  "nat",
  "pl",
  "r",
  "rtb",
  "rtbassoc",
  "sg",
  "sgr",
  "snap",
  "subnet",
  "subnet-cidr-assoc",
  "vol",
  "vpc",
  "vpc-cidr-assoc",
  "vpce",
];

const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;

/** Every pattern masked as matched, the IPv4 addresses aside. */
export const IDENTIFIER_PATTERNS = [
  /(?<![\d.])\d{12}(?![\d.])/g,
  new RegExp(`\\b(?:${AWS_ID_PREFIXES.join("|")})-[0-9a-f]{8,17}\\b`, "g"),
  /\b(?:AROA|AIDA|AIPA|ANPA|ANVA|ASCA|AKIA|ASIA)[A-Z0-9]{12,}\b/g,
  /\bec2-\d{1,3}(?:-\d{1,3}){3}\b/g,
  /\b[23][0-9a-f]{3}(?::[0-9a-f]{0,4}){2,7}(?:\/\d{1,3})?/g,
  /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/g,
  /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
];

/**
 * Whether a dotted quad is a public unicast address: not private, loopback,
 * link-local, shared, multicast, reserved, or the unspecified address, and no
 * octet over 255.
 */
export function isPublicIpv4(address) {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => octet > 255)) {
    return false;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  return true;
}

/** The distinct identifiers in `text`: addresses first, then by pattern. */
export function identifiersIn(text) {
  const found = new Set();
  for (const [address] of text.matchAll(IPV4)) {
    if (isPublicIpv4(address)) found.add(address);
  }
  for (const pattern of IDENTIFIER_PATTERNS) {
    for (const [match] of text.matchAll(pattern)) found.add(match);
  }
  return [...found];
}

/** The `::add-mask::` commands for every identifier in `texts`, one per line. */
export function maskCommands(texts) {
  const identifiers = new Set(texts.flatMap((text) => identifiersIn(text)));
  return [...identifiers].map((identifier) => `::add-mask::${identifier}`);
}

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error("Usage: node scripts/tofu-log-masks.mjs <output file>...");
    process.exit(2);
  }
  const texts = files.map((file) => readFileSync(resolve(file), "utf8"));
  for (const command of maskCommands(texts)) console.log(command);
}
