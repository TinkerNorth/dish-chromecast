import type { SectionOutcome } from '../domain/report';

export const SUMMARY_LENGTH = 220;

/**
 * Describe a section's outcome in one line for the TV screen.
 * @param outcome - The section outcome.
 * @param maxLength - Longest line before it is cut.
 * @returns Compact JSON without quotes, or the error.
 */
export function summarizeOutcome(
    outcome: SectionOutcome,
    maxLength: number = SUMMARY_LENGTH
): string {
    const text = outcome.ok
        ? JSON.stringify(outcome.value).replace(/"/gu, '')
        : `error: ${outcome.error}`;

    return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}
