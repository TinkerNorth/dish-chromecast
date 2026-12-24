import { Script } from 'node:vm';
import { describe, expect, test } from 'vitest';
import { createPrng, objectPrototypeKeys } from '../../../src/test/prng.ts';
import { LINK_SCRIPT, parsePageMessage } from '../pageLink.ts';

const SEED = 0x70_61_67_65;

const VALID: readonly unknown[] = [
    { namespaces: ['urn:x-cast:a'], type: 'started' },
    { namespace: 'n', senderId: null, text: '{}', type: 'send' },
    { namespace: 'n', senderId: 'c1:sender-0', text: '{}', type: 'send' },
    { text: 'Ready', type: 'applicationState' },
    { type: 'stop' },
    { id: 3, media: { video: null }, type: 'media' }
];

describe('page link', () => {
    test.each(VALID)('takes %j as it is', (message) => {
        expect(parsePageMessage(JSON.stringify(message))).toEqual(message);
    });

    test.each([
        ['text that is not JSON', '{'],
        ['a list', '[]'],
        ['null', 'null'],
        ['an unknown type', '{"type":"hello"}'],
        ['namespaces that are not text', '{"type":"started","namespaces":[1]}'],
        ['no namespaces', '{"type":"started"}'],
        [
            'a sender id that is a number',
            '{"type":"send","senderId":1,"namespace":"n","text":""}'
        ],
        ['no namespace', '{"type":"send","senderId":null,"text":""}'],
        ['no text', '{"type":"send","senderId":null,"namespace":"n"}'],
        ['a state without text', '{"type":"applicationState"}'],
        ['media without an id', '{"type":"media","media":{}}'],
        ['media that is not an object', '{"type":"media","id":1,"media":1}']
    ])('refuses %s', (_case, text) => {
        expect(parsePageMessage(text)).toBeNull();
    });

    test('damaged and random messages never throw and never pollute a prototype', () => {
        const prng = createPrng(SEED);
        const before = objectPrototypeKeys();

        for (let index = 0; index < 3000; index += 1) {
            const base = prng.pick(VALID);
            const mutated =
                typeof base === 'object' && base !== null && prng.bool(0.7)
                    ? {
                          ...base,
                          [prng.pick([
                              'id',
                              'media',
                              'namespace',
                              'namespaces',
                              'senderId',
                              'text',
                              'type'
                          ])]: prng.jsonValue(2)
                      }
                    : prng.jsonValue(3);
            const parsed = parsePageMessage(
                JSON.stringify({ mutated }.mutated)
            );

            if (parsed !== null) {
                expect(
                    parsePageMessage(JSON.stringify(parsed)),
                    `seed ${prng.seed} iteration ${index}`
                ).toEqual(parsed);
            }
        }

        expect(objectPrototypeKeys()).toEqual(before);
    });

    test('the script is valid JavaScript that reads its address from the page and holds none', () => {
        expect(LINK_SCRIPT).toContain(
            'new WebSocket(window.__bridgeSocketUrl)'
        );
        expect(LINK_SCRIPT).not.toContain('ws:');
        expect(() => new Script(LINK_SCRIPT)).not.toThrow();
    });
});
