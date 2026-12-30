import type { Control, Project } from '../domain/model.ts'

function caption(control: Control, values: Map<string, number>): string {
  const value = values.get(control.binding) ?? 0
  if (control.kind === 'status') return (value > 0 ? '● 运行' : '○ 停止') + ' (' + control.binding + ')'
  if (control.kind === 'numeric-display' || control.kind === 'numeric-input') {
    return value.toFixed(control.decimals) + (control.unit ? ' ' + control.unit : '')
  }
  return control.text
}

/** Renders the generated page controls without enabling editing or simulation. */
export function TemplateThumbnail({ project }: { readonly project: Project }) {
  const page = project.pages[0]
  const size = page?.screen ?? project.screen
  const values = new Map(project.variables.map(variable => [variable.name, Number(variable.initial)]))
  return <svg viewBox={`0 0 ${size.width} ${size.height}`} role="img" aria-label={`${project.name}画面预览`} style={{ display: 'block', width: '100%', background: page?.background }}>
    {page?.controls.map(control => <g key={control.id}>
      {control.kind === 'line' ? <line x1={control.x} y1={control.y} x2={control.x + control.w} y2={control.y + control.h} stroke={control.border} /> : <rect x={control.x} y={control.y} width={control.w} height={control.h}
        rx={control.shape === 'ellipse' ? '50%' : control.shape === 'round' ? Math.min(control.w, control.h) / 5 : undefined}
        fill={control.noFill ? 'none' : control.fill} stroke={control.noBorder ? 'none' : control.border} />}
      <text x={control.x + (control.align === 'center' ? control.w / 2 : control.align === 'right' ? control.w - 6 : 6)} y={control.y + control.h / 2} dominantBaseline="middle" textAnchor={control.align === 'center' ? 'middle' : control.align === 'right' ? 'end' : 'start'} fill={control.textColor} fontSize={control.fontSize}>
        {caption(control, values)}
      </text>
    </g>)}
  </svg>
}
