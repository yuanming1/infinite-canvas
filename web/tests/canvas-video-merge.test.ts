import { afterAll, beforeAll, expect, test } from "bun:test";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const originalSelf = Object.getOwnPropertyDescriptor(globalThis, "self");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
Object.defineProperty(globalThis, "self", { configurable: true, value: { location: { href: import.meta.url } } });
const { transcodeVideoBlobs } = await import("../src/lib/canvas/canvas-video-merge");
type Core = { FS: { writeFile: (path: string, data: string | Uint8Array) => void; readFile: (path: string, options?: { encoding: string }) => string | Uint8Array; unlink: (path: string) => void }; exec: (...args: string[]) => number; ffprobe: (...args: string[]) => number; reset: () => void; setLogger: (handler: (event: { message: string }) => void) => void; setProgress: (handler: (event: { progress: number; time: number }) => void) => void };
let core: Core;
const listeners = { log: new Set<(event: any) => void>(), progress: new Set<(event: any) => void>() };
const engine = {
    on: (event: keyof typeof listeners, callback: (event: any) => void) => { listeners[event].add(callback); },
    off: (event: keyof typeof listeners, callback: (event: any) => void) => { listeners[event].delete(callback); },
    writeFile: async (path: string, data: string | Uint8Array) => { core.FS.writeFile(path, data); return true; },
    readFile: async (path: string, encoding = "binary") => core.FS.readFile(path, { encoding }),
    deleteFile: async (path: string) => { core.FS.unlink(path); return true; },
    exec: async (args: string[]) => { const code = core.exec(...args); core.reset(); return code; },
    ffprobe: async (args: string[]) => { const code = core.ffprobe(...args); core.reset(); return code; },
} as unknown as import("../src/lib/canvas/canvas-video-merge").VideoMergeEngine;

beforeAll(async () => {
    const createCore = (await import("@ffmpeg/core")).default;
    core = await createCore({ wasmBinary: new Uint8Array(await Bun.file(new URL("../node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm", import.meta.url)).arrayBuffer()) });
    core.setLogger((event) => listeners.log.forEach((handler) => handler(event)));
    core.setProgress((event) => listeners.progress.forEach((handler) => handler(event)));
});

afterAll(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
    if (originalSelf) Object.defineProperty(globalThis, "self", originalSelf);
    else Reflect.deleteProperty(globalThis, "self");
});

async function fixture(color: string, size: string, rate: string, tone?: string) {
    const args = ["-f", "lavfi", "-i", `color=c=${color}:s=${size}:r=${rate}:d=0.4`];
    if (tone) args.push("-f", "lavfi", "-i", `sine=frequency=${tone}:duration=0.4`);
    args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", ...(tone ? ["-c:a", "aac"] : []), "fixture.mp4");
    expect(await engine.exec(args)).toBe(0);
    return new Blob([new Uint8Array(await engine.readFile("fixture.mp4") as Uint8Array)], { type: "video/mp4" });
}

async function samplePixel(time: string) {
    expect(await engine.exec(["-ss", time, "-i", "merged.mp4", "-frames:v", "1", "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pixel.bin"])).toBe(0);
    return await engine.readFile("pixel.bin") as Uint8Array;
}

async function audioEnergy(time: string) {
    expect(await engine.exec(["-ss", time, "-i", "merged.mp4", "-t", "0.1", "-map", "0:a:0", "-ac", "1", "-f", "f32le", "audio.bin"])).toBe(0);
    const bytes = new Uint8Array(await engine.readFile("audio.bin") as Uint8Array);
    const samples = new Float32Array(bytes.buffer);
    return samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length;
}

test("real WASM merge preserves arrow order, first-video geometry, sound and a silent middle segment", async () => {
    const sources = [await fixture("red", "64x48", "10", "440"), await fixture("blue", "48x64", "15"), await fixture("lime", "32x32", "20", "880")];
    const originals = await Promise.all(sources.map((blob) => blob.arrayBuffer()));
    const progress: number[] = [];
    const result = await transcodeVideoBlobs(engine, sources, new AbortController().signal, (value) => progress.push(value));
    expect(result.type).toBe("video/mp4");
    expect(result.size).toBeGreaterThan(0);
    await engine.writeFile("merged.mp4", new Uint8Array(await result.arrayBuffer()));
    await engine.ffprobe(["-v", "error", "-show_streams", "-show_format", "-of", "json", "merged.mp4", "-o", "result.json"]);
    const probe = JSON.parse(await engine.readFile("result.json", "utf8") as string);
    const video = probe.streams.find((stream: { codec_type: string }) => stream.codec_type === "video");
    const audio = probe.streams.find((stream: { codec_type: string }) => stream.codec_type === "audio");
    expect([video.width, video.height, video.r_frame_rate, video.pix_fmt]).toEqual([64, 48, "10/1", "yuv420p"]);
    expect([audio.codec_name, audio.sample_rate, audio.channels]).toEqual(["aac", "48000", 2]);
    expect(Math.abs(Number(probe.format.duration) - 1.2)).toBeLessThan(0.15);
    const red = await samplePixel("0.1");
    const blue = await samplePixel("0.6");
    const green = await samplePixel("1.0");
    expect(red[0]).toBeGreaterThan(red[2] * 3);
    expect(blue[2]).toBeGreaterThan(blue[0] * 3);
    expect(green[1]).toBeGreaterThan(green[0] * 3);
    expect(await audioEnergy("0.1")).toBeGreaterThan(0.001);
    expect(await audioEnergy("0.55")).toBeLessThan(0.000001);
    expect(await audioEnergy("1.0")).toBeGreaterThan(0.001);
    expect(progress.at(-1)).toBe(100);
    expect(progress.every((value, index) => !index || value >= progress[index - 1])).toBe(true);
    expect(await Promise.all(sources.map((blob) => blob.arrayBuffer()))).toEqual(originals);
    expect(listeners.progress.size + listeners.log.size).toBe(0);
}, 30000);

test("invalid video fails instead of producing a success Blob and releases its listeners", async () => {
    await expect(transcodeVideoBlobs(engine, [new Blob(["invalid"]), new Blob(["also invalid"])], new AbortController().signal, () => {})).rejects.toThrow();
    expect(listeners.progress.size + listeners.log.size).toBe(0);
});

test("cancellation during real encoding prevents a completed output from being returned", async () => {
    const source = await fixture("red", "64x48", "10");
    const controller = new AbortController();
    await expect(transcodeVideoBlobs(engine, [source, source], controller.signal, () => controller.abort())).rejects.toThrow();
    expect(controller.signal.aborted).toBe(true);
    expect(listeners.progress.size + listeners.log.size).toBe(0);
});
