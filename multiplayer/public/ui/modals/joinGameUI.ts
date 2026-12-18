import type { ClientStore } from '@client-core/clientStore';
import type { SavedDeck } from '@client-core/deckLibrary';
import type {
    DeckCardSpec,
    LobbyOverview,
    LobbyRoomSummary,
    PlayerId,
    RejoinableSessionSummary,
} from '@shared/types';
import type { DeckArtPreloader } from '../../services/deckArtPreloader';
import { type AdHocDeckSelection, DeckEditorModal } from './deckEditorModal';

export class JoinGameUI {
    private readonly store: ClientStore;
    private readonly preloader?: DeckArtPreloader;
    private readonly deckEditor: DeckEditorModal;
    private readonly showMessage: (msg: string) => void;
    private readonly onEnteredGame: () => void;

    private joinUI: HTMLElement | null;
    private gameUI: HTMLElement | null;
    private connectionDot: HTMLElement | null;
    private connectionText: HTMLElement | null;

    private displayNameInput: HTMLInputElement | null;
    private roomInput: HTMLInputElement | null;
    private joinBtn: HTMLButtonElement | null;
    private rejoinBtn: HTMLButtonElement | null;

    private newDeckBtn: HTMLButtonElement | null;
    private quickPasteBtn: HTMLButtonElement | null;
    private savedDecksCountBadge: HTMLElement | null;
    private savedDecksGrid: HTMLElement | null;
    private selectedDeckSummaryEl: HTMLElement | null;

    private rejoinSectionEl: HTMLElement | null;
    private rejoinListEl: HTMLElement | null;
    private openRoomsCountBadge: HTMLElement | null;
    private openRoomsListEl: HTMLElement | null;
    private refreshLobbyBtn: HTMLButtonElement | null;

    private loadingModal: HTMLElement | null;
    private progressBar: HTMLElement | null;
    private progressText: HTMLElement | null;
    private currentCardText: HTMLElement | null;

    private lobbyOverview: LobbyOverview = { rooms: [], rejoinable: [] };
    private adHocDeck: AdHocDeckSelection | null = null;
    private pendingDeleteDeckId: string | null = null;
    private pendingDeleteTimer: ReturnType<typeof setTimeout> | null = null;
    private lobbyRefreshDebounce: ReturnType<typeof setTimeout> | null = null;
    private preloadedDeckIds = new Set<string>();
    private isBusyJoining = false;

    constructor(params: {
        store: ClientStore;
        preloader?: DeckArtPreloader;
        showMessage: (msg: string) => void;
        onEnteredGame: () => void;
    }) {
        this.store = params.store;
        this.preloader = params.preloader;
        this.showMessage = params.showMessage;
        this.onEnteredGame = params.onEnteredGame;

        this.joinUI = document.getElementById('join-ui');
        this.gameUI = document.getElementById('game-ui');
        this.connectionDot = document.getElementById('home-connection-dot');
        this.connectionText = document.getElementById('home-connection-text');

        this.displayNameInput = document.getElementById(
            'display-name-input'
        ) as HTMLInputElement | null;
        this.roomInput = document.getElementById(
            'room-input'
        ) as HTMLInputElement | null;
        this.joinBtn = document.getElementById(
            'join-btn'
        ) as HTMLButtonElement | null;
        this.rejoinBtn = document.getElementById(
            'rejoin-btn'
        ) as HTMLButtonElement | null;

        this.newDeckBtn = document.getElementById(
            'new-deck-btn'
        ) as HTMLButtonElement | null;
        this.quickPasteBtn = document.getElementById(
            'quick-paste-deck-btn'
        ) as HTMLButtonElement | null;
        this.savedDecksCountBadge = document.getElementById(
            'saved-decks-count-badge'
        );
        this.savedDecksGrid = document.getElementById('saved-decks-grid');
        this.selectedDeckSummaryEl = document.getElementById(
            'selected-deck-summary'
        );

        this.rejoinSectionEl = document.getElementById('rejoin-games-section');
        this.rejoinListEl = document.getElementById('rejoin-games-list');
        this.openRoomsCountBadge = document.getElementById(
            'open-rooms-count-badge'
        );
        this.openRoomsListEl = document.getElementById('open-rooms-list');
        this.refreshLobbyBtn = document.getElementById(
            'refresh-lobby-btn'
        ) as HTMLButtonElement | null;

        this.loadingModal = document.getElementById('loading-modal');
        this.progressBar = document.getElementById('loading-progress-bar');
        this.progressText = document.getElementById('loading-progress-text');
        this.currentCardText = document.getElementById('loading-current-card');

        this.deckEditor = new DeckEditorModal({
            store: this.store,
            preloader: this.preloader,
            showMessage: this.showMessage,
            onShowLoading: () => this.showLoadingModal(),
            onUpdateLoading: (loaded, total, current) =>
                this.updateLoadingProgress(loaded, total, current),
            onHideLoading: () => this.hideLoadingModal(),
        });

        this.prefillIdentity();
        this.bindEvents();
        this.renderDecksSection();
        this.renderLobbySection();
        this.warmActiveDeckArt();
        void this.refreshLobby();
    }

    private prefillIdentity(): void {
        const preferredName = this.store.getPreferredDisplayName();
        const latestSession = this.store.getSavedSession();
        const initialName = preferredName || latestSession?.displayName || '';

        if (this.displayNameInput && initialName) {
            this.displayNameInput.value = initialName;
        }
        if (this.roomInput && !this.roomInput.value && latestSession?.roomName) {
            this.roomInput.value = latestSession.roomName;
        }
    }

    private bindEvents(): void {
        this.displayNameInput?.addEventListener('input', () => {
            const val = this.displayNameInput?.value.trim() ?? '';
            this.store.setPreferredDisplayName(val);
            this.scheduleLobbyRefresh(350);
        });

        this.roomInput?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                void this.handleCreateOrJoinByInput();
            }
        });

        this.joinBtn?.addEventListener('click', () => {
            void this.handleCreateOrJoinByInput();
        });

        this.rejoinBtn?.addEventListener('click', () => {
            void this.handleManualRejoin();
        });

        this.newDeckBtn?.addEventListener('click', () => {
            this.deckEditor.openCreate((saved) => {
                this.adHocDeck = null;
                this.warmSavedDeckArt(saved);
            });
        });

        this.quickPasteBtn?.addEventListener('click', () => {
            this.openQuickPasteDialog();
        });

        this.refreshLobbyBtn?.addEventListener('click', () => {
            void this.refreshLobby();
        });

        this.store.deckLibrary.subscribe(() => {
            this.renderDecksSection();
            this.warmActiveDeckArt();
        });

        this.store.onLobbyChange(() => {
            this.syncConnectionBadge();
            if (this.isHomeVisible()) {
                this.scheduleLobbyRefresh(80);
            }
        });

        this.store.subscribe((_game, meta) => {
            if (meta.reason === 'disconnected') {
                this.syncConnectionBadge();
            }
        });
    }

    private isHomeVisible(): boolean {
        return Boolean(this.joinUI && this.joinUI.style.display !== 'none');
    }

    private syncConnectionBadge(): void {
        const online = this.store.isConnected();
        if (this.connectionDot) {
            this.connectionDot.className = online
                ? 'w-2 h-2 rounded-full bg-emerald-400'
                : 'w-2 h-2 rounded-full bg-amber-400 animate-pulse';
        }
        if (this.connectionText) {
            this.connectionText.textContent = online ? 'Online' : 'Connecting...';
        }
    }

    private scheduleLobbyRefresh(delayMs = 150): void {
        if (this.lobbyRefreshDebounce) {
            clearTimeout(this.lobbyRefreshDebounce);
        }
        this.lobbyRefreshDebounce = setTimeout(() => {
            this.lobbyRefreshDebounce = null;
            void this.refreshLobby();
        }, delayMs);
    }

    async refreshLobby(): Promise<void> {
        this.syncConnectionBadge();
        try {
            this.lobbyOverview = await this.store.fetchLobbyOverview();
        } catch {
            // Keep last known snapshot if offline
        }
        this.syncConnectionBadge();
        this.renderLobbySection();
    }

    private getActiveDeck(): {
        kind: 'saved' | 'adhoc';
        saved?: SavedDeck;
        name: string;
        commanders: DeckCardSpec[];
        library: DeckCardSpec[];
        coverArtUri?: string;
    } | null {
        if (this.adHocDeck) {
            return {
                kind: 'adhoc',
                name: this.adHocDeck.name,
                commanders: this.adHocDeck.commanders,
                library: this.adHocDeck.library,
                coverArtUri: this.adHocDeck.coverArtUri,
            };
        }
        const selected = this.store.deckLibrary.getSelectedDeck();
        if (!selected) return null;
        return {
            kind: 'saved',
            saved: selected,
            name: selected.name,
            commanders: selected.commanders,
            library: selected.library,
            coverArtUri:
                selected.coverArtUri ??
                this.resolveFallbackCoverArt(selected),
        };
    }

    private resolveFallbackCoverArt(deck: SavedDeck): string | undefined {
        const primary = deck.commanders[0] ?? deck.library[0];
        if (!primary) return undefined;
        return this.store.scryfall.getArtCropUri(primary) ?? undefined;
    }

    private warmActiveDeckArt(): void {
        const selected = this.store.deckLibrary.getSelectedDeck();
        if (selected) {
            this.warmSavedDeckArt(selected);
        }
    }

    private warmSavedDeckArt(deck: SavedDeck): void {
        if (this.preloadedDeckIds.has(`${deck.id}:${deck.updatedAt}`)) return;
        this.preloadedDeckIds.add(`${deck.id}:${deck.updatedAt}`);

        const allSpecs = [...deck.commanders, ...deck.library];
        const uncachedIds = Array.from(
            new Set(
                allSpecs
                    .map((s) => s.scryfallId)
                    .filter(
                        (id): id is string =>
                            typeof id === 'string' &&
                            id.length > 0 &&
                            !this.store.scryfall.getById(id) &&
                            !this.store.scryfall.isPermanentlyNotFound(id)
                    )
            )
        );

        const triggerPreload = () => {
            this.preloader?.preloadDeckSpecs(allSpecs);
        };

        if (uncachedIds.length > 0) {
            this.store.scryfall
                .loadByIds(uncachedIds)
                .then(() => {
                    triggerPreload();
                    this.renderDecksSection();
                })
                .catch(() => triggerPreload());
        } else {
            triggerPreload();
        }
    }

    private renderDecksSection(): void {
        const decks = this.store.deckLibrary.listDecks();
        const selectedId = this.adHocDeck
            ? null
            : this.store.deckLibrary.getSelectedDeckId();

        if (this.savedDecksCountBadge) {
            this.savedDecksCountBadge.textContent = String(decks.length);
        }

        this.renderSelectedDeckSummary();

        if (!this.savedDecksGrid) return;
        this.savedDecksGrid.innerHTML = '';

        if (decks.length === 0) {
            const empty = document.createElement('div');
            empty.className =
                'sm:col-span-2 rounded-xl border border-dashed border-gray-600 bg-gray-900/50 p-6 text-center flex flex-col items-center justify-center gap-3';

            const title = document.createElement('p');
            title.className = 'text-sm font-semibold text-gray-200';
            title.textContent = 'No saved decks yet';
            empty.appendChild(title);

            const desc = document.createElement('p');
            desc.className = 'text-xs text-gray-400 max-w-md';
            desc.textContent =
                'Add your favorite Commander or 60-card decks once — Vizzerdrix remembers your decklist and Command Zone so you can jump into games in a single click.';
            empty.appendChild(desc);

            const btnRow = document.createElement('div');
            btnRow.className = 'flex flex-wrap items-center justify-center gap-2 mt-1';

            const createBtn = document.createElement('button');
            createBtn.type = 'button';
            createBtn.className =
                'px-4 py-2 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-500 text-white shadow transition-colors';
            createBtn.textContent = '+ Create Your First Deck';
            createBtn.addEventListener('click', () => {
                this.deckEditor.openCreate((saved) => {
                    this.adHocDeck = null;
                    this.warmSavedDeckArt(saved);
                });
            });

            const quickBtn = document.createElement('button');
            quickBtn.type = 'button';
            quickBtn.className =
                'px-3.5 py-2 text-xs font-medium rounded-md bg-gray-700 hover:bg-gray-600 text-gray-200 border border-gray-600 transition-colors';
            quickBtn.textContent = 'Quick Paste One-Off Deck';
            quickBtn.addEventListener('click', () =>
                this.openQuickPasteDialog()
            );

            btnRow.appendChild(createBtn);
            btnRow.appendChild(quickBtn);
            empty.appendChild(btnRow);

            this.savedDecksGrid.appendChild(empty);
            return;
        }

        for (const deck of decks) {
            const isSelected = deck.id === selectedId;
            const totalCards = deck.commanders.length + deck.library.length;
            const commanderLabel =
                deck.commanders.length > 0
                    ? deck.commanders.map((c) => c.name).join(' & ')
                    : 'No Commander (60-card)';
            const coverArt =
                deck.coverArtUri ?? this.resolveFallbackCoverArt(deck);

            const card = document.createElement('div');
            card.className =
                'group rounded-xl overflow-hidden border transition-all cursor-pointer flex flex-col bg-gray-900/80 ' +
                (isSelected
                    ? 'border-blue-400 ring-2 ring-blue-500/40 shadow-md'
                    : 'border-gray-700/80 hover:border-gray-500');

            // Top Artwork Banner
            const banner = document.createElement('div');
            banner.className =
                'h-24 w-full relative bg-gradient-to-br from-slate-700 via-gray-800 to-gray-900 overflow-hidden';

            if (coverArt) {
                const img = document.createElement('img');
                img.src = coverArt;
                img.alt = deck.name;
                img.loading = 'lazy';
                img.className =
                    'w-full h-full object-cover object-top opacity-85 group-hover:scale-105 transition-transform duration-300';
                banner.appendChild(img);
            }

            const gradientOverlay = document.createElement('div');
            gradientOverlay.className =
                'absolute inset-0 bg-gradient-to-t from-gray-900 via-gray-900/30 to-transparent';
            banner.appendChild(gradientOverlay);

            // Top badges over banner
            const topBadges = document.createElement('div');
            topBadges.className =
                'absolute top-2 left-2 right-2 flex items-center justify-between gap-1';

            if (isSelected) {
                const selBadge = document.createElement('span');
                selBadge.className =
                    'px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide rounded-full bg-blue-600 text-white shadow';
                selBadge.textContent = 'Selected';
                topBadges.appendChild(selBadge);
            } else {
                topBadges.appendChild(document.createElement('span'));
            }

            const countBadge = document.createElement('span');
            countBadge.className =
                'px-2 py-0.5 text-[10px] font-semibold rounded-full bg-black/70 text-gray-200 border border-white/10';
            countBadge.textContent = `${totalCards} cards`;
            topBadges.appendChild(countBadge);

            banner.appendChild(topBadges);
            card.appendChild(banner);

            // Deck title + commander subtitle
            const body = document.createElement('div');
            body.className = 'px-3.5 pt-2.5 pb-2 flex-1';

            const titleEl = document.createElement('h3');
            titleEl.className = 'text-sm font-semibold text-white truncate';
            titleEl.textContent = deck.name;
            titleEl.title = deck.name;
            body.appendChild(titleEl);

            const cmdEl = document.createElement('p');
            cmdEl.className = 'text-xs text-gray-400 truncate mt-0.5';
            cmdEl.textContent = commanderLabel;
            cmdEl.title = commanderLabel;
            body.appendChild(cmdEl);

            card.appendChild(body);

            // Action bar
            const footer = document.createElement('div');
            footer.className =
                'px-3.5 py-2 border-t border-gray-800 flex items-center justify-between gap-1 text-xs';

            const selectHint = document.createElement('span');
            selectHint.className = isSelected
                ? 'text-blue-400 font-medium text-[11px]'
                : 'text-gray-500 group-hover:text-gray-300 text-[11px]';
            selectHint.textContent = isSelected ? 'Ready to play' : 'Click to use';
            footer.appendChild(selectHint);

            const actions = document.createElement('div');
            actions.className = 'flex items-center gap-1';

            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className =
                'px-2 py-1 rounded text-[11px] font-medium text-gray-300 hover:text-white hover:bg-gray-700 transition-colors';
            editBtn.textContent = 'Edit';
            editBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.deckEditor.openEdit(deck, (updated) => {
                    this.adHocDeck = null;
                    this.warmSavedDeckArt(updated);
                });
            });

            const dupBtn = document.createElement('button');
            dupBtn.type = 'button';
            dupBtn.className =
                'px-2 py-1 rounded text-[11px] font-medium text-gray-400 hover:text-white hover:bg-gray-700 transition-colors';
            dupBtn.textContent = 'Copy';
            dupBtn.title = 'Duplicate deck';
            dupBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.adHocDeck = null;
                this.store.deckLibrary.duplicateDeck(deck.id);
            });

            const isConfirmingDelete = this.pendingDeleteDeckId === deck.id;
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = isConfirmingDelete
                ? 'px-2 py-1 rounded text-[11px] font-semibold bg-red-600 text-white transition-colors'
                : 'px-2 py-1 rounded text-[11px] font-medium text-gray-400 hover:text-red-400 hover:bg-gray-700 transition-colors';
            delBtn.textContent = isConfirmingDelete ? 'Confirm?' : 'Delete';
            delBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.handleDeleteDeckClick(deck.id);
            });

            actions.appendChild(editBtn);
            actions.appendChild(dupBtn);
            actions.appendChild(delBtn);
            footer.appendChild(actions);
            card.appendChild(footer);

            card.addEventListener('click', () => {
                this.adHocDeck = null;
                this.store.deckLibrary.setSelectedDeckId(deck.id);
            });

            this.savedDecksGrid.appendChild(card);
        }
    }

    private handleDeleteDeckClick(deckId: string): void {
        if (this.pendingDeleteTimer) {
            clearTimeout(this.pendingDeleteTimer);
            this.pendingDeleteTimer = null;
        }

        if (this.pendingDeleteDeckId === deckId) {
            this.pendingDeleteDeckId = null;
            this.store.deckLibrary.deleteDeck(deckId);
            return;
        }

        this.pendingDeleteDeckId = deckId;
        this.renderDecksSection();
        this.pendingDeleteTimer = setTimeout(() => {
            this.pendingDeleteDeckId = null;
            this.renderDecksSection();
        }, 3000);
    }

    private renderSelectedDeckSummary(): void {
        if (!this.selectedDeckSummaryEl) return;
        this.selectedDeckSummaryEl.innerHTML = '';

        const active = this.getActiveDeck();
        if (!active) {
            const wrap = document.createElement('div');
            wrap.className =
                'flex items-center justify-between gap-2 text-xs text-gray-400';

            const msg = document.createElement('span');
            msg.textContent = 'No deck selected yet';
            wrap.appendChild(msg);

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className =
                'px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-semibold transition-colors';
            btn.textContent = '+ Add Deck';
            btn.addEventListener('click', () => {
                this.deckEditor.openCreate((saved) => {
                    this.adHocDeck = null;
                    this.warmSavedDeckArt(saved);
                });
            });
            wrap.appendChild(btn);

            this.selectedDeckSummaryEl.appendChild(wrap);
            return;
        }

        const totalCards = active.commanders.length + active.library.length;
        const cmdSummary =
            active.commanders.length > 0
                ? active.commanders.map((c) => c.name).join(' & ')
                : 'No Commander';

        const row = document.createElement('div');
        row.className = 'flex items-center gap-3';

        if (active.coverArtUri) {
            const thumb = document.createElement('img');
            thumb.src = active.coverArtUri;
            thumb.alt = '';
            thumb.className =
                'w-12 h-10 rounded-md object-cover flex-shrink-0 border border-gray-600 bg-gray-800';
            row.appendChild(thumb);
        }

        const info = document.createElement('div');
        info.className = 'flex-1 min-w-0';

        const topLine = document.createElement('div');
        topLine.className = 'flex items-center gap-1.5';

        const nameEl = document.createElement('span');
        nameEl.className = 'text-sm font-semibold text-white truncate';
        nameEl.textContent = active.name;
        topLine.appendChild(nameEl);

        if (active.kind === 'adhoc') {
            const tag = document.createElement('span');
            tag.className =
                'px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 flex-shrink-0';
            tag.textContent = 'Quick Paste';
            topLine.appendChild(tag);
        }

        info.appendChild(topLine);

        const subLine = document.createElement('div');
        subLine.className = 'text-xs text-gray-400 truncate';
        subLine.textContent = `${cmdSummary} · ${totalCards} cards`;
        info.appendChild(subLine);

        row.appendChild(info);

        const editOrChangeBtn = document.createElement('button');
        editOrChangeBtn.type = 'button';
        editOrChangeBtn.className =
            'px-2.5 py-1 text-xs font-medium rounded bg-gray-800 hover:bg-gray-700 text-gray-300 border border-gray-700 flex-shrink-0 transition-colors';
        editOrChangeBtn.textContent =
            active.kind === 'saved' ? 'Edit' : 'Change';
        editOrChangeBtn.addEventListener('click', () => {
            if (active.kind === 'saved' && active.saved) {
                this.deckEditor.openEdit(active.saved, (updated) => {
                    this.adHocDeck = null;
                    this.warmSavedDeckArt(updated);
                });
            } else {
                this.openQuickPasteDialog();
            }
        });
        row.appendChild(editOrChangeBtn);

        this.selectedDeckSummaryEl.appendChild(row);
    }

    private renderLobbySection(): void {
        this.renderRejoinBanner();
        this.renderOpenRoomsList();
    }

    private renderRejoinBanner(): void {
        if (!this.rejoinSectionEl || !this.rejoinListEl) return;

        const rejoinable = this.lobbyOverview.rejoinable;
        if (rejoinable.length === 0) {
            this.rejoinSectionEl.classList.add('hidden');
            this.rejoinListEl.innerHTML = '';
            return;
        }

        this.rejoinSectionEl.classList.remove('hidden');
        this.rejoinListEl.innerHTML = '';

        for (const item of rejoinable) {
            this.rejoinListEl.appendChild(this.buildRejoinCard(item));
        }
    }

    private buildRejoinCard(item: RejoinableSessionSummary): HTMLElement {
        const card = document.createElement('div');
        card.className =
            'rounded-lg border border-gray-700 bg-gray-900/85 p-3.5 flex flex-col justify-between gap-3';

        const top = document.createElement('div');

        // Header: Room name + turn pill
        const headerRow = document.createElement('div');
        headerRow.className = 'flex items-center justify-between gap-2';

        const roomTitle = document.createElement('span');
        roomTitle.className = 'text-sm font-bold text-white truncate';
        roomTitle.textContent = item.roomName;
        headerRow.appendChild(roomTitle);

        const statusBadge = document.createElement('span');
        statusBadge.className =
            'px-2 py-0.5 text-[11px] font-medium rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 whitespace-nowrap';
        statusBadge.textContent = this.formatTurnStatus(
            item.room.turnOrderSet,
            item.room.round,
            item.room.activePlayerName
        );
        headerRow.appendChild(statusBadge);
        top.appendChild(headerRow);

        // Seat summary: Player name, life, commander(s)
        const seatMeta = document.createElement('div');
        seatMeta.className =
            'mt-1.5 text-xs text-gray-300 flex flex-wrap items-center gap-x-2 gap-y-0.5';

        const playingAs = document.createElement('span');
        playingAs.innerHTML = `<span class="text-gray-400">As</span> <strong class="text-white"></strong>`;
        const strongEl = playingAs.querySelector('strong');
        if (strongEl) strongEl.textContent = item.displayName;
        seatMeta.appendChild(playingAs);

        const lifePill = document.createElement('span');
        lifePill.className = 'text-rose-300 font-semibold';
        lifePill.textContent = `♥ ${item.life}`;
        seatMeta.appendChild(lifePill);

        if (item.commanders.length > 0) {
            const cmdSpan = document.createElement('span');
            cmdSpan.className = 'text-gray-400 truncate';
            cmdSpan.textContent = `· ${item.commanders.map((c) => c.name).join(' & ')}`;
            seatMeta.appendChild(cmdSpan);
        }

        if (item.isConnectedElsewhere) {
            const openTabBadge = document.createElement('span');
            openTabBadge.className =
                'px-1.5 py-0.5 rounded text-[10px] bg-amber-500/15 text-amber-300 border border-amber-500/30';
            openTabBadge.textContent = 'Open in another tab';
            seatMeta.appendChild(openTabBadge);
        }

        top.appendChild(seatMeta);

        // Pod players row
        if (item.room.players.length > 0) {
            const podRow = document.createElement('div');
            podRow.className = 'mt-2 flex flex-wrap gap-1.5';
            for (const p of item.room.players) {
                const chip = document.createElement('span');
                chip.className =
                    'inline-flex items-center gap-1 px-2 py-0.5 rounded bg-gray-800 border border-gray-700 text-[11px] text-gray-300';

                const dot = document.createElement('span');
                dot.className = p.isConnected
                    ? 'w-1.5 h-1.5 rounded-full bg-emerald-400'
                    : 'w-1.5 h-1.5 rounded-full bg-gray-500';
                chip.appendChild(dot);

                const label = document.createElement('span');
                label.textContent = p.name;
                chip.appendChild(label);

                podRow.appendChild(chip);
            }
            top.appendChild(podRow);
        }

        card.appendChild(top);

        // Buttons: Rejoin + Dismiss
        const actions = document.createElement('div');
        actions.className = 'flex items-center gap-2';

        const rejoinBtn = document.createElement('button');
        rejoinBtn.type = 'button';
        rejoinBtn.className =
            'flex-1 py-1.5 px-3 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow transition-colors';
        rejoinBtn.textContent = 'Rejoin Game';
        rejoinBtn.addEventListener('click', () => {
            void this.rejoinKnownSession(
                item.roomName,
                item.displayName,
                item.playerId
            );
        });

        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className =
            'py-1.5 px-2.5 rounded-md bg-gray-800 hover:bg-gray-700 text-gray-400 hover:text-gray-200 border border-gray-700 text-xs transition-colors';
        dismissBtn.textContent = 'Dismiss';
        dismissBtn.title = 'Hide from Your Active Games';
        dismissBtn.addEventListener('click', () => {
            this.store.dismissSavedSession(item.roomName, item.playerId);
            this.lobbyOverview = {
                ...this.lobbyOverview,
                rejoinable: this.lobbyOverview.rejoinable.filter(
                    (r) =>
                        !(
                            r.roomName === item.roomName &&
                            r.playerId === item.playerId
                        )
                ),
            };
            this.renderLobbySection();
        });

        actions.appendChild(rejoinBtn);
        actions.appendChild(dismissBtn);
        card.appendChild(actions);

        return card;
    }

    private renderOpenRoomsList(): void {
        if (!this.openRoomsListEl) return;
        const rooms = this.lobbyOverview.rooms;

        if (this.openRoomsCountBadge) {
            this.openRoomsCountBadge.textContent = String(rooms.length);
        }

        this.openRoomsListEl.innerHTML = '';

        if (rooms.length === 0) {
            const empty = document.createElement('div');
            empty.className =
                'rounded-lg border border-dashed border-gray-700 bg-gray-900/40 p-5 text-center text-xs text-gray-400';
            empty.textContent =
                'No public rooms listed right now. Enter a room name above to host a game (you can make it public anytime from the in-game Menu).';
            this.openRoomsListEl.appendChild(empty);
            return;
        }

        const rejoinByRoom = new Map<string, RejoinableSessionSummary>();
        for (const r of this.lobbyOverview.rejoinable) {
            rejoinByRoom.set(r.roomName, r);
        }

        for (const room of rooms) {
            const matchingRejoin = rejoinByRoom.get(room.roomName);
            this.openRoomsListEl.appendChild(
                this.buildOpenRoomRow(room, matchingRejoin)
            );
        }
    }

    private buildOpenRoomRow(
        room: LobbyRoomSummary,
        matchingRejoin?: RejoinableSessionSummary
    ): HTMLElement {
        const row = document.createElement('div');
        row.className =
            'rounded-lg border border-gray-700/80 bg-gray-900/70 p-3 flex flex-col gap-2.5';

        const header = document.createElement('div');
        header.className = 'flex items-start justify-between gap-2';

        const leftInfo = document.createElement('div');
        leftInfo.className = 'min-w-0';

        const nameEl = document.createElement('div');
        nameEl.className = 'text-sm font-semibold text-white truncate';
        nameEl.textContent = room.roomName;
        leftInfo.appendChild(nameEl);

        const subEl = document.createElement('div');
        subEl.className = 'text-[11px] text-gray-400 mt-0.5';
        const turnStatus = this.formatTurnStatus(
            room.turnOrderSet,
            room.round,
            room.activePlayerName
        );
        const connectedCount = room.players.filter((p) => p.isConnected).length;
        subEl.textContent = `${turnStatus} · ${connectedCount}/${room.players.length} online`;
        leftInfo.appendChild(subEl);

        header.appendChild(leftInfo);

        const actionBtn = document.createElement('button');
        actionBtn.type = 'button';
        if (matchingRejoin) {
            actionBtn.className =
                'px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex-shrink-0 transition-colors';
            actionBtn.textContent = 'Rejoin';
            actionBtn.addEventListener('click', () => {
                void this.rejoinKnownSession(
                    matchingRejoin.roomName,
                    matchingRejoin.displayName,
                    matchingRejoin.playerId
                );
            });
        } else {
            actionBtn.className =
                'px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex-shrink-0 transition-colors';
            actionBtn.textContent = 'Join Pod';
            actionBtn.addEventListener('click', () => {
                void this.joinRoomWithActiveDeck(room.roomName);
            });
        }
        header.appendChild(actionBtn);
        row.appendChild(header);

        // Players list with color dot & commander
        if (room.players.length > 0) {
            const playersWrap = document.createElement('div');
            playersWrap.className = 'flex flex-wrap gap-1.5';

            for (const p of room.players) {
                const pill = document.createElement('span');
                pill.className =
                    'inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-gray-800/90 border border-gray-700/80 text-[11px] ' +
                    (p.isConnected ? 'text-gray-200' : 'text-gray-500');

                const colorDot = document.createElement('span');
                colorDot.className = 'w-2 h-2 rounded-full flex-shrink-0';
                colorDot.style.backgroundColor = p.color || '#60a5fa';
                if (!p.isConnected) colorDot.style.opacity = '0.4';
                pill.appendChild(colorDot);

                const pText = document.createElement('span');
                pText.className = 'truncate max-w-[13rem]';
                const cmdSuffix =
                    p.commanders.length > 0
                        ? ` (${p.commanders[0].name})`
                        : '';
                pText.textContent = `${p.name}${cmdSuffix}${p.isConnected ? '' : ' · offline'}`;
                pill.appendChild(pText);

                playersWrap.appendChild(pill);
            }

            row.appendChild(playersWrap);
        }

        return row;
    }

    private formatTurnStatus(
        turnOrderSet: boolean,
        round: number,
        activePlayerName: string | null
    ): string {
        if (!turnOrderSet) return 'In Lobby';
        if (activePlayerName) {
            return `Round ${round} · ${activePlayerName}'s Turn`;
        }
        return `Round ${round}`;
    }

    private openQuickPasteDialog(pendingRoomToJoin?: string): void {
        this.deckEditor.openQuickPaste({
            joinRoomLabel: pendingRoomToJoin,
            onReady: async (adHoc, savedDeck) => {
                if (savedDeck) {
                    this.adHocDeck = null;
                    this.warmSavedDeckArt(savedDeck);
                } else {
                    this.adHocDeck = adHoc;
                    this.renderDecksSection();
                }

                if (pendingRoomToJoin) {
                    await this.joinRoomWithActiveDeck(pendingRoomToJoin);
                }
            },
        });
    }

    private async handleCreateOrJoinByInput(): Promise<void> {
        const roomName = this.roomInput?.value.trim() ?? '';
        if (!roomName) {
            this.roomInput?.focus();
            this.showMessage('Please enter a room name to create or join.');
            return;
        }
        await this.joinRoomWithActiveDeck(roomName);
    }

    private async joinRoomWithActiveDeck(roomName: string): Promise<void> {
        if (this.isBusyJoining) return;

        const displayName = this.displayNameInput?.value.trim() ?? '';
        if (!displayName) {
            this.displayNameInput?.focus();
            this.showMessage(
                'Please enter your display name in the top-right Player box first.'
            );
            return;
        }
        this.store.setPreferredDisplayName(displayName);

        const activeDeck = this.getActiveDeck();
        if (!activeDeck) {
            // Guide the player straight into pasting a deck and joining this room!
            this.openQuickPasteDialog(roomName);
            return;
        }

        this.isBusyJoining = true;
        try {
            await this.store.joinGameWithSpecs({
                roomName,
                displayName,
                commanders: activeDeck.commanders,
                library: activeDeck.library,
            });
            if (this.roomInput) this.roomInput.value = roomName;
            this.showGameScreen();
            this.onEnteredGame();
            this.showMessage(`Welcome to Vizzerdrix! Joined room: ${roomName}`);
        } catch (err) {
            const msg =
                err instanceof Error ? err.message : 'Failed to join room';
            this.showMessage(`Error joining room: ${msg}`);
        } finally {
            this.isBusyJoining = false;
        }
    }

    private async rejoinKnownSession(
        roomName: string,
        displayName: string,
        playerId: PlayerId
    ): Promise<void> {
        if (this.isBusyJoining) return;
        this.isBusyJoining = true;

        try {
            await this.store.rejoinGame({
                roomName,
                displayName,
                playerId,
            });
            if (this.roomInput) this.roomInput.value = roomName;
            if (this.displayNameInput && !this.displayNameInput.value.trim()) {
                this.displayNameInput.value = displayName;
            }
            this.showGameScreen();
            this.onEnteredGame();
            this.showMessage(
                `Welcome back to Vizzerdrix! Rejoined room: ${roomName}`
            );
        } catch (err) {
            const msg =
                err instanceof Error ? err.message : 'Unable to rejoin room';
            this.showMessage(`Could not rejoin ${roomName}: ${msg}`);
            void this.refreshLobby();
        } finally {
            this.isBusyJoining = false;
        }
    }

    private async handleManualRejoin(): Promise<void> {
        const roomName = this.roomInput?.value.trim() ?? '';
        const displayName = this.displayNameInput?.value.trim() ?? '';

        if (!roomName || !displayName) {
            this.showMessage(
                'Enter your Display Name (top right) and the Room Name above to rejoin an existing seat.'
            );
            return;
        }

        if (this.isBusyJoining) return;
        this.isBusyJoining = true;

        try {
            await this.store.rejoinGame({ roomName, displayName });
            this.store.setPreferredDisplayName(displayName);
            this.showGameScreen();
            this.onEnteredGame();
            this.showMessage(
                `Welcome back to Vizzerdrix! Rejoined room: ${roomName}`
            );
        } catch (err) {
            const msg =
                err instanceof Error ? err.message : 'Unable to rejoin room';
            this.showMessage(
                `Error rejoining game: ${msg}. Check your room and display name, or join as a new game.`
            );
        } finally {
            this.isBusyJoining = false;
        }
    }

    showJoinScreen(): void {
        if (this.joinUI) this.joinUI.style.display = '';
        if (this.gameUI) this.gameUI.style.display = 'none';
        this.renderDecksSection();
        void this.refreshLobby();
    }

    showGameScreen(): void {
        if (this.joinUI) this.joinUI.style.display = 'none';
        if (this.gameUI) this.gameUI.style.display = '';
    }

    private showLoadingModal(): void {
        if (!this.loadingModal) return;
        this.loadingModal.classList.remove('hidden');
        if (this.progressBar) this.progressBar.style.width = '0%';
        if (this.progressText) {
            this.progressText.textContent = 'Preparing to load cards...';
        }
        if (this.currentCardText) this.currentCardText.textContent = '';
    }

    private updateLoadingProgress(
        loaded: number,
        total: number,
        currentCard: string
    ): void {
        if (
            !this.loadingModal ||
            this.loadingModal.classList.contains('hidden')
        ) {
            return;
        }
        const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
        if (this.progressBar) this.progressBar.style.width = `${pct}%`;
        if (this.progressText) {
            this.progressText.textContent =
                total > 0
                    ? `Loading card metadata: ${loaded}/${total} (${pct}%)`
                    : 'Preparing to load cards...';
        }
        if (this.currentCardText) {
            const truncated =
                currentCard.length > 32
                    ? `${currentCard.slice(0, 32)}...`
                    : currentCard;
            this.currentCardText.textContent = currentCard
                ? `Resolving: ${truncated}`
                : '';
        }
    }

    private hideLoadingModal(): void {
        this.loadingModal?.classList.add('hidden');
    }
}
