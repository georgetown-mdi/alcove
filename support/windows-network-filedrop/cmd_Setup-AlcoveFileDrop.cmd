@echo off
rem ==========================================================================
rem  Makes a network file-drop folder usable by Alcove running in Docker or
rem  Podman, and prints the docker lines that run Alcove over it.
rem
rem  This is the Command Prompt version of Setup-AlcoveFileDrop.ps1, for
rem  machines where Windows PowerShell is absent or blocked. Like that script
rem  it never starts Alcove. It:
rem
rem    1. Works out the server and share behind the folder you see in File
rem       Explorer, and asks you to confirm them. If your partner named two
rem       folders, it takes both in the one run.
rem    2. Asks for the username and password the share accepts, and checks the
rem       share from inside a throwaway container.
rem    3. Makes a volume for the share and checks Alcove can work over it.
rem    4. Prints the lines for you to run: the console, and the exchange on
rem       its own for a scheduled task.
rem
rem  It shows each docker or podman command it runs, with the password hidden.
rem  It asks before it downloads the Alcove image, before it writes test files
rem  to the shared folder, and before it replaces a volume. It installs nothing
rem  on Windows.
rem
rem  A copy from an Alcove release runs that release's image, named by its
rem  digest. A copy from anywhere else stops before it runs anything.
rem
rem  Docker takes the share password as a mount option, so it is on a command
rem  line while the volume is made, where monitoring on a managed PC can record
rem  it, and stays in cleartext in the volume's settings. Use an account scoped
rem  to this share, and retire it afterwards. See the passwords page.
rem
rem  https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/troubleshooting.md
rem  https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/passwords.md
rem ==========================================================================

rem Delayed expansion is off wherever a password is read or used: with it on, a
rem password containing "!" silently loses part of itself. The few places that
rem turn it on only print, or read a drive letter.
rem
rem cmd expands a whole line before it runs any of it, and a substring or a
rem replacement of a variable that is not defined leaves a line that may not
rem parse, which ends the script. An "if defined" on that line is too late, so
rem a "goto" skips the line instead.
setlocal disabledelayedexpansion

rem The release workflow rewrites the version and digest lines below, whole, to
rem the release's version and the digest it signed with cosign. A copy that
rem still carries a placeholder did not come from a release and refuses to run.
rem Both registries hold that digest, signed.
set "ALCOVE_VERSION=@@ALCOVE_VERSION@@"
set "ALCOVE_IMAGE_DIGEST=@@ALCOVE_IMAGE_DIGEST@@"
set "ALCOVE_DOCKERHUB_REPOSITORY=docker.io/gumdi/alcove"
set "ALCOVE_GHCR_REPOSITORY=ghcr.io/georgetown-mdi/alcove"
set "ALCOVE_RELEASES_URL=https://github.com/georgetown-mdi/alcove/releases"
set "GUIDE_URL=https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/troubleshooting.md"

set "SCRIPT_DIR=%~dp0"
set "MARKER_NAME=alcove-setup-check.tmp"
set "WORK=%TEMP%\alcove-cmd-%RANDOM%%RANDOM%.txt"
set "OUT=%WORK%"

for %%v in (DROP_PATH OUTBOUND_PATH SERVER SHARE GIVEN_SUBPATH SUBPATH_GIVEN) do set "%%v="
for %%v in (GIVEN_USER GIVEN_DOMAIN DOMAIN_GIVEN DIALECT VOLUME_NAME CA_FILE) do set "%%v="
for %%v in (SKIP_CONFIRM SKIP_VOLUME_TEST ASK_SECOND TO_CONFIRM ONE_MOUNT) do set "%%v="
for %%v in (CREDENTIAL_SERVER WRITE_AGREED SMB_TOKEN MARKED1 MARKED2 MADE1 MADE2) do set "%%v="
for %%v in (KIND2 LOCATION2 NAME2 WITHIN1 WITHIN2 SOURCE2 VOLUMES VOLUME_FROM_ALL) do set "%%v="

rem ---------------------------------------------------------------- arguments
:parse
if "%~1"=="" goto parsed
set "ARG=%~1"
if "%ARG:~0,1%"=="/" set "ARG=-%ARG:~1%"
if /i "%ARG%"=="-?"              goto usage
if /i "%ARG%"=="-help"           goto usage
if /i "%ARG%"=="-skipconfirm"    set "SKIP_CONFIRM=1" & shift & goto parse
if /i "%ARG%"=="-skipvolumetest" set "SKIP_VOLUME_TEST=1" & shift & goto parse
set "ARG_NAME="
if /i "%ARG%"=="-droppath"       set "ARG_NAME=DROP_PATH"
if /i "%ARG%"=="-outboundpath"   set "ARG_NAME=OUTBOUND_PATH"
if /i "%ARG%"=="-server"         set "ARG_NAME=SERVER"
if /i "%ARG%"=="-share"          set "ARG_NAME=SHARE"
if /i "%ARG%"=="-subpath"        set "ARG_NAME=GIVEN_SUBPATH" & set "SUBPATH_GIVEN=1"
if /i "%ARG%"=="-username"       set "ARG_NAME=GIVEN_USER"
if /i "%ARG%"=="-domain"         set "ARG_NAME=GIVEN_DOMAIN" & set "DOMAIN_GIVEN=1"
if /i "%ARG%"=="-dialect"        set "ARG_NAME=DIALECT"
if /i "%ARG%"=="-volumename"     set "ARG_NAME=VOLUME_NAME"
if /i "%ARG%"=="-cafile"         set "ARG_NAME=CA_FILE"
if not defined ARG_NAME goto bad_option
set "%ARG_NAME%=%~2"
shift
shift
goto parse

:bad_option
echo   FAIL  Unrecognised option "%ARG%".
echo(
:usage
echo Usage: cmd_Setup-AlcoveFileDrop.cmd [options]
echo(
echo   -DropPath ^<path^>      the shared folder, as File Explorer shows it. With
echo                         two folders, the one your partner writes into
echo   -OutboundPath ^<path^>  with two folders, the one you write into
echo   -Server ^<name^>        the real file server, if you already know it
echo   -Share ^<name^>         the share, which is the FIRST path component only
echo   -SubPath ^<folder^>     the folder inside the share
echo   -Username ^<name^>      the account the container will use
echo   -Domain ^<name^>        its domain, if it has one
echo   -Dialect ^<d^>          the SMB version to use: SMB3, SMB2, or NT1
echo   -VolumeName ^<name^>    a volume name of your own, in place of the one
echo                         made from the share
echo   -CaFile ^<path^>        a certificate authority file, for a network that
echo                         inspects HTTPS. The console line then uses it
echo   -SkipConfirm          do not ask you to confirm the server and share
echo   -SkipVolumeTest       run the checks but do not create the volume
echo(
echo Run it with no options and it will ask for what it needs.
endlocal
exit /b 1

:parsed

rem ================================================================= preflight
call :head "Alcove file-drop setup"

call :check_stamp
if errorlevel 1 goto not_stamped
call :good "From the Alcove %ALCOVE_VERSION% release, which pins the image to"
call :info "%ALCOVE_IMAGE_DIGEST%"
echo(        Each line below that starts with ^> is a command this script runs.

if not defined CA_FILE goto ca_file_done
if not exist "%CA_FILE%" goto no_ca_file
if exist "%CA_FILE%\" goto no_ca_file
for %%f in ("%CA_FILE%") do set "CA_FILE=%%~ff"
:ca_file_done

rem The repositories to try, in order: with ALCOVE_IMAGE_REGISTRY unset, Docker
rem Hub and then ghcr.io; set, that one alone, so an organisation that approved
rem one registry is kept to it.
set "REPOSITORIES="
if not defined ALCOVE_IMAGE_REGISTRY set "REPOSITORIES=%ALCOVE_DOCKERHUB_REPOSITORY% %ALCOVE_GHCR_REPOSITORY%"
if "%ALCOVE_IMAGE_REGISTRY%"=="docker.io" set "REPOSITORIES=%ALCOVE_DOCKERHUB_REPOSITORY%"
if "%ALCOVE_IMAGE_REGISTRY%"=="ghcr.io" set "REPOSITORIES=%ALCOVE_GHCR_REPOSITORY%"
if not defined REPOSITORIES goto bad_registry

rem docker first, podman second, each counting only when it answers: a docker
rem that cannot reach its engine is the ordinary "Docker Desktop is not started
rem yet" case, and must not be chosen over a podman that works. When neither
rem answers, what the first installed one said is in WORK.
echo Checking for Docker or Podman...
set "DOCKER_INSTALLED="
set "PODMAN_INSTALLED="
where docker >nul 2>&1
if errorlevel 1 goto find_podman
set "DOCKER_INSTALLED=1"
set "ENGINE=docker"
set "ENGINE_LABEL=Docker"
call :engine_version
if errorlevel 1 goto find_podman
set "DOCKER_OS="
set "DOCKER_VER="
for /f "usebackq tokens=1,2" %%a in ("%WORK%") do (
  set "DOCKER_OS=%%a"
  set "DOCKER_VER=%%b"
)
if not defined DOCKER_OS goto no_engine
set "DOCKER_OS=%DOCKER_OS:"=%"
if /i "%DOCKER_OS%"=="windows" goto windows_containers
call :value "  OK    Docker engine " DOCKER_VER " is running."
goto engine_ready

:find_podman
where podman >nul 2>&1
if errorlevel 1 goto no_engine
set "PODMAN_INSTALLED=1"
set "ENGINE=podman"
set "ENGINE_LABEL=Podman"
if defined DOCKER_INSTALLED set "OUT=nul"
call :engine_version
if errorlevel 1 goto no_engine
set "OUT=%WORK%"
call :good "Podman is running."

:engine_ready

rem Found here rather than left to the first docker run: an image that cannot
rem be fetched exits 125, which is indistinguishable from the checks deciding
rem something about the share, and would be reported as a share problem with no
rem diagnosis printed above it. One already on this PC is used without a
rem download; otherwise each repository is downloaded from in turn, and the next
rem is tried only on a failed download, never on a mismatch.
set "ALCOVE_IMAGE="
set "PULL_FAILED_FROM="
set "PULL_MISMATCH_FROM="
for %%r in (%REPOSITORIES%) do call :inspect_image "%%r"
if defined ALCOVE_IMAGE goto image_found
echo The Alcove image is not on this PC. The checks and the exchange both
echo run in it. It is a few hundred megabytes, so the download can take
echo several minutes with nothing on screen.
call :ask "Download it now? [Y/n]:" y
if errorlevel 1 goto no_download
for %%r in (%REPOSITORIES%) do call :pull_image "%%r"
if defined ALCOVE_IMAGE goto image_found
if defined PULL_MISMATCH_FROM goto image_mismatch
goto no_image

:image_found
for /f "tokens=1 delims=/" %%g in ("%ALCOVE_IMAGE%") do set "IMAGE_REGISTRY=%%g"

rem ============================ part 1: locate the shared folder, or the pair
call :head "Part 1: locating the file drop"

if defined SERVER if defined SHARE goto folder_given
if defined DROP_PATH goto folder_typed
echo Enter the file-drop folder exactly as you see it in File Explorer.
echo Examples:  Z:\Exchange\alcove
echo            \\fileserver.agency.gov\exchange\alcove
echo If you and your partner agreed on two folders, enter the one your
echo partner writes into.
echo(
set /p "DROP_PATH=File-drop folder: "
if not defined DROP_PATH (
  call :bad "No folder given."
  goto fail_generic
)
set "ASK_SECOND=1"
:folder_typed
set "RAW=%DROP_PATH:"=%"
call :resolve_folder
if errorlevel 1 goto cannot_use
if "%KIND%"=="Network" if defined SUBPATH_GIVEN set "SUBPATH=%GIVEN_SUBPATH%"
goto folder_known
:folder_given
set "KIND=Network"
set "WINDOWS_PATH="
set "SUBPATH=%GIVEN_SUBPATH%"
:folder_known
call :keep_folder 1

if not defined ASK_SECOND goto second_known
if defined OUTBOUND_PATH goto second_known
echo(
echo If you agreed on two folders, enter the one you write into.
echo If there is one folder for both of you, press Enter.
set /p "OUTBOUND_PATH=Folder you write into: "
:second_known
set "FOLDERS=1"
if not defined OUTBOUND_PATH goto folders_known
set "RAW=%OUTBOUND_PATH:"=%"
call :resolve_folder
if errorlevel 1 goto cannot_use
call :keep_folder 2
set "FOLDERS=2"

rem Two folders on one share take one volume, of the folder that holds both, so
rem the container reaches everything in that folder. Otherwise each has a mount
rem of its own.
call :compare_folders
if not defined REST1 goto pair_nested
if not defined REST2 goto pair_nested
if not defined NAME1 goto pair_same_name
if not defined NAME2 goto pair_same_name
if /i "%NAME1%"=="%NAME2%" goto pair_same_name
if not "%KIND1%%KIND2%"=="NetworkNetwork" goto folders_known
if %SHARED_COUNT% LSS 2 goto folders_known
set "ONE_MOUNT=1"
set "DEVICE1=/%SHARED%"
set "DEVICE2=/%SHARED%"
set "WITHIN1=/%REST1%"
set "WITHIN2=/%REST2%"

:folders_known
call :describe_folder 1
if "%FOLDERS%"=="2" call :describe_folder 2

if not defined TO_CONFIRM goto confirmed
if defined SKIP_CONFIRM goto confirmed
echo(
echo Everything below depends on those being right, and one case where
echo they will not be is a DFS path: it names a namespace rather than a
echo machine, and the real server, share and folder can all be different.
echo Windows will tell you -- open the folder in Explorer, right-click,
echo Properties, and read the DFS tab if there is one.
echo(
call :ask "Are those correct? [Y/n]:" y
if not errorlevel 1 goto confirmed
echo(
call :note "Run the script again with the real values:"
echo(
echo             cmd_Setup-AlcoveFileDrop.cmd -Server fs-04.agency.gov -Share exchange$ -SubPath dropbox
echo(
call :info "With two folders, give the real path of the one you write into as"
echo(        well: -OutboundPath "\\fs-04.agency.gov\exchange$\to-partner"
echo(
call :info "See the troubleshooting page, 'Reading the real path from Windows'."
goto done_ok
:confirmed

rem ================ parts 2 and 3: the credentials, and the share's own checks
set "SMB_DIALECT=%DIALECT%"
set "SMB_MARKER=%MARKER_NAME%"
if defined SKIP_VOLUME_TEST set "SMB_MARKER="
if not "%KIND1%"=="Network" goto share_1_checked
call :check_share 1
if errorlevel 2 goto done_ok
if errorlevel 1 goto fail_generic
:share_1_checked
if not "%KIND2%"=="Network" goto shares_checked
call :check_share 2
if errorlevel 2 goto done_ok
if errorlevel 1 goto fail_generic
:shares_checked

if defined SKIP_VOLUME_TEST (
  call :note "Skipping volume creation as requested."
  goto done_ok
)

rem Folders on this PC alone need no password, and still need their names.
if defined VOLUME_FROM_ALL goto names_known
set "SMB_PASS="
call :run_helper
if errorlevel 1 goto helper_failed
:names_known

rem ============================================ part 4: make and check volumes
rem A drive root is resolved to "E:", which leaves -v an empty field.
set "SOURCE1=%LOCATION1:/=\%"
if "%SOURCE1:~2%"=="" set "SOURCE1=%SOURCE1%\"
if not defined LOCATION2 goto sources_known
set "SOURCE2=%LOCATION2:/=\%"
if "%SOURCE2:~2%"=="" set "SOURCE2=%SOURCE2%\"
:sources_known
if not "%KIND1%"=="Network" if not "%KIND2%"=="Network" goto volumes_ready

call :head "Part 4: creating the volume"
call :mount_version
if not "%KIND1%"=="Network" goto volume_1_made
call :make_volume 1
if errorlevel 1 goto fail_volumes
:volume_1_made
if not "%KIND2%"=="Network" goto volumes_made
if defined ONE_MOUNT (
  set "SOURCE2="
  set "VOLUME2=%VOLUME1%"
  goto volumes_made
)
call :make_volume 2
if errorlevel 1 goto fail_volumes
:volumes_made
if not "%KIND1%"=="Network" goto volume_1_checked
call :check_volume 1
if errorlevel 1 goto fail_volumes
:volume_1_checked
if not "%KIND2%"=="Network" goto volumes_ready
call :check_volume 2
if errorlevel 1 goto fail_volumes
:volumes_ready
call :clear_check_env

rem ================================= done: the lines for the operator to run
rem A pair's folders on this PC are named after the pair, also where the volume
rem is alcove-sync.
set "SETUP_NAME=%VOLUME_FROM_ALL%"
if "%KIND1%/%FOLDERS%"=="Network/1" set "SETUP_NAME=%VOLUME1%"
if "%KIND1%"=="Network" if defined VOLUME_NAME set "SETUP_NAME=%VOLUME1%"
set "WORK_FOLDER=%USERPROFILE%\alcove\%SETUP_NAME%\work"
set "INPUT_FOLDER=%USERPROFILE%\alcove\%SETUP_NAME%\input"

call :head "Ready to run an exchange"
if "%KIND1%"=="Network" echo The volume '%VOLUME1%' is set up and survives reboots.
if "%KIND2%"=="Network" if not defined ONE_MOUNT echo The volume '%VOLUME2%' is set up and survives reboots.
if defined VOLUMES echo You do not need to run this script again unless the password changes.
echo This script does not start Alcove. Copy the commands below and run them.

rem With delayed expansion on, a "&" or a "%%" in a folder's name is printed as
rem it is. CARET is what joins the lines of one command.
set "CARET=^"
setlocal enabledelayedexpansion
echo(
echo 1. Make two folders on this PC, one for your input and one for results:
echo(
echo(  mkdir "!WORK_FOLDER!" "!INPUT_FOLDER!"
echo(
echo(        Save your input file in the input folder as input.csv. To use other
echo(        folders, change both paths in every command. They must be on this PC.
echo(
echo 2. Start the Alcove !ALCOVE_VERSION! console:
echo(
echo(  !ENGINE! run --rm -p 127.0.0.1:3000:3000 --env JOB_DATA_ROOT=/work !CARET!
echo(    --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges !CARET!
echo(    --env JOB_SFTP_CREDENTIAL_DIR=/tmp/alcove-sftp-credentials !CARET!
call :print_mounts
echo(    --env "JOB_RENDEZVOUS_NAME=!NAME1!" !CARET!
if defined WITHIN1 echo(    --env "JOB_RENDEZVOUS_DIR=/rendezvous!WITHIN1!" !CARET!
if "!FOLDERS!"=="2" echo(    --env "JOB_RENDEZVOUS_OUTBOUND_NAME=!NAME2!" !CARET!
if defined WITHIN2 echo(    --env "JOB_RENDEZVOUS_OUTBOUND_DIR=/rendezvous!WITHIN2!" !CARET!
if defined CA_FILE echo(    -v "!CA_FILE!:/etc/alcove/ca.pem:ro" !CARET!
if defined CA_FILE echo(    --env NODE_EXTRA_CA_CERTS=/etc/alcove/ca.pem !CARET!
echo(    --env JOB_IMAGE_REGISTRY=!IMAGE_REGISTRY! --env JOB_IMAGE_DIGEST=!ALCOVE_IMAGE_DIGEST! !CARET!
echo(    !ALCOVE_IMAGE! serve
echo(
echo(        Then open http://127.0.0.1:3000 and create an invitation, or accept
echo(        the one your partner sent. Only this PC can open that address.
echo(
echo(  WARN  Do not skip the invitation. It gives you and your partner a shared
echo(        secret. A quick exchange has none, so anyone who can write to the
echo(        shared folder could take your partner's place and learn which of
echo(        your records match. Send the invitation by encrypted email or read
echo(        it out by phone, never through the shared folder.
echo(
echo 3. After the first exchange, run a later one without the console:
echo(
echo(  !ENGINE! run --rm --network none !CARET!
echo(    --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges !CARET!
call :print_mounts
echo(    !ALCOVE_IMAGE! !CARET!
echo(    exchange --log-file=exchange.log /input/input.csv ./
echo(
echo(        It runs the exchange saved in the work folder over input.csv, asks
echo(        nothing, and has no network: it reaches only the folders above. To
echo(        run it on a schedule, see "Windows Task Scheduler" on this page:
echo(        https://alcoveproject.org/docs/CLI
echo(        The console needs a network for its web page. To limit what it can
echo(        reach, see "Restricting the container's outbound network access":
echo(        https://alcoveproject.org/docs/DEPLOYMENT
echo(
echo(        Signed receipts are optional: your signing key, a private key, signs a
echo(        receipt of each exchange, so others can check later what you and your
echo(        partner agreed. To keep the key in a folder of its own, mount that folder
echo(        at /run/signing and set signing.identity_file in alcove.yaml to its path.
echo(
echo(  WARN  Alcove writes an alcove-record-....keys.json file in the work folder.
echo(        It is not a result: it holds the keys to the exchange. Protect it as
echo(        you do the input data, and do not send it on with the matches.
echo(
echo(  WARN  Run one exchange at a time over a shared folder. A second one started
echo(        before the first has finished fails on both sides. Agree with your
echo(        partner who goes when.
if not "!FOLDERS!"=="2" goto pair_warned
echo(
echo(  WARN  An exchange over two folders keeps its files. In the console, choose
echo(        to keep every exchange file when you create the invitation.
:pair_warned
echo(
echo(  WARN  If a sync service (OneDrive, Dropbox, Egnyte, ShareFile) keeps the
echo(        folder in step with your partner, both sides must choose lockless
echo(        rendezvous in the console. See the troubleshooting page, "Synced
echo(        folders".
if not defined VOLUMES goto volumes_warned
echo(
echo(  WARN  !ENGINE_LABEL! keeps the share password in cleartext with the volume, where
echo(        '!ENGINE! volume inspect' shows it to anyone who can run !ENGINE_LABEL! on
echo(        this PC. When you are finished:
echo(
echo(            !ENGINE! volume rm!VOLUMES!
echo(
echo(        That does not remove every trace of the password, so retire or
echo(        rotate the account when the exchanges are done. The passwords page,
echo(        "Ending the exposure", says why.
:volumes_warned
echo(
echo(        To send this output to whoever is helping you, copy it out of this
echo(        window: right-click the title bar, then Edit ^> Select All, Edit ^>
echo(        Copy.
if not defined VOLUMES goto printed
echo(        Start the selection below the last Password: line. Command Prompt cannot
echo(        hide typing, so what you typed is still on screen.
:printed
endlocal

:done_ok
call :cleanup
endlocal
exit /b 0

rem ================================================================= failures
:no_ca_file
call :value "  FAIL  There is no file at " CA_FILE "."
call :note "Give -CaFile the path of the certificate authority file from your"
call :note "IT department, in PEM form."
goto fail_generic

:no_engine
if defined DOCKER_INSTALLED goto engine_not_answering
if defined PODMAN_INSTALLED goto engine_not_answering
call :bad "Neither docker nor podman is installed on this PC."
call :note "Install Docker Desktop, start it, and run this again."
goto fail_generic

:engine_not_answering
if not defined DOCKER_INSTALLED goto podman_not_answering
call :bad "Docker is installed but is not answering."
call :start_engine docker
echo(        "Access is denied" below means your account is not in the local
call :note "docker-users group, which an administrator has to add you to."
:podman_not_answering
if not defined PODMAN_INSTALLED goto engine_said
call :bad "Podman is installed but is not answering."
call :start_engine podman
:engine_said
echo(
if exist "%WORK%" type "%WORK%"
goto fail_generic

:windows_containers
call :bad "Docker Desktop is in Windows containers mode."
call :note "Alcove and these checks are Linux containers. In this mode the"
call :note "engine answers normally and then every container fails to start."
call :info ""
call :info "Right-click the Docker whale icon in the notification area and"
call :info "choose 'Switch to Linux containers...', then run this again."
goto fail_generic

:not_stamped
call :bad "This copy of the setup script did not come from a release."
call :note "It has no image digest, so it cannot tell"
call :note "which Alcove image the checks would run in,"
call :note "and it stops."
call :info ""
call :info "A release copy has the digest filled in. Download one from:"
call :info "    %ALCOVE_RELEASES_URL%"
call :info "or ask whoever in your organisation distributes Alcove for the"
call :info "copy they approved."
goto fail_generic

:bad_registry
call :bad "ALCOVE_IMAGE_REGISTRY is set to a value that is not a registry this"
call :note "script downloads from. Set it to docker.io or ghcr.io to use that"
call :note "registry alone, or remove it to try Docker Hub first and ghcr.io if"
call :note "that fails."
goto fail_generic

:no_download
call :note "Nothing was downloaded, and nothing about your file drop was tested."
call :note "Run this script again when you want to download the image."
goto fail_generic

:image_mismatch
echo(
call :bad "%PULL_MISMATCH_FROM% sent an image that does not match the pinned digest."
call :note "Nothing was run, and no other registry was tried: the image"
call :note "that arrived is not the one this script names. Send the"
call :note "message above to whoever in your organisation distributes"
call :note "Alcove. The troubleshooting page:"
call :info "%GUIDE_URL%"
goto fail_generic

:no_image
echo(
call :bad "Could not fetch the Alcove image the checks run in."
if defined ALCOVE_IMAGE_REGISTRY (
  call :note "ALCOVE_IMAGE_REGISTRY is set to %ALCOVE_IMAGE_REGISTRY%, so no other registry was tried."
) else (
  call :note "Both Docker Hub and ghcr.io were tried."
)
call :note "Nothing about your file drop has been tested yet -- this is"
call :note "%ENGINE_LABEL% being unable to reach its registry. A corporate proxy"
call :note "intercepting HTTPS is the usual cause. The troubleshooting page"
call :note "covers it under 'The image download fails with a certificate"
call :note "error' and, if the registry refused the request, 'The image"
call :note "download is refused':"
call :info "%GUIDE_URL%"
call :info ""
call :info "The checks run in the same image as the exchange itself, so"
call :info "nothing will run until %ENGINE_LABEL% can fetch it."
goto fail_generic

:cannot_use
call :bad "Could not use that path."
echo(
call :value "        " RESOLVE_REASON "."
call :info ""
call :info "Enter it as a drive letter path (Z:\Exchange) or a network path"
call :info "(\\server\share\folder). Copy it from the Explorer address bar."
goto fail_generic

:pair_nested
call :bad "These two folders cannot be used together."
call :note "The two folders are the same, or one is inside the other. Give two"
call :note "separate folders, side by side."
goto fail_generic

:pair_same_name
call :bad "These two folders cannot be used together."
call :note "The two folders need names of their own that differ, because the"
call :note "invitation tells your partner each name. Rename one, or give a named"
call :note "folder in place of a drive."
goto fail_generic

:helper_failed
call :helper_said
goto fail_generic

:fail_volumes
rem Only the volumes this run made: one it was told to keep is left alone.
if defined MADE1 set WORDS=volume rm "%VOLUME1%"
if defined MADE1 call :engine
if defined MADE2 set WORDS=volume rm "%VOLUME2%"
if defined MADE2 call :engine
goto fail_generic

:fail_generic
if defined MARKED1 call :marker_left LOCATION1
if defined MARKED2 call :marker_left LOCATION2
call :cleanup
endlocal
exit /b 1

rem ================================================================= printing

rem Every one of these opens with "echo(" rather than "echo ". With a plain
rem "echo ", an empty argument leaves the command with nothing to print and it
rem reports the echo setting instead -- "ECHO is off." appears in the middle of
rem the guidance wherever a blank line was meant. A redirection character in
rem the text would redirect rather than print.
:head
echo(
echo ========================================================================
echo(%~1
echo ========================================================================
exit /b 0

:good
echo(  OK    %~1
exit /b 0

:bad
echo(  FAIL  %~1
exit /b 0

:warn
echo(  WARN  %~1
exit /b 0

:note
echo(        %~1
exit /b 0

:info
echo(        %~1
exit /b 0

:value
rem Prints %1, the value of the variable %2 names, and %3. A folder's name goes
rem through here, because "call" and "echo" change a "%%", "^" or "&" in it.
setlocal enabledelayedexpansion
echo(%~1!%~2!%~3
endlocal
exit /b 0

:print_mounts
rem The mounts both printed commands share. Called with delayed expansion on.
echo(    -v "!WORK_FOLDER!:/work" !CARET!
echo(    -v "!INPUT_FOLDER!:/input:ro" !CARET!
echo(    -v "!SOURCE1!:/rendezvous" !CARET!
if defined SOURCE2 echo(    -v "!SOURCE2!:/rendezvous-out" !CARET!
exit /b 0

:ask
rem Puts the question %1 until it gets a yes or a no. %2 is what Enter means.
rem Exits 0 for yes and 1 for no.
set "ANSWER="
set /p "ANSWER=%~1 "
if not defined ANSWER set "ANSWER=%~2"
rem A double quote in the answer would unbalance the ones below.
set "ANSWER=%ANSWER:"=%"
if /i "%ANSWER%"=="y"   exit /b 0
if /i "%ANSWER%"=="yes" exit /b 0
if /i "%ANSWER%"=="n"   exit /b 1
if /i "%ANSWER%"=="no"  exit /b 1
call :note "Answer y or n."
goto ask

:marker_left
echo(
call :info "The test file %MARKER_NAME% may still be in"
call :value "        " %1 ". Delete it if you do not run this script again."
exit /b 0

:cleanup
call :clear_check_env
if exist "%WORK%" del /q "%WORK%" >nul 2>&1
exit /b 0

:clear_check_env
for %%v in (SERVER SHARE PATH USER DOMAIN PASS DIALECT MARKER TOKEN) do set "SMB_%%v="
set "PASS1="
set "PASS2="
exit /b 0

rem =============================================================== the engine

:show_command
rem Prints the engine command in WORDS.
setlocal enabledelayedexpansion
echo(  ^> !ENGINE! !WORDS!
endlocal
exit /b 0

:engine
rem Shows the engine command in WORDS and runs it, with everything it prints in
rem the file OUT names. WORDS is a variable and not arguments to this
rem subroutine, because "call" would change a "%%" or a "^" in a folder's name.
call :show_command
%ENGINE% %WORDS% >"%OUT%" 2>&1
exit /b %errorlevel%

:engine_version
rem docker is asked its server's OS and version, which the Windows-containers
rem check reads; podman a bare "version", as the PowerShell script asks it.
set WORDS=version
if "%ENGINE%"=="docker" set WORDS=version --format "{{.Server.Os}} {{.Server.Version}}"
call :engine
exit /b %errorlevel%

:check_stamp
rem Exits 0 when ALCOVE_IMAGE_DIGEST is a digest a release stamped: sha256: and
rem 64 hex digits, the length read off the 71st character being there and the
rem 72nd not. Established positively rather than by looking for the
rem placeholder, so a half-applied stamp is refused on the same branch as none.
if not "%ALCOVE_IMAGE_DIGEST:~0,7%"=="sha256:" exit /b 1
if "%ALCOVE_IMAGE_DIGEST:~70,1%"=="" exit /b 1
if not "%ALCOVE_IMAGE_DIGEST:~71%"=="" exit /b 1
set "STAMP_HEX=%ALCOVE_IMAGE_DIGEST:~7%"
set "STAMP_OTHER="
for /f "delims=0123456789abcdef" %%c in ("%STAMP_HEX%") do set "STAMP_OTHER=%%c"
if defined STAMP_OTHER exit /b 1
exit /b 0

:inspect_image
rem %1 = a repository. Sets ALCOVE_IMAGE to the pinned reference in it when this
rem PC already has that image and no earlier repository did.
if defined ALCOVE_IMAGE exit /b 0
set WORDS=image inspect %~1@%ALCOVE_IMAGE_DIGEST%
call :engine
if not errorlevel 1 set "ALCOVE_IMAGE=%~1@%ALCOVE_IMAGE_DIGEST%"
exit /b 0

:pull_image
rem %1 = a repository. Downloads the pinned digest from it, unless an earlier
rem repository gave the image or sent one that did not match. A failed download
rem shows what the engine said and leaves the next repository to try; one whose
rem output names a mismatch sets PULL_MISMATCH_FROM, which stops the rest. The
rem phrases are the ones Setup-AlcoveFileDrop.ps1 reads, and have not been seen
rem from a real engine refusing a mismatched image.
if defined ALCOVE_IMAGE exit /b 0
if defined PULL_MISMATCH_FROM exit /b 0
set "PULL_FROM=%~1"
for /f "tokens=1 delims=/" %%g in ("%~1") do set "PULL_FROM=%%g"
if "%PULL_FROM%"=="docker.io" set "PULL_FROM=Docker Hub"
if defined PULL_FAILED_FROM call :warn "Could not download from %PULL_FAILED_FROM%; downloading the same image from %PULL_FROM% instead."
set WORDS=pull --quiet %~1@%ALCOVE_IMAGE_DIGEST%
call :engine
if errorlevel 1 goto pull_image_failed
set "ALCOVE_IMAGE=%~1@%ALCOVE_IMAGE_DIGEST%"
exit /b 0
:pull_image_failed
echo(
type "%WORK%"
set "PULL_FAILED_FROM=%PULL_FROM%"
findstr /i /c:"did not match" /c:"digest mismatch" /c:"verification failed" /c:"unexpected commit digest" "%WORK%" >nul 2>&1
if not errorlevel 1 set "PULL_MISMATCH_FROM=%PULL_FROM%"
exit /b 0

:start_engine
rem %1 = the engine. How to start it, for every message about one not
rem answering. Echoed rather than passed to :note, whose quoted argument
rem cannot hold the quotes around the podman command.
if not "%~1"=="podman" goto start_docker
echo(        Start the Podman machine with "podman machine start", and run
echo(        this script again.
exit /b 0
:start_docker
call :note "Start Docker Desktop, wait for the whale icon to stop animating,"
call :note "and run this script again."
exit /b 0

:show_safely
rem Docker echoes the whole option string back in several of its errors, and
rem that string carries the password. Lines mentioning it are dropped rather
rem than masked: cmd has no way to substitute inside a variable that may itself
rem contain the characters cmd parses.
findstr /v /i /c:"password=" "%WORK%"
findstr /i /c:"password=" "%WORK%" >nul 2>&1
if not errorlevel 1 (
  call :note "(a line naming the mount options was withheld: it contains the"
  call :note "password in the clear)"
)
exit /b 0

:doctor_outcome
rem What to read after the checks' own lines. %1 = their exit code, not 0. The
rem engine keeps 125 and above for a container it could not start.
echo(
if %~1 GEQ 125 (
  call :bad "%ENGINE_LABEL% could not start the container (exit %~1)."
  call :note "Nothing was tested; the message above says why."
  call :note "If it says %ENGINE_LABEL% is not running:"
  call :start_engine %ENGINE%
  exit /b 0
)
if "%~1"=="78" (
  call :info "The troubleshooting page explains each of these in more detail:"
  call :info "%GUIDE_URL%"
  exit /b 0
)
if "%~1"=="69" (
  call :info "Follow the ACTION line above, then run this again."
  exit /b 0
)
if "%~1"=="64" (
  call :bad "The checks refused a value they were given, so nothing was tested."
  call :note "The line above names the value. SMB_SERVER is the server,"
  call :note "SMB_SHARE the share, SMB_PATH the folder within it, and SMB_USER"
  call :note "the username; correct the one it names and run this again."
  call :note "Any other name is a value this script set, not one you typed:"
  call :note "report it as a problem with this script."
  exit /b 0
)
call :engine_version
if errorlevel 1 (
  call :bad "%ENGINE_LABEL% stopped during the checks."
  call :start_engine %ENGINE%
  exit /b 0
)
call :bad "The checks ended with exit %~1, which this script does not know."
call :note "Nothing was established about your file drop. Look for a newer"
call :note "copy of this script wherever you downloaded it."
exit /b 0

rem ============================================================== the folders

:resolve_folder
rem Reads RAW, a path as File Explorer shows it. Sets KIND to Local with
rem LOCATION, or to Network with SERVER, SHARE, SUBPATH and WINDOWS_PATH. Exits
rem 1 with RESOLVE_REASON for a path it cannot use.
rem
rem A DFS path is not resolved, because Windows gives no reliable way to read
rem its target here. The confirmation step covers it.
set "RESOLVE_REASON=Empty path"
if not defined RAW exit /b 1
:raw_leading_space
if not "%RAW:~0,1%"==" " goto raw_trailing_space
set "RAW=%RAW:~1%"
if not defined RAW exit /b 1
goto raw_leading_space
:raw_trailing_space
if not "%RAW:~-1%"==" " goto raw_slashes
set "RAW=%RAW:~0,-1%"
goto raw_trailing_space
:raw_slashes
rem Windows accepts either slash; what follows sees one.
set "RAW=%RAW:/=\%"
:raw_trailing_slash
if not "%RAW:~-1%"=="\" goto raw_trimmed
set "RAW=%RAW:~0,-1%"
if not defined RAW exit /b 1
goto raw_trailing_slash
:raw_trimmed
set "RESOLVE_REASON=Could not interpret '%RAW%'"
if "%RAW:~0,2%"=="\\" goto resolve_network
if not "%RAW:~1,1%"==":" exit /b 1

set "DL=%RAW:~0,1%"
set "REST=%RAW:~2%"
if not defined REST goto rest_known
if "%REST:~0,1%"=="\" set "REST=%REST:~1%"
:rest_known
call :resolve_mapped "%DL%" MAPPED
if defined MAPPED goto resolve_drive

rem Not a mapping this session can see. Establish what the letter is
rem positively rather than inferring a local folder from the absence of one --
rem reporting a network drive as local sends the operator off to mount a path
rem that does not exist.
echo(  ^> fsutil fsinfo drivetype %DL%:
set "DKIND="
for /f "tokens=2 delims=-" %%k in ('fsutil fsinfo drivetype %DL%: 2^>nul') do set "DKIND=%%k"
set "KIND=Local"
set "WINDOWS_PATH="
set "LOCATION=%RAW:\=/%"
echo %DKIND% | findstr /i /c:"Fixed" /c:"Removable" >nul 2>&1
if not errorlevel 1 exit /b 0
set "RESOLVE_REASON=%DL%: is a network drive but Windows will not say what it maps to. Run 'net use' in this window and pass the answer with -Server and -Share"
echo %DKIND% | findstr /i /c:"Remote" >nul 2>&1
if not errorlevel 1 exit /b 1
set "RESOLVE_REASON=There is no %DL%: drive on this PC. If it is a network drive that is not connected right now, open it in File Explorer first, then run the script again. A window opened with 'Run as administrator' does not see the drives you mapped as yourself"
exit /b 1

:resolve_drive
rem Said once per letter, since a pair of folders is often on one drive.
if not defined SAID_%DL% call :value "  OK    %DL%: is mapped to " MAPPED
set "SAID_%DL%=1"
set "RAW=%MAPPED%"
if defined REST set "RAW=%MAPPED%\%REST%"

:resolve_network
set "SERVER="
set "SHARE="
set "SUBPATH="
for /f "tokens=1,2,* delims=\" %%a in ("%RAW%") do (
  set "SERVER=%%a"
  set "SHARE=%%b"
  set "SUBPATH=%%c"
)
if not defined SHARE (
  set "RESOLVE_REASON='%RAW%' names a server but no share. Include the share as well, as in \\%SERVER%\exchange"
  exit /b 1
)
set "KIND=Network"
set "WINDOWS_PATH=%RAW%"
exit /b 0

:resolve_mapped
rem %1 = drive letter, %2 = name of the variable to receive the UNC root.
rem
rem net use reads the drive table of the logon session it runs in, so it does
rem not see a drive mapped by a different session -- which is what makes an
rem elevated window blind to the operator's own mappings.
rem
rem The line is found by its "\\" prefix rather than by the words "Remote
rem name", which are translated on a localised Windows.
setlocal enabledelayedexpansion
echo(  ^> net use %~1:
set "FOUND="
for /f "tokens=1,2,*" %%a in ('net use "%~1:" 2^>nul') do (
  if not defined FOUND (
    set "CAND=%%c"
    if "!CAND:~0,2!"=="\\" set "FOUND=!CAND!"
  )
)
endlocal & set "%~2=%FOUND%"
exit /b 0

:keep_folder
rem Files the folder just read as folder %1. LOCATION is where it is, in the one
rem form the script compares and names by: //server/share/folder, or C:/folder.
rem NAME is its last part, which the console puts in the invitation. DEVICE is
rem what a volume of its own would mount.
if not "%KIND%"=="Network" goto keep_name
if defined WINDOWS_PATH set "TO_CONFIRM=1"
set "LOCATION=//%SERVER%/%SHARE%"
if not defined SUBPATH goto keep_name
rem Only -SubPath, which is for folder 1, loses the spaces around it. In a
rem folder read from a path, a space after a slash is part of a name.
if not "%~1/%SUBPATH_GIVEN%"=="1/1" goto subpath_slashes
:subpath_leading_space
if not "%SUBPATH:~0,1%"==" " goto subpath_trailing_space
set "SUBPATH=%SUBPATH:~1%"
if not defined SUBPATH goto keep_name
goto subpath_leading_space
:subpath_trailing_space
if not "%SUBPATH:~-1%"==" " goto subpath_slashes
set "SUBPATH=%SUBPATH:~0,-1%"
goto subpath_trailing_space
:subpath_slashes
set "SUBPATH=%SUBPATH:\=/%"
:subpath_leading_slash
if not "%SUBPATH:~0,1%"=="/" goto subpath_trailing_slash
set "SUBPATH=%SUBPATH:~1%"
if not defined SUBPATH goto keep_name
goto subpath_leading_slash
:subpath_trailing_slash
if not "%SUBPATH:~-1%"=="/" goto subpath_trimmed
set "SUBPATH=%SUBPATH:~0,-1%"
goto subpath_trailing_slash
:subpath_trimmed
set "LOCATION=%LOCATION%/%SUBPATH%"
:keep_name
set "NAME="
set "TAIL=%LOCATION%"
:keep_name_next
for /f "eol=/ tokens=1,* delims=/" %%a in ("%TAIL%") do (
  set "NAME=%%a"
  set "TAIL=%%b"
)
if defined TAIL goto keep_name_next
rem A drive root has no name a partner could match.
if "%NAME:~1%"==":" set "NAME="
set "KIND%~1=%KIND%"
set "SERVER%~1=%SERVER%"
set "SHARE%~1=%SHARE%"
set "SUBPATH%~1=%SUBPATH%"
set "WINDOWS_PATH%~1=%WINDOWS_PATH%"
set "LOCATION%~1=%LOCATION%"
set "DEVICE%~1=%LOCATION%"
set "NAME%~1=%NAME%"
exit /b 0

:use_folder
rem Sets the names without a number to what folder %1 has.
call set "KIND=%%KIND%~1%%"
call set "SERVER=%%SERVER%~1%%"
call set "SHARE=%%SHARE%~1%%"
call set "SUBPATH=%%SUBPATH%~1%%"
call set "WINDOWS_PATH=%%WINDOWS_PATH%~1%%"
call set "LOCATION=%%LOCATION%~1%%"
call set "DEVICE=%%DEVICE%~1%%"
call set "WITHIN=%%WITHIN%~1%%"
exit /b 0

:compare_folders
rem Sets SHARED to the leading folders the two locations have in common,
rem SHARED_COUNT to how many, and REST1 and REST2 to what follows in each. An
rem empty REST is a folder that is the other one, or holds it.
set "SHARED="
set "SHARED_COUNT=0"
set "REST1=%LOCATION1%"
set "REST2=%LOCATION2%"
:compare_next
if not defined REST1 exit /b 0
if not defined REST2 exit /b 0
for /f "eol=/ tokens=1,* delims=/" %%a in ("%REST1%") do (
  set "HEAD1=%%a"
  set "TAIL1=%%b"
)
for /f "eol=/ tokens=1,* delims=/" %%a in ("%REST2%") do (
  set "HEAD2=%%a"
  set "TAIL2=%%b"
)
if /i not "%HEAD1%"=="%HEAD2%" exit /b 0
set "SHARED=%SHARED%/%HEAD1%"
set /a SHARED_COUNT+=1
set "REST1=%TAIL1%"
set "REST2=%TAIL2%"
goto compare_next

:describe_folder
call :use_folder %1
echo(
if "%FOLDERS%/%~1"=="2/1" echo The folder your partner writes into:
if "%FOLDERS%/%~1"=="2/2" echo The folder you write into:
if "%KIND%"=="Local" goto describe_local
if not defined WINDOWS_PATH goto describe_share
if exist "%WINDOWS_PATH%" goto describe_share
call :value "  WARN  Windows cannot open " WINDOWS_PATH " either."
call :note "The checks below will probably fail. Confirm the path opens in"
call :note "File Explorer before reading too much into what they say."
:describe_share
if not defined SUBPATH set "SUBPATH=(share root)"
call :value "  OK    Server:       " SERVER
call :value "  OK    Share:        " SHARE
call :value "  OK    Subdirectory: " SUBPATH
exit /b 0
:describe_local
set "LOCAL_PATH=%LOCATION:/=\%"
call :value "  OK    " LOCAL_PATH " is on this PC, so it needs no volume."
if not exist "%LOCAL_PATH%\" call :warn "It does not exist yet. Create it before you run Alcove."
exit /b 0

rem ====================================== the credentials and the share's checks

:check_share
rem Parts 2 and 3 for folder %1: the credentials, once for each server, and the
rem image's own checks of the share. Exits 1 having said why, and 2 when the
rem operator does not want test files written.
call :use_folder %1
if /i "%CREDENTIAL_SERVER%"=="%SERVER%" goto share_checks
set "SMB_USER=%GIVEN_USER%"
set "SMB_DOMAIN=%GIVEN_DOMAIN%"
set "ASK_DOMAIN=1"
if defined DOMAIN_GIVEN set "ASK_DOMAIN="
:share_credentials
call :head "Part 2: credentials for the file server %SERVER%"
call :read_credentials
if errorlevel 1 exit /b 1
set "CREDENTIAL_SERVER=%SERVER%"

:share_checks
call :head "Part 3: testing the share from inside a container"
if defined WRITE_AGREED goto write_agreed
echo The checks write small test files to the shared folder and remove
echo them. Your partner may see them for a moment.
call :ask "Write test files to the shared folder? [Y/n]:" y
if errorlevel 1 (
  call :note "Nothing was written to the shared folder, and no volume was made."
  exit /b 2
)
set "WRITE_AGREED=1"
:write_agreed

rem Every value reaches the checks by name from the environment, so this
rem command line does not hold the password.
set "SMB_SERVER=%SERVER%"
set "SMB_SHARE=%SHARE%"
set "SMB_PATH=%SUBPATH%"
call :value "Checking " LOCATION ". This takes a moment, and"
echo everything the checks found is printed together when they finish.
set WORDS=run --rm --env SMB_SERVER --env SMB_SHARE --env SMB_PATH --env SMB_USER --env SMB_DOMAIN --env SMB_PASS --env SMB_DIALECT --env SMB_MARKER --env SMB_TOKEN %ALCOVE_IMAGE% doctor probe
call :engine
set "PROBE_RC=%errorlevel%"
echo(
call :show_safely
if "%PROBE_RC%"=="0" goto share_passed
call :doctor_outcome %PROBE_RC%
if not "%PROBE_RC%"=="78" exit /b 1

rem A wrong password tried again is one more failed sign-in, and a handful of
rem those lock an account out, so no is the default.
echo(
call :ask "Enter the username and password again and run the checks again? [y/N]:" n
if errorlevel 1 exit /b 1
set "SMB_USER="
set "SMB_DOMAIN="
set "ASK_DOMAIN=1"
goto share_credentials

:share_passed
rem The volume takes the account that passed for this share; a later share on
rem the server may need another. A pair on one share has one volume.
set "OWNER=%~1"
if defined ONE_MOUNT set "OWNER=1"
set "USER%OWNER%=%SMB_USER%"
set "DOMAIN%OWNER%=%SMB_DOMAIN%"
set "PASS%OWNER%=%SMB_PASS%"
if not defined SKIP_VOLUME_TEST set "MARKED%~1=1"
exit /b 0

:read_credentials
rem Asks for what SMB_USER does not hold yet, for the domain when ASK_DOMAIN is
rem set, and for the password, and has the image look the password over. Exits 1
rem having said why for an answer that cannot be used.
echo These are the credentials the CONTAINER will use to reach the share.
echo It cannot borrow your Windows sign-in, so it needs a username and
echo password of its own.
echo(
call :warn "Prefer an account scoped to this share, or one you are prepared to"
call :note "retire. The password is kept in cleartext in the volume metadata"
call :note "and is put on a command line while the volume is created."
call :note "Do not use a domain administrator account, and do not use one whose"
call :note "password protects anything else you care about."
call :info ""
call :info "See the passwords page, 'Where the password ends up'."
echo(

if not defined SMB_USER set /p "SMB_USER=Username: "
if defined ASK_DOMAIN set /p "SMB_DOMAIN=Domain (press Enter if you do not have one): "
rem No Windows account name has a double quote, and one typed around the name
rem would end the quoted mount options early.
if not defined SMB_DOMAIN goto domain_read
set "SMB_DOMAIN=%SMB_DOMAIN:"=%"
:domain_read
if not defined SMB_USER goto no_username
set "SMB_USER=%SMB_USER:"=%"
if not defined SMB_USER goto no_username
call :split_username

rem The password is read straight into the variable the container inherits, and
rem is expanded into no command line before the volume is created. cmd
rem re-parses whatever an expansion produces, so outside quotes a password
rem containing "&" or ">" would end the command and abort the script mid-run.
set "SMB_PASS="
call :warn "Command Prompt cannot hide typing, so the password will be visible"
call :note "on screen as you type it. Close this window when you are finished,"
call :note "or clear it with the cls command."
echo(
set /p "SMB_PASS=Password: "
echo(

call :run_helper
if errorlevel 1 (
  call :helper_said
  exit /b 1
)
if "%VERDICT%"=="EMPTY" goto pw_empty
if "%VERDICT%"=="COMMA" goto pw_comma
if "%VERDICT%"=="QUOTE" goto pw_quote
if "%PWWARN%"=="LEADSPACE" (
  call :warn "That password begins with a space."
  call :note "The credentials file the checks use drops leading spaces, so it will"
  call :note "be tried without one and reported as a wrong password. If the checks"
  call :note "below say LOGON_FAILURE, that is why, and it is not your mistake."
)
exit /b 0

:no_username
call :bad "No username entered."
call :note "The container signs in to the share with a username of its own."
call :note "Run this again and enter one."
exit /b 1

:pw_empty
call :bad "No password entered."
call :note "If you never type a password when opening this folder in Explorer,"
call :note "Windows signs you in automatically and this approach may not work at"
call :note "all. Read the troubleshooting page, 'The share never asks for a"
call :note "password', first."
exit /b 1

:pw_comma
call :bad "That password contains a comma, which a volume cannot take."
call :note "Mount options are separated by commas, so the password is cut off at"
call :note "the first one and the mount fails with 'invalid argument'. There is"
call :note "no way to quote or escape it, here or by hand."
call :info ""
call :info "Use an account whose password has no comma. The troubleshooting"
call :info "page has a ready-made request for one, under 'What to ask your IT"
call :info "department for'."
exit /b 1

:pw_quote
call :bad "That password contains a double quote, which cannot be carried here."
call :note "The mount options go to %ENGINE_LABEL% as one quoted argument, and a quote"
call :note "inside the password ends that argument early: %ENGINE_LABEL% then reads the"
call :note "rest as separate words and creates an unnamed volume instead of the"
call :note "one asked for. Refusing now avoids leaving that stray behind."
call :info ""
call :info "Use an account whose password has no double quote. The"
call :info "troubleshooting page has a ready-made request for one, under"
call :info "'What to ask your IT department for'."
exit /b 1

:run_helper
rem Runs cmd_alcove-credcheck.sh in the image. It gives VERDICT and PWWARN for
rem SMB_PASS, the run's one SMB_TOKEN, and the volume names made from LOCATION1
rem and LOCATION2: cmd can neither inspect a password safely nor make a name's
rem SHA-256 digits. The entrypoint is overridden with sh here and nowhere else.
rem "tr -d '\r'" is for a CRLF copy from a checkout with core.autocrlf on.
set "VERDICT="
set "VOLUME_FROM_ALL="
set WORDS=run --rm -i --env SMB_PASS --env LOCATION1 --env LOCATION2 --entrypoint sh %ALCOVE_IMAGE% -c "tr -d '\r' | sh" ^<"%SCRIPT_DIR%cmd_alcove-credcheck.sh"
call :engine
if errorlevel 1 exit /b 1
for /f "usebackq tokens=1,* delims==" %%a in ("%WORK%") do (
  if "%%a"=="VERDICT"         set "VERDICT=%%b"
  if "%%a"=="WARN"            set "PWWARN=%%b"
  if "%%a"=="TOKEN"           if not defined SMB_TOKEN set "SMB_TOKEN=%%b"
  if "%%a"=="VOLUME_FROM1"    set "VOLUME_FROM1=%%b"
  if "%%a"=="VOLUME_FROM2"    set "VOLUME_FROM2=%%b"
  if "%%a"=="VOLUME_FROM_ALL" set "VOLUME_FROM_ALL=%%b"
)
if not defined VERDICT exit /b 1
if not defined VOLUME_FROM_ALL exit /b 1
exit /b 0

:helper_said
call :bad "Could not run the Alcove image."
call :note "Nothing about your file drop has been tested. This is %ENGINE_LABEL% failing"
call :note "to run the image, not a verdict about your share."
echo(
if exist "%WORK%" type "%WORK%"
exit /b 0

:split_username
rem A username typed as DOMAIN\user, the way Windows shows a sign-in, is split
rem in two as the PowerShell script splits it, a domain typed at its own prompt
rem taking precedence. The checks in part 3 accept either form, but the volume
rem hands the username to the mount as it stands, and the server refuses a
rem sign-in by that name.
if "%SMB_USER:~0,1%."=="\." exit /b 0
set "SPLIT_USER=%SMB_USER:*\=%"
if "%SPLIT_USER%"=="%SMB_USER%" exit /b 0
if not defined SPLIT_USER exit /b 0
set "SPLIT_DOMAIN="
for /f "tokens=1 eol=\ delims=\" %%d in ("%SMB_USER%") do set "SPLIT_DOMAIN=%%d"
if not defined SMB_DOMAIN set "SMB_DOMAIN=%SPLIT_DOMAIN%"
set "SMB_USER=%SPLIT_USER%"
setlocal enabledelayedexpansion
echo(        Using domain '!SMB_DOMAIN!' and username '!SMB_USER!'.
endlocal
exit /b 0

rem ============================================================== the volumes

:mount_version
rem smbclient's SMB3 is 3.1.1, not 3.0, so the mount asks for the version the
rem checks used.
set "VERS="
if /i "%DIALECT%"=="SMB3" set "VERS=3.1.1"
if /i "%DIALECT%"=="SMB2" set "VERS=2.1"
if /i not "%DIALECT%"=="NT1" exit /b 0
set "VERS=1.0"
call :warn "The %ENGINE_LABEL% VM kernel is built without SMB1, so the mount below"
call :note "will be refused however well the checks went. -Dialect NT1 is"
call :note "useful for diagnosis only. If the server speaks nothing newer,"
call :note "ask IT for a scheduled mirror to a local folder instead -- the"
call :note "troubleshooting page has the request, under 'What to ask"
call :note "your IT department for'."
exit /b 0

:look_up_volume
rem What this PC has under the name VOLUME: HELD is empty, "share" with its
rem device in HELD_DEVICE, or "other". Existence comes from the volume list, not
rem from the inspection's exit code: an inspection that fails for any other
rem reason would otherwise read as "no such volume". Exits 1, having said why,
rem when the volumes cannot be listed.
set "HELD="
set "HELD_DEVICE="
set WORDS=volume ls --quiet
call :engine
if errorlevel 1 goto volume_list_failed
for /f "usebackq delims=" %%v in ("%WORK%") do if "%%v"=="%VOLUME%" set "HELD=other"
if not defined HELD exit /b 0
set WORDS=volume inspect --format "{{.Driver}} {{.Options.type}} {{.Options.device}}" "%VOLUME%"
call :engine
if errorlevel 1 exit /b 0
rem The engine answers in UTF-8, and "for /f" reads a file in the window's code
rem page, so that is changed for this one read and put back. It is left alone
rem where chcp does not give a number to put back.
set "CODE_PAGE="
for /f "tokens=2 delims=:." %%c in ('"%SystemRoot%\System32\chcp.com" ^<nul') do set "CODE_PAGE=%%c"
for /f "delims=0123456789 " %%c in ("%CODE_PAGE%") do set "CODE_PAGE="
if defined CODE_PAGE "%SystemRoot%\System32\chcp.com" 65001 <nul >nul 2>&1
for /f "usebackq tokens=1,2,*" %%a in ("%WORK%") do if "%%a %%b"=="local cifs" (
  set "HELD=share"
  set "HELD_DEVICE=%%c"
)
if defined CODE_PAGE "%SystemRoot%\System32\chcp.com" %CODE_PAGE% <nul >nul 2>&1
if not defined HELD_DEVICE goto volume_looked_up
rem A double quote would unbalance the ones around it where it is compared.
set "HELD_DEVICE=%HELD_DEVICE:"=%"
:volume_looked_up
exit /b 0

:volume_list_failed
call :bad "The volumes on this PC could not be listed."
echo(
type "%WORK%"
echo(
call :note "If the message above says %ENGINE_LABEL% is not running:"
call :start_engine %ENGINE%
exit /b 1

:make_volume
rem Names and makes the volume for folder %1, leaving its name in VOLUME%1.
rem Without -VolumeName that is alcove-sync where this PC has one for the same
rem share, and otherwise the name made from the share, or from both folders of a
rem pair on one share. Exits 1, having said why, when there is no volume.
call :use_folder %1
if not defined VOLUME_NAME goto name_from_share
set "VOLUME=%VOLUME_NAME%"
if "%~1/%KIND1%"=="2/Network" set "VOLUME=%VOLUME_NAME%-outbound"
goto volume_named
:name_from_share
set "VOLUME=alcove-sync"
call :look_up_volume
if errorlevel 1 exit /b 1
if "%HELD%"=="share" if /i "%HELD_DEVICE%"=="%DEVICE%" goto volume_named
call set "VOLUME=%%VOLUME_FROM%~1%%"
if defined ONE_MOUNT set "VOLUME=%VOLUME_FROM_ALL%"
:volume_named
set "VOLUME%~1=%VOLUME%"
set "SOURCE%~1=%VOLUME%"
set "VOLUMES=%VOLUMES% %VOLUME%"

call :look_up_volume
if errorlevel 1 exit /b 1
if not defined HELD goto create_volume
if "%HELD%"=="other" goto volume_not_ours

set "DEFAULT=n"
set "CHOICES=[y/N]"
set "SAME_SHARE="
if not defined HELD_DEVICE set "SAME_SHARE=1"
if /i "%HELD_DEVICE%"=="%DEVICE%" set "SAME_SHARE=1"
if defined SAME_SHARE goto same_share
call :value "  WARN  The volume '%VOLUME%' was made for the share " HELD_DEVICE "."
call :value "        Replacing it with one for " DEVICE " stops anything"
call :note "that uses it for the other share."
goto ask_replace

:same_share
if not defined VERS goto same_version
rem The options hold the password, so they go to findstr and to no file.
set WORDS=volume inspect --format "{{.Options.o}}" "%VOLUME%"
call :show_command
%ENGINE% %WORDS% 2>nul | findstr /c:",vers=%VERS%" >nul
if not errorlevel 1 goto same_version
set "DEFAULT=y"
set "CHOICES=[Y/n]"
echo The volume '%VOLUME%' for this share is already on this PC, and
echo its SMB version differs from the %VERS% this run asks for.
echo Replace it to use the version you asked for.
goto ask_replace
:same_version
echo The volume '%VOLUME%' for this share is already on this PC.
echo Replace it if the username or password has changed.

:ask_replace
call :ask "Replace the volume '%VOLUME%'? %CHOICES%:" %DEFAULT%
if not errorlevel 1 goto replace_volume
if defined SAME_SHARE (
  call :good "Using the volume '%VOLUME%' as it is."
  exit /b 0
)
call :note "The volume was left as it is. To make another for this share, run"
call :note "this script again without -VolumeName, or with a different name."
exit /b 1

:replace_volume
rem docker volume create on a name in use exits 0 and keeps the old options, so
rem the volume is removed first.
set WORDS=volume rm "%VOLUME%"
call :engine
if errorlevel 1 goto volume_rm_failed
call :info "Replaced the existing '%VOLUME%' volume."

:create_volume
call :value "Creating volume '%VOLUME%' for " DEVICE

rem Alcove runs in the container as uid 1000, and a Windows file server gives
rem the mount no owner to read. Without uid and gid, every write is refused.
rem
rem The options are one quoted argument. Measured against docker: quoting
rem carries "&", "|", ">", "%%", "^", ";", "(" and a space through intact. A
rem double quote is the one character that cannot be carried, which is why the
rem password check refuses it. uid and gid come last, because a backslash at
rem the end of the domain would otherwise escape the closing quote.
call set "CREATE_USER=%%USER%~1%%"
call set "CREATE_DOMAIN=%%DOMAIN%~1%%"
if "%~1"=="1" set "SMB_PASS=%PASS1%"
if "%~1"=="2" set "SMB_PASS=%PASS2%"
set "AFTER_PASSWORD="
if defined CREATE_DOMAIN set "AFTER_PASSWORD=,domain=%CREATE_DOMAIN%"
if defined VERS set "AFTER_PASSWORD=%AFTER_PASSWORD%,vers=%VERS%"
set "AFTER_PASSWORD=%AFTER_PASSWORD%,uid=1000,gid=1000"
set CREATE=volume create --driver local --opt type=cifs --opt "device=%DEVICE%"
set WORDS=%CREATE% --opt "o=username=%CREATE_USER%,password=<password removed>%AFTER_PASSWORD%" "%VOLUME%"
call :show_command
%ENGINE% %CREATE% --opt "o=username=%CREATE_USER%,password=%SMB_PASS%%AFTER_PASSWORD%" "%VOLUME%" >"%WORK%" 2>&1
if errorlevel 1 goto volume_create_failed
set "MADE%~1=1"
call :good "Volume created. It is mounted the first time it is used."
exit /b 0

:volume_not_ours
call :bad "A volume called '%VOLUME%' already exists and was not"
call :note "made by this script -- it is not a network-share volume. It has"
call :note "been left alone; removing it could destroy data belonging to"
call :note "something else on this PC."
call :info ""
call :info "Run this script again with -VolumeName set to another name, or remove"
call :info "that volume yourself if you are certain: %ENGINE% volume rm %VOLUME%"
exit /b 1

:volume_rm_failed
call :bad "Could not replace the existing '%VOLUME%' volume."
echo(
call :show_safely
echo(
call :note "A container is probably still using it. Stop any exchange that is"
call :note "running, then try again: %ENGINE% ps"
exit /b 1

:volume_create_failed
call :bad "Could not create the volume."
echo(
call :show_safely
exit /b 1

:check_volume
rem The checks again for folder %1, over the real mount. SMB_MARKER and
rem SMB_TOKEN are still set from part 3, which is what shows that the volume and
rem those checks reached the same folder. Exits 1 having said why.
call :use_folder %1
call set "VOLUME=%%VOLUME%~1%%"
set "SUFFIX="
if "%~1"=="2" if not defined ONE_MOUNT set "SUFFIX=-out"
echo Mounting '%VOLUME%' and running the checks over it...
set WORDS=run --rm --env SMB_MARKER --env SMB_TOKEN -v "%VOLUME%:/rendezvous%SUFFIX%" %ALCOVE_IMAGE% doctor mount "/rendezvous%SUFFIX%%WITHIN%"
call :engine
set "VOL_RC=%errorlevel%"
echo(
call :show_safely
if "%VOL_RC%"=="0" (
  set "MARKED%~1="
  exit /b 0
)
if %VOL_RC% GEQ 125 (
  call :mount_refused
) else (
  call :doctor_outcome %VOL_RC%
)
set "MADE=%MADE1%"
if "%~1"=="2" if not defined ONE_MOUNT set "MADE=%MADE2%"
if defined MADE exit /b 1
call :info ""
call :info "You kept the volume '%VOLUME%' as it was. If its username or"
call :info "password is out of date, or you are trying a -Dialect it was not made"
call :info "with, run this script again and answer y when it asks to replace the"
call :info "volume."
exit /b 1

:mount_refused
echo(
call :bad "The volume could not be mounted."
rem The message being classified is the one the engine prints. Docker's is the
rem mount(2) errno rendered from Go's own table, lowercase; Podman's is not. findstr
rem is case-sensitive unless told otherwise, so every arm below takes /i. Each
rem arm ends the subroutine, so output naming two of these gives one diagnosis.
findstr /i /c:"mount error(1): Operation not permitted" "%WORK%" >nul 2>&1
if not errorlevel 1 if "%ENGINE%"=="podman" (
  call :note "A rootless Podman machine cannot mount a network share. Switch the"
  call :note "machine to rootful, then run this script again:"
  call :info ""
  call :info "    podman machine stop"
  call :info "    podman machine set --rootful"
  call :info "    podman machine start"
  exit /b 0
)
findstr /i /c:"invalid argument" "%WORK%" >nul 2>&1
if not errorlevel 1 (
  call :note "The mount options were malformed. An equals sign or a special"
  call :note "character in the password or the domain is the usual cause."
  exit /b 0
)
findstr /i /c:"permission denied" "%WORK%" >nul 2>&1
if not errorlevel 1 (
  call :note "The kernel refused the mount even though the checks in part 3"
  call :note "authenticated. The SMB dialect is the most likely difference:"
  call :note "run again with -Dialect SMB3, and if that fails, -Dialect SMB2."
  exit /b 0
)
findstr /i /c:"host is down" "%WORK%" >nul 2>&1
if not errorlevel 1 (
  call :note "The server accepted the connection and then dropped it, which"
  call :note "almost always means it requires a newer SMB dialect than the"
  call :note "mount asked for. Run again with -Dialect SMB3."
  exit /b 0
)
findstr /i /c:"operation not supported" "%WORK%" >nul 2>&1
if not errorlevel 1 (
  call :note "The server refused an option the mount asked for -- usually SMB"
  call :note "encryption or signing. Run again with -Dialect SMB3."
  exit /b 0
)
findstr /i /c:"required key not available" "%WORK%" >nul 2>&1
if not errorlevel 1 (
  call :note "The mount wanted a Kerberos ticket and the %ENGINE_LABEL% VM has none."
  call :note "The server is refusing password authentication. See the"
  call :note "troubleshooting page, 'The share never asks for a password'."
  exit /b 0
)
call :note "The message above says why."
exit /b 0
