/**
 * Decentraland's own live stream (LIV-245): what a scene's owners and admins stream to with the key from Decentraland's
 * admin tools. It goes through Decentraland's LiveKit servers, a couple of seconds behind instead of HLS's 10–30, and
 * plays in Decentraland only. A screen picks it with this source.
 */
export const DCL_STREAM_SRC = 'livekit-video://current-stream'

/** Whether a screen's live source is Decentraland's own stream. */
export function isDclStream(src: unknown): boolean {
  return typeof src === 'string' && src.trim() === DCL_STREAM_SRC
}

/** The id the HUDs and dashboard choose it by, alongside Virvi streams' ids. */
export const DCL_STREAM_CHOICE = 'decentraland-stream'
