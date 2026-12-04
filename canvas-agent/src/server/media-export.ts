import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import type { CanvasNode } from "../canvas/types.js";

const exec = promisify(execFile);

/** 浏览器缓存中的媒体复制到本机临时目录；原画布及 IndexedDB 均不变。 */
export async function exportCanvasMedia(data: Buffer, projectId: string, node: CanvasNode, keyframes: number) {
    const root = path.join(os.tmpdir(), "infinite-canvas-media", safe(projectId));
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(path.join(root, "export-"));
    const extension = node.type === "video" ? ".mp4" : imageExtension(String(node.metadata?.mimeType || "image/png"));
    const filePath = path.join(directory, `${safe(node.id)}${extension}`);
    await writeFile(filePath, data);
    const frames: Array<{ time: number; path: string }> = [];
    let frameError: string | undefined;
    if (node.type === "video" && keyframes > 0) {
        try {
            const duration = await videoDuration(filePath);
            for (let index = 0; index < keyframes; index++) {
                const time = keyframes === 1 ? 0 : Math.max(0, (duration - 0.15) * index / (keyframes - 1));
                const framePath = path.join(directory, `frame-${String(index + 1).padStart(2, "0")}.jpg`);
                await exec("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-ss", String(time), "-i", filePath, "-frames:v", "1", framePath], { timeout: 30000 });
                frames.push({ time: Number(time.toFixed(3)), path: framePath });
            }
        } catch (error) {
            frameError = error instanceof Error ? error.message : String(error);
        }
    }
    return { nodeId: node.id, type: node.type, title: node.title, filePath, bytes: data.length, frames, ...(frameError ? { frameError } : {}) };
}

async function videoDuration(file: string) {
    const { stdout } = await exec("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file], { timeout: 15000 });
    const seconds = Number(stdout.trim());
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("无法读取视频时长");
    return seconds;
}

function safe(value: string) {
    return value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100) || "media";
}

function imageExtension(mimeType: string) {
    return ({ "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif", "image/avif": ".avif" } as Record<string, string>)[mimeType] || ".png";
}
