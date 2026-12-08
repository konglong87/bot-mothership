// Minimal typing for the parts of jsdom the stand-in spec runner uses (no @types/jsdom needed).
declare module 'jsdom' {
  interface DomElement {
    value: string
    textContent: string | null
    click(): void
    dispatchEvent(event: unknown): boolean
  }
  interface DomWindow {
    document: { querySelector(selector: string): DomElement | null; querySelectorAll(selector: string): ArrayLike<DomElement> & Iterable<DomElement> }
    Event: new (type: string, init?: { bubbles?: boolean }) => unknown
    close(): void
    [key: string]: unknown
  }
  export class JSDOM {
    window: DomWindow
    static fromURL(url: string, options?: { runScripts?: string; resources?: string; pretendToBeVisual?: boolean; beforeParse?: (window: DomWindow) => void }): Promise<JSDOM>
  }
}
