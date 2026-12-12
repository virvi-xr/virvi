/**
 * Custom rendering (LIV-158, LIV-350): an item handed to the scene's own code to draw. React-free so it tests in Node.
 * Mirrors DRAWN_TYPES in packages/core/src/CustomRendering.ts: only these four kinds can be handed over.
 */
export const CUSTOM_RENDER_TYPES = ['image', 'video', 'model', 'sound'] as const

export const CUSTOM_ID_MAX = 128

/** Whether scene code can draw this kind of item itself. */
export function supportsCustomRendering(type: string): boolean {
  return (CUSTOM_RENDER_TYPES as readonly string[]).includes(type)
}

/** A typed custom ID as it is saved: trimmed, cut to the longest the server takes, and null when empty. */
export function cleanCustomId(value: string): string | null {
  const id = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, CUSTOM_ID_MAX)
  return id || null
}

/** Whether Virvi has stopped drawing one placed copy: its own switch, or its item's. */
export function isCustomRendered(copy: { customRendering?: boolean | null }, item: { customRendering?: boolean | null }): boolean {
  return item.customRendering === true || copy.customRendering === true
}
