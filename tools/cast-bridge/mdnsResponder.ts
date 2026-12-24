import {
    answerQuery,
    buildAdvertisement,
    buildAnnouncement,
    type Advertisement,
    type DeviceIdentity
} from './advertisement.ts';
import { encodeDnsResponse, parseDnsQuery } from './dns.ts';
import type {
    Endpoint,
    MulticastSocket,
    OpenMulticastSocket
} from './multicastSocket.ts';

const GROUP = '224.0.0.251';
const MDNS_PORT = 5353;
const MDNS: Endpoint = { address: GROUP, port: MDNS_PORT };

export interface MdnsResponderOptions {
    readonly addresses: readonly string[];
    readonly castPort: number;
    readonly identity: DeviceIdentity;
    readonly log: (text: string) => void;
    readonly openSocket: OpenMulticastSocket;
    /** Pause between the two announcements RFC 6762 asks for. */
    readonly repeatMs: number;
}

export interface MdnsResponder {
    readonly close: () => Promise<void>;
    /** Announce the device again with the running app's status text. */
    readonly update: (statusText: string | null) => void;
}

/**
 * Tell whether an address is of this computer's loopback.
 * @param address - IPv4 address.
 * @returns True for 127.0.0.0/8.
 */
function isLoopback(address: string): boolean {
    return address.startsWith('127.');
}

/**
 * Advertise the device as _googlecast._tcp.local on each address, with that
 * address in the records, and answer queries. Names are not probed for
 * conflicts: the device id is part of them.
 * @param options - Identity, addresses and socket factory.
 * @returns The running responder.
 */
export async function startMdnsResponder(
    options: MdnsResponderOptions
): Promise<MdnsResponder> {
    const { castPort, identity, log, openSocket } = options;
    const sockets: {
        readonly address: string;
        readonly socket: MulticastSocket;
    }[] = [];
    let statusText: string | null = null;

    const describe = (address: string): Advertisement =>
        buildAdvertisement(identity, statusText, address, castPort);
    const announce = async (leaving: boolean): Promise<void> => {
        await Promise.all(
            sockets.map(async ({ address, socket }) =>
                socket.send(
                    encodeDnsResponse(
                        buildAnnouncement(describe(address), leaving)
                    ),
                    MDNS
                )
            )
        );
    };
    const open = async (address: string): Promise<void> => {
        const socket = await openSocket({
            group: GROUP,
            interfaceAddress: address,
            onError: (text) => {
                log(`mDNS on ${address}: ${text}`);
            },
            onMessage: (bytes, from) => {
                const query = parseDnsQuery(bytes);
                const legacy = from.port !== MDNS_PORT;

                if (
                    query === null ||
                    isLoopback(from.address) !== isLoopback(address)
                ) {
                    return;
                }

                const response = answerQuery(describe(address), query, legacy);

                if (response !== null) {
                    const isDirect =
                        legacy ||
                        query.questions.every((question) => question.unicast);

                    void socket.send(
                        encodeDnsResponse(response),
                        isDirect ? from : MDNS
                    );
                }
            },
            port: MDNS_PORT
        });

        sockets.push({ address, socket });
    };

    for (const address of options.addresses) {
        try {
            await open(address);
        } catch (error) {
            log(`No mDNS on ${address}: ${String(error)}`);
        }
    }

    await announce(false);

    const repeat = setTimeout(() => {
        void announce(false);
    }, options.repeatMs);

    return {
        close: async (): Promise<void> => {
            clearTimeout(repeat);
            await announce(true);
            await Promise.all(
                sockets.map(async ({ socket }) => socket.close())
            );
        },
        update: (text): void => {
            if (text !== statusText) {
                statusText = text;
                void announce(false);
            }
        }
    };
}
