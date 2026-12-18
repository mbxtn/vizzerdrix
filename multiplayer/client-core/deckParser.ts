export interface ParsedDeckEntry {
    /** Canonical query string (e.g. "Sol Ring (C14)" or "Snow-Covered Wastes (MH3)") */
    queryName: string;
    /** Clean card name without set code or collector metadata */
    cleanName: string;
    /** Optional 3-5 char set code if specified in parentheses/brackets */
    setCode?: string;
    count: number;
    isMarkedCommander: boolean;
}

export interface ParsedDecklist {
    entries: ParsedDeckEntry[];
    /** Flat list of card query strings expanded by count */
    flatCards: string[];
    /** Subset of unique queryNames explicitly flagged as commanders via section header or *CMDR* tag */
    detectedCommanders: string[];
}

const SECTION_HEADERS: Record<string, 'commander' | 'main' | 'ignore'> = {
    commander: 'commander',
    commanders: 'commander',
    'command zone': 'commander',
    deck: 'main',
    main: 'main',
    mainboard: 'main',
    library: 'main',
    companion: 'ignore',
    sideboard: 'ignore',
    maybeboard: 'ignore',
};

/**
 * Parses common MTG decklist formats (Arena, MTGO, Moxfield, Archidekt, Manabox, plain text):
 * - "4 Lightning Bolt"
 * - "1x Sol Ring (C14)"
 * - "1 Snow-Covered Wastes (MH3) 309 *F*"
 * - "1x Arcane Signet (CMR) 472 *F* #Ramp"
 * - Section headers like "Commander" / "Deck" or inline "*CMDR*" tags
 */
export function parseDecklist(raw: string): ParsedDecklist {
    const lines = raw.split(/\r?\n/);
    const mergedMap = new Map<string, ParsedDeckEntry>();
    const order: string[] = [];
    let currentSection: 'commander' | 'main' | 'ignore' = 'main';

    for (const rawLine of lines) {
        let line = rawLine.trim();
        if (!line) {
            if (currentSection === 'commander') {
                currentSection = 'main';
            }
            continue;
        }

        // Comments (which may also act as section headers like "// Commander")
        if (line.startsWith('//') || line.startsWith('#')) {
            const commentText = line
                .replace(/^(\/\/|#)\s*/, '')
                .replace(/:$/, '')
                .trim()
                .toLowerCase();
            if (SECTION_HEADERS[commentText]) {
                currentSection = SECTION_HEADERS[commentText];
            }
            continue;
        }

        // Plain section header lines (e.g. "Commander:" or "Deck" or "SIDEBOARD:")
        const headerCandidate = line
            .replace(/\s*\(\d+\)\s*:?$/, '')
            .replace(/:$/, '')
            .trim()
            .toLowerCase();
        if (SECTION_HEADERS[headerCandidate]) {
            currentSection = SECTION_HEADERS[headerCandidate];
            continue;
        }

        if (currentSection === 'ignore') {
            continue;
        }

        // Detect inline *CMDR* or *COMMANDER* markers
        let inlineCommander = false;
        if (/\*CMDR\*|\*COMMANDER\*/i.test(line)) {
            inlineCommander = true;
            line = line.replace(/\*CMDR\*|\*COMMANDER\*/gi, '').trim();
        }

        // Strip Archidekt #Category tags, *F*/*E* foil markers, (F)/(FE)/(Etched) markers, and <collector> tags in any order
        let prev = '';
        while (line !== prev) {
            prev = line;
            line = line
                .replace(/\s+#\S+/g, '')
                .replace(/\s+\*[A-Za-z]+\*/g, '')
                .replace(/\s+\((?:F|FE|Etched|Foil)\)\s*$/i, '')
                .replace(/\s+<[^>]+>/g, '')
                .trim();
        }

        // Extract leading quantity (e.g. "4 ", "1x ", "12X ", "1x")
        let count = 1;
        const countMatch = line.match(/^(\d+)\s*[xX]?\s+(.+)$/);
        if (countMatch) {
            count = Math.max(1, parseInt(countMatch[1], 10));
            line = countMatch[2].trim();
        }

        if (!line) continue;

        // Normalize single-slash split names ("Fire / Ice" -> "Fire // Ice")
        line = line.replace(/\s+\/\s+/g, ' // ');

        // Extract optional set code and trailing collector number:
        // e.g. "Snow-Covered Wastes (MH3) 309", "Sol Ring [C14]", "Sol Ring (PLST) C14-270"
        let setCode: string | undefined;
        let cleanName = line;

        const setWithCollector = line.match(
            /^(.+?)\s*[\(\[]([A-Za-z0-9]{2,6})[\)\]]\s*(?:[A-Za-z0-9★†-]+)?\s*$/
        );
        if (setWithCollector) {
            cleanName = setWithCollector[1].trim();
            setCode = setWithCollector[2].trim().toLowerCase();
        }

        if (!cleanName) continue;

        const queryName = setCode
            ? `${cleanName} (${setCode.toUpperCase()})`
            : cleanName;
        const isMarkedCommander =
            currentSection === 'commander' || inlineCommander;

        const existing = mergedMap.get(queryName);
        if (existing) {
            existing.count += count;
            if (isMarkedCommander) {
                existing.isMarkedCommander = true;
            }
        } else {
            mergedMap.set(queryName, {
                queryName,
                cleanName,
                setCode,
                count,
                isMarkedCommander,
            });
            order.push(queryName);
        }
    }

    const entries = order.map((key) => mergedMap.get(key)!);
    const flatCards: string[] = [];
    const detectedCommanders: string[] = [];

    for (const entry of entries) {
        for (let i = 0; i < entry.count; i++) {
            flatCards.push(entry.queryName);
        }
        if (entry.isMarkedCommander) {
            detectedCommanders.push(entry.queryName);
        }
    }

    return { entries, flatCards, detectedCommanders };
}
