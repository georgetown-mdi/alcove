# The relay's cloud resources

This root declares the AWS and Cloudflare resources of the project's standing relay host: what [`infra/relay/aws/provision.md`](../relay/aws/provision.md) describes building by hand, created in the project's AWS member account.

It declares no host configuration. coturn, the 443 front, the registrar, the WebSocket relay and its memory limit (`MemoryMax` in [`alcove-relay-websocket.service`](../relay/alcove-relay-websocket.service)), the certificates and the counts publisher are [`infra/relay`](../relay/README.md)'s, installed on the host by `infra/relay/install.sh`; the broker is [`infra/broker`](../broker/README.md)'s, and the host pull [`infra/host-pull`](../host-pull/README.md)'s. Every other record in the zone, and the no-mail and `_acme-challenge` records on the relay's names, are [`infra/hosted`](../hosted/README.md)'s. The instance's role and instance profile, the state bucket and the roles that plan and apply this root are [`infra/account`](../account/README.md)'s; this root creates no IAM resource.

A merge into `staging` applies it through GitHub OIDC, in the GitHub environment `infra-relay-apply`; pull-request plans run in `infra-plan`, and the scheduled drift plan in `infra-drift` ([infra/account/README.md](../account/README.md#credentials)). The workflow that does so is not yet in the repository.

## What it declares

| File | What it holds |
| --- | --- |
| `network.tf` | A VPC (`10.0.0.0/16`) with one subnet (`10.0.0.0/24`), an internet gateway, and a route table sending `0.0.0.0/0` to the gateway. The relay's security group, `alcove-relay`, with the inbound ports of provision.md, [Ports](../relay/aws/provision.md#ports): TCP 443 and UDP 49152-49200 from any IPv4 address, TCP 8443 from any IPv4 address for the broker ([infra/broker/README.md, Port 8443, and 443 through the relay's front](../broker/README.md#port-8443-and-443-through-the-relays-front)), TCP 22 from `ssh_source_cidrs`, and `registrar_port` from `registrar_port_source_cidrs`; all outbound. The network has no IPv6, so no rule names `::/0` |
| `instance.tf` | The instance: `t4g.nano`, the latest Amazon Linux 2023 arm64 AMI from AWS's public SSM parameter, the root volume of the AMI's size as encrypted `gp3`, IMDSv2 required with a hop limit of 1, and the instance profile `alcove-relay-instance`, looked up by name. Its network interface, made before it, and the Elastic IP on that interface (`prevent_destroy`) |
| `alarms.tf` | The SNS topic `alcove-relay-alarms` with an email subscription to `alarm_email`, and the nine relay alarms of provision.md, [Alarms](../relay/aws/provision.md#alarms), each notifying the topic. The billing alarm and its topic are the management account's |
| `dns.tf` | An unproxied `A` record for each of the relay's four names, `turn`, `signal`, `relay` and `registrar` (`prevent_destroy`), holding `relay_record_address`, and the `import` blocks that adopt the existing records |
| `variables.tf` | Every account-specific value, with no default ([Variables](#variables)) |
| `providers.tf` | The AWS provider, in `us-west-2`, refusing any account but `account_id` and tagging every resource `alcove:root = relay`; the Cloudflare provider |
| `outputs.tf` | The Elastic IP and the instance id |

- **The tag.** The relay apply role can change or delete only an EC2 resource tagged `alcove:root = relay`, and writes only alarms and topics named `alcove-relay-*` ([infra/account/README.md](../account/README.md#relay-apply-role)).
- **The user-data** installs `git` and clones `staging` into `/opt/alcove-src`, and nothing else. It holds no credential and no host state, since anything on the box can read it from the instance metadata service; both are copied over SSM at the [cut-over](#the-cut-over).
- **A new AMI or a user-data edit plans nothing.** The instance ignores changes to `ami` and `user_data` after it is created, so a new Amazon Linux release does not replace the running relay. A relaunch on the current AMI is a deliberate `tofu apply -replace=aws_instance.relay`. It keeps the address: the Elastic IP is on the network interface, which outlives the instance.

## Variables

Every value is in a gitignored `terraform.tfvars` (template: `terraform.tfvars.example`). In a workflow, the whole file comes from one secret of the job's GitHub environment.

| Variable | What it is, and where it comes from |
| --- | --- |
| `account_id` | The member account: `infra/account`'s `account_id` |
| `cloudflare_zone_id` | The zone the relay's names are in: `infra/hosted`'s `cloudflare_zone_id` |
| `relay_names` | The four names, keyed `turn`, `signal`, `relay` and `registrar`: the names in `infra/hosted`'s `dns_only_names` |
| `relay_record_ids` | Each name's existing record id, keyed the same way: the `id` of `GET https://api.cloudflare.com/client/v4/zones/<zone-id>/dns_records?name=<name>&type=A` |
| `relay_record_address` | The address the four names resolve to. Until the cut-over, the address the records already hold, so the first apply changes no record |
| `alarm_email` | The address the alarm topic emails |
| `ssh_source_cidrs` | The owner's address, as a `/32`, for TCP 22. Empty opens no port 22; the host is administered over SSM |
| `registrar_port`, `registrar_port_source_cidrs` | `ALCOVE_RELAY_REGISTRAR_PORT` from the host's `relay.env`, and the operator addresses still configured with it. An empty list opens no rule |
| `network_out_alarm_bytes` | The largest hourly `NetworkOut` sum of the relay instance in the last full month ([infra/relay/README.md, The alarms](../relay/README.md#the-alarms)) |
| `relay_total_quota` | `ALCOVE_RELAY_TOTAL_QUOTA` from the host's `relay.env`; the enrollment alarm fires above 30 times it |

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

The first apply creates the network, the instance, the Elastic IP, the topic and the alarms, and imports the four records. Since `relay_record_address` holds the address the records already have, the plan lists each record as an import with no change, and no client resolves anything new.

- **The subscription.** AWS emails `alarm_email` a confirmation link, and the topic emails nothing until it is followed.
- **The host.** The instance boots with a checkout and no relay. It serves nothing until the cut-over installs it.
- **The heartbeat alarm.** Nothing publishes the relay's metrics until the cut-over's install step, so the heartbeat alarm is in ALARM until then. Following the subscription's confirmation link only after the cut-over avoids those emails.

### The cut-over

1. **Copy the host state** from the hand-built relay to the new instance over SSM: `/etc/alcove-relay` whole (`relay.env`, `acme.env`, the registrar token, coturn's secret, the certificate) and `/var/lib/alcove-relay` (the secrets table, without which every exchange registered at the relay has to enroll again).
2. **Admit the new address on the ACME token.** Where `acme.env` holds a Cloudflare token with an IP filter, add the `relay_address` output to the filter, or the next renewal on the new instance fails.
3. **Install.** Set up the broker and the host pull as [infra/broker/README.md](../broker/README.md) and [infra/host-pull/README.md](../host-pull/README.md) describe, then run `infra/relay/install.sh` as root from the checkout, which ends with `infra/relay/verify.sh`. Read its output.
4. **Re-point the names.** Change `relay_record_address` to the `relay_address` output, in `terraform.tfvars` and the environment secret that holds it. The plan lists exactly the four records' `content` changing; review and apply it.
5. **Check on the public names.** Run `infra/relay/verify.sh` again once the names resolve to the new address. Only after that passes, delete the hand-built relay's instance, its Elastic IP, and its `alcove-relay-alarms` topic and alarms in the management account. The billing alarm and its topic stay; they belong to the management account.

## Credentials

Credentials come from the environment, never from a variable: the AWS provider and the S3 backend read `AWS_PROFILE` or the `AWS_*` variables, and the Cloudflare provider `CLOUDFLARE_API_TOKEN`.

### AWS roles

- **Plan:** `alcove-infra-plan`, in the environments `infra-plan` and `infra-drift`. Its provider, permissions, scope, expiry and storage are [infra/account/README.md, Plan role](../account/README.md#plan-role). A plan runs with `-lock=false`.
- **Apply:** `alcove-relay-apply`, in the environment `infra-relay-apply`: [infra/account/README.md, Relay apply role](../account/README.md#relay-apply-role).

### Cloudflare plan token

- **Provider:** Cloudflare, an API token.
- **Permissions:** Zone -> DNS -> Read. This root needs nothing else. Where the plan environments' token also serves `infra/hosted`'s plans, it holds the read permissions [infra/hosted/README.md](../hosted/README.md#state-and-credentials) lists as well.
- **Scope:** the zone `cloudflare_zone_id` names.
- **Expiry:** no expiry. A token that expires breaks a plan on a date nobody watches; it is rotated after an incident instead.
- **Storage:** the secret `CLOUDFLARE_API_TOKEN` of the GitHub environments `infra-plan` and `infra-drift`.

### Cloudflare apply token

- **Provider:** Cloudflare, an API token.
- **Permissions:** Zone -> DNS -> Edit, and nothing else.
- **Scope:** the zone `cloudflare_zone_id` names.
- **Expiry:** no expiry, for the reason above.
- **Storage:** the secret `CLOUDFLARE_API_TOKEN` of the GitHub environment `infra-relay-apply`.

**A limit:** Cloudflare grants DNS Edit on a whole zone, not on chosen records. The apply token can therefore change `infra/hosted`'s records in the same zone too, the public names of the web application included. The two roots are kept apart at AWS, by the apply roles, but not at Cloudflare.

## Not yet observed

Nothing here has been applied to an AWS account or a Cloudflare zone. On 2026-12-14, with OpenTofu 1.13.2, AWS provider 6.75.0 and Cloudflare provider 5.30.0, against a local AWS emulator (moto) and a stand-in for Cloudflare's DNS records API:

- The first plan imported the four records with no change and created the rest; the apply completed and the next plan showed no changes.
- A changed AMI parameter and an edited user-data planned no change; `-replace=aws_instance.relay` relaunched the instance on the same interface and address.
- A changed `relay_record_address` planned an in-place change of the four records' `content` alone.

Not yet known:

- **`ec2:DetachNetworkInterface`.** The relay apply role does not grant it, and the AWS provider called it, against the emulator, while destroying the network interface. Only a change that destroys the interface needs it.
- **`iam:GetUser`.** The provider called it first to find the account id, and neither role grants it. With role credentials the provider is expected to fall back to `sts:GetCallerIdentity`; the first workflow run observes this.
- **The live records' TTL, comment and tags.** The root declares automatic TTL and no comment or tag; a record that differs plans a change to that field at import.
- **The root volume's size.** The root takes the AMI's size; the hand-built relay's is not recorded.
