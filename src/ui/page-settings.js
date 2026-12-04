import { resolveGuide, GUIDE_PRESETS } from '../core/guide.js';
import { CHECK_MODES } from '../trpg/trpg.js';

import { bodyGuideText, BODY_GUIDE, PACES, PACE_TEXT, paceText } from '../core/inject.js';
import { SLICE_PROFILES, WORLD_SIM_LLM_MODES } from '../core/world-sim.js';

import { makeId } from '../core/outline.js';
import { LLM_ROLES } from '../core/store.js';
import { fetchModels } from '../host/llm.js';
import { toast } from '../host/st.js';
import { confirmDialog, esc, openDialog, options, promptDialog } from './dom.js';
import { ICONS, foldIcon } from './styles.js';

const st = (view) => view.tabState('settings');

const currentRole = (view) => (LLM_ROLES.some((item) => item.key === st(view).role) ? st(view).role : LLM_ROLES[0].key);

// 拉到模型列表后用下拉框直接选；列表里没有的模型可切到手动输入。
function modelField(view, role, llm) {
    const s = st(view);
    const models = s.models?.[role] || [];
    const manual = !models.length || s.manual?.[role];
    const input = manual
        ? `<input class="pi-inp" data-llm="${role}" data-k="model" value="${esc(llm.model)}" placeholder="模型名称">`
        : `<select class="pi-sel" data-llm="${role}" data-k="model">${llm.model && !models.includes(llm.model) ? `<option value="${esc(llm.model)}" selected>${esc(llm.model)}</option>` : ''}
            ${!llm.model ? '<option value="" selected disabled>选择模型</option>' : ''}${options(
                models.map((model) => ({ value: model, label: model })),
                llm.model,
            )}
            <option value="__manual">手动输入…</option></select>`;
    return `<div class="pi-field"><span>模型</span><div class="pi-inline">${input}
        <button type="button" class="pi-btn" data-act="models" data-role="${role}">${s.loading === role ? '<span class="pi-spin"></span>' : ''}获取列表</button></div></div>`;
}

function llmCard(view, s) {
    const role = currentRole(view);
    const llm = s.llm[role];
    const custom = llm.source === 'custom';
    const seg = LLM_ROLES.map(
        (item) =>
            `<button type="button" class="pi-seg-btn${item.key === role ? ' is-sel' : ''}" data-act="llm-role" data-role="${item.key}">${esc(item.label)}</button>`,
    ).join('');
    return `<div class="pi-card"><h3>模型接口</h3>
        <div class="pi-seg">${seg}</div>
        <label class="pi-field"><span>接口来源</span><select class="pi-sel" data-llm="${role}" data-k="source">${options(
            [
                { value: 'tavern', label: '酒馆当前连接' },
                { value: 'custom', label: '独立接口（OpenAI兼容）' },
            ],
            llm.source,
        )}</select></label>
        ${
            custom
                ? `<label class="pi-field"><span>接口地址</span><input class="pi-inp" data-llm="${role}" data-k="endpoint" value="${esc(llm.endpoint)}" placeholder="https://api.example.com/v1"></label>
        <label class="pi-field"><span>API密钥</span><input class="pi-inp" type="password" autocomplete="off" data-llm="${role}" data-k="apiKey" value="${esc(llm.apiKey)}"></label>
        ${modelField(view, role, llm)}
        <label class="pi-field"><span>温度</span><input class="pi-inp" data-llm="${role}" data-k="temperature" value="${esc(llm.temperature)}" placeholder="默认"></label>
        <label class="pi-field"><span>流式输出</span><select class="pi-sel" data-llm="${role}" data-k="stream">${options(
            [
                { value: '', label: '开启（讨论实时输出，生成时显示字数进度）' },
                { value: 'off', label: '关闭（整段返回）' },
            ],
            llm.stream === 'off' ? 'off' : '',
        )}</select></label>`
                : ''
        }
        <div class="pi-tools is-c2 is-end"><button type="button" class="pi-btn is-sm" data-act="preset-load"${s.presets.length ? '' : ' disabled'}>载入预设</button>
            <button type="button" class="pi-btn is-sm" data-act="preset-save"${custom ? '' : ' disabled'}>保存为预设</button></div>
        </div>`;
}

function pickPreset(presets) {
    const html = presets
        .map(
            (preset) => `<div class="pi-preset">
            <button type="button" class="pi-preset-pick" data-dlg-value="load:${esc(preset.id)}">
                <span class="pi-preset-name">${esc(preset.name)}</span><span class="pi-preset-model">${esc(preset.model || '未选模型')}</span></button>
            <button type="button" class="pi-icon-btn is-danger" data-dlg-value="del:${esc(preset.id)}" title="删除">${ICONS.trash}</button></div>`,
        )
        .join('');
    return openDialog({ title: '载入接口预设', html: `<div class="pi-presets">${html}</div>`, actions: [{ label: '取消', value: null }] });
}

// 编辑框显示当前生效全文；改动后才存为自定义，改回与内置一致视为未自定义。
function guideCard(view, s) {
    let open = st(view).guideOpen,
        g = resolveGuide(s),
        preset = GUIDE_PRESETS.find((x) => x.value === s.guidePreset) || GUIDE_PRESETS[0],
        custom = s.guidePreset === 'custom';
    return `<div class="pi-card"><h3>写作基准<span class="pi-spacer"></span>
            <button type="button" class="pi-btn is-sm is-ghost" data-act="guide-toggle">${open ? '收起' : '查看'}</button></h3>
        <p class="pi-hint">讨论页和设定页的AI按这份基准写作，正文模型不会读取。</p>
        <label class="pi-field"><span>使用的基准</span><select class="pi-sel" data-guide-preset>${options(
            GUIDE_PRESETS.map((x) => ({ value: x.value, label: x.value === 'generic' ? '通用（默认）' : x.label })),
            preset.value,
        )}</select></label>
        ${custom && !String(s.guide || '').trim() ? '<p class="pi-hint is-warn">自定义内容为空，当前使用通用版。</p>' : ''}
        ${open ? (custom ? `<textarea class="pi-ta is-mono is-tall" data-guide>${esc(s.guide || '')}</textarea>` : `<p class="pi-hint">内置版本不可直接修改。选择「自定义」可以此版本为底稿编辑。</p><pre class="pi-pre">${esc(g.text)}</pre>`) : ''}</div>`;
}

// 推进速度说明默认收起；使用哪一档在执行页按聊天选。
function paceRow(view, s) {
    const open = st(view).paceOpen;
    const changed = PACES.filter((item) => s.paceText[item.value]).map((item) => item.label);
    const current = view.runtime.activeId() ? view.runtime.progress().pace : '';
    const pace = PACES.some((item) => item.value === st(view).pace) ? st(view).pace : current || 'normal';
    const pick = PACES.map((item) => ({
        value: item.value,
        label: `${item.label}${item.value === current ? '（当前聊天使用）' : ''}${s.paceText[item.value] ? '（已修改）' : ''}`,
    }));
    return `<div class="pi-set-row"><span>推进速度说明</span>${changed.length ? `<span class="pi-badge">已修改${changed.join('、')}</span>` : ''}<span class="pi-spacer"></span>
            <button type="button" class="pi-btn is-sm is-ghost" data-act="pace-toggle">${open ? '收起' : '编辑'}</button></div>
        ${
            open
                ? `<div class="pi-set-sub"><label class="pi-field"><span>编辑的档位</span><select class="pi-sel" data-pace-pick>${options(pick, pace)}</select></label>
        <textarea class="pi-ta" rows="3" data-pace-text="${pace}">${esc(paceText(s, pace))}</textarea>
        <div class="pi-tools is-c1 is-end"><button type="button" class="pi-btn is-sm" data-act="pace-reset" data-pace="${pace}"${s.paceText[pace] ? '' : ' disabled'}>恢复默认</button></div></div>`
                : ''
        }`;
}

export function render(view) {
    const s = view.data.settings();
    const modes = [
        { value: 'ask', label: '弹出确认' },
        { value: 'auto', label: '自动推进（可撤销）' },
        { value: 'nodes', label: '仅勾选节点，不推进阶段' },
    ];
    const offModes = [
        { value: 'ask', label: '弹出提醒' },
        { value: 'auto', label: '自动改写后续阶段（可撤销）' },
        { value: 'off', label: '不检查偏离' },
    ];
    const personaModes = [
        { value: 'ask', label: '弹出确认' },
        { value: 'auto', label: '自动推进（可撤销）' },
        { value: 'off', label: '不检测' },
    ];
    const threadModes = [
        { value: 'ask', label: '弹出确认' },
        { value: 'auto', label: '自动收录为可选事件' },
        { value: 'off', label: '不识别' },
    ];
    let advOpen = !!st(view).advOpen;
    return `${llmCard(view, s)}
        <div class="pi-card"><h3>大纲推进</h3><p class="pi-hint">以下设置只用于大纲推进；线索推进不做定期检测。</p>
        <div class="pi-pair"><label class="pi-field"><span>检测间隔（楼）</span><input class="pi-inp" type="number" min="1" data-set="checkEvery" value="${s.checkEvery}"></label>
            <label class="pi-field"><span>每次读取楼数</span><input class="pi-inp" type="number" min="1" data-set="checkFloors" value="${s.checkFloors}"></label></div>
        <label class="pi-field"><span>判定阶段已演完后</span><select class="pi-sel" data-set="handleMode">${options(modes, s.handleMode)}</select></label>
        <label class="pi-field"><span>偏离大纲时</span><select class="pi-sel" data-set="offTrackMode">${options(offModes, s.offTrackMode)}</select></label>
        <label class="pi-field"><span>人设阶段变化时</span><select class="pi-sel" data-set="personaMode">${options(personaModes, s.personaMode)}</select></label>
        <label class="pi-check"><input type="checkbox" data-set="carryOver"${s.carryOver ? ' checked' : ''}><span>未演的可选事件与世界动态延续到后续阶段</span></label>
        <div class="pi-pair"><label class="pi-field"><span>同时注入的激活可选事件</span><input class="pi-inp" type="number" min="1" max="6" data-set="hookCap" value="${s.hookCap}"></label>
            <label class="pi-field"><span>正文出现大纲外的事件时</span><select class="pi-sel" data-set="newThreadMode">${options(threadModes, s.newThreadMode)}</select></label></div>
        ${paceRow(view, s)}</div>
        <div class="pi-card"><h3>平行生活</h3><p class="pi-hint">只用于大纲模式；在执行页打开「平行生活」开关后生效。配角近况、日程（每人最新 3 条）与暗流默认在后台静默运转，仅在主角找人/提及、撞上同地点或对方有动机主动联系时按需注入正文。</p>
        <div class="pi-pair"><label class="pi-field"><span>验算间隔（楼）</span><input class="pi-inp" type="number" min="2" max="50" data-set="worldSimEvery" value="${s.worldSimEvery}"></label>
            <label class="pi-field"><span>验算读取楼数</span><input class="pi-inp" type="number" min="4" max="24" data-set="worldSimFloors" value="${s.worldSimFloors}"></label></div>
        <div class="pi-pair"><label class="pi-field"><span>生活插曲频率</span><select class="pi-sel" data-set="worldSimSlice">${options(Object.values(SLICE_PROFILES), s.worldSimSlice)}</select></label>
            <label class="pi-field"><span>验算模型</span><select class="pi-sel" data-set="worldSimLlm">${options(WORLD_SIM_LLM_MODES, s.worldSimLlm)}</select></label></div>
        <label class="pi-check"><input type="checkbox" data-set="worldSimHideSecret"${s.worldSimHideSecret ? ' checked' : ''}><span>执行页默认隐藏「主角尚不知情」的暗流（防剧透）</span></label></div>
        <div class="pi-card"><h3>注入内容</h3>
        <label class="pi-field"><span>详细条目的标签名</span><input class="pi-inp" data-set="tagName" value="${esc(s.tagName)}"></label>
        <div class="pi-set-row"><label class="pi-check"><input type="checkbox" data-set="bodyGuide"${s.bodyGuide ? ' checked' : ''}><span>正文通用提示</span></label>${s.bodyGuideText ? '<span class="pi-badge">已修改</span>' : ''}<span class="pi-spacer"></span>
            <button type="button" class="pi-btn is-sm is-ghost" data-act="body-guide-toggle">${st(view).bodyGuideOpen ? '收起' : '编辑'}</button></div>
        ${
            st(view).bodyGuideOpen
                ? `<div class="pi-set-sub"><textarea class="pi-ta is-tall" data-body-guide>${esc(bodyGuideText({ ...s, bodyGuide: !0 }))}</textarea>
        <div class="pi-tools is-c1 is-end"><button type="button" class="pi-btn is-sm" data-act="body-guide-reset"${s.bodyGuideText ? '' : ' disabled'}>恢复默认</button></div></div>`
                : ''
        }</div>
        <div class="pi-card pi-run-set"><h3><button type="button" class="pi-run-fold" data-act="adv-toggle" aria-expanded="${advOpen}">${foldIcon(advOpen)}<span>高级</span></button>${advOpen ? '' : '<span class="pi-meta">写作基准、实验功能</span>'}</h3></div>
        ${advOpen ? `${guideCard(view, s)}
        <div class="pi-card"><h3>实验功能</h3>
        <label class="pi-check"><input type="checkbox" data-set="trpgLab"${s.trpgLab ? ' checked' : ''}><span>跑团模式（新建项目时可选）</span></label>
        <label class="pi-check"><input type="checkbox" data-set="choiceLab"${s.choiceLab ? ' checked' : ''}><span>抉择与结局（实验，线索模式）</span></label>
        ${s.trpgLab ? `<label class="pi-check"><input type="checkbox" data-set="trpgAutoCheck"${s.trpgAutoCheck !== false ? ' checked' : ''}><span>跑团每轮自动检测</span></label>
        <label class="pi-field"><span>检定写法</span><select class="pi-sel" data-set="trpgCheck">${options(CHECK_MODES, s.trpgCheck === 'anke' ? 'anke' : 'text')}</select></label>` : ''}</div>` : ''}
        <div class="pi-tools is-c1"><button type="button" class="pi-btn is-sm is-ghost" data-act="tour-reset" title="先播放总览，之后第一次打开插件时也会再播一次">重新播放教程</button></div>`;
}

const NUMERIC = new Set(['checkEvery', 'checkFloors', 'hookCap', 'worldSimEvery', 'worldSimFloors']);

function readValue(target) {
    if (target.type === 'checkbox') return target.checked;
    return NUMERIC.has(target.dataset.set) ? Number(target.value) : target.value;
}

function setRole(view, role, patch) {
    const llm = view.data.settings().llm;
    view.data.updateSettings({ llm: { ...llm, [role]: { ...llm[role], ...patch } } });
}

export function onInput(view, target) {
    if (target.dataset.paceText) {
        let key = target.dataset.paceText,
            text = target.value.trim() === PACE_TEXT[key] ? '' : target.value;
        (view.data.updateSettings({ paceText: { ...view.data.settings().paceText, [key]: text } }), view.runtime.refresh());
        return;
    }
    if (target.dataset.bodyGuide !== void 0) {
        let text = target.value;
        (view.data.updateSettings({ bodyGuideText: text.trim() === BODY_GUIDE.trim() ? '' : text }), view.runtime.refresh());
        return;
    }
    if (target.dataset.guide !== void 0) {
        view.data.updateSettings({ guide: target.value });
        return;
    }
    (target.dataset.set &&
        target.type !== 'checkbox' &&
        target.tagName !== 'SELECT' &&
        view.data.updateSettings({ [target.dataset.set]: readValue(target) }),
        target.dataset.llm && target.tagName === 'INPUT' && setRole(view, target.dataset.llm, { [target.dataset.k]: target.value.trim() }));
}

export function onChange(view, target) {
    if (target.dataset.guidePreset !== void 0) {
        let s = view.data.settings(),
            next = target.value,
            patch = { guidePreset: next };
        // 切到自定义且为空：以当前使用的基准为底稿。
        next === 'custom' && !String(s.guide || '').trim() && (patch.guide = resolveGuide(s).text);
        (view.data.updateSettings(patch), next === 'custom' && (st(view).guideOpen = !0), view.renderBody());
        return;
    }
    if (target.dataset.pacePick !== void 0) {
        ((st(view).pace = target.value), view.renderBody());
        return;
    }
    (target.dataset.set &&
        (target.type === 'checkbox' || target.tagName === 'SELECT') &&
        (view.data.updateSettings({ [target.dataset.set]: readValue(target) }), view.runtime.refresh(), view.renderBody()),
        target.dataset.llm &&
            target.tagName === 'SELECT' &&
            (target.value === '__manual'
                ? (st(view).manual = { ...st(view).manual, [target.dataset.llm]: !0 })
                : setRole(view, target.dataset.llm, { [target.dataset.k]: target.value }),
            view.renderBody()),
        target.dataset.set && target.tagName !== 'SELECT' && target.type !== 'checkbox' && view.runtime.refresh());
}

const CONN_KEYS = ['endpoint', 'apiKey', 'model', 'temperature', 'stream'];

export const actions = {
    async models(view, target) {
        let role = target.dataset.role,
            s = st(view);
        if (!s.loading) {
            ((s.loading = role), view.renderBody());
            try {
                let models = await fetchModels(view.data.settings().llm[role]);
                ((s.models = { ...s.models, [role]: models }),
                    (s.manual = { ...s.manual, [role]: !1 }),
                    toast('success', `已获取${models.length}个模型，可在下拉框选择。`));
            } finally {
                ((s.loading = ''), view.renderBody());
            }
        }
    },
    'llm-role'(view, target) {
        ((st(view).role = target.dataset.role), view.renderBody());
    },
    // 同名预设直接覆盖，不同名新建一份。
    async 'preset-save'(view) {
        let s = view.data.settings(),
            llm = s.llm[currentRole(view)];
        if (!llm.endpoint) throw new Error('请先填写接口地址');
        let name = await promptDialog({ title: '保存为预设', label: '预设名称', value: llm.model, placeholder: '如：DeepSeek' });
        if (name == null || !name.trim()) return;
        let conn = Object.fromEntries(CONN_KEYS.map((key) => [key, llm[key]])),
            same = s.presets.find((item) => item.name === name.trim()),
            presets = same
                ? s.presets.map((item) => (item === same ? { ...item, ...conn } : item))
                : [...s.presets, { id: makeId('api'), name: name.trim(), ...conn }];
        (view.data.updateSettings({ presets }),
            toast('success', same ? `已更新预设「${name.trim()}」。` : `已保存预设「${name.trim()}」。`),
            view.renderBody());
    },
    async 'preset-load'(view) {
        let role = currentRole(view);
        for (;;) {
            let presets = view.data.settings().presets;
            if (!presets.length) return view.renderBody();
            let result = await pickPreset(presets);
            if (!result) return;
            let [act, id] = [result.slice(0, result.indexOf(':')), result.slice(result.indexOf(':') + 1)],
                preset = presets.find((item) => item.id === id);
            if (!preset) return;
            if (act === 'del') {
                (await confirmDialog({
                    title: `删除预设「${preset.name}」`,
                    body: '已载入这个预设的用途不受影响。',
                    okLabel: '删除',
                    danger: !0,
                })) && view.data.updateSettings({ presets: presets.filter((item) => item.id !== id) });
                continue;
            }
            return (
                setRole(view, role, { source: 'custom', ...Object.fromEntries(CONN_KEYS.map((key) => [key, preset[key]])) }),
                (st(view).manual = { ...st(view).manual, [role]: !1 }),
                toast('success', `已为「${LLM_ROLES.find((item) => item.key === role).label}」载入预设「${preset.name}」。`),
                view.renderBody()
            );
        }
    },
    'body-guide-toggle'(view) {
        ((st(view).bodyGuideOpen = !st(view).bodyGuideOpen), view.renderBody());
    },
    'body-guide-reset'(view) {
        (view.data.updateSettings({ bodyGuideText: '' }), view.runtime.refresh(), view.renderBody());
    },
    'pace-toggle'(view) {
        ((st(view).paceOpen = !st(view).paceOpen), view.renderBody());
    },
    'pace-reset'(view, target) {
        (view.data.updateSettings({ paceText: { ...view.data.settings().paceText, [target.dataset.pace]: '' } }),
            view.runtime.refresh(),
            view.renderBody());
    },
    'adv-toggle'(view) {
        ((st(view).advOpen = !st(view).advOpen), view.renderBody());
    },
    'guide-toggle'(view) {
        ((st(view).guideOpen = !st(view).guideOpen), view.renderBody());
    },
};

export const refreshOn = [];
