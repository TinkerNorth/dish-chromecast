import { version } from '../package.json';
import { bootProbePage } from './app/probePage';
import './css/dish-tokens.css';
import './css/screen.css';
import './css/probe.css';

await bootProbePage(
    window,
    document,
    version,
    (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text)
);
