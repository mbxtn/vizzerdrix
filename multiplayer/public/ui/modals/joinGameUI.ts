import type { ClientStore } from '@client-core/clientStore';
import { parseDecklist } from '@client-core/deckParser';
import type { DeckArtPreloader } from '../../services/deckArtPreloader';
import { CommanderSelectionModal } from './commanderSelectionModal';

export class JoinGameUI {
    private readonly store: ClientStore;
    private readonly preloader?: DeckArtPreloader;
    private readonly commanderModal: CommanderSelectionModal;
    private readonly showMessage: (msg: string) => void;

    private joinUI: HTMLElement | null;
    private gameUI: HTMLElement | null;
    private joinBtn: HTMLButtonElement | null;
    private rejoinBtn: HTMLButtonElement | null;
    private roomInput: HTMLInputElement | null;
    private displayNameInput: HTMLInputElement | null;
    private decklistInput: HTMLTextAreaElement | null;

    private loadingModal: HTMLElement | null;
    private progressBar: HTMLElement | null;
    private progressText: HTMLElement | null;
    private currentCardText: HTMLElement | null;

    constructor(params: {
        store: ClientStore;
        preloader?: DeckArtPreloader;
        showMessage: (msg: string) => void;
        onEnteredGame: () => void;
    }) {
        this.store = params.store;
        this.preloader = params.preloader;
        this.showMessage = params.showMessage;

        this.joinUI = document.getElementById('join-ui');
        this.gameUI = document.getElementById('game-ui');
        this.joinBtn = document.getElementById(
            'join-btn'
        ) as HTMLButtonElement | null;
        this.rejoinBtn = document.getElementById(
            'rejoin-btn'
        ) as HTMLButtonElement | null;
        this.roomInput = document.getElementById(
            'room-input'
        ) as HTMLInputElement | null;
        this.displayNameInput = document.getElementById(
            'display-name-input'
        ) as HTMLInputElement | null;
        this.decklistInput = document.getElementById(
            'decklist-input'
        ) as HTMLTextAreaElement | null;

        this.loadingModal = document.getElementById('loading-modal');
        this.progressBar = document.getElementById('loading-progress-bar');
        this.progressText = document.getElementById('loading-progress-text');
        this.currentCardText = document.getElementById('loading-current-card');

        this.commanderModal = new CommanderSelectionModal({
            store: this.store,
            showMessage: this.showMessage,
            onJoined: () => {
                this.showGameScreen();
                params.onEnteredGame();
            },
        });

        this.prefillSavedSession();
        this.joinBtn?.addEventListener('click', () => void this.handleJoin());
        this.rejoinBtn?.addEventListener('click', () => void this.handleRejoin());
    }

    private prefillSavedSession(): void {
        const saved = this.store.getSavedSession();
        if (!saved) return;
        if (this.roomInput) this.roomInput.value = saved.roomName;
        if (this.displayNameInput) {
            this.displayNameInput.value = saved.displayName;
        }
    }

    private async handleJoin(): Promise<void> {
        const roomName = this.roomInput?.value.trim() ?? '';
        const displayName = this.displayNameInput?.value.trim() ?? '';
        const rawDeck = this.decklistInput?.value ?? '';

        const parsed = parseDecklist(rawDeck);

        if (!roomName || !displayName || parsed.flatCards.length === 0) {
            this.showMessage(
                'Please enter a room name, display name, and at least one card in your decklist.'
            );
            return;
        }

        this.showLoadingModal();
        try {
            await this.store.scryfall.loadByNames(
                parsed.entries.map((e) => e.queryName),
                (loaded, total, current) => {
                    this.updateLoadingProgress(loaded, total, current);
                }
            );
        } catch {
            this.showMessage(
                'Some card images failed to load. Continuing with text placeholders.'
            );
        } finally {
            this.hideLoadingModal();
        }

        // Immediately begin streaming & pre-decoding deck card images in the background
        // while the player selects their commander(s)!
        this.preloader?.preloadDeckQueryNames(
            parsed.entries.map((e) => e.queryName)
        );

        this.commanderModal.show(parsed, roomName, displayName);
    }

    private async handleRejoin(): Promise<void> {
        const roomName = this.roomInput?.value.trim() ?? '';
        const displayName = this.displayNameInput?.value.trim() ?? '';

        if (!roomName || !displayName) {
            this.showMessage(
                'Please enter both room name and display name to rejoin.'
            );
            return;
        }

        try {
            await this.store.rejoinGame({ roomName, displayName });
            this.showGameScreen();
            this.showMessage(
                `Welcome back to Vizzerdrix! Rejoined room: ${roomName}`
            );
        } catch (err) {
            const msg =
                err instanceof Error ? err.message : 'Unable to rejoin room';
            this.showMessage(
                `Error rejoining game: ${msg}. You may need to create a new game.`
            );
        }
    }

    showJoinScreen(): void {
        this.prefillSavedSession();
        if (this.joinUI) this.joinUI.style.display = '';
        if (this.gameUI) this.gameUI.style.display = 'none';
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
        if (!this.loadingModal || this.loadingModal.classList.contains('hidden')) {
            return;
        }
        const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
        if (this.progressBar) this.progressBar.style.width = `${pct}%`;
        if (this.progressText) {
            this.progressText.textContent =
                total > 0
                    ? `Loading card images: ${loaded}/${total} (${pct}%)`
                    : 'Preparing to load cards...';
        }
        if (this.currentCardText) {
            const truncated =
                currentCard.length > 32
                    ? `${currentCard.slice(0, 32)}...`
                    : currentCard;
            this.currentCardText.textContent = currentCard
                ? `Loading: ${truncated}`
                : '';
        }
    }

    private hideLoadingModal(): void {
        this.loadingModal?.classList.add('hidden');
    }
}
