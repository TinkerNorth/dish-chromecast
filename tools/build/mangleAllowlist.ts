/**
 * Chunk-local private state/helper property names inside index-*.js that never
 * appear on wire JSON, CAF/DOM APIs, Reflect lookups or cross-chunk interfaces.
 */
export const INDEX_INTERNAL_PROPS: readonly string[] = Object.freeze([
    'applicationState',
    'broadcastCustomMessage',
    'broadcastStatus',
    'cachedReport',
    'castRuntime',
    'checkNetwork',
    'cleanups',
    'controllerHint',
    'generation',
    'launchApp',
    'launchAppSenderId',
    'loaded',
    'onReady',
    'onSenderConnected',
    'onSenderDisconnected',
    'onShutdown',
    'ownerId',
    'pcName',
    'probeCancel',
    'probeWaiters',
    'readDisplay',
    'readStreamWords',
    'remainingSenders',
    'screenView',
    'setApp',
    'setHidden',
    'setHint',
    'setNotice',
    'startToken',
    'stopApplication',
    'subscribeSystemEvents',
    'timerIds',
    'unshown',
    'words',
    'yourPc'
]);

/**
 * Chunk-local private state/helper property names inside stream-*.js that never
 * appear on wire JSON, browser Web APIs, Reflect lookups or cross-chunk interfaces.
 */
export const STREAM_INTERNAL_PROPS: readonly string[] = Object.freeze([
    'EncodedVideoChunkCtor',
    'VideoDecoderCtor',
    'arrivalE2eWindow',
    'audioInitError',
    'audioPipeline',
    'chainBroken',
    'chunkCtor',
    'clockPingFailures',
    'clockSync',
    'configFailures',
    'configGeneration',
    'configSupportCache',
    'configuredChannels',
    'configuredCodec',
    'configuredCodecName',
    'configuredDescription',
    'configuredSampleRate',
    'configuring',
    'configuringCodec',
    'createAndSetOffer',
    'decodeFpsWindow',
    'decodeWindow',
    'decoderConfig',
    'decoderConfiguredCodec',
    'decoderCtor',
    'decoderDescription',
    'decoderFailed',
    'decoderHealthySinceMs',
    'decoderLags',
    'decoderRecoveries',
    'delayedFrames',
    'drainDrops',
    'drawWindow',
    'drawnCount',
    'droppedCount',
    'droppedIncomplete',
    'e2eWindow',
    'explicitDescription',
    'hasRvfc',
    'hdr10Signaled',
    'inFlightDecode',
    'keyframeGate',
    'lastBitrateBytes',
    'lastBitrateKbps',
    'lastBitrateMs',
    'lastSubmittedFrameId',
    'matchDrawMs',
    'metaTable',
    'mountAudio',
    'mountCanvas',
    'mountVideo',
    'needsKeyFrame',
    'observeLiveness',
    'observedFrameId',
    'observedFrameStepUs',
    'onFirstPicture',
    'owedFrameId',
    'owedReason',
    'pendingDuringConfig',
    'pendingRafFrame',
    'pendingRafHostDrawMs',
    'pingSeq',
    'pingTimeouts',
    'presE2eWindow',
    'presentE2eWindow',
    'prevStats',
    'pruneExpired',
    'rafTracker',
    'reassembler',
    'recordSample',
    'reportFailed',
    'rttMinMs',
    'rvfcFpsWindow',
    'rvfcHandle',
    'rxInternalWindow',
    'setSrcObject',
    'takeNext',
    'timestampAnchor',
    'totalSamples',
    'unmount',
    'useDcAudio',
    'videoBytesReceived',
    'videoTimestampAnchor',
    'waitingSinceMs',
    'watchPeer'
]);

/** Allowlist RegExp matching private properties inside index-*.js. */
export const INDEX_INTERNAL_PROPS_RE = new RegExp(
    `^(?:${INDEX_INTERNAL_PROPS.join('|')})$`,
    'u'
);

/** Allowlist RegExp matching private properties inside stream-*.js. */
export const STREAM_INTERNAL_PROPS_RE = new RegExp(
    `^(?:${STREAM_INTERNAL_PROPS.join('|')})$`,
    'u'
);

/**
 * Select the chunk-local internal property allowlist for one emitted chunk.
 * @param fileName - Emitted chunk path under dist/.
 * @returns Matching allowlist RegExp, or null to leave chunk properties intact.
 */
export function internalPropsForChunk(fileName: string): RegExp | null {
    const base = fileName.replace(/^assets\//u, '');

    if (base.startsWith('index-')) {
        return INDEX_INTERNAL_PROPS_RE;
    }

    return base.startsWith('stream-') ? STREAM_INTERNAL_PROPS_RE : null;
}
