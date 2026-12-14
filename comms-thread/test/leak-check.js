// Finds every route by which a message's title or content could reach the
// run log through action.yml: a `title` or `content` input (the caller's
// `with:` is printed), an expression reading them or the dispatch inputs (it
// expands into a printed env or run line), an env variable carrying the text,
// or a run script that touches it.

const INPUT_DECLARED = /^ {2}(title|content):/
const EXPRESSION = /\$\{\{[^}]*\b(inputs\.(title|content)(?![\w-])|github\.event\.inputs)[^}]*\}\}/
const TEXT_VARIABLE = /^\s+(COMMS_(TITLE|CONTENT)):/
const RUN_START = /^(\s*)(-\s+)?run:\s*(.*)$/

export const findLeaks = (yaml) => {
  const leaks = []
  const lines = yaml.split("\n")
  let runIndent = -1
  lines.forEach((line, index) => {
    const where = `line ${index + 1}`
    const indent = line.search(/\S/)
    if (runIndent >= 0 && line.trim() && indent <= runIndent) runIndent = -1

    if (INPUT_DECLARED.test(line)) leaks.push(`${where}: a "${line.trim().slice(0, -1)}" input is printed in the caller's log`)
    if (EXPRESSION.test(line)) leaks.push(`${where}: an expression reads the text into a printed line`)
    if (TEXT_VARIABLE.test(line)) leaks.push(`${where}: ${line.trim().split(":")[0]} carries the text in a printed env`)

    const run = line.match(RUN_START)
    const script = run ? run[3] : runIndent >= 0 ? line : ""
    if (run && /^[|>]/.test(run[3])) runIndent = run[1].length + (run[2]?.length ?? 0)
    if (/TITLE|CONTENT/i.test(script) && !/^[|>]/.test(script.trim())) leaks.push(`${where}: a run script touches the text`)
  })
  return leaks
}
