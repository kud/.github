import { InputError, rejected, unreachable, unreadable } from "./errors.js"
import { isCommsId, newId } from "./id.js"

// The calls a notifier needs, as @todoist/comms-sdk makes them: a thread is
// opened with threads/add; a reply is a comment (comments/add); a thread is
// closed or reopened by a comment carrying thread_action "close" or "reopen"
// (there is no threads/close route). Comms refuses a plain comment on a
// closed thread, so a reply to one goes in as "reopen".

export const BASE = "https://comms.todoist.com/api/v1.0"

export { InputError }

const need = (value, name) => {
  if (!value || !String(value).trim()) throw new InputError(`${name} is required`)
  return String(value)
}

const commsId = (value, name) => {
  need(value, name)
  if (!isCommsId(value)) throw new InputError(`${name} is not a Comms id`)
  return value
}

// "channel" tags the post "Everyone in channel"; "quiet" notifies nobody.
// Left out, Comms would fall back to the channel's own defaults, which is
// exactly the surprise an alert should not depend on. Explicit recipients
// (numeric user ids, comma-separated) notify exactly those people instead.
const userIds = (value) =>
  String(value)
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) => {
      if (!/^\d+$/.test(id)) throw new InputError("recipients must be numeric user ids")
      return Number(id)
    })

const audience = (notify, recipients) => {
  if (recipients && String(recipients).trim()) return { recipients: userIds(recipients), groups: [] }
  if (notify === "channel") return { groups: ["EVERYONE"] }
  if (notify === "quiet") return { recipients: [], groups: [] }
  throw new InputError('notify must be "channel" or "quiet"')
}

// Every mode but "open" is a comment on an existing thread; the value is the
// thread_action it carries, if any.
const COMMENT_MODES = new Map([
  ["reply", null],
  ["close", "close"],
  ["reopen", "reopen"],
])

export const buildRequest = (input, makeId = newId) => {
  const mode = input.mode || "open"
  const notify = input.notify || (mode === "open" ? "channel" : "quiet")
  const who = () => audience(notify, input.recipients)

  if (mode === "open") {
    return {
      path: "threads/add",
      body: {
        id: makeId(),
        channel_id: commsId(input.channelId, "channel-id"),
        title: need(input.title, "title"),
        content: need(input.content, "content"),
        ...who(),
      },
    }
  }
  if (COMMENT_MODES.has(mode)) {
    const action = COMMENT_MODES.get(mode)
    return {
      path: "comments/add",
      body: {
        id: makeId(),
        thread_id: commsId(input.threadId, "thread-id"),
        content: need(input.content, "content"),
        ...(action ? { thread_action: action } : {}),
        ...who(),
      },
    }
  }
  throw new InputError('mode must be "open", "reply", "close" or "reopen"')
}

// The title and content of a message never reach the run log, which is
// public on a public repository: a dry run prints their length instead, and
// an error never quotes an answer (errors.js).
const PRIVATE_FIELDS = ["title", "content"]

export const redact = (request) => {
  const body = { ...request.body }
  for (const field of PRIVATE_FIELDS) {
    if (typeof body[field] === "string") body[field] = `[${field}: ${body[field].length} characters, redacted]`
  }
  return { ...request, body }
}

// Ids and links come back from the server too: only well-formed ones count.
export const threadId = ({ id }) => (isCommsId(id) ? id : "")

export const threadUrl = ({ workspace_id: ws, channel_id: ch, id }) =>
  /^\d+$/.test(String(ws)) && isCommsId(ch) && isCommsId(id) ? `https://comms.todoist.com/${ws}/ch/${ch}/t/${id}/` : ""

const parseObject = (text) => {
  try {
    const value = JSON.parse(text)
    return value !== null && typeof value === "object" ? value : undefined
  } catch {
    return undefined
  }
}

export const send = async ({ token, path, body }, fetchImpl = fetch) => {
  let response
  let text
  try {
    response = await fetchImpl(`${BASE}/${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
    text = await response.text()
  } catch (error) {
    // A refusal whose body was cut off still has its status to report.
    throw response && !response.ok ? rejected(response.status, path, "") : unreachable(path, error)
  }
  if (!response.ok) throw rejected(response.status, path, text)
  const result = parseObject(text)
  if (!result) throw unreadable(response.status, path)
  return result
}
