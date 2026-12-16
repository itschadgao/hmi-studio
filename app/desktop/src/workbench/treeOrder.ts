/** Reorder a block relative to an item without changing the order inside that block. */
export function reorderIds(order: readonly string[], ids: readonly string[], target: string, position: 'before' | 'after'): readonly string[] {
  const moving = new Set(ids)
  if (moving.has(target)) return order
  const others = order.filter(id => !moving.has(id))
  const block = order.filter(id => moving.has(id))
  const index = others.indexOf(target)
  if (index < 0 || !block.length) return order
  others.splice(index + (position === 'after' ? 1 : 0), 0, ...block)
  return others.every((id, i) => id === order[i]) ? order : others
}
