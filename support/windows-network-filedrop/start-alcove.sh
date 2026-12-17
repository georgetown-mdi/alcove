#!/usr/bin/env bash
#
# start-alcove.sh -- open the Alcove console in your browser, on macOS or
# Linux. It picks the folders, checks them with the container's own doctor, then
# starts the console and opens it. With --exchange it runs the exchange once
# over the same folders instead, which is the line a scheduler runs.
#
# It is plaintext on purpose, so that whoever has to approve it can read all of
# it: it downloads nothing but the container image it names, keeps nothing
# between runs, and never updates itself. That image is pinned by digest,
# stamped in by the release that published this file. A new version arrives the
# way everything else in your organisation does -- somebody hands you a new copy.
#
# The image is downloaded from Docker Hub (docker.io/gumdi/alcove) and, only if
# that download fails, the same digest from the GitHub Container Registry
# (ghcr.io/georgetown-mdi/alcove). Set ALCOVE_IMAGE_REGISTRY to docker.io or
# ghcr.io to keep it to that one registry.
#
# Sourcing this file defines its functions and runs nothing; executing it runs
# the launcher. That is what lets the repository's test suite drive the pieces
# below one at a time.
#
# Windows is not this script's job. Use Start-Alcove.ps1 there: a Windows path
# can name a mapped drive, a UNC share or a DFS namespace, none of which Docker
# can bind-mount, and resolving those is most of what that script does.

set -u

# --- Release stamp ---------------------------------------------------------
# The release workflow rewrites the digest line below, whole, to the digest it
# signed with cosign. A copy that still carries the placeholder did not come
# from a release and refuses to run: an unpinned launcher would run whatever is
# behind a floating tag today, which is the one thing an operator reading this
# file cannot check for themselves. Both registries hold that digest, signed.
ALCOVE_DOCKERHUB_REPOSITORY='docker.io/gumdi/alcove'
ALCOVE_GHCR_REPOSITORY='ghcr.io/georgetown-mdi/alcove'
ALCOVE_IMAGE_DIGEST='@@ALCOVE_IMAGE_DIGEST@@'

# The repository the image was found in, which every container below runs from.
ALCOVE_IMAGE_REPOSITORY="$ALCOVE_DOCKERHUB_REPOSITORY"
ALCOVE_REPOSITORY_CANDIDATES=()

ALCOVE_RELEASES_URL='https://github.com/georgetown-mdi/alcove/releases'
ALCOVE_TROUBLESHOOTING_URL='https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/troubleshooting.md'

ALCOVE_DEFAULT_PORT='3000'
# How long to wait for the console to answer before saying so. A first run also
# fetches the image, which is why this is minutes rather than seconds.
ALCOVE_CONSOLE_WAIT_SECONDS='600'

ALCOVE_ENGINE=''
ALCOVE_CONTAINER_IDENTITY=''
ALCOVE_PORT="$ALCOVE_DEFAULT_PORT"
ALCOVE_OPEN_BROWSER='yes'
ALCOVE_HELP_ONLY='no'
ALCOVE_DATA_ROOT=''
ALCOVE_INPUT_DIR=''
ALCOVE_RENDEZVOUS_DIR=''
# Each folder with its symlinks followed, for comparing one folder with another;
# the three above keep the folder as it was given.
ALCOVE_DATA_ROOT_REAL=''
ALCOVE_INPUT_DIR_REAL=''
ALCOVE_RENDEZVOUS_DIR_REAL=''
ALCOVE_CONTAINER_NAME=''
ALCOVE_CONSOLE_PID=''
ALCOVE_ANSWER=''
ALCOVE_DIRECTORY=''
ALCOVE_CONSOLE_ARGUMENTS=()
ALCOVE_MOUNT_ARGUMENTS=()
# Run mode: --exchange names the input file, and the launcher runs
# `alcove exchange` once over the working folder instead of starting the
# console.
ALCOVE_RUN_MODE='no'
ALCOVE_EXCHANGE_INPUT=''
ALCOVE_EXCHANGE_ARGUMENTS=()

# ===========================================================================
# Output
# ===========================================================================

alcove_say() { printf '%s\n' "$*"; }
alcove_head() {
  printf '\n%s\n' '======================================================================'
  printf '%s\n' "$*"
  printf '%s\n' '======================================================================'
}
alcove_good() { printf '  OK    %s\n' "$*"; }
alcove_bad() { printf '  FAIL  %s\n' "$*"; }
alcove_warn() { printf '  WARN  %s\n' "$*"; }
alcove_note() { printf '        %s\n' "$*"; }

# Text the container supplied, shown as the container wrote it. Control bytes
# are dropped rather than displayed: this is classified prose the image owns,
# but it passes through a terminal that reads an escape sequence as a command
# and nothing downstream re-checks it. Tab and newline survive.
alcove_say_from_container() {
  printf '%s\n' "$1" | LC_ALL=C tr -d '\000-\010\013-\037\177'
}

# Prompt, and read one line into ALCOVE_ANSWER. A closed input -- a run with
# nothing on stdin -- answers nothing and fails, so a caller stops rather than
# spinning on a prompt nobody will ever answer.
alcove_ask() {
  printf '%s' "$1"
  if ! IFS= read -r ALCOVE_ANSWER; then
    ALCOVE_ANSWER=''
    printf '\n'
    return 1
  fi
  return 0
}

# $1 prompt, $2 default ('yes' or 'no'). Anything unrecognised takes the
# default. A closed input answers no whatever the default: a caller that
# re-asks on its default would otherwise spin on a prompt nobody will answer.
alcove_confirm() {
  local prompt="$1" fallback="$2"
  if ! alcove_ask "$prompt"; then
    return 1
  fi
  case "$ALCOVE_ANSWER" in
    [Yy] | [Yy][Ee][Ss]) return 0 ;;
    [Nn] | [Nn][Oo]) return 1 ;;
    *) [ "$fallback" = 'yes' ] ;;
  esac
}

# ===========================================================================
# The image reference
# ===========================================================================

# Fully qualified, registry included: podman requires the prefix and docker
# accepts it, so one reference serves both.
alcove_image() { printf '%s@%s' "$ALCOVE_IMAGE_REPOSITORY" "$ALCOVE_IMAGE_DIGEST"; }

# A stamped digest, established positively rather than by looking for the
# placeholder: a half-applied stamp is then refused on the same branch as an
# unstamped one, and the placeholder token appears in this file exactly once,
# where the release step expects it.
alcove_stamp_is_release() {
  local hex=''
  case "$ALCOVE_IMAGE_DIGEST" in
    sha256:*) hex=${ALCOVE_IMAGE_DIGEST#sha256:} ;;
    *) return 1 ;;
  esac
  [ "${#hex}" -eq 64 ] || return 1
  case "$hex" in
    *[!0-9a-f]*) return 1 ;;
  esac
  return 0
}

alcove_require_release_stamp() {
  if alcove_stamp_is_release; then
    alcove_good "Image pinned to digest $ALCOVE_IMAGE_DIGEST"
    return 0
  fi
  alcove_bad 'This copy of the launcher did not come from a release.'
  alcove_note 'It carries no image digest, so there is nothing here to say which'
  alcove_note 'Alcove it would run. Rather than run whatever is behind a'
  alcove_note 'floating tag today, it stops.'
  alcove_say ''
  alcove_note 'A release copy has the digest filled in. Download one from:'
  alcove_note "    $ALCOVE_RELEASES_URL"
  alcove_note 'or ask whoever in your organisation distributes Alcove for the'
  alcove_note 'copy they approved.'
  return 1
}

# The registry a repository is on, as the console's JOB_IMAGE_REGISTRY names it.
alcove_registry_of() { printf '%s' "${1%%/*}"; }

alcove_registry_label() {
  case "$1" in
    docker.io) printf 'Docker Hub' ;;
    *) printf '%s' "$1" ;;
  esac
}

# Sets ALCOVE_REPOSITORY_CANDIDATES to the repositories to try, in order, from
# ALCOVE_IMAGE_REGISTRY: unset, Docker Hub and then ghcr.io; set, that one alone,
# so an organisation that approved one registry is kept to it.
alcove_resolve_registry_choice() {
  case "${ALCOVE_IMAGE_REGISTRY:-}" in
    '') ALCOVE_REPOSITORY_CANDIDATES=("$ALCOVE_DOCKERHUB_REPOSITORY" "$ALCOVE_GHCR_REPOSITORY") ;;
    docker.io) ALCOVE_REPOSITORY_CANDIDATES=("$ALCOVE_DOCKERHUB_REPOSITORY") ;;
    ghcr.io) ALCOVE_REPOSITORY_CANDIDATES=("$ALCOVE_GHCR_REPOSITORY") ;;
    *)
      # Each control byte shown as `?`, so the refused value cannot send the
      # terminal an escape sequence.
      local shown_choice
      shown_choice=$(printf '%s' "$ALCOVE_IMAGE_REGISTRY" | LC_ALL=C tr '\000-\037\177' '[?*]')
      alcove_bad "ALCOVE_IMAGE_REGISTRY is set to '$shown_choice', which is not a registry this launcher downloads from."
      alcove_note 'Set it to docker.io or ghcr.io to use that registry alone, or'
      alcove_note 'unset it to try Docker Hub first and ghcr.io if that fails.'
      return 1
      ;;
  esac
  ALCOVE_IMAGE_REPOSITORY="${ALCOVE_REPOSITORY_CANDIDATES[0]}"
  return 0
}

# Each line of a download's output, shown on stderr as it arrives, with control
# bytes dropped since a registry wrote some of it, and kept on stdout for the
# caller to read.
alcove_show_and_keep() {
  local line=''
  while IFS= read -r line || [ -n "$line" ]; do
    alcove_say_from_container "$line" >&2
    printf '%s\n' "$line"
  done
}

# Whether a failed download's output says the registry sent something other than
# the digest asked for. Best effort: the phrases have not been seen from a real
# engine refusing a mismatched image, and wording they miss is treated as an
# ordinary failed download -- whose fallback still runs only the pinned digest.
alcove_pull_was_mismatch() {
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
    *'did not match'* | *'digest mismatch'* | *'verification failed'* | *'unexpected commit digest'*)
      return 0
      ;;
  esac
  return 1
}

# Find the pinned image in a repository ALCOVE_REPOSITORY_CANDIDATES names, and
# set ALCOVE_IMAGE_REPOSITORY to it. One already on this machine is used without
# a download. Otherwise each is downloaded in turn, and the next is tried only on
# a failed download -- never on a mismatch, which is reported instead. The
# engine's own output is shown as it runs.
alcove_fetch_image() {
  local repository='' reference='' output='' status=0 index=0 next=''
  local count=${#ALCOVE_REPOSITORY_CANDIDATES[@]}

  for repository in "${ALCOVE_REPOSITORY_CANDIDATES[@]}"; do
    reference="$repository@$ALCOVE_IMAGE_DIGEST"
    if "$ALCOVE_ENGINE" image inspect "$reference" >/dev/null 2>&1; then
      ALCOVE_IMAGE_REPOSITORY="$repository"
      alcove_good "Using $reference, already on this machine."
      return 0
    fi
  done

  while [ "$index" -lt "$count" ]; do
    repository="${ALCOVE_REPOSITORY_CANDIDATES[$index]}"
    reference="$repository@$ALCOVE_IMAGE_DIGEST"
    alcove_say "Downloading $reference..."
    output=$("$ALCOVE_ENGINE" pull "$reference" 2>&1 | alcove_show_and_keep; exit "${PIPESTATUS[0]}")
    status=$?
    if [ "$status" -eq 0 ]; then
      ALCOVE_IMAGE_REPOSITORY="$repository"
      alcove_good "Downloaded $reference"
      return 0
    fi
    if alcove_pull_was_mismatch "$output"; then
      alcove_bad "$(alcove_registry_label "$(alcove_registry_of "$repository")") sent an image that does not match the pinned digest."
      alcove_note 'Nothing was run, and no other registry was tried: the image'
      alcove_note 'that arrived is not the one this launcher names. Send the'
      alcove_note 'message above to whoever in your organisation distributes'
      alcove_note "Alcove. See $ALCOVE_TROUBLESHOOTING_URL"
      return 1
    fi
    index=$((index + 1))
    if [ "$index" -lt "$count" ]; then
      next="${ALCOVE_REPOSITORY_CANDIDATES[$index]}"
      alcove_warn "Could not download from $(alcove_registry_label "$(alcove_registry_of "$repository")"); downloading the same image from $(alcove_registry_of "$next") instead."
    fi
  done

  alcove_bad 'The Alcove image could not be downloaded.'
  if [ "$count" -gt 1 ]; then
    alcove_note 'Both Docker Hub and ghcr.io were tried.'
  else
    alcove_note "ALCOVE_IMAGE_REGISTRY is set to $(alcove_registry_of "${ALCOVE_REPOSITORY_CANDIDATES[0]}"), so no other registry was tried."
  fi
  alcove_note "The engine's messages above say why. A proxy that refuses or"
  alcove_note 'intercepts the download is the usual cause. See'
  alcove_note "    $ALCOVE_TROUBLESHOOTING_URL"
  return 1
}

# ===========================================================================
# Container engine
# ===========================================================================

# An engine counts only when it answers: a name on PATH that cannot reach a
# daemon is the ordinary "Docker Desktop is not started yet" case, and must not
# be chosen over one that works.
alcove_engine_answers() {
  command -v "$1" >/dev/null 2>&1 || return 1
  "$1" version >/dev/null 2>&1
}

alcove_select_engine() {
  local candidate=''
  for candidate in docker podman; do
    if alcove_engine_answers "$candidate"; then
      ALCOVE_ENGINE="$candidate"
      alcove_good "Using $candidate."
      return 0
    fi
  done
  ALCOVE_ENGINE=''
  alcove_bad 'Neither docker nor podman answered on this machine.'
  alcove_note 'Install Docker Desktop (or podman) and start it, then run this'
  alcove_note 'again. If one is installed and running, your account may not be'
  alcove_note 'allowed to use it -- on Linux that is the docker group.'
  return 1
}

# ===========================================================================
# The account the container runs as
# ===========================================================================

# Where the console puts an SFTP credential the operator pastes into it. The
# image's own default lives under /run, a directory only the image's own account
# may create in, so a container running as anyone else needs to be told somewhere
# it can. This path is inside the container and goes away with it, and it is
# deliberately none of the mounted folders: a scratch directory that resolved
# inside one would put the secret where the partner's sync or the operator's
# results already are, and the console refuses to start on that.
ALCOVE_CREDENTIAL_SCRATCH_DIR='/tmp/alcove-sftp-credentials'

# Whether a digits-only value is zero, however it is written: `00` is zero as
# surely as `0` is, and an engine reads either as root. A `[ -eq ]` compare says
# the same until the value is too long for the shell's integers -- which the
# environment this reads from can supply, and a length guard there would have to
# let a long run of zeros through.
alcove_number_is_zero() {
  case "$1" in *[!0]*) return 1 ;; esac
  return 0
}

# The operator's own uid:gid where the engine carries host ownership into the
# container, and nothing where it does not.
#
# On Linux a bind mount keeps its host directory's ownership, so a container
# running as the image's own fixed account can write only what that account's
# number owns. An agency workstation numbers its accounts from a directory
# service, so that number is rarely the operator's -- and asking them to hand
# their own folders to it is the wrong way round. Running the container as the
# operator makes ownership a question that does not arise.
#
# macOS is left as it stands: its engines run the container in a virtual machine
# and present a bind mount to whichever account the container runs as, so there
# is no ownership to match and nothing here to gain.
#
# Prints nothing when there is no identity to pass, which is also what a host
# whose `id` does not answer gets: a value that could not be read must not become
# an argument.
#
# Root is never that identity. A run under sudo is the ordinary way to arrive
# here -- it is what a missing docker group gets worked around with, which this
# script's own message points at -- and handing the container 0:0 would run it
# with privileges the image's posture says neither role has, and leave every
# folder it wrote owned by root. sudo names the account it came from, so that is
# the one to run as; with no such account named there is nothing here to pass,
# and the image's own unprivileged account runs the container. Each number is
# held to that on its own: a container given group 0 leaves what it writes to the
# root group whichever account it ran as.
alcove_container_identity() {
  local uid='' gid=''
  [ "$(uname -s 2>/dev/null)" = 'Linux' ] || return 0
  uid=$(id -u 2>/dev/null) || return 0
  gid=$(id -g 2>/dev/null) || return 0
  if [ "$uid" = '0' ]; then
    uid="${SUDO_UID:-}"
    gid="${SUDO_GID:-}"
  fi
  case "$uid" in '' | *[!0-9]*) return 0 ;; esac
  case "$gid" in '' | *[!0-9]*) return 0 ;; esac
  if alcove_number_is_zero "$uid" || alcove_number_is_zero "$gid"; then
    return 0
  fi
  printf '%s:%s' "$uid" "$gid"
}

# Sets ALCOVE_CONTAINER_IDENTITY, empty when the container is left to run as the
# image's own account. Every container this launcher starts runs under it, the
# checks included: a battery run as a different account answers about that
# account rather than about the one the console will be.
alcove_resolve_container_identity() {
  ALCOVE_CONTAINER_IDENTITY="$(alcove_container_identity)"
  return 0
}

# ===========================================================================
# The doctor
# ===========================================================================

# After an engine refusal to start a container: one paragraph for each folder
# the operator gave that is, or sits under, a symbolic link, since the mounts
# name the link and an engine can reach the folder it leads to only where that
# folder is one it shares. The engine's own message has already been printed and
# says nothing about this. Nothing is printed when no folder is linked.
alcove_linked_folder_hint() {
  local label='' given='' real='' index=0
  local -a labels=('working folder' 'input folder' 'rendezvous folder')
  local -a givens=("$ALCOVE_DATA_ROOT" "$ALCOVE_INPUT_DIR" "$ALCOVE_RENDEZVOUS_DIR")
  local -a reals=("$ALCOVE_DATA_ROOT_REAL" "$ALCOVE_INPUT_DIR_REAL" "$ALCOVE_RENDEZVOUS_DIR_REAL")

  for index in 0 1 2; do
    label="${labels[$index]}"
    given="${givens[$index]}"
    real="${reals[$index]}"
    [ -n "$given" ] && [ -n "$real" ] && [ "$given" != "$real" ] || continue
    alcove_say ''
    alcove_note "The $label is given as $given,"
    alcove_note "a link to $real."
    alcove_note 'If the engine cannot reach the folder the link leads to, share that'
    alcove_note 'folder with it (Docker Desktop: Settings, Resources, File sharing;'
    alcove_note 'a Podman machine: the folders the machine mounts), or start this'
    alcove_note "launcher with $real as the folder."
  done
  return 0
}

# What to read after the doctor's own lines, by the exit code it ended with. Its
# lines say what was found and what to do, and its last line says whether the
# checks passed, so 0, 78 and 69 add only a pointer; the other codes are ones
# its lines do not explain.
alcove_doctor_outcome() {
  local status="$1"
  [ "$status" -eq 0 ] && return 0
  alcove_say ''
  if [ "$status" -ge 125 ]; then
    alcove_bad "The container could not be started (exit $status)."
    alcove_note 'Nothing about your folder was tested. The message the engine'
    alcove_note 'printed above is the one to read.'
    alcove_linked_folder_hint
    return 0
  fi
  case "$status" in
    78) alcove_note "The troubleshooting page explains each of these: $ALCOVE_TROUBLESHOOTING_URL" ;;
    69) alcove_note 'Follow the ACTION line above, then run this script again.' ;;
    64)
      alcove_bad 'The checks refused a value they were given, so nothing was tested.'
      alcove_note 'The message above names it.'
      ;;
    *)
      alcove_bad "The checks ended with exit $status, which this launcher does not know."
      alcove_note 'Nothing was established about your folder. Use the launcher'
      alcove_note 'published with the image it runs.'
      ;;
  esac
  return 0
}

# Run the doctor's mount checks over one folder, as the account the console will
# run as, and return their exit code. $2 is an option for the bind mount: `ro`
# for a folder the console only reads, empty otherwise.
alcove_run_doctor_mount() {
  local directory="$1" mount_option="${2:-}"
  local source="$directory:/rz"
  local -a arguments

  alcove_resolve_container_identity
  [ -z "$mount_option" ] || source="$source:$mount_option"
  arguments=(run --rm)
  if [ -n "$ALCOVE_CONTAINER_IDENTITY" ]; then
    arguments+=(--user "$ALCOVE_CONTAINER_IDENTITY")
  fi
  arguments+=(--volume "$source" "$(alcove_image)" doctor mount /rz)
  "$ALCOVE_ENGINE" "${arguments[@]}"
}

# The mount checks are the ones that apply here. `doctor probe` asks an SMB
# server directly, over credentials this launcher never collects; on macOS and
# Linux a folder is bind-mounted as the host already sees it, so the kernel's
# view is the only view there is. That is what `doctor mount` checks -- the
# write, the exclusive create and the rename onto an existing file that
# Alcove's rendezvous is built on. Their lines go straight to the terminal.
alcove_doctor_loop() {
  local label="$1" directory="$2" status=0

  while :; do
    alcove_say "Checking the $label ($directory) with the container's own checks..."
    alcove_run_doctor_mount "$directory"
    status=$?
    alcove_doctor_outcome "$status"
    [ "$status" -eq 0 ] && return 0
    [ "$status" -eq 78 ] || return 1
    alcove_say ''
    # A run with --exchange is the one a scheduler starts, where a prompt
    # would wait for an answer nobody gives.
    if [ "$ALCOVE_RUN_MODE" = 'yes' ]; then
      alcove_note 'Stopping without running the exchange.'
      return 1
    fi
    if ! alcove_confirm 'Run the checks again? [Y/n] ' yes; then
      alcove_say ''
      alcove_note 'Stopping without starting the console.'
      return 1
    fi
  done
}

# The input folder is read in place and nothing is written back to it, so the
# console mounts it read-only and a read-only folder has to pass. The mount
# checks run over it mounted the same way: a folder they cannot read ends them
# with 69, before any write, so 78 -- the writes the read-only mount refuses --
# means it was read. apps/cli/test/unit/doctor/doctorMount.test.ts holds the
# doctor to that order. Their lines are shown only when the folder fails, since
# on a pass they are about writes this folder is not asked for.
alcove_check_input_directory() {
  local label="$1" directory="$2" output='' status=0

  alcove_say "Checking that the console can read the $label ($directory)..."
  output=$(alcove_run_doctor_mount "$directory" ro 2>&1)
  status=$?
  if [ "$status" -eq 0 ] || [ "$status" -eq 78 ]; then
    alcove_good 'The console can read this folder, which is all it needs.'
    return 0
  fi
  alcove_say_from_container "$output"
  alcove_doctor_outcome "$status"
  return 1
}

# Every folder the console is given, checked in turn rather than the shared one
# alone: a folder the console cannot use is a reason not to start at all, and
# left to it the same fault arrives as an EACCES in the middle of an exchange,
# after the browser has opened. A layout that gives one folder for everything
# checks it once.
#
# The working folder takes the key file and the results, and the rendezvous
# folder takes the messages both sides write, so those two are checked for the
# writes Alcove makes. The input folder is checked for the read alone.
alcove_check_console_directories() {
  alcove_doctor_loop 'working folder' "$ALCOVE_DATA_ROOT" || return 1
  if [ -n "$ALCOVE_INPUT_DIR" ] &&
    [ "$ALCOVE_INPUT_DIR_REAL" != "$ALCOVE_DATA_ROOT_REAL" ]; then
    alcove_say ''
    # One folder given as both input and rendezvous is the rendezvous folder as
    # well, and that one is written: the stricter check is the one that applies.
    if [ "$ALCOVE_INPUT_DIR_REAL" = "$ALCOVE_RENDEZVOUS_DIR_REAL" ]; then
      alcove_doctor_loop 'input and rendezvous folder' "$ALCOVE_INPUT_DIR" || return 1
    else
      alcove_check_input_directory 'input folder' "$ALCOVE_INPUT_DIR" || return 1
    fi
  fi
  if [ -n "$ALCOVE_RENDEZVOUS_DIR" ] &&
    [ "$ALCOVE_RENDEZVOUS_DIR_REAL" != "$ALCOVE_DATA_ROOT_REAL" ] &&
    [ "$ALCOVE_RENDEZVOUS_DIR_REAL" != "$ALCOVE_INPUT_DIR_REAL" ]; then
    alcove_say ''
    alcove_doctor_loop 'rendezvous folder' "$ALCOVE_RENDEZVOUS_DIR" || return 1
  fi
  return 0
}

# ===========================================================================
# Folders
# ===========================================================================

# A folder the host can see is bind-mounted as it stands. There is deliberately
# no resolution machinery here: on macOS and Linux the engine's view of a path
# is the host's, so a folder your shell can list is a folder the container can.
# What that cannot reach is a share the host has not mounted -- so say which
# kind of folder this is, rather than model what the engine would make of it.
alcove_report_mount_kind() {
  local directory="$1" source=''

  command -v df >/dev/null 2>&1 || return 0
  source=$(df -P "$directory" 2>/dev/null | awk 'NR == 2 { print $1 }')
  [ -n "$source" ] || return 0

  case "$source" in
    //* | *:/*)
      alcove_warn "$directory is on a network mount ($source)."
      alcove_note 'It is mounted here as it stands, which works as long as this'
      alcove_note 'machine keeps it mounted. This launcher does no share'
      alcove_note 'resolution: if the checks below cannot see the folder, mount'
      alcove_note 'the share on this machine first and point this at the mount.'
      ;;
  esac
  return 0
}

# Sets ALCOVE_DIRECTORY to an existing directory, or fails.
alcove_read_directory() {
  local prompt="$1" candidate=''

  while :; do
    alcove_ask "$prompt" || return 1
    candidate="$ALCOVE_ANSWER"
    # A path dragged into a terminal arrives quoted.
    candidate=${candidate%\"}
    candidate=${candidate#\"}
    candidate=${candidate%\'}
    candidate=${candidate#\'}
    case "$candidate" in
      '~/'*) candidate="$HOME/${candidate#\~/}" ;;
      '~') candidate="$HOME" ;;
    esac
    if [ -z "$candidate" ]; then
      alcove_note 'Enter a folder path.'
      continue
    fi
    if [ ! -d "$candidate" ]; then
      alcove_bad "There is no folder at $candidate."
      alcove_note 'Create it first, or enter a different one.'
      continue
    fi
    ALCOVE_DIRECTORY="$candidate"
    return 0
  done
}

alcove_require_directory() {
  local label="$1" directory="$2"
  [ -z "$directory" ] && return 0
  [ -d "$directory" ] && return 0
  (CDPATH='' cd -L -- "$directory") 2>/dev/null && return 0
  alcove_bad "There is no folder at $directory ($label)."
  return 1
}

# Replaces the folder the variable named by $2, when it holds one, with its
# absolute path, `.` and `..` resolved and symlinks left in place: a relative
# folder is taken from the working directory as the shell names it. Every later
# use then reads one spelling of the folder the operator gave: the engine reads
# a bare name in --volume as a named volume, and the lines the operator reads
# name the folder they know rather than where a link leads. The folder with its
# symlinks followed goes in the variable's _REAL twin, which is what two folders
# are compared by: a link to another folder's target is the same folder.
alcove_resolve_directory() {
  local label="$1" name="$2" recorded='' followed=''
  [ -n "${!name}" ] || return 0
  if ! recorded="$(CDPATH='' cd -L -- "${!name}" 2>/dev/null && pwd -L)" ||
    ! followed="$(CDPATH='' cd -P -- "$recorded" 2>/dev/null && pwd -P)"; then
    alcove_bad "The folder at ${!name} ($label) cannot be opened."
    alcove_note 'Check that the folder exists and that your user can open it, or give another folder.'
    return 1
  fi
  printf -v "$name" '%s' "$recorded"
  printf -v "${name}_REAL" '%s' "$followed"
}

alcove_collect_directories() {
  # Anything given on the command line is taken as given; the rest is asked for.
  if [ -z "$ALCOVE_DATA_ROOT" ]; then
    alcove_head 'The folders the console works in'
    alcove_say 'The console needs somewhere to keep this exchange: your input CSV,'
    alcove_say 'the key file, and the results it writes back.'
    alcove_say ''
    alcove_say 'One folder for all of it is the simplest console, and the one to'
    alcove_say 'start with. Separate folders keep the partner-written rendezvous'
    alcove_say 'away from your own files, which is worth doing once this works.'
    alcove_say ''
    if alcove_confirm 'Use one folder for everything? [Y/n] ' yes; then
      alcove_read_directory 'Folder: ' || return 1
      ALCOVE_DATA_ROOT="$ALCOVE_DIRECTORY"
    else
      alcove_read_directory 'Working folder (key file and results): ' || return 1
      ALCOVE_DATA_ROOT="$ALCOVE_DIRECTORY"
      alcove_read_directory 'Input folder (your CSVs, read in place): ' || return 1
      ALCOVE_INPUT_DIR="$ALCOVE_DIRECTORY"
      alcove_read_directory 'Rendezvous folder (shared with your partner): ' || return 1
      ALCOVE_RENDEZVOUS_DIR="$ALCOVE_DIRECTORY"
    fi
  fi

  alcove_require_directory 'working folder' "$ALCOVE_DATA_ROOT" || return 1
  alcove_require_directory 'input folder' "$ALCOVE_INPUT_DIR" || return 1
  alcove_require_directory 'rendezvous folder' "$ALCOVE_RENDEZVOUS_DIR" || return 1

  alcove_resolve_directory 'working folder' ALCOVE_DATA_ROOT || return 1
  alcove_resolve_directory 'input folder' ALCOVE_INPUT_DIR || return 1
  alcove_resolve_directory 'rendezvous folder' ALCOVE_RENDEZVOUS_DIR || return 1

  alcove_say ''
  alcove_good "Working folder:    $ALCOVE_DATA_ROOT"
  alcove_good "Input folder:      ${ALCOVE_INPUT_DIR:-$ALCOVE_DATA_ROOT (the working folder)}"
  alcove_good "Rendezvous folder: ${ALCOVE_RENDEZVOUS_DIR:-$ALCOVE_DATA_ROOT (the working folder)}"

  alcove_report_mount_kind "$ALCOVE_DATA_ROOT"
  [ -z "$ALCOVE_INPUT_DIR" ] || alcove_report_mount_kind "$ALCOVE_INPUT_DIR"
  [ -z "$ALCOVE_RENDEZVOUS_DIR" ] || alcove_report_mount_kind "$ALCOVE_RENDEZVOUS_DIR"
  return 0
}

alcove_rendezvous_directory() {
  if [ -n "$ALCOVE_RENDEZVOUS_DIR" ]; then
    printf '%s' "$ALCOVE_RENDEZVOUS_DIR"
  else
    printf '%s' "$ALCOVE_DATA_ROOT"
  fi
}

# The name of the folder shared with the partner, as the operator knows it, for
# the console to mint into the invitation. The console cannot work it out for
# itself: it sees only the container's side of the mount, and this script picks
# that side -- every folder is bound at the same /rendezvous, and a single-folder
# run rendezvouses out of /data -- so the name has to be passed in beside it.
# Prints nothing for a path with no last segment, the filesystem root: that
# empty value is passed on as it stands, which is what leaves the console with
# no name for the folder at all.
alcove_rendezvous_folder_name() {
  local directory name
  directory="$(alcove_rendezvous_directory)"
  name="${directory%"${directory##*[!/]}"}"
  name="${name##*/}"
  printf '%s' "$name"
}

# ===========================================================================
# The console
# ===========================================================================

alcove_console_url() { printf 'http://127.0.0.1:%s' "$ALCOVE_PORT"; }

# Whether anything answers on the loopback port. bash's own /dev/tcp is used
# where it works and curl where it does not, so no extra tool has to be present.
alcove_port_answers() {
  local port="$1"
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    return 0
  fi
  if command -v curl >/dev/null 2>&1; then
    curl --silent --output /dev/null --max-time 2 "http://127.0.0.1:$port/" && return 0
  fi
  return 1
}

alcove_wait_for_console() {
  local waited=0
  while [ "$waited" -lt "$ALCOVE_CONSOLE_WAIT_SECONDS" ]; do
    if alcove_port_answers "$ALCOVE_PORT"; then
      return 0
    fi
    # A container that has already exited is the other way this wait ends;
    # without it the launcher would sit out the whole budget after a failure the
    # operator has already seen printed above.
    if [ -n "$ALCOVE_CONSOLE_PID" ] && ! kill -0 "$ALCOVE_CONSOLE_PID" 2>/dev/null; then
      return 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
  return 1
}

alcove_open_browser() {
  local url="$1"
  [ "$ALCOVE_OPEN_BROWSER" = 'yes' ] || return 0
  if command -v open >/dev/null 2>&1; then
    open "$url" >/dev/null 2>&1 && return 0
  fi
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 && return 0
  fi
  return 1
}

alcove_stop_console() {
  [ -n "$ALCOVE_CONTAINER_NAME" ] || return 0
  "$ALCOVE_ENGINE" stop "$ALCOVE_CONTAINER_NAME" >/dev/null 2>&1
  return 0
}

# The folder mounts the console and a run with --exchange share, so the run
# sees each folder where the console's own run of the exchange saw it. Built
# into an array so a folder path is one argument whatever it holds.
#
# The input folder is read-only, which is the whole of what the exchange asks
# of it: the mount is what holds that to the folder rather than the prose. One
# folder given as both input and rendezvous is bound again, writable, at
# /rendezvous -- the rendezvous is what writes it.
alcove_build_mount_arguments() {
  ALCOVE_MOUNT_ARGUMENTS=(--volume "$ALCOVE_DATA_ROOT:/data")
  if [ -n "$ALCOVE_INPUT_DIR" ]; then
    ALCOVE_MOUNT_ARGUMENTS+=(--volume "$ALCOVE_INPUT_DIR:/input:ro")
  fi
  if [ -n "$ALCOVE_RENDEZVOUS_DIR" ]; then
    ALCOVE_MOUNT_ARGUMENTS+=(--volume "$ALCOVE_RENDEZVOUS_DIR:/rendezvous")
  fi
}

# This script's absolute path, symlinks in its folder resolved, or nothing
# where its folder cannot be opened.
alcove_launcher_path() {
  local source="${BASH_SOURCE[0]}" directory
  directory="$(CDPATH='' cd -P -- "$(dirname -- "$source")" 2>/dev/null && pwd -P)" || return 0
  printf '%s/%s' "${directory%/}" "$(basename -- "$source")"
}

# The engine's argument vector for the console.
#
# The publish binding carries the whole of the console's reachability: the job
# API has no authentication, and the 127.0.0.1: prefix is what keeps it on this
# machine. --rm is the other half of the posture -- the container keeps nothing,
# and everything the exchange produces is in the operator's own folders.
alcove_build_console_arguments() {
  local rendezvous_name launcher_path
  alcove_resolve_container_identity
  alcove_build_mount_arguments
  ALCOVE_CONSOLE_ARGUMENTS=(
    run --rm --name "$ALCOVE_CONTAINER_NAME"
    --publish "127.0.0.1:$ALCOVE_PORT:3000"
    --env JOB_DATA_ROOT=/data
  )
  [ -z "$ALCOVE_INPUT_DIR" ] || ALCOVE_CONSOLE_ARGUMENTS+=(--env JOB_INPUT_DIR=/input)
  [ -z "$ALCOVE_RENDEZVOUS_DIR" ] || ALCOVE_CONSOLE_ARGUMENTS+=(--env JOB_RENDEZVOUS_DIR=/rendezvous)
  ALCOVE_CONSOLE_ARGUMENTS+=("${ALCOVE_MOUNT_ARGUMENTS[@]}")
  # The two travel together: running as the operator is what makes the mounted
  # folders writable, and the scratch override is what gives the console
  # somewhere to put a pasted SFTP credential once it is no longer the account
  # the image built that directory for. Without it the console refuses to start.
  if [ -n "$ALCOVE_CONTAINER_IDENTITY" ]; then
    ALCOVE_CONSOLE_ARGUMENTS+=(
      --user "$ALCOVE_CONTAINER_IDENTITY"
      --env "JOB_SFTP_CREDENTIAL_DIR=$ALCOVE_CREDENTIAL_SCRATCH_DIR"
    )
  fi
  # Where this launcher and each folder are on this machine, for the line the
  # console's hand-off shows to run the exchange again with --exchange over the
  # same folders.
  launcher_path="$(alcove_launcher_path)"
  if [ -n "$launcher_path" ]; then
    ALCOVE_CONSOLE_ARGUMENTS+=(
      --env "JOB_LAUNCHER_PATH=$launcher_path"
      --env "JOB_DATA_ROOT_HOST_PATH=$ALCOVE_DATA_ROOT"
    )
    if [ -n "$ALCOVE_INPUT_DIR" ]; then
      ALCOVE_CONSOLE_ARGUMENTS+=(--env "JOB_INPUT_DIR_HOST_PATH=$ALCOVE_INPUT_DIR")
    fi
    if [ -n "$ALCOVE_RENDEZVOUS_DIR" ]; then
      ALCOVE_CONSOLE_ARGUMENTS+=(--env "JOB_RENDEZVOUS_DIR_HOST_PATH=$ALCOVE_RENDEZVOUS_DIR")
    fi
  fi
  # Passed whether or not a rendezvous mount is, and whether or not a name could
  # be derived. A single-folder console rendezvouses out of the data mount, and
  # that folder still has a name the partner's copy of the invitation should
  # carry; an empty value is what tells the console this script could not name
  # the folder. Omitting the variable would instead have the console name the
  # folder after the mount point THIS script picked -- "rendezvous" or "data",
  # a name no partner could match.
  rendezvous_name="$(alcove_rendezvous_folder_name)"
  ALCOVE_CONSOLE_ARGUMENTS+=(--env "JOB_RENDEZVOUS_NAME=$rendezvous_name")
  # The registry this run reached and the digest it runs, so the commands the
  # console hands the operator name an image this machine can download.
  ALCOVE_CONSOLE_ARGUMENTS+=(
    --env "JOB_IMAGE_REGISTRY=$(alcove_registry_of "$ALCOVE_IMAGE_REPOSITORY")"
    --env "JOB_IMAGE_DIGEST=$ALCOVE_IMAGE_DIGEST"
  )
  ALCOVE_CONSOLE_ARGUMENTS+=("$(alcove_image)" serve)
}

alcove_start_console() {
  local status=0

  ALCOVE_CONTAINER_NAME="alcove-console-$$"
  alcove_build_console_arguments

  alcove_head 'Starting the console'
  alcove_say 'Nothing is kept between runs: the container is removed when it'
  alcove_say 'stops, and everything the exchange produces is in your own folders.'
  alcove_say ''

  "$ALCOVE_ENGINE" "${ALCOVE_CONSOLE_ARGUMENTS[@]}" &
  ALCOVE_CONSOLE_PID=$!
  trap 'alcove_stop_console' INT TERM

  if alcove_wait_for_console; then
    alcove_say ''
    alcove_good "The console is at $(alcove_console_url)"
    if ! alcove_open_browser "$(alcove_console_url)"; then
      alcove_note 'Open that address in your browser.'
    fi
    alcove_say ''
    alcove_note 'Leave this window open while you use it. Press Ctrl-C here when'
    alcove_note 'you are done, which stops the console and removes the container.'
  else
    alcove_say ''
    alcove_bad "Nothing answered on $(alcove_console_url)."
    alcove_note 'What the engine printed above says why. If it is still running:'
    alcove_note "    $ALCOVE_ENGINE stop $ALCOVE_CONTAINER_NAME"
  fi

  wait "$ALCOVE_CONSOLE_PID"
  status=$?
  trap - INT TERM
  if [ "$status" -eq 125 ]; then
    alcove_say ''
    alcove_bad 'The container could not be started (exit 125).'
    alcove_note 'The message the engine printed above is the one to read.'
    alcove_linked_folder_hint
  fi
  alcove_say ''
  alcove_say 'The console has stopped.'
  return $status
}

# ===========================================================================
# Run mode: the exchange, once
# ===========================================================================

# The engine's argument vector for one `alcove exchange` over the working
# folder: the console's image, account and mounts, run in /data on the
# alcove.yaml there, so a relative path the file names resolves to the same
# file whether it is read from the working directory or from the file's own
# folder. The input file is named by its absolute path in the container, so a
# name starting with `-` is not read as an option.
alcove_build_exchange_arguments() {
  local input
  alcove_resolve_container_identity
  alcove_build_mount_arguments
  if [ -n "$ALCOVE_INPUT_DIR" ]; then
    input="/input/$ALCOVE_EXCHANGE_INPUT"
  else
    input="/data/$ALCOVE_EXCHANGE_INPUT"
  fi
  ALCOVE_EXCHANGE_ARGUMENTS=(run --rm)
  if [ -n "$ALCOVE_CONTAINER_IDENTITY" ]; then
    ALCOVE_EXCHANGE_ARGUMENTS+=(--user "$ALCOVE_CONTAINER_IDENTITY")
  fi
  ALCOVE_EXCHANGE_ARGUMENTS+=(
    "${ALCOVE_MOUNT_ARGUMENTS[@]}"
    --workdir /data
    "$(alcove_image)"
    exchange --config-file /data/alcove.yaml --log-file=exchange.log "$input" ./
  )
}

# Run the exchange and return its exit code.
alcove_run_exchange() {
  alcove_build_exchange_arguments
  alcove_head "Running the exchange on $ALCOVE_EXCHANGE_INPUT"
  local status=0
  "$ALCOVE_ENGINE" "${ALCOVE_EXCHANGE_ARGUMENTS[@]}" || status=$?
  if [ "$status" -eq 125 ]; then
    alcove_say ''
    alcove_bad 'The container could not be started (exit 125).'
    alcove_note 'The message the engine printed above is the one to read.'
    alcove_linked_folder_hint
  fi
  return "$status"
}

# ===========================================================================
# Options and flow
# ===========================================================================

alcove_usage() {
  cat <<'ALCOVE_USAGE'
Usage: start-alcove.sh [options]

  --data-root DIR        working folder: key file, job files, results
  --input-dir DIR        input CSVs, read in place (defaults to --data-root)
  --rendezvous-dir DIR   folder shared with your partner (defaults to --data-root)
  --port PORT            host loopback port for the console (default 3000)
  --no-browser           do not open a browser; print the address instead
  --exchange FILE        run the exchange once on FILE, a file in the input
                         folder, instead of starting the console; needs
                         --data-root, and the --input-dir and --rendezvous-dir
                         the console was started with
  --help                 this text

With no options it asks for the folders it needs.

It downloads the image from Docker Hub, and from ghcr.io if that fails.
Set ALCOVE_IMAGE_REGISTRY=docker.io or ALCOVE_IMAGE_REGISTRY=ghcr.io to use
that registry alone.
ALCOVE_USAGE
}

alcove_parse_options() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --data-root | --input-dir | --rendezvous-dir | --port | --exchange)
        if [ "$#" -lt 2 ]; then
          alcove_bad "$1 needs a value."
          return 1
        fi
        case "$1" in
          --exchange)
            case "$2" in
              '' | */*)
                alcove_bad "--exchange takes the name of a file in the input folder, not '$2'."
                return 1
                ;;
            esac
            ALCOVE_RUN_MODE='yes'
            ALCOVE_EXCHANGE_INPUT="$2"
            ;;
          --data-root) ALCOVE_DATA_ROOT="$2" ;;
          --input-dir) ALCOVE_INPUT_DIR="$2" ;;
          --rendezvous-dir) ALCOVE_RENDEZVOUS_DIR="$2" ;;
          --port)
            case "$2" in
              '' | *[!0-9]*)
                alcove_bad "--port takes a number, not '$2'."
                return 1
                ;;
            esac
            # The length guard keeps the range test inside [ ]'s integer width.
            if [ "${#2}" -gt 5 ] || [ "$2" -lt 1 ] || [ "$2" -gt 65535 ]; then
              alcove_bad "--port takes a port between 1 and 65535, not '$2'."
              return 1
            fi
            ALCOVE_PORT="$2"
            ;;
        esac
        shift 2
        ;;
      --no-browser)
        ALCOVE_OPEN_BROWSER='no'
        shift
        ;;
      --help | -h)
        ALCOVE_HELP_ONLY='yes'
        shift
        ;;
      *)
        alcove_bad "Unrecognised option '$1'."
        alcove_usage
        return 1
        ;;
    esac
  done
  return 0
}

alcove_main() {
  alcove_parse_options "$@" || return 64
  if [ "$ALCOVE_HELP_ONLY" = 'yes' ]; then
    alcove_usage
    return 0
  fi

  if [ "$ALCOVE_RUN_MODE" = 'yes' ] && [ -z "$ALCOVE_DATA_ROOT" ]; then
    alcove_bad '--exchange needs --data-root, the working folder holding alcove.yaml.'
    return 64
  fi

  if [ "$ALCOVE_RUN_MODE" = 'yes' ]; then
    alcove_head 'Alcove exchange'
  else
    alcove_head 'Alcove console'
  fi
  alcove_require_release_stamp || return 1
  alcove_resolve_registry_choice || return 1
  alcove_select_engine || return 1
  alcove_fetch_image || return 1
  alcove_collect_directories || return 1

  alcove_head 'Checking the folders'
  alcove_check_console_directories || return 1

  if [ "$ALCOVE_RUN_MODE" = 'yes' ]; then
    alcove_run_exchange
    return $?
  fi
  alcove_start_console
}

# Sourced: the definitions above and nothing else, which is how the test suite
# reaches them. Executed: the launcher. The guard compares BASH_SOURCE with $0
# rather than reading a flag, so nothing an operator types can skip the flow.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  alcove_main "$@"
  exit $?
fi
