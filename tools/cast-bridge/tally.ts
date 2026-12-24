import { TALLY_LINE_EVERY_MS } from './limits.ts';

/** The kinds of event a peer can cause as often as it likes. */
export type TallyKind =
    | 'authentication'
    | 'badAuthentication'
    | 'badRequest'
    | 'failedHandshake'
    | 'longId'
    | 'longMessage'
    | 'malformedMessage'
    | 'noConnect'
    | 'noSuchApp'
    | 'refusedConnect'
    | 'refusedConnection'
    | 'refusedLaunch'
    | 'unknownNamespace'
    | 'unknownPageMessage';

/** Counts an event, and logs it unless one of its kind was just logged. */
export type CountEvent = (kind: TallyKind, text: string) => void;

export interface Tally {
    readonly count: CountEvent;
    /** How often each kind has happened. */
    readonly counts: () => Readonly<Record<string, number>>;
}

/**
 * Count what peers cause, with at most one log line per kind each
 * TALLY_LINE_EVERY_MS, so that a flood cannot fill the log.
 * @param log - Writes a line.
 * @param now - Reads a clock, in milliseconds.
 * @returns The tally.
 */
export function createTally(
    log: (text: string) => void,
    now: () => number = (): number => performance.now()
): Tally {
    const kinds = new Map<
        TallyKind,
        { loggedAt: number; total: number; unlogged: number }
    >();

    return {
        count: (kind, text): void => {
            const seen = kinds.get(kind) ?? {
                loggedAt: -Infinity,
                total: 0,
                unlogged: 0
            };

            kinds.set(kind, seen);
            seen.total += 1;

            if (now() - seen.loggedAt < TALLY_LINE_EVERY_MS) {
                seen.unlogged += 1;

                return;
            }

            log(
                seen.unlogged === 0
                    ? text
                    : `${text} (and ${seen.unlogged} more like it before)`
            );
            seen.loggedAt = now();
            seen.unlogged = 0;
        },
        counts: () =>
            Object.fromEntries(
                [...kinds].map(([kind, { total }]) => [kind, total])
            )
    };
}
