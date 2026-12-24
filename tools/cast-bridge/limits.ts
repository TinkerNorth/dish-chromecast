/**
 * Every bound on what a peer can make the bridge keep, send or print. They are
 * far above what real senders need, and SECURITY.md states them.
 */

/** Most connections at once, those still in their TLS handshake included. */
export const MAX_CONNECTIONS = 32;

/** Most bytes that may wait for a sender that does not read them. */
export const MAX_SENDER_WAITING_BYTES = 1_048_576;

/** Most virtual connections, to the platform and the app together. */
export const MAX_PEERS = 64;
export const MAX_PEERS_PER_CONNECTION = 8;

/** Most launches that may wait for the app to open. */
export const MAX_LAUNCHES = 64;
export const MAX_LAUNCHES_PER_CONNECTION = 8;

/**
 * Longest source id, destination id or namespace. With MAX_PEERS it keeps the
 * sender list the page is told below 64 KiB, however the ids are escaped.
 */
export const MAX_ID_LENGTH = 128;

/** Most apps one availability request is answered for. */
export const MAX_ASKED_APPS = 32;

/** Bytes waiting for the page past which the sender that adds more is dropped. */
export const MAX_PAGE_WAITING_BYTES = 1_048_576;

/**
 * Bytes that may wait for the page at all. What lies between the two limits is
 * for what the page must hear, such as senders that left. A page that lets it
 * fill up is closed.
 */
export const MAX_PAGE_WAITING_BYTES_IN_ALL = 2_097_152;

/** Shortest time between two log lines about the same kind of event. */
export const TALLY_LINE_EVERY_MS = 1000;

/** Longest piece of an id a log line repeats, and the longest line. */
export const MAX_LOGGED_ID_LENGTH = 48;
export const MAX_LOG_LINE_LENGTH = 500;
