import { readFileSync } from "node:fs"

// Preloaded into post.js by errors.test.js (node --import): stands in for the
// Comms API, answering as FAKE_COMMS (a JSON file) says. The test runner loads
// this file on its own as well, with no plan: then it does nothing.
const plan = process.env.FAKE_COMMS ? JSON.parse(readFileSync(process.env.FAKE_COMMS, "utf8")) : {}

const fill = (template, sent) =>
  template
    .replaceAll("<raw>", () => sent)
    .replaceAll("<escaped>", () => JSON.stringify(sent))
    .replaceAll("<title>", () => JSON.parse(sent).title ?? "")
    .replaceAll("<content>", () => JSON.parse(sent).content ?? "")

globalThis.fetch = async (_url, init) => {
  if (plan.throws) {
    throw new TypeError(fill(plan.throws, init.body), { cause: { code: plan.causeCode, message: init.body } })
  }
  return {
    ok: plan.status < 300,
    status: plan.status,
    text: async () => {
      if (plan.cutOff) throw new TypeError(fill(plan.cutOff, init.body))
      return fill(plan.answer, init.body)
    },
  }
}
