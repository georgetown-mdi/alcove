# OS-layer source availability

Each image this repository publishes redistributes its base distribution's
operating-system packages, some of which declare GPL-2.0, GPL-3.0, LGPL-2.1 or
LGPL-3.0 terms. This file states where the corresponding source for those
binaries is published, and how to retrieve it at the versions a published image
holds.

The packages themselves are listed beside this file, one row per installed
package with the version and, where the image's own package manager declares
one, its license string:
[`NOTICE-os-packages-default.tsv`](NOTICE-os-packages-default.tsv),
[`NOTICE-os-packages-fips.tsv`](NOTICE-os-packages-fips.tsv),
[`NOTICE-os-packages-fips-ubi9.tsv`](NOTICE-os-packages-fips-ubi9.tsv) and the SFTP relay
image's [`NOTICE-os-packages-sftp-relay.tsv`](NOTICE-os-packages-sftp-relay.tsv),
plus the relay
image's [`NOTICE-os-packages-relay.tsv`](NOTICE-os-packages-relay.tsv), which is
measured by hand rather than generated and carries no license column because
dpkg declares none (see its section below). [`NOTICE`](NOTICE)
covers this repository's npm tree and reaches no OS package. How the lists are
derived, and what they do and do not measure, is in
[`docs/spec/CONTAINER_IMAGES.md`](docs/spec/CONTAINER_IMAGES.md#the-os-layer-attribution-lists).

## Scope

It covers the four images this repository publishes, and the relay image it pins,
on the same terms:

- The default image, built from `Dockerfile` and published as
  `ghcr.io/georgetown-mdi/alcove:X.Y.Z` and the floating tags beside it.
- The FIPS variant, built from `Dockerfile.fips` and published as
  `ghcr.io/georgetown-mdi/alcove:X.Y.Z-fips` and the floating tags beside it.
- The FIPS image on UBI 9, built from `support/fips-base/Dockerfile` over the
  FIPS variant, on the base `support/fips-ubi9/Dockerfile` pins, and published
  as `ghcr.io/georgetown-mdi/alcove:X.Y.Z-fips-ubi9` and the floating tags
  beside it.
- The SFTP relay image, built from `packages/sftp-relay/Dockerfile` and
  published as `ghcr.io/georgetown-mdi/alcove-sftp-relay:X.Y.Z` and the
  floating tags beside it.
- The relay image, which `infra/relay/Dockerfile` pins as
  `docker.io/coturn/coturn:4.19.2` by digest. The Dockerfile adds no package,
  so the digest fixes the package set.

Coverage is not conditional on a tag: this statement holds for any image built
from any of those four Dockerfiles at the pins its list records, whether or not
a release has pushed that image.

It does not reach two things:

- The Node.js runtime and the npm bundled with it, in every image but the one on
  UBI 9, whose list names both. Neither arrives through a
  package manager -- the base the default and SFTP relay images share installs
  both, and the variant unpacks them from an upstream `nodejs.org` tarball -- so
  those images' lists hold no row for them and nothing below names where their
  source is published. What
  identifies each is the base digest and the tarball hash
  [`docs/spec/CONTAINER_IMAGES.md`](docs/spec/CONTAINER_IMAGES.md) records.
- This repository's own npm tree, its vendored components, and their upstreams.
  Those are [`NOTICE`](NOTICE)'s, and the per-dependency licenses are in the
  CycloneDX SBOM attached to each release.

## The binaries are unmodified distribution packages

Every package in the lists of the four published images arrives from its
distribution's own repositories, installed by that distribution's package manager:

- Default image: the pinned `node:26-alpine` base ships every package but the
  `samba-client` closure, which one `apk add --no-cache samba-client` installs.
- SFTP relay image: the same pinned `node:26-alpine` base ships every package,
  and its Dockerfile installs none.
- FIPS variant: the pinned Amazon Linux 2023 base ships the rest, and the
  `dnf install` transactions add `tar`, `gzip`, `xz`, `findutils`,
  `libatomic`, `samba-client` and `openssl`, followed by one `dnf swap` onto
  the certified OpenSSL FIPS provider package. Every transaction resolves
  against the release snapshot `AL2023_RELEASEVER` pins.
- FIPS image on UBI 9: the pinned base ships every package, and the build adds
  none. `scripts/fips-base-smoke.mjs` fails if the built image's packages are
  not the base's.

No Dockerfile of the four compiles, patches, relinks or rebuilds a package,
and none adds a package repository of its own.

**What would falsify that.** An instruction that builds a package from source
(`abuild`, `rpmbuild`, a `make install`), applies a patch to one, overwrites a
file a package owns, or installs from a repository outside the base
distribution's. A reader checking this claim reads the four Dockerfiles for
those, not this paragraph.

Each runtime stage does change the installed filesystem. The default, FIPS and
SFTP relay stages delete files they do not need. The default and FIPS stages
clear the setuid and setgid bits on the files
[`docs/spec/CONTAINER_IMAGES.md`](docs/spec/CONTAINER_IMAGES.md) enumerates, and
the stage on UBI 9 clears them on every file and deletes none.
Neither is a change to a package's compiled contents, so the corresponding
source for every binary an image ships is the distribution's own, unmodified.

## Where the source is published

### The default image and the SFTP relay image: Alpine

The base digest both pin resolves to Alpine 3.25.0, which the default image's
list's `alpine-release` row states.

- **Build recipes and Alpine's own patches**: the aports repository,
  `https://gitlab.alpinelinux.org/alpine/aports`, on the stable branch for that
  release (`3.25-stable`), under `main/<package>` or `community/<package>`. Each
  package directory holds an `APKBUILD` naming the upstream source, with any
  Alpine patch beside it.
- **Upstream sources**: the tarball each `APKBUILD` names, mirrored by Alpine at
  `https://distfiles.alpinelinux.org/distfiles/v<major.minor>/<tarball>`, for
  example `v3.25/` for Alpine 3.25. The bare `/distfiles/<tarball>` path answers
  404.
- **At a list row's version**: the version column is `pkgver-r<pkgrel>`. Find
  that pair in the history of the package's directory on the release branch. A
  row can be a subpackage of a larger recipe rather than a directory of its own,
  and the origin the image's own apk database records for that row
  (`/lib/apk/db/installed`) names the directory to read.
- **Expect the row to be behind the branch tip.** aports moves past a row while
  the digest-pinned base still ships the older version, so finding the row's
  `pkgver-r<pkgrel>` in the package directory's history on the release branch
  is the normal step, not a fallback. Measured for openssl one week after a
  bump: the branch had moved to 3.5.9 while the base held 3.5.8, and the
  superseded tarball was still on distfiles.

### The FIPS variant: Amazon Linux 2023

`Dockerfile.fips` pins the release snapshot every dnf transaction resolves
against (`AL2023_RELEASEVER`), and the base digest is that same release rather
than a compatible one.

- **Source packages**: Amazon Linux publishes a source RPM for each binary
  package in a release snapshot. A source RPM holds the upstream tarball, the
  distribution's patches and the spec file that builds it, which together are
  the corresponding source for the binary.
- **At a list row's version**: the version column is
  `epoch:version-release`, and rpm records the exact source package each
  installed binary package was built from:
  `rpm -q --qf '%{SOURCERPM}\n' <package>`, run in the image, names the file to
  retrieve.
- **Retrieval**: `dnf download` is a dnf-plugins-core command, and the pinned
  base does not ship that package. Install it first with
  `dnf install dnf-plugins-core`, using the same `--releasever`, then run
  `dnf download --source <package>` with `--releasever` set to the snapshot
  `AL2023_RELEASEVER` names and the source repository, `amazonlinux-source`,
  enabled (`--enablerepo=amazonlinux-source`). The source repository is
  disabled by default. Measured for glibc: the run retrieved
  `glibc-2.34-231.amzn2023.0.5.src.rpm`, whose name equals rpm's `SOURCERPM`
  for the installed package.

### The FIPS image on UBI 9

The base is Red Hat's `ubi9/nodejs-26-minimal` image, pinned by digest in
`support/fips-ubi9/Dockerfile`. Its license is
[`NOTICE-ubi-eula.txt`](NOTICE-ubi-eula.txt), which each published copy of the
image carries in `/app/`.

- **Source images**: Red Hat publishes the source of each UBI image as a source
  container image, under the base image's version tag with `-source` added:
  `registry.access.redhat.com/ubi9/nodejs-26-minimal:<version>-<release>-source`
  (<https://access.redhat.com/articles/4238681>).
- **Which one**: `<version>` and `<release>` are the `version` and `release`
  labels of the pinned base image. Alcove's image does not keep them. Read them
  from the base itself:
  `skopeo inspect docker://<the digest the FROM line names>`.
- **At a list row's version**: the version column is `epoch:version-release`,
  and `rpm -q --qf '%{SOURCERPM}\n' <package>`, run in the image, names the
  source package.
- The source image of the pinned base was not pulled.

Red Hat is a trademark of Red Hat, LLC, registered in the United States and
other countries.

### The relay image: Debian

The pinned `coturn/coturn:4.19.2` digest is Debian 13.7 (trixie).
[`NOTICE-os-packages-relay.tsv`](NOTICE-os-packages-relay.tsv) lists 126 dpkg
packages from 89 source packages, queried at `linux/arm64` on 2026-11-29; the
`amd64` set is unmeasured.

- **Source packages**: the `source` and `source_version` columns name the Debian
  source package each binary was built from.
- **Durable address**: snapshot.debian.org,
  `https://snapshot.debian.org/package/<source>/<url-encoded version>/`. All 89
  source versions answered 200 there. sources.debian.org keeps only the current
  suite versions: on 2026-11-29, 5 of the 89 answered 404 and 6 requests timed out, so it is not a stable address
  for a pinned image.
- **Fetching a row's source**: add a `deb-src` entry against
  `http://snapshot.debian.org/archive/debian/20261128T000000Z` (and the same
  date under `debian-security`, suite `trixie-security`), run `apt-get update`
  with `-o Acquire::Check-Valid-Until=false`, then
  `apt-get source --download-only <source>=<source_version>`. Measured for
  openssl 3.5.7-1~deb13u3 and bind9 1:9.20.30-1~deb13u1. A snapshot dated before the version first appeared
  does not find it.
- **The coturn binary** is not a dpkg package and has no row. Its source is the
  coturn release tag the `infra/relay/Dockerfile` comment names, `4.19.2`.
- **Licences**: Debian packages declare no single licence string, so the list
  has no licence column. Each package ships `/usr/share/doc/<package>/copyright`
  in the image (114 of the 126 in machine-readable DEP-5 form), and that file is
  where the licence text lives.

### The limits of the paths above

- Nothing in this repository dereferences any of these paths, and no check asserts
  that they stay reachable or that a distribution has not reorganized them.
  They are recorded from each image's own metadata and each distribution's
  published source arrangements.
- A retrieval that comes up empty at a row's exact version is a prompt to
  regenerate the lists rather than evidence that no source was published: the
  default image's package set floats within its digest-pinned base, so a
  committed row's version is as of that list's generation
  ([`docs/spec/CONTAINER_IMAGES.md`](docs/spec/CONTAINER_IMAGES.md#the-os-layer-attribution-lists)).

## Source for the OS-layer packages

The OS-layer binaries in these images are unmodified distribution packages. Their
corresponding source is published by each distribution at the places this file
names, and the retrieval steps above find it for a row's own version. This
project makes no separate written offer of source and publishes no per-release
source archive.
