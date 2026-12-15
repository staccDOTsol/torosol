export type HowStep = Readonly<{
  bubble: string
  isCta?: boolean
} & ({anchor: string, target?: never} | {target: () => Element | null | undefined, anchor?: never})>

export interface HowOptions {
  steps: readonly HowStep[]
  root?: Document | Element | ShadowRoot
  /** A literal public route. Omit to disable copying. Never pass location.href. */
  sharePath?: string
  /** Omit for query-only links. Use both for a path-mode host. */
  pathBase?: string
  exitPath?: string
  /** Milliseconds. Default 2200, minimum 1000. */
  interval?: number
  syncUrl?: boolean
  onStep?: (step: number) => void
  onClose?: () => void
  onUnavailable?: () => void
}
export interface HowHandle {
  open(step?: number): boolean
  close(): void
  refresh(): void
}
export interface HowController extends HowHandle {
  destroy(): void
}
export function createHowTour(options: HowOptions & {trigger: HTMLElement}): HowController
export function parseHow(url: URL | string, pathBase?: string): {open:boolean,step:number,pathMode:boolean}
export function buildHowLink(sharePath?: string, step?: number, pathMode?: boolean): string | null
