import { generateKeyPairSync, verify } from 'node:crypto';
import { beforeAll, describe, expect, test } from 'vitest';
import {
    answerChallenge,
    AUTH_ERROR,
    parseChallenge,
    type DeviceCredentials
} from '../deviceAuth.ts';
import { bytesField, readFields, varintField } from '../protobuf.ts';

let credentials: DeviceCredentials;
const TLS_CERT = Uint8Array.of(0x30, 0x82, 0x01, 0x22, 0x04, 0x05);

beforeAll(() => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
        modulusLength: 2048
    });

    credentials = {
        certificate: Uint8Array.from(
            publicKey.export({ format: 'der', type: 'spki' })
        ),
        intermediate: Uint8Array.of(0xaa, 0xbb, 0xcc),
        key: privateKey
    };
});

describe('device authentication codec', () => {
    test('parses defaults (SHA-1, PKCS1, null nonce) and explicit SHA-256 with nonce', () => {
        const emptyChallenge = bytesField(1, new Uint8Array());

        expect(parseChallenge(emptyChallenge)).toEqual({
            hash: 'sha1',
            nonce: null
        });

        const nonce = Uint8Array.of(1, 2, 3, 4, 5, 6);
        const explicit = bytesField(
            1,
            Buffer.concat([
                varintField(1, 0),
                bytesField(2, nonce),
                varintField(3, 1)
            ])
        );

        expect(parseChallenge(explicit)).toEqual({
            hash: 'sha256',
            nonce
        });
    });

    test('rejects malformed envelopes, responses, errors and unsupported algorithms', () => {
        expect(parseChallenge(new Uint8Array())).toBe('malformed');
        expect(parseChallenge(Uint8Array.of(0x00, 0x00))).toBe('malformed');
        expect(parseChallenge(bytesField(1, Uint8Array.of(0x00)))).toBe(
            'malformed'
        );
        expect(
            parseChallenge(
                Buffer.concat([
                    bytesField(1, new Uint8Array()),
                    bytesField(2, new Uint8Array())
                ])
            )
        ).toBe('malformed');
        expect(
            parseChallenge(
                Buffer.concat([
                    bytesField(1, new Uint8Array()),
                    bytesField(3, new Uint8Array())
                ])
            )
        ).toBe('malformed');
        expect(parseChallenge(bytesField(1, varintField(1, 2)))).toBe(
            'unsupported'
        );
        expect(parseChallenge(bytesField(1, varintField(3, 2)))).toBe(
            'unsupported'
        );
    });

    test('encodes AUTH_ERROR values with the exact error_type field numbers', () => {
        const malformedInner = readFields(AUTH_ERROR.malformed)?.byteFields.get(
            3
        );
        const unsupportedInner = readFields(
            AUTH_ERROR.unsupported
        )?.byteFields.get(3);

        expect(
            malformedInner === undefined
                ? null
                : readFields(malformedInner)?.varints.get(1)
        ).toBe(0);
        expect(
            unsupportedInner === undefined
                ? null
                : readFields(unsupportedInner)?.varints.get(1)
        ).toBe(2);
    });

    test.each([
        ['sha1', Uint8Array.of(9, 8, 7), 0],
        ['sha256', Uint8Array.of(10, 20, 30, 40), 1],
        ['sha1', null, 0]
    ] as const)(
        'signs nonce + TLS certificate for %s (nonce=%s)',
        (hash, nonce, hashId) => {
            const responseBytes = answerChallenge(
                { hash, nonce },
                credentials,
                TLS_CERT
            );
            const outer = readFields(responseBytes);
            const innerBytes = outer?.byteFields.get(2);
            const inner =
                innerBytes === undefined ? null : readFields(innerBytes);

            expect(inner).not.toBeNull();

            const signature = inner?.byteFields.get(1);

            expect(signature).toBeDefined();
            expect(Uint8Array.from(inner?.byteFields.get(2) ?? [])).toEqual(
                credentials.certificate
            );
            expect(Uint8Array.from(inner?.byteFields.get(3) ?? [])).toEqual(
                credentials.intermediate
            );
            expect(inner?.varints.get(4)).toBe(1);
            expect(inner?.varints.get(6)).toBe(hashId);

            const respNonce = inner?.byteFields.get(5);

            expect(
                respNonce === undefined ? undefined : Uint8Array.from(respNonce)
            ).toEqual(nonce ?? undefined);

            const signed = Buffer.concat([nonce ?? new Uint8Array(), TLS_CERT]);

            expect(
                verify(
                    hash,
                    signed,
                    {
                        format: 'der',
                        key: Buffer.from(credentials.certificate),
                        type: 'spki'
                    },
                    signature ?? new Uint8Array()
                )
            ).toBe(true);
        }
    );
});
