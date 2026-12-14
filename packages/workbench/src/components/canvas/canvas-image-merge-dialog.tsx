import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { CanvasDialog } from "./canvas-dialog";
import { loadMergeImages, mergeImages, releaseMergeImages, type LoadedMergeImage, type MergeImageOptions, type MergeImageSource } from "@workbench/lib/canvas/canvas-image-merge";
import { saveAs } from "file-saver";

export function CanvasImageMergeDialog({ sources, onClose, onSave }: { sources: MergeImageSource[]; onClose: () => void; onSave: (blob: Blob) => Promise<void> }) {
    const [items, setItems] = useState<LoadedMergeImage[]>([]);
    const [options, setOptions] = useState<MergeImageOptions>({ layout: "grid", showNames: true });
    const [preview, setPreview] = useState<{ url: string; blob: Blob; items: LoadedMergeImage[]; options: MergeImageOptions }>();
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const ready = preview?.items === items && preview.options === options ? preview : undefined;

    useEffect(() => {
        const controller = new AbortController();
        let loaded: LoadedMergeImage[] = [];
        void loadMergeImages(sources, controller.signal).then((result) => {
            if (controller.signal.aborted) releaseMergeImages(result);
            else {
                loaded = result;
                setItems(result);
            }
        }).catch((error) => { if (!controller.signal.aborted) setError(String(error.message || error)); });
        return () => { controller.abort(); releaseMergeImages(loaded); };
    }, [sources]);

    useEffect(() => {
        if (!items.length) return;
        const controller = new AbortController();
        let url: string | undefined;
        setError("");
        void mergeImages(items, options, controller.signal).then(({ blob }) => {
            if (controller.signal.aborted) return;
            url = URL.createObjectURL(blob);
            setPreview({ url, blob, items, options });
        }).catch((error) => { if (!controller.signal.aborted) setError(String(error.message || error)); });
        return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
    }, [items, options]);

    const move = (index: number, offset: number) => setItems((current) => {
        const next = current.slice();
        [next[index], next[index + offset]] = [next[index + offset], next[index]];
        return next;
    });

    const save = async () => {
        if (!ready || saving) return;
        setSaving(true);
        try {
            await onSave(ready.blob);
            onClose();
        } catch (error) {
            setError(error instanceof Error ? error.message : String(error));
            setSaving(false);
        }
    };

    return <CanvasDialog title="合并图片" open width={860} onClose={() => { if (!saving) onClose(); }}>
        {error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_220px]">
            <div className="grid min-h-64 place-items-center rounded-md bg-muted p-2">
                {ready ? <img className="max-h-[55vh] max-w-full object-contain" src={ready.url} alt="合并图片预览" /> : !error && <p role="status">正在生成预览…</p>}
            </div>
            <div className="space-y-3">
                <label className="flex items-center justify-between gap-2 text-sm">布局
                    <select aria-label="布局" className="rounded border bg-background px-2 py-1" disabled={saving} value={options.layout}
                        onChange={(event) => setOptions((current) => ({ ...current, layout: event.target.value as MergeImageOptions["layout"] }))}>
                        <option value="grid">宫格</option><option value="horizontal">横排</option><option value="vertical">竖排</option>
                    </select>
                </label>
                <label className="flex gap-2 text-sm"><input type="checkbox" disabled={saving} checked={options.showNames}
                    onChange={(event) => setOptions((current) => ({ ...current, showNames: event.target.checked }))} />显示名称</label>
                <ol className="max-h-72 overflow-auto">
                    {items.map((item, index) => <li key={item.source.id} className="flex items-center gap-1 text-sm">
                        <span className="min-w-0 flex-1 truncate" title={item.source.title}>{item.source.title}</span>
                        <Button variant="ghost" size="sm" aria-label={`上移 ${item.source.title}`} disabled={saving || index === 0} onClick={() => move(index, -1)}>↑</Button>
                        <Button variant="ghost" size="sm" aria-label={`下移 ${item.source.title}`} disabled={saving || index === items.length - 1} onClick={() => move(index, 1)}>↓</Button>
                    </li>)}
                </ol>
            </div>
        </div>
        <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" disabled={!ready || saving} onClick={() => { if (ready) saveAs(ready.blob, "合并图片.jpg"); }}>下载</Button>
            <Button disabled={!ready || saving} onClick={() => void save()}>{saving ? "正在保存…" : "保存到画布"}</Button>
        </div>
    </CanvasDialog>;
}
