# Toggly CLI package-manager distribution (Wave 5, OPS-1580)

GitHub `cli-v*` Releases (built by [`cli-build-release.yml`](../../.github/workflows/cli-build-release.yml))
remain the **single source of truth** for CLI binaries: multi-RID AOT
archives, `SHA256SUMS`, and a GPG-signed `SHA256SUMS.asc`. Everything in this
directory only *consumes* those assets — nothing here rebuilds a binary or
touches the GitHub Release.

The release workflow calls [`cli-distribute.yml`](../../.github/workflows/cli-distribute.yml)
with the published tag once all release assets are uploaded. GitHub suppresses
the downstream release event when the publisher uses `GITHUB_TOKEN`. The
`release: published` trigger handles CLI releases published outside that workflow.
An already-published version skips the build and distribution on a normal push.

Channel jobs run independently. A failed channel fails the workflow, including
the calling release workflow, while the remaining jobs continue. The release
and successful uploads stay in place. The summary identifies pushes skipped
for missing credentials. A successful submission can still await moderation.

## Channel map

| Channel | Destination | Install command (once wired) |
| --- | --- | --- |
| Homebrew | `ops-ai/homebrew-toggly` repo, `main`, `Formula/toggly-cli.rb` | `brew install ops-ai/toggly/toggly-cli` (auto-taps) |
| Scoop | `ops-ai/toggly-cli-dist` repo, `main` branch, `toggly-cli.json` (repo root) | `scoop bucket add toggly https://github.com/ops-ai/toggly-cli-dist`<br>`scoop install toggly/toggly-cli` |
| apt | `ops-ai/toggly-cli-dist` repo, `gh-pages` branch, `apt/` (flat repo) | `echo 'deb [trusted=yes] https://ops-ai.github.io/toggly-cli-dist/apt ./' \| sudo tee /etc/apt/sources.list.d/toggly-cli.list`<br>`sudo apt-get update && sudo apt-get install toggly-cli` |
| yum / dnf | `ops-ai/toggly-cli-dist` repo, `gh-pages` branch, `rpm/` (createrepo_c repodata) | add a `.repo` file with `baseurl=https://ops-ai.github.io/toggly-cli-dist/rpm/` (see docs install page) |
| winget | PR to `microsoft/winget-pkgs`, package id `Opsai.TogglyCLI` (manifests rendered under `packaging/winget/`) | `winget install Opsai.TogglyCLI` (after the PR merges) |
| Chocolatey | community feed, package id `toggly-cli` | `choco install toggly-cli` |

**Topology:** Homebrew lives in `ops-ai/homebrew-toggly` so the tap follows
Homebrew's `homebrew-*` naming and users get a one-liner
(`brew install ops-ai/toggly/toggly-cli`). Scoop + apt/rpm stay on
`ops-ai/toggly-cli-dist`. GitHub `cli-v*` Releases remain the binary SoT.

## Secrets (ops, one-time)

| Secret | Used by | Notes |
| --- | --- | --- |
| `CLI_DIST_TOKEN` | homebrew, scoop, apt-rpm jobs | Fine-grained PAT with **contents: write** on both `ops-ai/homebrew-toggly` and `ops-ai/toggly-cli-dist`. Falls back to `RELEASE_PUSH_TOKEN` if that token already has push access to both repos. |
| `WINGET_TOKEN` | winget job | Optional. Store a [classic GitHub PAT](https://github.com/microsoft/winget-create/blob/main/doc/token.md) with only `public_repo` in the repository's Actions secrets. The submit step passes it via `WINGET_CREATE_GITHUB_TOKEN`. Without it, the job uploads the manifests as an artifact and skips the PR. |
| `CHOCO_API_KEY` | chocolatey job | Optional. Chocolatey Community Repository API key. Without it, the job still packs the `.nupkg` and runs a local install smoke test — it just skips the `choco push`. |
| `GPG_PRIVATE_KEY` / `GPG_PASSPHRASE` | homebrew, scoop, apt-rpm jobs | Already exist as repo secrets (reused from `cli-build-release.yml`). **Required**, not optional: `ops-ai`'s org-wide "Branch security" ruleset rejects unsigned commits on every branch of every repo, so every push to the channel repos must be GPG-signed. |

### One-time ops checklist

1. Confirm `ops-ai/homebrew-toggly` (public, default `main`) and
   `ops-ai/toggly-cli-dist` (public, default `main`, Pages on `gh-pages`).
2. Add `CLI_DIST_TOKEN` as an Actions secret on
   `ops-ai/Toggly.FeatureManagement` (fine-grained PAT, `contents: write`
   on both channel repos) — or confirm `RELEASE_PUSH_TOKEN` can push to both.
3. Optional: add `WINGET_TOKEN` / `CHOCO_API_KEY` for those two channels.

## Recovery

Check each destination before retrying. An upload may have succeeded before an
install test failed. After correcting credentials or service errors, use
**Re-run failed jobs** for the original run if those channels still need publication.
For a missed distribution, manually dispatch **CLI Distribute** with the exact
published tag (for example, `cli-v0.5.0`). Leaving it blank selects the latest
published CLI release. Manual dispatch runs every channel by default.

### winget fork sync failures

`wingetcreate submit` opens the PR from the **WINGET_TOKEN owner's** fork of
`microsoft/winget-pkgs` (today: `scattered-code/winget-pkgs`). When that fork
lags far behind upstream, wingetcreate's built-in sync can fail with
"The forked repository could not be synced with the upstream commits."

The winget job force-syncs that fork (`gh repo sync … --force`) before submit
and skips when the version already exists upstream or an open PR already
covers it. If the sync step itself fails:

1. Open the token owner's `winget-pkgs` fork → **Sync fork** (discard local
   commits if offered), or delete the fork so the next submit recreates it.
2. Confirm `WINGET_TOKEN` is a **classic** PAT with `public_repo` (fine-grained
   tokens are not supported by wingetcreate).
3. Manually dispatch **CLI Distribute** with the exact `cli-v*` tag. Do not
   re-run an old release workflow that still lacks the prepare step.

If a Chocolatey moderator requests a corrected package, confirm the version
is still unapproved. Select the ref with the corrected template, enter the
exact published tag and enable `chocolatey_only`. This skips Homebrew, Scoop,
WinGet and apt/rpm. Verify the updated package on the moderation page.

## Local smoke

Render every channel's recipe against an already-published tag (no secrets
required — this only reads public release assets):

```bash
./Toggly.CLI/packaging/scripts/render-templates.sh cli-v0.3.2
# -> Toggly.CLI/packaging/dist/0.3.2/{homebrew,scoop,winget,chocolatey,nfpm}/...
```

Generic post-install version check (used by every channel's smoke step in
CI):

```bash
./Toggly.CLI/packaging/scripts/smoke-channel.sh 0.4.0        # expects `toggly` on PATH
./Toggly.CLI/packaging/scripts/smoke-channel.sh 0.4.0 toggly-cli   # archive-only installs
```

### Manual Homebrew smoke (macOS/Linux with brew)

```bash
./Toggly.CLI/packaging/scripts/render-templates.sh cli-v0.3.2 /tmp/dist
# one-liner against the published tap (after distribute has pushed):
brew install ops-ai/toggly/toggly-cli
# or install the rendered formula without tapping:
brew install --formula /tmp/dist/homebrew/Formula/toggly-cli.rb
```

### Manual nfpm smoke (Linux, or macOS with `go install`)

```bash
go install github.com/goreleaser/nfpm/v2/cmd/nfpm@v2.47.0
./Toggly.CLI/packaging/scripts/render-templates.sh cli-v0.3.2 /tmp/dist
mkdir -p /tmp/dist/nfpm/payload
tar -xzf <(curl -fsSL https://github.com/ops-ai/Toggly.FeatureManagement/releases/download/cli-v0.3.2/toggly-cli-linux-x64.tar.gz) -C /tmp/dist/nfpm/payload
cd /tmp/dist/nfpm && nfpm package --config toggly-cli-amd64.yaml --packager deb --target /tmp/toggly-cli.deb
```

## File map

| Path | Responsibility |
| --- | --- |
| `assets/package-icon.png` | 256×256 package icon (mirrored to `toggly-cli-dist` for `iconUrl`) |
| `homebrew/toggly-cli.rb.tmpl` | Homebrew formula template; installs binary as `toggly`, man pages when present |
| `scoop/toggly-cli.json.tmpl` | Scoop manifest template; renames shim to `toggly` |
| `winget/*.tmpl` | winget multi-file manifest templates (version / installer / `en-US` locale), portable install type, `toggly` alias |
| `chocolatey/toggly-cli.nuspec.tmpl` + `README.md.tmpl` + `tools/*.ps1.tmpl` | Chocolatey package with rich markdown description + iconUrl; renames exe to `toggly.exe` |
| `nfpm/toggly-cli.yaml.tmpl` | nfpm config for `.deb` / `.rpm`; installs binary at `/usr/bin/toggly` + man pages under `/usr/share/man/man1/` |
| `scripts/render-templates.sh` | Fetches `SHA256SUMS` for a tag, renders every template above |
| `scripts/smoke-channel.sh` | Generic `<bin> --version` assertion used by every channel's CI smoke step |

## Residual risks / known gaps

- **apt/rpm trust model:** v1 publishes an **unsigned** flat repo
  (`[trusted=yes]` in the apt source line). GPG-signing the `Release`/
  `Packages` file with the existing release key is a reasonable follow-up
  but out of scope for the initial wire-up — document this clearly on the
  docs install page.
- **winget without `WINGET_TOKEN`:** manifests are still rendered and
  uploaded as a build artifact each run so a human can submit them via
  `wingetcreate` manually; the job does not silently do nothing.
- **Chocolatey without `CHOCO_API_KEY`:** the package is still packed and
  smoke-tested by installing the local `.nupkg` directly, so a broken
  template still fails the job even though nothing is published.
- **GitHub Pages enablement** requires repo-admin UI access (or an
  API call with `administration: write`); the workflow's fine-grained PAT
  is scoped to `contents: write` only, so a human must flip the Pages
  toggle once per the ops checklist above.
