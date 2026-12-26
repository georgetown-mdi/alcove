# Provisioning the relay instance on AWS

The relay runs on a dedicated instance of its own, provisioned from the reference
in [the parent directory](../README.md) rather than configured by hand. This
file is the AWS half's host-side steps. The cloud resources are declared, not
built by hand:

- **[`infra/relay-cloud`](../../relay-cloud/README.md)** declares the network,
  the security group and its ports, the instance and its user-data, the
  Elastic IP, the relay's alarms and their topic, and the A records of the
  relay's names, `turn`, `signal`, `relay` and `registrar`. Its README
  holds the first apply and the steps that bring up a host.
- **[`infra/account`](../../account/README.md#relay-instance-role)** declares
  the instance's role and instance profile, `alcove-relay-instance`.

The standing relay runs on an instance on the stock Amazon Linux 2023 arm64 AMI
on the docker path, and carries a relayed exchange (see
[the deployment record](../../../docs/notes/webrtc-relay-deployment.md#what-the-standing-deployment-carried)).
The podman/Quadlet path has been driven only on a stand-in Fedora host.

## The instance

The root launches it ([infra/relay-cloud/README.md, What it declares](../../relay-cloud/README.md#what-it-declares)).
What the install depends on:

- **The AMI.** Nothing about the reference is AL2023-specific except `dnf` in
  `install.sh`. The AMI is stock: no image is baked.
- **On this AMI the relay runs under docker.** AL2023 publishes no `podman`
  package and carries no EPEL, so `install.sh` installs Docker Engine from
  `dnf` and supervises the container with `alcove-relay-docker.service` rather
  than the Quadlet unit. Nothing else about the install changes; see
  [Supervision and the container runtime](../README.md#supervision-and-the-container-runtime).
- **The size.** Move the root's instance type up one size if allocations are
  dropped under load. A standing relay is paid for while it idles, and that
  idle cost, not the per-exchange cent, is the figure this shape turns on (see
  [the deployment record](../../../docs/notes/webrtc-relay-deployment.md)).
- **The names are unproxied.** The ACME TLS-ALPN-01 challenge is answered on
  443 at the name's address, and the certificate is issued for the name. One
  name serves as the TURN realm, the certificate subject, and the host in the
  `turns:` URL a partner is given; a further one serves only as that host
  ([Adding a name](../README.md#adding-a-name)). The host renews by TLS-ALPN-01 and holds
  no DNS credential, and no DNS token exists for the relay
  ([Certificates](../README.md#certificates)).

## Ports

The root's security group, `alcove-relay`, declared in `network.tf`
([infra/relay-cloud/README.md](../../relay-cloud/README.md#what-it-declares)),
admits inbound:

| Port | Protocol | Source | Why |
| --- | --- | --- | --- |
| 443 | TCP | any IPv4 address | [The 443 front](../README.md#the-443-front): TURNS, and, where the host runs a registrar, the registrar, and each other service it routes by name, and the certificate authority's TLS-ALPN-01 validations. The whole client-facing surface, and the one port a restrictive network leaves open |
| 8443 | TCP | any IPv4 address | The broker's front, for clients that still name 8443 ([infra/broker/README.md](../../broker/README.md#port-8443-and-443-through-the-relays-front)) |
| 3478 | UDP | any IPv4 address | [STUN over UDP](../README.md#stun-over-udp): a party asks it for its public address |
| 49152-49200 | UDP | any IPv4 address | The relay range. A peer's traffic leaves here whatever transport the client arrived on |
| 22 | TCP | only the CIDRs in `ssh_source_cidrs` | Administration. The template's list is empty, which opens no port 22: the host is administered over SSM |
| `registrar_port`, the host's `ALCOVE_RELAY_REGISTRAR_PORT` | TCP | only the CIDRs in `registrar_port_source_cidrs` | The registrar's own port, only for an exchange still configured with it ([README.md, The registrar](../README.md#the-registrar)); one configured with the registrar's name reaches it on 443. The template's list is empty, which opens no rule. Each machine that uses this port needs it open outbound on its own network as well |

The root's network has no IPv6, so no rule admits an IPv6 address. Outbound is
unrestricted.

No other port is opened, TCP 3478 among them. coturn listens on `127.0.0.1`
for the plain TURN over TCP port the front passes TURN to (5350), and on the
instance's private address for STUN on 3478 (`aux-server` in
`turnserver.conf.tmpl`), over UDP alone: it opens no TCP listener on that
address ([README.md, STUN over UDP](../README.md#stun-over-udp)). The front's
own servers behind 443 (5347, 5348) and the ACME client's TLS-ALPN-01
listener (444) bind
`127.0.0.1`, so none is in the group,
and none would be reachable from outside if one were added.

## The instance role

The role and instance profile `alcove-relay-instance` are
[`infra/account`](../../account/README.md#relay-instance-role)'s: the AWS
managed policy `AmazonSSMManagedInstanceCore`, since the host is administered
through SSM, and `cloudwatch:PutMetricData` only in the namespace
`Alcove/Relay`, for [the counts publisher](../README.md#monitoring). The role
denies reading any Parameter Store parameter, which the managed policy would
otherwise allow and administration through SSM does not need. The role
needs nothing else for the alarms: CloudWatch reads the instance's own metrics
without it.

The demo box has a role of its own, `alcove-demo-instance`
([infra/account/README.md](../../account/README.md#demo-instance-role)).

## Alarms

The relay's alarms and their topic, `alcove-relay-alarms`, are declared in the
root's `alarms.tf` and created by its apply
([infra/relay-cloud/README.md](../../relay-cloud/README.md#what-it-declares)).
Their thresholds are derived as [the README](../README.md#the-alarms) states.
The billing alarm `alcove-account-estimated-charges` and its topic
`alcove-billing-alarms` are made by hand in the management account, in
us-east-1, and no root declares them.

## User-data

The root's user-data adds a swapfile, and nothing else
([infra/relay-cloud/README.md](../../relay-cloud/README.md#what-it-declares)).
It holds no credential: anything on the box can read user-data from the
instance metadata service. `/etc/alcove-relay/relay.env` and
`/etc/alcove-relay/acme.env`, the latter at mode 600, are written over an SSM
session after launch, copied from the previous host
([Bringing up a host](../../relay-cloud/README.md#bringing-up-a-host)) or, on
a relay with no previous host, from their templates
([Order of operations](../README.md#order-of-operations)). To hold down the
traffic bill, set `ALCOVE_RELAY_DAILY_BUDGET_GB` in `relay.env` too, 10 on the
project's host ([The traffic budget](../README.md#the-traffic-budget)).

Neither `lego` nor `acme.sh` is installed by `install.sh`; install whichever
`acme.env` names over the same session, before running `install.sh`.

**The metadata hop limit stays at 1 and IMDSv2 stays required.** `external-ip.sh`
reads IMDSv2 and needs no more than one hop. A relay is the box where an
unauthenticated metadata read matters most: an allocation toward
`169.254.169.254` is exactly what the configuration's `denied-peer-ip` rules
refuse, and admitting IMDSv1 would restore the surface those rules close.

## Retiring what the old box carried

The relay measurement's coturn ran as a user-space build, behind a self-signed
certificate, on the earlier demo box, made by hand in the management account.
On 2026-10-13 that box still listened on TCP 2222 and 443. [The demo
box](#the-demo-box) is a new instance that has never had that build. The earlier
box is deleted whole once the new one has run a demo.

## After the install

`install.sh` ends by running `verify.sh`, which is the only step that says
whether the result carries an exchange rather than merely starting. Read its
output; a relay that starts and cannot allocate looks identical from the console.

## The demo box

The demo box is the EC2 instance `sftp-demo` in us-west-2, in the member
account. It has the demo SFTP server and is not the relay.
[`infra/relay-cloud`](../../relay-cloud/README.md#the-demo-box) declares it, its
network, and its security group, which admits TCP 22 from any address, and says
how it is created. It is created stopped, with no SFTP accounts.

### Starting and stopping it

- **Env file.** Copy [`env.example`](env.example) to `env` (gitignored) and set
  the profile to the member account's. The scripts find the box by its tags,
  so no instance id is needed.
- **Start.** `infra/relay/aws/demo-up.sh` starts the instance and prints its
  public address. There is no DNS name, and the address changes on every start,
  so give the partner the printed address each time.
- **Update it before a demonstration.** Nothing updates the box while it is
  stopped, and its port is open to any address. Once it has started, take
  [steps 1 and 2 of Setting it up](#setting-it-up) before giving out the address.
- **Accounts.** `usera` and `userb` log in by password only and get SFTP only.
  Both see one folder, `/exchange`: use it as the exchange's directory. The
  passwords are not in the repository.
- **Stop.** `infra/relay/aws/demo-down.sh` stops the instance. Only the root
  volume still bills.

### Setting it up

Once, on a new or replaced box. Its disk keeps the result across stops.

1. Start it with `demo-up.sh`, which also logs the instance id, and open a shell
   on it. There is no key pair:

   ```sh
   aws ssm start-session --profile <member-account profile> \
     --region us-west-2 --target <instance id>
   ```

2. On the box, become root. Run this command by itself: it opens a new shell.

   ```sh
   sudo -i
   ```

   Check that `swapon --show` lists `/swapfile`, which the box adds at each
   start: without it, `dnf` runs out of memory. If it does not, stop and start
   the box and look again. Then install the updates:

   ```sh
   dnf -y upgrade --releasever=latest && reboot
   ```

   Amazon Linux 2023 locks `dnf` to the release the box was launched from;
   `--releasever=latest` moves it to the newest. The reboot starts the new
   kernel, ends the session, and keeps the public address.

3. Open a session again as in step 1, and run `sudo -i` by itself. Make the
   accounts and their folder:

   ```sh
   groupadd sftpusers
   useradd -M -d / -s /sbin/nologin -g sftpusers usera
   useradd -M -d / -s /sbin/nologin -g sftpusers userb
   install -d -m 755 /srv/sftp
   install -d -m 2770 -g sftpusers /srv/sftp/exchange
   ```

   Set the two passwords, running one command at a time: each asks for the
   password. Use long, random ones: the port is open to any address.

   ```sh
   passwd usera
   ```

   ```sh
   passwd userb
   ```

4. Limit the accounts to SFTP. `PubkeyAuthentication no` is there for a client
   with several keys in its agent, which would otherwise fail with "Too many
   authentication failures" before the password prompt.

   ```sh
   cat >> /etc/ssh/sshd_config <<'EOF'
   Match Group sftpusers
     ChrootDirectory /srv/sftp
     ForceCommand internal-sftp -u 0007
     PasswordAuthentication yes
     PubkeyAuthentication no
     DisableForwarding yes
     X11Forwarding no
     AllowAgentForwarding no
   EOF
   sshd -t && systemctl restart sshd
   ```

   Paste it without this list's indentation: `EOF` ends the text only at the
   start of a line.

5. From your own machine, `sftp usera@<address>` asks for the password, and `ls`
   shows `exchange`. Then stop the box with `demo-down.sh`.

These steps have not been run on the box.
