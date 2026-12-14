import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { useImageEditorViewport } from "./use-image-editor-viewport";
import { CanvasDialog } from "./canvas-dialog";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";

type Point = { x: number; y: number };
type PaintStroke = { mode: "paint" | "erase" | "clear"; color: string; size: number; points: Point[] };

export function CanvasNodePaintDialog({ dataUrl, open, onLoad, onClose, onConfirm }: { dataUrl?: string; open: boolean; onLoad: () => void; onClose: () => void; onConfirm: (image: Blob) => Promise<void> }) {
    const loadOriginal = useRef(onLoad);
    useEffect(() => { loadOriginal.current(); }, []);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const drawingRef = useRef<{ pointerId: number; stroke: PaintStroke } | null>(null);
    const historyRef = useRef<{ past: PaintStroke[]; future: PaintStroke[] }>({ past: [], future: [] });
    const savingRef = useRef(false);
    const [image, setImage] = useState<HTMLImageElement | null>(null);
    const [color, setColor] = useState("#ef4444");
    const [brushSize, setBrushSize] = useState(8);
    const [mode, setMode] = useState<"paint" | "erase">("paint");
    const [historySize, setHistorySize] = useState({ past: 0, future: 0 });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const viewport = useImageEditorViewport(image, open);

    useEffect(() => {
        if (!open || !dataUrl) return;
        let canceled = false;
        setImage(null);
        setError("");
        setHistorySize({ past: 0, future: 0 });
        historyRef.current = { past: [], future: [] };
        drawingRef.current = null;
        const source = new Image();
        source.crossOrigin = "anonymous";
        source.onload = () => { if (!canceled) setImage(source); };
        source.onerror = () => { if (!canceled) setError("读取原图失败"); };
        source.src = dataUrl;
        return () => { canceled = true; };
    }, [dataUrl, open]);

    const replay = useCallback(() => {
        const canvas = canvasRef.current;
        const context = canvas?.getContext("2d");
        if (!canvas || !context) return;
        context.clearRect(0, 0, canvas.width, canvas.height);
        for (const stroke of historyRef.current.past) {
            if (stroke.mode === "clear") {
                context.clearRect(0, 0, canvas.width, canvas.height);
                continue;
            }
            stroke.points.forEach((point, index) => drawSegment(context, stroke, stroke.points[index - 1] || point, point));
        }
        setHistorySize({ past: historyRef.current.past.length, future: historyRef.current.future.length });
    }, []);

    const cancelDraw = useCallback(() => {
        if (!drawingRef.current) return;
        drawingRef.current = null;
        replay();
    }, [replay]);

    const changeHistory = useCallback((redo: boolean) => {
        if (drawingRef.current || savingRef.current) return;
        const { past, future } = historyRef.current;
        const stroke = (redo ? future : past).pop();
        if (!stroke) return;
        (redo ? past : future).push(stroke);
        replay();
    }, [replay]);

    useEffect(() => {
        if (!open) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("input,textarea,[contenteditable='true']")) return;
            const key = event.key.toLowerCase();
            if (!(event.ctrlKey || event.metaKey) || event.altKey || (key !== "z" && key !== "y")) return;
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            changeHistory(key === "y" || event.shiftKey);
        };
        window.addEventListener("keydown", handleKeyDown, true);
        window.addEventListener("blur", cancelDraw);
        return () => {
            window.removeEventListener("keydown", handleKeyDown, true);
            window.removeEventListener("blur", cancelDraw);
        };
    }, [cancelDraw, changeHistory, open]);

    const draw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        const active = drawingRef.current;
        const context = event.currentTarget.getContext("2d");
        if (!active || active.pointerId !== event.pointerId || !context) return;
        const canvas = event.currentTarget;
        const rect = canvas.getBoundingClientRect();
        const point = { x: (event.clientX - rect.left) * canvas.width / rect.width, y: (event.clientY - rect.top) * canvas.height / rect.height };
        const previous = active.stroke.points.at(-1) || point;
        drawSegment(context, active.stroke, previous, point);
        active.stroke.points.push(point);
    };

    const startDraw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (event.button !== 0 || drawingRef.current || savingRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        drawingRef.current = { pointerId: event.pointerId, stroke: { mode, color, size: brushSize, points: [] } };
        draw(event);
        setError("");
    };

    const finishDraw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        const active = drawingRef.current;
        if (!active || active.pointerId !== event.pointerId) return;
        draw(event);
        drawingRef.current = null;
        historyRef.current.past.push(active.stroke);
        historyRef.current.future = [];
        setHistorySize({ past: historyRef.current.past.length, future: 0 });
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    };

    const clear = () => {
        if (drawingRef.current || savingRef.current) return;
        historyRef.current.past.push({ mode: "clear", color, size: brushSize, points: [] });
        historyRef.current.future = [];
        replay();
    };

    const submit = async () => {
        const overlay = canvasRef.current;
        if (!image || !overlay || drawingRef.current || savingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        setError("");
        try {
            const result = document.createElement("canvas");
            result.width = image.naturalWidth;
            result.height = image.naturalHeight;
            const context = result.getContext("2d");
            if (!context) throw new Error("保存标注失败");
            context.drawImage(image, 0, 0);
            context.drawImage(overlay, 0, 0);
            const blob = await new Promise<Blob>((resolve, reject) => result.toBlob((value) => value ? resolve(value) : reject(new Error("保存标注失败")), "image/png"));
            await onConfirm(blob);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "保存标注失败");
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    return <CanvasDialog title="画笔标注" open={open} width={980} onClose={() => { if (!saving) onClose(); }}>
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <Button variant="ghost" aria-pressed={mode === "paint"} onClick={() => setMode("paint")}>画笔</Button>
                <Button variant="ghost" aria-pressed={mode === "erase"} onClick={() => setMode("erase")}>橡皮擦</Button>
                <input type="color" aria-label="画笔颜色" value={color} onChange={(event) => { setColor(event.target.value); setMode("paint"); }} />
                <input type="number" aria-label="画笔粗细" min={1} className="w-20 rounded border bg-background px-2" value={brushSize}
                    onChange={(event) => { if (event.target.valueAsNumber >= 1) setBrushSize(event.target.valueAsNumber); }} />
                <Button variant="ghost" disabled={!historySize.past || saving} onClick={() => changeHistory(false)}>撤销</Button>
                <Button variant="ghost" disabled={!historySize.future || saving} onClick={() => changeHistory(true)}>重做</Button>
                <Button variant="ghost" disabled={!historySize.past || saving} onClick={clear}>清空</Button>
            </div>
            <div ref={viewport.viewportRef} {...viewport.panHandlers} className={`relative h-[min(62vh,620px)] min-h-[300px] rounded-lg border ${viewport.scrollClassName}`}>
                <div className="relative" style={viewport.contentStyle}>
                    <div ref={viewport.stageRef} className="absolute isolate overflow-hidden select-none" style={viewport.stageStyle}>
                        {image && <div className="absolute left-0 top-0" style={viewport.mediaStyle}>
                            <img src={image.src} alt="" draggable={false} className="absolute inset-0 h-full w-full" />
                            <canvas ref={canvasRef} width={image.naturalWidth} height={image.naturalHeight} className="absolute inset-0 h-full w-full touch-none"
                                style={{ cursor: viewport.isPanning ? "grabbing" : viewport.spacePressed ? "grab" : "crosshair" }}
                                onPointerDown={(event) => { if (!viewport.spacePressed) startDraw(event); }} onPointerMove={draw} onPointerUp={finishDraw} onPointerCancel={cancelDraw} onLostPointerCapture={cancelDraw} />
                        </div>}
                    </div>
                </div>
                {!image && !error && <p role="status" className="absolute inset-0 grid place-items-center text-sm opacity-60">正在加载原图…</p>}
            </div>
            <div className="flex gap-2">
                <Button variant="ghost" disabled={!viewport.canZoomOut} onClick={viewport.zoomOut}>缩小</Button>
                <Button variant="ghost" onClick={viewport.resetZoom}>{Math.round(viewport.zoom * 100)}%</Button>
                <Button variant="ghost" disabled={!viewport.canZoomIn} onClick={viewport.zoomIn}>放大</Button>
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <div className="flex justify-end gap-2">
                <Button variant="ghost" disabled={saving} onClick={onClose}>取消</Button>
                <Button disabled={!image || !historySize.past || saving} onClick={() => void submit()}>{saving ? "正在保存…" : "保存为新节点"}</Button>
            </div>
        </div>
    </CanvasDialog>;
}

function drawSegment(context: CanvasRenderingContext2D, stroke: PaintStroke, from: Point, to: Point) {
    context.globalCompositeOperation = stroke.mode === "erase" ? "destination-out" : "source-over";
    context.strokeStyle = stroke.color;
    context.fillStyle = stroke.color;
    context.lineWidth = stroke.size;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    if (from.x === to.x && from.y === to.y) {
        context.arc(to.x, to.y, stroke.size / 2, 0, Math.PI * 2);
        context.fill();
    } else {
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
        context.stroke();
    }
}
