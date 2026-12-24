#!/bin/sh
# Inspects the password, mints the run token and names the volumes, for
# cmd_Setup-AlcoveFileDrop.cmd.
#
# This runs in a container rather than in cmd because cmd cannot inspect the
# string safely: expanding a variable holding "&", "|" or ">" into a command
# line makes cmd re-parse the password as syntax, and the batch aborts with
# "& was unexpected at this time" rather than reporting anything. Here the
# value arrives in the environment, which is never re-parsed.
set -u
: "${SMB_PASS:=}"

VERDICT=OK
case "$SMB_PASS" in
  "")   VERDICT=EMPTY ;;
  *,*)  VERDICT=COMMA ;;
  *\"*) VERDICT=QUOTE ;;
esac

WARN=
case "$SMB_PASS" in
  " "*) WARN=LEADSPACE ;;
esac

printf 'VERDICT=%s\n' "$VERDICT"
printf 'WARN=%s\n' "$WARN"
printf 'TOKEN=%s\n' "$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')"

# The names Get-ShareVolumeName in Setup-AlcoveFileDrop.ps1 makes, so that
# both scripts use one volume for one share: alcove-, up to 40 characters of
# the location, and the first 8 hex digits of its SHA-256. LOCATION1 and
# LOCATION2 are the folders; VOLUME_FROM_ALL is named from both.
node -e '
const { createHash } = require("node:crypto");
const nameFrom = (location) => {
  const key = location.toLowerCase();
  const readable = key
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "")
    .slice(-40)
    .replace(/^[-_.]+/, "");
  const digits = createHash("sha256").update(key).digest("hex").slice(0, 8);
  return ["alcove", readable, digits].filter(Boolean).join("-");
};
const first = process.env.LOCATION1 || "";
const second = process.env.LOCATION2 || "";
console.log(`VOLUME_FROM1=${nameFrom(first)}`);
console.log(`VOLUME_FROM2=${nameFrom(second)}`);
console.log(`VOLUME_FROM_ALL=${nameFrom(second ? `${first}\n${second}` : first)}`);
'
