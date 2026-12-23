/// <reference types="vite/client" />
interface Window {
  cogine?: {
    platform: string
    language?(
      preference?: import('../src/protocol/language.ts').LanguagePreference,
    ): Promise<import('../src/protocol/language.ts').LanguageState>
    selectWindow?(): Promise<{ id: string; label: string } | undefined>
    operateWindow?(
      id: string,
      request: import('../src/protocol/window.ts').WindowRequest,
    ): Promise<import('../src/protocol/window.ts').WindowResult>
    releaseWindow?(id: string): void
    launcher?(): Promise<import('../src/protocol/desktop.ts').DesktopLaunch | undefined>
    folder(): Promise<string | undefined>
    reveal(id: string): Promise<boolean>
    openWeb(): Promise<void>
    notify(title: string, body: string, taskId: string): void
    onOpenTask(fn: (id: string) => void): () => void
    onNewTask(fn: () => void): () => void
  }
}
