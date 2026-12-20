# Vizzerdrix — Android XR (Jetpack XR) Architecture & Roadmap

This document serves as the canonical design specification and milestone roadmap for building the native **Android XR** client (`android-xr/`) for Vizzerdrix. It is written for both human developers and future AI coding agents so implementation can proceed incrementally while maintaining 100% live cross-play compatibility with the 2D web client (`multiplayer/public/`).

---

## 1. Executive Summary & Technology Choice

### Why Jetpack XR Over WebXR or Raw OpenXR
Earlier experiments with WebXR (`origin/webXRTest`, `origin/webxrproto`) highlighted fundamental constraints for a Magic: The Gathering tabletop:
1. **Oracle Text Legibility:** Rendering 7pt card text onto 3D quads inside a WebGL eye buffer undergoes double-resampling (eye-buffer rasterization + headset distortion compositor), causing text shimmer and blur unless heavily supersampled.
2. **Ergonomics & "Gorilla Arm":** Laser-pointing at a vertical virtual screen causes rapid shoulder fatigue, while pulling a life-sized `63×88mm` card to within `15–20cm` of the visor to read small text causes the user's hand to occlude the headset's SLAM/hand-tracking cameras (inducing tracking judder and vergence-accommodation eye strain).
3. **UI, Clipboard & Multitasking:** Entering an exclusive WebXR or raw OpenXR session loses native Android UI, clipboard paste (for 100-card Moxfield/Archidekt decklists), and side-by-side multitasking with Discord or Chrome.

**Chosen Stack — Android Jetpack XR SDK (Kotlin):**
- **Jetpack SceneCore (`androidx.xr.scenecore`):** Renders tactile 3D card entities (`GltfModelEntity` + runtime `KhronosPbrMaterial` textures), 3D zone stacks, and 3D parabolic combat/target arcs anchored to a horizontal physical desk plane.
- **Jetpack Compose for XR (`androidx.xr.compose`):** Renders razor-sharp, system-composited `SpatialPanel`s and `Orbiter`s for the Lobby, Deck Editor, Filtered Game Log & Chat, Private Hand Reveal notifications, and optional side-docked Card Inspector.
- **ARCore for Jetpack XR (`androidx.xr.arcore`):** Provides horizontal tabletop plane detection (`AnchorEntity`) so setting a virtual card down coincides with passive haptics against the player's real physical desk.

---

## 2. Zero-Change Cross-Play with Existing Server

The `multiplayer/` backend was architected specifically to support heterogeneous 2D and 3D clients simultaneously in the same room with **zero server changes**:

| Layer | Source of Truth in Repo | How `android-xr/` Uses It |
| :--- | :--- | :--- |
| **Data Model** | `multiplayer/shared/types.ts` | Port types 1:1 to Kotlin `@Serializable` data classes (`GameState`, `PlayerState`, `CardState`, `CombatAssignment`, `TargetArrow`, `StackItemRef`, `HandRevealPayload`). |
| **Wire Protocol** | `multiplayer/shared/protocol.ts` | Connect via `io.socket:socket.io-client` (`joinGame`, `rejoinGame`, `getLobbyOverview`, `dispatchAction`, `revealHandCards`, `leaveGame`; listen for `stateUpdate`, `selectionUpdate`, `handCardsRevealed`, `lobbyChanged`). |
| **Optimistic Reducer** | `multiplayer/shared/reducer.ts` | Port `applyGameAction` + `pruneDanglingRelations` to pure Kotlin in `:core-game` so local drags, taps, counters, and target arrows apply in `0ms` and reconcile via `ackSeq[myPlayerId]`. |
| **Card Metadata & Art** | `multiplayer/server/scryfallService.ts` | Resolve decks via `POST /api/cards/resolve` (server-cached 75-card batches); fetch card textures directly from HTTP/2 `cards.scryfall.io` (`normal` JPEG on table, `png` when magnified) with `/api/cards/image/:id` as fallback. |

### Normalized Coordinate Mapping (`1.0 unit` = 1 Card Width)
`CardState.x` and `CardState.y` are stored in **normalized card-width units** (`CARD_ASPECT_RATIO = 107 / 80 = 1.3375`), never pixels:
- **2D Web Client:** `1.0 unit` = `currentCardWidth` CSS px (default `80px`).
- **Android XR Client:** Base tabletop cards use a slightly oversized **`1.30×` physical Commander scale** (`1.0 unit = 0.082 meters` / `82mm` wide × `110mm` tall) so card art, tap orientation, and counters are comfortable to read across the table.
- Converting between shared `(x, y)` and local seat-mat 3D meters `(localX, localY, localZ)` on a horizontal `XZ` mat plane:
  ```kotlin
  const val CARD_WIDTH_METERS = 0.082f // 1.3x physical 63mm MTG card width
  const val CARD_HEIGHT_METERS = CARD_WIDTH_METERS * (107f / 80f) // ~0.110m
  const val MAT_WIDTH_UNITS = 10.5f // ~0.86m wide per player mat
  const val MAT_DEPTH_UNITS = 6.0f  // ~0.49m deep per player mat

  // Top-left (0, 0) of a player's 2D battlefield maps to the back-left of their 3D playmat
  fun unitsToMatLocalMeters(xUnits: Float, yUnits: Float): Vector3 {
      val localX = (xUnits - MAT_WIDTH_UNITS * 0.5f) * CARD_WIDTH_METERS + CARD_WIDTH_METERS * 0.5f
      val localZ = (yUnits - MAT_DEPTH_UNITS * 0.5f) * CARD_WIDTH_METERS + CARD_HEIGHT_METERS * 0.5f
      return Vector3(localX, 0.0015f, localZ)
  }
  ```

---

## 3. Spatial Layout: Square 4-Sided "Lazy-Susan" Table

Unlike a 2D monitor (which shows one player's battlefield tab at a time), Android XR displays **all 4 players' battlefields simultaneously** around a square 4-sided tabletop anchored to the user's desk, paired with a **"Lazy-Susan" Table Rotation** mechanism.

```mermaid
flowchart TD
    Anchor["AnchorEntity (Physical Desk Horizontal Plane)"]
    Anchor --> StationaryRig["Stationary Player Rig (Never Rotates)"]
    Anchor --> Carousel["Rotatable Table Carousel (Spins 0° / 90° / 180° / 270°)"]

    StationaryRig --> HandRack["Tilted 35° Front-Edge Hand Rack (or Left-Wrist Fan)"]
    StationaryRig --> ControlsOrbiter["Table-Edge Orbiter: Rotate 90° · Auto-Rotate · End Turn · Life +/-"]
    StationaryRig --> LogPanel["Left SpatialPanel: Filtered Game Log & Chat"]
    StationaryRig --> InspectorPanel["Right SpatialPanel: Optional Pin/Gaze Inspector & Private Reveals"]

    Carousel --> SouthMat["Seat 0 Mat (Default: Local Player · Direct Finger Reach)"]
    Carousel --> WestMat["Seat 1 Mat (Left · Rotated 90°)"]
    Carousel --> NorthMat["Seat 2 Mat (Across · Rotated 180°)"]
    Carousel --> EastMat["Seat 3 Mat (Right · Rotated 270°)"]
    Carousel --> CenterWell["Floating Center 3D LIFO Stack (+18cm Y)"]
    Carousel --> SplineArcs["3D Parabolic Combat & Target Arcs (+12cm Y)"]
```

### Lazy-Susan Rotation Rules
1. **Stationary Personal Rig:** Your **Hand Rack**, **Log & Chat `SpatialPanel`**, **Private Hand Reveal `SpatialPanel`**, and **Table-Edge `Orbiter` controls** remain fixed in front of your physical chair at all times.
2. **Rotating Playmat Ring:** The inner square table (`Carousel` parent `Entity` holding the 4 player mats + 3D arcs) supports smooth `300ms` spring rotation around its center `+Y` axis in `90°` increments:
   - **Manual Rotate:** Tap **`Rotate Table ⟳`** on the front-edge `Orbiter`, or tap any player's **3D Seat Nameplate**, to swing that player's battlefield directly in front of you right-side-up.
   - **Auto-Rotate on Turn (Optional Toggle):** Mirrors the web client's `Auto-Focus on Turn` — automatically rotates the active turn player's mat to the South (front) slot during opponents' turns, and snaps your own mat back to South on your turn (or whenever you grab a card from your Hand Rack to play onto your board!).
   - **Seat Mapping for 2–4 Players:**
     - 2 players: `[South (0°), North (180°)]`
     - 3 players: `[South (0°), West (90°), East (270°)]`
     - 4 players: `[South (0°), West (90°), North (180°), East (270°)]` (ordered clockwise by `game.turnOrder` when set, else `seatIndex`).

---

## 4. 3D Card Entities, Pull-to-Enlarge & Anti-Occlusion Fade

### 4.1 3D Card Mesh & Runtime PBR Materials
Do **not** create one `PanelEntity` per card on the table (compositor window surfaces are meant for a handful of UI panels, not 100+ permanents). Instead:
- Bundle a lightweight `assets/models/card_rounded.glb` (`~40 triangles`, normalized `1.0 × 1.3375` aspect, `front_face` and `back_face` mesh nodes, thin dark-gray card-edge rim).
- Maintain an LRU `CardTexturePool` backed by disk cache (`context.cacheDir/scryfall_images`):
  - Default tabletop texture: Scryfall `normal` (`488×680`, ~50KB JPEG).
  - High-DPI inspection texture: Scryfall `png` (`745×1040`) or `large` (`672×936`), upgraded on demand.
  - Apply via `Texture.create(xrSession, path)` and `KhronosPbrMaterial.create(xrSession, AlphaMode.BLEND)` on `front_face` and `back_face` (supporting both standard `cardback.png` and DFC back faces!).

### 4.2 Pull-to-Enlarge + Near-Field Anti-Occlusion Dissolve
**Hardware Constraint:** Real-size cards have unreadably small oracle text at `65cm` desk distance, but pulling a held card to `< 25cm` from the headset causes the user's pinching hand to block the headset's SLAM and downward hand-tracking cameras (causing tracking judder and eye strain).

**Solution:** Progressive distance-based scaling, bottom-edge pivot shifting, pose low-pass filtering, and a **near-field alpha fade-out** that organically teaches players to hold inspected cards in the `38–50cm` camera sweet spot:

```text
Distance from Head (d) :  65cm (Desk) ──────► 45cm – 38cm (Sweet Spot) ──────► < 30cm → 19cm (Blind Zone)
Card Scale             :  1.30x               Ramps smoothly to 2.80x           2.80x (clamped)
Texture LOD            :  488x680 (normal)    Swaps >= 1.65x to 745x1040 (png)  745x1040 (png)
Pinch Pivot Y-Offset   :  +0.0 cm             Shifts card +11.0 cm ABOVE hand   +11.0 cm
Card Opacity (Alpha)   :  100% (1.0)          100% (1.0) — Solid & Sharp        Dissolves 1.0 ──► 0.12
```

#### Reference Math (`PullToEnlargeController.kt`)
```kotlin
fun smoothstep(edge0: Float, edge1: Float, x: Float): Float {
    val t = ((x - edge0) / (edge1 - edge0)).coerceIn(0f, 1f)
    return t * t * (3f - 2f * t)
}

data class GrabVisualTransform(
    val scale: Float,
    val localPivotOffsetY: Float,
    val alpha: Float,
    val poseSmoothingFactor: Float,
    val headFacingBlend: Float,
    val requestHighResTexture: Boolean,
)

fun computeGrabVisuals(headToHandMeters: Float): GrabVisualTransform {
    // 1. Enlarge smoothly between 60cm and 38cm from head
    val enlargeT = smoothstep(0.60f, 0.38f, headToHandMeters)
    val scale = 1.30f + enlargeT * 1.50f // 1.30x -> 2.80x

    // 2. Shift card upward relative to pinch point so hand stays LOW in downward camera FOV
    val localPivotOffsetY = enlargeT * 0.11f // up to +11cm above fingers

    // 3. Anti-occlusion fade: starts dissolving below 31cm down to 12% opacity at 19cm
    val nearVisibility = smoothstep(0.19f, 0.31f, headToHandMeters)
    val alpha = 0.12f + 0.88f * nearVisibility

    // 4. Dampen natural hand micro-tremor when magnified 2.8x
    val poseSmoothingFactor = 0.15f + enlargeT * 0.60f

    return GrabVisualTransform(
        scale = scale,
        localPivotOffsetY = localPivotOffsetY,
        alpha = alpha,
        poseSmoothingFactor = poseSmoothingFactor,
        headFacingBlend = enlargeT * 0.75f,
        requestHighResTexture = scale >= 1.65f,
    )
}
```

### 4.3 Dual Ergonomic Input Modes
`InteractableComponent` in Jetpack SceneCore automatically delivers `InputEvent`s for both:
1. **Direct Near-Field Pinch (Hands Resting on Physical Desk):** Reach out and directly pinch/slide cards on the front mat, double-pinch to tap/untap (`TAP_CARDS`), or drop onto Graveyard/Exile/Command/Stack zones.
2. **Eye-Gaze + Resting-Lap Micro-Pinch (Across-Table Zero-Fatigue Input):** Look at any card on West/North/East mats (or floating panels) with hands resting in your lap and pinch thumb-to-index to select, target, block, copy, or inspect.

---

## 5. Spatial Mapping of Core Gameplay Systems

### 5.1 Hand Rack & Private Card Flash (`revealHandCards`)
- **Primary Mode — Tilted 35° Desk-Lip Rack:** Sits along the near edge of the table anchor (`z = +0.34m`), tilted `35°` toward the player's head, dynamically overlapping cards using the same spacing math as `HandView.computeSpacingToFitCount` so the entire hand fits within `~55cm` width.
- **Optional Mode — Non-Dominant Wrist Fan:** Toggleable setting attaches the hand fan above the left wrist pose when the palm faces inward.
- **Private Hand Reveal in XR:**
  - Pinch a card in your Hand Rack and tap **`👁 Show To...`** on its quick radial/orbiter menu (or flick toward a player's seat nameplate and confirm).
  - Emits `revealHandCards({ cardIds, to: targetPlayerId })` — no free-text message channel, validated server-side against real cards in `zones.hand`.
  - Recipient sees a personal `PrivateHandRevealPanel` (`SpatialPanel`) coalescing consecutive revealed cards from that sender until dismissed, while all seats see the redacted audit line in the Game Log.

### 5.2 Floating Center 3D Stack (`game.stack`)
- Hidden (`0` entities) when `game.stack` is empty (except a glowing translucent center drop-ring while dragging a card from Hand or Command Zone).
- When `game.stack.isNotEmpty()`, renders a vertical/stepped 3D column of `CardEntity` items hovering `+18cm` above the center of the table, ordered LIFO (topmost spell highest/brightest) with owner-colored rim borders and a small `Compose Orbiter` bar attached to the top item (`Resolve`, `🎯 Target`, `→ Grave`, `→ Hand`).

### 5.3 Attackers, Blockers & 3D Parabolic Arcs (`game.combat` & `game.arrows`)
- Because all 4 boards are visible simultaneously in XR, no separate 2D "Incoming Attackers strip" copy is required — attackers and blockers sit on their actual 3D boards!
- **3D Parabolic Spline Arcs (`SplineArcEntity`):**
  - Connects `attackerCard → defenderSeatNameplate` (or `defenderCard`) in the defender's player color (`game.combat`).
  - Connects `blockerCard → attackerCard` across the table in bright cyan (`#22D3EE`) (`CombatAssignment.blockerRefs`).
  - Connects `sourceCard` (on Stack or Battlefield) `→ targetCard / targetSeatNameplate` in the caster's color (`game.arrows`).
  - Parabolic midpoint rises `10–16cm` (`+Y`) above the table plane so arcs curve cleanly *over* permanents rather than clipping through cards, and attaches inside the `Carousel` entity so arcs rotate naturally with the Lazy-Susan table!

### 5.4 Compose for XR SpatialPanels
1. **Home / Lobby & Deck Builder (`LobbySpatialPanel`):**
   - Full feature parity with `multiplayer/public/ui/modals/joinGameUI.ts` and `deckEditorModal.ts`:
     - Persistent Display Name & local `DataStore` / SharedPreferences `DeckLibrary` (`SavedDeck` JSON schema matching `client-core/deckLibrary.ts`).
     - Native Android clipboard paste button for instant Moxfield/Archidekt deck imports + searchable Commander picker.
     - **Your Active Games** 1-click rejoin cards + **Open Rooms** list (with in-game `Public Room` toggle).
2. **Filtered Game Log & Chat (`GameLogSpatialPanel`):**
   - Floating angled panel on the left edge of the table with `Show: [Chat] [Actions] [Taps]` and `From: [All] [You] [Opponents...]` filter chips + unread action/chat badges when minimized to an `Orbiter` pill.

---

## 6. Proposed Gradle Module Layout (`android-xr/`)

Keep pure game logic, deck parsing, and Socket.IO networking in a pure Kotlin/JVM module (`:core`) with **zero Android/XR dependencies** so 100% of state sync, optimistic reconciliation, and deck parsing can be unit-tested via fast desktop `./gradlew :core:test` runs!

```text
vizzerdrix/
├── docs/
│   └── ANDROID_XR_ROADMAP.md        # This specification & roadmap
├── multiplayer/                     # Existing Node/TS Server + Shared Reducer + 2D Web Client
└── android-xr/                      # Native Android XR Project (Kotlin + Gradle Kotlin DSL)
    ├── settings.gradle.kts
    ├── build.gradle.kts
    ├── core/                        # Pure Kotlin/JVM (No Android or SceneCore dependencies!)
    │   ├── src/main/kotlin/com/vizzerdrix/core/
    │   │   ├── model/               # GameState, PlayerState, CardState, LobbyOverview, SavedDeck
    │   │   ├── protocol/            # GameAction sealed hierarchy, StatusOr, Socket envelopes
    │   │   ├── reducer/             # Pure Kotlin port of applyGameAction & pruneDanglingRelations
    │   │   ├── deck/                # DeckParser & DeckLibrary persistence interface
    │   │   ├── scryfall/            # ScryfallRepository (/api/cards/resolve + CDN URI resolver)
    │   │   └── store/               # ClientStore (optimistic seq/ackSeq queue + StateFlow<GameState?>)
    │   └── src/test/kotlin/         # Fast JVM JUnit/Kotest tests mirroring multiplayer/tests/
    └── app-xr/                      # Android XR Application Module (minSdk 34, compileSdk 35+)
        └── src/main/
            ├── assets/models/       # card_rounded.glb, arc_segment.glb, playmat.glb
            ├── AndroidManifest.xml  # android.software.xr.api.spatial permission & Home/Full Space properties
            └── kotlin/com/vizzerdrix/xr/
                ├── MainActivity.kt
                ├── ui/panels/       # Compose for XR: LobbyPanel, DeckEditorPanel, GameLogPanel, RevealPanel
                └── spatial/         # SceneCore: TableAnchorController, LazySusanCarousel, CardEntityPool,
                                     # PullToEnlargeController, HandRackController, StackColumn, SplineArcs
```

---

## 7. Phased Implementation Milestones

### Milestone 0 — Toolchain & `:core` Headless Kotlin SDK
- **Goal:** Establish `android-xr/` Gradle project and port `shared/` + `client-core/` to `:core` with full JVM unit + live Socket.IO integration tests against `multiplayer/server`.
- **Deliverables:**
  - Kotlin `@Serializable` models matching `multiplayer/shared/types.ts` & `protocol.ts` byte-for-byte on JSON wire format.
  - Pure Kotlin `GameReducer` + `GameLogCoalescer` passing ports of `reducer.test.ts` and `gameLog.test.ts`.
  - `SocketIoClient` + `ClientStore` exposing `StateFlow<GameState?>`, `SharedFlow<HandRevealPayload>`, optimistic `dispatch(GameAction)`, `fetchLobbyOverview()`, and `DeckLibrary`.
- **Verification:** `./gradlew :core:test` spins up or connects to the Node server on `:3001`, joins a room alongside a headless `ClientStore` from TS, exchanges moves/combat/stack/private-reveals, and verifies identical `GameState`.

### Milestone 1 — Compose for XR Lobby, Deck Library & 2D-in-Spatial Bootstrap
- **Goal:** Boot the app in the Android XR Emulator (and on 2D Android tablets as a fallback!) with full Home Page, Saved Deck Library, Active Game Rejoin, and Game Log & Chat `SpatialPanel`s.
- **Deliverables:**
  - `MainActivity` requesting Full Space mode (`LocalSpatialCapabilities`) with graceful fallback when running in Home Space or on a standard 2D Android phone/tablet.
  - `LobbySpatialPanel` & `DeckEditorSpatialPanel` (clipboard decklist paste, `/api/cards/resolve` integration, commander picker, 1-click room join/rejoin).
  - `GameLogSpatialPanel` with `Chat / Actions / Taps` + per-player filter chips and dual unread badges when collapsed.

### Milestone 2 — ARCore Desk Anchor, Lazy-Susan 4-Seat Table & 3D Card Pool
- **Goal:** Render live 4-player battlefields and zone piles in 3D `SceneCore` space.
- **Deliverables:**
  - `card_rounded.glb` asset + `CardTexturePool` (`OkHttp` disk cache + `Texture.create` + `KhronosPbrMaterial` with `AlphaMode.BLEND`).
  - Horizontal table placement (`AnchorEntity` via ARCore plane tap, plus default ergonomic desk offset `[0m, -0.35m, -0.55m]` in emulator/unanchored mode).
  - `LazySusanCarousel` placing 4 seat playmats (`1.0u = 82mm`) with `Rotate 90° ⟳`, tap-seat-to-focus, and `Auto-Rotate on Turn` spring animation.
  - 3D stacked piles for Library, Command Zone (hiding count badge when `<= 1`), Graveyard, and Exile + `ZoneBrowserSpatialPanel` for "View All".

### Milestone 3 — Tactile Card Manipulation, Pull-to-Enlarge & Near-Field Fade
- **Goal:** Nail 60/72/90fps hand ergonomics, card readability, and camera-occlusion prevention.
- **Deliverables:**
  - `TiltedHandRackController` (`35°` front desk lip + optional left-wrist fan toggle).
  - `InteractableComponent` drag-and-drop between Hand, Battlefield (with optional Snap-to-Grid), and Zone Piles; double-pinch to tap/untap; flip (`cardback.png` vs DFC back face); counter badges.
  - `PullToEnlargeController` implementing `smoothstep(0.60m, 0.38m, d)` (`1.3× → 2.8×`), `+11cm` bottom-edge pinch pivot offset, exponential pose smoothing, automatic Scryfall `normal → png` texture upgrade, and `< 31cm` near-field alpha fade-out (`1.0 → 0.12`).

### Milestone 4 — 3D Floating Stack, Parabolic Combat/Target Arcs & Private Hand Reveal
- **Goal:** Complete multiplayer interaction parity with the web client.
- **Deliverables:**
  - Center `StackColumnController` (`+18cm Y`) with drag-to-cast, permanent `Trigger / Ability` spawning, and `Resolve / 🎯 Target / → Grave / → Hand` `Orbiter` controls.
  - `SplineArcController` rendering 3D parabolic tubes over the table for `game.combat` (attackers & multi-blockers) and `game.arrows` (universal card/player targets), rotating cleanly with the Lazy-Susan carousel.
  - Gesture & menu flow for **Privately Show Hand Card(s)** (`revealHandCards`) + coalescing `PrivateHandRevealPanel` (`Only You`).

### Milestone 5 — Device Polish, Performance Profiling & Mixed-Pod Playtesting
- **Goal:** Smooth 72/90Hz frame pacing during 4-player late-game Commander boards (150+ permanents/tokens).
- **Deliverables:**
  - Entity pooling (`CardEntityPool`) & texture memory cap (evicting unused `745×1040` PNGs back to `488×680` `normal` textures once a card returns to the table).
  - Spatial audio cues (subtle card draw, tap, turn chime, and private-flash sound positioned at the acting player's seat around the table via SceneCore `SpatialAudioTrack`).
  - End-to-end 4-player mixed pod test (2 Web browsers + 2 Android XR clients connected to `192.168.0.195:3001`).
