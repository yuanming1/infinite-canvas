import { useEffect, useRef, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { CanvasNodeData, Position } from "@infinite-canvas/shared/canvas/schema/canvas";
import { CanvasDialog } from "./canvas-dialog";

export function CanvasVideoMergeDialog({ signal, readSources, onClose, onSave }: {
    signal: AbortSignal;
    readSources: () => CanvasNodeData[];
    onClose: () => void;
    onSave: (blob: Blob, position: Position) => Promise<void>;
}) {
    const controller = useRef<AbortController | null>(null);
    const [progress, setProgress] = useState(0);
    const [error, setError] = useState("");
    const [status, setStatus] = useState<"idle" | "merging" | "saving">("idle");
    useEffect(() => () => controller.current?.abort(), []);

    const start = async () => {
        if (controller.current) return;
        const run = new AbortController();
        controller.current = run;
        const active = AbortSignal.any([signal, run.signal]);
        setError("");
        setProgress(0);
        setStatus("merging");
        try {
            const sources = readSources();
            const { mergeCanvasVideos } = await import("@workbench/lib/canvas/canvas-video-merge");
            const blob = await mergeCanvasVideos(sources, active, setProgress);
            active.throwIfAborted();
            const latest = readSources();
            if (latest.some((node, i) => node.metadata?.storageKey !== sources[i].metadata?.storageKey ||
                node.metadata?.content !== sources[i].metadata?.content)) throw new Error("来源视频已更改，请重试");
            setStatus("saving");
            const last = latest[latest.length - 1];
            await onSave(blob, { x: Math.max(...latest.map((node) => node.position.x + node.width)) + 96, y: last.position.y });
            if (!active.aborted) onClose();
        } catch (error) {
            if (!active.aborted) setError(error instanceof Error ? error.message : String(error));
        } finally {
            controller.current = null;
            if (!signal.aborted) setStatus("idle");
        }
    };

    const startOnConnect = useRef(start);
    useEffect(() => {
        // Defer one microtask so the development effect replay can cancel its first attempt.
        let active = true;
        queueMicrotask(() => { if (active) void startOnConnect.current(); });
        return () => { active = false; };
    }, []);

    return <CanvasDialog title="合并连线视频" open width={420} onClose={() => { if (status !== "saving") onClose(); }}>
        <p className="text-sm">视频将按连线顺序拼接，结果保存为新的 MP4 节点。</p>
        {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
        {status === "merging" && <progress className="mt-3 w-full" aria-label="视频合并进度" max={100} value={progress} />}
        {status === "saving" && <p role="status" className="mt-3 text-sm">正在保存视频…</p>}
        <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" disabled={status === "saving"} onClick={onClose}>{status === "merging" ? "停止" : "取消"}</Button>
            <Button disabled={status !== "idle"} onClick={() => void start()}>{error ? "重试" : "开始合并"}</Button>
        </div>
    </CanvasDialog>;
}
