import type { ReactElement, ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** Renders the editor toolbar into the host title bar when one is offered, otherwise in place. */
export function placeInTitlebar(header: ReactElement, slot: HTMLElement | null | undefined): ReactNode {
  return slot ? createPortal(header, slot) : header
}
