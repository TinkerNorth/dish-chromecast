/**
 * Compare two nullable byte arrays for exact byte-for-byte equality.
 * @param left - First byte array or null.
 * @param right - Second byte array or null.
 * @returns True when both are null or have identical lengths and bytes.
 */
export function bytesEqual(
    left: Uint8Array | null,
    right: Uint8Array | null
): boolean {
    if (left === right) {
        return true;
    }

    if (left === null || right === null) {
        return false;
    }

    if (left.byteLength !== right.byteLength) {
        return false;
    }

    for (let idx = 0; idx < left.byteLength; idx += 1) {
        if (left[idx] !== right[idx]) {
            return false;
        }
    }

    return true;
}

/**
 * Convert an ArrayBuffer or Uint8Array into a Uint8Array view without copying.
 * @param input - Binary buffer or view.
 * @returns Uint8Array view over the input bytes.
 */
export function asByteView(input: ArrayBuffer | Uint8Array): Uint8Array {
    return input instanceof Uint8Array ? input : new Uint8Array(input);
}

/**
 * Copy a byte slice into an independent Uint8Array backed by a fresh ArrayBuffer.
 * @param slice - Source byte slice.
 * @returns Independent Uint8Array copy.
 */
export function copyBytes(slice: Uint8Array): Uint8Array {
    const copy = new Uint8Array(slice.byteLength);

    copy.set(slice);

    return copy;
}
