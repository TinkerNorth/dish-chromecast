import { request } from 'node:http';
import { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { vi } from 'vitest';
import type { AppPage } from '../appHost.ts';
import { clientFrame } from './webSocket.helpers.ts';

/** A receiver page without a browser: the test speaks for it. */
export class FakePage {
    public readonly app: AppPage;
    public closes = 0;
    private received = Buffer.alloc(0);
    private socket: Duplex | null = null;

    public constructor(app: AppPage) {
        this.app = app;
    }

    /**
     * Connect as the link script does.
     * @param origin - Origin header (default: the page's own).
     * @param withKey - Whether to send a handshake key.
     * @returns HTTP status of the handshake.
     */
    public async connect(
        origin = new URL(this.app.url).origin,
        withKey = true
    ): Promise<number> {
        const url = this.app.linkUrl.replace(/^ws:/u, 'http:');
        const handshake = request(url, {
            headers: {
                Connection: 'Upgrade',
                Origin: origin,
                Upgrade: 'websocket',
                ...(withKey ? { 'Sec-WebSocket-Key': 'a2V5' } : {})
            }
        });

        return new Promise((resolve) => {
            handshake.on('upgrade', (response, socket) => {
                this.socket = socket;
                socket.on('data', (chunk: Buffer) => {
                    this.received = Buffer.concat([this.received, chunk]);
                });
                socket.on('error', () => socket.destroy());
                resolve(response.statusCode ?? 0);
            });
            handshake.on('response', (response) => {
                response.resume();
                resolve(response.statusCode ?? 0);
            });
            handshake.end();
        });
    }

    /**
     * Send one message to the bridge.
     * @param message - JSON message.
     */
    public tell(message: unknown): void {
        this.write(clientFrame(0x1, JSON.stringify(message)));
    }

    /**
     * Send raw bytes to the bridge.
     * @param bytes - WebSocket bytes.
     */
    public write(bytes: Uint8Array): void {
        this.socket?.write(bytes);
    }

    /** Stop reading, as a page that hangs does. */
    public pause(): void {
        this.socket?.pause();
    }

    /** Read again. */
    public resume(): void {
        this.socket?.resume();
    }

    /**
     * The page's own port, by which the bridge's end of the link is found.
     * @returns Local port, or undefined when it is not connected.
     */
    public port(): number | undefined {
        return this.socket instanceof Socket
            ? this.socket.localPort
            : undefined;
    }

    /** Drop the connection without a word. */
    public vanish(): void {
        this.socket?.destroy();
    }

    /** Reset the connection, as a crashed browser does. */
    public reset(): void {
        if (this.socket instanceof Socket) {
            this.socket.resetAndDestroy();
        }
    }

    /**
     * Everything the bridge sent so far.
     * @returns Raw text, frame headers included.
     */
    public heard(): string {
        return this.received.toString('latin1');
    }
}

/**
 * Watch how much waits to be written to a page. While it does not read, that
 * only grows, so the last reading is the most there ever was.
 * @param page - Connected page.
 * @returns Reads the bytes that wait now, once something was sent.
 */
export function watchWaiting(page: FakePage): () => number {
    const write = vi.spyOn(Socket.prototype, 'write');

    return () => {
        const link = write.mock.contexts.find(
            (socket) =>
                socket instanceof Socket && socket.remotePort === page.port()
        );

        return link instanceof Socket ? link.writableLength : 0;
    };
}
