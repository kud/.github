import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

// The release plan lives inline in the reusable workflow, so that pinning the
// workflow to a commit pins it too. These tests lift it out and run it against
// a fake git and npm, one case per path a release can take.

const here = dirname(fileURLToPath(import.meta.url))
const workflow = readFileSync(join(here, "..", "..", ".github/workflows/npm-release.yml"), "utf8")

const extract = () => {
  const lines = workflow.split("\n")
  const start = lines.findIndex((l) => l.includes("<<'PLAN'"))
  const end = lines.findIndex((l, i) => i > start && l.trim() === "PLAN")
  assert.ok(start > 0 && end > start, "the plan heredoc is in the workflow")
  return lines.slice(start + 1, end).map((l) => l.replace(/^ {10}/, "")).join("\n")
}

const script = join(mkdtempSync(join(tmpdir(), "npm-release-")), "plan.sh")
writeFileSync(script, extract())

const plan = ({ ref, tags = [], published = [], version = "1.3.0" }) => {
  const root = mkdtempSync(join(tmpdir(), "npm-release-"))
  const bin = join(root, ".bin")
  mkdirSync(bin)
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@kud/demo", version }))
  const fake = (name, body) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  fake("git", `for t in ${tags.join(" ")}; do [[ "$*" == *"refs/tags/$t"* ]] && exit 0; done; exit 2`)
  fake("npm", `for v in ${published.join(" ")}; do [[ "$2" == "@kud/demo@$v" ]] && { echo "$v"; exit 0; }; done; exit 0`)
  const [type, name] = ref.split(":")
  const result = spawnSync("bash", [script], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REF_TYPE: type, GITHUB_REF_NAME: name },
  })
  const out = Object.fromEntries(result.stdout.trim().split("\n").filter(Boolean).map((l) => l.split("=")))
  return { status: result.status, out, log: result.stderr }
}

describe("the inline plan", () => {
  it("carries no expression GitHub would expand", () => {
    assert.ok(!extract().includes("$" + "{{"))
  })
})

describe("a push to main", () => {
  it("does nothing when the version is already tagged", () => {
    const { status, out } = plan({ ref: "branch:main", tags: ["v1.3.0"], published: ["1.3.0"] })
    assert.equal(status, 0)
    assert.deepEqual(out, { release: "false" })
  })

  it("publishes and tags a new version", () => {
    const { status, out } = plan({ ref: "branch:main", tags: ["v1.2.1"], published: ["1.2.1"] })
    assert.equal(status, 0)
    assert.equal(out.tag, "v1.3.0")
    assert.equal(out.publish, "true")
    assert.equal(out.create_tag, "true")
  })

  it("only tags a version npm already has", () => {
    const { out } = plan({ ref: "branch:main", published: ["1.3.0"] })
    assert.equal(out.publish, "false")
    assert.equal(out.create_tag, "true")
  })
})

describe("a pushed tag", () => {
  it("publishes without tagging again", () => {
    const { status, out } = plan({ ref: "tag:v1.3.0", tags: ["v1.3.0"] })
    assert.equal(status, 0)
    assert.equal(out.publish, "true")
    assert.equal(out.create_tag, "false")
  })

  it("skips the publish when npm already has the version", () => {
    const { out } = plan({ ref: "tag:v1.3.0", tags: ["v1.3.0"], published: ["1.3.0"] })
    assert.equal(out.publish, "false")
  })

  it("fails when the tag does not match package.json", () => {
    const { status, log } = plan({ ref: "tag:v1.2.0", tags: ["v1.2.0"] })
    assert.equal(status, 1)
    assert.match(log, /does not match package.json version 1.3.0/)
  })
})
