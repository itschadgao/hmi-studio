import type { SVGProps } from 'react'
import type { Kind } from '../domain/model.ts'

const paths: Record<string, string> = {
  undo: 'M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3', redo: 'm16 5 4 4-4 4M20 9H10a5 5 0 0 0 0 10h3',
  grid: 'M4 4h16v16H4zM4 12h16M12 4v16', snap: 'M5 4v9a7 7 0 0 0 14 0V4h-4v9a3 3 0 0 1-6 0V4zM5 8h4m6 0h4',
  minus: 'M5 12h14', plus: 'M5 12h14M12 5v14',
  left: 'M4 3v18M8 7h12v4H8zM8 15h8v4H8z', right: 'M20 3v18M4 7h12v4H4zM8 15h8v4H8z',
  center: 'M12 3v18M4 6h16v4H4zM7 15h10v4H7z', top: 'M3 4h18M6 8h4v12H6zM15 8h4v8h-4z',
  bottom: 'M3 20h18M6 4h4v12H6zM15 8h4v8h-4z', middle: 'M3 12h18M6 4h4v16H6zM15 7h4v10h-4z',
  horizontal: 'M3 4v16M21 4v16M8 7h8v10H8z', vertical: 'M4 3h16M4 21h16M7 8h10v8H7z',
  label: 'M4 5h16M12 5v15M8 20h8', rectangle: 'M3 5h18v14H3z', line: 'M4 20 20 4',
  button: 'M3 6h18v12H3zM8 12h8', status: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16',
  'numeric-display': 'M3 5h18v14H3zM8 9v6M12 9h4l-4 6h4', 'numeric-input': 'M3 5h18v14H3zM7 12h5M16 9v6M14 12h4',
  'panel-bottom': 'M3 5h18v14H3zM3 14h18', 'panel-right': 'M3 5h18v14H3zM15 5v14',
  'project-pane-collapse': 'M6 5v14m10-11-4 4 4 4',
  'project-pane-expand': 'M6 5v14m6-11 4 4-4 4',
  stop: 'M6 6h12v12H6z',
}
export function lineIcon(name: string) {
  return function HmiLineIcon({ size = 16 }: { size?: number }) { return <CanvasIcon name={name} width={size} height={size} /> }
}
export function CanvasIcon({ name, ...props }: SVGProps<SVGSVGElement> & { name: string }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}><path d={paths[name] ?? paths.rectangle} /></svg>
}
export function ControlKindIcon({ kind }: { kind: Kind }) { return <CanvasIcon name={kind} /> }
