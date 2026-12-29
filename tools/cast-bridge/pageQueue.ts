import {
    MAX_PAGE_WAITING_BYTES,
    MAX_PAGE_WAITING_BYTES_IN_ALL
} from './limits.ts';

/** The connection a message came from, or null for what the page must hear. */
export type Payer = string | null;

/** Underlying WebSocket transport reporting socket backpressure and buffered bytes. */
export interface PageSink {
    readonly bufferedBytes: () => number;
    readonly needsDrain: () => boolean;
    readonly onDrain: (listener: () => void) => void;
    readonly send: (text: string) => void;
}

interface Waiting {
    readonly byteLength: number;
    readonly isSenderList: boolean;
    readonly payer: Payer;
    readonly text: string;
}

/** What waits of one connection. */
interface Share {
    readonly bytes: number;
    readonly isGone: boolean;
}

const NO_SHARE: Share = { bytes: 0, isGone: false };

/** What waits for a page, in order, and which connection each of it is from. */
export interface PageQueue {
    /**
     * Add a UTF-8 message, and write what the page takes. When senders have too
     * much waiting then, everything of the connections with the most of it is
     * thrown away: those that are gone first.
     */
    readonly add: (text: string, payer: Payer) => readonly string[];
    /** Add the list of senders that are left, in place of an older one. */
    readonly addSenderList: (text: string) => void;
    /** Bytes that wait, those in the socket included. */
    readonly bytes: () => number;
    /** Write everything at once, for a page that is about to go. */
    readonly flush: () => void;
    /** Remember that a connection is gone. */
    readonly markGone: (connectionId: string) => void;
}

/**
 * Queue what a page is sent. A socket forgets whose bytes it holds, so it is
 * given a message only while it takes them.
 * @param sink - The page's WebSocket sink.
 * @returns The queue.
 */
export function createPageQueue(sink: PageSink): PageQueue {
    const shares = new Map<string, Share>();
    let waiting: Waiting[] = [];
    let bytes = 0;
    let paidBytes = 0;

    const account = ({ byteLength, payer }: Waiting, sign: -1 | 1): void => {
        const change = sign * byteLength;

        bytes += change;

        if (payer !== null) {
            paidBytes += change;

            const before = shares.get(payer) ?? NO_SHARE;
            const left = before.bytes + change;

            if (left === 0) {
                shares.delete(payer);
            } else {
                shares.set(payer, { ...before, bytes: left });
            }
        }
    };
    const writeWhile = (mayWrite: () => boolean): void => {
        let written = 0;

        for (const entry of waiting) {
            if (!mayWrite()) {
                break;
            }

            sink.send(entry.text);
            account(entry, -1);
            written += 1;
        }

        waiting.splice(0, written);
    };
    const write = (): void => {
        writeWhile(() => !sink.needsDrain());
    };
    const remove = (isRemoved: (entry: Waiting) => boolean): void => {
        waiting = waiting.filter((entry) => {
            if (isRemoved(entry)) {
                account(entry, -1);

                return false;
            }

            return true;
        });
    };
    const push = (entry: Waiting): void => {
        waiting.push(entry);
        account(entry, 1);
        write();
    };
    const findHeaviest = (): string | undefined => {
        // One that is gone outweighs every one that is there.
        let bestId: string | undefined;
        let bestWeight = -1;

        for (const [id, { bytes: own, isGone }] of shares) {
            const weight = isGone ? MAX_PAGE_WAITING_BYTES_IN_ALL + own : own;

            if (weight > bestWeight) {
                bestWeight = weight;
                bestId = id;
            }
        }

        return bestId;
    };

    sink.onDrain(write);

    return {
        add: (text, payer): readonly string[] => {
            const removed: string[] = [];

            push({
                byteLength: Buffer.byteLength(text),
                isSenderList: false,
                payer,
                text
            });

            let excess = paidBytes - MAX_PAGE_WAITING_BYTES;

            while (excess > 0) {
                const heaviest = String(findHeaviest());

                remove((entry) => entry.payer === heaviest);
                removed.push(heaviest);
                excess = paidBytes - MAX_PAGE_WAITING_BYTES;
            }

            return removed;
        },
        addSenderList: (text): void => {
            remove((entry) => entry.isSenderList);
            push({
                byteLength: Buffer.byteLength(text),
                isSenderList: true,
                payer: null,
                text
            });
        },
        bytes: () => bytes + sink.bufferedBytes(),
        flush: (): void => {
            writeWhile(() => true);
        },
        markGone: (connectionId): void => {
            const share = shares.get(connectionId);

            if (share !== undefined) {
                shares.set(connectionId, { ...share, isGone: true });
            }
        }
    };
}
