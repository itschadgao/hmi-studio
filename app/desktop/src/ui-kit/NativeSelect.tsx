import { createElement, type ComponentProps } from 'react'
import './dropdown.css'

/** Keep browser selection, labels, form events and refs. The customizable picker
 * needs an explicit value slot so long text cannot displace the arrow. */
export function NativeSelect({ children, ...props }: ComponentProps<'select'>) {
  const custom = !props.multiple && !(props.size && props.size > 1) && typeof window !== 'undefined'
    && 'HTMLSelectedContentElement' in window && window.CSS?.supports?.('appearance', 'base-select')
  return <select {...props} onKeyDown={event => {
    // WebView2 sends picker key events from the option through the parent dialog.
    if (custom && event.target instanceof HTMLOptionElement) event.stopPropagation()
    else props.onKeyDown?.(event)
  }}>
    {custom && <button type="button" className="hmi-native-value">{createElement('selectedcontent')}</button>}
    {children}
  </select>
}
