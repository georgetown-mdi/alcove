#!/usr/bin/env bash
#
# Build-time gate for the Linux N-API prebuilds. Fails the build unless the
# freshly built .node was compiled with stack protection
# (-fstack-protector-strong, engine/CMakeLists.txt). A protected function calls
# __stack_chk_fail when its stack was overwritten, and glibc and musl both
# supply that name, so a protected addon has:
#
#   - __stack_chk_fail among its undefined dynamic names;
#   - a jump slot for it, which the linker makes for a call.
#
# One protected function is enough to pass: readelf reads an addon of any
# architecture, but cannot count the functions that make the call.
#
# Usage: check-stack-protector.sh <addon.node>

set -euo pipefail

f="${1:?usage: check-stack-protector.sh <addon.node>}"

echo "== stack-protector check: $f =="

# A file readelf cannot read must not be reported as built without the flag.
if ! readelf -h "$f" >/dev/null 2>&1; then
  echo "== FAIL: $f is not a readable ELF object =="; exit 1
fi

undef=$(readelf --dyn-syms --wide "$f" | awk '$7 == "UND" {print $8}' | sed 's/@.*//' || true)
calls=$(readelf -r --wide "$f" | awk '$3 ~ /_JUMP_SLOT$/ {print $5}' | sed 's/@.*//' || true)

if ! echo "$undef" | grep -qx '__stack_chk_fail'; then
  echo "== FAIL: does not name __stack_chk_fail -- built without -fstack-protector-strong =="; exit 1
fi
if ! echo "$calls" | grep -qx '__stack_chk_fail'; then
  echo "== FAIL: names __stack_chk_fail, but no function calls it =="; exit 1
fi
echo "== PASS: functions call __stack_chk_fail =="
