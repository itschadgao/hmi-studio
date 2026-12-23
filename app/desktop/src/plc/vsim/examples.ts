import source from '../../../../../hmi/plc_defaults/vsim/pick_place/vsim.json'
import fillingSource from '../../../../../hmi/plc_defaults/vsim/filling/vsim.json'
import fillingSteps from '../../../../../hmi/plc_defaults/vsim/filling/sequence.json'
import flyingSawSource from '../../../../../hmi/plc_defaults/vsim/flying_saw/vsim.json'
import flyingSawSteps from '../../../../../hmi/plc_defaults/vsim/flying_saw/sequence.json'
import labelingSource from '../../../../../hmi/plc_defaults/vsim/labeling/vsim.json'
import labelingSteps from '../../../../../hmi/plc_defaults/vsim/labeling/sequence.json'
import { normalize, templates, type Sequence } from '../sequence/engine.ts'
import type { VSim } from './kernel/model.ts'

const config = source as unknown as VSim
const sequence = templates.find(template => template.key === 'pick-place')!.seq
const filling = fillingSource as unknown as VSim
const fillingSequence = normalize(fillingSteps)
const flyingSaw = flyingSawSource as unknown as VSim
const flyingSawSequence = normalize(flyingSawSteps)
const labeling = labelingSource as unknown as VSim
const labelingSequence = normalize(labelingSteps)
const fine = fillingSequence.steps.find(step => step.id === 's60')!
const delayed: Sequence = { ...fillingSequence, name: '灌装线（关阀延迟步序）', blockName: 'FB_FillingDelay',
  steps: [...fillingSequence.steps, { ...fine, id: 's65', no: 65, name: '到量后延迟关阀', timeout: 0 }],
  transitions: [...fillingSequence.transitions.map(row => row.id === 't60' ? { ...row, to: 's65' } : row),
    { id: 't65', from: 's65', to: 's70', condition: 'StepTime >= T#200MS', comment: '' }] }

export const examples = [
  {
    key: 'sample',
    scene: 'pick-place' as const,
    label: '取放工站（示例）',
    hint: '同时创建配份逻辑和 3D 场景，包含四台设备和三个预置故障。',
    config,
    sequence,
  },
  {
    key: 'collision',
    scene: 'pick-place' as const,
    label: '取放工站（干涉演示）',
    hint: '升降缸抬升 100 ms 后即启动横移，用于观察夹爪与输送带护栏的干涉。',
    config: { ...config, name: '取放工站（干涉演示）' },
    sequence: { ...sequence, name: '取放工站（干涉演示步序）', blockName: 'FB_PickPlaceCollision',
      transitions: sequence.transitions.map(row => row.from === 's40' && row.to === 's50'
        ? { ...row, condition: 'StepTime >= T#100MS' }
        : row) },
  },
  { key: 'filling', scene: 'filling' as const, label: '灌装线（示例）', config: filling, sequence: fillingSequence,
    hint: '观察瓶检剔除、粗灌和精灌。报告按工件列出灌装量和质量判定。' },
  { key: 'filling-delay', scene: 'filling' as const, label: '灌装线（关阀延迟演示）', sequence: delayed,
    config: { ...filling, name: '灌装线（关阀延迟演示）' }, hint: '到量后继续开慢加阀 200 ms，观察灌装量超差。' },
  { key: 'flying-saw', scene: 'flying-saw' as const, label: '追剪（示例）', config: flyingSaw, sequence: flyingSawSequence,
    hint: '观察连续送料、同步落锯和成品输送。质量报告列出每段切长。' },
  { key: 'flying-saw-early', scene: 'flying-saw' as const, label: '追剪（提前落锯演示）',
    config: { ...flyingSaw, name: '追剪（提前落锯演示）' },
    sequence: { ...flyingSawSequence, name: '追剪（提前落锯演示步序）', blockName: 'FB_FlyingSawEarly',
      transitions: flyingSawSequence.transitions.map(row => row.id === 't20' ? { ...row, condition: 'MaterialRunning' } : row) },
    hint: '送料后直接落锯，观察追剪失步和切长超差。' },
  { key: 'labeling', scene: 'labeling' as const, label: '贴标机（示例）', config: labeling, sequence: labelingSequence,
    hint: '按线速在剥标板下出标。质量报告列出贴标位置与速度匹配。' },
  { key: 'labeling-fixed', scene: 'labeling' as const, label: '贴标（固定延时演示）',
    config: { ...labeling, name: '贴标（固定延时演示）',
      description: '输送速度提高 20%，继续采用原来的送料延时。出标速度仍跟随输送带。',
      devices: labeling.devices.map(d => d.kind === 'conveyor' ? { ...d, params: { ...d.params, speed: 150 } } : d) },
    sequence: { ...labelingSequence, name: '贴标（固定延时步序）', blockName: 'FB_LabelingFixed',
      steps: labelingSequence.steps.map(step => step.id === 's10' ? { ...step, actions: step.actions.map(action =>
        action.target === 'LineSpeed' ? { ...action, value: '150' } : action) } : step),
      transitions: labelingSequence.transitions.map(row => row.id === 't20'
        ? { ...row, condition: 'StepTime + T#1MS >= T#480MS + 10000 / LineSpeed' } : row) },
    hint: '提高线速并沿用原来的送料延时，观察贴标位置超差。' },
]
