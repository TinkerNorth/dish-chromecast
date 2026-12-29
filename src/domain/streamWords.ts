import type { StreamNoticeKind } from './protocol';
import type { ScreenLanguageTag } from './words';

/** Localized strings only ever shown after a stream has started or gone live. */
export interface StreamWords {
    readonly decoderUnsupported: string;
    readonly notices: Readonly<Record<StreamNoticeKind, string>>;
    readonly reconnecting: string;
    readonly streamPaused: string;
}

type StreamWordTuple = readonly [
    reconnecting: string,
    streamPaused: string,
    decoderUnsupported: string,
    noticeAudioPhone: string,
    noticeAudioTv: string,
    noticeController: string,
    noticeViewerJoined: string,
    noticeViewerLeft: string
];

/**
 * Build the frozen stream-phase words of one language.
 * @param tuple - Ordered localized strings for the language.
 * @returns Frozen StreamWords.
 */
function streamWords(tuple: StreamWordTuple): StreamWords {
    const [
        reconnecting,
        streamPaused,
        decoderUnsupported,
        noticeAudioPhone,
        noticeAudioTv,
        noticeController,
        noticeViewerJoined,
        noticeViewerLeft
    ] = tuple;

    return Object.freeze({
        decoderUnsupported,
        notices: Object.freeze({
            'audio-phone': noticeAudioPhone,
            'audio-tv': noticeAudioTv,
            controller: noticeController,
            'viewer-joined': noticeViewerJoined,
            'viewer-left': noticeViewerLeft
        }),
        reconnecting,
        streamPaused
    });
}

export const STREAM_LANGUAGES: Readonly<
    Record<ScreenLanguageTag, StreamWords>
> = Object.freeze({
    bs: streamWords([
        'Ponovno povezivanje…',
        'Nema videa s PC-a',
        'Nepodržan video',
        'Privatno slušanje \u00b7 TV utišan',
        'Zvuk je ponovo na TV-u',
        'Kontroler povezan',
        'Gledalac se pridružio',
        'Gledalac je otišao'
    ]),
    de: streamWords([
        'Verbinde neu…',
        'Kein Video vom PC',
        'Nicht unterstützt',
        'Privat hören \u00b7 TV stumm',
        'Ton wieder auf TV',
        'Controller verbunden',
        'Zuschauer beigetreten',
        'Zuschauer hat verlassen'
    ]),
    en: streamWords([
        'Reconnecting…',
        'No video from PC',
        'Unsupported video',
        'Private listening \u00b7 TV muted',
        'Sound back on TV',
        'Controller connected',
        'Viewer joined',
        'Viewer left'
    ]),
    es: streamWords([
        'Reconectando…',
        'Sin vídeo del PC',
        'Vídeo no compatible',
        'Escucha privada \u00b7 TV silenciada',
        'Sonido de vuelta en la TV',
        'Mando conectado',
        'Nuevo espectador',
        'Espectador salió'
    ]),
    fr: streamWords([
        'Reconnexion…',
        'Aucune vidéo du PC',
        'Vidéo non supportée',
        'Écoute privée \u00b7 TV muette',
        'Son de retour sur la TV',
        'Manette connectée',
        'Spectateur connecté',
        'Spectateur déconnecté'
    ]),
    'pt-BR': streamWords([
        'Reconectando…',
        'Sem vídeo do PC',
        'Vídeo não suportado',
        'Som privado \u00b7 TV no mudo',
        'Som de volta na TV',
        'Controle conectado',
        'Espectador entrou',
        'Espectador saiu'
    ])
});

/**
 * Look up the frozen stream-phase words for a resolved receiver language tag.
 * @param lang - Resolved receiver language tag.
 * @returns Frozen StreamWords for that language.
 */
export function streamWordsFor(lang: ScreenLanguageTag): StreamWords {
    return STREAM_LANGUAGES[lang];
}
