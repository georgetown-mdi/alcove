# Alcove

Alcove: Open Source Encrypted Matching and Sharing

Alcove is an open-source tool that lets two organizations find the records (individuals) they have in common with the option of exchanging data about those shared records, without either organization revealing the records they do not share. It performs privacy-preserving record linkage (PPRL) using a cryptographic protocol called private set intersection (PSI).

Guides and documentation: [alcoveproject.org](https://alcoveproject.org).

## Three ways to use Alcove

Pick the one that matches who you are. All three run the same protocol, so the two parties do not have to pick the same one.

1. **You have a spreadsheet and a browser.** Open [https://psi.alcoveproject.org](https://psi.alcoveproject.org). Nothing to install: your file is read and matched inside your browser and never uploaded to our servers. What is sent to your partner is encrypted first. Best for first-time and occasional exchanges. See [Web app](#web-app).
2. **You run Docker and want a guided screen for an exchange over your own SFTP server.** Start the console from the directory holding your input file, then visit [http://127.0.0.1:3000](http://127.0.0.1:3000):
   ```sh
   docker run --rm -p 127.0.0.1:3000:3000 --env JOB_DATA_ROOT=/work -v "${PWD}:/work" docker.io/gumdi/alcove:latest serve
   ```
   On Windows, use the Windows form in the [Web Console Quickstart](#web-console-quickstart).
   For an exchange through a shared folder, add the folder as the [Web Console Quickstart](#web-console-quickstart) shows.
3. **You automate exchanges from the command line.** Run the containerized command line app against an SFTP server, a shared folder, or a partner's browser:
   ```sh
   docker run -it --rm --mount type=bind,src="$PWD",dst=/work docker.io/gumdi/alcove:latest sftp://SFTP_USER@SFTP_HOST/SFTP_PATH --server-password=@PASSWORD_FILE INPUT_FILE OUTPUT_FOLDER
   ```
   This command runs one quick exchange, with no shared secret: an administrator of the server or shared folder can read the columns you send, and could stand in for your partner. For recurring or scheduled exchanges, set one up with `alcove invite` and `alcove accept` instead: [Invite a partner](https://alcoveproject.org/cli-invite).
   Best for IT teams fitting linkage into a data pipeline. See the [CLI App Quickstart](#cli-app-quickstart).

The commands on this page pull the image from Docker Hub. If a pull from Docker Hub is refused, put `ghcr.io/georgetown-mdi/alcove:latest` in place of `docker.io/gumdi/alcove:latest`: it is the same image on the GitHub Container Registry (see [Install and run](https://alcoveproject.org/cli-install#install)).

How many records each one handles, and roughly how long an exchange takes: [How large an exchange can be](https://alcoveproject.org/docs/DEPLOYMENT#how-large-an-exchange-can-be).

The container image is the recommended way to run the console and the command line app. For a Windows computer with no container engine, see [Installing Alcove on Windows without a container](https://alcoveproject.org/docs/NATIVE_INSTALL) (a preview).

To run the web app from source instead, see [apps/web/README.md](apps/web/README.md).

## Key features

- **Match without disclosure.** Each party keeps its full dataset private; the protocol reveals which records the two parties have in common.
- **Optional data exchange for matched records.** Beyond identifying matches, parties can share selected columns (for example, program enrollment dates or contact information).
- **Configurable matching.** Records are matched on linkage keys built from identifier fields such as name, date of birth, or SSN, with built-in data cleaning and standardization so both parties' data is compared consistently.
- **No third party holds your data.** The web app encrypts data in each party's browser before sending it to the other; the command line app uses an SFTP server or shared folder that you control, or exchanges encrypted data with a partner's browser over WebRTC. What is sent, stored, and logged, and to whom: [PRIVACY.md](PRIVACY.md).
- **A record of every exchange.** Each completed exchange produces a local record of what was shared, which you can retain for disclosure documentation.

## Example use cases

- Two agencies identify clients enrolled in both of their programs and exchange fields such as renewal dates or case manager contact information (for shared clients only).
- Two service providers with a data sharing agreement determine which clients they serve in common without disclosing their full caseloads to each other.
- An agency IT team runs a recurring, scheduled exchange with a partner as part of a monthly data pipeline, using the command line app.

## Test data

This repository includes two synthetic datasets you can use to try the tool without touching real records: [`test_data/fake_data_1.csv`](test_data/fake_data_1.csv) and [`test_data/fake_data_2.csv`](test_data/fake_data_2.csv). Each contains fabricated names, SSNs, and dates of birth, with partial overlap between the two files, so you can run a complete practice exchange. One party uses each file. What the partner needs depends on how you run it:

- **Web app**: a browser and the other file. You create the invitation at the web app's address and send your partner the link (for example, by secure email); they open it and pick their file.
- **Console**: the other file. Your partner runs the command line app, a console of their own, or the web app, and accepts with the invitation you send them. If you chose an SFTP server or a shared folder, they use the same one; the web app cannot use a shared folder.
- **Command line app**: the other file, and the same SFTP server or shared folder. For an exchange with a browser partner, they need only a browser and the invitation you send them (see [A partner in the browser](https://alcoveproject.org/cli-other#a-partner-in-the-browser)).

## Web app

Open [https://psi.alcoveproject.org](https://psi.alcoveproject.org) and choose **Create an invitation**. Send the link it gives you to your partner, who opens it in their own browser. Keep your tab open until the exchange completes.

To practice, each party picks one of the files in [`test_data/`](test_data/) as input.

To exchange with the same partner on a schedule, choose **Save as a recurring exchange** on the exchange screen; see [Managed (recurring) web exchanges](https://alcoveproject.org/docs/MANAGED_EXCHANGE).

The step-by-step guides are [Invite with the web app](https://alcoveproject.org/web-invite), for the party who invites, and [Accept with the web app](https://alcoveproject.org/web-accept), for the partner who receives the link. The [web app reference](https://alcoveproject.org/docs/WEB_APP) explains each setting, the exchange record you can download at the end, and how to check it.

## CLI App Quickstart

The command below runs a quick exchange. An administrator of the SFTP server can read the columns you send, and could stand in for your partner. For an exchange protected by a shared secret, and for any recurring one, follow [Invite a partner](https://alcoveproject.org/cli-invite) and [Accept an invitation](https://alcoveproject.org/cli-accept).

[Install Docker and pull the image](https://alcoveproject.org/cli-install#install), make a new folder holding your input file (`clients.csv`) and a file with the SFTP account's password (`passwd`), and run this from that folder (on Windows, in PowerShell), with your SFTP username, server, and the directory you and your partner share in the address:

```sh
docker run -it --rm --mount type=bind,src="$PWD",dst=/work docker.io/gumdi/alcove:latest sftp://exchange_user@sftp.example.org/exchanges/county-a-county-b --server-password=@passwd clients.csv matches/
```

It lists the columns it will send before it connects. On the first connection, Alcove shows the SFTP server's host-key fingerprint and asks you to confirm it; check it against the fingerprint your server administrator gives you before answering yes.

- The command for Podman, and for Docker Engine on Linux, which needs `--user`: [The command form](https://alcoveproject.org/cli-install#the-command-form).
- Which columns it sends, and which it matches on: [Quick exchange](https://alcoveproject.org/docs/CLI#quick-exchange).
- `docker pull` stops with a certificate error or a refusal behind your organization's proxy: [the image download fails with a certificate error](support/windows-network-filedrop/troubleshooting.md#the-image-download-fails-with-a-certificate-error).
- A partner who uses the web app, with no SFTP server or shared folder between you: [A partner in the browser](https://alcoveproject.org/cli-other#a-partner-in-the-browser).
- Running it on a schedule: [Schedule it](https://alcoveproject.org/cli-schedule).
- What the result file holds: [The result file](https://alcoveproject.org/docs/CLI#the-result-file).
- Every command: [command line guide](https://alcoveproject.org/docs/CLI). What each exit code means: [When a run fails](https://alcoveproject.org/docs/WHEN_A_RUN_FAILS).

## Web Console Quickstart

The same Docker image serves the guided web experience from your own machine, with no Node.js setup, and runs the exchange (over SFTP, a shared folder, or WebRTC) on that machine rather than in the browser. It serves one party and is never shared beyond that host. A partner who has only a browser uses the [web app](#web-app) to accept a WebRTC invitation from the console, or to send one the console accepts; the console does not run an exchange in which both parties are browsers.

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/).
2. From a directory holding your input CSV, for Mac / Linux, run the command below. Replace `/path/to/shared-folder` with the folder your sync tool shares with your partner, and `shared-folder` on the line above it with the name you and your partner know that folder by:
```sh
docker run --rm -p 127.0.0.1:3000:3000 \
  --env JOB_DATA_ROOT=/work -v "${PWD}:/work" \
  --env JOB_RENDEZVOUS_NAME=shared-folder \
  -v "/path/to/shared-folder:/rendezvous" \
  docker.io/gumdi/alcove:latest serve
```
   On Windows, navigate to that directory in the Docker console and run:
```sh
docker run --rm -p 127.0.0.1:3000:3000 --env JOB_DATA_ROOT=/work -v "${PWD}:/work" --env JOB_RENDEZVOUS_NAME=shared-folder -v "C:\path\to\shared-folder:/rendezvous" docker.io/gumdi/alcove:latest serve
```
3. Visit [http://127.0.0.1:3000](http://127.0.0.1:3000) on that machine; press Ctrl-C when done.

Your directory holds your input, the exchange's working files, and its results; the console reads your CSV in place. The shared folder is the one a shared-folder exchange runs through, and the name you give it is the name an invitation tells your partner to look for.

For an SFTP or WebRTC exchange, which syncs no folder with your partner, the three shared-folder lines can be left out. A WebRTC exchange writes `alcove.yaml` and `.alcove.key` into your directory, as `alcove invite` does. For a shared-folder exchange, keep them: without them, this console's shared folder is the folder holding your files. Whoever syncs it gets your input, configuration and results.

Publishing to `127.0.0.1` keeps the unauthenticated console reachable only from this machine, and works the same on Linux, macOS, and Windows. For SFTP and WebRTC exchanges and the other settings, see the [console guide](https://alcoveproject.org/docs/CONSOLE).

The `serve` role also runs as your own account with `--user`, and then needs `JOB_SFTP_CREDENTIAL_DIR` set to a path that account can create, outside every folder you mounted. [The user the image runs as](https://alcoveproject.org/docs/RUNNING_THE_CONTAINER#the-user-the-image-runs-as) gives the console form of the command.

## More on the command line app

- **Installing and typing commands.** [Install and run](https://alcoveproject.org/cli-install) installs the image with Docker or Podman, gives the command form for each platform, and covers a password in an `sftp://` address, a Windows path, and a folder on a network location.
- **Every command and setting.** The [command line guide](https://alcoveproject.org/docs/CLI). `docker run --rm docker.io/gumdi/alcove:latest --help` prints the options.

## Documentation

The documentation is published at [alcoveproject.org](https://alcoveproject.org), built from [docs/](docs/README.md) in this repository. The site opens on an introduction to Alcove and leads to step-by-step guides for the web app, the console, and the command line app, and its [documentation index](https://alcoveproject.org/docs/) leads to the full set, which covers the protocol, threat model, exchange specification, deployment, and operations. The reference guides are the [web app guide](https://alcoveproject.org/docs/WEB_APP), the [console guide](https://alcoveproject.org/docs/CONSOLE), and the [command line guide](https://alcoveproject.org/docs/CLI). The [role-based reading guide](https://alcoveproject.org/docs/#role-based-reading-guide) points each audience (analysts, invited partners, program officers, security reviewers, IT staff, contributors) to the most relevant documents. An agency security review starts with [Shared responsibility](https://alcoveproject.org/docs/SHARED_RESPONSIBILITY), which states the deployment model and what the project operates versus what the deploying agency operates.

Repository-level resources:

- [CONTRIBUTING.md](CONTRIBUTING.md) - repository layout, development setup, code conventions, and pull request process
- [SECURITY.md](SECURITY.md) - vulnerability reporting and supported versions
- [PRIVACY.md](PRIVACY.md) - what the project collects and retains, and what supporting services can observe
- [SUPPORT.md](SUPPORT.md) - bug reports, questions, and evaluation help
- [CHANGELOG.md](CHANGELOG.md) - release history
