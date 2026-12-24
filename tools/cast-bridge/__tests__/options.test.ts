import { describe, expect, test } from 'vitest';
import { chooseInterfaces, parseOptions, USAGE } from '../options.ts';

const LOOPBACK = { address: '127.0.0.1', internal: true, name: 'lo0' };
const LAN = { address: '192.0.2.7', internal: false, name: 'en0' };
const OTHER = { address: '198.51.100.7', internal: false, name: 'utun4' };
const ALL = [LOOPBACK, LAN, OTHER];

describe('bridge options', () => {
    test('default to the Cast port, the status port, a visible Chrome and mDNS', () => {
        const options = parseOptions([], 'my-computer');

        expect(options.identity.id).toMatch(/^[0-9a-f]{32}$/u);
        expect(options).toEqual({
            browser: 'chrome',
            headless: false,
            help: false,
            identity: {
                id: options.identity.id,
                model: 'Chromecast',
                name: 'Cast bridge'
            },
            interfaces: [],
            mdns: true,
            port: 8009,
            statusPort: 8010
        });
    });

    test('take every flag', () => {
        expect(
            parseOptions(
                [
                    '--name',
                    'Test TV',
                    '--model=Chromecast Ultra',
                    '--id',
                    '0123456789ABCDEF0123456789ABCDEF',
                    '--port',
                    '18009',
                    '--status-port=0',
                    '--interface',
                    'lo0',
                    '--interface',
                    '192.0.2.7',
                    '--browser',
                    'chromium',
                    '--headless',
                    '--no-mdns',
                    '--help'
                ],
                'my-computer'
            )
        ).toEqual({
            browser: 'chromium',
            headless: true,
            help: true,
            identity: {
                id: '0123456789abcdef0123456789abcdef',
                model: 'Chromecast Ultra',
                name: 'Test TV'
            },
            interfaces: ['lo0', '192.0.2.7'],
            mdns: false,
            port: 18009,
            statusPort: 0
        });
    });

    test('keep the id of a name on one computer, and give another name or computer another', () => {
        const id = (name: string, host: string): string =>
            parseOptions(['--name', name], host).identity.id;

        expect(id('A', 'h')).toBe(id('A', 'h'));
        expect(id('A', 'h')).not.toBe(id('B', 'h'));
        expect(id('A', 'h')).not.toBe(id('A', 'i'));
    });

    test.each([
        [['--port', 'x'], '--port'],
        [['--port', '65536'], '--port'],
        [['--status-port', '-1'], '--status-port'],
        [['--id', 'abc'], '--id'],
        [['--name', ''], '--name'],
        [['--model', ''], '--model'],
        [['--browser', 'firefox'], '--browser'],
        [['--what'], '--what']
    ])('refuse %j', (argv, flag) => {
        expect(() => parseOptions(argv, 'h')).toThrow(flag);
    });

    test('are all in the help text', () => {
        for (const flag of [
            'name',
            'model',
            'id',
            'port',
            'status-port',
            'interface',
            'browser',
            'headless',
            'no-mdns',
            'help'
        ]) {
            expect(USAGE).toContain(`--${flag}`);
        }
    });
});

describe('interfaces', () => {
    test('are loopback and the primary one unless named', () => {
        expect(chooseInterfaces([], ALL, '192.0.2.7')).toEqual([LOOPBACK, LAN]);
        expect(chooseInterfaces([], ALL, null)).toEqual([LOOPBACK]);
        expect(chooseInterfaces([], ALL, '127.0.0.1')).toEqual([LOOPBACK]);
    });

    test('can be named by name or by address, each once', () => {
        expect(
            chooseInterfaces(['198.51.100.7', 'lo0', 'utun4'], ALL, null)
        ).toEqual([LOOPBACK, OTHER]);
    });

    test('must exist', () => {
        expect(() => chooseInterfaces(['en9'], ALL, null)).toThrow('en9');
        expect(() => chooseInterfaces([], [LAN], null)).toThrow(
            'No IPv4 interface'
        );
    });
});
