import { createPortal } from 'react-dom'
import { PlanMap } from './PlanMap.tsx'
import { answerText, placeOf, type PlanView } from './plansApi.ts'
import { aspects } from './aspects.ts'
import './plan-print.css'

const day = (value: string) => value ? new Date(value).toLocaleString('zh-CN', { hour12: false, dateStyle: 'medium', timeStyle: 'short' }) : ''

/** The paper version. It stays out of the window and only becomes visible while printing. */
export function PlanPrint({ view, projectName }: { view: PlanView; projectName: string }) {
  const { plan } = view
  const addressed = view.signals.items.some(item => item.address)
  return createPortal(<div className="plan-print" aria-hidden="true">
    <section className="plan-cover">
      <header>
        <div><small>{projectName} · 实施方案</small><h1>{plan.name}</h1>{plan.summary && <p>{plan.summary}</p>}</div>
        <div className="plan-stamp" data-status={view.status}><strong>{view.status === 'confirmed' ? '已确认' : '草稿，待确认'}</strong>
          <span>{view.status === 'confirmed' ? '确认于 ' + day(view.approved_at) : '更新于 ' + day(view.updated_at)}</span></div>
      </header>
      {!!plan.facts.length && <dl>{plan.facts.map((fact, i) => <div key={i}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl>}
      <PlanMap layout={plan.layout} />
      <ol className="plan-strip">{plan.beats.map((beat, i) => <li key={beat.id}><b>{i + 1}</b><span>{beat.name}</span><small>{placeOf(beat, plan.layout)}</small></li>)}</ol>
    </section>
    <section className="plan-beats">
      <h2>动作节拍</h2>
      {plan.beats.map((beat, i) => <article key={beat.id}>
        <h3><b>{i + 1}</b>{beat.name}<small>{placeOf(beat, plan.layout)}</small></h3>
        <PlanMap layout={plan.layout} beat={beat} />
        <div className="plan-aspects">{aspects.map(({ key, label }) => <div key={key} data-aspect={key}>
          <small>{label}</small><p>{beat[key].text}</p>{!!beat[key].signals.length && <code>{beat[key].signals.join(' · ')}</code>}
        </div>)}</div>
        {(!!beat.blocks.length || beat.note || view.notes[beat.id]) && <p className="plan-extra">
          {!!beat.blocks.length && <span>功能块：{beat.blocks.join('、')}</span>}{beat.note && <span>{beat.note}</span>}
          {view.notes[beat.id] && <span>意见：{view.notes[beat.id]!.text}</span>}</p>}
      </article>)}
    </section>
    {!!plan.decisions.length && <section>
      <h2>待定事项</h2>
      <table><thead><tr><th>问题</th><th>可选做法</th><th>结论</th></tr></thead><tbody>
        {plan.decisions.map(decision => <tr key={decision.id}><td>{decision.question}{decision.why && <small>{decision.why}</small>}</td>
          <td>{decision.options.map(option => <div key={option.id}>{option.label}{option.recommended ? '（建议）' : ''}{option.detail && <small>{option.detail}</small>}</div>)}</td>
          <td><strong>{answerText(decision, view.answers[decision.id]) || '未定'}</strong></td></tr>)}
      </tbody></table>
    </section>}
    {!!view.signals.items.length && <section>
      <h2>信号清单</h2>
      <table><thead><tr><th>信号</th>{addressed && <th>地址</th>}<th>来源</th><th>用于节拍</th></tr></thead><tbody>
        {view.signals.items.map(item => <tr key={item.name}><td><code>{item.name}</code></td>{addressed && <td>{item.address}</td>}
          <td>{item.found ? item.scope : '未找到'}</td>
          <td>{plan.beats.flatMap((beat, i) => item.beats.includes(beat.id) ? [i + 1] : []).join('、')}</td></tr>)}
      </tbody></table>
    </section>}
    <section className="plan-sign"><div>编制</div><div>审核</div><div>客户确认</div><div>日期</div></section>
  </div>, document.body)
}
