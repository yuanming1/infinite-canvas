import i18n from "@/i18n";
import { imageToDataUrl } from "@/services/image-storage";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { getCanvasSceneReferenceIdentity } from "./canvas-scene-reference";

export const MERGED_IMAGE_MAX_BYTES = 10_000_000;

export type MergeImageSource = { id: string; title: string; url: string; storageKey?: string };
export type LoadedMergeImage = { source: MergeImageSource; image: HTMLImageElement };
export type MergeImageOptions = { layout: "grid" | "horizontal" | "vertical"; showNames: boolean };
export type MergedImage = { blob: Blob; width: number; height: number };

export function getMergeImageSources(nodes: CanvasNodeData[], selectedIds: Set<string>): MergeImageSource[] {
    if (!selectedIds.size) return [];
    const included = new Set(selectedIds);
    // 选中分组时展开其子节点；Set 同时避免分组与图片都选中时重复加入。
    let previousSize = -1;
    while (previousSize !== included.size) {
        previousSize = included.size;
        for (const node of nodes) {
            if (node.metadata?.groupId && included.has(node.metadata.groupId)) included.add(node.id);
        }
    }
    const sources = nodes.flatMap((node) => {
        if (!included.has(node.id) || node.type !== CanvasNodeType.Image) return [];
        const images = node.metadata?.images?.filter((image) => image.content) || [];
        if (images.length) return images.map((image, index) => ({ id: `${node.id}:${image.id}`, title: images.length > 1 ? `${node.title} · ${index + 1}` : node.title, url: image.content, storageKey: image.storageKey }));
        return node.metadata?.content ? [{ id: node.id, title: node.title, url: node.metadata.content, storageKey: node.metadata.storageKey }] : [];
    });
    const identities = sources.map((source) => getCanvasSceneReferenceIdentity(source.title));
    if (identities.length && identities.every((identity) => identity && identity.scene === identities[0]?.scene)) {
        const views = ["正面全景", "背面全景", "左面全景", "右面全景", "空间俯视图"];
        sources.sort((a, b) => views.indexOf(getCanvasSceneReferenceIdentity(a.title)!.view) - views.indexOf(getCanvasSceneReferenceIdentity(b.title)!.view));
    }
    return sources;
}

export async function loadMergeImages(sources: MergeImageSource[], signal: AbortSignal): Promise<LoadedMergeImage[]> {
    const loaded: LoadedMergeImage[] = [];
    try {
        for (const source of sources) {
            signal.throwIfAborted();
            try {
                const url = await imageToDataUrl({ url: source.url, storageKey: source.storageKey }, { signal });
                const image = await new Promise<HTMLImageElement>((resolve, reject) => {
                    const image = new Image();
                    const cleanup = () => {
                        image.onload = null;
                        image.onerror = null;
                        signal.removeEventListener("abort", abort);
                    };
                    const abort = () => {
                        cleanup();
                        image.src = "";
                        reject(signal.reason);
                    };
                    image.onload = () => {
                        cleanup();
                        if (image.naturalWidth && image.naturalHeight) resolve(image);
                        else reject(new Error(i18n.t("common.imageReadFailed")));
                    };
                    image.onerror = () => {
                        cleanup();
                        reject(new Error(i18n.t("common.imageReadFailed")));
                    };
                    if (signal.aborted) return abort();
                    signal.addEventListener("abort", abort, { once: true });
                    image.src = url;
                });
                loaded.push({ source, image });
            } catch (error) {
                signal.throwIfAborted();
                throw new Error(i18n.t("canvas.imageMerge.loadFailed", { name: source.title }), { cause: error });
            }
        }
        signal.throwIfAborted();
        return loaded;
    } catch (error) {
        releaseMergeImages(loaded);
        throw error;
    }
}

export function releaseMergeImages(images: LoadedMergeImage[]) {
    images.forEach(({ image }) => { image.src = ""; });
}

export function getMergeLayout(sizes: { width: number; height: number }[], options: MergeImageOptions) {
    if (sizes.length < 2 || sizes.some(({ width, height }) => !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)) throw new Error(i18n.t("canvas.imageMerge.needImages"));
    const columns = options.layout === "horizontal" ? sizes.length : options.layout === "vertical" ? 1 : Math.ceil(Math.sqrt(sizes.length));
    const rows = Math.ceil(sizes.length / columns);
    const cellWidth = Math.max(...sizes.map(({ width }) => width));
    const cellHeight = Math.max(...sizes.map(({ height }) => height));
    const labelHeight = options.showNames ? Math.max(32, Math.round(cellWidth * 0.055)) : 0;
    const cells = sizes.map((size, index) => {
        const row = Math.floor(index / columns);
        const rowCount = Math.min(columns, sizes.length - row * columns);
        return {
            x: (index % columns) * cellWidth + ((columns - rowCount) * cellWidth) / 2 + (cellWidth - size.width) / 2,
            y: row * (cellHeight + labelHeight) + (cellHeight - size.height) / 2,
            width: size.width,
            height: size.height,
            labelY: (row + 1) * (cellHeight + labelHeight) - labelHeight / 2,
        };
    });
    return { width: columns * cellWidth, height: rows * (cellHeight + labelHeight), cells, labelHeight, cellWidth };
}

export async function mergeImages(images: LoadedMergeImage[], options: MergeImageOptions, signal: AbortSignal): Promise<MergedImage> {
    signal.throwIfAborted();
    const layout = getMergeLayout(images.map(({ image }) => ({ width: image.naturalWidth, height: image.naturalHeight })), options);
    const canvas = document.createElement("canvas");
    canvas.width = layout.width;
    canvas.height = layout.height;
    try {
        const context = canvas.getContext("2d");
        if (!context) throw new Error(i18n.t("canvas.imageMerge.encodeFailed"));
        // JPEG 成品使用固定白底，避免透明区域在导出时变黑，也不随编辑器主题改变。
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        images.forEach(({ image, source }, index) => {
            signal.throwIfAborted();
            const cell = layout.cells[index];
            context.drawImage(image, cell.x, cell.y, cell.width, cell.height);
            if (layout.labelHeight) {
                context.fillStyle = "#292524";
                context.textAlign = "center";
                context.textBaseline = "middle";
                context.font = `${Math.round(layout.labelHeight * 0.45)}px sans-serif`;
                context.fillText(source.title, cell.x + cell.width / 2, cell.labelY, layout.cellWidth * 0.94);
            }
        });
        return await compressMergedCanvas(canvas, signal);
    } finally {
        canvas.width = canvas.height = 1;
    }
}

export async function compressMergedCanvas(source: HTMLCanvasElement, signal: AbortSignal): Promise<MergedImage> {
    let canvas = source;
    try {
        while (true) {
            const full = await encodeJpeg(canvas, 1, signal);
            if (full.size <= MERGED_IMAGE_MAX_BYTES) return { blob: full, width: canvas.width, height: canvas.height };
            const minimum = await encodeJpeg(canvas, 0, signal);
            if (minimum.size <= MERGED_IMAGE_MAX_BYTES) {
                let blob = minimum;
                let low = 0;
                let high = 100;
                // 在完整的 JPEG 质量百分比范围内找可容纳的最高质量。
                while (high - low > 1) {
                    const middle = Math.floor((low + high) / 2);
                    const candidate = await encodeJpeg(canvas, middle / 100, signal);
                    if (candidate.size <= MERGED_IMAGE_MAX_BYTES) {
                        low = middle;
                        blob = candidate;
                    } else high = middle;
                }
                return { blob, width: canvas.width, height: canvas.height };
            }
            if (canvas.width === 1 && canvas.height === 1) throw new Error(i18n.t("canvas.imageMerge.encodeFailed"));
            const scale = Math.sqrt(MERGED_IMAGE_MAX_BYTES / minimum.size);
            const next = document.createElement("canvas");
            next.width = Math.max(1, Math.min(canvas.width - 1, Math.floor(canvas.width * scale)));
            next.height = Math.max(1, Math.min(canvas.height - 1, Math.floor(canvas.height * scale)));
            const context = next.getContext("2d");
            if (!context) throw new Error(i18n.t("canvas.imageMerge.encodeFailed"));
            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = "high";
            context.drawImage(canvas, 0, 0, next.width, next.height);
            if (canvas !== source) canvas.width = canvas.height = 1;
            canvas = next;
        }
    } finally {
        if (canvas !== source) canvas.width = canvas.height = 1;
    }
}

async function encodeJpeg(canvas: HTMLCanvasElement, quality: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    signal.throwIfAborted();
    if (!blob?.size || blob.type !== "image/jpeg") throw new Error(i18n.t("canvas.imageMerge.encodeFailed"));
    return blob;
}
