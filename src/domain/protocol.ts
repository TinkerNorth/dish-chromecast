import type { CapabilityReport } from './report';

export const NORTHERN_LIGHT_NAMESPACE =
    'urn:x-cast:com.tinkernorth.northernlight';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/u;

export type CommandType = 'PING' | 'PROBE' | 'STOP';

export interface IncomingCommand {
    readonly requestId: string | null;
    readonly type: CommandType;
}

export type ParsedCommand =
    | { readonly command: IncomingCommand; readonly ok: true }
    | {
          readonly error: string;
          readonly ok: false;
          readonly requestId: string | null;
      };

export type ReceiverPhase = 'probing' | 'ready' | 'starting';

export type OutgoingMessage =
    | {
          readonly message: string;
          readonly requestId: string | null;
          readonly type: 'ERROR';
      }
    | {
          readonly phase: ReceiverPhase;
          readonly requestId: string | null;
          readonly type: 'STATUS';
          readonly version: string;
      }
    | {
          readonly report: CapabilityReport;
          readonly requestId: string | null;
          readonly type: 'CAPABILITIES';
      };

/**
 * Narrow an unknown value to a plain object record.
 * @param value - Candidate value.
 * @returns True when value is a non-null, non-array object.
 */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read an own property from a record without walking its prototype chain.
 * @param record - Plain object record.
 * @param key - Property name to inspect.
 * @returns The own property value, or undefined when absent.
 */
function readOwn(
    record: Readonly<Record<string, unknown>>,
    key: string
): unknown {
    return Object.prototype.hasOwnProperty.call(record, key)
        ? record[key]
        : undefined;
}

/**
 * Read the optional request id a sender attached to a command. Both undefined
 * and null are accepted as absent so senders that serialize nullable fields
 * match the receiver's outgoing messages.
 * @param value - The command's requestId field.
 * @returns The id, null when absent, or undefined when it is malformed.
 */
function readRequestId(value: unknown): string | null | undefined {
    if (value === undefined || value === null) {
        return null;
    }

    return typeof value === 'string' && REQUEST_ID_PATTERN.test(value)
        ? value
        : undefined;
}

/**
 * Tell whether a type field names a command this receiver understands.
 * @param value - The command's type field.
 * @returns True for PING, PROBE and STOP.
 */
function isCommandType(value: unknown): value is CommandType {
    return value === 'PING' || value === 'PROBE' || value === 'STOP';
}

/**
 * Validate one message a sender put on the Northern Light namespace.
 * @param data - The message payload as CAF delivered it.
 * @returns A frozen command result, or a frozen refusal with its reason.
 */
export function parseCommand(data: unknown): ParsedCommand {
    if (!isRecord(data)) {
        return Object.freeze({
            error: 'message must be a JSON object',
            ok: false,
            requestId: null
        });
    }

    const requestId = readRequestId(readOwn(data, 'requestId'));

    if (requestId === undefined) {
        return Object.freeze({
            error: 'requestId must be 1-64 letters, digits or _.:-',
            ok: false,
            requestId: null
        });
    }

    const type = readOwn(data, 'type');

    if (!isCommandType(type)) {
        return Object.freeze({
            error: 'unknown message type',
            ok: false,
            requestId
        });
    }

    return Object.freeze({
        command: Object.freeze({ requestId, type }),
        ok: true
    });
}
