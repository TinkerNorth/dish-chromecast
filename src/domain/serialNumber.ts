/**
 * Measure how far one frame id is from another. Ids are u32 counters that wrap
 * from 2^32 - 1 to 0, so the difference is taken modulo 2^32 and read as a
 * signed number: positive when `to` comes after `from`.
 * @param from - Frame id to measure from.
 * @param to - Frame id to measure to.
 * @returns Signed distance.
 */
export function serialDistance(from: number, to: number): number {
    return (to - from) | 0;
}
