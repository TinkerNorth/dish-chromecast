/**
 * Everything a stream needs that the idle receiver does not: the stream
 * engine, the stats HUD and its DOM projector. src/main.ts loads this module
 * with one dynamic import on the first STREAM_START, so none of it is parsed
 * on Cast cold launch.
 */
export { createStreamEngine } from '../stream/streamEngine';
export { createOverlayRenderer } from '../ui/overlay';
export { createStreamHud } from './streamHud';
