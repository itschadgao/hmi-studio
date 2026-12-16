export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

export type SelectorHook<T> = <S>(select: (value: T) => S) => S

export type HookProps<T> = T extends { hooks: infer Hooks }
  ? Omit<T, 'hooks'> & { [K in keyof Hooks & string as `use${Capitalize<K>}`]:
      Hooks[K] extends Observable<infer Value> ? SelectorHook<Value> : never }
  : T

export function createSnapshotStore<T>(initial: T) {
  let current = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(value: T) {
      if (Object.is(current, value)) return
      current = value
      for (const listener of [...listeners]) listener()
    },
  }
}
