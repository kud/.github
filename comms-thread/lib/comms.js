import { isCommsId, newId } from "./id.js"

// The calls a notifier needs, as @todoist/comms-sdk makes them: a thread is
// opened with threads/add; a reply is a comment (comments/add); a thread is
// closed or reopened by a comment carrying thread_action "close" or "reopen"
// (there is no threads/close route). Comms refuses a plain comment on a
// closed thread, so a reply to one goes in as "reopen".

export const BASE = "https://comms.todoist.com/api/v1.0"

export class InputError extends Error {}

const need = (value, name) => {
  if (!value || !String(value).trim()) throw new InputError(`${name} is required`)
  return String(value)
}

const commsId = (value, name) => {
  need(value, name)
  if (!isCommsId(value)) throw new InputError(`${name} is not a Comms id: ${value}`)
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
      if (!/^\d+$/.test(id)) throw new InputError(`recipients must be numeric user ids, not "${id}"`)
      return Number(id)
    })

const audience = (notify, recipients) => {
  if (recipients && String(recipients).trim()) return { recipients: userIds(recipients), groups: [] }
  if (notify === "channel") return { groups: ["EVERYONE"] }
  if (notify === "quiet") return { recipients: [], groups: [] }
  throw new InputError(`notify must be "channel" or "quiet", not "${notify}"`)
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
  throw new InputError(`mode must be "open", "reply", "close" or "reopen", not "${mode}"`)
}

// The title and content of a message never reach the run log, which is
// public on a public repository: a dry run prints their length instead, and
// an API error that echoes them back has them cut out.
const PRIVATE_FIELDS = ["title", "content"]

export const redact = (request) => {
  const body = { ...request.body }
  for (const field of PRIVATE_FIELDS) {
    if (typeof body[field] === "string") body[field] = `[${field}: ${body[field].length} characters, redacted]`
  }
  return { ...request, body }
}

const scrub = (text, body = {}) =>
  PRIVATE_FIELDS.map((field) => body[field])
    .filter((value) => typeof value === "string" && value.length > 0)
    .reduce((out, value) => out.split(value).join("[redacted]"), text)

export const threadUrl = ({ workspace_id: ws, channel_id: ch, id }) =>
  ws && ch && id ? `https://comms.todoist.com/${ws}/ch/${ch}/t/${id}/` : ""

export const send = async ({ token, path, body }, fetchImpl = fetch) => {
  const response = await fetchImpl(`${BASE}/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Comms answered ${response.status} on ${path}: ${scrub(text, body).slice(0, 500)}`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`Comms answered ${response.status} on ${path} with no JSON: ${scrub(text, body).slice(0, 200)}`)
  }
}
