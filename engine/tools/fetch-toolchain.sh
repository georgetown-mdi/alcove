#!/usr/bin/env bash
# Downloads one pinned build tool, checks it against its sha256, unpacks it and
# prints its folder. A tool already unpacked is not downloaded again.
#
#   tools/fetch-toolchain.sh emscripten   the WebAssembly compiler
#   tools/fetch-toolchain.sh zig          the C++ compiler of the Linux prebuilds
#
# They go under engine/.tools, or the folder ENGINE_TOOLS names.
# engine/DEPENDENCY_PINS.md says how each pin moves.
set -euo pipefail

ZIG=0.12.0
# Version 4.0.10. The release hash and sha256 values are that version's entry in
# bazel/revisions.bzl at commit 62a853cd3b3134398ce85cde8bb5cbb2ef0194cb of
# github.com/emscripten-core/emsdk, which tag 4.0.10 names.
EMSCRIPTEN=8103ffedfb0c42d231c6af6859a5a1a832260b43
emscripten_url=https://storage.googleapis.com/webassembly/emscripten-releases-builds

tool=${1:?usage: fetch-toolchain.sh emscripten|zig}
case "$tool $(uname -s) $(uname -m)" in
  "emscripten Linux x86_64")
    url=$emscripten_url/linux/$EMSCRIPTEN/wasm-binaries.tar.xz
    sha256=0183f887b56c3f8d4b45826cb49856a3324afb66236ad3c13944c0fd2550cbbc ;;
  "emscripten Linux aarch64")
    url=$emscripten_url/linux/$EMSCRIPTEN/wasm-binaries-arm64.tar.xz
    sha256=0679f459118d80163d0712b0abda00cbc97a90cddf1dcefa9efb1bf89f67baed ;;
  "emscripten Darwin arm64")
    url=$emscripten_url/mac/$EMSCRIPTEN/wasm-binaries-arm64.tar.xz
    sha256=c744ffe06ffed55cd8dae42862b7646f15550c7decd47a48d09a474af83732b0 ;;
  "zig Linux x86_64")
    url=https://ziglang.org/download/$ZIG/zig-linux-x86_64-$ZIG.tar.xz
    sha256=c7ae866b8a76a568e2d5cfd31fe89cdb629bdd161fdd5018b29a4a0a17045cad ;;
  "zig Linux aarch64")
    url=https://ziglang.org/download/$ZIG/zig-linux-aarch64-$ZIG.tar.xz
    sha256=754f1029484079b7e0ca3b913a0a2f2a6afd5a28990cb224fe8845e72f09de63 ;;
  *)
    echo "fetch-toolchain.sh: no pinned $tool for $(uname -s) $(uname -m)" >&2
    exit 1 ;;
esac

tools=${ENGINE_TOOLS:-$(cd "$(dirname "$0")/.." && pwd)/.tools}
# The pin is in the name, so a moved pin unpacks into a new folder.
dir=$tools/$tool-${sha256:0:12}
if [ ! -e "$dir/.complete" ]; then
  mkdir -p "$dir"
  archive=$tools/$tool-${sha256:0:12}.archive
  if [ ! -e "$archive" ]; then
    curl -fsSL --retry 3 -o "$archive.partial" "$url"
    mv "$archive.partial" "$archive"
  fi
  if command -v sha256sum >/dev/null; then sum=sha256sum; else sum="shasum -a 256"; fi
  if [ "$($sum < "$archive" | cut -d' ' -f1)" != "$sha256" ]; then
    echo "fetch-toolchain.sh: $archive, from $url, does not match the pinned sha256; delete it to download it again" >&2
    exit 1
  fi
  tar -xf "$archive" -C "$dir" --strip-components=1

  if [ "$tool" = emscripten ]; then
    # emcc reads this from its own folder; `node` is the one on PATH.
    printf "%s = '%s'\n" LLVM_ROOT "$dir/bin" BINARYEN_ROOT "$dir" NODE_JS node \
      > "$dir/emscripten/.emscripten"
  fi
  touch "$dir/.complete"
fi
echo "$dir"
