# Toggly CLI

Command-line interface for Toggly feature flag management.

**Docs:** [https://docs.toggly.io/sdks/cli](https://docs.toggly.io/sdks/cli) — install, auth, command reference, and CI.

## Install

Package managers (installed binary is `toggly`; see full commands and trust
notes at [docs.toggly.io/sdks/cli/install](https://docs.toggly.io/sdks/cli/install)):

| Manager | Command |
|---------|---------|
| Homebrew | `brew install ops-ai/toggly/toggly-cli` |
| Scoop | `scoop bucket add toggly https://github.com/ops-ai/toggly-cli-dist && scoop install toggly/toggly-cli` |
| winget | `winget install Opsai.TogglyCLI` |
| Chocolatey | `choco install toggly-cli` |
| apt | see docs — flat repo published to `ops-ai/toggly-cli-dist` (`gh-pages`) |
| yum / dnf | see docs — same repo, `rpm/` path |

Package-manager availability depends on the [`cli-distribute.yml`](../.github/workflows/cli-distribute.yml)
workflow having the right ops secrets configured (see `packaging/README.md`);
until then, or as a manual fallback, download the archive for your platform
from the latest CLI GitHub Release ([`cli-v*`](https://github.com/ops-ai/Toggly.FeatureManagement/releases) tags):

| Platform | Release asset |
|----------|---------------|
| Windows x64 | `toggly-cli-windows-x64.zip` |
| Linux x64 | `toggly-cli-linux-x64.tar.gz` (includes `man/`) |
| Linux ARM64 | `toggly-cli-linux-arm64.tar.gz` (includes `man/`) |
| macOS Intel | `toggly-cli-macos-x64.tar.gz` |
| macOS Apple Silicon | `toggly-cli-macos-arm64.tar.gz` |

Extract and place `toggly-cli` (or `toggly-cli.exe`) on your `PATH`. On Linux, optional man pages are under `man/` in the archive (`man -l man/toggly.1`).

### Build from source

```bash
git clone https://github.com/ops-ai/Toggly.FeatureManagement.git
cd Toggly.FeatureManagement/Toggly.CLI
dotnet publish -c Release -r <RID> --self-contained -p:PublishSingleFile=true -p:PublishAot=true
```

`<RID>`: `win-x64`, `linux-x64`, `linux-arm64`, `osx-x64`, or `osx-arm64`.

## Quickstart

```bash
toggly-cli auth login
toggly-cli context set --app <app-id> --env Production
toggly-cli app list
toggly-cli --json feature list
```

CI client credentials: set `TOGGLY_CLIENT_ID` + `TOGGLY_CLIENT_SECRET` (or pass `--client-id` / `--client-secret`). Auth priority and exit codes are documented at [docs.toggly.io/sdks/cli](https://docs.toggly.io/sdks/cli).

## Approval and CI retries

Use CLI **0.6.0** once the `cli-v0.6.0` release is available. Pin the binary in
each job. Updating the wrapper alone leaves the previous CLI in use.

`feature update-environment`, its flat alias `update-feature-environment` and
`migrate unleash --apply` write existing features with
`PUT /api/v2/applications/{app}/environments/{env}/features/{key}`. The default
management URL is `https://app.toggly.io/api/v2`. A custom `--base-url` or
`TOGGLY_BASE_URL` supplies the full prefix. Include the API version when
connecting directly to Toggly. Use the final URL. The CLI refuses management
redirects and rejects write responses from a different method or URL.

| Exit | Meaning | Script behavior |
| --- | --- | --- |
| 0 | Applied environment write | HTTP 200 returns a filter array or an empty body. `--json` preserves the array and prints `{"status":"applied"}` for an empty body. A completed import prints `status`, `created` and `updated` with `--json`. |
| 3 | Pending approval | HTTP 202, or HTTP 200 for a staged member request, returns `{"status":"pending","changeId":"…"}`. The CLI prints that ID. Stop dependent steps and verify the reviewed result before continuing. |
| 1 | Failure | Denied, malformed, unexpected or interrupted responses stop the command. Reconcile HTTP 409 with the existing change before starting another. |
| 2 | Invalid configuration or input | Correct the input before trying again. |

Legacy workspaces may return the same HTTP 200 filter array for a staged
member write. Verify the live state separately in those workspaces.

Generate a nonempty hyphenated UUID **before** a retriable step. Keep it in
your pipeline inputs across attempts. Assign one UUID per logical write or
import. Supply it via `--idempotency-key`. Without this option the CLI picks
a fresh UUID each invocation. Never use a credential as the key.

Only retry the same account, method, URL and body with the same key.
An authorized retry of a still-pending submission returns the original ID.
This guarantee covers pending environment changes only. Check the queue
after a transport interruption. Once the change has been reviewed, use a
new key for new work.

An import derives separate keys from the import UUID and each row's position.
It stops on the first pending change or failure. Earlier changes may have
applied. Reconcile those changes before replaying an identical export in the
same order. Creating a missing feature uses a separate POST without pending
deduplication.

For `migrate unleash --apply --json`, a completed import includes
`compatibility` on stdout. On exit 3, stdout still contains only the pending
status and change ID. Read the separate JSON line on stderr for `pendingRow`
and `compatibility`. The compatibility counts (`mappedCount`, `partialCount`,
`skippedCount`) and `warnings` cover the entire plan, including unsubmitted
rows. Row numbers start at 1 in dry-run order and exclude nameless entries.
Check each warning before deployment. Omitted constraints can leave an
AlwaysOn filter unrestricted. Skipped strategies may leave a feature off.

### GitHub Actions

Provide `change_uuid` as a stable workflow input. Keep the default rule that
later deployment steps run only after success.

```yaml
- uses: ops-ai/toggly-action@v1
  with:
    version: '0.6.0'
    args: >-
      feature update-environment --app shop --env Production
      --feature-key checkout --enable --json
      --idempotency-key ${{ inputs.change_uuid }}
  env:
    TOGGLY_CLIENT_ID: ${{ secrets.TOGGLY_CLIENT_ID }}
    TOGGLY_CLIENT_SECRET: ${{ secrets.TOGGLY_CLIENT_SECRET }}
```

### Azure Pipelines

Set `CheckoutChangeUuid` once per logical write and keep it across job retries.

```yaml
- task: TogglyCLI@1
  inputs:
    version: '0.6.0'
    clientId: $(TOGGLY_CLIENT_ID)
    clientSecret: $(TOGGLY_CLIENT_SECRET)
    args: >-
      feature update-environment --app shop --env Production
      --feature-key checkout --enable --json
      --idempotency-key $(CheckoutChangeUuid)
```

## License

See the repository LICENSE file.
