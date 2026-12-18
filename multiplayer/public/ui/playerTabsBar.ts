import type { ClientStore, StoreChangeMeta } from '@client-core/clientStore';
import type { PlayerId } from '@shared/types';
import type { SettingsManager } from './modals/settingsManager';

export class PlayerTabsBar {
    private readonly store: ClientStore;
    private readonly settings: SettingsManager;

    private readonly tabsEl: HTMLElement | null;
    private readonly endTurnBtn: HTMLButtonElement | null;
    private readonly turnIndicatorEl: HTMLElement | null;
    private readonly currentPlayerNameEl: HTMLElement | null;

    // Tab hover preview state
    private isHoverPreviewing = false;
    private originalViewedId: PlayerId | null = null;
    private hoverTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(store: ClientStore, settings: SettingsManager) {
        this.store = store;
        this.settings = settings;

        this.tabsEl = document.getElementById('player-tabs');
        this.endTurnBtn = document.getElementById(
            'end-turn-btn'
        ) as HTMLButtonElement | null;
        this.turnIndicatorEl = document.getElementById('turn-indicator');
        this.currentPlayerNameEl = document.getElementById(
            'current-player-name'
        );

        this.bindEvents();
    }

    handleTurnReactions(meta: StoreChangeMeta): void {
        if (
            meta.activeTurnChanged &&
            meta.activeTurnPlayerId &&
            this.settings.get('isAutoFocusEnabled')
        ) {
            this.cancelHoverPreview();
            this.store.setViewedPlayerId(meta.activeTurnPlayerId);
        }

        if (meta.becameMyTurn && this.settings.get('isAutoUntapEnabled')) {
            const me = this.store.getMyPlayer();
            if (me) {
                const tappedIds = me.zones.battlefield.filter(
                    (id) => me.cards[id]?.tapped
                );
                if (tappedIds.length > 0) {
                    this.store.dispatch({
                        type: 'TAP_CARDS',
                        cardIds: tappedIds,
                        tapped: false,
                    });
                }
            }
        }
    }

    render(): void {
        const tabsEl = this.tabsEl;
        const game = this.store.getGame();
        const myId = this.store.getMyPlayerId();
        const viewedId = this.store.getViewedPlayerId();
        if (!tabsEl || !game || !myId) return;

        tabsEl.innerHTML = '';

        // Order tabs by turnOrder if set, otherwise by seatIndex
        const orderedIds: PlayerId[] = game.turnOrderSet
            ? game.turnOrder.filter((id) => Boolean(game.players[id]))
            : Object.values(game.players)
                  .sort((a, b) => a.seatIndex - b.seatIndex)
                  .map((p) => p.id);

        // Include any newly joined players not yet in turnOrder
        for (const pid of Object.keys(game.players)) {
            if (!orderedIds.includes(pid)) orderedIds.push(pid);
        }

        const activeTurnId = game.turnOrderSet
            ? game.turnOrder[game.currentTurnIndex] ?? null
            : null;

        for (const pid of orderedIds) {
            const p = game.players[pid];
            if (!p) continue;

            const btn = document.createElement('button');
            btn.className =
                'px-3 py-1.5 text-sm font-medium rounded-md transition-colors flex items-center gap-2 ' +
                (pid === viewedId
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-700 hover:bg-gray-600 text-gray-200');

            if (activeTurnId === pid) {
                btn.classList.add('ring-2', 'ring-yellow-400');
            }
            if (!p.isConnected) {
                btn.classList.add('opacity-60');
            }

            const nameSpan = document.createElement('span');
            nameSpan.textContent =
                (pid === myId ? `${p.name} (you)` : p.name) +
                (p.isConnected ? '' : ' [offline]');

            const stats = document.createElement('div');
            stats.className = 'flex items-center gap-2';

            const lifeWrap = document.createElement('div');
            lifeWrap.className = 'flex items-center gap-1';
            const heartImg = document.createElement('img');
            heartImg.src = './icons/heart.svg';
            heartImg.alt = 'Life';
            heartImg.className = 'w-3.5 h-3.5';
            const lifeTxt = document.createElement('span');
            lifeTxt.className = 'text-xs font-bold';
            lifeTxt.textContent = String(p.life);
            lifeWrap.appendChild(heartImg);
            lifeWrap.appendChild(lifeTxt);

            const handWrap = document.createElement('div');
            handWrap.className = 'flex items-center gap-1';
            const cardImg = document.createElement('img');
            cardImg.src = './icons/playing_card.svg';
            cardImg.alt = 'Hand';
            cardImg.className = 'w-3.5 h-3.5';
            const handTxt = document.createElement('span');
            handTxt.className = 'text-xs';
            handTxt.textContent = String(p.zones.hand.length);
            handWrap.appendChild(cardImg);
            handWrap.appendChild(handTxt);

            stats.appendChild(lifeWrap);
            stats.appendChild(handWrap);

            btn.appendChild(nameSpan);
            btn.appendChild(stats);

            btn.addEventListener('click', () => {
                this.cancelHoverPreview();
                this.store.setViewedPlayerId(pid);
            });

            btn.addEventListener('mouseenter', () => {
                if (
                    !this.settings.get('isTabHoverPreviewEnabled') ||
                    pid === this.store.getViewedPlayerId()
                ) {
                    return;
                }
                if (this.hoverTimer) clearTimeout(this.hoverTimer);
                if (!this.isHoverPreviewing) {
                    this.originalViewedId = this.store.getViewedPlayerId();
                    this.isHoverPreviewing = true;
                }
                this.hoverTimer = setTimeout(() => {
                    this.store.setViewedPlayerId(pid);
                }, 150);
            });

            tabsEl.appendChild(btn);
        }

        // Turn controls
        if (game.turnOrderSet && activeTurnId && game.players[activeTurnId]) {
            const activePlayer = game.players[activeTurnId];
            if (this.turnIndicatorEl) {
                this.turnIndicatorEl.style.display = 'block';
            }
            if (this.currentPlayerNameEl) {
                const who = activeTurnId === myId ? 'You' : activePlayer.name;
                this.currentPlayerNameEl.textContent = `${who} (Turn ${game.round})`;
            }
            if (this.endTurnBtn) {
                const isMyTurn = activeTurnId === myId;
                this.endTurnBtn.style.display = isMyTurn ? 'block' : 'none';
            }
        } else {
            if (this.turnIndicatorEl) {
                this.turnIndicatorEl.style.display = 'none';
            }
            if (this.endTurnBtn) {
                this.endTurnBtn.style.display = 'none';
            }
        }
    }

    private bindEvents(): void {
        this.tabsEl?.addEventListener('mouseleave', () => {
            if (!this.isHoverPreviewing) return;
            if (this.hoverTimer) {
                clearTimeout(this.hoverTimer);
                this.hoverTimer = null;
            }
            setTimeout(() => {
                if (this.isHoverPreviewing && this.originalViewedId) {
                    const restore = this.originalViewedId;
                    this.cancelHoverPreview();
                    this.store.setViewedPlayerId(restore);
                }
            }, 100);
        });

        this.endTurnBtn?.addEventListener('click', () => {
            if (!this.endTurnBtn) return;
            this.endTurnBtn.disabled = true;
            this.store.dispatch({ type: 'END_TURN' });
            setTimeout(() => {
                if (this.endTurnBtn) this.endTurnBtn.disabled = false;
            }, 600);
        });
    }

    private cancelHoverPreview(): void {
        if (this.hoverTimer) {
            clearTimeout(this.hoverTimer);
            this.hoverTimer = null;
        }
        this.isHoverPreviewing = false;
        this.originalViewedId = null;
    }
}
