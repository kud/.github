// Every line a failure may print is built here from fixed text, the HTTP
// status and codes that match a strict shape. Nothing else an answer, an
// exception or an input holds is ever printed: it can quote the message, in
// any encoding, and the run log is public on a public repository.

// Input the caller must fix, stopped before any request. Its message names
// the input, never its value.
export class InputError extends Error {}

// A request Comms refused, or that never got an answer.
export class CommsError extends Error {}

const HINTS = {
  400: "check the inputs",
  401: "check the token",
  403: "check that the token's account has access to the channel",
  404: "check channel-id or thread-id, and that the token's account can see it",
  409: "check that every id is a Comms id, that the post's id is new and that the thread is open",
  413: "shorten the content",
  429: "too many requests, try again later",
}

const hint = (status) =>
  HINTS[status] ?? (status >= 500 ? "Comms is failing, try again later" : "check the inputs and the token")

// Comms sends a numeric error_code beside its free-text error_string. Only a
// short JSON number counts: text posing as a code is dropped.
const errorCode = (text) => {
  try {
    const code = JSON.parse(text)?.error_code
    return Number.isInteger(code) && code > 0 && code < 100_000 ? code : undefined
  } catch {
    return undefined
  }
}

export const rejected = (status, path, text) => {
  const code = errorCode(text)
  return new CommsError(`Comms answered ${status} on ${path}${code ? ` (error code ${code})` : ""}: ${hint(status)}`)
}

export const unreadable = (status, path) =>
  new CommsError(`Comms answered ${status} on ${path} with no JSON object: check the thread in Comms before retrying`)

const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ETIMEDOUT",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
])

export const unreachable = (path, error) => {
  const code = [error?.cause?.code, error?.code].find((value) => NETWORK_CODES.has(value))
  return new CommsError(
    `No complete answer from Comms on ${path}${code ? ` (${code})` : ""}: check the network and that the token is a single line`,
  )
}

// The only way an exception reaches the log: the messages written above and
// in InputError, a fixed line for anything unforeseen.
export const printable = (error) =>
  error instanceof InputError || error instanceof CommsError
    ? error.message
    : "Unexpected failure in the action; its details are withheld, as they could quote the message"
