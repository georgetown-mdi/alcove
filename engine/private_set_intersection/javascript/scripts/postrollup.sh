#!/usr/bin/env bash
set -euo pipefail

# Copy necessary files to dist directory
node private_set_intersection/javascript/scripts/write-dist-package-json.mjs package.json private_set_intersection/javascript/dist/package.json
cp -rf private_set_intersection/javascript/README.md private_set_intersection/javascript/dist
cp -rf LICENSE private_set_intersection/javascript/dist
cp -rf CHANGES.md private_set_intersection/javascript/dist

# Change directory into dist and pack to get
# shorter deep import links.
cd private_set_intersection/javascript/dist

# Pack
npm pack
