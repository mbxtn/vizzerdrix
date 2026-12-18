import type { ClientStore } from '@client-core/clientStore';
import type { PlaceholderModal } from './placeholderModal';

export class OptionsModal {
    private readonly store: ClientStore;
    private readonly placeholderModal: PlaceholderModal;
    private readonly showMessage: (msg: string) => void;
    private readonly onLeftGame: () => void;

    private optionsBtn: HTMLElement | null;
    private modal: HTMLElement | null;
    private closeBtn: HTMLElement | null;
    private publicRoomToggleBtn: HTMLElement | null;
    private publicRoomStatusEl: HTMLElement | null;
    private pickTurnOrderBtn: HTMLElement | null;
    private createPlaceholderBtn: HTMLElement | null;
    private resetBtn: HTMLElement | null;
    private endGameBtn: HTMLElement | null;

    constructor(params: {
        store: ClientStore;
        placeholderModal: PlaceholderModal;
        showMessage: (msg: string) => void;
        onLeftGame: () => void;
    }) {
        this.store = params.store;
        this.placeholderModal = params.placeholderModal;
        this.showMessage = params.showMessage;
        this.onLeftGame = params.onLeftGame;

        this.optionsBtn = document.getElementById('options-btn');
        this.modal = document.getElementById('options-modal');
        this.closeBtn = document.getElementById('close-options-btn');
        this.publicRoomToggleBtn = document.getElementById(
            'public-room-toggle-btn'
        );
        this.publicRoomStatusEl = document.getElementById('public-room-status');
        this.pickTurnOrderBtn = document.getElementById('pick-turn-order-btn');
        this.createPlaceholderBtn = document.getElementById(
            'create-placeholder-btn'
        );
        this.resetBtn = document.getElementById('reset-btn-modal');
        this.endGameBtn = document.getElementById('end-game-btn');

        this.optionsBtn?.addEventListener('click', () => this.show());
        this.closeBtn?.addEventListener('click', () => this.hide());
        this.modal?.addEventListener('click', (e) => {
            if (e.target === this.modal) this.hide();
        });

        this.publicRoomToggleBtn?.addEventListener('click', () => {
            const game = this.store.getGame();
            if (!game) return;
            const nextPublic = !game.isPublic;
            this.store.dispatch({
                type: 'SET_ROOM_PUBLIC',
                isPublic: nextPublic,
            });
            this.syncRoomVisibilityPill();
        });

        this.store.subscribe(() => {
            this.syncRoomVisibilityPill();
        });

        this.pickTurnOrderBtn?.addEventListener('click', () => {
            this.store.dispatch({ type: 'PICK_TURN_ORDER' });
            this.hide();
            this.showMessage('Picked random turn order!');
        });

        this.createPlaceholderBtn?.addEventListener('click', () => {
            this.hide();
            this.placeholderModal.show();
        });

        this.resetBtn?.addEventListener('click', () => {
            const me = this.store.getMyPlayer();
            const tokenCount = me
                ? Object.values(me.cards).filter((c) => c.isToken).length
                : 0;
            const cmdCount = me
                ? Object.values(me.cards).filter((c) => c.isCommander).length
                : 0;

            this.store.dispatch({ type: 'RESET_PLAYER' });
            this.hide();

            let msg = 'Your cards have been shuffled into your library!';
            if (cmdCount > 0) {
                msg += ` ${cmdCount} commander${cmdCount > 1 ? 's' : ''} returned to command zone.`;
            }
            if (tokenCount > 0) {
                msg += ` Removed ${tokenCount} temporary card${tokenCount > 1 ? 's' : ''}.`;
            }
            this.showMessage(msg);
        });

        this.endGameBtn?.addEventListener('click', () => {
            this.hide();
            void this.store.leaveGame().then(() => {
                this.onLeftGame();
            });
        });
    }

    show(): void {
        this.syncRoomVisibilityPill();
        this.modal?.classList.remove('hidden');
    }

    hide(): void {
        this.modal?.classList.add('hidden');
    }

    private syncRoomVisibilityPill(): void {
        const isPublic = Boolean(this.store.getGame()?.isPublic);
        if (this.publicRoomStatusEl) {
            this.publicRoomStatusEl.textContent = isPublic ? 'On' : 'Off';
            this.publicRoomStatusEl.classList.toggle('bg-green-600', isPublic);
            this.publicRoomStatusEl.classList.toggle('bg-red-600', !isPublic);
        }
        if (this.publicRoomToggleBtn) {
            this.publicRoomToggleBtn.classList.toggle('bg-gray-700', isPublic);
            this.publicRoomToggleBtn.classList.toggle(
                'hover:bg-gray-600',
                isPublic
            );
            this.publicRoomToggleBtn.classList.toggle('bg-gray-600', !isPublic);
            this.publicRoomToggleBtn.classList.toggle(
                'hover:bg-gray-700',
                !isPublic
            );
        }
    }
}
