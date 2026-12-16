import { mcgsResolutions, type Project } from '../domain/model.ts'
import { Select } from '../../ui-kit/index.tsx'

function sizeKey(screen: Project['screen']): string {
  return `${screen.width}×${screen.height}`
}

export function ResolutionSelect({ screen, onChange }: {
  readonly screen: Project['screen']
  readonly onChange: (size: Project['screen']) => void
}) {
  const value = sizeKey(screen)
  const found = mcgsResolutions.some(size => sizeKey(size) === value)
  const sizes = found ? mcgsResolutions : [screen, ...mcgsResolutions]
  return <Select label="工程分辨率" value={value} options={sizes.map(size => ({ value: sizeKey(size), label: `${size.width} × ${size.height}` }))} onChange={value => {
    const next = sizes.find(size => sizeKey(size) === value)
    if (next) onChange(next)
  }} />
}
