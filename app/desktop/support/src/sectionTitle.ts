// Some packs took table cells for headings ("22 G 66 92 75", "3倍"). Such a name is worse than
// none, so it is replaced by what the passage itself says. Pack files and saved records stay unchanged.

/** The stored section, or null when it is empty or only a table fragment. */
export function trustedSection(section: string | null | undefined): string | null {
  const name = section?.trim()
  if (!name) return null
  if (!/^\d/.test(name) || name.includes(' / ') || /^\d+(?:\.\d+)+\s/.test(name)) return name
  return /^\d+\s+[一-鿿A-Za-z0-9/、]{2,}$/.test(name) && /[一-鿿]{2}/.test(name) ? name : null
}

const short = (text: string) => text.length > 42 ? text.slice(0, 41) + '…' : text

/** A readable name for a passage: its section, else its first question or alarm heading. */
export function sectionName(section: string | null | undefined, text = ''): string | null {
  const trusted = trustedSection(section)
  if (trusted) return trusted
  const questions = [...text.matchAll(/(?:^|\n)\s*(Q\d{1,3})\s*[：:]\s*([^\n？?]*[？?]?)/g)]
  if (questions.length) {
    return short(questions[0][1] + '：' + questions[0][2].trim()) + (questions.length > 1 ? ' 等 ' + questions.length + ' 问' : '')
  }
  const alarm = /(?:^|\n)\s*(Er\d{2}-[0-9a-f])(?![0-9a-z/])\s*([^\n：:。；]{0,24})/i.exec(text)
  if (alarm) return (alarm[1] + ' ' + alarm[2].trim()).trim()
  const answer = /(?:^|\n)\s*A(\d{1,3})\s*[：:]/.exec(text)
  return answer ? 'Q' + answer[1] + ' 的解答' : null
}
