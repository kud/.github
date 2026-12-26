import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

// Runs the real post.js against a stand-in for Comms. Whatever the server
// answers, a failure prints the status, a numeric code and what to check,
// never a word of the answer.

const here = dirname(fileURLToPath(import.meta.url))
const POST = join(here, "..", "post.js")
const FAKE = pathToFileURL(join(here, "fixtures/fake-comms.js")).href
const CHANNEL = "CVNcLS9CiaJeCEVCRWi6D"
const THREAD = "CVNcLWRAtheEKgPC9avpa"
const TOKEN = "sentinel-token"

// One sentinel per line, with the characters JSON escapes.
const TITLE = 'sentinel-title "quoted"'
const CONTENT = 'sentinel-first\n\n- "sentinel-second"\n\tsentinel-third \\ é\n'
const SERVER = "sentinel-server"

const MODES = {
  open: { COMMS_CHANNEL_ID: CHANNEL },
  reply: { COMMS_THREAD_ID: THREAD },
  close: { COMMS_THREAD_ID: THREAD },
  reopen: { COMMS_THREAD_ID: THREAD },
}

const run = (mode, plan, env = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "comms-errors-"))
  const file = (name, text) => {
    writeFileSync(join(dir, name), text)
    return join(dir, name)
  }
  const result = spawnSync(process.execPath, ["--import", FAKE, POST], {
    env: {
      PATH: process.env.PATH,
      COMMS_MODE: mode,
      COMMS_TOKEN: TOKEN,
      COMMS_TITLE_FILE: file("title.md", TITLE),
      COMMS_CONTENT_FILE: file("content.md", CONTENT),
      FAKE_COMMS: file("plan.json", JSON.stringify(plan)),
      ...MODES[mode],
      ...env,
    },
    encoding: "utf8",
  })
  return { status: result.status, log: `${result.stdout}${result.stderr}` }
}

const assertClean = (log) => {
  assert.doesNotMatch(log, /sentinel/)
  assert.ok(!log.includes(THREAD) && !log.includes(CHANNEL), log)
  assert.match(log, /^::error::[^\n]+\n$/, "one line, nothing else")
}

const REJECTIONS = {
  "quoted exactly": "bad request: <title> / <content>",
  "the request echoed as JSON": '{"error_code":217,"error_string":"sentinel-server","sent":<raw>}',
  "the request escaped twice": '{"error_code":217,"error_string":<escaped>}',
  "text posing as a code": '{"error_code":"sentinel-server","error_string":"<raw>"}',
  "an HTML page": "<html><body>sentinel-server <content></body></html>",
}

for (const mode of Object.keys(MODES)) {
  describe(`${mode}: a failure prints nothing the server said`, () => {
    for (const [name, answer] of Object.entries(REJECTIONS)) {
      it(`rejection, ${name}`, () => {
        const { status, log } = run(mode, { status: 400, answer })
        assert.equal(status, 1, log)
        assert.match(log, /\b400\b/)
        assertClean(log)
      })
    }

    it("a success status with no JSON", () => {
      const { status, log } = run(mode, { status: 200, answer: "<html>sentinel-server <raw></html>" })
      assert.equal(status, 1, log)
      assert.match(log, /200.*no JSON/)
      assertClean(log)
    })

    it("a success status with JSON that is no object", () => {
      const { status, log } = run(mode, { status: 200, answer: "<escaped>" })
      assert.equal(status, 1, log)
      assertClean(log)
    })

    it("a network failure", () => {
      const { status, log } = run(mode, { throws: "fetch failed: <raw>", causeCode: "ENOTFOUND" })
      assert.equal(status, 1, log)
      assert.match(log, /ENOTFOUND/)
      assertClean(log)
    })

    it("a network failure whose code is not a known one", () => {
      const { status, log } = run(mode, { throws: "fetch failed", causeCode: SERVER })
      assert.equal(status, 1, log)
      assertClean(log)
    })

    it("an answer cut off midway", () => {
      const { status, log } = run(mode, { status: 502, cutOff: "terminated: <raw>" })
      assert.equal(status, 1, log)
      assertClean(log)
    })
  })
}

describe("what a failure does say", () => {
  it("carries the numeric error code and what to check", () => {
    const { log } = run("reply", { status: 409, answer: '{"error_code":217,"error_string":"sentinel-server"}' })
    assert.match(log, /409.*217.*id/)
  })

  it("names the cause to look at for each usual status", () => {
    const hints = { 401: /token/, 403: /access/, 404: /channel-id or thread-id/, 429: /later/, 503: /later/ }
    for (const [status, hint] of Object.entries(hints)) {
      assert.match(run("close", { status: Number(status), answer: "" }).log, hint, status)
    }
  })
})

describe("the other lines post.js prints", () => {
  it("drops an id or link the server garbled", () => {
    const answer = JSON.stringify({ id: `${SERVER}\n::error::x`, workspace_id: SERVER, channel_id: SERVER })
    const { status, log } = run("open", { status: 200, answer })
    assert.equal(status, 0, log)
    assert.doesNotMatch(log, /sentinel/)
  })

  it("does not repeat a malformed input", () => {
    const cases = [
      ["reply", { COMMS_THREAD_ID: SERVER }],
      ["open", { COMMS_CHANNEL_ID: SERVER }],
      ["open", { COMMS_ID: SERVER }],
      ["open", { COMMS_NOTIFY: SERVER }],
      ["open", { COMMS_RECIPIENTS: SERVER }],
      [SERVER, {}],
    ]
    for (const [mode, env] of cases) {
      const { status, log } = run(mode, { status: 200, answer: "{}" }, env)
      assert.equal(status, 2, log)
      assertClean(log)
    }
  })

  it("does not quote a dispatch event it cannot parse", () => {
    const dir = mkdtempSync(join(tmpdir(), "comms-errors-"))
    const event = join(dir, "event.json")
    writeFileSync(event, "sentinel-first")
    const { status, log } = run("open", { status: 200, answer: "{}" }, { COMMS_INPUTS_FROM_EVENT: "true", GITHUB_EVENT_PATH: event })
    assert.equal(status, 2, log)
    assertClean(log)
  })
})

describe("probe", () => {
  it("the stand-in really echoes the text, and the check sees it", () => {
    const { log } = run("open", { status: 200, answer: '{"id":"CVNcLWRAtheEKgPC9avpa"}' })
    assert.match(log, /Opened thread CVNcLWRAtheEKgPC9avpa/)
    assert.throws(() => assertClean("::error::Comms answered 400: sentinel-second\n"))
    assert.throws(() => assertClean(`::error::Comms answered 400: ${THREAD}\n`))
  })
})
