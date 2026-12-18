declare module 'pica' {
    export interface PicaResizeOptions {
        quality?: 0 | 1 | 2 | 3;
        alpha?: boolean;
        unsharpAmount?: number;
        unsharpRadius?: number;
        unsharpThreshold?: number;
    }

    export default class Pica {
        resize(
            from: HTMLCanvasElement | HTMLImageElement,
            to: HTMLCanvasElement,
            options?: PicaResizeOptions
        ): Promise<HTMLCanvasElement>;
    }
}
