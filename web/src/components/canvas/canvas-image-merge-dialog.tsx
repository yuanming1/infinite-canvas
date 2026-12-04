import { useEffect, useRef, useState } from "react";
import { App, Button, Checkbox, Modal, Segmented, Spin } from "antd";
import { ArrowDown, ArrowUp, Download, ImagePlus } from "lucide-react";
import { saveAs } from "file-saver";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { loadMergeImages, mergeImages, releaseMergeImages, type LoadedMergeImage, type MergeImageOptions, type MergeImageSource, type MergedImage } from "@/lib/canvas/canvas-image-merge";
import { useThemeStore } from "@/stores/use-theme-store";

type MergePreview = { image: MergedImage; url: string; items: LoadedMergeImage[]; options: MergeImageOptions };

export function CanvasImageMergeDialog({ sources, onClose, onConfirm }: {
    sources: MergeImageSource[];
    onClose: () => void;
    onConfirm: (blob: Blob, signal: AbortSignal) => Promise<void>;
}) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [items, setItems] = useState<LoadedMergeImage[]>([]);
    const [options, setOptions] = useState<MergeImageOptions>({ layout: "grid", showNames: true });
    const [preview, setPreview] = useState<MergePreview | null>(null);
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const saveController = useRef<AbortController | null>(null);
    const ready = preview?.items === items && preview.options === options ? preview : null;

    useEffect(() => {
        const controller = new AbortController();
        let loaded: LoadedMergeImage[] = [];
        setItems([]);
        setError("");
        void loadMergeImages(sources, controller.signal).then((images) => {
            loaded = images;
            if (controller.signal.aborted) releaseMergeImages(images);
            else setItems(images);
        }).catch((reason) => {
            if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : t("canvas.imageMerge.encodeFailed"));
        });
        return () => {
            controller.abort();
            releaseMergeImages(loaded);
        };
    }, [sources, t]);

    useEffect(() => {
        if (!items.length) return;
        const controller = new AbortController();
        let url = "";
        setPreview(null);
        setError("");
        void mergeImages(items, options, controller.signal).then((image) => {
            if (controller.signal.aborted) return;
            url = URL.createObjectURL(image.blob);
            setPreview({ image, url, items, options });
        }).catch((reason) => {
            if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : t("canvas.imageMerge.encodeFailed"));
        });
        return () => {
            controller.abort();
            if (url) URL.revokeObjectURL(url);
        };
    }, [items, options, t]);

    useEffect(() => () => { saveController.current?.abort(); }, []);

    const moveImage = (index: number, direction: number) => {
        setItems((current) => {
            const next = [...current];
            [next[index], next[index + direction]] = [next[index + direction], next[index]];
            return next;
        });
    };

    const saveToCanvas = async () => {
        if (!ready || saveController.current) return;
        const controller = new AbortController();
        saveController.current = controller;
        setSaving(true);
        try {
            await onConfirm(ready.image.blob, controller.signal);
            if (!controller.signal.aborted) onClose();
        } catch (reason) {
            if (!controller.signal.aborted) message.error(reason instanceof Error ? reason.message : t("canvas.imageMerge.saveFailed"));
        } finally {
            saveController.current = null;
            if (!controller.signal.aborted) setSaving(false);
        }
    };

    return (
        <Modal
            title={t("canvas.imageMerge.title")}
            open
            onCancel={onClose}
            footer={null}
            width={980}
            centered
            destroyOnHidden
            closable={!saving}
            maskClosable={!saving}
            keyboard={!saving}
        >
            <p className="mb-5 text-sm" style={{ color: theme.node.muted }}>{t("canvas.imageMerge.description", { count: sources.length })}</p>
            <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_260px]">
                <div className="flex min-h-80 min-w-0 items-center justify-center overflow-hidden rounded-xl p-3" style={{ background: theme.canvas.background }} aria-busy={!ready && !error}>
                    {error ? (
                        <div role="alert" className="max-w-sm px-4 text-center text-sm text-red-500">{error}</div>
                    ) : ready ? (
                        <a href={ready.url} target="_blank" rel="noreferrer" title={t("canvas.imageMerge.openPreview")}>
                            <img src={ready.url} alt={t("canvas.imageMerge.previewAlt")} className="max-h-[440px] max-w-full object-contain" draggable={false} />
                        </a>
                    ) : (
                        <div role="status" className="flex flex-col items-center gap-3 text-sm" style={{ color: theme.node.muted }}>
                            <Spin />
                            <span>{t(items.length ? "canvas.imageMerge.processing" : "canvas.imageMerge.loading")}</span>
                        </div>
                    )}
                </div>
                <div className="min-w-0 space-y-4">
                    <div>
                        <div className="mb-2 text-sm font-medium">{t("canvas.imageMerge.layout")}</div>
                        <Segmented
                            block
                            disabled={saving}
                            value={options.layout}
                            options={(["grid", "horizontal", "vertical"] as const).map((value) => ({ value, label: t(`canvas.imageMerge.${value}`) }))}
                            onChange={(layout) => setOptions((current) => ({ ...current, layout }))}
                        />
                    </div>
                    <Checkbox checked={options.showNames} disabled={saving} onChange={(event) => setOptions((current) => ({ ...current, showNames: event.target.checked }))}>
                        {t("canvas.imageMerge.showNames")}
                    </Checkbox>
                    <div>
                        <div className="mb-2 text-sm font-medium">{t("canvas.imageMerge.order")}</div>
                        <div className="max-h-64 space-y-1 overflow-y-auto">
                            {items.map((item, index) => (
                                <div key={item.source.id} className="flex items-center gap-2 py-1.5">
                                    <img src={item.image.src} alt="" className="h-10 w-12 shrink-0 rounded object-contain" draggable={false} />
                                    <span className="min-w-0 flex-1 truncate text-xs" title={item.source.title}>{index + 1}. {item.source.title}</span>
                                    <div className="flex shrink-0">
                                        <Button type="text" size="small" aria-label={t("canvas.imageMerge.moveUp")} title={t("canvas.imageMerge.moveUp")} disabled={saving || index === 0} icon={<ArrowUp className="size-3.5" />} onClick={() => moveImage(index, -1)} />
                                        <Button type="text" size="small" aria-label={t("canvas.imageMerge.moveDown")} title={t("canvas.imageMerge.moveDown")} disabled={saving || index === items.length - 1} icon={<ArrowDown className="size-3.5" />} onClick={() => moveImage(index, 1)} />
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </div>
            <div className="mt-4 flex min-h-6 flex-wrap justify-between gap-2 text-xs" style={{ color: theme.node.muted }}>
                <span>{ready ? `${ready.image.width} × ${ready.image.height} px · JPEG · ${(ready.image.blob.size / 1_000_000).toFixed(2)} MB` : t("canvas.imageMerge.limit")}</span>
                <span>{t("canvas.imageMerge.compressionHint")}</span>
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
                <Button type="text" icon={<Download className="size-4" />} disabled={!ready || saving} onClick={() => { if (ready) saveAs(ready.image.blob, `${t("canvas.imageMerge.title")}.jpg`); }}>{t("common.download")}</Button>
                <Button type="text" icon={<ImagePlus className="size-4" />} disabled={!ready} loading={saving} onClick={() => void saveToCanvas()}>{t(saving ? "canvas.imageMerge.saving" : "canvas.imageMerge.save")}</Button>
            </div>
        </Modal>
    );
}
