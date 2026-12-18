import Pica from 'pica';
import { CARD_ASPECT_RATIO } from '@shared/types';
import type { DeckArtPreloader } from './deckArtPreloader';

const pica = new Pica();
const MAX_CONCURRENT_RESIZES = 3;
const RETRY_DELAYS_MS = [750, 1800, 3800, 7500];

interface SharpnessOptions {
    unsharpAmount: number;
    unsharpRadius: number;
    unsharpThreshold: number;
}

const DEFAULT_SHARPNESS: SharpnessOptions = {
    unsharpAmount: 0,
    unsharpRadius: 0,
    unsharpThreshold: 0.255,
};

function withRetryParam(url: string, attempt: number): string {
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}_retry=${attempt}`;
}

export class ImageResizer {
    private enabled = false;
    private preloader: DeckArtPreloader | null = null;
    private resizedBlobCache = new Map<string, string>();
    private activeResizes = 0;
    private queue: Array<(done: () => void) => void> = [];

    setPreloader(preloader: DeckArtPreloader): void {
        this.preloader = preloader;
    }

    setEnabled(enabled: boolean): void {
        this.enabled = enabled;
    }

    isEnabled(): boolean {
        return this.enabled;
    }

    /**
     * Creates a fast, resilient visual container for a card image:
     * - Renders in 0ms with zero opacity transition if pre-decoded or already in browser cache
     * - Shows card-name underlay ONLY while genuinely waiting on network download
     * - Gently retries on transient error, falling back to the server image cache (`/api/cards/image/:id`)
     */
    createCardImageElement(
        imageUri: string,
        altText: string,
        targetWidthPx: number,
        options?: {
            fallbackProxyUri?: string | null;
            showNameWhileLoading?: boolean;
        }
    ): HTMLElement {
        const cacheKey = `${imageUri}_${targetWidthPx}`;

        // Fast path 1: Pica pre-resized blob hit
        if (this.enabled && this.resizedBlobCache.has(cacheKey)) {
            const img = document.createElement('img');
            img.alt = altText;
            img.className = 'w-full h-full object-cover rounded-[6px]';
            img.src = this.resizedBlobCache.get(cacheKey)!;
            return img;
        }

        // Fast path 2: Already pre-decoded in DeckArtPreloader RAM pool (and Pica off) -> 0ms synchronous clone!
        if (!this.enabled && this.preloader?.isReady(imageUri)) {
            const cloned = this.preloader.getClonedImage(imageUri);
            if (cloned) {
                cloned.alt = altText;
                cloned.className = 'w-full h-full object-cover rounded-[6px]';
                return cloned;
            }
        }

        const showFallbackText =
            options?.showNameWhileLoading !== false &&
            altText !== 'Card Back';

        const wrapper = document.createElement('div');
        wrapper.className =
            'w-full h-full relative overflow-hidden rounded-[6px] flex items-center justify-center';

        const img = document.createElement('img');
        img.alt = altText;
        img.className =
            'w-full h-full object-cover rounded-[6px] relative z-[1]';
        img.decoding = 'async';

        if (this.enabled && /^https?:\/\//i.test(imageUri)) {
            img.crossOrigin = 'anonymous';
        }

        img.src = imageUri;

        // Synchronous browser-cache check: if browser already has the image cached, skip underlay & opacity tricks completely!
        if (img.complete && img.naturalWidth > 0) {
            this.preloader?.markLoaded(imageUri, img);
            wrapper.appendChild(img);
            if (this.enabled) {
                this.runPicaDownscale(img, altText, targetWidthPx, cacheKey);
            }
            return wrapper;
        }

        let textUnderlay: HTMLElement | null = null;
        if (showFallbackText) {
            textUnderlay = document.createElement('div');
            textUnderlay.className =
                'absolute inset-0 flex items-center justify-center p-1.5 text-center text-gray-200 font-medium break-words leading-tight pointer-events-none select-none';
            textUnderlay.textContent = altText;
            wrapper.appendChild(textUnderlay);
            img.style.opacity = '0';
        }

        let retryAttempt = 0;
        let retryTimer: ReturnType<typeof setTimeout> | null = null;

        const handleLoaded = () => {
            if (retryTimer) {
                clearTimeout(retryTimer);
                retryTimer = null;
            }
            img.style.opacity = '1';
            if (textUnderlay) {
                textUnderlay.remove();
                textUnderlay = null;
            }
            this.preloader?.markLoaded(imageUri, img);

            if (this.enabled) {
                this.runPicaDownscale(img, altText, targetWidthPx, cacheKey);
            }
        };

        const handleError = () => {
            if (retryAttempt >= RETRY_DELAYS_MS.length) {
                img.style.opacity = '0';
                return;
            }

            const baseDelay = RETRY_DELAYS_MS[retryAttempt];
            const jitter = Math.floor(Math.random() * 250);
            const attemptNum = ++retryAttempt;

            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = setTimeout(() => {
                img.removeAttribute('crossorigin');

                // Switch to server-cached image proxy on retry >= 2 if direct CDN hiccuped (or vice versa)
                const fallback = options?.fallbackProxyUri;
                if (
                    attemptNum >= 2 &&
                    fallback &&
                    fallback !== imageUri
                ) {
                    img.src = withRetryParam(fallback, attemptNum);
                } else {
                    img.src = withRetryParam(imageUri, attemptNum);
                }
            }, baseDelay + jitter);
        };

        img.addEventListener('load', handleLoaded);
        img.addEventListener('error', handleError);

        wrapper.appendChild(img);
        return wrapper;
    }

    private runPicaDownscale(
        img: HTMLImageElement,
        altText: string,
        targetWidthPx: number,
        cacheKey: string
    ): void {
        if (!img.naturalWidth || !img.naturalHeight) return;
        const targetHeight = Math.round(targetWidthPx * CARD_ASPECT_RATIO);

        const fromCanvas = document.createElement('canvas');
        fromCanvas.width = img.naturalWidth;
        fromCanvas.height = img.naturalHeight;
        const ctx = fromCanvas.getContext('2d');
        if (!ctx) return;

        try {
            ctx.drawImage(img, 0, 0);
        } catch {
            return;
        }

        const toCanvas = document.createElement('canvas');
        toCanvas.width = targetWidthPx;
        toCanvas.height = targetHeight;
        toCanvas.className =
            'w-full h-full object-cover rounded-[6px] relative z-[1]';
        toCanvas.style.width = '100%';
        toCanvas.style.height = '100%';
        toCanvas.setAttribute('role', 'img');
        toCanvas.setAttribute('aria-label', altText);

        this.enqueue((done) => {
            pica.resize(fromCanvas, toCanvas, DEFAULT_SHARPNESS)
                .then((result) => {
                    if (img.parentNode) {
                        img.parentNode.replaceChild(result, img);
                    }
                    result.toBlob((blob) => {
                        if (blob) {
                            this.resizedBlobCache.set(
                                cacheKey,
                                URL.createObjectURL(blob)
                            );
                        }
                    });
                })
                .catch(() => {
                    // Keep standard <img> on fallback
                })
                .finally(done);
        });
    }

    private enqueue(job: (done: () => void) => void): void {
        this.queue.push(job);
        this.pump();
    }

    private pump(): void {
        while (
            this.queue.length > 0 &&
            this.activeResizes < MAX_CONCURRENT_RESIZES
        ) {
            const next = this.queue.shift()!;
            this.activeResizes++;
            next(() => {
                this.activeResizes--;
                this.pump();
            });
        }
    }
}
