/** What the TV says across status lines, hints and transient notices, in one language. */
export interface ScreenWords {
    readonly checkNetwork: string;
    readonly controllerHint: string;
    readonly decoderUnsupported: string;
    readonly lang: string;
    readonly lost: string;
    readonly noticeAudio: string;
    readonly noticeAudioPhone: string;
    readonly noticeAudioTv: string;
    readonly noticeController: string;
    readonly starting: string;
    readonly streamPaused: string;
    readonly unshown: string;
}

type WordTuple = readonly [
    starting: string,
    lost: string,
    unshown: string,
    controllerHint: string,
    checkNetwork: string,
    streamPaused: string,
    decoderUnsupported: string,
    noticeAudio: string,
    noticeAudioPhone: string,
    noticeAudioTv: string,
    noticeController: string
];

/**
 * Build the frozen words of one language.
 * @param lang - Language tag of the words.
 * @param tuple - Ordered localized strings for the language.
 * @returns Frozen ScreenWords.
 */
function words(lang: string, tuple: WordTuple): ScreenWords {
    const [
        starting,
        lost,
        unshown,
        controllerHint,
        checkNetwork,
        streamPaused,
        decoderUnsupported,
        noticeAudio,
        noticeAudioPhone,
        noticeAudioTv,
        noticeController
    ] = tuple;

    return Object.freeze({
        checkNetwork,
        controllerHint,
        decoderUnsupported,
        lang,
        lost,
        noticeAudio,
        noticeAudioPhone,
        noticeAudioTv,
        noticeController,
        starting,
        streamPaused,
        unshown
    });
}

const ENGLISH = words('en', [
    'Starting…',
    'Connection lost',
    "Couldn't show the screen",
    'Use Dish for controllers',
    'Check Wi-Fi (UDP 9880)',
    'No video from PC',
    'Unsupported video',
    'Sound',
    'Sound on phone',
    'Sound on TV',
    'Controller connected'
]);

export const SCREEN_LANGUAGES: readonly ScreenWords[] = Object.freeze([
    ENGLISH,
    words('bs', [
        'Pokretanje…',
        'Veza prekinuta',
        'Nije moguće prikazati ekran',
        'Kontroleri kroz Dish',
        'Provjeri Wi-Fi (UDP 9880)',
        'Nema videa s PC-a',
        'Nepodržan video',
        'Zvuk',
        'Zvuk na telefonu',
        'Zvuk na TV-u',
        'Kontroler povezan'
    ]),
    words('de', [
        'Startet…',
        'Verbindung verloren',
        'Bildschirm konnte nicht angezeigt werden',
        'Controller über Dish',
        'WLAN prüfen (UDP 9880)',
        'Kein Video vom PC',
        'Nicht unterstützt',
        'Ton',
        'Ton auf Handy',
        'Ton auf TV',
        'Controller verbunden'
    ]),
    words('es', [
        'Iniciando…',
        'Conexión perdida',
        'No se pudo mostrar la pantalla',
        'Mandos desde Dish',
        'Revisa el Wi-Fi (UDP 9880)',
        'Sin vídeo del PC',
        'Vídeo no compatible',
        'Sonido',
        'Sonido en móvil',
        'Sonido en TV',
        'Mando conectado'
    ]),
    words('fr', [
        'Démarrage…',
        'Connexion perdue',
        "Impossible d'afficher l'écran",
        'Manettes via Dish',
        'Vérifiez le Wi-Fi (UDP 9880)',
        'Aucune vidéo du PC',
        'Vidéo non supportée',
        'Son',
        'Son sur mobile',
        'Son sur TV',
        'Manette connectée'
    ]),
    words('pt-BR', [
        'Iniciando…',
        'Conexão perdida',
        'Não foi possível mostrar a tela',
        'Controles pelo Dish',
        'Confira o Wi-Fi (UDP 9880)',
        'Sem vídeo do PC',
        'Vídeo não suportado',
        'Som',
        'Som no celular',
        'Som na TV',
        'Controle conectado'
    ])
]);

/**
 * Read the language of a language tag, without its region or script.
 * @param tag - Language tag.
 * @returns Lower-case primary language.
 */
function primaryLanguage(tag: string): string {
    return tag.toLowerCase().replace(/-.*/u, '');
}

/**
 * Choose the words for the first of the browser's languages the receiver
 * speaks, whatever its region: any Portuguese gets the Brazilian words.
 * @param languages - The browser's language tags, most wanted first.
 * @returns The words of that language, or the English ones.
 */
export function chooseScreenWords(languages: readonly string[]): ScreenWords {
    for (const tag of languages) {
        const found = SCREEN_LANGUAGES.find(
            ({ lang }) => primaryLanguage(lang) === primaryLanguage(tag)
        );

        if (found !== undefined) {
            return found;
        }
    }

    return ENGLISH;
}
