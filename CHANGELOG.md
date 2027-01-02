---
title: "Changelog"
---

# Changelog

This changelog is a reader's summary of what Alcove does and how that changes per release: the major capabilities, breaking changes to them, and the headline security posture. It is not a log of every commit or every refinement (that is the git history). Each entry states the capability in a line or two and points to `docs/` for the full behavior and `docs/spec/` for wire-level detail. The format loosely follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); Alcove uses [semantic versioning](https://semver.org/).

## [Unreleased]

### Added

- A one-off SFTP exchange in the web app can sign in with your own SSH private key file, with or without a passphrase, in place of a password. See `docs/WEB_APP.md`.
- A saved SFTP exchange in the web app signs in with your own SSH private key file or password, in place of a key Alcove makes. Saving it in the browser is your choice, and scheduled runs need it: when you save an exchange after an SFTP run, a box that starts ticked keeps what the run signed in with. An exchange that has a key Alcove made keeps running with it until you replace it. See `docs/MANAGED_EXCHANGE.md`.
- When your partner changes the terms of a recurring exchange in the web app, you can choose which column of your file each new field is read from, so an unrecognized column name no longer needs a new exchange. An exchange that finds its columns by name still needs the column renamed. See `docs/MANAGED_EXCHANGE.md`.
- When an SFTP server or its relay moves, a saved exchange in the web app takes the new address, port, folder or username on its page, with no new invitation. It can also go from one shared folder to separate ones, or back. The page shows a new server's key, and scheduled runs wait until you trust it. Each partner changes their own copy. See `docs/MANAGED_EXCHANGE.md`.
- When an SFTP server's fingerprint changes, a saved exchange in the web app says so, shows the saved fingerprint and the new one, and lets you replace the saved one on its page once the server's administrator confirms it. Before, it reported a failed check of your partner. No run accepts a new fingerprint by itself. See `docs/MANAGED_EXCHANGE.md`.
- An SFTP exchange in the web app goes on after its connection to the server drops: the page connects again and repeats the step that was cut, instead of ending the exchange. An exchange set to `connection_per_poll` ends its session between polls there, as on the command line. See `docs/WEB_APP.md`.
- An SFTP exchange now finishes on a server that ends every session after a set time, in the web app, the console and on the command line: at the third session lost, the run starts to sign in for each look at the folder, looks less often, and says so. See `docs/DEPLOYMENT.md`.
- In the web app, a saved recurring exchange can change the columns and linkage keys it matches on, from its page, without a new invitation. Your partner accepts the change as a terms update. See `docs/MANAGED_EXCHANGE.md`.

### Changed

- At a terminal, `alcove invite` saves the invitation to a new file that only you can read, `invitation-<time>.txt`, and names it instead of printing the invitation. `alcove terms update` prints only the name of the file it saves. Output that goes to a file or a program is unchanged. In a container, `docker run -it` counts as a terminal. See `docs/CLI.md`.
- The exchange record holds both parties' full terms, column names and matching rules included, and a run no longer writes `alcove-record-<time>.terms.json`. An earlier version of Alcove cannot read a record this version writes. Keep the terms file of an earlier run: its record is still checked with it. See `docs/CLI.md`.
- Checking an exchange record, on the command line, in the console, or on the web app's Verify page, fails when the names, agreement, or columns it states are not the ones in the terms it holds, and shows what each says. See `docs/CLI.md`.
- Checking the record of a run that ended early, on the command line, in the console, or on the web app's Verify page, says so, says when the run did not confirm who received your data, and asks for no result file, since such a run writes none. Where a record holds terms this version cannot read, the check covers the rest of it, says what was not compared, and is incomplete at best. See `docs/CLI.md`.
- The engine for transform regular expressions, re2js, is updated to 2.13.1, which refuses a pattern with groups nested more than 250 deep and accepts a character class that ends in `[:`, such as `[[:]`. It also corrects how it measures very large patterns, so a few with large counted repeats change between accepted and refused. See `docs/spec/TRANSFORM_REGEX_DIALECT.md`.
- A quick exchange sends fewer columns: id columns written as one word, such as `CaseID` or `StudentID`, are held back. Any run that infers your columns from the file can label your rows with one. See `docs/spec/DEFAULT_STANDARDIZATION.md`.
- Recurring exchanges in the web app: each run writes its exchange record and the record's verification keys into the exchange's folder, where it has one. Protect that folder as you protect the results. A backup now holds the accounting of disclosures. See `docs/MANAGED_EXCHANGE.md`.
- A column named `#ssn` is matched on, as `SSN #` is, and a quick exchange no longer sends `#ssn` or a ZIP code column such as `#zip`. Beside a column named `ssn`, `#ssn` is not matched on. If a file has a `#ssn` column, both parties update: an earlier version does not match on it and reads it as a column to send in a quick exchange. See `docs/spec/DEFAULT_STANDARDIZATION.md`.
- A quick exchange no longer sends columns named for a person's whole, middle, former, or other name, address, or birth city, for a name, SSN, phone, or the like after a word such as `Employee` or `Child`, or for anyone's SSN or date of birth, such as `Full Name`, `Nickname`, `Home Address`, `Employee SSN`, or `Mother DOB`. The run lists the columns it holds back and how to send one. A partner on an earlier version still sends these columns. See `docs/spec/DEFAULT_STANDARDIZATION.md`.
- A quick exchange no longer sends the name, address, phone, email, ID number, or birth date of a relative, guardian, dependent, or emergency contact, such as `Mother's Maiden Name` or `Guardian Phone`, or more ID columns, such as `SSID`, `EMPLID`, `Driver's License`, or `case_num`. If your partner relies on one, rename it to a name Alcove does not recognize, or set the exchange up from a configuration that sends it. The names, addresses, and phones of staff and organizations, such as `provider_name`, are still sent. See `docs/CLI.md`.
- When a matching key reads a field your configuration lists no column for, such as one your partner adds to the terms, `alcove exchange` finds the column in your file by its name, matches on it cleaned and does not send it. Before, the exchange stopped or, where only a key's `condition` reads the field, ran with no value for it, so such a recurring exchange can now send and match different records. See `docs/EXCHANGE_REFERENCE.md`.
- After a successful `alcove exchange`, a column it found by its name is added to your `alcove.yaml` with its cleaning, and the run lists it. This also adds to a `metadata` or `standardization` block you wrote, and changes nothing in it. Later runs then read that column, even when your file gains another with a similar name. Where adding it would change how the next run reads your file, the run says so and gives you the lines instead. See `docs/CLI.md`.
- `alcove terms apply`, and a run stopped by a partner's changed terms, say what the change adds, removes and changes in the sentences the web app shows, and the console shows the same before **Apply to alcove.yaml**. Before, they listed the terms that differ. In all three, where your partner's terms list the columns they ask for, the sentences name each column your partner asks for that you do not send, and each one you send that your partner does not ask for. See `docs/CLI.md`.
- `alcove terms apply`, and the console before **Apply to alcove.yaml**, warn when your partner's new terms match on a field your configuration does not clean because its `standardization` block does not name it, and say how to add the cleaning. Before, nothing said so, and the field matched fewer records. See `docs/CLI.md`.
- `alcove terms apply`, and the console's **Apply to alcove.yaml**, keep the cleaning in your `standardization` block in step with the new terms. A field given another type gets the built-in cleaning for that type, and a field the terms drop loses its entry and no longer stops the update. Each change is named before you apply it. `alcove terms update` warns when a field's cleaning is the built-in one for another type. See `docs/CLI.md`.
- A successful `alcove exchange` saves the columns it matched on and how it cleaned them in an `alcove.yaml` that lacks them, and lists the column of each field. Later runs read the same columns when your file gains others, and a matched column you rename stops the run until the file or the configuration has the same name. See `docs/CLI.md`.
- The key `alcove accept` saves keeps the invitation's expiry: a first `alcove exchange` after that time is refused (exit 64) before it connects, as the inviting party's already is. An invitation accepted with an earlier version and not yet run has no stored expiry, so run its first exchange or accept a new invitation. See `docs/CLI.md`.
- A quick exchange with `--save` also saves how it cleaned the columns it matched on, so a later `alcove exchange` reads dates in the same layout, even in a file where no day is above 12. To send a column it held back, set `is_payload: true` on it in the saved file; before, that alone sent nothing. See `docs/CLI.md`.
- A run says more of how it read your file. It marks each field it matches on as typed because your `standardization` block does not clean it, counts the dates it could not read in your file, also when the date layout is a saved one, and says when unclear dates kept your cleaning from being saved. When nobody matched, it names each column it found by its name because your configuration lists none for the field. The console shows the same. See `docs/CLI.md`.
- A recurring exchange's page in the web app says more of its runs: how many records each one matched, that you may use one shared folder and your partner two, also after a scheduled run, and that the exchange is running in another window or on its schedule. **Run exchange** becomes **Stop this run** while a run goes on. See `docs/MANAGED_EXCHANGE.md`.
- A recurring exchange's page in the web app is shorter: its settings are closed until you choose their title, which shows their state, and a warning about one still shows. The schedule is set under **Run schedule**, not **Local settings**. See `docs/MANAGED_EXCHANGE.md`.
- In a `single-pass` exchange where only one party gets the result, the other party is sent which of its records matched only when the agreed terms state a column it sends. See `docs/spec/PROTOCOL.md`.
- A recurring exchange's page in the web app says at the top, when you open it, that the shared secret has expired, and offers there the results a scheduled run kept in the browser. The list of recurring exchanges says which ones have results or files kept on their page. See `docs/MANAGED_EXCHANGE.md`.

### Fixed

- An exchange over SFTP or a shared folder completes when one party checks the folder minutes apart and the other does not. Before, it could fail in the key exchange, or end with one party holding its results and the other waiting an hour and failing. Both parties need this release. If a partner stops during the key exchange, the run now ends at `inactivity_timeout_ms`, one hour by default.
- A run that ends while it is sending your columns now writes an exchange record once any of them may have reached your partner, whatever ended it: over SFTP or a shared folder while the file with your columns is being put in place, and over a direct or relayed connection once the first piece was sent. See `docs/spec/EXCHANGE_RECORD.md`.
- In the web app, opening another page no longer stops a recurring exchange you run yourself, or loses its files. The run goes on until you close or reload the window, and a question it asks shows on whichever page is open. The exchange's page has a **Stop this run** button and offers the files that are not in your folder. The browser asks before the window closes while the run is under way or a file is not downloaded. See `docs/MANAGED_EXCHANGE.md`.
- In the web app, you can stop sending a column that a recurring exchange also matches on, or send one it matches on, under **Columns you send** on the exchange's page. Before, its checkbox could not be changed. See `docs/MANAGED_EXCHANGE.md`.
- In the web app, a limit on days of inactivity that you add, change or turn off while a recurring exchange is running, before the run saves its next shared secret, applies to that secret.
- In the web app, a recurring exchange's run that fails after it has saved the next shared secret shows and records what went wrong, even where the secret it began with has expired by then.
- An SFTP run on the command line that fails on a server's reply it cannot use always ends with a failure code. Before, it could end with exit code 0, so a scheduler took it as done. See `docs/WHEN_A_RUN_FAILS.md`.
- On the command line, an SFTP run stops with a failure code and the server's own message when the server refuses to store a file, such as when its disk or your quota is full. Before, the run could go on as if the file was sent and end with exit code 0. Free some space on the server, then run again. See `docs/WHEN_A_RUN_FAILS.md`.
- On the command line, an SFTP run whose connection is reset partway goes on: it connects again and repeats the step that was cut, as it does after a connection that is closed. Before, every attempt to connect again failed and the run ended.
- In the web app, removing a recurring exchange while one of its runs is under way stops a run that still waits for your partner, and leaves nothing of any run in the browser. Before, the run went on, and could still store its results or its disclosure record after the removal; what such a run left is cleared when the app next starts.
- In the web app, a recurring exchange's scheduled window that passes while a setting or an SFTP server's fingerprint holds its runs is never counted as missed. Before, it was counted if you corrected the setting or trusted the fingerprint before the app next checked the schedule. See `docs/MANAGED_EXCHANGE.md`.
- Answering yes to your partner's changed linkage terms no longer saves a name given with `--identity` for one run into `alcove.yaml`. The name the file had stays. See `docs/CLI.md`.
- When one partner changes from one shared folder to two, or back, and the other does not, the failed run's message says that one of you may use one folder and the other two, and how to change it, instead of blaming the connection or suggesting that you delete your partner's current file or files an earlier exchange kept. See `docs/WHEN_A_RUN_FAILS.md`.
- A CSV file whose lines end in both ways, CRLF and LF, such as one made by joining two exports, is read whole. Before, where the CRLF lines came first, a file with one column could lose most of its records without a message and one with more could be refused; where the LF lines came first, a carriage return stayed on later values. A large file with quoted values and CRLF line ends is no longer refused as malformed. The record of an earlier exchange that read such a file wrongly may not match the file when it is verified. See `docs/spec/PARSED_INPUT_BOUNDS.md`.
- In the web app, an SFTP exchange works with a server that renews its encryption keys during a connection, after a set amount of data or a set time.

## [0.9.0-beta.3] - 2026-12-28

### Added

- `alcove config show` prints each setting of a configuration with its value, where the value comes from, and any problem, and a `--json` form for a program. See `docs/CLI.md`.
- A linkage field of type `common_id` (Common ID) matches on an ID number both partners hold. A column named `Common ID`, `CIN`, or `Medicaid ID` gets the type, and is picked as your record identifier only when it is the file's only ID column and no key matches on it. See `docs/EXCHANGE_REFERENCE.md`.
- Alcove builds on a FIPS base image your agency has approved, such as Amazon Linux 2023 or Red Hat UBI, with one `docker build` command, and names that base's module at every start. See `docs/RUNNING_THE_CONTAINER.md`.
- `alcove check` reports, before a run, each file or folder a configuration names that this machine cannot use, with the setting and what to do, and a `--json` form for a program. See `docs/CLI.md`.
- The web app creates and accepts an SFTP invitation that uses separate folders, or whose inviter keeps the exchange files, and saves the exchange as recurring. It imports an `alcove.yaml` with either setting to run here. See `docs/WEB_APP.md`.
- Preview: a Windows installer for Alcove without a container, with the `alcove` command and the console. The release's notes say whether it has the installer. It is not signed, so Windows warns you when you install it. The container image stays the recommended default. See `docs/NATIVE_INSTALL.md`.
- In the console, the review step of an opened WebRTC `alcove.yaml` sets, changes, or removes your own relay: TURN servers, a WebSocket relay, and a relay registrar. A TURN entry with a username and credential keeps its values and comments. See `docs/CONSOLE.md`.
- `alcove config set signing.mode=certificate` turns signed receipts on in one step: it makes your signing key if you have none, and prints where it is and its fingerprint. See `docs/CLI.md`.

### Changed

- BREAKING: the private set intersection masks linkage values on P-384, with the RFC 9380 hash to the curve, in place of P-256. A party on an earlier release and one on this release cannot exchange: both stop before any linkage data is sent, with a message that the party on the older version must update. Update both parties. See `docs/spec/PROTOCOL.md`.
- BREAKING: 0.9.0-beta.2 refuses some configuration files and invitations this release writes. Update every machine that runs the exchange. See `docs/spec/EXCHANGE_FILE.md`.
- BREAKING: `--allow-memory-shortfall` is removed, so take it out of saved commands. A run that may need more memory than it has warns and goes on instead of being refused. An input that cannot fit the heap limit is still refused before connecting. See `docs/CLI.md`.
- BREAKING: `alcove config set` takes each setting as `NAME=VALUE`, named as `alcove.yaml` holds it, and `--unset NAME` takes the same names. It changes most settings of the file, credentials by the file that holds them. Its flags for single settings, the `--vault-*` ones included, and `--terms-file` are removed, so update saved commands. See `docs/CLI.md`.
- BREAKING: the CLI refuses an `alcove.yaml` holding a value no run can use, or one that would quietly give wrong results, before it connects. A file that ran before can stop, such as one with a relay port out of range or a cleaning step in `standardization` that gives every record no value. Run `alcove check` to list what to correct. See `docs/spec/EXCHANGE_FILE.md`.
- BREAKING: a run stops before it connects when a column it matches on has no value in any row, and names the column; the command line exits 64. A scheduled run that went ahead before can stop. Correct the input file, or allow the column to be blank: tick **May be blank** in the web app or the console, or list it in the new `allowed_blank_columns` setting. See `docs/EXCHANGE_REFERENCE.md`.
- BREAKING: releases no longer include `Start-Alcove.ps1` or `start-alcove.sh`, the console no longer shows a line that runs either again, and the guides and the accept kit no longer use them. Start the console with the `docker run` command, or, for a Windows network folder, with the command `Setup-AlcoveFileDrop.ps1` prints. Change a scheduled task that runs either script to the command the console shows or the one the setup script prints. See `docs/CONSOLE.md`.
- BREAKING: `alcove identity fingerprint` is now `alcove signing fingerprint`, and `alcove receipt verify` is now `alcove record verify`. An old name exits 64 and prints the new one, so update saved commands. See `docs/CLI.md`.
- BREAKING: `alcove record verify --partner-terms` is removed, and the web app's Verify page no longer takes pasted linkage terms, so update saved commands. The agreed-terms hash is checked with the agreed-terms file (`alcove-record-<time>.terms.json`) from either party's run, or, on the command line, with a signed receipt (`--signed-record`) and your configuration (`--config-file`). See `docs/CLI.md`.
- BREAKING: an on/off flag takes `yes`, `no`, `true`, `false`, `1`, or `0` after `=`. Another value, or one of those words after a space (`--retain-files true`), is refused, so update saved commands. Before, any word but `true` after `=` turned a flag off. `--verbose` cannot be turned off, so `--verbose=no`, `--no-verbose`, and a value after `-vv`, which all turned verbose logging on, are refused: remove them from saved commands. See `docs/CLI.md`.
- BREAKING: `alcove invite` no longer has a provisioning endpoint make a new server: `mode: create` of `connection.server.provision` is removed. A configuration that has it keeps working where it has the server's address. For a new server, make it with your own script and put its address in the file before you run `alcove invite`. See `docs/EXCHANGE_REFERENCE.md`.
- BREAKING: `alcove signing fingerprint --export-certificate` is removed and refused as an unknown option, so update saved commands. The console and the web app no longer save the certificate file, and the web app's Verify page no longer takes it: it checks a signed receipt with each party's fingerprint. See `docs/CLI.md` and `docs/WEB_APP.md`.
- BREAKING: `alcove identity fingerprint --upgrade`, and **Upgrade** in the console and the web app, are removed, and a partner's saved fingerprint no longer moves to their new signing key by itself. To add an ML-DSA-87 key, make a new signing key and, in the web app, choose it on each exchange. The next run with each partner stops until they check the new fingerprint with you and trust it. Both of you keep a note of the old fingerprint: receipts the old key signed verify only with it. See `docs/CLI.md` and `docs/WEB_APP.md`.
- BREAKING: the hosted web app's coordination server and relays are at `signal.`, `turn.`, `relay.` and `registrar.alcoveproject.org`. A network that allows their `data-bridge.org` names must add these. Change those names in each `alcove.yaml` and saved exchange, and replace invitations that hold them, within 90 days of this release. See `docs/NETWORK_REQUIREMENTS.md`.
- Birth dates written as `MMDDYYYY` numbers are read, also where a spreadsheet dropped the leading zero. Before, a column of them gave no usable value. See `docs/spec/DEFAULT_STANDARDIZATION.md`.
- More column names are recognized, such as `Surname`, `Given Name`, `Birth Date`, and `Patient Last Name`. A quick exchange matches on those columns and no longer sends them to the partner. See `docs/spec/DEFAULT_STANDARDIZATION.md`.
- The command line and the console use the proxy `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` name without `NODE_USE_ENV_PROXY=1`; `NODE_USE_ENV_PROXY=0` turns it off. See `docs/CLI.md`.
- A signed receipt whose copy of your partner's terms a later version cannot read is no longer refused: `alcove record verify` and the web app verify its signatures and report the agreed-terms hash as not checked, naming the cause. See `docs/spec/SIGNED_RECEIPT.md`.
- A result the CLI shows on a terminal has control characters, line breaks, and text-direction controls in its cells replaced with codes such as `<0a>`, and one line on stderr counts the cells changed. A pipe, a redirect, and `OUTPUT_FOLDER` get the exact bytes. See `docs/CLI.md`.
- `alcove config set` replaces or removes the signing identity file a configuration names, and warns where the new identity is not the one your partner pinned. See `docs/CLI.md`.
- The `unexpected_files` setting is removed. When a file Alcove does not recognize appears in the shared folder during a run, Alcove warns and goes on, and no longer stops the run. An `alcove.yaml` that still has the setting loads, and the setting has no effect. See `docs/EXCHANGE_REFERENCE.md`.
- In the web app, after a failed run of a recurring exchange, answering "No, or I'm not sure" to whether your partner confirmed it turns the schedule off, and no longer blocks invitations. An exchange an earlier version put on hold opens with its schedule off. See `docs/MANAGED_EXCHANGE.md`.
- Where the folder mounted at `/run/signing` holds a signing key, the console signs with it, as the command line does, and not with the one in the working folder. To go on with that one, name it in `signing.identity_file`. A shared-folder run whose shared folder holds your signing key is no longer refused: the console warns and goes on. See `docs/CONSOLE.md`.

### Fixed

- On the -fips image, the CLI processes the console starts run under the image's OpenSSL configuration, and so use its FIPS provider. See `docs/spec/SERVER_JOB_SUBPROCESS.md`.
- The key store block of `alcove.yaml` is read in both spellings, `key_store` and `keyStore`, as other settings are. See `docs/EXCHANGE_REFERENCE.md`.
- On Windows, create each scheduled task for Alcove again from the current line in `docs/CLI.md`, the guides or the web app's export. A task made from an earlier line runs a program named `alcove` or `docker` from the folder it starts in, when that folder holds one. The current line runs the program on your `PATH` only.

### Security

- The default image and the SFTP relay image move from Node.js 26.14.0 to 26.15.1, past Node.js's security release of 2026-12-09 (26.15.0), and from Alpine 3.25.0 to 3.25.1. The `-fips` image moves from Node.js 26.15.0 to 26.15.1, and to Amazon Linux 2023.12.20261219. See `docs/spec/CONTAINER_IMAGES.md` and `docs/spec/THIRD_PARTY_CODE.md`.

## [0.9.0-beta.2] - 2026-12-17

### Added

- The hosted web app runs SFTP exchanges in the browser, as either party, through an SFTP relay published as a signed container image, and saves a completed one as recurring to run again, on a schedule too. See `docs/WEB_APP.md`, `docs/MANAGED_EXCHANGE.md`, and `docs/DEPLOYMENT.md`.
- The web app signs exchange receipts, recurring runs included, with a signing identity it makes or loads from a command line identity file. See `docs/WEB_APP.md`.
- In exchanges that sign receipts, a partner's signing identity is pinned, and a changed one stops the run before any of your data is sent until you check it with your partner and trust it. See `docs/CLI.md`.
- The console accepts SFTP and shared-folder invitations as well as WebRTC ones, and its launchers run the exchange it set up from cron or Task Scheduler. See `docs/CONSOLE.md`.
- The CLI runs on Kubernetes, with a signed Helm chart published with each release, and can keep the shared secret in Vault or OpenBao in place of a key file. See `docs/RUNNING_THE_CONTAINER.md`.

### Changed

- BREAKING: the hosted web app is at `https://psi.alcoveproject.org`, the demo site at `demo.alcoveproject.org`, and the documentation at `alcoveproject.org`; each `data-bridge.org` name redirects to its counterpart. Give `alcove invite` and an SFTP relay's `--allowed-origin` the new address. What the web app saved at the earlier address stays there. See `docs/WEB_APP.md` to bring it over.
- BREAKING: relative paths written in `alcove.yaml`, and the default key file with `--config-file`, resolve against the configuration's folder rather than the directory the CLI runs in. See `docs/CLI.md`.
- BREAKING: 0.9.0-beta.1 refuses some configuration, key, and invitation files this release writes. Update both parties, and every machine that runs the exchange, to this release. See `docs/spec/EXCHANGE_FILE.md`.
- BREAKING: CLI commands are grouped by what they work on: `alcove update` and `alcove apply` moved under `terms`, `alcove enroll-relay` and `alcove doctor relay` under `relay`, `alcove probe-host-key` under `doctor`, `alcove fingerprint` under `identity`, and `alcove verify-receipt` under `receipt`. An old name exits 64 and prints the new one. See `docs/CLI.md`.
- BREAKING: a command given no signing identity path uses a default location, and `alcove invite` now refuses a signing configuration with no identity. See `docs/CLI.md`.
- The engine for transform regular expressions, re2js, is updated to 2.10.0, which refuses a pattern naming `constructor` or `isPrototypeOf` as a Unicode class, as in `\p{constructor}`. 0.9.0-beta.1 accepted both, though neither is a Unicode class. See `docs/spec/TRANSFORM_REGEX_DIALECT.md`.

### Security

- Exchanges add the post-quantum ML-KEM-1024 key exchange beside P-256 where both parties' runtimes support it, as the standard CLI image and Chromium-based browsers do, so a recorded exchange stays confidential against a later quantum computer. See `docs/spec/KEY_EXCHANGE.md`.
- Signed receipts add a post-quantum ML-DSA-87 signature beside ECDSA P-256 where the runtime supports it, outside the FIPS image. The CLI, the console, and the web app add the key to an existing signing identity, and a partner's pin accepts it on the next exchange. See `docs/CLI.md` and `docs/spec/SIGNED_RECEIPT.md`.

## [0.9.0-beta.1] - 2026-11-11

### Added

- The CLI exchanges over SFTP, a shared folder (`filedrop`), or WebRTC: recurring exchanges from a saved configuration, or a one-off with no configuration from a `zero-setup` URL. Over WebRTC either party may be a browser. See `docs/CLI.md` and `docs/DESIGN.md`.
- The web app runs invitation-based exchanges between two browsers: one side creates a single-use invitation link, and the partner opens it to review the terms and consent. See `docs/WEB_APP.md`.
- The web app saves a completed exchange as recurring and runs it again with the same partner without a new invitation, on a schedule when installed as an app. A recurring exchange exports to a credential file for backup or another device, or to the command line with the cron or Task Scheduler lines to run it there. See `docs/MANAGED_EXCHANGE.md`.
- The console, a browser interface to the CLI in the container image, lets an operator author and run one exchange without writing a configuration. It has no authentication, so publish it only on the host's loopback address, where only the operator's own machine reaches it. Launchers for Windows, macOS, and Linux, attached to each release, start it. See `docs/CONSOLE.md`.
- WebRTC exchanges connect on networks that block direct paths: the hosted web app offers the project's TURN relay, whose operator, the project, then learns both parties' addresses, and a CLI or browser exchange falls back to a WebSocket relay that forwards its encrypted messages unread. See `PRIVACY.md` and `docs/DESIGN.md`.
- Each party writes a local exchange record of what it disclosed, for a HIPAA or FERPA accounting of disclosures, and a CLI exchange with a signing identity also writes a receipt both parties sign with ECDSA over P-256. `alcove verify-receipt` and the web app's "Verify a receipt" page check either. See `docs/spec/EXCHANGE_RECORD.md`.
- Matching options: the built-in rules come in highest precision and broader matching, which a quick exchange, `alcove init`, and the web app start with; a key can match on several values per record (`split_on`) or on approximate variants (`generate_fuzzy_comparisons`, `swap`); and `deduplicate: true` lets several of a party's records link to one partner record. See `docs/EXCHANGE_REFERENCE.md`.
- The `single-pass` linkage strategy runs every agreed key in one PSI exchange for a high-latency channel, a consented disclosure tradeoff against the default per-key `cascade`. See `docs/EXCHANGE_REFERENCE.md`.
- Count-only (`psi-c`) exchanges, intended only for research, show both parties only the number of records in common. See `docs/EXCHANGE_REFERENCE.md`.
- Linkage values are standardized before matching: each semantic type has a default pipeline, used when an exchange authors no `standardization` block, and every transform regular expression is evaluated under one RE2 dialect on both parties. Release 0.1.0 had neither, so no default pipeline or pattern meaning changed from it. See `docs/spec/DEFAULT_STANDARDIZATION.md` and `docs/spec/PROTOCOL.md`.
- The container image is published in a default and a FIPS variant (`X.Y.Z-fips`, with the CMVP-validated OpenSSL FIPS provider for Amazon Linux 2023), at `docker.io/gumdi/alcove` and `ghcr.io/georgetown-mdi/alcove`, signed with Cosign and with build provenance attested. Each release also attaches a signed manifest of the hosted web app's files. See `docs/RELEASES.md` and `docs/COMPLIANCE_CRYPTOGRAPHY.md`.
- Two builds use the highest protocol version both support, and refuse with the cause named before any data moves when they share none; from 1.0.0, a version is retired only at a major release. See `docs/RELEASES.md`.

### Changed

- BREAKING: the product is renamed Alcove, from psilink: the command is `alcove`, not `psi-link`, and the container image moves from `docker.io/vdorie/psi-link`, which takes no new release, to `ghcr.io/georgetown-mdi/alcove` and `docker.io/gumdi/alcove`. See `docs/notes/rename-to-alcove.md`.
- BREAKING: the container image runs unprivileged as uid 1000 instead of root. A bind-mounted working directory must be writable by uid 1000: run the container as your own account with `--user`, or `chown -R 1000:1000` the directory. See `docs/RUNNING_THE_CONTAINER.md`.
- BREAKING: the exchange record format starts at version 1 in this release, so the web app does not read a record an earlier hosted build wrote. A recurring exchange whose accounting of disclosures an earlier build stored says so on its page: download the stored records, then start a fresh accounting so its runs file their records again. See `docs/spec/MANAGED_DISCLOSURE_ACCOUNTING.md`.
- BREAKING: the web app opens on the browser's recurring exchanges once one exists and on the quick path otherwise, and the legacy web interface is removed. See `docs/WEB_APP.md`.

### Security

- Recurring CLI exchanges are encrypted end-to-end with an application-layer AEAD and authenticated with a P-256 key exchange, and SFTP connections verify the server host key fail-closed. The web app and the CLI apply the same encryption on every WebRTC exchange. See `docs/SECURITY_DESIGN.md` and `docs/spec/CHANNEL_SECURITY.md`.
- The web app and the console send a Content-Security-Policy that runs only the app's own scripts, so an injected inline script or a script from another site does not run. See `docs/SECURITY_DESIGN.md`.

## [0.1.0] - 2026-05-08

Initial proof-of-concept release.

### Added

- Web application: browser-based PSI over WebRTC using ephemeral invitation links.
- Built-in PeerJS peer-coordination server in the web application, served under `/api/`.
- SFTP transport for recurring exchanges between two parties via the CLI.
- `exchange` CLI command: run an exchange over an SFTP connection and predefined linkage rules.
- PSI protocol implementation wrapping the OpenMined PSI WebAssembly module (`@openmined/psi.js`).
