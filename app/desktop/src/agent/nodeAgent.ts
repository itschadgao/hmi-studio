// Work an agent may start without the window: the same generators and the same batch run as the workbench.
import * as cam from '../plc/cam/exports.ts'
import { normalize as normalizeCam } from '../plc/cam/engine.ts'
import * as motion from '../plc/motion/engine.ts'
import * as pid from '../plc/pid/engine.ts'
import * as sequence from '../plc/sequence/engine.ts'
import * as sizing from '../plc/sizing/engine.ts'
import * as timing from '../plc/timing/engine.ts'
import { outcomeNames, scanFaults, type DebugReport, type Scenario } from '../plc/vsim/kernel/analysis.ts'
import { checkVSim } from '../plc/vsim/kernel/config.ts'
import { stopNames, type VSim } from '../plc/vsim/kernel/model.ts'
import { loadPhysics } from '../plc/vsim/kernel/physics.ts'

interface Output { filename: string; content: string; help?: string; warning?: string }
interface Generator { formats: { key: string; label: string; vendor: string }[]; run(record: unknown, format: string): Output }

const generator = <T, F extends string>(formats: { key: F; label: string; vendor: string }[], normalize: (raw: unknown) => T,
  generate: (record: T, format: F) => Output): Generator =>
  ({ formats, run: (record, format) => generate(normalize(record), format as F) })

const generators: Record<string, Generator> = {
  sequences: generator(sequence.exportFormats, sequence.normalize, sequence.generate),
  timings: generator(timing.exportFormats, timing.normalize, timing.generate),
  cams: generator(cam.exportFormats, normalizeCam, cam.generate),
  'pid-loops': generator(pid.exportFormats, pid.normalize, pid.generate),
  sizings: generator(sizing.exportFormats, sizing.normalize, sizing.generate),
  motions: generator(motion.exportFormats, motion.normalize, motion.generate),
}

export function exportSource(kind: string, record: unknown, format: string): Output {
  const source = generators[kind]
  if (!source) throw new Error('不支持导出这种内容。')
  if (!source.formats.some(f => f.key === format)) {
    throw new Error('不支持格式 ' + format + '。可用格式：' + source.formats.map(f => f.key + '（' + f.label + '）').join('、') + '。')
  }
  const output = source.run(record, format)
  // Both step generators answer a chart that cannot be generated with the reason and no help text.
  if ((kind === 'sequences' || kind === 'timings') && !output.help) throw new Error(output.content)
  return output
}

const line = (s: Scenario) => ({
  name: s.name, ...(s.id ? { fault: s.id, injected: s.injected } : {}), outcome: s.outcome, outcomeText: outcomeNames[s.outcome], passed: s.passed,
  timeMs: s.t, cycles: s.cycles, cycleMs: Math.round(s.cycleMs), step: (s.stepNo + ' ' + s.step).trim(),
  stop: s.stop ? stopNames[s.stop] : '', waiting: s.waiting.slice(0, 10), issues: s.issues.slice(0, 20), issuesCount: s.issues.length,
  ...(s.quality ? { quality: { produced: s.quality.produced, qualified: s.quality.qualified, rejected: s.quality.rejected,
    falseRejected: s.quality.falseRejected, rules: s.quality.rules } } : {}),
})

export function summarize(report: DebugReport) {
  return {
    name: report.name, sequence: report.sequenceName, baseline: report.baseline && line(report.baseline),
    scenarios: report.scenarios.map(line),
    missedSteps: report.coverage.missedSteps.map(id => report.stepLabels[id] ?? id),
    missedTransitions: report.coverage.missedTransitions.map(id => report.transitionLabels[id] ?? id),
    ...(report.timing ? { cycle: report.timing.cycle, hourly: Math.round(report.timing.hourly), bottlenecks: report.timing.bottlenecks } : {}),
  }
}

/** The complete fault check of the run page, unattended: a manual signal nobody operates ends in a deadlock with its name. */
export async function runStation(config: VSim, logic: sequence.Sequence, options: { cycles: number; maxMs: number }) {
  const check = checkVSim(config, logic)
  const errors = check.issues.filter(i => i.level === 'error')
  if (errors.length) throw new Error('工站还不能运行：' + errors.slice(0, 8).map(i => i.text).join('；'))
  if (config.scene.spatial?.physics) await loadPhysics()
  const report = scanFaults(config, logic, options)
  return { report, summary: { ...summarize(report), warnings: check.issues.map(i => i.text).slice(0, 20) } }
}
