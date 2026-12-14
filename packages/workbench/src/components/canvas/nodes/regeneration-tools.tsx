import { RefreshCw, Replace } from "lucide-react";
import { canvasApply, nodeGenerate } from "@infinite-canvas/plugin-sdk/builtin";
import type { NodeToolContribution } from "@infinite-canvas/plugin-sdk";
import { CanvasNodeType, type CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";
import { hasNodeMedia } from "@workbench/lib/media-source";
import { runNodeCommand } from "@workbench/lib/canvas/host-actions";

export const regenerationTools: Array<[string, NodeToolContribution["resolve"]]> = [
    ["regenerate", (ctx) => {
        const { node } = ctx;
        const prompt = node.metadata?.composerContent ?? node.metadata?.prompt;
        const mode = node.type;
        if ((!prompt && !node.metadata?.references?.length) || !hasNodeMedia(node) || ctx.isGenerating ||
            (mode !== CanvasNodeType.Image && mode !== CanvasNodeType.Video)) return null;
        return { title: "按原提示词与参考重新生成", label: "重新生成", icon: <RefreshCw className="size-4" />,
            run: runNodeCommand(ctx, nodeGenerate, { nodeId: node.id, mode, prompt: prompt ?? "", branch: true }) };
    }],
    ["replace-original", (ctx) => {
        const { node } = ctx;
        const id = node.metadata?.regeneratedFrom;
        const original = id && ctx.getNode(id);
        if (!original || original.type !== node.type || original.metadata?.status === "loading" || node.metadata?.status !== "success" || !hasNodeMedia(node)) return null;
        return { title: "将生成结果替换到原节点", label: "替换原节点", icon: <Replace className="size-4" />, run: () => {
            const current = ctx.getNode(node.id);
            const target = ctx.getNode(original.id);
            if (!current?.metadata || current.metadata.status !== "success" || !target || target.type !== current.type || target.metadata?.status === "loading") return;
            const { groupId: _group, regeneratedFrom: _source, tasks: _tasks, webVideoTask: _task, webVideoSubmissionId: _submission, ...result } =
                structuredClone(current.metadata) as CanvasNodeMetadata;
            return ctx.commands.execute(canvasApply, { ops: [{ type: "update_node", id: original.id, patch: {
                metadata: { ...result, groupId: target.metadata?.groupId, regeneratedFrom: target.metadata?.regeneratedFrom },
            } }] }, { scope: ctx.scope });
        } };
    }],
];
