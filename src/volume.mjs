export const VOLUME_MIN = 0
export const VOLUME_MAX = 300
export const VOLUME_STEP = 10

/** @param {unknown} value */
export function clampVolume(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.max(VOLUME_MIN, Math.min(VOLUME_MAX, Math.round(value)))
}
