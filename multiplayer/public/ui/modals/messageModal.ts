export class MessageModal {
    private modalEl: HTMLElement | null;
    private textEl: HTMLElement | null;
    private closeBtn: HTMLElement | null;

    constructor() {
        this.modalEl = document.getElementById('message-modal');
        this.textEl = document.getElementById('message-text');
        this.closeBtn = document.getElementById('close-modal-btn');

        this.closeBtn?.addEventListener('click', () => this.hide());
        this.modalEl?.addEventListener('click', (e) => {
            if (e.target === this.modalEl) {
                this.hide();
            }
        });
    }

    show(message: string): void {
        if (!this.modalEl || !this.textEl) return;
        this.textEl.textContent = message;
        this.modalEl.classList.remove('hidden');
    }

    hide(): void {
        this.modalEl?.classList.add('hidden');
    }
}
