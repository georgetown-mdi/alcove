---
reader: Everyone
---

# Choose a guide

Alcove is open-source software that two organizations each run on their own machine or in their own browser. Choose your app and whether you are inviting or were invited.

| App | You are inviting | You were invited |
| --- | --- | --- |
| **Web app** In your browser, nothing to install. Runs with your partner live, once or on an agreed schedule. | [Invite with the web app](./web-invite.md) | [Accept with the web app](./web-accept.md) |
| **Console** A screen on your own machine, from the Docker image. For trying one exchange before moving it to the command line. | [Invite from the console](./console-invite.md) | [Accept in the console](./console-accept.md) |
| **Command line** A Docker or Podman container, run from cron or the Windows Task Scheduler. For recurring exchanges in a data pipeline. | [Invite a partner](./cli-invite.md) | [Accept an invitation](./cli-accept.md) |

On a Windows computer with no container engine, the console and the command line also have a [native install](../../docs/NATIVE_INSTALL.md). Its installer is a preview, and the Docker image is the recommended default.

Before anyone creates an invitation, settle with your partner what you match on, what each of you sends and who receives the result: [Agree on terms](./agree-on-terms.md).

## Three ways to connect

Agree with your partner which of these to use.

| Way to connect | What each of you needs | Pick it when |
| --- | --- | --- |
| **SFTP server** | An account on one SFTP server that both of you can reach. In the web app, also an SFTP relay, which whoever runs the server sets up in front of it. | One of you already has an SFTP server, or your networks block a direct connection. |
| **Shared folder** | The console or the command line, and one folder that both of you can read and write, such as a network share. | You already share a folder, such as two offices on one network. |
| **Direct**, called **Live, in this browser** in the web app and **WebRTC** elsewhere | Any of the three apps, and an internet connection. No server or folder of your own. | It is your first exchange, or you have no SFTP server or folder in common. |

Some networks block a direct connection. A relay can then pass the encrypted exchange between you, and the guide for your app says how to turn one on. For your network team: [Network and firewall requirements](../../docs/NETWORK_REQUIREMENTS.md).

## Your partner uses a different app

You and your partner do not have to use the same app. The inviter makes the kind of invitation the partner's app can accept:

| You use | Your partner uses | Who can invite | The invitation to make |
| --- | --- | --- | --- |
| Web app | Web app | Either of you | **Live, in this browser** |
| Web app | Console | Either of you | Web app: **Live, in this browser** or **Over SFTP, in this browser**. Console: the WebRTC channel, or SFTP. |
| Web app | Command line | Either of you | Web app: **Live, in this browser** or **Over SFTP, in this browser**; the partner runs `alcove accept` on the link. Command line: [Invite a partner](./cli-invite.md#if-your-partner-uses-the-console-or-the-web-app) on the WebRTC or SFTP channel. |
| Console | Console | Either of you | Any channel |
| Console | Command line | Either of you | Console: any channel; the partner accepts with `alcove accept` ([Accept an invitation](./cli-accept.md)). Command line: [Invite a partner](./cli-invite.md#if-your-partner-uses-the-console-or-the-web-app) on any channel. |
| Command line | Command line | Either of you | Any channel |

> [!NOTE]
> The web app runs WebRTC and SFTP exchanges, as inviter or acceptor, but not a shared folder. Over SFTP it needs a server named by a plain address. An SFTP exchange between the web app and the console has not been tested; one between the web app and the command line has, with either side inviting. Either side can use separate folders and keep the exchange files.
> The web app and the console run only an invitation that names its server, shared folder or coordination server. From the command line, that is any invitation made while `alcove.yaml` has a complete connection block ([If your partner uses the console or the web app](./cli-invite.md#if-your-partner-uses-the-console-or-the-web-app)).

## How an exchange works

1. The inviter creates an invitation: the agreed terms and a one-time secret.
2. The inviter sends it to the partner over a trusted channel, such as encrypted email, as a file or a link.
3. The partner reviews the terms and accepts.
4. You both run the exchange at the same time. Whoever starts first waits for the other: [how long each app waits](./agree-on-terms.md#timing).
5. Each of you keeps your own result, if the terms give you one, and an exchange record. Neither file leaves its owner.

A recurring exchange needs no new invitation: the two of you keep a shared secret that changes after every run.

If a run fails, see [When a run fails](../../docs/WHEN_A_RUN_FAILS.md).
