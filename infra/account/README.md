# The project's AWS account

This root declares what the project's AWS member account, `alcove-prod`, needs before any other root can be planned or applied from GitHub Actions:
the bucket that holds every root's state,
GitHub's OIDC identity provider,
the roles the infrastructure workflows assume,
and the relay instance's role and instance profile.
The relay's own resources are not here: they belong to the relay's root.

The maintainer applies it by hand, from his own machine, after its pull request merges.
No workflow applies it, and none is given a role that could:
the roles it declares are the workflows' permissions,
so a workflow that applied this root could widen its own permissions.
No role it declares can write IAM or read this root's state.

## What it declares

| File | What it holds |
| --- | --- |
| `state.tf` | The state bucket (`aws_s3_bucket.state`, `prevent_destroy`): object ownership `BucketOwnerEnforced`, all four public access blocks, versioning, default encryption SSE-S3 (`AES256`), a bucket policy denying any request made without TLS, and a lifecycle rule expiring noncurrent versions after 90 days |
| `github_oidc.tf` | GitHub's OIDC provider (`token.actions.githubusercontent.com`, audience `sts.amazonaws.com`) and the trust policy of each workflow role |
| `plan_role.tf` | The plan role, `alcove-infra-plan` |
| `relay_apply_role.tf` | The relay apply role, `alcove-relay-apply`, and the reads it shares with the plan role |
| `hosted_apply_role.tf` | The hosted apply role, `alcove-hosted-apply` |
| `relay_instance_role.tf` | The relay instance's role and instance profile, both `alcove-relay-instance` |
| `variables.tf` | The member account's id and the bucket's name, with no default |
| `providers.tf` | The AWS provider, in `us-west-2`, refusing any account but `account_id`, and tagging every resource `alcove:root = account` |
| `outputs.tf` | The bucket's name and each role's ARN |

## State layout

One bucket holds every root's state, one key prefix per root:

| Root | State object | Lock object |
| --- | --- | --- |
| `infra/account` | `alcove/account/terraform.tfstate` | `alcove/account/terraform.tfstate.tflock` |
| `infra/hosted` | `alcove/hosted/terraform.tfstate` | `alcove/hosted/terraform.tfstate.tflock` |
| `infra/relay` | `alcove/relay/terraform.tfstate` | `alcove/relay/terraform.tfstate.tflock` |

- **Locking:** the S3 backend's own lock object (`use_lockfile = true`), written beside the state at `<key>.tflock`. There is no DynamoDB table.
- **`workspace_key_prefix`:** each root's `backend.hcl` sets it to `alcove/<root>/workspaces`. Every `tofu init` and `plan` lists the bucket under that prefix to find the root's workspaces, `env:/` when it is unset, and a role may list only under its own roots' prefixes. Observed with OpenTofu 1.13.2 against a stand-in S3 endpoint (2026-12-14): with the setting, the listing's prefix was `alcove/relay/workspaces/`; without it, `env:/`. A `backend.hcl` without it fails a workflow's `tofu init` with `AccessDenied`.
- **Values:** the bucket name is in `terraform.tfvars` and each root's `backend.hcl`, both gitignored. No state location is in the repository.

A plan prints the account id and the bucket name. Do not paste plan output anywhere public.

## Credentials

Each workflow role is assumed with `sts:AssumeRoleWithWebIdentity` through GitHub's OIDC provider, by a job whose token has the audience `sts.amazonaws.com` and the subject `repo:georgetown-mdi/alcove:environment:<environment>`.
A job's token names its environment only when the job runs in one, and only under GitHub's default subject format for the repository.
So the environment's protection rules decide which jobs reach a role: set them before storing the role's ARN there.
None of these roles has a long-lived key, and none can write IAM or reach `alcove/account/`.

### Plan role

- **Name:** `alcove-infra-plan`.
- **Provider:** AWS IAM, through GitHub's OIDC provider.
- **Trust:** subject `repo:georgetown-mdi/alcove:environment:infra-plan`, for pull-request plans, or `repo:georgetown-mdi/alcove:environment:infra-drift`, for the scheduled drift plan.
- **Permissions:**
  - `s3:GetObject` on `alcove/relay/terraform.tfstate` and `alcove/hosted/terraform.tfstate`.
  - `s3:ListBucket` on the bucket, only where `s3:prefix` matches `alcove/relay/*` or `alcove/hosted/*`.
  - `ec2:Describe*`.
  - `ssm:GetParameter` and `ssm:GetParameters` on AWS's public parameters under `/aws/service/ami-amazon-linux-latest/`, in any region, for the relay's AMI.
  - `iam:GetRole` and `iam:GetInstanceProfile` on `alcove-relay-instance` alone.
  - `cloudwatch:DescribeAlarms` and `cloudwatch:ListTagsForResource`.
  - `sns:GetTopicAttributes`, `sns:GetSubscriptionAttributes`, `sns:ListSubscriptionsByTopic` and `sns:ListTagsForResource`.
- **Scope:** no write of any kind, the lock object included: a plan runs with `-lock=false`. No read of `alcove/account/` or of any other object in the bucket.
- **Expiry:** a session lasts at most one hour (`max_session_duration` 3600).
- **Storage:** its ARN is the secret `AWS_ROLE_ARN` of the GitHub environments `infra-plan` and `infra-drift`.

### Relay apply role

- **Name:** `alcove-relay-apply`.
- **Provider:** AWS IAM, through GitHub's OIDC provider.
- **Trust:** subject `repo:georgetown-mdi/alcove:environment:infra-relay-apply` alone.
- **Permissions:**
  - Every read the plan role holds, except the hosted state.
  - `s3:GetObject` and `s3:PutObject` on `alcove/relay/terraform.tfstate`; `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on `alcove/relay/terraform.tfstate.tflock`; `s3:ListBucket` only where `s3:prefix` matches `alcove/relay/*`.
  - Creating: `ec2:RunInstances`, `ec2:CreateVpc`, `ec2:CreateSubnet`, `ec2:CreateInternetGateway`, `ec2:CreateRouteTable`, `ec2:CreateSecurityGroup`, `ec2:AllocateAddress`, `ec2:CreateVolume` and `ec2:CreateNetworkInterface`, and `ec2:AssociateAddress` and `ec2:DisassociateAddress`.
  - Tagging as a resource is created: `ec2:CreateTags` only where `ec2:CreateAction` is one of the create actions above, `AuthorizeSecurityGroupIngress` or `AuthorizeSecurityGroupEgress`.
  - Changing and deleting, only on a resource tagged `alcove:root = relay`: the instance (`ec2:StartInstances`, `ec2:StopInstances`, `ec2:RebootInstances`, `ec2:TerminateInstances`, `ec2:ModifyInstanceAttribute`, `ec2:ModifyInstanceMetadataOptions`, `ec2:ModifyInstanceCreditSpecification`, and associating, replacing and disassociating its instance profile); volumes (`ec2:AttachVolume`, `ec2:DetachVolume`, `ec2:ModifyVolume`, `ec2:DeleteVolume`); the VPC, subnets, internet gateway and route tables (their `Delete`, `Modify` and attribute actions, IPv6 CIDR association, gateway attachment, route-table association, `ec2:CreateRoute`, `ec2:ReplaceRoute`, `ec2:DeleteRoute`); security groups (`ec2:DeleteSecurityGroup`, and authorizing, revoking and modifying rules and their descriptions); network interfaces (`ec2:ModifyNetworkInterfaceAttribute`, `ec2:DeleteNetworkInterface`); Elastic IPs (`ec2:ReleaseAddress`); and `ec2:CreateTags` and `ec2:DeleteTags`. The exact list is `ChangeRelayEC2Resources` in `relay_apply_role.tf`.
  - `iam:PassRole` on `alcove-relay-instance` alone, only where `iam:PassedToService` is `ec2.amazonaws.com`.
  - `cloudwatch:PutMetricAlarm`, `cloudwatch:DeleteAlarms`, `cloudwatch:TagResource` and `cloudwatch:UntagResource`.
  - `sns:CreateTopic`, `sns:DeleteTopic`, `sns:SetTopicAttributes`, `sns:Subscribe`, `sns:Unsubscribe`, `sns:SetSubscriptionAttributes`, `sns:TagResource` and `sns:UntagResource`.
- **Scope:** the member account holds only the project's workloads, and `infra/hosted` holds no AWS resource, so the account, no IAM write and no state but the relay's are the main limit.
  - **Held to the tag:** changing, stopping or deleting an existing EC2 resource, opening or closing a rule in an existing security group, and tagging an existing resource. A resource can be tagged `alcove:root = relay` only as this role creates it, so no existing resource can be tagged into its reach.
  - **Not held to the tag:** creating any of the EC2 resources above, anywhere in the account; moving an Elastic IP between instances, since the request can name the instance's primary network interface, which may be untagged.
  - **Held to a name, not the tag:** CloudWatch alarms and SNS topics, in any region of the account, whose names begin `alcove-relay-`. No action is left on every resource.
  - **The relay root must tag everything it creates `alcove:root = relay`**, its provider's `default_tags` the simplest way, or this role can neither change nor delete it. It must also name its alarms and topics `alcove-relay-*`.
- **Expiry:** at most one hour a session.
- **Storage:** its ARN is the secret `AWS_ROLE_ARN` of the GitHub environment `infra-relay-apply`.

### Hosted apply role

- **Name:** `alcove-hosted-apply`.
- **Provider:** AWS IAM, through GitHub's OIDC provider.
- **Trust:** subject `repo:georgetown-mdi/alcove:environment:infra-hosted-apply` alone.
- **Permissions:** `s3:GetObject` and `s3:PutObject` on `alcove/hosted/terraform.tfstate`; `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on `alcove/hosted/terraform.tfstate.tflock`; `s3:ListBucket` only where `s3:prefix` matches `alcove/hosted/*`.
- **Scope:** that root's state and nothing else in AWS. Its Cloudflare resources are reached through Cloudflare's own tokens ([infra/hosted/README.md](../hosted/README.md#state-and-credentials)).
- **Expiry:** at most one hour a session.
- **Storage:** its ARN is the secret `AWS_ROLE_ARN` of the GitHub environment `infra-hosted-apply`.

### Relay instance role

- **Name:** `alcove-relay-instance`, the role and its instance profile.
- **Provider:** AWS IAM, assumed by EC2 (`ec2.amazonaws.com`) for the instance the relay root launches with the profile.
- **Permissions:** the AWS managed policy `AmazonSSMManagedInstanceCore`, for administration over SSM, and `cloudwatch:PutMetricData` only where `cloudwatch:namespace` is `Alcove/Relay`, for [the counts publisher](../relay/README.md#monitoring).
- **Scope:** `PutMetricData` takes no resource, so the namespace is its only limit. The hand-built policy in [infra/relay/aws/provision.md](../relay/aws/provision.md#the-instance-role) also names the instance's ARN, which this role cannot: it exists before the instance.
- **Expiry:** EC2 issues the instance short-lived credentials and replaces them before they expire.
- **Storage:** nothing to store: the instance reads them from its instance metadata service.

### The maintainer's own credentials

This root is applied with the maintainer's own Identity Center profile for the member account, from the environment (`AWS_PROFILE`), never a variable.
The provider refuses credentials for any account but `account_id`.

## Bootstrap

The first apply creates the bucket its own state will live in, so it runs on a local backend and then moves the state into the bucket.

1. In `infra/account`, copy `terraform.tfvars.example` to `terraform.tfvars` and fill in every `<...>`.
2. Write `backend_override.tf` in the same directory. It is gitignored (`*_override.tf`) and replaces the backend block:

   ```hcl
   terraform {
     backend "local" {}
   }
   ```

3. Apply:

   ```sh
   export AWS_PROFILE=<member-account profile>
   tofu init
   tofu plan -out=account.tfplan
   tofu apply account.tfplan
   ```

   Checked on 2026-12-14 with OpenTofu 1.13.2: with that file, `tofu init` succeeds with no AWS credentials and configures the `local` backend.
4. Move the state into the bucket:

   ```sh
   rm backend_override.tf
   cp backend.hcl.example backend.hcl   # fill in the bucket
   tofu init -migrate-state -backend-config=backend.hcl
   tofu plan -detailed-exitcode
   ```

   `tofu init` asks whether to copy the existing state to the new backend: answer `yes`. The plan exits `0`, no changes.
5. Delete the local `terraform.tfstate` and any `terraform.tfstate.backup`: the move leaves them in this directory.
6. Store each role's ARN from `tofu output` as the secret the [Credentials](#credentials) section names.

Steps 4 and 5 were run against a stand-in S3 endpoint on 2026-12-14, on a configuration with no resources: the state was written to `alcove/account/terraform.tfstate`, the lock taken and released at `.tflock` beside it, and the next plan showed no changes.

## Applying a change

```sh
cd infra/account
export AWS_PROFILE=<member-account profile>
tofu init -backend-config=backend.hcl
tofu plan -out=account.tfplan
tofu apply account.tfplan
```

Read every change to a role's policy or trust before applying it: it changes what a workflow can do.

## Moving infra/hosted's state

`infra/hosted`'s state moves from the management account's bucket to `alcove/hosted/terraform.tfstate` in this root's bucket, after the bootstrap.
One profile cannot reach both accounts' buckets, so the state is pulled with one and pushed with the other rather than moved by `tofu init -migrate-state`.

```sh
cd infra/hosted
export AWS_PROFILE=<management-account profile>
tofu init -backend-config=backend.hcl        # the backend.hcl naming the old bucket
tofu state pull > <a path outside the checkout>/hosted.tfstate
cp backend.hcl.example backend.hcl           # fill in the new bucket
export AWS_PROFILE=<member-account profile>
tofu init -reconfigure -backend-config=backend.hcl
tofu state push <a path outside the checkout>/hosted.tfstate
export CLOUDFLARE_API_TOKEN=<the plan token>
tofu plan -detailed-exitcode
```

- **The plan exits `0`:** the state moved whole. Delete the pulled file, which holds every value in `terraform.tfvars`, then delete the state object from the old bucket, so no later run reads a stale copy.
- **`-reconfigure`, not `-migrate-state`:** it points the directory at the new bucket without trying to copy the state, which would need both accounts at once.
- **`state push`** refuses a state whose lineage differs from the destination's, or whose serial is lower. The destination is empty, so neither applies.

Checked against the OpenTofu 1.13.2 documentation for `tofu state pull`, `tofu state push` and `tofu init` (`-reconfigure`, `-migrate-state`).
Run against a stand-in S3 endpoint on 2026-12-14, on a configuration with no resources: the push wrote the state to the new bucket's key, and the next plan showed no changes.

## Not yet observed

Nothing here has been applied. The policy and trust documents were rendered by a plan against a stand-in provider with no AWS account, and read against the design. Not yet known:

- **Whether AWS accepts every action, resource type and condition key as written.** IAM does not reject an unknown action name, so a misspelled one is a permission silently missing. IAM Access Analyzer's policy validation, run once the policies exist, reports such a name.
- **Whether the relay apply role holds every action the relay root needs.** That root does not exist yet. A missing action fails the apply with `AccessDenied` naming it, and the fix is a change here, applied by hand.
- **Whether every tag-held EC2 action names only tagged resources.** An action whose request also names an untagged resource, such as a VPC's default security group or an instance's primary network interface, fails the tag condition.
- **What S3 answers a `HEAD` of a state object that does not yet exist** under a `ListBucket` grant held to a prefix: `404`, which the backend reads as no state, or `403`, which fails the run. This arises only for the relay root, before its first apply.
- **The subject GitHub issues.** The trust policies assume GitHub's default subject format, `repo:<owner>/<repo>:environment:<name>`. A repository that customizes its OIDC subject template issues another form, and no role can be assumed.
