export {}

declare global {
  interface Window {
    hmiDesktop: {
      pickWorkspace(): Promise<string | null>
      supportCall(projectId: string, command: string, args?: Record<string, unknown>): Promise<unknown>
      getMcpConfig(): Promise<{ command: string; args: string[] }>
      pathFor(file: File): string | Promise<string>
      onPrepareClose(listener: () => void): () => void
      finishClose(ready: boolean): void
      /** Present only where the app draws its own title bar (Tauri). Resolves to the maximized state. */
      windowControl?(action: 'minimize' | 'toggle-maximize' | 'close' | 'drag' | 'state' | 'enter-fullscreen' | 'exit-fullscreen'): Promise<boolean>
    }
  }
}
