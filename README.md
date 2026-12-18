# .github

Shared GitHub Actions workflows for my repositories.

## Secrets scan

Scans the commits each push or pull request brings for credentials, with [betterleaks](https://betterleaks.com): its built-in rules plus [`betterleaks/sensitive.toml`](betterleaks/sensitive.toml), which catches credentials carried in URLs (`?token=…`, `user:pass@host`, public share links) and a few token formats betterleaks 2 dropped. A repository with its own `.betterleaks.toml` or `.gitleaks.toml` keeps it, read as it was before the commits being scanned, so a change cannot excuse its own secret. One in the format of betterleaks 1 cannot load: the shared rules are used, and the log says so.

Add it to a repository's workflow:

```yaml
jobs:
  secrets:
    uses: kud/.github/.github/workflows/secrets-scan.yml@main
```

Findings are redacted in the log. A failed run means a secret reached a commit: rewrite the commits before merging, and rotate the secret if it was pushed anywhere public.

## Leak check

Fails when a workflow or composite action could print private text in a public run log or job summary. It reads every `.github/workflows/*.yml` and `action.yml` in the repository, and flags:

| Rule | What it catches |
| --- | --- |
| `input-text` | a text-named input (`title`, `body`, `message`, `notes`…) from `workflow_dispatch`, `workflow_call` or `client_payload` expanded into `run:`, `with:`, `env:` or a step name |
| `output-text` | a text-named step output expanded the same way; pass it through a file instead |
| `xtrace` | `set -x`, `bash -x` and their variants |
| `comms-id` | a hard-coded Comms channel or thread id; read it from a secret or a variable |
| `summary-input` | an input written to `$GITHUB_STEP_SUMMARY`, directly or through an env variable |

```yaml
jobs:
  leak-check:
    uses: kud/.github/.github/workflows/leak-check.yml@<sha>
```

The scanner lives inline in the workflow, so pinning the workflow to a commit pins the scanner. Before scanning, every rule runs against a built-in probe, and the job fails if one stays silent; `leak-check/test` holds one fixture per rule.

Content that is public anyway, such as release notes, goes in `.github/leak-check-allow.txt`, one entry per line, each with its reason:

```text
# rule | path | text on the flagged line | reason
output-text | .github/workflows/release.yml | outputs.notes | Release notes are published on the release page.
```

An entry without a reason, or one that no longer matches anything, fails the run, so the list cannot go stale.

## Node CI

Installs a Node project and runs its `lint`, `typecheck`, `test` and `build` scripts, each only where it exists in `package.json`. Node comes from `.nvmrc`, `.node-version`, `.tool-versions`, a `mise.toml` pin or `engines.node`, else the current LTS; `npm ci` with the npm cache when a lockfile exists. One short job, ten minutes at most.

```yaml
on:
  pull_request:
  push:
    branches: [main]

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  ci:
    uses: kud/.github/.github/workflows/node-ci.yml@main
```

The concurrency group cancels a run once a newer push supersedes it, which matters on private repositories, whose minutes are metered. `with: { scripts: "typecheck build lint" }` changes which scripts run and in what order, for a linter that reads the build output.

## npm release

Publishes an npm package with provenance and tags the release, so a release finishes without anyone pushing a tag by hand. A push to `main` whose `package.json` version has no `v<version>` tag yet is published, then tagged `v<version>` (annotated, message `<version>`) on that commit; once the tag exists, a push does nothing. A tag pushed by hand still publishes, after checking it matches `package.json`. A publish is skipped whenever npm already has the version, so the two paths never publish twice, and publishing comes before tagging, so a failed publish is retried by re-running.

The caller must be `.github/workflows/release.yml`: npm checks a trusted publisher against the calling workflow's file name, not this one. It grants both permissions and holds the concurrency group (a group of the same name in the called workflow would deadlock):

```yaml
name: Release

on:
  push:
    branches: [main]
    tags: ["v*.*.*"]

concurrency:
  group: release
  cancel-in-progress: false

jobs:
  release:
    permissions:
      contents: write
      id-token: write
    uses: kud/.github/.github/workflows/npm-release.yml@<sha>
```

Pin it to a commit: it publishes, so a change here should reach a package only when that package moves its pin. Node comes from `with: { node-version: … }`, else as in Node CI. A release is a version bump on `main`, for example `git lzv patch --no-tag` through a pull request. `npm-release/test` runs the release plan against a fake git and npm, one case per path.

## Comms thread

A composite action that opens a thread in a [Todoist Comms](https://comms.todoist.com) channel, or replies to, closes or reopens one, as whoever owns the token: one thread per alert, closed once the problem is gone. It runs as a step in the calling job, with the runner's own Node.js and no dependencies.

The title and content never pass through `with:` or `env:`: the run log prints both, and on a public repository anyone can read it. Write them to files in a step that does not print them, and pass the paths:

```yaml
- name: Write the alert
  run: |
    printf 'Production deploy failed' > "$RUNNER_TEMP/title.md"
    printf 'Run %s/%s/actions/runs/%s' "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$GITHUB_RUN_ID" > "$RUNNER_TEMP/content.md"

- id: alert
  uses: kud/.github/comms-thread@main
  with:
    token: ${{ secrets.COMMS_TOKEN }}
    channel-id: <channel id>
    title-file: ${{ runner.temp }}/title.md
    content-file: ${{ runner.temp }}/content.md

# later, with the id kept from the alert:
- run: printf 'Green again.' > "$RUNNER_TEMP/closing.md"
- uses: kud/.github/comms-thread@main
  with:
    token: ${{ secrets.COMMS_TOKEN }}
    mode: close
    thread-id: ${{ steps.alert.outputs.thread-id }}
    content-file: ${{ runner.temp }}/closing.md
```

| Input        | Meaning                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------- |
| `token`      | Comms API token of the posting account (a dedicated account posts under its own name)     |
| `mode`       | `open` (default), `reply`, `close` or `reopen`                                              |
| `channel-id` | channel to open the thread in                                                               |
| `thread-id`  | thread to reply to, close or reopen                                                         |
| `title-file` | path to a file holding the thread title, on open                                            |
| `content-file` | path to a file holding the thread body, or the comment; Markdown                          |
| `notify`     | `channel` (everyone in it) or `quiet`; defaults to `channel` on open, `quiet` otherwise    |
| `recipients` | comma-separated numeric user ids to notify instead of `notify`                              |
| `inputs-from-event` | `"true"` reads `title` and `content` from the `workflow_dispatch` inputs instead of the files |
| `id`         | id of the new thread or comment, minted by the caller (`node post.js --new-id`), so a dispatcher knows the thread id in advance |
| `dry-run`    | `"true"` prints the request, title and content redacted, instead of sending it              |

Outputs: `thread-id`, and `url` on open. A thread is closed or reopened by a comment carrying `thread_action: "close"` or `"reopen"`; Comms refuses a plain reply on a closed thread, so reopen it first; and every new post carries an id minted by the client (UUIDv7, base58), both as the official [`comms-sdk-typescript`](https://github.com/Doist/comms-sdk-typescript) does. Bad input stops before any request (exit 2); an API error exits 1 with its status. Nothing the action prints carries the title or content, and `test/leak.test.js` fails on any route that would put them in the log.
