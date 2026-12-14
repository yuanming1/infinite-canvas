import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { toolInputSchemas } from "@infinite-canvas/shared/canvas/tools/schemas";
import type { FsStorage } from "../storage/fs-storage.js";

const reference = z.object({ nodeId: z.string(), kind: z.enum(["image", "video"]), storageKey: z.string().min(1) }).strict();
const exec = promisify(execFile);
const extensions: Record<string, string> = {
    "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif",
    "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
};

export async function exportCanvasMedia(storage: FsStorage, response: unknown, input: unknown, signal?: AbortSignal) {
    const { kind, storageKey, nodeId } = reference.parse(response);
    const { keyframes = 3 } = toolInputSchemas.canvas_export_media.parse(input);
    const asset = await storage.openAsset(kind === "image" ? "images" : "media", storageKey);
    if (!asset) throw new Error("NODE_NOT_FOUND");
    let filePath: string;
    try {
        const directory = await mkdtemp(path.join(tmpdir(), "infinite-canvas-media-"));
        filePath = path.join(directory, "original." + (extensions[asset.mime] ?? "bin"));
        await pipeline(asset.handle.createReadStream({ autoClose: false }), createWriteStream(filePath, { flags: "wx", mode: 0o600 }), { signal });
    } finally {
        await asset.handle.close();
    }
    const frames: { time: number; path: string }[] = [];
    if (kind === "video" && keyframes > 0) {
        try {
            const probe = await exec("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", filePath], { timeout: 15000, signal });
            const duration = Number(probe.stdout.trim());
            if (!Number.isFinite(duration) || duration <= 0) throw new Error("INVALID_DURATION");
            for (let i = 0; i < keyframes; i++) {
                const time = keyframes === 1 ? 0 : Math.max(0, (duration - 0.15) * i / (keyframes - 1));
                const framePath = path.join(path.dirname(filePath), `frame-${i + 1}.jpg`);
                await exec("ffmpeg", ["-v", "error", "-ss", String(time), "-i", filePath, "-frames:v", "1", framePath], { timeout: 30000, signal });
                frames.push({ time, path: framePath });
            }
        } catch {
            signal?.throwIfAborted();
            return { nodeId, filePath, frames, frameError: "视频截帧失败，请检查 FFmpeg 与视频文件。" };
        }
    }
    return { nodeId, filePath, frames };
}
