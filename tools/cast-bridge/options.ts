import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import type { DeviceIdentity } from './advertisement.ts';

const DEFAULT_PORT = 8009;
const DEFAULT_STATUS_PORT = 8010;
const MAX_PORT = 65_535;

export type BrowserChoice = 'chrome' | 'chromium';

export interface BridgeOptions {
    readonly browser: BrowserChoice;
    readonly headless: boolean;
    readonly help: boolean;
    readonly identity: DeviceIdentity;
    /** Interface names or addresses; empty for loopback and the primary one. */
    readonly interfaces: readonly string[];
    readonly mdns: boolean;
    /** CASTV2 port, or 0 for a free one. */
    readonly port: number;
    /** Port of the status page, or 0 for a free one. */
    readonly statusPort: number;
}

/** One IPv4 address of this computer. */
export interface NetworkAddress {
    readonly address: string;
    readonly internal: boolean;
    readonly name: string;
}

export const USAGE = `A stand-in Cast device for development: it runs the built receiver in a desktop
Chrome and lets a Cast sender find it, launch it and stream to it.

Usage: npm run cast-bridge -- [options]

  --name <text>         Friendly name (default "Cast bridge")
  --model <text>        Model name (default "Chromecast")
  --id <32 hex digits>  Device id (default: made from the name and this computer)
  --port <n>            CASTV2 port (default 8009, 0 for a free one)
  --status-port <n>     Port of the status page on 127.0.0.1 (default 8010)
  --interface <x>       Interface name or IPv4 address; may be repeated
                        (default: loopback and the primary one)
  --browser <x>         chrome, the installed Google Chrome (default), or
                        chromium, the one Playwright downloads
  --headless            Run the browser without a window
  --no-mdns             Do not advertise; senders connect by address
  --help                Show this text
`;

/**
 * Read a port option.
 * @param flag - Option name, for the error.
 * @param value - Given text, or undefined when absent.
 * @param fallback - Port when absent.
 * @returns The port.
 */
function readPort(
    flag: string,
    value: string | undefined,
    fallback: number
): number {
    if (value === undefined) {
        return fallback;
    }

    const port = /^\d{1,5}$/u.test(value) ? Number(value) : MAX_PORT + 1;

    if (port > MAX_PORT) {
        throw new RangeError(`--${flag} must be a port from 0 to 65535`);
    }

    return port;
}

/**
 * Read a text option that may not be empty.
 * @param flag - Option name, for the error.
 * @param value - Given text, or undefined when absent.
 * @param fallback - Text when absent.
 * @returns The text.
 */
function readName(
    flag: string,
    value: string | undefined,
    fallback: string
): string {
    if (value === '') {
        throw new RangeError(`--${flag} must not be empty`);
    }

    return value ?? fallback;
}

/**
 * Read the device id, or make one that stays the same for a name on one
 * computer: senders remember devices by it.
 * @param value - Given id, or undefined when absent.
 * @param name - Friendly name.
 * @param hostName - Name of this computer.
 * @returns 32 lower-case hexadecimal digits.
 */
function readId(
    value: string | undefined,
    name: string,
    hostName: string
): string {
    const id =
        value?.toLowerCase() ??
        createHash('sha256')
            .update(JSON.stringify([hostName, name]))
            .digest('hex')
            .slice(0, 32);

    if (!/^[0-9a-f]{32}$/u.test(id)) {
        throw new RangeError('--id must be 32 hexadecimal digits');
    }

    return id;
}

/**
 * Read the browser option.
 * @param value - Given text, or undefined when absent.
 * @returns The browser to run the receiver in.
 */
function readBrowser(value: string | undefined): BrowserChoice {
    if (value === undefined || value === 'chrome') {
        return 'chrome';
    }

    if (value === 'chromium') {
        return value;
    }

    throw new RangeError('--browser must be chrome or chromium');
}

/**
 * Parse the command line.
 * @param argv - Arguments after the script name.
 * @param hostName - Name of this computer.
 * @returns The options.
 */
export function parseOptions(
    argv: readonly string[],
    hostName: string
): BridgeOptions {
    const { values } = parseArgs({
        args: [...argv],
        options: {
            browser: { type: 'string' },
            headless: { type: 'boolean' },
            help: { type: 'boolean' },
            id: { type: 'string' },
            interface: { multiple: true, type: 'string' },
            model: { type: 'string' },
            name: { type: 'string' },
            'no-mdns': { type: 'boolean' },
            port: { type: 'string' },
            'status-port': { type: 'string' }
        }
    });
    const name = readName('name', values.name, 'Cast bridge');

    return {
        browser: readBrowser(values.browser),
        headless: values.headless === true,
        help: values.help === true,
        identity: {
            id: readId(values.id, name, hostName),
            model: readName('model', values.model, 'Chromecast'),
            name
        },
        interfaces: values.interface ?? [],
        mdns: values['no-mdns'] !== true,
        port: readPort('port', values.port, DEFAULT_PORT),
        statusPort: readPort(
            'status-port',
            values['status-port'],
            DEFAULT_STATUS_PORT
        )
    };
}

/**
 * Choose the addresses the bridge listens on and advertises.
 * @param wanted - Interface names or addresses, or none for the default.
 * @param available - IPv4 addresses of this computer.
 * @param primary - Address of the interface with the default route, if any.
 * @returns Chosen addresses, in the computer's order.
 */
export function chooseInterfaces(
    wanted: readonly string[],
    available: readonly NetworkAddress[],
    primary: string | null
): readonly NetworkAddress[] {
    for (const entry of wanted) {
        if (
            !available.some(
                ({ address, name }) => entry === name || entry === address
            )
        ) {
            throw new RangeError(`No interface has an IPv4 address: ${entry}`);
        }
    }

    const chosen = available.filter(({ address, internal, name }) =>
        wanted.length === 0
            ? internal || address === primary
            : wanted.includes(name) || wanted.includes(address)
    );

    if (chosen.length === 0) {
        throw new RangeError('No IPv4 interface to listen on');
    }

    return chosen;
}
