import express from 'express';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import type {
    ClientToServerEvents,
    InterServerEvents,
    ServerToClientEvents,
    SocketData,
} from '@shared/protocol';
import { RoomManager } from './roomManager';
import {
    type ImageFace,
    type ImageSize,
    ScryfallServerCache,
} from './scryfallService';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const projectRoot = join(__dirname, '..');

export interface CreateServerOptions {
    cacheDir?: string;
    fetchFn?: typeof fetch;
    minScryfallIntervalMs?: number;
}

export function createVizzerdrixServer(options?: CreateServerOptions) {
    const app = express();
    app.use(express.json({ limit: '1mb' }));

    const httpServer = http.createServer(app);
    const io = new Server<
        ClientToServerEvents,
        ServerToClientEvents,
        InterServerEvents,
        SocketData
    >(httpServer, {
        cors: {
            origin: '*',
            methods: ['GET', 'POST'],
        },
    });

    const scryfallCache = new ScryfallServerCache({
        cacheDir:
            options?.cacheDir ?? join(projectRoot, '.cache', 'scryfall'),
        fetchFn: options?.fetchFn,
        minRequestIntervalMs: options?.minScryfallIntervalMs,
    });

    // Server-cached Scryfall card resolution endpoint
    app.post('/api/cards/resolve', async (req, res) => {
        try {
            const names = Array.isArray(req.body?.names)
                ? (req.body.names as string[])
                : [];
            const ids = Array.isArray(req.body?.ids)
                ? (req.body.ids as string[])
                : [];

            const result = await scryfallCache.resolveCards({ names, ids });
            res.json(result);
        } catch (err) {
            console.error('/api/cards/resolve error:', err);
            res.status(502).json({ error: 'Failed resolving Scryfall cards' });
        }
    });

    // Server-cached & re-served Scryfall card image endpoint
    app.get('/api/cards/image/:scryfallId', async (req, res) => {
        const scryfallId = req.params.scryfallId?.trim();
        if (!scryfallId || !/^[a-fA-F0-9-]{8,64}$/.test(scryfallId)) {
            res.status(400).send('Invalid card ID');
            return;
        }

        const faceParam = req.query.face === 'back' ? 'back' : 'front';
        const sizeQuery = String(req.query.size ?? 'large');
        const sizeParam: ImageSize =
            sizeQuery === 'small' || sizeQuery === 'normal'
                ? sizeQuery
                : 'large';

        try {
            const cached = await scryfallCache.ensureCardImageCached(
                scryfallId,
                faceParam as ImageFace,
                sizeParam
            );
            if (!cached) {
                res.status(404).send('Card image not found');
                return;
            }

            res.setHeader('Content-Type', 'image/jpeg');
            res.setHeader(
                'Cache-Control',
                'public, max-age=604800, immutable'
            );
            res.setHeader('Access-Control-Allow-Origin', '*');

            if (cached.buffer) {
                res.send(cached.buffer);
            } else {
                res.sendFile(cached.diskPath);
            }
        } catch (err) {
            console.error('/api/cards/image error:', err);
            res.status(502).send('Error fetching card image');
        }
    });

    const isProduction = process.env.NODE_ENV === 'production';
    const staticPath = isProduction
        ? join(projectRoot, 'dist')
        : join(projectRoot, 'public');

    app.use(express.static(staticPath));

    const roomManager = new RoomManager(io);

    const sweepInterval = setInterval(() => {
        roomManager.runPeriodicSweep();
    }, 30 * 1000);
    sweepInterval.unref();

    return {
        app,
        httpServer,
        io,
        roomManager,
        scryfallCache,
        staticPath,
        isProduction,
        sweepInterval,
    };
}

// Start listening when executed directly
const isDirectEntry =
    process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectEntry) {
    const PORT = Number(process.env.PORT) || 3001;
    const { httpServer, staticPath, isProduction } = createVizzerdrixServer();
    console.log(
        `${isProduction ? 'Production' : 'Development'} mode: serving static files from ${staticPath}`
    );
    httpServer.listen(PORT, () => {
        console.log(`Vizzerdrix server running on port ${PORT}`);
    });
}
