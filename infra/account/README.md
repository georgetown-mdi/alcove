# The project's AWS account

This root declares what the project's AWS member account, `alcove-prod`, needs before any other root can be planned or applied from GitHub Actions:
the bucket that holds every root's state,
GitHub's OIDC identity provider,
the roles the infrastructure workflows assume,
and the roles and instance profiles of the relay instance and the demo box.
The relay's own resources are not here: they belong to the relay's root.

The maintainer applies it by hand, from his own machine, after its pull request merges.
No workflow applies it, and none is given a role that could:
the roles it declares are the workflows' permissions,
so a workflow that applied this root could widen its own permissions.
No role it declares can write IAM or read this root's state.

## What it declares

| File | What it holds |
| --- | --- |
| `state.tf` | The state bucket (`aws_s3_bucket.state`, `prevent_destroy`): object ownership `BucketOwnerEnforced`, all four public access blocks, versioning, default encryption SSE-S3 (`AES256`), a bucket policy denying any request made without TLS, and a lifecycle rule expiring noncurrent versions ([State layout](#state-layout)) |
| `github_oidc.tf` | GitHub's OIDC provider (`token.actions.githubusercontent.com`, audience `sts.amazonaws.com`) and the trust policy of each workflow role |
| `plan_role.tf` | The plan role, `alcove-infra-plan` |
| `relay_apply_role.tf` | The relay apply role, `alcove-relay-apply`, and the reads it shares with the plan role |
| `hosted_apply_role.tf` | The hosted apply role, `alcove-hosted-apply` |
| `relay_instance_role.tf` | The relay instance's role and instance profile, both `alcove-relay-instance` |
| `demo_instance_role.tf` | The demo box's role and instance profile, both `alcove-demo-instance` |
| `alarm_actions_role.tf` | AWS's own role for an alarm that stops an instance, `AWSServiceRoleForCloudWatchEvents` |
| `variables.tf` | The member account's id and the bucket's name, with no default |
| `providers.tf` | The AWS provider, in `us-west-2`, refusing any account but `account_id`, and tagging every resource `alcove:root = account` |
| `outputs.tf` | The bucket's name and each role's ARN |

## State layout

One bucket holds every root's state, one key prefix per root:

| Root | State object | Lock object |
| --- | --- | --- |
| `infra/account` | `alcove/account/terraform.tfstate` | `alcove/account/terraform.tfstate.tflock` |
| `infra/hosted` | `alcove/hosted/terraform.tfstate` | `alcove/hosted/terraform.tfstate.tflock` |
| `infra/relay-cloud` | `alcove/relay/terraform.tfstate` | `alcove/relay/terraform.tfstate.tflock` |

- **Locking:** the S3 backend's own lock object (`use_lockfile = true`), written beside the state at `<key>.tflock`. There is no DynamoDB table.
- **`workspace_key_prefix`:** each root's `backend.hcl` sets it to `alcove/<root>/workspaces`. Every `tofu init` and `plan` lists the bucket under that prefix to find the root's workspaces, `env:/` when it is unset, and a role may list only under its own roots' prefixes. Observed with OpenTofu 1.13.2 against a stand-in S3 endpoint (2026-12-14): with the setting, the listing's prefix was `alcove/relay/workspaces/`; without it, `env:/`. A `backend.hcl` without it fails a workflow's `tofu init` with `AccessDenied`.
- **Old versions:** a state version expires once it has been noncurrent for 90 days and 10 newer noncurrent versions exist, so the last 10 are kept however old they are. Both numbers are working values, not measurements.
- **Values:** the bucket name is in `terraform.tfvars` and each root's `backend.hcl`, both gitignored. No state location is in the repository.

A plan prints the account id and the bucket name. Do not paste plan output anywhere public.

## Credentials

Each workflow role is assumed with `sts:AssumeRoleWithWebIdentity` through GitHub's OIDC provider, by a job whose token has the audience `sts.amazonaws.com` and the subject `repo:georgetown-mdi@50965319/alcove@1011394533:environment:<environment>`.
The repository issues GitHub's immutable subject format, which follows the owner and the repository each with its numeric id; `gh api repos/georgetown-mdi/alcove/actions/oidc/customization/sub` prints the prefix.
A job's token names its environment only when the job runs in one.
So the environment's protection rules decide which jobs reach a role.
A role's ARN is not a secret and storing it gates nothing: once a role exists, a job whose workflow names its environment gets a token the role trusts, unless that environment already has protection rules.
GitHub creates an environment with no protection rules when a workflow names one that does not exist, and anyone who can edit workflows can trigger that.
So each environment, with its protection rules, must exist before the first apply creates the roles ([Bootstrap](#bootstrap), step 1).
None of these roles has a long-lived key, and none can write IAM or reach `alcove/account/`.

### Plan role

- **Name:** `alcove-infra-plan`.
- **Provider:** AWS IAM, through GitHub's OIDC provider.
- **Trust:** subject `repo:georgetown-mdi@50965319/alcove@1011394533:environment:infra-plan`, for pull-request plans, or `repo:georgetown-mdi@50965319/alcove@1011394533:environment:infra-drift`, for the scheduled drift plan.
- **Permissions:**
  - `s3:GetObject` on `alcove/relay/terraform.tfstate` and `alcove/hosted/terraform.tfstate`.
  - `s3:ListBucket` on the bucket, only where `s3:prefix` matches `alcove/relay/*` or `alcove/hosted/*`.
  - `ec2:Describe*`, on every resource.
  - `ssm:GetParameter` and `ssm:GetParameters` on AWS's public parameters under `/aws/service/ami-amazon-linux-latest/`, in any region, for the relay's AMI.
  - `iam:GetRole` and `iam:GetInstanceProfile` on `alcove-relay-instance` and `alcove-demo-instance` alone, each role and its instance profile.
  - `cloudwatch:DescribeAlarms` and `cloudwatch:ListTagsForResource`, on every resource.
  - `sns:GetTopicAttributes`, `sns:GetSubscriptionAttributes`, `sns:ListSubscriptionsByTopic` and `sns:ListTagsForResource`, on every resource.
- **Scope:** no write of any kind, the lock object included: a plan runs with `-lock=false`. No read of `alcove/account/` or of any other object in the bucket. The EC2, alarm and topic reads are on every resource in the account.
- **Expiry:** a session lasts at most one hour (`max_session_duration` 3600).
- **Storage:** its ARN is the secret `AWS_ROLE_ARN` of the GitHub environments `infra-plan` and `infra-drift`.

### Relay apply role

- **Name:** `alcove-relay-apply`.
- **Provider:** AWS IAM, through GitHub's OIDC provider.
- **Trust:** subject `repo:georgetown-mdi@50965319/alcove@1011394533:environment:infra-relay-apply` alone.
- **Permissions:**
  - Every read the plan role holds, except the hosted state.
  - `s3:GetObject` and `s3:PutObject` on `alcove/relay/terraform.tfstate`; `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on `alcove/relay/terraform.tfstate.tflock`; `s3:ListBucket` only where `s3:prefix` matches `alcove/relay/*`.
  - Creating: `ec2:RunInstances`, `ec2:CreateVpc`, `ec2:CreateSubnet`, `ec2:CreateInternetGateway`, `ec2:CreateRouteTable`, `ec2:CreateSecurityGroup`, `ec2:AllocateAddress`, `ec2:CreateVolume` and `ec2:CreateNetworkInterface`, and `ec2:AssociateAddress` and `ec2:DisassociateAddress`.
  - Tagging as a resource is created: `ec2:CreateTags` only where `ec2:CreateAction` is one of the create actions above, `AuthorizeSecurityGroupIngress` or `AuthorizeSecurityGroupEgress`.
  - Changing and deleting, only on a resource tagged `alcove:root = relay`: the instance (`ec2:StartInstances`, `ec2:StopInstances`, `ec2:RebootInstances`, `ec2:TerminateInstances`, `ec2:ModifyInstanceAttribute`, `ec2:ModifyInstanceMetadataOptions`, `ec2:ModifyInstanceCreditSpecification`, and associating, replacing and disassociating its instance profile); volumes (`ec2:AttachVolume`, `ec2:DetachVolume`, `ec2:ModifyVolume`, `ec2:DeleteVolume`); the VPC, subnets, internet gateway and route tables (their `Delete`, `Modify` and attribute actions, associating and disassociating a CIDR block of a VPC (IPv4 or IPv6) or of a subnet, gateway attachment, route-table association, `ec2:CreateRoute`, `ec2:ReplaceRoute`, `ec2:DeleteRoute`); security groups (`ec2:DeleteSecurityGroup`, and authorizing, revoking and modifying rules and their descriptions); network interfaces (`ec2:ModifyNetworkInterfaceAttribute`, `ec2:DeleteNetworkInterface`); Elastic IPs (`ec2:ReleaseAddress`); and `ec2:CreateTags` and `ec2:DeleteTags`. The exact list is `ChangeRelayEC2Resources` in `relay_apply_role.tf`.
  - `iam:PassRole` on `alcove-relay-instance` and `alcove-demo-instance` alone, only where `iam:PassedToService` is `ec2.amazonaws.com`.
  - `cloudwatch:PutMetricAlarm`, `cloudwatch:DeleteAlarms`, `cloudwatch:TagResource` and `cloudwatch:UntagResource`.
  - `sns:CreateTopic`, `sns:DeleteTopic`, `sns:SetTopicAttributes`, `sns:Subscribe`, `sns:Unsubscribe`, `sns:SetSubscriptionAttributes`, `sns:TagResource` and `sns:UntagResource`.
- **Scope:** the member account holds only the project's workloads, and `infra/hosted` holds no AWS resource, so the account, no IAM write and no state but the relay's are the main limit.
  - **Held to the tag:** changing, stopping or deleting an existing EC2 resource, opening or closing a rule in an existing security group, and tagging an existing resource. A resource can be tagged `alcove:root = relay` only as this role creates it, so no existing resource can be tagged into its reach.
  - **Held to the tag through the security group:** the rule actions (`ChangeRelaySecurityGroupRules`), granted on `security-group-rule/*` with no condition. The AWS Service Authorization Reference for Amazon EC2 lists `security-group` as a required resource type of each of them, so a request names its group, and the group's tag decides it through the `security-group` grant in `ChangeRelayEC2Resources`. The rule resource itself is not tag-held: a rule created with tags has no tag yet.
  - **Not held to the tag:** creating any of the EC2 resources above, anywhere in the account; `ec2:AssociateAddress` and `ec2:DisassociateAddress`, which can move or detach any Elastic IP in the account, since the request can name the instance's primary network interface, which may be untagged; and `ec2:RunInstances` and `ec2:CreateVolume`, which can read any image or snapshot in the account. The account boundary holds these: the member account holds only resources the relay root declares, `infra/hosted` holds no AWS resource and this root declares no EC2 resource, so a resource made by hand in that account is the one thing these grants reach beyond the relay root.
  - **Held to a name, not the tag:** CloudWatch alarm and SNS topic writes, in any region of the account, on names that begin `alcove-relay-`. No alarm or topic write is left on every resource. An alarm on such a name can act on any instance in the account: through [AWS's role for alarm actions](#role-for-alarm-actions), it can stop, reboot or terminate one that is not tagged `alcove:root = relay`. The account boundary holds this too.
  - **On every resource:** the statements `DescribeEC2` (`ec2:Describe*`), `ReadAlarms` and `ReadTopics`, which only read; `CreateRelayEC2Resources`, the create actions and the two Elastic IP actions above; and `TagRelayEC2ResourcesOnCreate`, whose `ec2:CreateTags` holds only where `ec2:CreateAction` is a create action.
  - **The relay root must tag everything it creates `alcove:root = relay`**, its provider's `default_tags` the simplest way, or this role can neither change nor delete it. It must also name its alarms and topics `alcove-relay-*`.
- **Expiry:** at most one hour a session.
- **Storage:** its ARN is the secret `AWS_ROLE_ARN` of the GitHub environment `infra-relay-apply`.

### Hosted apply role

- **Name:** `alcove-hosted-apply`.
- **Provider:** AWS IAM, through GitHub's OIDC provider.
- **Trust:** subject `repo:georgetown-mdi@50965319/alcove@1011394533:environment:infra-hosted-apply` alone.
- **Permissions:** `s3:GetObject` and `s3:PutObject` on `alcove/hosted/terraform.tfstate`; `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on `alcove/hosted/terraform.tfstate.tflock`; `s3:ListBucket` only where `s3:prefix` matches `alcove/hosted/*`.
- **Scope:** that root's state and nothing else in AWS. Its Cloudflare resources are reached through Cloudflare's own tokens ([infra/hosted/README.md](../hosted/README.md#state-and-credentials)).
- **Expiry:** at most one hour a session.
- **Storage:** its ARN is the secret `AWS_ROLE_ARN` of the GitHub environment `infra-hosted-apply`.

### Relay instance role

- **Name:** `alcove-relay-instance`, the role and its instance profile.
- **Provider:** AWS IAM, assumed by EC2 (`ec2.amazonaws.com`) for the instance the relay root launches with the profile.
- **Permissions:** the AWS managed policy `AmazonSSMManagedInstanceCore`, for administration over SSM, and `cloudwatch:PutMetricData` only where `cloudwatch:namespace` is `Alcove/Relay`, for [the counts publisher](../relay/README.md#monitoring).
- **Denied:** `ssm:GetParameter`, `ssm:GetParameters`, `ssm:GetParametersByPath` and `ssm:GetParameterHistory`, on every parameter. The managed policy allows the first two on every parameter, and administration over SSM needs none of the four. A parameter the relay comes to need is excepted from the deny by its ARN, in `relay_instance_role.tf`.
- **Scope:** `PutMetricData` takes no resource, so the namespace is its only limit. The role exists before the instance, so its policy cannot name the instance's ARN.
- **Expiry:** EC2 issues the instance short-lived credentials and replaces them before they expire.
- **Storage:** nothing to store: the instance reads them from its instance metadata service.

### Demo instance role

- **Name:** `alcove-demo-instance`, the role and its instance profile.
- **Provider:** AWS IAM, assumed by EC2 (`ec2.amazonaws.com`) for [the demo box](../relay/aws/provision.md#the-demo-box), which the relay root launches with the profile.
- **Permissions:** the AWS managed policy `AmazonSSMManagedInstanceCore`, for administration over SSM, and nothing else.
- **Denied:** the same parameter reads as the [relay instance role](#relay-instance-role).
- **Order:** this root is applied before the relay root's `demo_box` is turned on ([infra/relay-cloud/README.md, The demo box](../relay-cloud/README.md#the-demo-box)).
- **Expiry and storage:** as the relay instance role's.

### Role for alarm actions

- **Name:** `AWSServiceRoleForCloudWatchEvents`, a service-linked role. The relay's two shutoff alarms stop the relay instance through it ([infra/relay/README.md, The alarms](../relay/README.md#the-alarms)).
- **Provider:** AWS IAM, assumed by `events.amazonaws.com` alone.
- **Permissions and scope:** AWS's own policy for the role, which no account can change. [AWS's documentation of alarm actions](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/UsingAlarmActions.html) describes it. It can stop, reboot and terminate any instance in the account.
- **Expiry and storage:** nothing to store: AWS assumes the role itself.
- **Creating an alarm that uses it.** AWS's documentation says whoever creates an alarm with an instance action needs `iam:CreateServiceLinkedRole`, which the relay apply role does not hold. Measured 2026-12-20, with this role already in the account: a role with the relay apply role's exact permissions created an `alcove-relay-*` alarm that stops an instance.
- **An account that already has it.** An account holds one such role, and AWS refuses to create a second. Import it before the plan:

  ```sh
  tofu import aws_iam_service_linked_role.alarm_actions \
    arn:aws:iam::<account-id>:role/aws-service-role/events.amazonaws.com/AWSServiceRoleForCloudWatchEvents
  ```

### The maintainer's own credentials

This root is applied with the maintainer's own Identity Center profile for the member account, from the environment (`AWS_PROFILE`), never a variable.
The provider refuses credentials for any account but `account_id`.

## Bootstrap

The first apply creates the bucket its own state will live in, so it runs on a local backend and then moves the state into the bucket.

1. Create the four GitHub environments with their protection rules, before any role exists. A workflow that names an environment that does not exist creates it with no protection rules, so a role's trust is only as strong as the rules already on its environment. A role ARN gates nothing.
   - `infra-plan`: the maintainer as a required reviewer.
   - `infra-drift`: deployment branches limited to the default branch, `main`, and no reviewer.
   - `infra-relay-apply` and `infra-hosted-apply`: the maintainer as a required reviewer, and deployment branches limited to the one branch applies run from, `staging` ([The infrastructure workflows](#the-infrastructure-workflows)). Name the branch; add no tag pattern.
   - Leave "Prevent self-review" off: the maintainer both merges and approves an apply.

   With `gh` authenticated as a repository admin:

   ```sh
   repo=georgetown-mdi/alcove
   id=$(gh api users/<maintainer login> --jq .id)

   for env in infra-plan infra-relay-apply infra-hosted-apply; do
     gh api --method PUT "repos/$repo/environments/$env" --input - <<EOF
   {"prevent_self_review": false, "reviewers": [{"type": "User", "id": $id}]}
   EOF
   done
   for env in infra-relay-apply infra-hosted-apply; do
     gh api --method PUT "repos/$repo/environments/$env" --input - <<EOF
   {"prevent_self_review": false, "reviewers": [{"type": "User", "id": $id}],
    "deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
   EOF
     gh api --method POST "repos/$repo/environments/$env/deployment-branch-policies" \
       -f name=staging -f type=branch
   done

   gh api --method PUT "repos/$repo/environments/infra-drift" --input - <<EOF
   {"deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
   EOF
   gh api --method POST "repos/$repo/environments/infra-drift/deployment-branch-policies" \
     -f name=main -f type=branch
   ```

   Checked against GitHub's REST documentation, "REST API endpoints for deployment environments" (create or update an environment: `reviewers`, `prevent_self_review`, and `deployment_branch_policy`, whose `custom_branch_policies` must be `true` when `protected_branches` is `false`) and "REST API endpoints for deployment branch policies" (create a deployment branch policy: `name` and `type`, `branch` or `tag`), and "Managing environments for deployment" for the creation of an environment by a workflow that names one. Read the environments back with `gh api repos/$repo/environments` before step 4.
2. In `infra/account`, copy `terraform.tfvars.example` to `terraform.tfvars` and fill in every `<...>`.
3. Write `backend_override.tf` in the same directory. It is gitignored (`*_override.tf`) and replaces the backend block:

   ```hcl
   terraform {
     backend "local" {}
   }
   ```

4. Apply:

   ```sh
   export AWS_PROFILE=<member-account profile>
   tofu init
   tofu plan -out=account.tfplan
   tofu apply account.tfplan
   ```

   Checked on 2026-12-14 with OpenTofu 1.13.2: with that file, `tofu init` succeeds with no AWS credentials and configures the `local` backend.
5. Move the state into the bucket:

   ```sh
   rm backend_override.tf
   cp backend.hcl.example backend.hcl   # fill in the bucket
   tofu init -migrate-state -backend-config=backend.hcl
   tofu plan -detailed-exitcode
   ```

   `tofu init` asks whether to copy the existing state to the new backend: answer `yes`. The plan exits `0`, no changes.
6. Delete the local `terraform.tfstate` and any `terraform.tfstate.backup`: the move leaves them in this directory.
7. Store each role's ARN from `tofu output` as the secret the [Credentials](#credentials) section names, and the rest of each environment's secrets ([The infrastructure workflows](#the-infrastructure-workflows)).

Steps 5 and 6 were run against a stand-in S3 endpoint on 2026-12-14, on a configuration with no resources: the state was written to `alcove/account/terraform.tfstate`, the lock taken and released at `.tflock` beside it, and the next plan showed no changes.

## Applying a change

```sh
cd infra/account
export AWS_PROFILE=<member-account profile>
tofu init -backend-config=backend.hcl
tofu plan -out=account.tfplan
tofu apply account.tfplan
```

Where the account already has `AWSServiceRoleForCloudWatchEvents` and this root's state does not, import it after `tofu init` ([Role for alarm actions](#role-for-alarm-actions)).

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

## The infrastructure workflows

Three workflows plan and apply the relay and hosted roots with the roles above.
Each calls `.github/workflows/tofu_root.yaml`, which runs one root in the environment its caller names.

| Workflow | Runs on | Environment | What it runs |
| --- | --- | --- | --- |
| `infra_relay.yaml` | A pull request into `staging` that changes `infra/relay-cloud`, the workflows or `scripts/tofu-log-masks.mjs`, from a branch of this repository; a fork's is skipped | `infra-plan` | A plan of `infra/relay-cloud`, with `-lock=false` |
| `infra_relay.yaml` | A push to `staging` that changes `infra/relay-cloud`, or a manual run on `staging` | `infra-relay-apply` | A plan, then an apply of that plan in the same job |
| `infra_hosted.yaml` | A pull request into `staging` that changes `infra/hosted` other than its `README.md`, the workflows or `scripts/tofu-log-masks.mjs`, from a branch of this repository; a fork's is skipped | `infra-plan` | A plan of `infra/hosted`, with `-lock=false` |
| `infra_hosted.yaml` | A push to `staging` that changes `infra/hosted` other than its `README.md`, or a manual run on `staging` | `infra-hosted-apply` | A plan, then an apply of that plan in the same job |
| `infra_drift.yaml` | Mondays at 12:37 UTC, or a manual run on `main` | `infra-drift` | A plan of `infra/relay-cloud` and of `infra/hosted` at `staging`, with `-lock=false -detailed-exitcode` |

- **Approving a plan:** a pull-request plan waits for the maintainer's approval in `infra-plan`, since it runs the branch's code with the plan role. Read the branch's diff before approving.
- **Reading a plan:** the run's summary shows it, as does the job's log.
- **Approving an apply:** the approval in the apply environment comes before that run's own plan, which nobody reads before it is applied. Read the pull request's plan before merging, and approve the apply only once you have read the plan of every change it covers.
- **What stops a destroy:** `prevent_destroy` on a resource fails a plan that would destroy or replace it while its block is in the configuration. Nothing else in the workflows refuses one: a plan that removes the block itself, or that replaces a resource without `prevent_destroy`, is applied. The `Plan:` line and every `will be destroyed` and `must be replaced` in the pull request's plan are the review.
- **Dependabot's pull requests:** GitHub gives a run Dependabot started no environment secret, so its plan fails with `Credentials could not be loaded` once approved. A run started by a maintainer's push to the same branch plans it (both observed 2026-12-24, on the relay root).
- **Applies queue:** for each root, one apply runs at a time, and GitHub keeps one more waiting; a newer push replaces the waiting run, and its plan covers both changes.
- **Drift:** a difference or an error fails the scheduled run, and GitHub's notice of the failed run is the alert. The run's summary shows the plan.
- **A failed apply:** what it changed before it failed is in the state, and a new run of the workflow on `staging` (`gh workflow run <file> --ref staging`) plans and applies the rest. When GitHub refuses that command: [infra/hosted/README.md](../hosted/README.md#starting-a-run-by-hand). Do not re-run the failed run once `staging` has moved on: a re-run applies that run's own, older commit.
- **A missing secret:** a run with no `TFVARS_<ROOT>` stops before `tofu init` with `The environment has no TFVARS_<ROOT> secret.`, and one with no `CLOUDFLARE_API_TOKEN` fails at the plan. Neither changes anything.

### Secrets

| Name | Kind | Set on | Holds |
| --- | --- | --- | --- |
| `AWS_ROLE_ARN` | Environment secret | All four environments | The role's ARN ([Credentials](#credentials)) |
| `CLOUDFLARE_API_TOKEN` | Environment secret | All four environments | The Cloudflare token the root needs: a read-only one in `infra-plan` and `infra-drift`, the root's own apply token in each apply environment |
| `TFVARS_RELAY` | Environment secret | `infra-plan`, `infra-drift`, `infra-relay-apply` | The relay root's whole `terraform.tfvars` |
| `TFVARS_HOSTED` | Environment secret | `infra-plan`, `infra-drift`, `infra-hosted-apply` | `infra/hosted`'s whole `terraform.tfvars` |
| `TF_STATE_BUCKET` | Environment secret | All four environments | The state bucket's name |

The tfvars secrets are named for their root because `infra-plan` and `infra-drift` serve both roots.
Each copy of a root's tfvars is stored separately, so a change to a value is stored in all three environments that hold it: a pull request's plan reads `infra-plan`'s copy and the apply its own.
Write each map in a tfvars secret on one line. GitHub masks every line of a secret, so a line holding only `}` masks every `}` in the log.
No secret is set at the repository level: a job reads an environment's own, and a repository secret of the same name would reach any job naming it.
Each caller passes the five names by name to `tofu_root.yaml`, which declares them: a called workflow sees no secret unless the caller passes it, and the called job's environment supplies each value.

### What a run's log shows

The repository is public, and so is every run's log and summary.
The AWS login step prints the role's own unique id, which stays readable. The job masks the account id before any `tofu` command runs, and prints the output of `tofu init`, `tofu plan` and `tofu apply` only after `scripts/tofu-log-masks.mjs` has masked the identifiers in it: AWS resource ids, IAM unique ids, account ids, public IPv4 addresses and the EC2 host names built from them, global IPv6 addresses and prefixes, 32-character Cloudflare ids, UUIDs such as a Pages deployment's id, and email addresses.
No plan file or state is uploaded, since a plan file holds every value in state.

A reader of the log or the summary still sees every resource's address, type and change, and every value of another shape: names, tags, DNS names, ports, instance types, the region, private CIDRs and `0.0.0.0/0`. ARNs show with their account id masked. GitHub masks the state bucket's name, which is a secret.

These workflows first ran on 2026-12-14, for the relay root ([Not yet observed](#not-yet-observed)). The log of an apply that day shows the job taking its environment from its caller's input and the identifiers in the output masked. Not yet seen: the masking of the run summary, and every identifier shape a real plan prints.

## Not yet observed

The maintainer applied this root from his own machine on 2026-12-14:

- **The bootstrap.** The first apply created 18 resources. The state then moved from the local backend into the bucket, and a re-plan showed no changes.
- **`infra/hosted`'s state** moved into the bucket under `alcove/hosted/`. Its plan was the same before and after the move: one in-place change, already pending and unrelated to the move.
- **The subject GitHub issues.** GitHub issued OIDC tokens whose `sub` names the owner and the repository each by its immutable numeric id, the form [Credentials](#credentials) gives. The trust policies were changed to that form and applied (3 roles changed), and a re-plan showed no changes.
- **Policy validation.** IAM Access Analyzer's policy validation reported no finding on the roles' inline policies or the bucket policy.
- **The environments.** The four GitHub environments exist. Each holds `AWS_ROLE_ARN` and `TF_STATE_BUCKET` as environment secrets, and `infra-plan`, `infra-drift` and `infra-relay-apply` also hold `CLOUDFLARE_API_TOKEN` and `TFVARS_RELAY`.
- **The relay root's runs.** The workflows planned and applied `infra/relay-cloud` on 2026-12-14 under the plan and relay apply roles. The first plan, before any state existed, read the missing state object as no state, and the applies created and changed the relay's resources with no `AccessDenied`.

Not yet known:

- **An apply of `infra/hosted` from its workflow.** The drift workflow has planned it under the plan role with no changes (2026-12-20 and 2026-12-21). The hosted apply role has not been assumed: a missing permission fails the run with `AccessDenied` naming it, and the fix is a change here, applied by hand.
- **Actions only a destroy or a relaunch needs.** The relay apply role has created and changed the relay's resources but not destroyed one. [infra/relay-cloud/README.md, Not yet observed](../relay-cloud/README.md#not-yet-observed) lists the candidate. A missing action fails the apply with `AccessDenied` naming it, and the fix is a change here, applied by hand.
- **Administration over SSM under the parameter-read deny.** No Session Manager session or Run Command has been run with the [relay instance role](#relay-instance-role)'s deny applied. A refusal would show as a failed SSM operation, and the fix is a change here, applied by hand.
