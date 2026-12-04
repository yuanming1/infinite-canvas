// 文字 / 生成配置节点悬停工具栏的可配置快捷工具。
export type NodeQuickToolId = "info" | "delete" | "saveAsset" | "autoReference" | "generateImage" | "config" | "decreaseFont" | "increaseFont";

export const NODE_QUICK_TOOLS_STORAGE_KEY = "canvas-node-quick-tools-v1";

export const defaultNodeQuickToolIds: NodeQuickToolId[] = ["info", "delete", "saveAsset", "autoReference", "generateImage", "config", "decreaseFont", "increaseFont"];

export function readNodeQuickToolIds(value: unknown): NodeQuickToolId[] {
    if (!Array.isArray(value)) return defaultNodeQuickToolIds;
    return defaultNodeQuickToolIds.filter((id) => value.includes(id));
}
