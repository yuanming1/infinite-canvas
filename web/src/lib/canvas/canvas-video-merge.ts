import type { FFmpeg } from "@ffmpeg/ffmpeg";

import i18n from "@/i18n";
import { getMediaBlob } from "@/services/file-storage";
import { withLocalProxy } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";

type VideoProbe = {
    streams: Array<{ codec_type: string; width?: number; height?: number; r_frame_rate?: string; side_data_list?: Array<{ rotation?: number }> }>;
    format: { duration: string };
};

export type VideoMergeEngine = Pick<FFmpeg, "on" | "off" | "writeFile" | "readFile" | "deleteFile" | "exec" | "ffprobe">;

// Keep the media pipeline separate from Worker loading so real WASM fixtures can exercise it.
export async function transcodeVideoBlobs(engine: VideoMergeEngine, blobs: Blob[], signal: AbortSignal, onProgress: (progress: number) => void) {
    if (blobs.length < 2) throw new Error(i18n.t("canvas.videoMerge.needVideos"));
    let step = 0;
    let lastProgress = -1;
    let lastError = "";
    let width = 0;
    let height = 0;
    let frameRate = "";
    const segments: string[] = [];
    const progress = ({ progress: value }: { progress: number }) => {
        const percent = Math.min(99, Math.floor((step + Math.max(0, Math.min(1, value))) / (blobs.length + 1) * 100));
        if (percent > lastProgress) onProgress(lastProgress = percent);
    };
    const log = ({ message }: { message: string }) => {
        if (/error|invalid|failed|cannot|not found|unsupported/i.test(message)) lastError = message;
    };
    const execute = async (args: string[]) => {
        signal.throwIfAborted();
        lastError = "";
        if (await engine.exec(args) !== 0) throw new Error(lastError || i18n.t("canvas.videoMerge.failed"));
        signal.throwIfAborted();
    };
    engine.on("progress", progress);
    engine.on("log", log);
    try {
        for (const [index, blob] of blobs.entries()) {
            signal.throwIfAborted();
            step = index;
            await engine.writeFile("input", new Uint8Array(await blob.arrayBuffer()));
            signal.throwIfAborted();
            const probePath = `probe-${crypto.randomUUID()}.json`;
            // This core's ffprobe leaves ret=-1 even on success; validate its fresh output instead.
            await engine.ffprobe(["-v", "error", "-show_entries", "stream=codec_type,width,height,r_frame_rate:stream_side_data=rotation:format=duration", "-of", "json", "input", "-o", probePath]);
            let probe: VideoProbe;
            try { probe = JSON.parse(await engine.readFile(probePath, "utf8") as string) as VideoProbe; }
            catch { throw new Error(i18n.t("canvas.videoMerge.invalidVideo", { index: index + 1 })); }
            const video = probe.streams?.find((stream) => stream.codec_type === "video");
            const duration = Number(probe.format?.duration);
            if (!video?.width || !video.height || !Number.isFinite(duration) || duration <= 0) throw new Error(i18n.t("canvas.videoMerge.invalidVideo", { index: index + 1 }));
            if (!index) {
                const rotated = Math.abs(video.side_data_list?.find((side) => side.rotation)?.rotation || 0) % 180 === 90;
                width = Math.ceil((rotated ? video.height : video.width) / 2) * 2;
                height = Math.ceil((rotated ? video.width : video.height) / 2) * 2;
                frameRate = video.r_frame_rate || "";
                const [numerator, denominator = "1"] = frameRate.split("/");
                const fps = Number(numerator) / Number(denominator);
                if (!/^\d+(?:\/\d+)?$/.test(frameRate) || !Number.isFinite(fps) || fps <= 0) throw new Error(i18n.t("canvas.videoMerge.invalidVideo", { index: 1 }));
            }
            const hasAudio = probe.streams.some((stream) => stream.codec_type === "audio");
            const segment = `segment-${index}.mp4`;
            await execute([
                "-i", "input",
                ...(!hasAudio ? ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"] : []),
                "-map", "0:v:0", "-map", hasAudio ? "0:a:0" : "1:a:0",
                "-vf", `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${frameRate}`,
                "-af", "aresample=48000:async=1:first_pts=0,apad",
                "-t", String(duration), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", "-ac", "2", segment,
            ]);
            segments.push(segment);
            await engine.deleteFile("input");
            await engine.deleteFile(probePath);
            step = index + 1;
            progress({ progress: 0 });
        }
        await engine.writeFile("segments.txt", segments.map((file) => `file '${file}'`).join("\n"));
        await execute(["-f", "concat", "-safe", "0", "-i", "segments.txt", "-c", "copy", "-movflags", "+faststart", "output.mp4"]);
        const output = await engine.readFile("output.mp4");
        signal.throwIfAborted();
        if (!(output instanceof Uint8Array) || !output.byteLength) throw new Error(i18n.t("canvas.videoMerge.failed"));
        onProgress(100);
        return new Blob([new Uint8Array(output)], { type: "video/mp4" });
    } finally {
        engine.off("progress", progress);
        engine.off("log", log);
    }
}

export async function mergeCanvasVideos(sources: CanvasNodeData[], signal: AbortSignal, onProgress: (progress: number) => void) {
    signal.throwIfAborted();
    const [{ FFmpeg }, { default: coreURL }, { default: wasmURL }] = await Promise.all([import("@ffmpeg/ffmpeg"), import("@ffmpeg/core?url"), import("@ffmpeg/core/wasm?url")]);
    signal.throwIfAborted();
    const engine = new FFmpeg();
    const abort = () => engine.terminate();
    signal.addEventListener("abort", abort, { once: true });
    try {
        await engine.load({ coreURL: new URL(coreURL, window.location.href).href, wasmURL: new URL(wasmURL, window.location.href).href });
        const blobs: Blob[] = [];
        for (const source of sources) {
            signal.throwIfAborted();
            const metadata = source.metadata;
            let blob = metadata?.storageKey ? await getMediaBlob(metadata.storageKey) : null;
            if (!blob) {
                const response = await fetch(withLocalProxy(metadata?.content || ""), { signal });
                if (!response.ok) throw new Error(i18n.t("canvas.videoMerge.loadFailed", { name: source.title }));
                blob = await response.blob();
            }
            if (!blob.size) throw new Error(i18n.t("canvas.videoMerge.loadFailed", { name: source.title }));
            blobs.push(blob);
        }
        return await transcodeVideoBlobs(engine, blobs, signal, onProgress);
    } finally {
        signal.removeEventListener("abort", abort);
        engine.terminate();
    }
}
