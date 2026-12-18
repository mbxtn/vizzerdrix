import type { ClientStore } from '@client-core/clientStore';
import type { CardId, PlayerId } from '@shared/types';
import type { InteractionModeController } from './interactionMode';

const SVG_NS = 'http://www.w3.org/2000/svg';

interface ScreenAnchor {
    x: number;
    y: number;
    isFallbackTab: boolean;
}

export class ArrowsOverlayView {
    private readonly store: ClientStore;
    private readonly interactionMode: InteractionModeController;
    private readonly isStackMinimized: () => boolean;
    private readonly svgEl: SVGSVGElement | null;
    private scrollRafPending = false;

    constructor(params: {
        store: ClientStore;
        interactionMode: InteractionModeController;
        isStackMinimized?: () => boolean;
    }) {
        this.store = params.store;
        this.interactionMode = params.interactionMode;
        this.isStackMinimized = params.isStackMinimized ?? (() => false);
        this.svgEl = document.getElementById(
            'arrows-svg-overlay'
        ) as SVGSVGElement | null;

        this.bindViewportListeners();
    }

    private bindViewportListeners(): void {
        const schedule = () => {
            if (this.scrollRafPending) return;
            this.scrollRafPending = true;
            requestAnimationFrame(() => {
                this.scrollRafPending = false;
                this.render();
            });
        };

        document.addEventListener('scroll', schedule, {
            capture: true,
            passive: true,
        });
        window.addEventListener('resize', schedule, { passive: true });

        // Reposition arrows smoothly on every frame of push-in sidebar transitions & layout changes
        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(() => schedule());
            for (const id of [
                'game-board-column',
                'battlefield-stage',
                'play-zones-container',
                'combat-lane-bar',
                'game-log-panel',
            ]) {
                const el = document.getElementById(id);
                if (el) ro.observe(el);
            }
        }

        document
            .getElementById('game-log-panel')
            ?.addEventListener('transitionend', schedule);
    }

    private centerOfElement(el: Element | null): { x: number; y: number } | null {
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 && rect.height <= 0) return null;
        return {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
        };
    }

    private findPlayerTabCenter(
        playerId: PlayerId
    ): { x: number; y: number } | null {
        const tab = document.querySelector(
            `[data-player-tab-id="${CSS.escape(playerId)}"]`
        );
        return this.centerOfElement(tab);
    }

    /**
     * Finds the on-screen visual anchor of a card across Stack Dock, Battlefield, Combat Lane,
     * Zone Browser, visible Zone Piles, Ghost Mode, or falls back to the owner's Player Tab.
     */
    private findCardAnchor(
        cardId: CardId,
        ownerId: PlayerId
    ): ScreenAnchor | null {
        const esc = CSS.escape(cardId);

        // 1. Card in Stack Dock (visible across all tabs)
        const stackEl = document.querySelector(
            `#stack-dock [data-stack-card-id="${esc}"]`
        );
        const stackPt = this.centerOfElement(stackEl);
        if (stackPt) return { ...stackPt, isFallbackTab: false };

        // 2. Real card on currently viewed Battlefield
        const bfEl = document.querySelector(
            `#play-zones-container .play-zone .card[data-id="${esc}"]:not([data-ghost="true"])`
        );
        const bfPt = this.centerOfElement(bfEl);
        if (bfPt) return { ...bfPt, isFallbackTab: false };

        // 3. Incoming Attacker card in Combat Lane
        const combatAtkEl = document.querySelector(
            `#combat-lane-bar [data-combat-attacker-card-id="${esc}"]`
        );
        const combatPt = this.centerOfElement(combatAtkEl);
        if (combatPt) return { ...combatPt, isFallbackTab: false };

        // 4. Card visible in open Zone Browser side panel or top of Command/Graveyard/Exile pile
        const anyCardEl = document.querySelector(
            `.card-zone-side-panel .card[data-id="${esc}"], #bottom-bar .card[data-id="${esc}"]`
        );
        const pileCardPt = this.centerOfElement(anyCardEl);
        if (pileCardPt) return { ...pileCardPt, isFallbackTab: false };

        // Check if card is inside viewed player's graveyard/exile/command pile (even if beneath top card)
        const game = this.store.getGame();
        const viewedId = this.store.getViewedPlayerId();
        if (game && viewedId === ownerId) {
            const c = game.players[ownerId]?.cards[cardId];
            if (c?.zone === 'graveyard') {
                const pt = this.centerOfElement(
                    document.getElementById('graveyard-pile')
                );
                if (pt) return { ...pt, isFallbackTab: false };
            } else if (c?.zone === 'exile') {
                const pt = this.centerOfElement(
                    document.getElementById('exile-pile')
                );
                if (pt) return { ...pt, isFallbackTab: false };
            } else if (c?.zone === 'command') {
                const pt = this.centerOfElement(
                    document.getElementById('command-pile')
                );
                if (pt) return { ...pt, isFallbackTab: false };
            }
        }

        // 5. Ghost Mode card on battlefield
        const ghostEl = document.querySelector(
            `#play-zones-container .play-zone .card[data-id="${esc}"][data-ghost="true"]`
        );
        const ghostPt = this.centerOfElement(ghostEl);
        if (ghostPt) return { ...ghostPt, isFallbackTab: false };

        // 6. Fallback to owner's Player Tab
        const tabPt = this.findPlayerTabCenter(ownerId);
        if (tabPt) return { ...tabPt, isFallbackTab: true };

        return null;
    }

    render(): void {
        const svg = this.svgEl;
        const game = this.store.getGame();
        const myId = this.store.getMyPlayerId();
        const viewedId = this.store.getViewedPlayerId();
        if (!svg) return;

        svg.innerHTML = '';
        if (!game || !myId || !viewedId) return;

        const defs = document.createElementNS(SVG_NS, 'defs');
        svg.appendChild(defs);
        const registeredMarkers = new Map<string, string>();

        const ensureMarker = (color: string): string => {
            const existing = registeredMarkers.get(color);
            if (existing) return existing;

            const id = `agy-arrow-${registeredMarkers.size + 1}`;
            const marker = document.createElementNS(SVG_NS, 'marker');
            marker.setAttribute('id', id);
            marker.setAttribute('viewBox', '0 0 10 10');
            marker.setAttribute('refX', '8.5');
            marker.setAttribute('refY', '5');
            marker.setAttribute('markerWidth', '6.5');
            marker.setAttribute('markerHeight', '6.5');
            marker.setAttribute('orient', 'auto-start-reverse');

            const path = document.createElementNS(SVG_NS, 'path');
            path.setAttribute('d', 'M 0 1.2 L 9.5 5 L 0 8.8 z');
            path.setAttribute('fill', color);
            marker.appendChild(path);
            defs.appendChild(marker);

            registeredMarkers.set(color, id);
            return id;
        };

        const drawCurvedArrow = (params: {
            x1: number;
            y1: number;
            x2: number;
            y2: number;
            color: string;
            dashed?: boolean;
            opacity?: number;
            curvatureSign?: 1 | -1;
        }) => {
            const dx = params.x2 - params.x1;
            const dy = params.y2 - params.y1;
            const dist = Math.hypot(dx, dy);
            if (dist < 14) return;

            const ux = dx / dist;
            const uy = dy / dist;

            // Start slightly off source center and stop ~6px short so arrowhead lands cleanly
            const sx = params.x1 + ux * 8;
            const sy = params.y1 + uy * 8;
            const ex = params.x2 - ux * 6;
            const ey = params.y2 - uy * 6;

            // Perpendicular control point for graceful arc
            const sign = params.curvatureSign ?? (dx >= 0 ? -1 : 1);
            const bow = Math.min(64, Math.max(18, dist * 0.16)) * sign;
            const mx = (sx + ex) / 2 - uy * bow;
            const my = (sy + ey) / 2 + ux * bow;
            const d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;

            // Dark halo underneath for high contrast over card art
            const halo = document.createElementNS(SVG_NS, 'path');
            halo.setAttribute('d', d);
            halo.setAttribute('fill', 'none');
            halo.setAttribute('stroke', 'rgba(15, 23, 42, 0.72)');
            halo.setAttribute('stroke-width', '5');
            halo.setAttribute('stroke-linecap', 'round');
            if (params.dashed) {
                halo.setAttribute('stroke-dasharray', '7 5');
            }
            if (params.opacity !== undefined) {
                halo.setAttribute('opacity', String(params.opacity));
            }
            svg.appendChild(halo);

            const fg = document.createElementNS(SVG_NS, 'path');
            fg.setAttribute('d', d);
            fg.setAttribute('fill', 'none');
            fg.setAttribute('stroke', params.color);
            fg.setAttribute('stroke-width', '2.6');
            fg.setAttribute('stroke-linecap', 'round');
            fg.setAttribute(
                'marker-end',
                `url(#${ensureMarker(params.color)})`
            );
            if (params.dashed) {
                fg.setAttribute('stroke-dasharray', '7 5');
            }
            if (params.opacity !== undefined) {
                fg.setAttribute('opacity', String(params.opacity));
            }
            svg.appendChild(fg);
        };

        // 1. Target Arrows (`game.arrows`)
        const stackMinimized = this.isStackMinimized();
        for (const arrow of game.arrows ?? []) {
            if (stackMinimized) {
                const fromCard =
                    game.players[arrow.fromOwnerId]?.cards[arrow.fromCardId];
                const toCard =
                    arrow.to.kind === 'card'
                        ? game.players[arrow.to.ownerId]?.cards[arrow.to.cardId]
                        : undefined;
                if (fromCard?.zone === 'stack' || toCard?.zone === 'stack') {
                    continue;
                }
            }

            const fromAnchor = this.findCardAnchor(
                arrow.fromCardId,
                arrow.fromOwnerId
            );
            if (!fromAnchor) continue;

            let toAnchor: ScreenAnchor | null = null;
            if (arrow.to.kind === 'player') {
                const pt = this.findPlayerTabCenter(arrow.to.playerId);
                if (pt) toAnchor = { ...pt, isFallbackTab: false };
            } else {
                toAnchor = this.findCardAnchor(
                    arrow.to.cardId,
                    arrow.to.ownerId
                );
            }
            if (!toAnchor) continue;

            // Skip drawing tab-to-tab lines when BOTH source and target live on unviewed tabs
            if (fromAnchor.isFallbackTab && toAnchor.isFallbackTab) {
                continue;
            }

            const ownerColor =
                game.players[arrow.fromOwnerId]?.color ?? '#fbbf24';
            drawCurvedArrow({
                x1: fromAnchor.x,
                y1: fromAnchor.y,
                x2: toAnchor.x,
                y2: toAnchor.y,
                color: ownerColor,
                dashed: fromAnchor.isFallbackTab || toAnchor.isFallbackTab,
                opacity: 0.92,
            });
        }

        // 2. Combat Block Arrows (on Defender's board: Blocker on Battlefield -> Attacker in Combat Lane)
        const allCombat = Object.values(game.combat ?? {});
        const incomingAtViewed = allCombat.filter(
            (c) => c.defenderPlayerId === viewedId
        );
        for (const assignment of incomingAtViewed) {
            const atkEl = document.querySelector(
                `#combat-lane-bar [data-combat-attacker-card-id="${CSS.escape(assignment.attackerCardId)}"]`
            );
            const atkPt = this.centerOfElement(atkEl);
            if (!atkPt) continue;

            for (const bRef of assignment.blockerRefs) {
                const blkEl = document.querySelector(
                    `#play-zones-container .play-zone .card[data-id="${CSS.escape(bRef.cardId)}"]:not([data-ghost="true"])`
                );
                const blkPt = this.centerOfElement(blkEl);
                if (!blkPt) continue;

                drawCurvedArrow({
                    x1: blkPt.x,
                    y1: blkPt.y,
                    x2: atkPt.x,
                    y2: atkPt.y,
                    color: '#22d3ee', // cyan block line
                    opacity: 0.9,
                });
            }
        }

        // 3. Outgoing Attack-to-Tab Arrows (on Attacker's board when <= 8 attackers, or when hovered)
        const outgoingFromViewed = allCombat.filter(
            (c) => c.attackerOwnerId === viewedId
        );
        const hoveredId = this.store.getHoveredCardId();
        for (const assignment of outgoingFromViewed) {
            if (
                outgoingFromViewed.length > 8 &&
                hoveredId !== assignment.attackerCardId
            ) {
                continue;
            }
            const atkEl = document.querySelector(
                `#play-zones-container .play-zone .card[data-id="${CSS.escape(assignment.attackerCardId)}"]:not([data-ghost="true"])`
            );
            const atkPt = this.centerOfElement(atkEl);
            if (!atkPt) continue;

            let targetPt: { x: number; y: number } | null = null;
            if (assignment.defenderCardId) {
                const ghostDef = document.querySelector(
                    `#play-zones-container .play-zone .card[data-id="${CSS.escape(assignment.defenderCardId)}"]`
                );
                targetPt = this.centerOfElement(ghostDef);
            }
            if (!targetPt) {
                targetPt = this.findPlayerTabCenter(
                    assignment.defenderPlayerId
                );
            }
            if (!targetPt) continue;

            const defColor =
                game.players[assignment.defenderPlayerId]?.color ?? '#ef4444';
            drawCurvedArrow({
                x1: atkPt.x,
                y1: atkPt.y,
                x2: targetPt.x,
                y2: targetPt.y,
                color: defColor,
                dashed: true,
                opacity: hoveredId === assignment.attackerCardId ? 0.95 : 0.55,
            });
        }

        // 4. Live Rubber-Band Pointer Preview during Attack / Block / Target modes
        const mode = this.interactionMode.getMode();
        const pointer = this.interactionMode.getPointer();
        if (mode.kind !== 'idle' && pointer) {
            if (mode.kind === 'target') {
                const src = this.findCardAnchor(mode.fromCardId, myId);
                if (src) {
                    drawCurvedArrow({
                        x1: src.x,
                        y1: src.y,
                        x2: pointer.x,
                        y2: pointer.y,
                        color: '#fbbf24',
                        dashed: true,
                        opacity: 0.95,
                    });
                }
            } else if (mode.kind === 'attack') {
                for (const id of mode.attackerIds.slice(0, 6)) {
                    const src = this.findCardAnchor(id, myId);
                    if (src) {
                        drawCurvedArrow({
                            x1: src.x,
                            y1: src.y,
                            x2: pointer.x,
                            y2: pointer.y,
                            color: '#ef4444',
                            dashed: true,
                            opacity: 0.85,
                        });
                    }
                }
            } else if (mode.kind === 'block') {
                for (const id of mode.blockerIds.slice(0, 6)) {
                    const src = this.findCardAnchor(id, myId);
                    if (src) {
                        drawCurvedArrow({
                            x1: src.x,
                            y1: src.y,
                            x2: pointer.x,
                            y2: pointer.y,
                            color: '#22d3ee',
                            dashed: true,
                            opacity: 0.85,
                        });
                    }
                }
            }
        }
    }
}
