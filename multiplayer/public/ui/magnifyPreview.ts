import type { ScryfallClient } from '@client-core/scryfallClient';
import { CARD_ASPECT_RATIO, type CardState } from '@shared/types';
import type { ImageResizer } from '../services/imageResizer';
import type { SettingsManager } from './modals/settingsManager';

export class MagnifyPreview {
    private readonly scryfall: ScryfallClient;
    private readonly resizer: ImageResizer;
    private readonly settings: SettingsManager;
    private previewEl: HTMLElement | null = null;
    private activeCardId: string | null = null;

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

    show(card: CardState, showBack: boolean): void {
        this.hide();
        if (!this.settings.get('isMagnifyEnabled')) return;
        this.activeCardId = card.id;

        const playZoneContainer = document.getElementById(
            'play-zones-container'
        );
        if (!playZoneContainer) return;

        const previewWidth = this.settings.get('magnifyPreviewWidth');
        const previewHeight = Math.round(previewWidth * CARD_ASPECT_RATIO);

        const sidePanel = document.querySelector(
            '.card-zone-side-panel'
        ) as HTMLElement | null;
        let isSidePanelOpen = false;
        let panelLeft = window.innerWidth;

        if (sidePanel) {
            const pRect = sidePanel.getBoundingClientRect();
            if (pRect.width > 0 && pRect.left < window.innerWidth - 10) {
                isSidePanelOpen = true;
                panelLeft = pRect.left;
            }
        }

        const containerRect = playZoneContainer.getBoundingClientRect();
        let left: number;
        let top: number;

        if (isSidePanelOpen) {
            left = Math.max(16, panelLeft - previewWidth - 16);
            top = Math.max(16, containerRect.top + 32);
        } else {
            left = containerRect.right - previewWidth - 16;
            top = Math.max(16, containerRect.top + 16);
        }

        if (top + previewHeight > window.innerHeight - 16) {
            top = Math.max(16, window.innerHeight - previewHeight - 16);
        }

        const preview = document.createElement('div');
        preview.id = 'magnify-preview';
        preview.className =
            'fixed pointer-events-none shadow-2xl rounded-lg border-4 border-blue-600 bg-gray-900 overflow-hidden';
        preview.style.width = `${previewWidth}px`;
        preview.style.height = `${previewHeight}px`;
        preview.style.left = `${left}px`;
        preview.style.top = `${top}px`;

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
            // If 'normal' is already pre-decoded, show it or upgrade to crisp 'large' for magnified hover
            const uri = this.scryfall.getCardImageUri(
                card,
                'large',
                useProxy
            );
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
        if (this.previewEl) {
            this.previewEl.remove();
            this.previewEl = null;
        }
        document.getElementById('magnify-preview')?.remove();
    }
}
