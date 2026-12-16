import changelog from '../../../CHANGELOG.md?raw'
import { version } from '../package.json'

// Only display the dated installer sections. Internal planning notes and links
// from the development log do not belong in the desktop release history.
const entries = changelog.split(/^## /m).slice(1).flatMap(section => {
  const [heading, ...body] = section.split(/\r?\n/)
  const match = /^(\d+\.\d+\.\d+)\s+(.+?)\s+·\s+(\d{4}-\d\d-\d\d)$/.exec(heading ?? '')
  if (!match) return []
  const items = body.filter(line => line.startsWith('- ')).map(line =>
    line.slice(2).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, ''))
  return items.length ? [{ version: match[1]!, channel: match[2]!, date: match[3]!, items }] : []
})
const current = entries.findIndex(entry => entry.version === version)

export function ReleaseNotes() {
  if (current < 0) return null
  return <section id="settings-notes" className="settings-group" aria-labelledby="settings-notes-title">
    <h2 id="settings-notes-title">更新说明</h2>
    <div className="settings-card settings-notes">
      {entries.slice(current, current + 4).map((entry, index) =>
        <details key={entry.version} open={index === 0}>
          <summary>
            <strong>{entry.version}</strong>
            {index === 0 && <span className="settings-current">当前版本</span>}
            <span>{entry.channel}</span>
            <time dateTime={entry.date}>{entry.date}</time>
          </summary>
          <ul>{entry.items.map(text => <li key={text}>{text}</li>)}</ul>
        </details>)}
    </div>
  </section>
}
