# The relay's cloud resources

This root declares the AWS and Cloudflare resources of the project's standing relay host: what [`infra/relay/aws/provision.md`](../relay/aws/provision.md) describes building by hand, created in the project's AWS member account.

It declares no host configuration. coturn, the 443 front, the registrar, the WebSocket relay and its memory limit (`MemoryMax` in [`alcove-relay-websocket.service`](../relay/alcove-relay-websocket.service)), the certificates and the counts publisher are [`infra/relay`](../relay/README.md)'s, installed on the host by `infra/relay/install.sh`; the broker is [`infra/broker`](../broker/README.md)'s, and the host pull [`infra/host-pull`](../host-pull/README.md)'s. Every other record in both zones, and the no-mail records on the relay's names in the first, are [`infra/hosted`](../hosted/README.md)'s. The instance's role and instance profile, the state bucket and the roles that plan and apply this root are [`infra/account`](../account/README.md)'s; this root creates no IAM resource.

A merge into `staging` applies it through GitHub OIDC, in the GitHub environment `infra-relay-apply`; pull-request plans run in `infra-plan`, and the scheduled drift plan in `infra-drift` ([infra/account/README.md](../account/README.md#credentials)). The workflow that does so is [`.github/workflows/infra_relay.yaml`](../../.github/workflows/infra_relay.yaml).

## What it declares

| File | What it holds |
| --- | --- |
| `network.tf` | A VPC (`10.0.0.0/16`) with one subnet (`10.0.0.0/24`), an internet gateway, and a route table sending `0.0.0.0/0` to the gateway. The relay's security group, `alcove-relay`, with the inbound ports of provision.md, [Ports](../relay/aws/provision.md#ports): TCP 443, UDP 3478 and UDP 49152-49200 from any IPv4 address, TCP 8443 from any IPv4 address for the broker ([infra/broker/README.md, Port 8443, and 443 through the relay's front](../broker/README.md#port-8443-and-443-through-the-relays-front)), TCP 22 from `ssh_source_cidrs`, and `registrar_port` from `registrar_port_source_cidrs`; all outbound. The network has no IPv6, so no rule names `::/0` |
| `instance.tf` | The instance: `t4g.nano`, the latest Amazon Linux 2023 arm64 AMI from AWS's public SSM parameter, the root volume of the AMI's size, 8 GiB, as encrypted `gp3`, IMDSv2 required with a hop limit of 1, and the instance profile `alcove-relay-instance`, looked up by name. Its network interface, made before it, and the Elastic IP on that interface (`prevent_destroy`) |
| `alarms.tf` | The SNS topic `alcove-relay-alarms` with an email subscription to `alarm_email`, and the fifteen relay alarms, each notifying the topic; two of them also stop the instance once it has sent about $1 of traffic in a day. Their thresholds are derived in [infra/relay/README.md, The alarms](../relay/README.md#the-alarms). The billing alarm and its topic are the management account's |
| `dns.tf` | An unproxied `A` record for each of the relay's four names, `turn`, `signal`, `relay` and `registrar` (`prevent_destroy`), holding `relay_record_address`, and the `import` blocks that adopt the existing records. With `second_zone` set, the same for each name it lists in the second zone (`second_zone_relay_name`), created rather than imported ([The second zone](#the-second-zone)) |
| `variables.tf` | Every account-specific value, with no default apart from `second_zone`'s, which declares nothing ([Variables](#variables)) |
| `providers.tf` | The AWS provider, in `us-west-2`, refusing any account but `account_id` and tagging every resource `alcove:root = relay`; the Cloudflare provider |
| `outputs.tf` | The Elastic IP and the instance id |

- **The tag.** The relay apply role can change or delete only an EC2 resource tagged `alcove:root = relay`, and writes only alarms and topics named `alcove-relay-*` ([infra/account/README.md](../account/README.md#relay-apply-role)).
- **The user-data** adds a 2048 MB swapfile and nothing else: on a `t4g.nano` with no swap, `dnf` is killed for lack of memory. `install.sh` keeps an existing swapfile. The user-data holds no credential and no host state, since anything on the box can read it from the instance metadata service; both are copied over SSM ([Bringing up a host](#bringing-up-a-host)).
- **A new AMI or a user-data edit plans nothing.** The instance ignores changes to `ami` and `user_data` after it is created, so a new Amazon Linux release does not replace the running relay. A relaunch on the current AMI is a deliberate `tofu apply -replace=aws_instance.relay`, followed by [Bringing up a host](#bringing-up-a-host). It keeps the address: the Elastic IP is on the network interface, which outlives the instance.

## Variables

Every value is in a gitignored `terraform.tfvars` (template: `terraform.tfvars.example`). In a workflow, the whole file comes from one secret of the job's GitHub environment.

| Variable | What it is, and where it comes from |
| --- | --- |
| `account_id` | The member account: `infra/account`'s `account_id` |
| `cloudflare_zone_id` | The zone the relay's names are in: `infra/hosted`'s `cloudflare_zone_id` |
| `relay_names` | The four names, keyed `turn`, `signal`, `relay` and `registrar`: the names in `infra/hosted`'s `dns_only_names` |
| `relay_record_ids` | Each name's existing record id, keyed the same way: the `id` of `GET https://api.cloudflare.com/client/v4/zones/<zone-id>/dns_records?name=<name>&type=A` |
| `second_zone` | Optional. The second zone's id, `zone_id`, which is `infra/hosted`'s `second_zone_id`, and the four names in it, `relay_names`, keyed as `relay_names` is ([The second zone](#the-second-zone)) |
| `relay_record_address` | The address every relay name resolves to, in both zones, normally the `relay_address` output |
| `alarm_email` | The address the alarm topic emails |
| `ssh_source_cidrs` | The owner's address, as a `/32`, for TCP 22. Empty opens no port 22; the host is administered over SSM |
| `registrar_port`, `registrar_port_source_cidrs` | `ALCOVE_RELAY_REGISTRAR_PORT` from the host's `relay.env`, and the operator addresses still configured with it. An empty list opens no rule |
| `network_out_alarm_bytes` | The largest hourly `NetworkOut` sum of the relay instance in the last full month ([infra/relay/README.md, The alarms](../relay/README.md#the-alarms)) |
| `relay_total_quota` | `ALCOVE_RELAY_TOTAL_QUOTA` from the host's `relay.env`; the full-relay alarm fires at it, and the enrollment alarm above 30 times it |

## Applying

```sh
cd infra/relay-cloud
cp backend.hcl.example backend.hcl            # fill in the state bucket
cp terraform.tfvars.example terraform.tfvars  # fill in every <...>
export AWS_PROFILE=<member-account profile> CLOUDFLARE_API_TOKEN=<token>
tofu init -backend-config=backend.hcl
tofu plan -out=relay.tfplan
tofu apply relay.tfplan
```

A plan prints the account id, the addresses and the names. Do not paste plan output anywhere public.

### The first apply

The stop action of the two shutoff alarms needs the role `AWSServiceRoleForCloudWatchEvents`, so apply [`infra/account`](../account/README.md#role-for-alarm-actions) first.

The first apply creates the network, the instance, the Elastic IP, the topic and the alarms, and imports the four records. Since `relay_record_address` holds the address the records already have, the plan lists each record as an import with no change, and no client resolves anything new.

- **The subscription.** AWS emails `alarm_email` a confirmation link, and the topic emails nothing until it is followed.
- **The host.** A new instance boots with a swapfile and no relay, and serves nothing until [Bringing up a host](#bringing-up-a-host) installs it.
- **The heartbeat alarm.** Nothing publishes the relay's metrics until the relay's `install.sh` runs, so the heartbeat alarm is in ALARM until then. Following the subscription's confirmation link only after that install avoids those emails.

### The second zone

`second_zone` declares the relay's four names in a second zone too, `alcoveproject.org`, beside the first zone's, all at `relay_record_address`. Left out, this root declares nothing there. A value with only one of its two parts, or without exactly the four names, fails the plan, naming what is wrong.

To turn it on, in this order:

1. Give both Cloudflare tokens the second zone ([Cloudflare plan token](#cloudflare-plan-token), [Cloudflare apply token](#cloudflare-apply-token)).
2. Check that no name to be added has a record there (`dig +short <name>` prints nothing). The records are created, not imported, and a second `A` record on a name would send some clients to its address.
3. Add the value to `terraform.tfvars`, store it in `TFVARS_RELAY` of the environment the drift plan reads, plan it, and read the plan. It adds four records and changes none, and the run fails on that difference. A commit whose root does not declare `second_zone` plans no change with it, only a warning.

   ```sh
   gh secret set TFVARS_RELAY --env infra-drift --repo georgetown-mdi/alcove < infra/relay-cloud/terraform.tfvars
   gh workflow run infra_drift.yaml --ref main
   ```

4. Store it in `infra-plan` and `infra-relay-apply` with the same command ([infra/account/README.md, Secrets](../account/README.md#secrets)). Then start a run on `staging` (`gh workflow run infra_relay.yaml --ref staging`), or merge a change to this root, and approve its apply.

The zone's CAA records, at its apex, admit `letsencrypt.org` (`infra/hosted`'s `second_zone.tf`), which issues the relay host's certificates. The records alone change nothing on the host: it answers at the new names, and has certificates for them, after [Adding a name](../relay/README.md#adding-a-name).

Once the records exist, a run whose `TFVARS_RELAY` has no `second_zone` fails at the plan, since `prevent_destroy` refuses their removal.

### Bringing up a host

These steps install the relay on a new instance from a previous host's state, as root over SSM, in this order.
A relaunch (`tofu apply -replace=aws_instance.relay`) keeps the network interface and its address, and an interface belongs to one instance at a time, so the previous instance is gone before the new one boots.
For a relaunch, take step 5's copy off the previous instance before the apply, and skip the record change in step 10.

1. **Swap.** `swapon --show` lists `/swapfile`, which the user-data adds. If it does not, add one as `infra/relay/install.sh` does before going on: without it, `dnf` runs out of memory on a `t4g.nano`.
2. **Packages.** `dnf -y install tar xz libatomic docker git`, `git` being for step 8's host pull, then `systemctl enable --now docker.service`.
3. **Node, lego and Cosign**, as [infra/broker/README.md, Install](../broker/README.md#install), steps 1, 3 and 4, describe, with the Node tarball's `npm` linked into `/usr/local/bin` too, for step 8's host pull.
4. **The broker's tree.** The signed archive of `main`'s tip, unpacked and linked from `/opt/alcove-broker/src`: the same README, steps 5 and 6.
5. **Copy the host state**, before either install script runs: `/etc/alcove-relay` (`relay.env`, `acme.env`, the registrar token, coturn's secret, the certificate), `/var/lib/alcove-relay` (the secrets table, without which every exchange registered at the relay has to enroll again) and `/etc/alcove-broker` (the broker's certificate and ACME account). Copy them as a tar stream with numeric owners and modes kept, then run SQLite's `pragma integrity_check` on the copied `/var/lib/alcove-relay/turndb`. An install script run first issues a new certificate, and the relay's starts coturn on an empty table.
   - Where `acme.env` holds a Cloudflare token with an IP filter, add the `relay_address` output to the filter, or the next renewal on the new instance fails.
6. **Install the broker:** `infra/broker/install.sh`, as [infra/broker/README.md, Install](../broker/README.md#install) describes. It renews the copied certificate only within 30 days of its expiry.
7. **Install the relay from the broker's tree:** `/opt/alcove-broker/src/infra/relay/install.sh`, not from another checkout. [infra/host-pull/README.md, Install](../host-pull/README.md#install), step 1, writes the deployed marker only when the relay's install ran at the broker tree's commit, and that tree is `main`'s, the one commit with a signed archive. The install ends with `infra/relay/verify.sh`; read its output.
8. **The host pull:** [infra/host-pull/README.md, Install](../host-pull/README.md#install), steps 1-3. Then run one pull by hand (`systemctl start alcove-host-pull.service`); `/var/lib/alcove-host-pull/status` reads `outcome=unchanged`.
9. **Check the host before the re-point.** On the instance, run `infra/relay/verify.sh` with `ALCOVE_RELAY_VERIFY_CONNECT` set to the instance's private address. Every probe then connects to this host while the names still resolve to the previous one.
10. **Re-point the names.** Change `relay_record_address` to the `relay_address` output, in `terraform.tfvars` and the environment secret that holds it. The plan lists exactly the relay names' records, four in each zone declared, with their `content` changing; review and apply it, and the next plan shows no changes. Once the names resolve to the new address, run `infra/relay/verify.sh` with no override.
11. **Retire the previous host last**, once step 10's check passes: its instance, its address, and any alarms and topic of its own. A relaunch leaves nothing to retire.

The move from the hand-built relay ran by these steps on 2026-12-14, except that the broker's tree was then a git clone with the scoped `npm ci` and core's signed build, and that the host pull's Install moved that clone into `trees/`. It ran with Node at the hand-built relay's version and lego 5.4.1; both `verify.sh` runs passed every probe. Retired in the management account: the hand-built relay's instance, its Elastic IP, its six `alcove-relay-*` alarms and its `alcove-relay-alarms` topic. The billing alarm and its topic, the `always-on-ssm` instance profile, and the hand-built relay's security group remain there.

## Credentials

Credentials come from the environment, never from a variable: the AWS provider and the S3 backend read `AWS_PROFILE` or the `AWS_*` variables, and the Cloudflare provider `CLOUDFLARE_API_TOKEN`.

### AWS roles

- **Plan:** `alcove-infra-plan`, in the environments `infra-plan` and `infra-drift`. Its provider, permissions, scope, expiry and storage are [infra/account/README.md, Plan role](../account/README.md#plan-role). A plan runs with `-lock=false`.
- **Apply:** `alcove-relay-apply`, in the environment `infra-relay-apply`: [infra/account/README.md, Relay apply role](../account/README.md#relay-apply-role).

### Cloudflare plan token

- **Provider:** Cloudflare, an API token.
- **Permissions:** Zone -> DNS -> Read. This root needs nothing else. Where the plan environments' token also serves `infra/hosted`'s plans, it holds the read permissions [infra/hosted/README.md](../hosted/README.md#state-and-credentials) lists as well.
- **Scope:** the zone `cloudflare_zone_id` names, and the zone `second_zone` names where it is set. A plan whose token cannot read a zone lists that zone's existing records as ones to create, with a warning that each is no longer reachable, rather than failing.
- **Expiry:** no expiry. A token that expires breaks a plan on a date nobody watches; it is rotated after an incident instead.
- **Storage:** the secret `CLOUDFLARE_API_TOKEN` of the GitHub environments `infra-plan` and `infra-drift`.

### Cloudflare apply token

- **Provider:** Cloudflare, an API token.
- **Permissions:** Zone -> DNS -> Edit, and nothing else.
- **Scope:** the zone `cloudflare_zone_id` names, and the zone `second_zone` names where it is set. The plan does not show a missing zone: the apply then fails with `403` on each record there, and leaves the first zone's records as they were. Add the zone to the token and start a new run.
- **Expiry:** no expiry, for the reason above.
- **Storage:** the secret `CLOUDFLARE_API_TOKEN` of the GitHub environment `infra-relay-apply`.

**A limit:** Cloudflare grants DNS Edit on a whole zone, not on chosen records. The apply token can therefore change `infra/hosted`'s records in both zones too, the public names of the web application included. The two roots are kept apart at AWS, by the apply roles, but not at Cloudflare.

## Not yet observed

Before the first apply, on 2026-12-14, with OpenTofu 1.13.2, AWS provider 6.75.0 and Cloudflare provider 5.30.0, against a local AWS emulator (moto) and a stand-in for Cloudflare's DNS records API:

- The first plan imported the four records with no change and created the rest; the apply completed and the next plan showed no changes.
- A changed AMI parameter and an edited user-data planned no change; `-replace=aws_instance.relay` relaunched the instance on the same interface and address.
- A changed `relay_record_address` planned an in-place change of the four records' `content` alone.

On 2026-12-26, with OpenTofu 1.13.13 and Cloudflare provider 5.30.0, `dns.tf` alone against a stand-in for Cloudflare's DNS records API:

- With the first zone's four records in state, setting `second_zone` planned four records to add and none to change, and the plan after the apply showed no changes.
- With the token refused in the second zone, the plan was the same; the apply failed with `403` on each of the four, and the first zone's records had no write.
- With the token refused only once the four existed, the plan listed them as ones to create, with the warning.
- With `second_zone` removed once the four existed, the plan failed on `prevent_destroy`.
- Before `variables.tf` declared it, a stored `second_zone` planned no change, with a warning.

Against the live account and zone on 2026-12-14, through the workflows:

- The first apply imported the four records and changed one, `signal`: it dropped the record's comment and set its TTL from 300 to automatic. The other three matched the root.
- The runs completed under the plan and relay apply roles' credentials with no authorization error, so neither role needs `iam:GetUser`.

Not yet known:

- **The second zone's records.** No apply has created them in the live zone.
- **`ec2:DetachNetworkInterface`.** The relay apply role does not grant it, and the AWS provider called it, against the emulator, while destroying the network interface. Only a change that destroys the interface needs it.