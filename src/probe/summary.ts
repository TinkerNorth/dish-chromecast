import type { SectionOutcome } from '../domain/report';

export const SUMMARY_LENGTH = 220;

/**
 * Describe a section's outcome in one line for the TV screen, truncating by
 * Unicode code points so UTF-16 surrogate pairs are never split.
 * @param outcome - The section outcome.
 * @param maxLength - Longest line in Unicode code points before it is cut.
 * @returns Compact JSON without quotes, or the error.
 */
export function summarizeOutcome(
    outcome: SectionOutcome,
    maxLength: number = SUMMARY_LENGTH
): string {
    if (maxLength <= 0) {
        return '';
    }

    const text = outcome.ok
        ? JSON.stringify(outcome.value).replace(/"/gu, '')
        : `error: ${outcome.error}`;

    if (text.length <= maxLength) {
        return text;
    }

    const characters = Array.from(text);

    if (characters.length <= maxLength) {
        return text;
    }

    return `${characters.slice(0, maxLength - 1).join('')}…`;
}
