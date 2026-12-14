import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

// The scanner lives inline in the reusable workflow, so that pinning the
// workflow to a commit pins the scanner too. These tests lift it out of the
// workflow and prove that every rule fires on a fixture of its own: a check
// that cannot fail is not a check.

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, "..", "..")
const workflow = readFileSync(join(repo, ".github/workflows/leak-check.yml"), "utf8")

const extract = () => {
  const lines = workflow.split("\n")
  const start = lines.findIndex((l) => l.includes("<<'SCANNER'"))
  const end = lines.findIndex((l, i) => i > start && l.trim() === "SCANNER")
  assert.ok(start > 0 && end > start, "the scanner heredoc is in the workflow")
  return lines.slice(start + 1, end).map((l) => l.replace(/^ {10}/, "")).join("\n")
}

const scratch = () => mkdtempSync(join(tmpdir(), "leak-check-"))
const script = join(scratch(), "leak-check.mjs")
writeFileSync(script, extract())
const scanner = await import(pathToFileURL(script).href)

const repoWith = (fixtures, allow) => {
  const root = scratch()
  mkdirSync(join(root, ".github/workflows"), { recursive: true })
  for (const name of fixtures) cpSync(join(here, "fixtures", name), join(root, ".github/workflows", name))
  if (allow !== undefined) writeFileSync(join(root, ".github/leak-check-allow.txt"), allow)
  return root
}

const scan = (root) => {
  const result = spawnSync(process.execPath, [script, root], { encoding: "utf8" })
  return { status: result.status, log: `${result.stdout}${result.stderr}` }
}

describe("the inline scanner", () => {
  it("carries no expression GitHub would expand", () => {
    assert.ok(!extract().includes("$" + "{{"))
  })

  it("passes its own self-test", () => {
    assert.deepEqual(scanner.selfTest(), [])
  })
})

describe("each rule fires on its probe", () => {
  const cases = [
    ["input-text.yml", "input-text"],
    ["payload-text.yml", "input-text"],
    ["output-text.yml", "output-text"],
    ["xtrace.yml", "xtrace"],
    ["xtrace-shell.yml", "xtrace"],
    ["comms-id.yml", "comms-id"],
    ["summary-input.yml", "summary-input"],
    ["summary-env.yml", "summary-input"],
  ]
  for (const [fixture, rule] of cases) {
    it(`${rule} on ${fixture}`, () => {
      const { status, log } = scan(repoWith([fixture]))
      assert.equal(status, 1, log)
      assert.match(log, new RegExp(`title=leak-check ${rule}::`))
    })
  }

  it("never prints a Comms id in full", () => {
    const { log } = scan(repoWith(["comms-id.yml"]))
    assert.ok(!log.includes("ChZz9aQ2wErTy7uIoP3sD"))
  })
})

describe("what must stay quiet", () => {
  it("passes paths, ids, if: conditions, pipefail and ordinary words", () => {
    const { status, log } = scan(repoWith(["clean.yml"]))
    assert.equal(status, 0, log)
  })

  it("passes this repository", () => {
    const { status, log } = scan(repo)
    assert.equal(status, 0, log)
  })
})

describe("the allowlist", () => {
  it("lets an entry with a reason through", () => {
    const allow = "input-text | .github/workflows/input-text.yml | inputs.title | The title is a public release name.\n"
    const { status, log } = scan(repoWith(["input-text.yml"], allow))
    assert.equal(status, 0, log)
    assert.match(log, /1 allowed/)
  })

  it("refuses an entry without a reason", () => {
    const allow = "input-text | .github/workflows/input-text.yml | inputs.title\n"
    assert.equal(scan(repoWith(["input-text.yml"], allow)).status, 2)
  })

  it("refuses an entry that matches nothing any more", () => {
    const allow = "xtrace | .github/workflows/clean.yml | set -x | Kept from an old debugging session.\n"
    const { status, log } = scan(repoWith(["clean.yml"], allow))
    assert.equal(status, 2)
    assert.match(log, /matches nothing any more/)
  })

  it("does not let an entry for one rule hide another", () => {
    const allow = "xtrace | .github/workflows/input-text.yml | inputs.title | Wrong rule on purpose.\n"
    assert.notEqual(scan(repoWith(["input-text.yml"], allow)).status, 0)
  })
})
