# Vizzerdrix - Multiplayer Card Game

A real-time multiplayer tabletop card game built with TypeScript, Node.js, Express 5, Socket.IO, Tailwind CSS, and Vite.

## Prerequisites

- Node.js v22.19.0 or later
- npm v10.9.3 or later

## Setup

```bash
cd multiplayer/
npm install
```

## Development

Run both the Express + Socket.IO backend and the Vite dev server:

```bash
# Terminal 1: Start Socket.IO & Express server (port 3001)
npm start

# Terminal 2: Start Vite dev server (port 3000, proxies /socket.io to 3001)
npm run dev
```

- **Dev Game URL**: http://localhost:3000

## Testing & Typechecking

```bash
# Run Vitest unit & Socket.IO integration tests
npm test

# Run strict TypeScript typechecking across shared, client-core, server, and public
npm run typecheck
```

## Production

```bash
# Build Tailwind CSS, typecheck, bundle frontend, and copy static assets to dist/
npm run build:full

# Start production server (serves dist/ + Socket.IO on port 3001)
npm run start:prod
```

- **Production URL**: http://localhost:3001

## Available Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start Vite development server (`:3000`) |
| `npm start` | Start Express + Socket.IO server (`:3001`) |
| `npm test` | Run Vitest unit & integration test suite |
| `npm run typecheck` | Run `tsc --noEmit` strict typechecking |
| `npm run build-css` | Build Tailwind CSS |
| `npm run watch-css` | Watch Tailwind CSS for changes |
| `npm run build` | Bundle frontend with Vite |
| `npm run build:full` | Build CSS + typecheck + bundle frontend + copy assets |
| `npm run start:prod` | Start production server serving `dist/` |
| `npm run deploy` | Build everything and start production server |
| `npm run deploy:remote` | Pull, rebuild, and restart `vizzerdrix.service` on the remote host |
| `npm run deploy:status` | Check deployed commit and `vizzerdrix.service` status on the remote host |

## Project Architecture

```text
multiplayer/
├── shared/                # Isomorphic pure TypeScript (types, action protocol, reducer, coalescing game log)
├── client-core/           # DOM-free headless client SDK (ClientStore, SocketClient, DeckParser, ScryfallClient)
├── server/                # Node.js Express + Socket.IO server & RoomManager
├── public/                # 2D Web UI (Vite root)
│   ├── index.html         # Application markup
│   ├── main.ts            # Thin 2D frontend bootstrap
│   ├── services/          # Browser Pica resizer & normalized grid helpers
│   └── ui/                # Modular Vanilla TS views, context menus, shortcuts, game log, & modals
├── tests/                 # Vitest unit & Socket.IO integration tests
├── dist/                  # Production build output
└── src/input.css          # Tailwind CSS entrypoint
```

## Future Client Roadmap

- **Android XR (Jetpack XR — SceneCore + Compose for XR):** See [docs/ANDROID_XR_ROADMAP.md](docs/ANDROID_XR_ROADMAP.md) for the spatial 4-sided "Lazy-Susan" table design, pull-to-enlarge + near-field anti-occlusion fade formulas, `:core` Kotlin store architecture, and phased implementation milestones.
