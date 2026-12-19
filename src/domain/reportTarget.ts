import { expectDefined } from './report';

export const REPORT_PATH = '/result';

const AUTHORITY_CREDENTIALS_PATTERN = /^\s*http:[/\\]*[^/?#\\]*@/iu;
const CANONICAL_TARGET_PATTERN =
    /^http:\/\/(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}(?::[1-9][0-9]{0,4})?\/result$/u;
const LABEL_PATTERN = /^[A-Za-z0-9_-]{1,32}$/u;
const OCTET_PATTERN = /^(?:0|[1-9][0-9]{0,2})$/u;

export type ReportTarget =
    | { readonly host: string; readonly ok: true; readonly url: string }
    | { readonly ok: false; readonly reason: string };

export type AcceptedReportTarget = Extract<ReportTarget, { readonly ok: true }>;

export interface EncodedReport {
    readonly data: string;
    readonly format: 'json' | 'zlib';
}

/**
 * Read the device label a probe run is filed under.
 * @param raw - The page's device parameter.
 * @returns The label, or 'unnamed' when it is absent or malformed.
 */
export function parseDeviceLabel(raw: string | null): string {
    return raw !== null && LABEL_PATTERN.test(raw) ? raw : 'unnamed';
}

/**
 * Tell whether a host is an IPv4 address on a private or loopback network.
 * @param host - Host name as URL parsing normalised it.
 * @returns True for 10/8, 127/8, 172.16/12 and 192.168/16 addresses.
 */
export function isPrivateIpv4(host: string): boolean {
    const parts = host.split('.');

    if (
        parts.length !== 4 ||
        !parts.every((part) => OCTET_PATTERN.test(part) && Number(part) <= 255)
    ) {
        return false;
    }

    const octets = parts.map(Number);
    const first = expectDefined(octets[0], 'first octet');
    const second = expectDefined(octets[1], 'second octet');

    if (first === 172) {
        return second >= 16 && second <= 31;
    }

    return first === 10 || first === 127 || (first === 192 && second === 168);
}

/**
 * Validate the address a probe report is sent to. Only canonical plain HTTP
 * URLs targeting a private IPv4 address with an exact /result path and no
 * credentials, query, fragment or non-canonical encoding are accepted, so the
 * page never navigates visitors anywhere else.
 * @param raw - The page's report parameter.
 * @returns Null when no address was given, else a frozen accepted target or refusal reason.
 */
export function parseReportTarget(raw: string | null): ReportTarget | null {
    if (raw === null || raw === '') {
        return null;
    }

    let url: URL;

    try {
        url = new URL(raw);
    } catch {
        return Object.freeze({ ok: false, reason: 'it is not a URL' });
    }

    if (url.protocol !== 'http:') {
        return Object.freeze({ ok: false, reason: 'it must use http' });
    }

    if (
        url.username !== '' ||
        url.password !== '' ||
        AUTHORITY_CREDENTIALS_PATTERN.test(raw)
    ) {
        return Object.freeze({
            ok: false,
            reason: 'it must not carry credentials'
        });
    }

    if (!isPrivateIpv4(url.hostname)) {
        return Object.freeze({
            ok: false,
            reason: 'it must be a private IPv4 address'
        });
    }

    if (url.pathname !== REPORT_PATH) {
        return Object.freeze({
            ok: false,
            reason: `its path must be exactly ${REPORT_PATH}`
        });
    }

    if (raw.includes('?') || raw.includes('#')) {
        return Object.freeze({
            ok: false,
            reason: 'it must not carry a query or fragment'
        });
    }

    if (!CANONICAL_TARGET_PATTERN.test(raw)) {
        return Object.freeze({
            ok: false,
            reason: `it must be a canonical http://<private-ipv4>[:port]${REPORT_PATH} URL`
        });
    }

    return Object.freeze({
        host: url.host,
        ok: true,
        url: `http://${url.host}${REPORT_PATH}`
    });
}

/**
 * Build the address a finished report is delivered to by navigation. Parameters
 * are ordered with device and format before the encoded report data.
 * @param target - Accepted report target from parseReportTarget.
 * @param device - Device label.
 * @param encoded - The encoded report.
 * @returns The report URL with the device, format and data parameters.
 */
export function buildReportUrl(
    target: AcceptedReportTarget,
    device: string,
    encoded: EncodedReport
): string {
    const params = new URLSearchParams();

    params.append('device', device);
    params.append('f', encoded.format);
    params.append('d', encoded.data);

    return `${target.url}?${params.toString()}`;
}
