import { createVideoProtocolScript } from "./video-template.js";
import { createCallScriptSource } from "./template.js";

export const seedanceScripts = [createVideoProtocolScript(
    "seedance-video",
    "Seedance 协议视频",
    "/api/v3",
    "POST {root}/contents/generations/tasks\n豆包 / 火山方舟；支持首尾帧、多素材参考。",
    { logo: "/icons/doubao.svg" },
    {
        query: String.raw`if (taskId) {
    const endpoint = root + "/contents/generations/tasks";
    const state = await utils.request({
        method: "get",
        url: endpoint + "/" + encodeURIComponent(taskId),
        headers,
    });
    if (state.status === "succeeded" && state.content?.video_url) {
        return {
            status: "completed",
            result: { url: state.content.video_url },
        };
    }
    if (["queued", "running"].includes(state.status)) {
        return { status: "pending" };
    }
    return { status: "failed" };
}`,
        create: String.raw`const endpoint = root + "/contents/generations/tasks";
const referenceMode = options.mode === "reference" || videos.length > 0 || audios.length > 0;
const content = [{
    type: "text",
    text: prompt,
}];
for (const [index, image] of images.entries()) {
    content.push({
        type: "image_url",
        image_url: {
            url: image.startsWith("asset:") ? image
                : /^https?:/.test(image) ? await utils.toPublicUrl(image) : await utils.toDataUrl(image),
        },
        role: referenceMode ? "reference_image" : index === 0 ? "first_frame" : "last_frame",
    });
}
for (const video of videos) {
    content.push({
        type: "video_url",
        video_url: {
            url: video.startsWith("asset:") ? video : await utils.toPublicUrl(video),
        },
        role: "reference_video",
    });
}
for (const audio of audios) {
    content.push({
        type: "audio_url",
        audio_url: {
            url: audio.startsWith("asset:") ? audio
                : /^https?:/.test(audio) ? await utils.toPublicUrl(audio) : await utils.toDataUrl(audio),
        },
        role: "reference_audio",
    });
}
const created = await utils.request({
    method: "post",
    url: endpoint,
    headers,
    data: {
        model,
        content,
        duration: Number(options.seconds),
        resolution: options.resolution,
        ratio: images.length && !referenceMode ? "adaptive" : options.ratio,
        generate_audio: options.generateAudio,
        watermark: options.watermark,
    },
});
return { id: created.id };`,
    },
), {
    id: "doubao-compatible-video",
    name: "豆包兼容渠道视频",
    description: "使用 /v1/video/generations 提交和查询豆包兼容渠道的视频任务。",
    capability: "video",
    logo: "/icons/doubao.svg",
    source: createCallScriptSource("video", String.raw`const { model, prompt, images, videos, options, taskId, utils } = params;
const endpoint = "/video/generations";
const unwrap = (value) => {
    if (value?.code != null && ![0, "0"].includes(value.code)) throw new Error(value.message || "SCRIPT_REQUEST_FAILED");
    return value?.code != null ? value.data : value;
};
if (taskId) {
    const task = unwrap(await utils.http.get(endpoint + "/" + encodeURIComponent(taskId)));
    const raw = [task?.video_url, task?.result_url, task?.url, task?.content?.video_url, task?.content?.url]
        .find((value) => typeof value === "string" && (/^https?:\/\//i.test(value) || /\.(mp4|webm|mov)([?#]|$)/i.test(value)));
    if (raw) {
        const url = new URL(raw, params.baseUrl.replace(/\/+$/, "") + "/");
        if (["https:", "http:"].includes(url.protocol)) return { status: "completed", result: { url: url.href } };
    }
    const status = task?.status?.toLowerCase();
    return { status: ["completed", "failed", "cancelled"].includes(status) ? "failed" : "pending" };
}
const mode = options.mode === "reference" || images.length > 2 ? "reference" : "frames";
const pictureData = await Promise.all(images.map((image) => utils.toDataUrl(image)));
const videoData = await Promise.all(videos.map((video) => utils.toDataUrl(video)));
const body = {
    model,
    prompt,
    seconds: Number(options.seconds),
    size: options.size,
    resolution: options.resolution,
    generate_audio: options.generateAudio,
    watermark: options.watermark,
    mode,
};
if (mode === "reference" && pictureData.length) body.images = pictureData;
if (mode === "frames" && pictureData.length) body.image = pictureData[0];
if (mode === "frames" && pictureData.length > 1) body.images = [pictureData[1]];
if (videoData.length) body.video = videoData;
const task = unwrap(await utils.http.post(endpoint, body, {
    headers: { "Idempotency-Key": crypto.randomUUID() },
}));
return { id: task?.id ?? task?.task_id };`),
}];
