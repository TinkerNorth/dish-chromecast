export type ScreenLanguageTag = 'bs' | 'de' | 'en' | 'es' | 'fr' | 'pt-BR';

/** What the TV says on boot, launch and pre-stream failure, in one language. */
export interface ScreenWords {
    readonly checkNetwork: string;
    readonly controllerHint: string;
    readonly lang: ScreenLanguageTag;
    readonly lost: string;
    readonly starting: string;
    readonly unshown: string;
    readonly yourPc: string;
}

type WordTuple = readonly [
    starting: string,
    lost: string,
    unshown: string,
    controllerHint: string,
    checkNetwork: string,
    yourPc: string
];

/**
 * Build the frozen cold-boot words of one language.
 * @param lang - Language tag of the words.
 * @param tuple - Ordered localized strings for the language.
 * @returns Frozen ScreenWords.
 */
function words(lang: ScreenLanguageTag, tuple: WordTuple): ScreenWords {
    const [starting, lost, unshown, controllerHint, checkNetwork, yourPc] =
        tuple;

    return Object.freeze({
        checkNetwork,
        controllerHint,
        lang,
        lost,
        starting,
        unshown,
        yourPc
    });
}

const ENGLISH = words('en', [
    'Starting…',
    'Connection lost',
    "Couldn't show the screen",
    'Use Dish for controllers',
    'Check Wi-Fi and Satellite on {s}',
    'your PC'
]);

export const SCREEN_LANGUAGES: readonly ScreenWords[] = Object.freeze([
    ENGLISH,
    words('bs', [
        'Pokretanje…',
        'Veza prekinuta',
        'Nije moguće prikazati ekran',
        'Kontroleri kroz Dish',
        'Provjeri Wi-Fi i Satellite na {s}',
        'PC-u'
    ]),
    words('de', [
        'Startet…',
        'Verbindung verloren',
        'Bildschirm konnte nicht angezeigt werden',
        'Controller über Dish',
        'WLAN und Satellite auf {s} prüfen',
        'dem PC'
    ]),
    words('es', [
        'Iniciando…',
        'Conexión perdida',
        'No se pudo mostrar la pantalla',
        'Mandos desde Dish',
        'Revisa el Wi-Fi y Satellite en {s}',
        'tu PC'
    ]),
    words('fr', [
        'Démarrage…',
        'Connexion perdue',
        "Impossible d'afficher l'écran",
        'Manettes via Dish',
        'Vérifiez le Wi-Fi et Satellite sur {s}',
        'le PC'
    ]),
    words('pt-BR', [
        'Iniciando…',
        'Conexão perdida',
        'Não foi possível mostrar a tela',
        'Controles pelo Dish',
        'Confira o Wi-Fi e Satellite em {s}',
        'seu PC'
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
