import { describe, expect, test } from 'vitest';
import { bytesField, readFields, varintField } from '../protobuf.ts';

describe('protobuf wire codec', () => {
    test('roundtrips single-byte, multi-byte and MAX_SAFE_INTEGER varints', () => {
        const samples: readonly (readonly [number, number])[] = [
            [1, 0],
            [2, 127],
            [3, 128],
            [4, 16_383],
            [5, 16_384],
            [16, 0xffff_ffff],
            [500, Number.MAX_SAFE_INTEGER]
        ];
        const encoded = Buffer.concat(
            samples.map(([field, value]) => varintField(field, value))
        );
        const decoded = readFields(encoded);

        expect(decoded).not.toBeNull();

        for (const [field, value] of samples) {
            expect(decoded?.varints.get(field)).toBe(value);
        }
    });

    test('roundtrips UTF-8 string and binary byte fields including empty values', () => {
        const payload = Uint8Array.of(0, 127, 128, 255);
        const encoded = Buffer.concat([
            bytesField(1, ''),
            bytesField(2, 'héllo-cast'),
            bytesField(3, payload)
        ]);
        const decoded = readFields(encoded);

        expect(Uint8Array.from(decoded?.byteFields.get(1) ?? [])).toEqual(
            new Uint8Array()
        );
        expect(
            Buffer.from(
                decoded?.byteFields.get(2) ?? new Uint8Array()
            ).toString('utf8')
        ).toBe('héllo-cast');
        expect(Uint8Array.from(decoded?.byteFields.get(3) ?? [])).toEqual(
            payload
        );
    });

    test('reads fixed64 and fixed32 spans and rejects truncated spans or invalid wire types', () => {
        const fixed64 = Buffer.from('090102030405060708', 'hex');
        const fixed32 = Buffer.from('150a0b0c0d', 'hex');
        const decoded = readFields(Buffer.concat([fixed64, fixed32]));

        expect(Uint8Array.from(decoded?.byteFields.get(1) ?? [])).toEqual(
            Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)
        );
        expect(Uint8Array.from(decoded?.byteFields.get(2) ?? [])).toEqual(
            Uint8Array.of(0x0a, 0x0b, 0x0c, 0x0d)
        );

        expect(readFields(Buffer.from('0901020304050607', 'hex'))).toBeNull();
        expect(readFields(Buffer.from('150a0b0c', 'hex'))).toBeNull();
        expect(readFields(Buffer.from('0b00', 'hex'))).toBeNull();
        expect(readFields(Buffer.from('0c00', 'hex'))).toBeNull();
        expect(readFields(Buffer.from('0e00', 'hex'))).toBeNull();
        expect(readFields(Buffer.from('0f00', 'hex'))).toBeNull();
        expect(readFields(Buffer.from('0700', 'hex'))).toBeNull();
        expect(readFields(Buffer.from('00', 'hex'))).toBeNull();
    });

    test('lets later fields overwrite earlier fields with the same number', () => {
        const decoded = readFields(
            Buffer.concat([
                varintField(2, 10),
                varintField(2, 99),
                bytesField(4, 'first'),
                bytesField(4, 'second')
            ])
        );

        expect(decoded?.varints.get(2)).toBe(99);
        expect(
            Buffer.from(
                decoded?.byteFields.get(4) ?? new Uint8Array()
            ).toString('utf8')
        ).toBe('second');
    });
});
