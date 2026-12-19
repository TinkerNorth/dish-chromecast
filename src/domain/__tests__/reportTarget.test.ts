import { describe, expect, test } from 'vitest';
import {
    buildReportUrl,
    isPrivateIpv4,
    parseDeviceLabel,
    parseReportTarget,
    REPORT_PATH
} from '../reportTarget';

const CANONICAL_REASON = `it must be a canonical http://<private-ipv4>[:port]${REPORT_PATH} URL`;

describe('parseDeviceLabel', () => {
    test.each(['a', 'cast-device_2', 'x'.repeat(32)])(
        'keeps valid label %s',
        (label) => {
            expect(parseDeviceLabel(label)).toBe(label);
        }
    );

    test.each([null, '', 'bad name', 'x'.repeat(33), '<b>'])(
        'files %s as unnamed',
        (raw) => {
            expect(parseDeviceLabel(raw)).toBe('unnamed');
        }
    );
});

describe('isPrivateIpv4', () => {
    test.each([
        '10.0.0.0',
        '10.0.0.1',
        '10.255.255.255',
        '127.0.0.0',
        '127.0.0.1',
        '127.255.255.255',
        '172.16.0.0',
        '172.16.0.1',
        '172.31.255.255',
        '192.168.0.0',
        '192.168.1.20',
        '192.168.255.255'
    ])('accepts %s', (host) => {
        expect(isPrivateIpv4(host)).toBe(true);
    });

    test.each([
        '0.0.0.0',
        '8.8.8.8',
        '9.255.255.255',
        '11.0.0.0',
        '100.64.0.1',
        '126.255.255.255',
        '128.0.0.0',
        '169.254.169.254',
        '172.15.255.255',
        '172.32.0.0',
        '192.167.255.255',
        '192.169.0.0',
        '10.0.0',
        '10.0.0.1.2',
        '10.0.0.01',
        '10.0.0.256',
        'example.com',
        '[::1]'
    ])('refuses %s', (host) => {
        expect(isPrivateIpv4(host)).toBe(false);
    });
});

describe('parseReportTarget', () => {
    test('returns null when no address was given', () => {
        expect(parseReportTarget(null)).toBeNull();
        expect(parseReportTarget('')).toBeNull();
    });

    test('accepts canonical plain HTTP private IPv4 targets and freezes them', () => {
        const withPort = parseReportTarget('http://192.168.1.20:8765/result');
        const withoutPort = parseReportTarget('http://10.1.2.3/result');
        const loopback = parseReportTarget('http://127.0.0.1:65535/result');

        expect(withPort).toEqual({
            host: '192.168.1.20:8765',
            ok: true,
            url: 'http://192.168.1.20:8765/result'
        });
        expect(withoutPort).toEqual({
            host: '10.1.2.3',
            ok: true,
            url: 'http://10.1.2.3/result'
        });
        expect(loopback).toEqual({
            host: '127.0.0.1:65535',
            ok: true,
            url: 'http://127.0.0.1:65535/result'
        });
        expect(Object.isFrozen(withPort)).toBe(true);
        expect(Object.isFrozen(withoutPort)).toBe(true);
        expect(Object.isFrozen(loopback)).toBe(true);
    });

    test.each([
        ['not a url', 'it is not a URL'],
        ['http://192.168.1.1:65536/result', 'it is not a URL'],
        ['https://192.168.1.2/result', 'it must use http'],
        ['javascript:alert(1)', 'it must use http'],
        ['http://user@192.168.1.2/result', 'it must not carry credentials'],
        ['http://:secret@192.168.1.2/result', 'it must not carry credentials'],
        ['http://@192.168.1.1/result', 'it must not carry credentials'],
        ['http://:@192.168.1.1/result', 'it must not carry credentials'],
        [
            'http://192.168.1.20@evil.com/result',
            'it must not carry credentials'
        ],
        ['http://8.8.8.8/result', 'it must be a private IPv4 address'],
        ['http://0.0.0.0/result', 'it must be a private IPv4 address'],
        ['http://169.254.169.254/result', 'it must be a private IPv4 address'],
        ['http://100.64.0.1/result', 'it must be a private IPv4 address'],
        ['http://example.com/result', 'it must be a private IPv4 address'],
        [
            'http://[::ffff:127.0.0.1]/result',
            'it must be a private IPv4 address'
        ],
        ['http://192.168.1.2/other', 'its path must be exactly /result'],
        [
            'http://192.168.1.2/result?x=1',
            'it must not carry a query or fragment'
        ],
        ['http://192.168.1.1/result?', 'it must not carry a query or fragment'],
        [
            'http://192.168.1.2/result#x',
            'it must not carry a query or fragment'
        ],
        ['http://192.168.1.1/result#', 'it must not carry a query or fragment'],
        ['http://192.168.1.1:0/result', CANONICAL_REASON],
        ['http://192.168.1.1:080/result', CANONICAL_REASON],
        ['http://192.168.001.020/result', CANONICAL_REASON],
        ['http://10.0.0.01/result', CANONICAL_REASON],
        ['http://0x7f000001/result', CANONICAL_REASON],
        ['http://2130706433/result', CANONICAL_REASON],
        ['http://127.1/result', CANONICAL_REASON],
        ['http://192.168.1.1./result', CANONICAL_REASON],
        ['http://192.168.1.1/a/../result', CANONICAL_REASON],
        ['http://192.168.1.1\\result', CANONICAL_REASON],
        ['HTTP://192.168.1.1/result', CANONICAL_REASON],
        [' http://192.168.1.1/result', CANONICAL_REASON]
    ])('refuses %s with %s', (raw, reason) => {
        const result = parseReportTarget(raw);

        expect(result).toEqual({ ok: false, reason });
        expect(Object.isFrozen(result)).toBe(true);
    });
});

describe('buildReportUrl', () => {
    test('emits device, f and d parameters in exact order', () => {
        const target = parseReportTarget('http://10.0.0.2:8765/result');

        expect(target?.ok).toBe(true);

        if (target?.ok !== true) {
            throw new Error('expected accepted report target');
        }

        expect(
            buildReportUrl(target, 'cast-device', {
                data: 'eJzLSM3JyQcABiwCFQ',
                format: 'zlib'
            })
        ).toBe(
            'http://10.0.0.2:8765/result?device=cast-device&f=zlib&d=eJzLSM3JyQcABiwCFQ'
        );
    });
});
