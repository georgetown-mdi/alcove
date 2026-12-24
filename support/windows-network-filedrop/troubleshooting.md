# When the file-drop setup does not work

One section per thing that goes wrong, in the order you would meet it, and then
reference material: the status codes, the request to send IT, how to read the
real path from Windows, and how to do by hand what the script does for you.
Start from [the setup page](README.md) if you have not run the script yet.
Which account to use, and what Docker does with its password, is on
[the passwords page](passwords.md); nothing there is needed to fix a failure, so
read it when the exchange is over.

The script prints a MEANING and an ACTION for every failure it can name. Follow
those first; this page is the longer version. The setup path has been exercised
against a real server more recently than these diagnoses have, so if one of them
does not match what you are seeing, trust what is on your screen.

To send the whole run to whoever is helping you, copy it straight out of the
window: right-click the title bar, then **Edit > Select All** and **Edit >
Copy**. In Command Prompt your password is on that screen, so drag-select from
just below the `Password:` line instead of using Select All - everything the
checks printed comes after it.

In PowerShell you can also log the next attempt to a file as it runs. The
questions still appear on screen, because PowerShell writes them to the window
rather than into the log, so you answer them exactly as usual:

```powershell
cd "$env:USERPROFILE\alcove"
powershell -ExecutionPolicy Bypass -File .\Setup-AlcoveFileDrop.ps1 6>&1 |
  Tee-Object .\alcove-setup-log.txt
```

The `6>&1` is not decoration: without it the file comes out empty, because the
script writes its report to a stream a plain redirect does not carry. The log
lands next to the script, in `C:\Users\<you>\alcove`. It holds the server,
share and account names and what each check said. It does not hold your
password.

There is no Command Prompt equivalent, and this is the one place the two shells
genuinely differ. Sending output to a file there sends the questions with it,
leaving you typing at a blank screen with nothing to say what is being asked.
Copy out of the window instead.

Both scripts run in four numbered parts, and part 3 runs the checks that ship
inside the Alcove image. They name what they looked at rather than numbering it:
every line begins `OK:`, `WARN:`, `FAIL:` or `SKIP:`, and a `FAIL:` carries its
own MEANING and ACTION.

Where the two shells need different commands, both are given: the PowerShell one
first, the Command Prompt one after, matching
[which version you are running](README.md#which-version-to-run). A single block
means the command is the same in either. The Command Prompt script takes the
same options as the PowerShell one, and accepts them in either form - `-Server`
or `/Server`. Run either script with `-?` for the list.

Commands below that name the script assume your window is in the folder you
downloaded it to: `cd "$env:USERPROFILE\alcove"` in PowerShell,
`cd /d "%USERPROFILE%\alcove"` in the Command Prompt.

## The script will not run

This one is PowerShell's alone; a `.cmd` file has no execution policy to refuse
it.

The `-ExecutionPolicy Bypass` on [the setup page](README.md#get-it-and-run-it)
covers the ordinary refusal, and `Unblock-File` covers a file saved through a
browser.

Neither helps if the refusal comes from **Group Policy**, which is likely on an
agency machine. Check with:

```powershell
Get-ExecutionPolicy -List
```

If the `MachinePolicy` or `UserPolicy` row is anything other than `Undefined`,
it wins over everything else and you cannot override it locally. The same is
true if the script reports that PowerShell is in ConstrainedLanguage mode,
which application-control policy (WDAC or AppLocker) imposes.

In either case switch to
[the Command Prompt version](README.md#which-version-to-run) and use its
commands from here on, including in [Doing it by hand](#doing-it-by-hand) -
whose PowerShell commands the same policy blocks.

## Docker or Podman is not answering

The scripts use Docker, or Podman when Docker is not installed or not running.

- **Docker Desktop**: start it and wait for the whale icon to stop animating.
  "Access is denied" means your account is not in the local `docker-users`
  group, which an administrator has to add you to.
- **Podman**: start its machine with `podman machine start`.

The commands on these pages say `docker`. With Podman, type `podman` in its
place.

## A comma or a double quote in the password

The script refuses before it does anything.

Docker has no way to pass a password containing a comma: it separates its own
settings with commas, so the password is cut off at the first one. There is no
workaround, and doing it by hand hits the same wall.

The Command Prompt version refuses a double quote as well. Docker takes the
mount options as one quoted argument, and a quote inside the password ends that
argument early, so Docker creates an unnamed volume instead of the one asked
for.

Use an account whose password has neither - it is item 1 of the
[IT request](#what-to-ask-your-it-department-for).

## The image download fails with a certificate error

The first download of the Alcove image stops before anything about your file
drop has been tested. The launcher and the setup scripts download from Docker
Hub first, so the first error they print names Docker Hub, and a second names
`ghcr.io`. The messages below are the `ghcr.io` ones. Under podman the message
ends:

```text
pinging container registry ghcr.io: Get "https://ghcr.io/v2/": tls: failed to verify certificate: x509: certificate signed by unknown authority
```

and under Docker it reads:

```text
Error response from daemon: Get "https://ghcr.io/v2/": tls: failed to verify certificate: x509: certificate signed by unknown authority
```

Your network passes HTTPS through a proxy that opens it and signs it again with
a certificate of its own. The container engine, Docker Desktop or podman, does
not trust that certificate, so it refuses the connection.

The fix is to trust the proxy's certificate where the engine checks
certificates, and then restart the engine:

1. Ask your IT department for the proxy's root certificate. It is item 5 of
   the [IT request](#what-to-ask-your-it-department-for).
2. Have it trusted where the engine checks. podman checks inside its own Linux
   virtual machine, so the certificate has to be added there. Docker Desktop
   on a Mac took it from the Mac's login keychain.
3. Restart the engine, and download again.

Neither engine has been tried this way on Windows, so there are no Windows
commands here. Where the certificate goes for your engine on Windows is a
question for IT, and this section is the thing to show them. On a Mac, these
are the commands that worked, with the certificate saved as `proxy-ca.pem`.

**podman 5.1 on macOS:**

```sh
cat proxy-ca.pem | podman machine ssh 'cat > /tmp/proxy-ca.pem && sudo cp /tmp/proxy-ca.pem /etc/pki/ca-trust/source/anchors/proxy-ca.pem && sudo update-ca-trust'
podman machine stop && podman machine start
```

**Docker Desktop 4.93 on macOS:** add the certificate to the login keychain,
which asks for your Mac password, then choose **Restart** from the Docker menu
in the menu bar.

```sh
security add-trusted-cert -r trustRoot -k ~/Library/Keychains/login.keychain-db proxy-ca.pem
```

**This fixes the download only.** The engine's trust does not reach Alcove
inside the container. An exchange through your file drop does not need it. If
an exchange over the internet (WebRTC) stops because a server's certificate did
not verify, mount the certificate file read-only and name it in
`NODE_EXTRA_CA_CERTS`, by adding these to your `docker run` command, just before
the image name:

```text
--volume "C:\path\to\proxy-ca.pem:/etc/alcove/ca.pem:ro" --env NODE_EXTRA_CA_CERTS=/etc/alcove/ca.pem
```

`Setup-AlcoveFileDrop.ps1 -CaFile` with the path of that file prints the console
command with these already in it. The launcher has no option for this. Start the console with `docker run`
instead, as [the console page](../../docs/CONSOLE.md) shows.

## The image download is refused

The certificate is trusted, or was never the problem, and the download still
stops. Under podman the message is:

```text
Error: copying system image from manifest list: parsing image configuration: fetching blob: StatusCode: 403, ""
```

and under Docker, with nothing after the last colon:

```text
error pulling image configuration: download failed after attempts=1: denied:
```

The image is published on `ghcr.io`, but `ghcr.io` sends the download of the
image's configuration and layers on to a second host,
`pkg-containers.githubusercontent.com`. A proxy that allows the first host and
refuses the second gives these messages. Both hosts have to be allowed, and
`ghcr.io` alone is not enough. Ask IT for both: item 5 of the
[IT request](#what-to-ask-your-it-department-for).

These messages were seen with podman 5.1 and Docker Desktop 4.93 on a Mac.
Neither engine has been tried behind such a proxy on Windows, so if the wording
on your screen differs, trust your screen.

If IT cannot allow the second host, the same image is also published on Docker
Hub as `docker.io/gumdi/alcove`, under the same tags and the same digest. The
two registries are equally good sources of the image, and a network that allows
Docker Hub can download it from there:

```text
docker pull docker.io/gumdi/alcove:latest
```

The launcher and the setup scripts download from Docker Hub first, and from
`ghcr.io` only if the Docker Hub download fails, saying so in one line. If your
network blocks Docker Hub too, both messages are printed, and the script stops.
If IT allows only one of the two, set `ALCOVE_IMAGE_REGISTRY` to `docker.io` or
`ghcr.io` before starting the script, and it downloads from that registry
alone.

A Docker Hub download also works for the `docker run` commands on this page:
write `docker.io/gumdi/alcove:latest` where they have
`ghcr.io/georgetown-mdi/alcove:latest`. To confirm it is the released image,
verify it on Docker Hub as described in
[Verifying a Release](../../docs/RELEASES.md#verifying-a-release).

## An image file from your partner does not replace the download

If your partner can download the image, they can save it to a file with
`docker save` or `podman save`, and you can load that file with `docker load`
or `podman load`. When you use the launcher, that does not get you past a
blocked download.

The launcher and the setup scripts run the image by its exact digest,
`docker.io/gumdi/alcove@sha256:` or `ghcr.io/georgetown-mdi/alcove@sha256:`
followed by the digest their release names. An image loaded from a file comes
in with no name at all, so they do not find it under either name and download
the image as in the section above. Run directly by the `ghcr.io`
digest reference, the engines were seen to behave as follows:

- **podman** goes to the registry anyway, and fails as in the section above.
  Adding `--pull=never` gives `image not known` instead.
- **Docker** asks `ghcr.io` for the image's manifest, a short description of
  the image, and then uses the loaded layers. It starts if `ghcr.io` is
  reachable and only the second host is refused. If `ghcr.io` cannot be reached
  at all, it fails, and adding `--pull=never` gives `No such image`.

Two other routes have not been tried: running the image by its `:latest` name,
as the commands on this page do, and naming the image
with `docker tag` or `podman tag` after loading it. Both engines were tried on
a Mac only. Until another route is shown to work, the fix is to have both hosts
allowed.

## The container cannot find the server

The name check fails - `FAIL: cannot resolve 'fileserver'`.

The hidden Linux computer looks up server names on its own, and does not know
your agency's shortcuts. A short name like `fileserver` can work perfectly in
File Explorer and mean nothing to it.

Find the full name on Windows and pass it directly. Run the first command with
your own server's short name; it prints the full name, which goes into the
second:

```powershell
Resolve-DnsName fileserver
.\Setup-AlcoveFileDrop.ps1 -Server fileserver.agency.gov -Share exchange -SubPath dropbox
```

```text
nslookup fileserver
cmd_Setup-AlcoveFileDrop.cmd -Server fileserver.agency.gov -Share exchange -SubPath dropbox
```

An IP address works too, and is the right answer when there is no DNS entry at
all. If the address might change, ask IT for a stable name.

If the name has an `@` in it, or the first folder is `DavWWWRoot`, the drive is
SharePoint or another WebDAV site rather than a file share, and Docker cannot
mount it this way at all. See [Synced folders](#synced-folders).

## The container cannot reach the server

The port check fails - `FAIL: cannot reach fileserver:445` - or the checks
report that the connection stopped responding.

Remember that the file server sees the hidden Linux computer as a different
machine. Three things commonly stop *it* while File Explorer keeps working:

- **A VPN.** Many VPNs carry only Windows' own traffic. Docker's goes out the
  ordinary way and never arrives. This is the most common cause by far.
- **A firewall on this PC** that allows Windows but not Docker.
- **A rule on the server** that only accepts computers it already knows.

If you are on a VPN, that is almost certainly it. Take items 3 and 6 of the
[IT request](#what-to-ask-your-it-department-for) to whoever runs the network.

## The share never asks for a password

The share opens in Explorer without ever prompting you, and the checks report
`NT_STATUS_LOGON_FAILURE` or `NT_STATUS_NOT_SUPPORTED`.

Windows signs you in to this folder automatically, as yourself. There was never
a password for it. The hidden Linux computer cannot be signed in that way - it
can only use a username and password, and many agencies have switched that off
entirely.

**Do not work through passwords one at a time.** Each attempt is a real failed
sign-in against the account, and a handful of them will lock it out - adding a
second problem on top of the one you have.

Two options, and one dead end:

- Ask IT for a **service account** with a real password that can reach the
  share. This is the cleanest fix and usually the fastest to get; it is item 1
  of the [IT request](#what-to-ask-your-it-department-for).
- If no account can be made to work, ask for the scheduled mirror instead -
  item 6 of the [IT request](#what-to-ask-your-it-department-for).

If a volume later fails to mount with `required key not available`, that is the
same problem in a different place.

## The password works but access is refused

The checks report `NT_STATUS_ACCESS_DENIED` rather than
`NT_STATUS_LOGON_FAILURE`. The username and password were right; the account
simply is not allowed in.

This one needs IT. Ask whoever administers the folder to let the account in from
an unmanaged computer, or to provide a service account, and give them these
possibilities:

- The account may lack rights when connecting from a machine that is not
  domain-joined.
- Conditional access or device-based policy may require a managed device; the
  Docker VM is not one.
- The share ACL may grant access to the **computer** account rather than the
  user account.

Note that a refusal at the **share root** alone is not a problem. Being granted
rights to your own folder and nothing above it is the ordinary shape of an
agency grant, and the script says so and carries on.

## The share opens but the folder does not

`NT_STATUS_ACCESS_DENIED` on the folder inside the share, after the share itself
opened. Access to a share does not imply access to every folder inside it. Ask
for rights on the file-drop folder specifically - item 2 of the
[IT request](#what-to-ask-your-it-department-for).

## The folder cannot be written to

A write, rename, or delete check fails, or the volume mounts and then refuses
the write.

When it is one of those three checks, the message names which operation failed,
and they mean different things:

- **Could not create a file.** The account has read but not write access.
- **Created a file but could not rename it.** Create rights without the delete
  right, which a rename needs. Alcove renames every message into place, so
  this stops an exchange even though the folder looks writable.
- **Created and renamed but could not delete.** Alcove removes each message
  once the other side has read it. Without delete rights the folder fills up
  and a second exchange will not start.

For the three checks above, ask for full change rights on the folder - item 2
of the [IT request](#what-to-ask-your-it-department-for).

When the volume is what refused, the operation is not named, and there are three
things it can be:

- **The volume was created without `uid=1000,gid=1000`.** Alcove runs in the
  container as an account numbered 1000, and a Windows file server serves no
  ownership the mount can read, so a volume made without those options presents
  the share as belonging to someone else and refuses every write. Run the
  setup script again with `-VolumeName` and that volume's name. The PowerShell
  script asks before it replaces the volume: answer `y`. The Command Prompt
  script replaces it without asking. A volume made by hand is the one likely to
  have this gap; [Doing it by hand](#doing-it-by-hand) shows the full command.
- **The share is out of space.** Check this first, since it is the one you can
  see.
- **The account can open the folder but not create files in it.** Item 2 of the
  [IT request](#what-to-ask-your-it-department-for) again.

Mount options such as `file_mode` and `dir_mode` cannot fix a share whose own
permissions refuse you - the three named checks, and the last cause above. They
only change how permissions **look** inside the container; the server still
decides what is allowed. `uid` and `gid` are the exception, and only for the
first cause: they decide which account the mount is presented to, which is a
question the server does not answer. Neither does `-Dialect` fix any of this: if
the share was reached, the dialect is not what is refusing you.

**On macOS and Linux there is no volume.** `start-alcove.sh` mounts each folder
as your machine already sees it and runs the container as your own account, so a
refused write there is about what that account reaches. Two things to check, in
this order:

- **Who owns the folder and what it grants,** on the machine you are running
  from. `ls -ld` the folder. This is the ordinary case, and the answer is the
  ordinary one: use a folder you own, or ask for write access to this one.
- **Whether your own write goes through a group you are only a member of.** The
  container is given your user number and your main group number, and nothing
  else: the other groups your login carries do not go in with it. A folder that
  is writable to you through one of them - a shared agency folder, mode `0770`
  and owned by a team group - is writable in your own shell and refused inside
  the container. Compare the folder's group in `ls -ld` with the number `id -g`
  prints, which is the only group the container gets. Point the launcher at a
  folder your own account owns, or ask for the folder to be given to you.

Starting the container by hand is the other way to meet this. Without `--user`
it runs as the account the image ships with, numbered 1000, which cannot write a
folder belonging to anyone else; pass `--user "$(id -u):$(id -g)"` and it runs
as you do - carrying the same one group, for the same reason.

**If your engine is podman, `--user` may not be the end of it.** A rootless
podman run is described as giving the container a number of its own on the host
rather than the one it was handed, which would refuse the write with the
folder's ownership right and both checks above clean. `--userns=keep-id`
alongside `--user` is the thing to try, starting the container by hand as above:
the launcher has no option that adds it. We have not run this against podman
ourselves - Docker on Linux is what the launcher was written for - so trust
your screen over this paragraph, and a correction is welcome.

The launcher asks this of the folders the console writes in: the working folder
and the folder or folders shared with your partner. Your input folder is only
read from - your CSVs are read where they are and nothing is written back to
them - so one you cannot write in passes its check, and a read-only mount is
fine there.

## The volume will not mount

`permission denied`, `host is down`, or `operation not supported` at part 4,
after part 3 passed.

The checks and the volume ask the server for different versions of the
file-sharing protocol, and the volume is the fussier of the two. Run it again,
naming a version:

```powershell
.\Setup-AlcoveFileDrop.ps1 -Dialect SMB3
```

```text
cmd_Setup-AlcoveFileDrop.cmd -Dialect SMB3
```

and if that fails, `-Dialect SMB2`. If both fail, the server is too old for
Docker to use it at all. Ask for the scheduled mirror - item 6 of the
[IT request](#what-to-ask-your-it-department-for).

## The volume opens the wrong folder

The script reports that a file it left in the folder is not visible through the
volume.

The checks reach the folder one way and the volume mounts it another. This is
the only check that compares the two. When they disagree, the server, share or
subfolder is wrong somewhere - most often a DFS path.

[Read the real path from Windows](#reading-the-real-path-from-windows) and pass
it with `-Server`, `-Share` and `-SubPath`.

If instead the script reports a check file it did not itself write, an earlier
run or another operator left that one, and it settles nothing about this folder.

## Status codes

| Status | Meaning |
| --- | --- |
| `NT_STATUS_LOGON_FAILURE` | Username, password, or domain genuinely wrong |
| `NT_STATUS_ACCESS_DENIED` | Credentials accepted, authorization refused |
| `NT_STATUS_ACCOUNT_LOCKED_OUT` | Locked out, probably by earlier retries |
| `NT_STATUS_ACCOUNT_DISABLED` | Cannot sign in at all |
| `NT_STATUS_ACCOUNT_EXPIRED`, `NT_STATUS_ACCOUNT_RESTRICTION`, `NT_STATUS_INVALID_LOGON_HOURS`, `NT_STATUS_INVALID_WORKSTATION`, `NT_STATUS_PASSWORD_RESTRICTION` | Barred from signing in, for a reason that is not the password |
| `NT_STATUS_PASSWORD_EXPIRED`, `NT_STATUS_PASSWORD_MUST_CHANGE` | Password expired or must be changed first |
| `NT_STATUS_NOT_SUPPORTED`, `NT_STATUS_LOGON_TYPE_NOT_GRANTED` | Auth method refused; NTLM likely disabled |
| `NT_STATUS_BAD_NETWORK_NAME` | Share name wrong |
| `NT_STATUS_OBJECT_NAME_NOT_FOUND`, `NT_STATUS_OBJECT_PATH_NOT_FOUND` | Folder inside the share does not exist |
| `NT_STATUS_NOT_A_DIRECTORY` | Path names a file, not a folder |
| `NT_STATUS_PATH_NOT_COVERED` | A DFS link; read the real path, below |

The script prints its own MEANING and ACTION for every code in this table, so
the table is for looking one up afterwards rather than for diagnosing. If your
code is not here, the server's own message is on screen with it, indented under
the line naming the code. That text, plus what you were doing, is what to put in
a ticket.

## What to ask your IT department for

Several of the problems above end at a ticket. This is what to put in it -
edit the bracketed parts and paste the rest:

```text
Subject: SMB share access for a container on my workstation

I need to run a record-linkage tool (alcove, https://github.com/georgetown-mdi/alcove)
in Docker Desktop or podman on my workstation [MACHINE NAME]. It exchanges files with
[PARTNER ORGANIZATION] through the shared folder:

    [\\server\share\folder as it appears in File Explorer]

The tool runs inside a Linux container, which reaches the file server as a
separate machine on the network. It is not domain-joined and holds no Kerberos
ticket, so it can only authenticate with a username and password over NTLM.

Please could you provide:

1. A service account that can reach that folder with a username and password
   (not Kerberos/single sign-on only), scoped to this share if possible. The
   password must not contain a comma or a double quote.
2. Read, write, rename and delete rights on that folder specifically - not
   only on the share above it. The tool creates a file, renames it into place,
   and deletes it once the other side has read it.
3. Confirmation that the folder is reachable on TCP port 445 from my
   workstation's Docker network, which is a different source address than my
   Windows session. [If you use a VPN, say so here.]
4. The real server name and share, if the path above is a DFS namespace.
5. Docker or podman downloads the tool from either of two registries, and one
   is enough: Docker Hub (docker.io), or ghcr.io, which sends the download on
   to pkg-containers.githubusercontent.com, so both of those hosts. Please
   allow HTTPS to one of them from the container engine on my workstation. If
   the proxy inspects HTTPS, please send me its root certificate so that it can
   be set to trust it.
6. If none of that is possible - the container cannot reach the server from
   its own address, or the account can only sign in with single sign-on - then
   a scheduled mirror between that shared folder and a local folder on my
   workstation would work instead, and I would point the tool at the local
   copy. Deletions need to propagate in both directions.

The account will be used only for this exchange. Please retire it, or reset its
password, when I tell you the exchange is finished - I will follow up.
```

## Reading the real path from Windows

The path you see is not always the path that exists. A drive letter hides the
server behind it, and a DFS path is a nickname your agency invented: the real
server, the real shared folder, and the folder inside it can all be different
from what you see. The script asks you to confirm the three values it worked out
precisely because this is the step it cannot verify for you.

Windows will tell you:

1. Open the file-drop folder in File Explorer.
2. Right-click it and choose **Properties**.
3. If there is a **DFS** tab, open it. The **Referral list** shows the real
   path, something like `\\fs-04.agency.gov\exchange$\dropbox`.
4. If there is no DFS tab and it is a mapped drive, go back to the PowerShell or
   Command Prompt window, run `net use`, and read the **Remote** column for that
   letter.

Then split that path into its three parts and pass them directly:

```powershell
.\Setup-AlcoveFileDrop.ps1 -Server fs-04.agency.gov -Share 'exchange$' -SubPath dropbox
```

```text
cmd_Setup-AlcoveFileDrop.cmd -Server fs-04.agency.gov -Share exchange$ -SubPath dropbox
```

`\\fs-04.agency.gov\exchange$\dropbox` splits into server `fs-04.agency.gov`,
share `exchange$` (the **first** path component only), and subfolder `dropbox`
(everything after it). In PowerShell, quote the share if it contains a `$`, as
most administrative shares do - unquoted, PowerShell reads it as the start of a
variable name. Command Prompt does not treat `$` specially, so it needs no
quotes.

Give all three together. `-Server` on its own is ignored, and passing `-Server`
and `-Share` without `-SubPath` builds the volume on the share root.

**Do not run PowerShell as Administrator to work around this.** A window opened
that way keeps its own list of drive letters and cannot see the ones you mapped,
so a `Z:\...` path stops working entirely. Reading the path from Properties, as
above, is the method that works.

## Doing it by hand

This one is for someone comfortable at a command line: the two commands the
script comes down to, for when it failed for a reason nothing above covers. You
need the real server, share and subfolder from the section above.

If you want the whole setup this way rather than these two commands - every
check the script runs, one at a time, with what each one establishes -
[setting it up by hand](by-hand.md) is that, at a slower pace.

**PowerShell:**

```powershell
docker volume create --driver local `
  --opt type=cifs `
  --opt 'device=//fs-04.agency.gov/exchange$/dropbox' `
  --opt 'o=username=USER,password=PASS,uid=1000,gid=1000,domain=AGENCY' `
  alcove-sync
```

**Command Prompt:**

```text
docker volume create --driver local --opt type=cifs --opt "device=//fs-04.agency.gov/exchange$/dropbox" --opt "o=username=USER,password=PASS,uid=1000,gid=1000,domain=AGENCY" alcove-sync
```

Note the forward slashes in `device`, and that `\\fs-04\exchange$\dropbox`
becomes `//fs-04/exchange$/dropbox`. `uid=1000,gid=1000` is not optional:
Alcove runs in the container as an unprivileged account numbered 1000, and a
Windows file server serves no ownership the mount can read, so a volume created
without them mounts and then refuses every write.

The quotes are load-bearing in both, for
different reasons. In PowerShell they must be single quotes: without them it
expands `$/dropbox` as a variable and the path silently changes, and a `$` in
the password does the same to the credentials - producing a login failure that
looks exactly like a wrong password. In Command Prompt each `--opt` is one
argument that has to survive whatever punctuation the password holds, which is
what the double quotes are for; `$` means nothing there. `%` is the character to
watch instead, and only in pairs: a single `%` is passed through, and so is a
pair naming something that does not exist, but a pair around the name of a real
environment variable is replaced before Docker ever sees it. A password of
`pa%USERNAME%ss` arrives with your Windows account name in the middle of it,
silently, and every later attempt reads as a wrong password. If yours has two
`%` in it, run the script instead: it reads the password rather than taking it
from a command line, so nothing expands.

Check that it mounts and that the folder is the one you meant:

**PowerShell:**

```powershell
docker run --rm -v 'alcove-sync:/rz' --entrypoint sh ghcr.io/georgetown-mdi/alcove:latest -c "ls -la /rz"
```

**Command Prompt:**

```text
docker run --rm -v "alcove-sync:/rz" --entrypoint sh ghcr.io/georgetown-mdi/alcove:latest -c "ls -la /rz"
```

This route puts the password on a command line - in PowerShell, that means your
history file, which persists across sessions. Clear it afterwards, or use the
script. [The passwords page](passwords.md) covers everywhere else it ends up.

## Running the exchange

**The folder must start clean.** Alcove refuses to run in a drop folder that
still holds files from a previous exchange, because a leftover message would
corrupt or stall the run. Emptying it in File Explorer is the simplest fix.

`--sweep-exchange-files`, added to the end of the command, empties it for you.
**Only one of you may use it,** and that side must start first. It deletes every
Alcove file in the folder, including the first message the other side has just
written. If you both pass it, you will delete each other's first message and
both runs will sit waiting for a partner that is no longer there. Agree who goes
first. That person runs with the flag; the other waits until that run has
started, then uses the ordinary command.

**Setting up a second file drop with the Command Prompt script replaces the
first.** Its volume name is `alcove-sync` unless you say otherwise, so running it
again for a different partner overwrites the first one's settings without asking.
Give each its own with `-VolumeName alcove-partner-b`, and pass that name to `-v`
when you run that exchange. The PowerShell setup script gives each shared folder
[a volume of its own](README.md#the-volumes-name), and asks before it replaces
one. The launcher, `Start-Alcove.ps1`, gives each exchange a volume of its own,
named after its working folder and ending in eight characters worked out from
that folder's path.

**A scheduled run says its volume was made for another share.** Another
exchange's setup replaced the volume this exchange used. Start the console
once over this exchange's folders with the `-VolumeName` the message suggests,
so it gets a volume of its own, and schedule the new line the console shows in
place of the old one.

## Synced folders

Some file drops are not live file servers at all: a sync client (OneDrive,
Dropbox, Egnyte, ShareFile) keeps a local copy on each side in step. There is
no volume to create. Docker bind-mounts the local synced folder directly, and
the two of you set the exchange up with an invitation. The PowerShell setup
script takes such a folder too, and prints the console and exchange commands for
it: choose **Lockless rendezvous** in the console. The steps below do the same at
the command line.

An invitation carries a shared secret, so the sync service sees only encrypted
messages and cannot stand in for your partner. Send it over encrypted email or
by phone, never through the synced folder.

Mount your work folder as `/work`, holding `input.csv` and receiving the
results, and the synced folder as `/rendezvous`. Keep the work folder outside the
synced one. `-it` lets `accept` ask you to confirm.

**PowerShell:**

```powershell
docker run --rm -it `
  -v 'C:\path\to\your\work:/work' `
  -v 'C:\Users\you\Egnyte\exchange:/rendezvous' `
  ghcr.io/georgetown-mdi/alcove:latest `
  init file:///rendezvous --identity "Agency A" input.csv
```

**Command Prompt:**

```text
docker run --rm -it -v "C:\path\to\your\work:/work" -v "C:\Users\you\Egnyte\exchange:/rendezvous" ghcr.io/georgetown-mdi/alcove:latest init file:///rendezvous --identity "Agency A" input.csv
```

Every command below is that line with the words after the image name replaced.

1. **Whoever invites** runs the `init` above, then:

   ```text
   invite --expires-in 2d
   ```

   It prints the invitation, one long line of letters and digits. Send it to
   your partner.

2. **Whoever accepts** runs, with the invitation pasted inside the quotes:

   ```text
   accept --identity "Agency B" --folder-path /rendezvous "INVITATION" input.csv
   ```

   It shows what the exchange discloses and asks you to confirm. Read it first.

3. **Both of you**, at about the same time, within the invitation's lifetime:

   ```text
   exchange --lockless-rendezvous input.csv ./results
   ```

   Your matched records are in `results` in your work folder, as
   `alcove-results-<time>.csv`.

`--lockless-rendezvous` is not optional there and **both parties** must pass it.
A synced folder is slower and less exact than a real one: deletions take time to
reach the other side, and both sides can create the same file at the same
moment. That breaks the way Alcove normally decides who goes first. If only one
of you passes it, the run stops straight away and says so.

If your sync client never propagates deletions - some do not, by design or by
policy - both sides need `--retain-files` as well, and the folder has to be
emptied between exchanges. The setup script cannot test a synced folder for
this, so confirm with your partner which kind of folder you share before the
first run.

Later runs repeat step 3 from the same work folder, which holds the key file
the exchange needs.
