import type { ClientStore } from '@client-core/clientStore';
import type { CardId, CombatAssignment, PlayerId } from '@shared/types';
import {
    type CardRenderer,
    DRAG_MIME,
    type DragPayload,
} from './cardRenderer';
import type { InteractionModeController } from './interactionMode';
import type { MagnifyPreview } from './magnifyPreview';

export class CombatLaneView {
    private readonly store: ClientStore;
    private readonly cardRenderer: CardRenderer;
    private readonly magnifier: MagnifyPreview;
    private readonly interactionMode: InteractionModeController;
    private readonly barEl: HTMLElement | null;

    constructor(params: {
        store: ClientStore;
        cardRenderer: CardRenderer;
        magnifier: MagnifyPreview;
        interactionMode: InteractionModeController;
    }) {
        this.store = params.store;
        this.cardRenderer = params.cardRenderer;
        this.magnifier = params.magnifier;
        this.interactionMode = params.interactionMode;
        this.barEl = document.getElementById('combat-lane-bar');
    }

    /**
     * Handles mobile touch-drag drops onto an Incoming Attacker pod in `#combat-lane-bar`.
     */
    tryDropBlockerAtScreenPoint(
        cardId: CardId,
        clientX: number,
        clientY: number
    ): boolean {
        if (!this.barEl || this.barEl.classList.contains('hidden')) {
            return false;
        }
        const me = this.store.getMyPlayer();
        const card = me?.cards[cardId];
        if (!card || card.zone !== 'battlefield') return false;

        const pods = this.barEl.querySelectorAll<HTMLElement>(
            '[data-attacker-pod-id]'
        );
        for (const pod of pods) {
            const rect = pod.getBoundingClientRect();
            if (
                rect.width > 0 &&
                clientX >= rect.left &&
                clientX <= rect.right &&
                clientY >= rect.top &&
                clientY <= rect.bottom
            ) {
                const attackerId = pod.dataset.attackerPodId;
                if (attackerId) {
                    this.store.dispatch({
                        type: 'ASSIGN_BLOCKERS',
                        blockerCardIds: [cardId],
                        attackerCardId: attackerId,
                    });
                    return true;
                }
            }
        }
        return false;
    }

    render(): void {
        const bar = this.barEl;
        const game = this.store.getGame();
        const myId = this.store.getMyPlayerId();
        const viewedId = this.store.getViewedPlayerId();
        if (!bar || !game || !myId || !viewedId) return;

        const viewedPlayer = game.players[viewedId];
        if (!viewedPlayer) return;

        const allCombat = Object.values(game.combat ?? {});
        const incoming = allCombat.filter(
            (c) => c.defenderPlayerId === viewedId
        );
        const outgoing = allCombat.filter(
            (c) => c.attackerOwnerId === viewedId
        );

        if (incoming.length === 0 && outgoing.length === 0) {
            bar.classList.add('hidden');
            bar.innerHTML = '';
            return;
        }

        bar.classList.remove('hidden');
        bar.innerHTML = '';

        if (incoming.length > 0) {
            this.renderIncomingDefenderLane(
                bar,
                incoming,
                viewedId,
                viewedPlayer.name,
                myId
            );
        } else {
            this.renderOutgoingAttackerSummary(
                bar,
                outgoing,
                viewedId,
                viewedPlayer.name,
                myId
            );
        }
    }

    private renderIncomingDefenderLane(
        bar: HTMLElement,
        incoming: CombatAssignment[],
        viewedId: PlayerId,
        viewedName: string,
        myId: PlayerId
    ): void {
        const game = this.store.getGame()!;
        const me = this.store.getMyPlayer();
        const isMyBoard = viewedId === myId;
        const mySelectedBfIds = (me?.selectedCardIds ?? []).filter(
            (id) => me?.cards[id]?.zone === 'battlefield'
        );
        const mode = this.interactionMode.getMode();

        // Top header row
        const header = document.createElement('div');
        header.className =
            'flex flex-wrap items-center justify-between gap-2 mb-2';

        const left = document.createElement('div');
        left.className = 'flex flex-wrap items-center gap-2';

        const title = document.createElement('span');
        title.className =
            'text-xs font-bold uppercase tracking-wider text-red-300 flex items-center gap-1.5';
        title.textContent = `⚔ Incoming Attackers at ${isMyBoard ? 'You' : viewedName} (${incoming.length})`;
        left.appendChild(title);

        if (isMyBoard) {
            const hint = document.createElement('span');
            hint.className = 'text-[11px] text-gray-400';
            if (mode.kind === 'block') {
                hint.textContent =
                    '· Click an attacker below to assign block (Shift+Click to multi-block)';
            } else if (mySelectedBfIds.length > 0) {
                hint.textContent = `· Click an attacker below to block with your ${mySelectedBfIds.length} selected card${mySelectedBfIds.length === 1 ? '' : 's'}`;
            } else {
                hint.textContent =
                    '· Drag a creature onto an attacker (or select & click) to block';
            }
            left.appendChild(hint);
        }

        header.appendChild(left);

        const endCombatBtn = document.createElement('button');
        endCombatBtn.type = 'button';
        endCombatBtn.className =
            'px-2.5 py-0.5 rounded text-[11px] font-semibold bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-600 transition-colors';
        endCombatBtn.textContent = 'End Combat';
        endCombatBtn.addEventListener('click', () => {
            this.store.dispatch({ type: 'CLEAR_COMBAT' });
        });
        header.appendChild(endCombatBtn);
        bar.appendChild(header);

        // Horizontal scrollable pods for each incoming attacker
        const row = document.createElement('div');
        row.className = 'flex items-stretch gap-2.5 overflow-x-auto pb-1';

        for (const assignment of incoming) {
            const atkOwner = game.players[assignment.attackerOwnerId];
            const atkCard = atkOwner?.cards[assignment.attackerCardId];
            if (!atkOwner || !atkCard) continue;

            const canClickToBlock =
                mode.kind === 'block' ||
                (isMyBoard &&
                    mode.kind === 'idle' &&
                    mySelectedBfIds.length > 0);

            const pod = document.createElement('div');
            pod.dataset.attackerPodId = assignment.attackerCardId;
            pod.className =
                'flex-shrink-0 rounded-lg border p-2 flex items-center gap-2.5 min-w-[12.5rem] max-w-[17rem] transition-colors ' +
                (assignment.blockerRefs.length > 0
                    ? 'bg-gray-800/90 border-cyan-500/50'
                    : 'bg-red-950/30 border-red-500/40') +
                (canClickToBlock
                    ? ' cursor-pointer hover:border-cyan-300 hover:bg-gray-800'
                    : '');

            // Card thumbnail (target for SVG block arrows!)
            const cardEl = this.cardRenderer.createCardElement(atkCard, {
                location: 'panel',
                isInteractable: false,
                onClick: (e) => {
                    this.handleAttackerPodClick(e, assignment, mySelectedBfIds);
                },
            });
            cardEl.style.width = '50px';
            cardEl.style.borderColor = atkOwner.color;
            cardEl.dataset.combatAttackerCardId = assignment.attackerCardId;
            pod.appendChild(cardEl);

            // Attacker metadata & assigned blockers
            const metaCol = document.createElement('div');
            metaCol.className = 'flex-1 min-w-0 flex flex-col gap-1';

            const nameEl = document.createElement('div');
            nameEl.className = 'text-xs font-semibold text-white truncate';
            nameEl.textContent = atkCard.displayName || atkCard.name;
            metaCol.appendChild(nameEl);

            const fromEl = document.createElement('div');
            fromEl.className =
                'text-[10px] text-gray-400 flex items-center gap-1 truncate';
            const dot = document.createElement('span');
            dot.className = 'w-1.5 h-1.5 rounded-full flex-shrink-0';
            dot.style.backgroundColor = atkOwner.color;
            fromEl.appendChild(dot);

            const defCard = assignment.defenderCardId
                ? game.players[viewedId]?.cards[assignment.defenderCardId]
                : undefined;
            const targetSuffix = defCard
                ? ` → ${defCard.displayName || defCard.name}`
                : '';
            const fromTxt = document.createElement('span');
            fromTxt.className = 'truncate';
            fromTxt.textContent = `${atkOwner.name}${targetSuffix}`;
            fromEl.appendChild(fromTxt);
            metaCol.appendChild(fromEl);

            // Blocker pills
            const blockersWrap = document.createElement('div');
            blockersWrap.className = 'flex flex-wrap gap-1 mt-0.5';

            if (assignment.blockerRefs.length === 0) {
                const unblocked = document.createElement('span');
                unblocked.className =
                    'px-1.5 py-0.2 rounded text-[10px] font-semibold bg-red-500/20 text-red-300 border border-red-500/30';
                unblocked.textContent = canClickToBlock
                    ? 'Unblocked · Click to block'
                    : 'Unblocked';
                blockersWrap.appendChild(unblocked);
            } else {
                for (const bRef of assignment.blockerRefs) {
                    const bOwner = game.players[bRef.ownerId];
                    const bCard = bOwner?.cards[bRef.cardId];
                    if (!bCard) continue;

                    const bPill = document.createElement('span');
                    bPill.className =
                        'inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[10px] font-semibold bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 max-w-full';

                    const bTxt = document.createElement('span');
                    bTxt.className = 'truncate';
                    bTxt.textContent = `🛡 ${bCard.displayName || bCard.name}`;
                    bPill.appendChild(bTxt);

                    bPill.addEventListener('mouseenter', () => {
                        this.magnifier.show(bCard, false, {
                            anchorEl: bPill,
                            forceShow: true,
                        });
                    });
                    bPill.addEventListener('mouseleave', () => {
                        this.magnifier.hide();
                    });

                    if (bRef.ownerId === myId) {
                        const xBtn = document.createElement('button');
                        xBtn.type = 'button';
                        xBtn.className =
                            'text-cyan-300 hover:text-white font-bold leading-none';
                        xBtn.textContent = '×';
                        xBtn.title = 'Remove blocker';
                        xBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            this.store.dispatch({
                                type: 'REMOVE_BLOCKERS',
                                blockerCardIds: [bRef.cardId],
                                attackerCardId: assignment.attackerCardId,
                            });
                        });
                        bPill.appendChild(xBtn);
                    }

                    blockersWrap.appendChild(bPill);
                }
            }

            metaCol.appendChild(blockersWrap);
            pod.appendChild(metaCol);

            // Click & Drag-drop handlers on pod
            pod.addEventListener('click', (e) => {
                this.handleAttackerPodClick(e, assignment, mySelectedBfIds);
            });

            pod.addEventListener('dragover', (e) => {
                e.preventDefault();
                if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                pod.classList.add('ring-2', 'ring-cyan-400');
            });

            pod.addEventListener('dragleave', () => {
                pod.classList.remove('ring-2', 'ring-cyan-400');
            });

            pod.addEventListener('drop', (e) => {
                e.preventDefault();
                e.stopPropagation();
                pod.classList.remove('ring-2', 'ring-cyan-400');

                const raw = e.dataTransfer?.getData(DRAG_MIME);
                if (!raw) return;
                try {
                    const payload = JSON.parse(raw) as DragPayload;
                    const liveMe = this.store.getMyPlayer();
                    const validBlockerIds = (payload.cardIds ?? []).filter(
                        (id) => liveMe?.cards[id]?.zone === 'battlefield'
                    );
                    if (validBlockerIds.length > 0) {
                        this.store.dispatch({
                            type: 'ASSIGN_BLOCKERS',
                            blockerCardIds: validBlockerIds,
                            attackerCardId: assignment.attackerCardId,
                            additive: e.shiftKey,
                        });
                    }
                } catch {
                    // Ignore malformed drag payload
                }
            });

            row.appendChild(pod);
        }

        bar.appendChild(row);
    }

    private handleAttackerPodClick(
        e: MouseEvent | TouchEvent,
        assignment: CombatAssignment,
        mySelectedBfIds: CardId[]
    ): void {
        const shiftKey = 'shiftKey' in e && e.shiftKey;
        const mode = this.interactionMode.getMode();

        if (mode.kind === 'target') {
            e.stopPropagation();
            this.interactionMode.completeTargetOnCard(
                assignment.attackerCardId,
                assignment.attackerOwnerId
            );
            return;
        }

        if (mode.kind === 'block') {
            e.stopPropagation();
            this.interactionMode.completeBlockOnAttacker(
                assignment.attackerCardId,
                shiftKey
            );
            return;
        }

        if (
            this.store.isViewingOwnZones() &&
            mode.kind === 'idle' &&
            mySelectedBfIds.length > 0
        ) {
            e.stopPropagation();
            this.store.dispatch({
                type: 'ASSIGN_BLOCKERS',
                blockerCardIds: mySelectedBfIds,
                attackerCardId: assignment.attackerCardId,
                additive: shiftKey,
            });
        }
    }

    private renderOutgoingAttackerSummary(
        bar: HTMLElement,
        outgoing: CombatAssignment[],
        viewedId: PlayerId,
        viewedName: string,
        myId: PlayerId
    ): void {
        const game = this.store.getGame()!;
        const isMyBoard = viewedId === myId;
        const me = this.store.getMyPlayer();
        const mySelectedBfIds = (me?.selectedCardIds ?? []).filter(
            (id) => me?.cards[id]?.zone === 'battlefield'
        );

        const row = document.createElement('div');
        row.className = 'flex flex-wrap items-center justify-between gap-2';

        const left = document.createElement('div');
        left.className = 'flex flex-wrap items-center gap-2';

        const title = document.createElement('span');
        title.className =
            'text-xs font-bold uppercase tracking-wider text-amber-300';
        title.textContent = `⚔ ${isMyBoard ? 'You are' : `${viewedName} is`} Attacking (${outgoing.length})`;
        left.appendChild(title);

        // Group by defender player so anyone can click a chip to jump straight to that defender's board!
        const byDefender = new Map<
            PlayerId,
            { total: number; unblocked: number }
        >();
        for (const c of outgoing) {
            const cur = byDefender.get(c.defenderPlayerId) ?? {
                total: 0,
                unblocked: 0,
            };
            cur.total++;
            if (c.blockerRefs.length === 0) cur.unblocked++;
            byDefender.set(c.defenderPlayerId, cur);
        }

        for (const [defId, stats] of byDefender.entries()) {
            const defPlayer = game.players[defId];
            if (!defPlayer) continue;

            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className =
                'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-gray-800 hover:bg-gray-700 border border-gray-600 text-[11px] text-gray-200 transition-colors';
            chip.title = `Click to view ${defPlayer.name}'s battlefield`;

            const dot = document.createElement('span');
            dot.className = 'w-2 h-2 rounded-full';
            dot.style.backgroundColor = defPlayer.color;
            chip.appendChild(dot);

            const txt = document.createElement('span');
            txt.textContent = `→ ${defPlayer.name}: ${stats.total} (${stats.unblocked} unblocked)`;
            chip.appendChild(txt);

            chip.addEventListener('click', () => {
                this.store.setViewedPlayerId(defId);
            });
            left.appendChild(chip);
        }

        row.appendChild(left);

        const right = document.createElement('div');
        right.className = 'flex items-center gap-2';

        if (isMyBoard && mySelectedBfIds.length > 0) {
            const addAtkBtn = document.createElement('button');
            addAtkBtn.type = 'button';
            addAtkBtn.className =
                'px-2.5 py-0.5 rounded text-[11px] font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors';
            addAtkBtn.textContent = `+ Attack with Selected (${mySelectedBfIds.length})`;
            addAtkBtn.addEventListener('click', () => {
                this.interactionMode.startAttackMode(mySelectedBfIds);
            });
            right.appendChild(addAtkBtn);
        }

        const endCombatBtn = document.createElement('button');
        endCombatBtn.type = 'button';
        endCombatBtn.className =
            'px-2.5 py-0.5 rounded text-[11px] font-semibold bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-600 transition-colors';
        endCombatBtn.textContent = 'End Combat';
        endCombatBtn.addEventListener('click', () => {
            this.store.dispatch({ type: 'CLEAR_COMBAT' });
        });
        right.appendChild(endCombatBtn);

        row.appendChild(right);
        bar.appendChild(row);
    }
}
