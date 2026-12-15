import type { PluginHost } from './plugins/types'

declare global {
  interface Window {
    LNPluginHost?: PluginHost
    LNWindowControls: {
      syncDesktopLayout(): void
      observeViewport(element: Element, sync: () => void): () => void
    }
    LNMarkdown: { render(content: string): string; escapeHTML(content: string): string }
    LNDiagrams: { render(element: Element): void }
    LNI18N: {
      readonly lang: string
      readonly theme: string
      tr(text: string): string
      apply(root: Document | Element): void
      applyPrefs(prefs: Record<string, string>): void
      aboutHTML(system: object): string
      setLang(value: string): void
      setTheme(value: string): void
      setFontSize(value: string): void
    }
    runtime?: {
      EventsOn(name: string, callback: (data: unknown) => void): () => void
      EventsEmit(name: string, ...args: unknown[]): void
      WindowToggleMaximise(): void
    }
  }
}
