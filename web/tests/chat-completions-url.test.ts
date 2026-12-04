import { afterAll, expect, test } from "bun:test";

// Config and i18n use browser storage during module initialization.
const values = new Map<string, string>();
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
    },
});
afterAll(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
});

const { buildChatCompletionsApiUrl } = await import("../src/stores/use-config-store");

test("buildChatCompletionsApiUrl keeps versioned base urls", () => {
    expect(buildChatCompletionsApiUrl("https://open.bigmodel.cn/api/paas/v4")).toBe("https://open.bigmodel.cn/api/paas/v4/chat/completions");
    expect(buildChatCompletionsApiUrl("https://open.bigmodel.cn/api/paas/v4/")).toBe("https://open.bigmodel.cn/api/paas/v4/chat/completions");
    expect(buildChatCompletionsApiUrl("https://generativelanguage.googleapis.com/v1beta")).toBe("https://generativelanguage.googleapis.com/v1beta/chat/completions");
    expect(buildChatCompletionsApiUrl("https://api.openai.com/v1")).toBe("https://api.openai.com/v1/chat/completions");
});

test("buildChatCompletionsApiUrl appends /v1 for unversioned base urls", () => {
    expect(buildChatCompletionsApiUrl("https://api.openai.com")).toBe("https://api.openai.com/v1/chat/completions");
    expect(buildChatCompletionsApiUrl("https://chat.myaihub.dpdns.org/")).toBe("https://chat.myaihub.dpdns.org/v1/chat/completions");
});
