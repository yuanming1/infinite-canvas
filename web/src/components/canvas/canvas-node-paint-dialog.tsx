import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Button, ColorPicker, InputNumber, Modal, Tooltip, theme as antdTheme } from "antd";
import { Brush, Eraser, ImagePlus, Redo2, RotateCcw, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useImageEditorViewport } from "@/components/canvas/use-image-editor-viewport";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

type Point = { x: number; y: number };
type PaintStroke = { mode: "paint" | "erase" | "clear"; color: string; size: number; points: Point[] };

export function CanvasNodePaintDialog({ dataUrl, open, onClose, onConfirm }: { dataUrl: string; open: boolean; onClose: () => void; onConfirm: (image: Blob) => Promise<void> }) {
    const { t } = useTranslation();
    const { token } = antdTheme.useToken();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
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
        if (!open) return;
        let canceled = false;
        setImage(null);
        setError("");
        setHistorySize({ past: 0, future: 0 });
        historyRef.current = { past: [], future: [] };
        drawingRef.current = null;
        const source = new Image();
        source.crossOrigin = "anonymous";
        source.onload = () => { if (!canceled) setImage(source); };
        source.onerror = () => { if (!canceled) setError(t("canvas.editors.paintLoadFailed")); };
        source.src = dataUrl;
        return () => { canceled = true; };
    }, [dataUrl, open, t]);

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
            if (!context) throw new Error(t("canvas.editors.paintSaveFailed"));
            context.drawImage(image, 0, 0);
            context.drawImage(overlay, 0, 0);
            const blob = await new Promise<Blob>((resolve, reject) => result.toBlob((value) => value ? resolve(value) : reject(new Error(t("canvas.editors.paintSaveFailed"))), "image/png"));
            await onConfirm(blob);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : t("canvas.editors.paintSaveFailed"));
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    return (
        <Modal title={t("canvas.editors.paintTitle")} open={open} onCancel={onClose} footer={null} width={980} centered destroyOnHidden closable={!saving} maskClosable={!saving} keyboard={!saving} modalRender={(node) => <div data-canvas-shortcuts-ignore>{node}</div>} transitionName="" maskTransitionName="">
            <div className="space-y-4" data-canvas-no-zoom>
                <div className="flex flex-wrap items-center gap-2">
                    <Tooltip title={t("canvas.editors.brush")}>
                        <Button type="text" aria-label={t("canvas.editors.brush")} aria-pressed={mode === "paint"} icon={<Brush className="size-4" />} style={mode === "paint" ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : undefined} onClick={() => setMode("paint")} />
                    </Tooltip>
                    <Tooltip title={t("canvas.editors.paintErase")}>
                        <Button type="text" aria-label={t("canvas.editors.paintErase")} aria-pressed={mode === "erase"} icon={<Eraser className="size-4" />} style={mode === "erase" ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : undefined} onClick={() => setMode("erase")} />
                    </Tooltip>
                    <ColorPicker value={color} disabledAlpha onChange={(_, hex) => { setColor(hex); setMode("paint"); }} presets={[{ label: t("canvas.editors.paintColor"), colors: ["#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#8b5cf6", "#ffffff", "#000000"] }]} />
                    <span className="ml-2 text-xs opacity-65">{t("canvas.editors.brushSize")}</span>
                    <InputNumber className="!w-24" aria-label={t("canvas.editors.brushSize")} min={1} precision={0} value={brushSize} suffix="px" onChange={(value) => { if (value && Number.isFinite(value)) setBrushSize(value); }} />
                    <div className="ml-auto flex items-center gap-1">
                        <Tooltip title={t("canvas.undo")}><Button type="text" aria-label={t("canvas.undo")} icon={<Undo2 className="size-4" />} disabled={!historySize.past || saving} onClick={() => changeHistory(false)} /></Tooltip>
                        <Tooltip title={t("canvas.redo")}><Button type="text" aria-label={t("canvas.redo")} icon={<Redo2 className="size-4" />} disabled={!historySize.future || saving} onClick={() => changeHistory(true)} /></Tooltip>
                        <Tooltip title={t("canvas.editors.paintClear")}><Button type="text" aria-label={t("canvas.editors.paintClear")} icon={<RotateCcw className="size-4" />} disabled={!historySize.past || saving} onClick={clear} /></Tooltip>
                    </div>
                </div>
                <div ref={viewport.viewportRef} {...viewport.panHandlers} className={`relative h-[min(62vh,620px)] min-h-[300px] rounded-lg border ${viewport.scrollClassName}`} style={{ borderColor: theme.toolbar.border }}>
                    <div className="relative" style={viewport.contentStyle}>
                        <div ref={viewport.stageRef} className="absolute isolate overflow-hidden select-none" style={viewport.stageStyle}>
                            {image ? (
                                <div className="absolute left-0 top-0" style={viewport.mediaStyle}>
                                    <img src={image.src} crossOrigin="anonymous" alt="" draggable={false} className="absolute inset-0 h-full w-full" />
                                    <canvas ref={canvasRef} width={image.naturalWidth} height={image.naturalHeight} className="absolute inset-0 h-full w-full touch-none" style={{ cursor: viewport.isPanning ? "grabbing" : viewport.spacePressed ? "grab" : "crosshair" }} onPointerDown={startDraw} onPointerMove={draw} onPointerUp={finishDraw} onPointerCancel={cancelDraw} onLostPointerCapture={cancelDraw} />
                                </div>
                            ) : null}
                        </div>
                    </div>
                    {!image && !error ? <div className="absolute inset-0 grid place-items-center text-sm opacity-60">{t("canvas.editors.loading")}</div> : null}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                    <Button type="text" aria-label={t("canvas.editors.zoomOut")} icon={<ZoomOut className="size-4" />} disabled={!viewport.canZoomOut} onClick={viewport.zoomOut} />
                    <button type="button" className="min-w-14 text-center text-xs tabular-nums" onClick={viewport.resetZoom}>{Math.round(viewport.zoom * 100)}%</button>
                    <Button type="text" aria-label={t("canvas.editors.zoomIn")} icon={<ZoomIn className="size-4" />} disabled={!viewport.canZoomIn} onClick={viewport.zoomIn} />
                    <span className="ml-2 text-xs opacity-55">{t("canvas.editors.paintHint")}</span>
                    {image ? <span className="ml-auto text-xs tabular-nums opacity-55">{image.naturalWidth} × {image.naturalHeight} px</span> : null}
                </div>
                {error ? <div role="alert" className="text-sm" style={{ color: token.colorErrorText }}>{error}</div> : null}
                <div className="flex justify-end gap-2">
                    <Button type="text" disabled={saving} onClick={onClose}>{t("common.cancel")}</Button>
                    <Button type="primary" icon={<ImagePlus className="size-4" />} disabled={!image || !historySize.past} loading={saving} onClick={() => void submit()}>{t("canvas.editors.paintSave")}</Button>
                </div>
            </div>
        </Modal>
    );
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
