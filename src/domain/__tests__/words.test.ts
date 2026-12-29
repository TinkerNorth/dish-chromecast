import { describe, expect, test } from 'vitest';
import { STREAM_LANGUAGES, streamWordsFor } from '../streamWords';
import { chooseScreenWords, SCREEN_LANGUAGES } from '../words';

describe('the words on the TV', () => {
    test('come in the six languages of the product, each with all three lines on one line', () => {
        expect(SCREEN_LANGUAGES.map(({ lang }) => lang)).toEqual([
            'en',
            'bs',
            'de',
            'es',
            'fr',
            'pt-BR'
        ]);

        for (const words of SCREEN_LANGUAGES) {
            const {
                checkNetwork,
                controllerHint,
                lost,
                starting,
                unshown,
                yourPc
            } = words;
            const stream = streamWordsFor(words.lang);
            const { decoderUnsupported, notices, reconnecting, streamPaused } =
                stream;

            for (const line of [lost, starting, unshown]) {
                expect(line).toMatch(/^\S.{4,38}\S$/u);
                expect(line).not.toMatch(/[.!\u2014]$/u);
            }

            expect(yourPc).toMatch(/^\S.{2,16}\S$/u);
            expect(yourPc).not.toMatch(/[.!\u2014]/u);
            expect(checkNetwork).toContain('{s}');
            expect(checkNetwork).not.toContain('9880');
            expect(reconnecting).toMatch(/…$/u);

            for (const pill of [...Object.values(notices), reconnecting]) {
                expect(pill).toMatch(/^\S.{6,31}\S$/u);
                expect(
                    Array.from(pill).length,
                    `${words.lang}: ${pill}`
                ).toBeLessThanOrEqual(32);
                expect(pill).not.toMatch(/[.!\u2014]/u);
            }

            for (const extra of [
                checkNetwork,
                controllerHint,
                decoderUnsupported,
                streamPaused
            ]) {
                expect(extra).toMatch(/^\S.{6,54}\S$/u);
                expect(extra).not.toMatch(/[.!\u2014]/u);
                expect(extra).not.toContain('9880');
            }

            expect(starting).toMatch(/…$/u);
        }

        expect(streamWordsFor('en').notices['audio-phone']).toBe(
            'Private listening \u00b7 TV muted'
        );
        expect(streamWordsFor('en').reconnecting).toBe('Reconnecting…');
        expect(streamWordsFor('en').notices['viewer-joined']).toBe(
            'Viewer joined'
        );
        expect(streamWordsFor('en').notices['viewer-left']).toBe('Viewer left');
        expect(chooseScreenWords(['en']).checkNetwork).toBe(
            'Check Wi-Fi and Satellite on {s}'
        );

        expect(Object.isFrozen(SCREEN_LANGUAGES)).toBe(true);
        expect(Object.isFrozen(STREAM_LANGUAGES)).toBe(true);
        expect(
            SCREEN_LANGUAGES.every(
                (words) =>
                    Object.isFrozen(words) &&
                    Object.isFrozen(streamWordsFor(words.lang)) &&
                    Object.isFrozen(streamWordsFor(words.lang).notices)
            )
        ).toBe(true);
    });

    test('follow the first language of the browser the receiver speaks, whatever its region or case', () => {
        const chosen = (languages: readonly string[]): string =>
            chooseScreenWords(languages).lang;

        expect(chosen(['de-AT', 'en-US'])).toBe('de');
        expect(chosen(['it-IT', 'FR-ca', 'de'])).toBe('fr');
        expect(chosen(['bs-Latn-BA'])).toBe('bs');
        expect(chosen(['es-419'])).toBe('es');
        expect(chosen(['pt-PT'])).toBe('pt-BR');
        expect(chosen(['pt'])).toBe('pt-BR');
        expect(chosen(['en-GB', 'de'])).toBe('en');
    });

    test('are English when the browser names no language the receiver speaks', () => {
        expect(chooseScreenWords(['ja-JP', 'desktop']).lost).toBe(
            'Connection lost'
        );
        expect(chooseScreenWords([]).lang).toBe('en');
        expect(chooseScreenWords(['']).lang).toBe('en');
    });
});
