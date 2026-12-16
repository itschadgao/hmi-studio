import { hmiFetch, workspacePath } from './workbench/api/hmiApi.ts'

export type Parameter = { name: string; value: string; unit: string }
export type Binding = { id: string; stamp: string; role: string }
export type Draft = {
  code: string; name: string; category: string; brand: string; model: string; location: string
  protocol: string; network: string; address: string; notes: string
  parameters: Parameter[]; bindings: Binding[]
}
export type SavedBinding = Binding & { label: string; kind: string; state: 'ok' | 'changed' | 'missing' }
export type Device = Omit<Draft, 'bindings'> & {
  id: string; updatedAt: string; issues: string[]; bindings: SavedBinding[]
}
export type Source = {
  id: string; kind: string; owner: string; scope: string; name: string; detail: string; stamp: string
  model?: string; disabled?: boolean; issues: string[]
  links: { id: string; mode: 'source' | 'manual' | 'suggestion'; reason: string }[]
  suggestion?: Partial<Draft>
}
export type Data = {
  workspaceId: string; revision: string; kinds: Record<string, string>
  objects: Source[]; devices: Device[]; issues: string[]
}

export function newDraft(initial?: Partial<Draft>): Draft {
  return {
    code: initial?.code ?? '', name: initial?.name ?? '', category: initial?.category ?? '',
    brand: initial?.brand ?? '', model: initial?.model ?? '', location: initial?.location ?? '',
    protocol: initial?.protocol ?? '', network: initial?.network ?? '', address: initial?.address ?? '',
    notes: initial?.notes ?? '',
    parameters: (initial?.parameters ?? []).map(p => ({ ...p })),
    bindings: (initial?.bindings ?? []).map(({ id, stamp, role }) => ({ id, stamp, role })),
  }
}

export function registryApi(workspaceId: string) {
  const path = workspacePath('/plc/device-registry', workspaceId)
  return {
    async read(signal?: AbortSignal) {
      const data = await hmiFetch<Data>(path, 'GET', undefined, signal)
      if (data.workspaceId !== workspaceId) throw new Error('项目已变化，请重新选择设备台账。')
      return data
    },
    save: (revision: string, id: string, draft: Draft) =>
      hmiFetch<{ id: string }>(path, 'POST', { action: 'save', revision, id, device: newDraft(draft) }),
    remove: (revision: string, id: string) =>
      hmiFetch<{ id: string }>(path, 'POST', { action: 'remove', revision, id }),
  }
}
