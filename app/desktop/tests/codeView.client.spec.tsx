// @vitest-environment jsdom
import './ariaEnvironment.client.ts'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { BlockDiagram, CodeView, declaredPins, tokenize } from '../src/plc/CodeView.tsx'
import { stepLines } from '../src/plc/sequence/SequenceCode.tsx'
import { generate, templates } from '../src/plc/sequence/engine.ts'

afterEach(cleanup)

const source = `FUNCTION_BLOCK "FB_Motor" // IF in a comment
VAR_INPUT
  Start : BOOL; (* THEN
  END_IF *)
END_VAR
VAR_OUTPUT
  Run : BOOL := FALSE;
END_VAR
IF #Start AND Axis.Type = 16#0F THEN #Run := 'END''x'; T1(PT := T#2s); END_IF;`
const of = (kind: string) => tokenize(source, declaredPins(source)).filter(t => t.kind === kind).map(t => t.text)

describe('PLC source colours', () => {
  it('keeps every character and separates keywords from comments, strings and members', () => {
    expect(tokenize(source).map(t => t.text).join('')).toBe(source)
    expect(of('keyword')).toEqual(['FUNCTION_BLOCK', 'VAR_INPUT', 'END_VAR', 'VAR_OUTPUT', 'END_VAR', 'IF', 'AND', 'THEN', 'END_IF'])
    expect(of('comment')).toEqual(['// IF in a comment', '(* THEN\n  END_IF *)'])
    expect(of('string').join('')).toBe("'END''x'")
    expect(of('number')).toEqual(['FALSE', '16#0F', 'T#2s'])
  })
  it('marks declared inputs and outputs wherever they are used', () => {
    expect(of('input')).toEqual(['Start', '#Start'])
    expect(of('output')).toEqual(['Run', '#Run'])
  })
  it('shows CSV without colours and the block pins by direction', () => {
    render(<><CodeView plain label="表" source={'IF,1\r\nEND_IF,2'} />
      <BlockDiagram name="FB_Motor" kind="FB" members={[
        { section: 'Input', name: 'Start', type: 'Bool', default: '', comment: '' },
        { section: 'InOut', name: 'Axis', type: 'AxisRef', default: '', comment: '' },
        { section: 'Output', name: 'Run', type: 'Bool', default: '', comment: '' },
        { section: 'Static', name: 'Old', type: 'Bool', default: '', comment: '' }]} /></>)
    expect(screen.getByLabelText('表').textContent).toBe('IF,1\nEND_IF,2')
    expect(screen.getByLabelText('表').querySelector('[data-token]')).toBeNull()
    expect(within(screen.getByRole('list', { name: '输入引脚' })).getAllByRole('listitem').map(li => li.dataset.pin)).toEqual(['input', 'inout'])
    expect(within(screen.getByRole('list', { name: '输出引脚' })).getAllByRole('listitem').map(li => li.textContent)).toEqual(['RunBool'])
  })
  it('finds the generated lines of every step in both dialects', () => {
    const seq = templates.find(t => t.key === 'fill')!.seq
    for (const format of ['siemens_scl', 'codesys_st'] as const) {
      const { content } = generate(seq, format), lines = content.split('\r\n')
      for (const step of seq.steps) {
        const [from, to] = stepLines(content, seq, step.id)!
        expect(lines[from]).toContain(step.no + ':')
        expect(to).toBeGreaterThanOrEqual(from)
        expect(lines.slice(from + 1, to + 1).join('\n')).not.toMatch(/^\s*\d+: (\/\/|\(\*)/m)
      }
    }
  })
})
