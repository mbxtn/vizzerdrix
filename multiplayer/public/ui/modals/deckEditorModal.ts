import type { ClientStore } from '@client-core/clientStore';
import type { SavedDeck } from '@client-core/deckLibrary';
import {
    type ParsedDeckEntry,
    type ParsedDecklist,
    parseDecklist,
} from '@client-core/deckParser';
import type { ScryfallCard } from '@scryfall/api-types';
import type { DeckCardSpec } from '@shared/types';
import type { DeckArtPreloader } from '../../services/deckArtPreloader';

export interface AdHocDeckSelection {
    name: string;
    commanders: DeckCardSpec[];
    library: DeckCardSpec[];
    coverArtUri?: string;
    coverCardUri?: string;
}

type EditorMode = 'create' | 'edit' | 'quick_paste';

function getCardTypeLine(card: ScryfallCard.Any | null): string {
    if (!card) return '';
    if ('type_line' in card && typeof card.type_line === 'string') {
        return card.type_line;
    }
    if ('card_faces' in card && Array.isArray(card.card_faces)) {
        const firstFace = card.card_faces[0];
        if (
            firstFace &&
            'type_line' in firstFace &&
            typeof firstFace.type_line === 'string'
        ) {
            return firstFace.type_line;
        }
    }
    return '';
}

function reconstructRawDecklist(deck: SavedDeck): string {
    if (deck.rawDecklist && deck.rawDecklist.trim().length > 0) {
        return deck.rawDecklist;
    }
    const lines: string[] = [];
    if (deck.commanders.length > 0) {
        lines.push('Commander');
        const cmdCounts = new Map<string, number>();
        for (const c of deck.commanders) {
            cmdCounts.set(c.name, (cmdCounts.get(c.name) ?? 0) + 1);
        }
        for (const [name, count] of cmdCounts) {
            lines.push(`${count} ${name}`);
        }
        lines.push('');
        lines.push('Deck');
    }
    const libCounts = new Map<string, number>();
    for (const c of deck.library) {
        libCounts.set(c.name, (libCounts.get(c.name) ?? 0) + 1);
    }
    for (const [name, count] of libCounts) {
        lines.push(`${count} ${name}`);
    }
    return lines.join('\n');
}

export class DeckEditorModal {
    private readonly store: ClientStore;
    private readonly preloader?: DeckArtPreloader;
    private readonly showMessage: (msg: string) => void;
    private readonly onShowLoading: () => void;
    private readonly onUpdateLoading: (
        loaded: number,
        total: number,
        current: string
    ) => void;
    private readonly onHideLoading: () => void;

    private modal: HTMLElement | null;
    private titleEl: HTMLElement | null;
    private subtitleEl: HTMLElement | null;
    private closeBtn: HTMLButtonElement | null;
    private cancelBtn: HTMLButtonElement | null;
    private saveBtn: HTMLButtonElement | null;

    private nameGroupEl: HTMLElement | null;
    private nameInput: HTMLInputElement | null;
    private quickPasteSaveRow: HTMLElement | null;
    private quickPasteSaveCheckbox: HTMLInputElement | null;

    private textarea: HTMLTextAreaElement | null;
    private cardCountEl: HTMLElement | null;
    private resolveBtn: HTMLButtonElement | null;

    private cmdCountEl: HTMLElement | null;
    private clearCmdBtn: HTMLButtonElement | null;
    private cmdFilterInput: HTMLInputElement | null;
    private cmdListEl: HTMLElement | null;
    private statusHintEl: HTMLElement | null;

    private mode: EditorMode = 'create';
    private editingDeckId: string | null = null;
    private parsedDeck: ParsedDecklist = {
        entries: [],
        flatCards: [],
        detectedCommanders: [],
    };
    private selectedQueries = new Set<string>();
    private userTouchedCommanders = false;
    private isSubmitting = false;
    private resolveSeq = 0;
    private debounceTimer: ReturnType<typeof setTimeout> | null = null;

    private onSavedCallback?: (deck: SavedDeck) => void;
    private onQuickReadyCallback?: (
        adHoc: AdHocDeckSelection,
        savedDeck?: SavedDeck
    ) => Promise<void> | void;
    private quickJoinRoomLabel: string | null = null;

    constructor(params: {
        store: ClientStore;
        preloader?: DeckArtPreloader;
        showMessage: (msg: string) => void;
        onShowLoading: () => void;
        onUpdateLoading: (
            loaded: number,
            total: number,
            current: string
        ) => void;
        onHideLoading: () => void;
    }) {
        this.store = params.store;
        this.preloader = params.preloader;
        this.showMessage = params.showMessage;
        this.onShowLoading = params.onShowLoading;
        this.onUpdateLoading = params.onUpdateLoading;
        this.onHideLoading = params.onHideLoading;

        this.modal = document.getElementById('deck-editor-modal');
        this.titleEl = document.getElementById('deck-editor-title');
        this.subtitleEl = document.getElementById('deck-editor-subtitle');
        this.closeBtn = document.getElementById(
            'close-deck-editor-btn'
        ) as HTMLButtonElement | null;
        this.cancelBtn = document.getElementById(
            'cancel-deck-editor-btn'
        ) as HTMLButtonElement | null;
        this.saveBtn = document.getElementById(
            'save-deck-editor-btn'
        ) as HTMLButtonElement | null;

        this.nameGroupEl = document.getElementById('deck-editor-name-group');
        this.nameInput = document.getElementById(
            'deck-editor-name-input'
        ) as HTMLInputElement | null;
        this.quickPasteSaveRow = document.getElementById(
            'quick-paste-save-row'
        );
        this.quickPasteSaveCheckbox = document.getElementById(
            'quick-paste-save-checkbox'
        ) as HTMLInputElement | null;

        this.textarea = document.getElementById(
            'deck-editor-textarea'
        ) as HTMLTextAreaElement | null;
        this.cardCountEl = document.getElementById('deck-editor-card-count');
        this.resolveBtn = document.getElementById(
            'deck-editor-resolve-btn'
        ) as HTMLButtonElement | null;

        this.cmdCountEl = document.getElementById('deck-editor-cmd-count');
        this.clearCmdBtn = document.getElementById(
            'deck-editor-clear-cmd-btn'
        ) as HTMLButtonElement | null;
        this.cmdFilterInput = document.getElementById(
            'deck-editor-cmd-filter'
        ) as HTMLInputElement | null;
        this.cmdListEl = document.getElementById('deck-editor-commander-list');
        this.statusHintEl = document.getElementById('deck-editor-status-hint');

        this.bindEvents();
    }

    private bindEvents(): void {
        this.closeBtn?.addEventListener('click', () => this.hide());
        this.cancelBtn?.addEventListener('click', () => this.hide());

        this.modal?.addEventListener('click', (e) => {
            if (e.target === this.modal && !this.isSubmitting) {
                this.hide();
            }
        });

        this.quickPasteSaveCheckbox?.addEventListener('change', () => {
            this.syncModeChrome();
        });

        this.textarea?.addEventListener('input', () => {
            this.handleDecklistInput(false);
        });

        this.textarea?.addEventListener('paste', () => {
            setTimeout(() => this.handleDecklistInput(true), 20);
        });

        this.resolveBtn?.addEventListener('click', () => {
            void this.resolveCurrentEntriesInBackground(true);
        });

        this.clearCmdBtn?.addEventListener('click', () => {
            this.userTouchedCommanders = true;
            this.selectedQueries.clear();
            this.renderCommanderList();
            this.syncFooterState();
        });

        this.cmdFilterInput?.addEventListener('input', () => {
            this.renderCommanderList();
        });

        this.saveBtn?.addEventListener('click', () => {
            if (!this.isSubmitting) {
                void this.handleSubmit();
            }
        });
    }

    openCreate(onSaved?: (deck: SavedDeck) => void): void {
        this.mode = 'create';
        this.editingDeckId = null;
        this.onSavedCallback = onSaved;
        this.onQuickReadyCallback = undefined;
        this.quickJoinRoomLabel = null;
        this.userTouchedCommanders = false;
        this.selectedQueries.clear();

        if (this.nameInput) this.nameInput.value = '';
        if (this.textarea) this.textarea.value = '';
        if (this.cmdFilterInput) this.cmdFilterInput.value = '';
        if (this.quickPasteSaveCheckbox) {
            this.quickPasteSaveCheckbox.checked = false;
        }

        this.parsedDeck = parseDecklist('');
        this.syncModeChrome();
        this.renderCommanderList();
        this.syncFooterState();
        this.setStatusHint('Paste a decklist to get started.');
        this.modal?.classList.remove('hidden');
        this.textarea?.focus();
    }

    openEdit(deck: SavedDeck, onSaved?: (deck: SavedDeck) => void): void {
        this.mode = 'edit';
        this.editingDeckId = deck.id;
        this.onSavedCallback = onSaved;
        this.onQuickReadyCallback = undefined;
        this.quickJoinRoomLabel = null;
        this.userTouchedCommanders = true;

        const raw = reconstructRawDecklist(deck);
        if (this.nameInput) this.nameInput.value = deck.name;
        if (this.textarea) this.textarea.value = raw;
        if (this.cmdFilterInput) this.cmdFilterInput.value = '';

        this.parsedDeck = parseDecklist(raw);
        this.selectedQueries = this.matchSavedCommandersToEntries(
            deck.commanders,
            this.parsedDeck.entries
        );

        this.syncModeChrome();
        this.renderCommanderList();
        this.syncFooterState();
        this.setStatusHint('');
        this.modal?.classList.remove('hidden');

        void this.resolveCurrentEntriesInBackground(false);
    }

    openQuickPaste(options: {
        joinRoomLabel?: string;
        initialRawDecklist?: string;
        onReady: (
            adHoc: AdHocDeckSelection,
            savedDeck?: SavedDeck
        ) => Promise<void> | void;
    }): void {
        this.mode = 'quick_paste';
        this.editingDeckId = null;
        this.onSavedCallback = undefined;
        this.onQuickReadyCallback = options.onReady;
        this.quickJoinRoomLabel = options.joinRoomLabel ?? null;
        this.userTouchedCommanders = false;
        this.selectedQueries.clear();

        const raw = options.initialRawDecklist ?? '';
        if (this.nameInput) this.nameInput.value = '';
        if (this.textarea) this.textarea.value = raw;
        if (this.cmdFilterInput) this.cmdFilterInput.value = '';
        if (this.quickPasteSaveCheckbox) {
            this.quickPasteSaveCheckbox.checked = false;
        }

        this.parsedDeck = parseDecklist(raw);
        for (const cmd of this.parsedDeck.detectedCommanders) {
            this.selectedQueries.add(cmd);
        }

        this.syncModeChrome();
        this.renderCommanderList();
        this.syncFooterState();
        this.setStatusHint(
            'Paste any decklist for a one-off game, or check "Also save" to keep it.'
        );
        this.modal?.classList.remove('hidden');
        this.textarea?.focus();

        if (this.parsedDeck.entries.length > 0) {
            void this.resolveCurrentEntriesInBackground(false);
        }
    }

    hide(): void {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = null;
        }
        this.resolveSeq++;
        this.isSubmitting = false;
        this.modal?.classList.add('hidden');
    }

    private matchSavedCommandersToEntries(
        savedCommanders: DeckCardSpec[],
        entries: ParsedDeckEntry[]
    ): Set<string> {
        const matched = new Set<string>();
        if (savedCommanders.length === 0) return matched;

        const cmdIds = new Set(
            savedCommanders.map((c) => c.scryfallId).filter(Boolean)
        );
        const cmdNamesLower = new Set(
            savedCommanders.map((c) => c.name.toLowerCase().trim())
        );

        for (const entry of entries) {
            const resolved = this.store.scryfall.get(entry.queryName);
            const cleanLower = entry.cleanName.toLowerCase().trim();
            const frontFaceLower = cleanLower.includes('//')
                ? cleanLower.split('//')[0].trim()
                : cleanLower;

            if (
                (resolved && cmdIds.has(resolved.id)) ||
                (resolved &&
                    cmdNamesLower.has(resolved.name.toLowerCase().trim())) ||
                cmdNamesLower.has(cleanLower) ||
                cmdNamesLower.has(frontFaceLower)
            ) {
                matched.add(entry.queryName);
            }
        }
        return matched;
    }

    private syncModeChrome(): void {
        if (this.titleEl) {
            if (this.mode === 'create') {
                this.titleEl.textContent = 'New Saved Deck';
            } else if (this.mode === 'edit') {
                this.titleEl.textContent = 'Edit Deck';
            } else {
                this.titleEl.textContent = 'Quick Paste Deck';
            }
        }

        if (this.subtitleEl) {
            this.subtitleEl.textContent =
                this.mode === 'quick_paste'
                    ? 'Play right away with a pasted list (optionally save to My Decks)'
                    : 'Saved locally in your browser with your Commander(s) pre-selected';
        }

        const isQuick = this.mode === 'quick_paste';
        const showSaveAlso =
            isQuick && Boolean(this.quickPasteSaveCheckbox?.checked);
        this.quickPasteSaveRow?.classList.toggle('hidden', !isQuick);
        this.nameGroupEl?.classList.toggle('hidden', isQuick && !showSaveAlso);

        if (this.saveBtn) {
            if (this.mode === 'create') {
                this.saveBtn.textContent = 'Save Deck';
            } else if (this.mode === 'edit') {
                this.saveBtn.textContent = 'Save Changes';
            } else if (this.quickJoinRoomLabel) {
                this.saveBtn.textContent = showSaveAlso
                    ? `Save & Join ${this.quickJoinRoomLabel}`
                    : `Join ${this.quickJoinRoomLabel}`;
            } else {
                this.saveBtn.textContent = showSaveAlso
                    ? 'Save & Select Deck'
                    : 'Use This Deck';
            }
        }
    }

    private handleDecklistInput(immediateResolve: boolean): void {
        const raw = this.textarea?.value ?? '';
        const nextParsed = parseDecklist(raw);
        const validQueries = new Set(
            nextParsed.entries.map((e) => e.queryName)
        );

        // Keep existing selections that are still in the deck
        const nextSelected = new Set<string>();
        for (const q of this.selectedQueries) {
            if (validQueries.has(q)) nextSelected.add(q);
        }

        // Auto-apply detected commanders when the user hasn't explicitly overridden commander picks
        if (
            !this.userTouchedCommanders ||
            (this.parsedDeck.entries.length === 0 &&
                nextParsed.detectedCommanders.length > 0)
        ) {
            for (const detected of nextParsed.detectedCommanders) {
                if (validQueries.has(detected)) {
                    nextSelected.add(detected);
                }
            }
        }

        this.parsedDeck = nextParsed;
        this.selectedQueries = nextSelected;
        this.renderCommanderList();
        this.syncFooterState();

        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = null;
        }

        if (nextParsed.entries.length > 0) {
            this.debounceTimer = setTimeout(
                () => {
                    void this.resolveCurrentEntriesInBackground(false);
                },
                immediateResolve ? 50 : 450
            );
        } else {
            this.setStatusHint('');
        }
    }

    private async resolveCurrentEntriesInBackground(
        forceFeedback: boolean
    ): Promise<void> {
        const entries = this.parsedDeck.entries;
        if (entries.length === 0) {
            if (forceFeedback) {
                this.setStatusHint('Paste at least one card first.');
            }
            return;
        }

        const missing = entries
            .map((e) => e.queryName)
            .filter(
                (q) =>
                    !this.store.scryfall.get(q) &&
                    !this.store.scryfall.isPermanentlyNotFound(q)
            );

        if (missing.length === 0) {
            if (forceFeedback) {
                this.setStatusHint(
                    `All ${entries.length} unique cards resolved.`
                );
            }
            this.renderCommanderList();
            return;
        }

        const seq = ++this.resolveSeq;
        this.setStatusHint(`Resolving ${missing.length} card(s) from Scryfall...`);

        try {
            await this.store.scryfall.loadByNames(
                missing,
                (loaded, total) => {
                    if (seq !== this.resolveSeq) return;
                    this.setStatusHint(
                        `Resolving cards: ${loaded}/${total}...`
                    );
                },
                () => {
                    if (seq !== this.resolveSeq) return;
                    this.renderCommanderList();
                }
            );
            if (seq !== this.resolveSeq) return;
            this.renderCommanderList();
            this.setStatusHint(`Resolved ${entries.length} unique cards.`);
            this.preloader?.preloadDeckQueryNames(
                entries.map((e) => e.queryName)
            );
        } catch {
            if (seq !== this.resolveSeq) return;
            this.setStatusHint(
                'Some cards could not be resolved right now (placeholders will be used).'
            );
        }
    }

    private renderCommanderList(): void {
        const totalCards = this.parsedDeck.flatCards.length;
        const uniqueCards = this.parsedDeck.entries.length;

        if (this.cardCountEl) {
            this.cardCountEl.textContent =
                totalCards > 0
                    ? `${totalCards} card${totalCards === 1 ? '' : 's'} (${uniqueCards} unique)`
                    : '0 cards';
        }

        if (this.cmdCountEl) {
            this.cmdCountEl.textContent = String(this.selectedQueries.size);
        }

        if (!this.cmdListEl) return;
        this.cmdListEl.innerHTML = '';

        if (uniqueCards === 0) {
            const empty = document.createElement('div');
            empty.className =
                'h-48 flex items-center justify-center text-center text-xs text-gray-500 px-4';
            empty.textContent =
                'Your deck cards will appear here once you paste a decklist on the left.';
            this.cmdListEl.appendChild(empty);
            return;
        }

        const filter = (this.cmdFilterInput?.value ?? '').trim().toLowerCase();

        // Float selected commanders to the top when unfiltered, then legendary creatures/planeswalkers, then deck order
        const orderedEntries = [...this.parsedDeck.entries].sort((a, b) => {
            const aSel = this.selectedQueries.has(a.queryName) ? 1 : 0;
            const bSel = this.selectedQueries.has(b.queryName) ? 1 : 0;
            if (aSel !== bSel) return bSel - aSel;

            const aType = getCardTypeLine(this.store.scryfall.get(a.queryName));
            const bType = getCardTypeLine(this.store.scryfall.get(b.queryName));
            const aLeg = aType.includes('Legendary') ? 1 : 0;
            const bLeg = bType.includes('Legendary') ? 1 : 0;
            if (aLeg !== bLeg) return bLeg - aLeg;
            return 0;
        });

        let shownCount = 0;
        for (const entry of orderedEntries) {
            const resolved = this.store.scryfall.get(entry.queryName);
            const displayName = resolved?.name ?? entry.cleanName;
            const typeLine = getCardTypeLine(resolved);

            if (filter) {
                const haystack =
                    `${displayName} ${entry.cleanName} ${typeLine}`.toLowerCase();
                if (!haystack.includes(filter)) continue;
            }

            shownCount++;
            const isChecked = this.selectedQueries.has(entry.queryName);

            const row = document.createElement('div');
            row.className =
                'flex items-center gap-2.5 p-2 rounded-md border cursor-pointer transition-colors select-none ' +
                (isChecked
                    ? 'bg-blue-600/25 border-blue-400 text-white'
                    : 'bg-gray-800/70 border-gray-700/80 hover:bg-gray-700/70 text-gray-200');

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = isChecked;
            checkbox.className = 'pointer-events-none flex-shrink-0';
            row.appendChild(checkbox);

            const artThumb = this.store.scryfall.getArtCropUri({
                name: entry.queryName,
                scryfallId: resolved?.id,
            });
            if (artThumb) {
                const thumb = document.createElement('img');
                thumb.src = artThumb;
                thumb.alt = '';
                thumb.loading = 'lazy';
                thumb.className =
                    'w-9 h-7 rounded object-cover flex-shrink-0 border border-gray-600/70 bg-gray-800';
                row.appendChild(thumb);
            }

            const textWrap = document.createElement('div');
            textWrap.className = 'flex-1 min-w-0';

            const nameEl = document.createElement('div');
            nameEl.className = 'text-xs font-medium truncate';
            nameEl.textContent =
                entry.count > 1
                    ? `${displayName} (${entry.count}x)`
                    : displayName;
            textWrap.appendChild(nameEl);

            if (typeLine) {
                const typeEl = document.createElement('div');
                typeEl.className = 'text-[10px] text-gray-400 truncate';
                typeEl.textContent = typeLine;
                textWrap.appendChild(typeEl);
            }

            row.appendChild(textWrap);

            if (isChecked) {
                const badge = document.createElement('span');
                badge.className =
                    'px-1.5 py-0.5 text-[10px] font-semibold rounded bg-blue-500/30 text-blue-200 border border-blue-400/40 flex-shrink-0';
                badge.textContent = 'Commander';
                row.appendChild(badge);
            }

            row.addEventListener('click', (e) => {
                e.preventDefault();
                this.userTouchedCommanders = true;
                if (this.selectedQueries.has(entry.queryName)) {
                    this.selectedQueries.delete(entry.queryName);
                } else {
                    this.selectedQueries.add(entry.queryName);
                }
                this.renderCommanderList();
                this.syncFooterState();
            });

            this.cmdListEl.appendChild(row);
        }

        if (shownCount === 0) {
            const noMatch = document.createElement('div');
            noMatch.className =
                'py-8 text-center text-xs text-gray-500 italic';
            noMatch.textContent = `No cards matching "${this.cmdFilterInput?.value ?? ''}"`;
            this.cmdListEl.appendChild(noMatch);
        }
    }

    private syncFooterState(): void {
        if (!this.saveBtn) return;
        const canSubmit =
            this.parsedDeck.flatCards.length > 0 && !this.isSubmitting;
        this.saveBtn.disabled = !canSubmit;
        this.saveBtn.classList.toggle('opacity-50', !canSubmit);
        this.saveBtn.classList.toggle('cursor-not-allowed', !canSubmit);
    }

    private setStatusHint(text: string): void {
        if (this.statusHintEl) {
            this.statusHintEl.textContent = text;
        }
    }

    private async handleSubmit(): Promise<void> {
        const rawDecklist = this.textarea?.value ?? '';
        const parsed = parseDecklist(rawDecklist);
        if (parsed.flatCards.length === 0) {
            this.showMessage('Please paste at least one card in your decklist.');
            return;
        }

        this.isSubmitting = true;
        this.syncFooterState();

        // Resolve any remaining uncached cards so saved DeckCardSpec items carry Scryfall IDs and art URLs
        const unresolved = parsed.entries
            .map((e) => e.queryName)
            .filter(
                (q) =>
                    !this.store.scryfall.get(q) &&
                    !this.store.scryfall.isPermanentlyNotFound(q)
            );

        if (unresolved.length > 0) {
            this.onShowLoading();
            try {
                await this.store.scryfall.loadByNames(
                    unresolved,
                    (loaded, total, current) => {
                        this.onUpdateLoading(loaded, total, current);
                    }
                );
            } catch {
                // Non-fatal: continue with clean text names for any offline/failed cards
            } finally {
                this.onHideLoading();
            }
        }

        const commanderQueryNames: string[] = [];
        const libraryQueryNames: string[] = [];

        for (const entry of parsed.entries) {
            const isCmd = this.selectedQueries.has(entry.queryName);
            for (let i = 0; i < entry.count; i++) {
                if (isCmd) {
                    commanderQueryNames.push(entry.queryName);
                } else {
                    libraryQueryNames.push(entry.queryName);
                }
            }
        }

        const commanders = this.store.buildDeckSpecs(commanderQueryNames);
        const library = this.store.buildDeckSpecs(libraryQueryNames);
        const primaryCoverSpec = commanders[0] ?? library[0];
        const coverArtUri = primaryCoverSpec
            ? (this.store.scryfall.getArtCropUri(primaryCoverSpec) ?? undefined)
            : undefined;
        const coverCardUri = primaryCoverSpec
            ? (this.store.scryfall.getCardImageUri(
                  primaryCoverSpec,
                  'normal'
              ) ?? undefined)
            : undefined;

        this.preloader?.preloadDeckSpecs([...commanders, ...library]);

        const customName = this.nameInput?.value.trim() ?? '';
        const defaultName =
            commanders.length > 0
                ? commanders.map((c) => c.name).join(' & ')
                : (library[0]?.name ?? 'Quick Paste Deck');

        try {
            if (this.mode === 'create' || this.mode === 'edit') {
                const saved = this.store.deckLibrary.saveDeck({
                    id: this.editingDeckId ?? undefined,
                    name: customName || defaultName,
                    rawDecklist,
                    commanders,
                    library,
                    coverArtUri,
                    coverCardUri,
                });
                this.hide();
                this.onSavedCallback?.(saved);
                return;
            }

            // Quick Paste mode
            let savedDeck: SavedDeck | undefined;
            if (this.quickPasteSaveCheckbox?.checked) {
                savedDeck = this.store.deckLibrary.saveDeck({
                    name: customName || defaultName,
                    rawDecklist,
                    commanders,
                    library,
                    coverArtUri,
                    coverCardUri,
                });
            }

            const adHoc: AdHocDeckSelection = {
                name: savedDeck?.name ?? (customName || defaultName),
                commanders,
                library,
                coverArtUri,
                coverCardUri,
            };

            if (this.onQuickReadyCallback) {
                await this.onQuickReadyCallback(adHoc, savedDeck);
            }
            this.hide();
        } catch (err) {
            this.isSubmitting = false;
            this.syncFooterState();
            const msg =
                err instanceof Error ? err.message : 'Failed to finish deck setup';
            this.showMessage(msg);
        }
    }
}
