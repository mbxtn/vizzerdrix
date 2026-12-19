import { ClientStore } from '@client-core/clientStore';
import type { CardState, Zone } from '@shared/types';
import { DeckArtPreloader } from './services/deckArtPreloader';
import { ImageResizer } from './services/imageResizer';
import { ArrowsOverlayView } from './ui/arrowsOverlayView';
import { BattlefieldView } from './ui/battlefieldView';
import { CardRenderer } from './ui/cardRenderer';
import { CombatLaneView } from './ui/combatLaneView';
import { ContextMenuController } from './ui/contextMenu';
import { GameLogPanel } from './ui/gameLogPanel';
import { HandRevealToastView } from './ui/handRevealToast';
import { HandView } from './ui/handView';
import { InteractionModeController } from './ui/interactionMode';
import { KeyboardShortcuts } from './ui/keyboardShortcuts';
import { MagnifyPreview } from './ui/magnifyPreview';
import { JoinGameUI } from './ui/modals/joinGameUI';
import { MessageModal } from './ui/modals/messageModal';
import { OptionsModal } from './ui/modals/optionsModal';
import { PlaceholderModal } from './ui/modals/placeholderModal';
import { SettingsManager } from './ui/modals/settingsManager';
import { PlayerTabsBar } from './ui/playerTabsBar';
import { StackDockView } from './ui/stackDockView';
import { TokenSpawner } from './ui/tokenSpawner';
import { ZoneBrowserPanel } from './ui/zoneBrowserPanel';
import { ZonePileView } from './ui/zonePileView';

function bootstrapVizzerdrix(): void {
    const store = new ClientStore();
    const settings = new SettingsManager(store.storage);
    const messageModal = new MessageModal();
    const showMessage = (msg: string) => messageModal.show(msg);

    const preloader = new DeckArtPreloader(store.scryfall);
    const resizer = new ImageResizer();
    resizer.setPreloader(preloader);
    resizer.setEnabled(settings.get('isEnhancedImageQualityEnabled'));

    const magnifier = new MagnifyPreview(store.scryfall, resizer, settings);
    const cardRenderer = new CardRenderer({
        store,
        resizer,
        magnifier,
        settings,
    });

    const interactionMode = new InteractionModeController(store, showMessage);
    const tokenSpawner = new TokenSpawner(store, settings);
    const contextMenu = new ContextMenuController({
        store,
        tokenSpawner,
        interactionMode,
        showMessage,
    });

    settings.setBottomBarGearHandler((rect) => {
        contextMenu.openBottomBarMenuAt(rect.left, rect.top - 8);
    });

    // Shared card click selection & interactive target/attack completion logic
    const handleCardSelectionClick = (
        e: MouseEvent | TouchEvent,
        card: CardState
    ) => {
        if (battlefieldView?.justFinishedMarquee) return;
        contextMenu.hideAll();

        const mode = interactionMode.getMode();
        if (mode.kind === 'target') {
            const found = store.findCardGlobal(card.id);
            if (found && found.card.zone !== 'hand' && found.card.zone !== 'library') {
                interactionMode.completeTargetOnCard(
                    found.card.id,
                    found.ownerId
                );
                return;
            }
        }
        if (mode.kind === 'attack') {
            const found = store.findCardGlobal(card.id);
            const myId = store.getMyPlayerId();
            if (
                found &&
                myId &&
                found.ownerId !== myId &&
                found.card.zone === 'battlefield'
            ) {
                const shift = 'shiftKey' in e && e.shiftKey;
                interactionMode.completeAttackOnCard(
                    found.ownerId,
                    found.card.id,
                    shift
                );
                return;
            }
        }

        const me = store.getMyPlayer();
        if (!me) return;

        // Do not select hidden opponent hand/library cards
        const found = store.findCardGlobal(card.id);
        if (
            found &&
            found.ownerId !== store.getMyPlayerId() &&
            (found.card.zone === 'hand' || found.card.zone === 'library')
        ) {
            return;
        }

        const isMultiModifier =
            'ctrlKey' in e && (e.ctrlKey || e.metaKey || e.shiftKey);
        const current = me.selectedCardIds;
        const alreadySelected = current.includes(card.id);

        let next: string[];
        if (isMultiModifier) {
            next = alreadySelected
                ? current.filter((id) => id !== card.id)
                : [...current, card.id];
        } else if (alreadySelected && current.length === 1) {
            next = [];
        } else {
            next = [card.id];
        }

        store.dispatch({ type: 'SET_SELECTION', cardIds: next });
    };

    // Unified screen-point drop router (used by long-press pile peek & mobile touch-drag!)
    let battlefieldView!: BattlefieldView;
    let combatLaneView!: CombatLaneView;

    const handleDropCardAtScreenPoint = (
        cardId: string,
        _sourceZone: Zone,
        clientX: number,
        clientY: number
    ) => {
        // 1. Check touch-drop of a blocker onto an Incoming Attacker pod in the Combat Lane
        if (
            combatLaneView?.tryDropBlockerAtScreenPoint(
                cardId,
                clientX,
                clientY
            )
        ) {
            return;
        }

        // 2. Check touch-drop onto an opponent's Player Tab to declare attack!
        const hitEl = document.elementFromPoint(
            clientX,
            clientY
        ) as HTMLElement | null;
        const tabEl = hitEl?.closest(
            '[data-player-tab-id]'
        ) as HTMLElement | null;
        const myId = store.getMyPlayerId();
        const me = store.getMyPlayer();
        if (
            tabEl?.dataset.playerTabId &&
            myId &&
            tabEl.dataset.playerTabId !== myId &&
            me?.cards[cardId]?.zone === 'battlefield'
        ) {
            store.dispatch({
                type: 'DECLARE_ATTACKERS',
                attackerCardIds: [cardId],
                defenderPlayerId: tabEl.dataset.playerTabId,
                tapAttackers: true,
            });
            return;
        }

        // 3. Stack dock drop works regardless of viewed player tab
        const stackEl = document.getElementById('stack-dock');
        if (stackEl && !stackEl.classList.contains('hidden')) {
            const sRect = stackEl.getBoundingClientRect();
            if (
                sRect.width > 0 &&
                clientX >= sRect.left &&
                clientX <= sRect.right &&
                clientY >= sRect.top &&
                clientY <= sRect.bottom
            ) {
                store.dispatch({
                    type: 'MOVE_CARDS',
                    cardIds: [cardId],
                    toZone: 'stack',
                });
                return;
            }
        }

        if (!store.isViewingOwnZones()) return;

        const specificTargets: Array<{ id: string; zone: Zone }> = [
            { id: 'library', zone: 'library' },
            { id: 'library-container', zone: 'library' },
            { id: 'command-pile', zone: 'command' },
            { id: 'command-container', zone: 'command' },
            { id: 'graveyard-pile', zone: 'graveyard' },
            { id: 'graveyard-container', zone: 'graveyard' },
            { id: 'exile-pile', zone: 'exile' },
            { id: 'exile-container', zone: 'exile' },
            { id: 'hand-zone', zone: 'hand' },
            { id: 'play-zones-container', zone: 'battlefield' },
        ];

        let matchedZone: Zone | null = null;
        let smallestArea = Infinity;

        for (const candidate of specificTargets) {
            const el = document.getElementById(candidate.id);
            if (!el) continue;
            const rect = el.getBoundingClientRect();
            if (
                rect.width > 0 &&
                clientX >= rect.left &&
                clientX <= rect.right &&
                clientY >= rect.top &&
                clientY <= rect.bottom
            ) {
                const area = rect.width * rect.height;
                if (area < smallestArea) {
                    smallestArea = area;
                    matchedZone = candidate.zone;
                }
            }
        }

        if (!matchedZone) return;

        if (matchedZone === 'battlefield') {
            battlefieldView.dropCardsOnBattlefield([cardId], clientX, clientY);
        } else {
            store.dispatch({
                type: 'MOVE_CARDS',
                cardIds: [cardId],
                toZone: matchedZone,
            });
        }
    };

    battlefieldView = new BattlefieldView({
        store,
        cardRenderer,
        magnifier,
        settings,
        onCardSelectionClick: handleCardSelectionClick,
        onTouchDropCard: handleDropCardAtScreenPoint,
    });

    combatLaneView = new CombatLaneView({
        store,
        cardRenderer,
        magnifier,
        interactionMode,
    });

    let arrowsOverlay!: ArrowsOverlayView;

    const stackDockView = new StackDockView({
        store,
        cardRenderer,
        magnifier,
        interactionMode,
        computeNextBattlefieldPoint: () =>
            battlefieldView.computeNextHandCascadePoint(),
        onVisibilityChange: () => arrowsOverlay?.render(),
        onTouchDropCard: handleDropCardAtScreenPoint,
    });

    arrowsOverlay = new ArrowsOverlayView({
        store,
        interactionMode,
        isStackMinimized: () => stackDockView.isMinimized(),
    });

    const handView = new HandView({
        store,
        cardRenderer,
        battlefield: battlefieldView,
        settings,
        showMessage,
        onCardSelectionClick: handleCardSelectionClick,
        onTouchDropCard: handleDropCardAtScreenPoint,
    });

    const zoneBrowser = new ZoneBrowserPanel({
        store,
        cardRenderer,
        interactionMode,
        onTouchDropCard: handleDropCardAtScreenPoint,
    });

    const zonePiles: ZonePileView[] = [
        new ZonePileView({
            config: {
                zone: 'library',
                elementId: 'library',
                countElementId: 'library-count',
                defaultShowTopCard: false,
                allowShuffle: true,
            },
            store,
            cardRenderer,
            browserPanel: zoneBrowser,
            interactionMode,
            settings,
            showMessage,
            onDropCardAtScreenPoint: handleDropCardAtScreenPoint,
            onOpenZoneContextMenu: (x, y, pile) =>
                contextMenu.openZonePileMenu(x, y, pile),
        }),
        new ZonePileView({
            config: {
                zone: 'command',
                elementId: 'command-pile',
                countElementId: 'command-count',
                defaultShowTopCard: true,
                allowShuffle: false,
            },
            store,
            cardRenderer,
            browserPanel: zoneBrowser,
            interactionMode,
            settings,
            showMessage,
            onDropCardAtScreenPoint: handleDropCardAtScreenPoint,
            onOpenZoneContextMenu: (x, y, pile) =>
                contextMenu.openZonePileMenu(x, y, pile),
        }),
        new ZonePileView({
            config: {
                zone: 'graveyard',
                elementId: 'graveyard-pile',
                countElementId: 'graveyard-count',
                defaultShowTopCard: true,
                allowShuffle: false,
            },
            store,
            cardRenderer,
            browserPanel: zoneBrowser,
            interactionMode,
            settings,
            showMessage,
            onDropCardAtScreenPoint: handleDropCardAtScreenPoint,
            onOpenZoneContextMenu: (x, y, pile) =>
                contextMenu.openZonePileMenu(x, y, pile),
        }),
        new ZonePileView({
            config: {
                zone: 'exile',
                elementId: 'exile-pile',
                countElementId: 'exile-count',
                defaultShowTopCard: true,
                allowShuffle: false,
            },
            store,
            cardRenderer,
            browserPanel: zoneBrowser,
            interactionMode,
            settings,
            showMessage,
            onDropCardAtScreenPoint: handleDropCardAtScreenPoint,
            onOpenZoneContextMenu: (x, y, pile) =>
                contextMenu.openZonePileMenu(x, y, pile),
        }),
    ];

    const playerTabsBar = new PlayerTabsBar(store, settings, interactionMode);
    const gameLogPanel = new GameLogPanel(store, settings);
    const handRevealToast = new HandRevealToastView({
        store,
        cardRenderer,
    });

    new KeyboardShortcuts({
        store,
        tokenSpawner,
        contextMenu,
        zoneBrowser,
        interactionMode,
        handRevealToast,
    });

    const joinGameUI = new JoinGameUI({
        store,
        preloader,
        showMessage,
        onEnteredGame: () => {
            requestAnimationFrame(() => handView.applySpacingLayout());
        },
    });

    const placeholderModal = new PlaceholderModal(store, settings);
    new OptionsModal({
        store,
        placeholderModal,
        showMessage,
        onLeftGame: () => {
            interactionMode.cancel();
            zoneBrowser.close();
            magnifier.hide();
            arrowsOverlay.render();
            joinGameUI.showJoinScreen();
        },
    });

    // Clear selection when clicking empty background outside play-zone / hand-zone / menus
    document.addEventListener('click', (e) => {
        if (battlefieldView.justFinishedMarquee) return;
        const target = e.target as HTMLElement | null;
        if (!target) return;
        if (
            target.closest('.card') ||
            target.closest('.card-context-menu') ||
            target.closest('.card-zone-context-menu') ||
            target.closest('#bottom-bar-context-menu') ||
            target.closest('#stack-dock') ||
            target.closest('#combat-lane-bar') ||
            target.closest('#interaction-mode-banner') ||
            target.closest('#player-tabs-container')
        ) {
            return;
        }
        if ((store.getMyPlayer()?.selectedCardIds.length ?? 0) > 0) {
            store.dispatch({ type: 'SET_SELECTION', cardIds: [] });
        }
    });

    // Coalesce DOM renders onto animation frames
    let rafPending = false;
    const scheduleRender = () => {
        if (rafPending) return;
        rafPending = true;
        requestAnimationFrame(() => {
            rafPending = false;
            if (!store.getGame()) return;
            combatLaneView.render();
            stackDockView.render();
            battlefieldView.render();
            handView.render();
            for (const pile of zonePiles) pile.render();
            playerTabsBar.render();
            zoneBrowser.refreshIfOpen();
            gameLogPanel.render();
            arrowsOverlay.render();
        });
    };

    interactionMode.onChange((reason) => {
        if (reason === 'pointer') {
            arrowsOverlay.render();
        } else {
            scheduleRender();
        }
    });

    // React to store updates
    store.subscribe((game, meta) => {
        if (meta.reason === 'disconnected' && game) {
            showMessage(
                'Disconnected from Vizzerdrix. You can rejoin with the same room and display name.'
            );
            return;
        }
        if (meta.reason === 'left' || !game) {
            return;
        }
        preloader.syncFromGameState(
            game,
            store.getMyPlayerId(),
            settings.get('currentCardWidth'),
            resizer.isEnabled()
        );
        playerTabsBar.handleTurnReactions(meta);
        scheduleRender();
    });

    // React to settings updates
    settings.onChange((key, value) => {
        switch (key) {
            case 'currentCardWidth':
                handView.applyCardWidthCss();
                battlefieldView.syncGridVisuals();
                scheduleRender();
                break;
            case 'currentCardSpacing':
                handView.applySpacingLayout();
                break;
            case 'isAutoFitEnabled':
                handView.applySpacingLayout();
                break;
            case 'isSnapToGridEnabled':
                battlefieldView.syncGridVisuals();
                break;
            case 'isEnhancedImageQualityEnabled':
                resizer.setEnabled(Boolean(value));
                scheduleRender();
                break;
            case 'isMagnifyEnabled':
                if (!value) magnifier.hide();
                break;
            case 'isGhostModeEnabled':
            case 'isReverseGhostModeEnabled':
                scheduleRender();
                break;
            case 'isGameLogOpen':
                gameLogPanel.syncOpenState();
                gameLogPanel.render();
                arrowsOverlay.render();
                setTimeout(() => {
                    handView.applySpacingLayout();
                    arrowsOverlay.render();
                }, 220);
                break;
        }
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapVizzerdrix);
} else {
    bootstrapVizzerdrix();
}
