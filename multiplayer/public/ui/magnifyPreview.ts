import type { ScryfallClient } from '@client-core/scryfallClient';
import { CARD_ASPECT_RATIO, type CardState } from '@shared/types';
import type { ImageResizer } from '../services/imageResizer';
import type { SettingsManager } from './modals/settingsManager';

export interface MagnifyShowOptions {
    /** DOM element being hovered so the preview avoids covering it and docks beside panels cleanly. */
    anchorEl?: HTMLElement | null;
    /** Always show preview even when global battlefield Magnify is toggled off (used for miniature Stack/Combat cards & chips). */
    forceShow?: boolean;
}

interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

function rectToBox(r: DOMRect, pad = 0): Box {
    return {
        left: r.left - pad,
        top: r.top - pad,
        right: r.right + pad,
        bottom: r.bottom + pad,
    };
}

function overlapArea(a: Box, b: Box): number {
    const xOverlap = Math.max(
        0,
        Math.min(a.right, b.right) - Math.max(a.left, b.left)
    );
    const yOverlap = Math.max(
        0,
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
    );
    return xOverlap * yOverlap;
}

function clamp(val: number, min: number, max: number): number {
    if (max < min) return min;
    return Math.min(max, Math.max(min, val));
}

export class MagnifyPreview {
    private readonly scryfall: ScryfallClient;
    private readonly resizer: ImageResizer;
    private readonly settings: SettingsManager;
    private previewEl: HTMLElement | null = null;
    private activeCardId: string | null = null;
    private activeAnchorEl: HTMLElement | null = null;
    private activeForceShow = false;

    constructor(
        scryfall: ScryfallClient,
        resizer: ImageResizer,
        settings: SettingsManager
    ) {
        this.scryfall = scryfall;
        this.resizer = resizer;
        this.settings = settings;
    }

    isShowingCard(cardId: string): boolean {
        return this.previewEl !== null && this.activeCardId === cardId;
    }

    getActiveOptions(): MagnifyShowOptions {
        return {
            anchorEl: this.activeAnchorEl,
            forceShow: this.activeForceShow,
        };
    }

    private getVisibleObstacleBox(el: HTMLElement | null, pad = 8): Box | null {
        if (!el || el.classList.contains('hidden')) return null;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        if (rect.left >= window.innerWidth - 4 || rect.right <= 4) return null;
        return rectToBox(rect, pad);
    }

    private computeBestPosition(
        previewWidth: number,
        previewHeight: number,
        anchorEl: HTMLElement | null
    ): { left: number; top: number } {
        const margin = 14;
        const maxLeft = Math.max(margin, window.innerWidth - previewWidth - margin);
        const maxTop = Math.max(margin, window.innerHeight - previewHeight - margin);

        const playZone = document.getElementById('play-zones-container');
        const stageRect = playZone
            ? playZone.getBoundingClientRect()
            : new DOMRect(0, 0, window.innerWidth, window.innerHeight);

        const stackDockEl = document.getElementById('stack-dock');
        const sidePanelEl = document.querySelector(
            '.card-zone-side-panel'
        ) as HTMLElement | null;
        const combatLaneEl = document.getElementById('combat-lane-bar');
        const revealTrayEl = document.getElementById('hand-reveal-tray');
        const topHudEl = document.getElementById('top-hud-controls');

        const stackBox = this.getVisibleObstacleBox(stackDockEl, 8);
        const sidePanelBox = this.getVisibleObstacleBox(sidePanelEl, 8);
        const combatBox = this.getVisibleObstacleBox(combatLaneEl, 6);
        const revealBox = this.getVisibleObstacleBox(revealTrayEl, 8);
        const topHudBox = this.getVisibleObstacleBox(topHudEl, 6);

        const anchorRect =
            anchorEl && anchorEl.isConnected
                ? anchorEl.getBoundingClientRect()
                : null;
        const anchorBox =
            anchorRect && anchorRect.width > 0
                ? rectToBox(anchorRect, 10)
                : null;

        const candidates: Array<{ left: number; top: number }> = [];
        const stageTopClearOfHud = topHudBox
            ? Math.max(stageRect.top + 14, topHudBox.bottom + 6)
            : stageRect.top + 14;

        // 1. Contextual adjacent docking when hovering miniature cards inside panels/docks
        if (anchorEl && anchorRect) {
            if (stackDockEl && stackDockEl.contains(anchorEl) && stackBox) {
                // Dock immediately to the LEFT of the Stack Dock, tracking hovered item's Y
                candidates.push({
                    left: stackBox.left - previewWidth - 8,
                    top: clamp(anchorRect.top - 24, margin, maxTop),
                });
            } else if (
                sidePanelEl &&
                sidePanelEl.contains(anchorEl) &&
                sidePanelBox
            ) {
                candidates.push({
                    left: sidePanelBox.left - previewWidth - 8,
                    top: clamp(anchorRect.top - 24, margin, maxTop),
                });
            } else if (
                combatLaneEl &&
                combatLaneEl.contains(anchorEl) &&
                combatBox
            ) {
                // Dock right below the Combat Lane, shifting left of Stack Dock if Stack is also open
                const rightLimit = stackBox
                    ? Math.min(maxLeft, stackBox.left - previewWidth - 8)
                    : maxLeft;
                candidates.push({
                    left: clamp(anchorRect.left, margin, Math.max(margin, rightLimit)),
                    top: clamp(combatBox.bottom + 6, margin, maxTop),
                });
            } else if (
                revealTrayEl &&
                revealTrayEl.contains(anchorEl) &&
                revealBox
            ) {
                candidates.push({
                    left: clamp(revealBox.right + 8, margin, maxLeft),
                    top: clamp(
                        revealBox.bottom - previewHeight,
                        margin,
                        maxTop
                    ),
                });
                candidates.push({
                    left: clamp(revealBox.left + 8, margin, maxLeft),
                    top: clamp(
                        revealBox.top - previewHeight - 8,
                        margin,
                        maxTop
                    ),
                });
            }
        }

        // 2. General stage corner candidates (ordered to stay clear of open right-side docks & hovered card)
        const rightEdge = sidePanelBox
            ? Math.min(stageRect.right, sidePanelBox.left)
            : stageRect.right;

        if (stackBox) {
            // While The Stack is on screen, prefer docking cleanly to the LEFT of the Stack, or Top-Left of battlefield
            candidates.push({
                left: stackBox.left - previewWidth - 8,
                top: Math.max(margin, stageRect.top + 14),
            });
            candidates.push({
                left: stageRect.left + 16,
                top: Math.max(margin, stageRect.top + 14),
            });
        }

        // Standard Top-Right (below Log & Menu buttons)
        candidates.push({
            left: rightEdge - previewWidth - 16,
            top: Math.max(margin, stageTopClearOfHud),
        });

        // Top-Left of battlefield
        candidates.push({
            left: stageRect.left + 16,
            top: Math.max(margin, stageRect.top + 14),
        });

        // Bottom-Right of battlefield
        candidates.push({
            left: rightEdge - previewWidth - 16,
            top: Math.max(margin, stageRect.bottom - previewHeight - 16),
        });

        // Bottom-Left of battlefield
        candidates.push({
            left: stageRect.left + 16,
            top: Math.max(margin, stageRect.bottom - previewHeight - 16),
        });

        const obstacles: Array<{ box: Box; weight: number }> = [];
        // Never cover the Stack Dock, Zone Browser, or the card/chip currently being hovered!
        if (stackBox) obstacles.push({ box: stackBox, weight: 5 });
        if (sidePanelBox) obstacles.push({ box: sidePanelBox, weight: 5 });
        if (anchorBox) obstacles.push({ box: anchorBox, weight: 6 });
        if (revealBox) obstacles.push({ box: revealBox, weight: 3 });
        if (combatBox) obstacles.push({ box: combatBox, weight: 2 });
        if (topHudBox) obstacles.push({ box: topHudBox, weight: 1 });

        let best = {
            left: clamp(candidates[0].left, margin, maxLeft),
            top: clamp(candidates[0].top, margin, maxTop),
        };
        let bestPenalty = Infinity;

        for (const raw of candidates) {
            const left = clamp(raw.left, margin, maxLeft);
            const top = clamp(raw.top, margin, maxTop);
            const candidateBox: Box = {
                left,
                top,
                right: left + previewWidth,
                bottom: top + previewHeight,
            };

            let penalty = 0;
            for (const obs of obstacles) {
                penalty += overlapArea(candidateBox, obs.box) * obs.weight;
            }

            if (penalty === 0) {
                return { left, top };
            }
            if (penalty < bestPenalty) {
                bestPenalty = penalty;
                best = { left, top };
            }
        }

        return best;
    }

    show(
        card: CardState,
        showBack: boolean,
        options?: MagnifyShowOptions
    ): void {
        const anchorEl = options?.anchorEl ?? null;
        const forceShow = Boolean(options?.forceShow);

        this.hide();
        if (!forceShow && !this.settings.get('isMagnifyEnabled')) return;

        this.activeCardId = card.id;
        this.activeAnchorEl = anchorEl;
        this.activeForceShow = forceShow;

        const previewWidth = this.settings.get('magnifyPreviewWidth');
        const previewHeight = Math.round(previewWidth * CARD_ASPECT_RATIO);
        const { left, top } = this.computeBestPosition(
            previewWidth,
            previewHeight,
            anchorEl
        );

        const preview = document.createElement('div');
        preview.id = 'magnify-preview';
        preview.className =
            'fixed pointer-events-none shadow-2xl rounded-lg border-4 border-blue-600 bg-gray-900 overflow-hidden';
        preview.style.width = `${previewWidth}px`;
        preview.style.height = `${previewHeight}px`;
        preview.style.left = `${Math.round(left)}px`;
        preview.style.top = `${Math.round(top)}px`;

        const inner = document.createElement('div');
        inner.className = 'card w-full h-full';

        if (showBack) {
            const img = this.resizer.createCardImageElement(
                './cardback.png',
                'Card Back',
                previewWidth
            );
            inner.appendChild(img);
        } else {
            const useProxy = this.resizer.isEnabled();
            const uri = this.scryfall.getCardImageUri(card, 'large', useProxy);
            const fallback = useProxy
                ? this.scryfall.getDirectCardImageUri(card, 'large')
                : this.scryfall.getServerProxyImageUri(card, 'large');
            if (uri) {
                const img = this.resizer.createCardImageElement(
                    uri,
                    card.displayName || card.name,
                    previewWidth,
                    { fallbackProxyUri: fallback }
                );
                inner.appendChild(img);
            } else {
                inner.innerHTML = '';
                const box = document.createElement('div');
                box.className =
                    'w-full h-full bg-gray-200 text-gray-800 flex items-center justify-center p-4 text-center font-semibold text-base';
                box.textContent = card.displayName || card.name;
                inner.appendChild(box);
            }
        }

        preview.appendChild(inner);
        document.body.appendChild(preview);
        this.previewEl = preview;
    }

    hide(): void {
        this.activeCardId = null;
        this.activeAnchorEl = null;
        this.activeForceShow = false;
        if (this.previewEl) {
            this.previewEl.remove();
            this.previewEl = null;
        }
        document.getElementById('magnify-preview')?.remove();
    }
}
