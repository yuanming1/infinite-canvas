export type CanvasConfigReferenceToken =
    | { type: "text"; value: string }
    | { type: "label"; value: string; label: string }
    | { type: "reference"; nodeId: string; value: string; label?: string };

// 编号声明是稳定的图片身份映射，不使用当前输入顺序推测旧编号。
export function getCanvasConfigReferenceLabels(content: string, saved: Record<string, string> = {}) {
    const byLabel = new Map(Object.entries(saved).map(([nodeId, label]) => [label, nodeId]));
    for (const match of content.matchAll(/^[ \t]*@\[(图片\d+)\][ \t]*=[ \t]*@\[node:([^\]]+)\]/gm)) byLabel.set(match[1], match[2]);
    return Object.fromEntries(Array.from(byLabel, ([label, nodeId]) => [nodeId, label]));
}

export function parseCanvasConfigReferenceTokens(content: string, saved: Record<string, string> = {}): CanvasConfigReferenceToken[] {
    const byLabel = new Map(Object.entries(getCanvasConfigReferenceLabels(content, saved)).map(([nodeId, label]) => [label, nodeId]));
    const tokens: CanvasConfigReferenceToken[] = [];
    let lastIndex = 0;
    for (const match of content.matchAll(/@\[(?:node:([^\]]+)|(图片\d+))\]|@(图片\d+)(?!\d)/g)) {
        const index = match.index!;
        const label = match[2] || match[3];
        const declaration = match[2] && !content.slice(content.lastIndexOf("\n", index - 1) + 1, index).trim() && /^[ \t]*=/.test(content.slice(index + match[0].length));
        const nodeId = match[1] || (!declaration ? byLabel.get(label) : undefined);
        if (declaration) {
            if (index > lastIndex) tokens.push({ type: "text", value: content.slice(lastIndex, index) });
            tokens.push({ type: "label", value: match[0], label: match[2] });
            lastIndex = index + match[0].length;
            continue;
        }
        if (!nodeId) continue;
        if (index > lastIndex) tokens.push({ type: "text", value: content.slice(lastIndex, index) });
        tokens.push({ type: "reference", nodeId, value: match[0], ...(label ? { label } : {}) });
        lastIndex = index + match[0].length;
    }
    if (lastIndex < content.length) tokens.push({ type: "text", value: content.slice(lastIndex) });
    return tokens;
}

export function resolveCanvasConfigReferenceAliases(content: string, saved: Record<string, string> = {}) {
    return parseCanvasConfigReferenceTokens(content, saved).map((token) => token.type === "reference" ? `@[node:${token.nodeId}]` : token.value).join("");
}
