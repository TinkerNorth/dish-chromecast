import { describe, expect, test } from 'vitest';
import {
    buildReportUrl,
    isPrivateIpv4,
    parseDeviceLabel,
    parseReportTarget
} from '../reportTarget';

describe('parseDeviceLabel', () => {
    test('keeps a short label of letters, digits, dash and underscore', () => {
        expect(parseDeviceLabel('office-tv_2')).toBe('office-tv_2');
    });

    test.each([null, '', 'living room', 'x'.repeat(33), '<b>'])(
        'files %s as unnamed',
        (raw) => {
            expect(parseDeviceLabel(raw)).toBe('unnamed');
        }
    );
});

describe('isPrivateIpv4', () => {
    test.each([
        '10.0.0.1',
        '127.0.0.1',
        '172.16.0.1',
        '172.31.255.255',
        '192.168.1.20'
    ])('accepts %s', (host) => {
        expect(isPrivateIpv4(host)).toBe(true);
    });

    test.each([
        '8.8.8.8',
        '172.15.0.1',
        '172.32.0.1',
        '192.169.0.1',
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

    test('accepts plain HTTP to a private address on the report path', () => {
        expect(parseReportTarget('http://192.168.1.20:8765/result')).toEqual({
            host: '192.168.1.20:8765',
            ok: true,
            url: 'http://192.168.1.20:8765/result'
        });
        expect(parseReportTarget('http://10.1.2.3/result')).toEqual({
            host: '10.1.2.3',
            ok: true,
            url: 'http://10.1.2.3/result'
        });
    });

    test.each([
        ['not a url', 'it is not a URL'],
        ['https://192.168.1.2/result', 'it must use http'],
        ['javascript:alert(1)', 'it must use http'],
        ['http://user@192.168.1.2/result', 'it must not carry credentials'],
        ['http://:secret@192.168.1.2/result', 'it must not carry credentials'],
        ['http://8.8.8.8/result', 'it must be a private IPv4 address'],
        ['http://example.com/result', 'it must be a private IPv4 address'],
        ['http://192.168.1.2/other', 'its path must be exactly /result'],
        ['http://192.168.1.2/result?x=1', 'its path must be exactly /result'],
        ['http://192.168.1.2/result#x', 'its path must be exactly /result']
    ])('refuses %s', (raw, reason) => {
        expect(parseReportTarget(raw)).toEqual({ ok: false, reason });
    });
});

describe('buildReportUrl', () => {
    test('adds the device, format and data parameters', () => {
        expect(
            buildReportUrl('http://10.0.0.2:8765/result', 'office-tv', {
                data: 'eJzLSM3JyQcABiwCFQ',
                format: 'zlib'
            })
        ).toBe(
            'http://10.0.0.2:8765/result?d=eJzLSM3JyQcABiwCFQ&device=office-tv&f=zlib'
        );
    });
});
