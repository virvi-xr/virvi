/** The "Finish setup" card on a scene page: a scene with no Decentraland destination still needs its location linked. */

/** The one line of scene code to copy: `createVirvi()` takes no scene id (the link is made on Sync & Worlds). */
export const FINISH_SETUP_SNIPPET = "import { createVirvi } from '@virvixr/dcl'\n\nawait createVirvi()"

/** True when the scene has no Decentraland destination or self-deployed location link yet and isn't evidently for another platform (a Hyperfy world, Second Life; an AR space doesn't count). */
export const needsFinishSetup = (
  destinations: unknown[],
  otherPlatforms: unknown[] = [],
  linkedLocations: unknown[] = [],
): boolean =>
  destinations.length === 0 && linkedLocations.length === 0 && otherPlatforms.length === 0
