/**
 * Tab lists and radio groups the WAI-ARIA way (LIV-42): one stop in the Tab order (the chosen option, or the first when
 * none is), and the arrow keys, Home and End move to another option and choose it. Put `onKeyDown={rovingKeys}` on the
 * group and `tabIndex={rovingTabIndex(chosen, index, anyChosen)}` on each option; choosing reuses the option's own click.
 */
import type { KeyboardEvent } from 'react'

const NEXT = new Set(['ArrowRight', 'ArrowDown'])
const PREV = new Set(['ArrowLeft', 'ArrowUp'])

/** Which option a key moves to from `at` among `n` (wrapping), or null for a key that doesn't move. */
export function rovingTarget(key: string, at: number, n: number): number | null {
  if (n === 0) return null
  if (key === 'Home') return 0
  if (key === 'End') return n - 1
  if (NEXT.has(key)) return (Math.max(at, -1) + 1) % n
  if (PREV.has(key)) return at <= 0 ? n - 1 : at - 1
  return null
}

export function rovingKeys(e: KeyboardEvent<HTMLElement>): void {
  const options = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"],[role="radio"]')].filter((o) => !(o as HTMLButtonElement).disabled)
  const at = options.indexOf(document.activeElement as HTMLElement)
  if (at < 0) return // the key came from something else inside the group
  const to = rovingTarget(e.key, at, options.length)
  if (to === null) return
  e.preventDefault()
  options[to].focus()
  options[to].click()
}

export const rovingTabIndex = (chosen: boolean, index: number, anyChosen: boolean): 0 | -1 => (chosen || (!anyChosen && index === 0) ? 0 : -1)
