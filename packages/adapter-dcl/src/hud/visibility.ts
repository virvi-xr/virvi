/**
 * Whether the HUD panel is open. The launcher button, the setup panel's close and the Creator Hub item's
 * toggleHud action all set it; the HUD renders the panel only while it's true. Kept outside DclHUDRenderer so code
 * without the Decentraland runtime (tests, the smart item) can use it.
 */
let visible = true

/** Shows or hides the HUD panel, as the launcher button does (the launcher itself stays). */
export function setHudVisible(v: boolean): void {
  visible = v
}

/** Whether the HUD panel is showing. */
export function isHudVisible(): boolean {
  return visible
}
