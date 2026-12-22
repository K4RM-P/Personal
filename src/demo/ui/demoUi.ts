/** Messages, receipts and card prompts that the demo shows in place of real hardware. */
export interface TerminalPrompt {
  key: string
  kind: 'charge' | 'refund'
  amountCents: number
}
export interface DemoUiState {
  toasts: { id: number; text: string }[]
  document: { title: string; html: string } | null
  terminal: TerminalPrompt | null
}

let state: DemoUiState = { toasts: [], document: null, terminal: null }
let nextToast = 1
let answer: ((approved: boolean) => void) | null = null
const listeners = new Set<() => void>()

function set(patch: Partial<DemoUiState>): void {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

export const demoUi = {
  get: (): DemoUiState => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },

  toast(text: string): void {
    const id = nextToast++
    set({ toasts: [...state.toasts.filter((t) => t.text !== text), { id, text }].slice(-3) })
    setTimeout(() => demoUi.dismissToast(id), 6000)
  },
  dismissToast(id: number): void {
    if (state.toasts.some((t) => t.id === id))
      set({ toasts: state.toasts.filter((t) => t.id !== id) })
  },

  showDocument(title: string, html: string): void {
    set({ document: { title, html } })
  },
  closeDocument(): void {
    set({ document: null })
  },

  askTerminal(prompt: TerminalPrompt, onAnswer: (approved: boolean) => void): void {
    answer = onAnswer
    set({ terminal: prompt })
  },
  answerTerminal(approved: boolean): void {
    const reply = answer
    answer = null
    set({ terminal: null })
    reply?.(approved)
  },
  cancelTerminal(key: string): void {
    if (state.terminal?.key !== key) return
    answer = null
    set({ terminal: null })
  }
}
