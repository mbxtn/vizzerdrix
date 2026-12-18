import type { ClientStore, StoreChangeMeta } from '@client-core/clientStore';
import type { PlayerId } from '@shared/types';
import { DRAG_MIME, type DragPayload } from './cardRenderer';
import type { InteractionModeController } from './interactionMode';
import type { SettingsManager } from './modals/settingsManager';

export class PlayerTabsBar {
    private readonly store: ClientStore;
    private readonly settings: SettingsManager;
    private readonly interactionMode: InteractionModeController;

    private readonly tabsEl: HTMLElement | null;
    private readonly endTurnBtn: HTMLButtonElement | null;
    private readonly turnIndicatorEl: HTMLElement | null;
    private readonly currentPlayerNameEl: HTMLElement | null;

    // Tab hover preview state
    private isHoverPreviewing = false;
    private originalViewedId: PlayerId | null = null;
    private hoverTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(
        store: ClientStore,
        settings: SettingsManager,
        interactionMode: InteractionModeController
    ) {
        this.store = store;
        this.settings = settings;
        this.interactionMode = interactionMode;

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

        const allCombat = Object.values(game.combat ?? {});
        const mode = this.interactionMode.getMode();

        for (const pid of orderedIds) {
            const p = game.players[pid];
            if (!p) continue;

            const isAttackableOpponent =
                mode.kind === 'attack' && pid !== myId;
            const outgoingAttacks = allCombat.filter(
                (c) => c.attackerOwnerId === pid
            ).length;
            const incomingAttacks = allCombat.filter(
                (c) => c.defenderPlayerId === pid
            ).length;

            const btn = document.createElement('button');
            btn.dataset.playerTabId = pid;
            btn.className =
                'px-3 py-1.5 text-sm font-medium rounded-md transition-colors flex items-center gap-2 ' +
                (pid === viewedId
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-700 hover:bg-gray-600 text-gray-200');

            if (isAttackableOpponent) {
                btn.classList.add(
                    'ring-2',
                    'ring-red-400',
                    'cursor-crosshair'
                );
            } else if (activeTurnId === pid) {
                btn.classList.add('ring-2', 'ring-yellow-400');
            }
            if (!p.isConnected) {
                btn.classList.add('opacity-60');
            }

            const colorDot = document.createElement('span');
            colorDot.className = 'w-2 h-2 rounded-full flex-shrink-0';
            colorDot.style.backgroundColor = p.color;
            btn.appendChild(colorDot);

            const nameSpan = document.createElement('span');
            nameSpan.textContent =
                (pid === myId ? `${p.name} (you)` : p.name) +
                (p.isConnected ? '' : ' [offline]');

            const stats = document.createElement('div');
            stats.className = 'flex items-center gap-1.5';

            if (outgoingAttacks > 0) {
                const atkBadge = document.createElement('span');
                atkBadge.className =
                    'px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-amber-500/25 text-amber-200 border border-amber-400/50';
                atkBadge.textContent = `⚔ ${outgoingAttacks}`;
                atkBadge.title = `${p.name} is attacking with ${outgoingAttacks} creature${outgoingAttacks === 1 ? '' : 's'}`;
                stats.appendChild(atkBadge);
            }

            if (incomingAttacks > 0) {
                const defBadge = document.createElement('span');
                defBadge.className =
                    'px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-red-600 text-white shadow animate-pulse';
                defBadge.textContent = `🛡 ${incomingAttacks}`;
                defBadge.title = `${incomingAttacks} creature${incomingAttacks === 1 ? '' : 's'} attacking ${p.name}`;
                stats.appendChild(defBadge);
            }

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

            // Extra inline pills during Attack / Target modes
            if (isAttackableOpponent) {
                const atkChip = document.createElement('span');
                atkChip.className =
                    'px-1.5 py-0.5 rounded bg-red-600 text-white text-[10px] font-bold uppercase';
                atkChip.textContent = '⚔ Attack';
                btn.appendChild(atkChip);

                if (pid !== viewedId) {
                    const peekChip = document.createElement('span');
                    peekChip.className =
                        'px-1.5 py-0.5 rounded bg-gray-900/70 hover:bg-gray-900 text-gray-200 text-[10px] border border-gray-500';
                    peekChip.textContent = 'View Board';
                    peekChip.title =
                        "Switch to this player's board (e.g. to attack a Planeswalker)";
                    peekChip.addEventListener('click', (e) => {
                        e.stopPropagation();
                        this.cancelHoverPreview();
                        this.store.setViewedPlayerId(pid);
                    });
                    btn.appendChild(peekChip);
                }
            } else if (mode.kind === 'target') {
                const targetPlayerChip = document.createElement('span');
                targetPlayerChip.className =
                    'px-1.5 py-0.5 rounded bg-amber-500 hover:bg-amber-400 text-gray-950 text-[10px] font-bold transition-colors';
                targetPlayerChip.textContent = '🎯 Player';
                targetPlayerChip.title = `Target player ${p.name}`;
                targetPlayerChip.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.interactionMode.completeTargetOnPlayer(pid);
                });
                btn.appendChild(targetPlayerChip);
            }

            btn.addEventListener('click', (e) => {
                if (
                    this.interactionMode.getMode().kind === 'attack' &&
                    pid !== myId
                ) {
                    e.stopPropagation();
                    this.interactionMode.completeAttackOnPlayer(
                        pid,
                        e.shiftKey
                    );
                    return;
                }
                this.cancelHoverPreview();
                this.store.setViewedPlayerId(pid);
            });

            // Drag & drop owned battlefield creatures directly onto an opponent's Player Tab to declare attack!
            if (pid !== myId) {
                btn.addEventListener('dragover', (e) => {
                    e.preventDefault();
                    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                    btn.classList.add('ring-2', 'ring-red-400');
                });
                btn.addEventListener('dragleave', () => {
                    if (this.interactionMode.getMode().kind !== 'attack') {
                        btn.classList.remove('ring-red-400');
                        if (activeTurnId !== pid) {
                            btn.classList.remove('ring-2');
                        }
                    }
                });
                btn.addEventListener('drop', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const raw = e.dataTransfer?.getData(DRAG_MIME);
                    if (!raw) return;
                    try {
                        const payload = JSON.parse(raw) as DragPayload;
                        const liveMe = this.store.getMyPlayer();
                        const validAttackers = (payload.cardIds ?? []).filter(
                            (id) => liveMe?.cards[id]?.zone === 'battlefield'
                        );
                        if (validAttackers.length > 0) {
                            this.store.dispatch({
                                type: 'DECLARE_ATTACKERS',
                                attackerCardIds: validAttackers,
                                defenderPlayerId: pid,
                                tapAttackers: !e.shiftKey,
                            });
                        }
                    } catch {
                        // Ignore malformed drag payload
                    }
                });
            }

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
