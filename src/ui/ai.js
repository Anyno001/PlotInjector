import { resolveGuide } from '../core/guide.js';

import { transcript } from '../core/prompts.js';
import { resolveLlm } from '../core/store.js';
import { requestLlm, splitStreamThinking } from '../host/llm.js';
import { hostDocument } from '../host/st.js';

const liveRoleText = new Map();

export function roleLiveLabel(role) {
    return liveRoleText.get(role) || '';
}

function paintRoleLive(role) {
    const doc = hostDocument();
    if (!doc) return;
    const label = roleLiveLabel(role);
    doc.querySelectorAll('[data-ai-live]').forEach((el) => {
        if (el.dataset.aiLive === role) el.textContent = label;
    });
}

export async function ask(view, role, messages, { signal, onText } = {}) {
    if (onText) return requestLlm(messages, resolveLlm(view.data.settings(), role), { signal, onText });
    let lastPaint = 0;
    liveRoleText.delete(role);
    try {
        return await requestLlm(messages, resolveLlm(view.data.settings(), role), {
            signal,
            onText: (raw, meta) => {
                const { visible, thinkChars } = splitStreamThinking(raw, meta && meta.reasoning);
                const label = visible.length > 0 ? ` ${visible.length}字` : thinkChars > 0 ? ` 思考${thinkChars}字` : '';
                if (!label) return;
                liveRoleText.set(role, label);
                const now = Date.now();
                if (now - lastPaint > 200) {
                    lastPaint = now;
                    paintRoleLive(role);
                }
            },
        });
    } finally {
        liveRoleText.delete(role);
        paintRoleLive(role);
    }
}

export function guideText(view) {
    return guideInfo(view).text;
}

export async function talkText(view, limit = 30000) {
    const chat = await view.data.loadChat(view.projectId);
    return transcript(chat.summary, chat.messages, limit);
}

// 同一时刻一类任务只跑一个；结果回来时项目已切走就丢弃。
export async function runTask(view, key, job) {
    if (view.busy[key]) return null;
    const projectId = view.projectId;
    view.setBusy(key, true);
    try {
        const result = await job();
        return view.projectId === projectId ? result : null;
    } finally {
        view.setBusy(key, false);
    }
}

export function guideInfo(view) {
    return resolveGuide(view.data.settings());
}
