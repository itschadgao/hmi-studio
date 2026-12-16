declare module '*project-tools.js' {
  export interface MaterialCatalog {
    files: { path: string; category: string; content: string }[]
    errors: string[]
    stack_issues: string[]
    stacks: unknown[]
    upgraded?: { path: string; backup: string }[]
    updates?: { path: string; default_content: string }[]
  }

  export const MaterialLibrary: import('react').ComponentType<{
    data: MaterialCatalog; dark: boolean; accent: string; notify(value: string): void
  }>

  const tools: import('react').ComponentType<{
    data: import('./projectCatalog.ts').Catalog
    page: import('./projectCatalog.ts').ProjectPage
    groupPath?: string | undefined
    assignRegistered(path: string): Promise<void>
    workspaceName: string; counts: [number | null, number | null]
    path: string; workspaceId?: string | undefined; refreshKey: number; dark: boolean; accent: string
    busy: boolean; setBusy(value: boolean): void; draft(value: boolean): void; reload(): Promise<void>
    publish(): void; navigate(page: import('./projectCatalog.ts').ProjectPage, path: string): void
  }>
  export default tools
}
