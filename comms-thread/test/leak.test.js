import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { send } from "../lib/comms.js"
import { findLeaks } from "./leak-check.js"

// A message's title and content must never reach the run log, which anyone
// can read on a public repository. Each check comes with a probe proving it
// still catches a leak: a check that cannot fail is not a check.

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")
const SECRET_TITLE = "sentinel-title-6f2a"
const SECRET_CONTENT = "sentinel-content-9c41"
const CHANNEL = "CVNcLS9CiaJeCEVCRWi6D"

const scratch = () => mkdtempSync(join(tmpdir(), "comms-leak-"))

const runPost = (env, args = ["--dry-run"]) => {
  const result = spawnSync(process.execPath, [join(root, "post.js"), ...args], {
    env: { PATH: process.env.PATH, ...env },
    encoding: "utf8",
  })
  return { status: result.status, log: `${result.stdout}${result.stderr}` }
}

const leaked = (log) => [SECRET_TITLE, SECRET_CONTENT].filter((secret) => log.includes(secret))

describe("action.yml", () => {
  const action = readFileSync(join(root, "action.yml"), "utf8")

  it("is the real action, so an empty read cannot pass", () => {
    assert.match(action, /^runs:/m)
    assert.match(action, /COMMS_CONTENT_FILE:/)
  })

  it("has no route for the title or content into the log", () => {
    assert.deepEqual(findLeaks(action), [])
  })

  it("probe: flags the action as it was, with the text in with: and env:", () => {
    const leaks = findLeaks(readFileSync(join(here, "fixtures/leaky-action.yml"), "utf8"))
    assert.ok(leaks.some((leak) => /"title" input/.test(leak)), leaks.join("\n"))
    assert.ok(leaks.some((leak) => /"content" input/.test(leak)))
    assert.ok(leaks.some((leak) => /COMMS_CONTENT carries/.test(leak)))
    assert.ok(leaks.some((leak) => /expression/.test(leak)))
  })

  it("probe: flags a run script that prints the text", () => {
    const yaml = `runs:\n  using: composite\n  steps:\n    - shell: bash\n      run: |\n        node post.js\n        cat "$COMMS_CONTENT_FILE"\n`
    assert.deepEqual(findLeaks(yaml).length, 1)
    assert.deepEqual(findLeaks(`    - run: echo "\${{ github.event.inputs.content }}"\n`).length, 2)
  })
})

describe("post.js output", () => {
  it("prints neither title nor content on a dry run from files", () => {
    const dir = scratch()
    writeFileSync(join(dir, "title.md"), SECRET_TITLE)
    writeFileSync(join(dir, "content.md"), `${SECRET_CONTENT}\n`)
    const { status, log } = runPost({
      COMMS_CHANNEL_ID: CHANNEL,
      COMMS_TITLE_FILE: join(dir, "title.md"),
      COMMS_CONTENT_FILE: join(dir, "content.md"),
    })
    assert.equal(status, 0, log)
    assert.match(log, /\[content: 21 characters, redacted\]/)
    assert.deepEqual(leaked(log), [])
  })

  it("prints neither title nor content on a dry run from the dispatch event", () => {
    const dir = scratch()
    const event = join(dir, "event.json")
    writeFileSync(event, JSON.stringify({ inputs: { title: SECRET_TITLE, content: SECRET_CONTENT } }))
    const { status, log } = runPost({ COMMS_CHANNEL_ID: CHANNEL, COMMS_INPUTS_FROM_EVENT: "true", GITHUB_EVENT_PATH: event })
    assert.equal(status, 0, log)
    assert.match(log, /redacted/)
    assert.deepEqual(leaked(log), [])
  })

  it("ignores text left in the environment", () => {
    const { status, log } = runPost({ COMMS_CHANNEL_ID: CHANNEL, COMMS_TITLE: SECRET_TITLE, COMMS_CONTENT: SECRET_CONTENT })
    assert.equal(status, 2)
    assert.match(log, /title is required/)
    assert.deepEqual(leaked(log), [])
  })

  it("cuts the text out of an API error that echoes it back", async () => {
    const echo = async (_url, init) => ({ ok: false, status: 400, text: async () => `bad request: ${init.body}` })
    await assert.rejects(
      send({ token: "t", path: "threads/add", body: { title: SECRET_TITLE, content: SECRET_CONTENT } }, echo),
      (error) => /400/.test(error.message) && /\[redacted\]/.test(error.message) && leaked(error.message).length === 0,
    )
  })

  it("probe: the log capture sees text that is printed", () => {
    const result = spawnSync(process.execPath, ["-e", `console.error(${JSON.stringify(SECRET_CONTENT)})`], { encoding: "utf8" })
    assert.deepEqual(leaked(`${result.stdout}${result.stderr}`), [SECRET_CONTENT])
  })
})
