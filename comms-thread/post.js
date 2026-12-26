import { appendFileSync, readFileSync } from "node:fs"
import { buildRequest, redact, send, threadId, threadUrl } from "./lib/comms.js"
import { InputError, printable } from "./lib/errors.js"
import { isCommsId, newId } from "./lib/id.js"

// Entry point of the composite action. Inputs arrive as COMMS_* variables
// (action.yml maps them), the title and content as files or from the
// dispatch event; outputs go to $GITHUB_OUTPUT.
// `node post.js --dry-run` prints the request body, title and content
// redacted, instead of sending it;
// `node post.js --new-id` prints a fresh Comms id and exits.
//
// COMMS_ID, when set, is the id of the new thread (open) or comment (every
// other mode) instead of a fresh one: Comms takes the client's id, so a
// caller that cannot read this job's outputs (a workflow_dispatch from a
// session) knows the thread id before it dispatches.
//
// COMMS_INPUTS_FROM_EVENT=true reads the title and content from the
// workflow_dispatch event's inputs; otherwise they come from the files named
// by COMMS_TITLE_FILE and COMMS_CONTENT_FILE. Neither passes through a step's
// env or a `with:` value, which the run log prints: on a public repository
// that log is public.

const env = process.env
const dryRun = process.argv.includes("--dry-run")

const output = (name, value) => {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`)
}

const fromEvent = () => {
  try {
    const inputs = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")).inputs ?? {}
    return { title: inputs.title, content: inputs.content }
  } catch {
    throw new InputError("the dispatch event cannot be read")
  }
}

const fromFile = (path, name) => {
  if (!path) return undefined
  try {
    return readFileSync(path, "utf8").replace(/\n$/, "")
  } catch (error) {
    throw new InputError(`${name} cannot be read: ${error.code ?? "unknown reason"}`)
  }
}

// Title and content never come from the environment: a step's env is
// printed in the run log.
const message = () =>
  env.COMMS_INPUTS_FROM_EVENT === "true"
    ? fromEvent()
    : { title: fromFile(env.COMMS_TITLE_FILE, "title-file"), content: fromFile(env.COMMS_CONTENT_FILE, "content-file") }

const presetId = () => {
  if (!env.COMMS_ID) return undefined
  if (!isCommsId(env.COMMS_ID)) throw new InputError("COMMS_ID is not a Comms id")
  return () => env.COMMS_ID
}

const main = async () => {
  if (process.argv.includes("--new-id")) {
    console.log(newId())
    return
  }
  const text = message()
  const request = buildRequest({
    mode: env.COMMS_MODE,
    channelId: env.COMMS_CHANNEL_ID,
    threadId: env.COMMS_THREAD_ID,
    title: text.title,
    content: text.content,
    notify: env.COMMS_NOTIFY,
    recipients: env.COMMS_RECIPIENTS,
  }, presetId())

  if (dryRun) {
    console.log(JSON.stringify(redact(request), null, 2))
    return
  }

  const token = env.COMMS_TOKEN
  if (!token) throw new InputError("token is required")

  const result = await send({ token, ...request })

  if (request.path === "threads/add") {
    const url = threadUrl(result)
    const id = threadId(result)
    output("thread-id", id)
    output("url", url)
    console.log(`Opened thread ${id || "(no id returned)"} ${url}`)
  } else {
    const done = { close: "Closed", reopen: "Reopened" }[env.COMMS_MODE] ?? "Replied in"
    output("thread-id", request.body.thread_id)
    console.log(`${done} thread ${request.body.thread_id}`)
  }
}

main().catch((error) => {
  console.log(`::error::${printable(error)}`)
  process.exit(error instanceof InputError ? 2 : 1)
})
