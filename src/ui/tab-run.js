import { isClueMode } from '../core/clue-model.js';
import * as origRun from './clue-run.js';
import * as trpgRun from '../trpg/trpg-clue-run.js';
import { kpActions } from '../trpg/trpg-kp-card.js';
import { isTrpg } from '../trpg/trpg.js';
import { routeActions, viewIsTrpg } from '../trpg/trpg-route.js';

// 执行页：跑团项目走 src/trpg 里的拷贝，其余项目走原文件。
const clueActions = routeActions(origRun.clueActions, trpgRun.clueActions);
const renderClueRun = (view, project, st) => (isTrpg(project) ? trpgRun : origRun).renderClueRun(view, project, st);
const modeCard = (project) => (isTrpg(project) ? trpgRun : origRun).modeCard(project);
const clueOnChange = (view, target) => (viewIsTrpg(view) ? trpgRun : origRun).clueOnChange(view, target);
// 剧情线搜索框只在线索模式的执行页里（跑团那份没有）
const clueOnInput = (view, target) => (viewIsTrpg(view) ? void 0 : origRun.clueOnInput(view, target));
const lineDisplayName = origRun.lineDisplayName;
import { esc as escHtml, confirmDialog } from './dom.js';

import { DEFAULT_PARAMS, PACES, POSITIONS, ROLES, buildIndexText, carriedNodes, positionLabel } from '../core/inject.js';
import { flattenUnits, nodeWord, stageLabel, stageNodes, volumeShowName } from '../core/outline.js';
import { STATE_LABELS, checkBase, goTo, offNodes, patchSlot, setNodeChecked, unitStates } from '../core/progress.js';
import { currentStage, groupLines, hasPersonas, mutePersona, personaEnv, personaNote, releasePersona, setPersonaStage } from '../core/personas.js';
import { clockPhase, isThreadNode, liveThreads, maskUnits, patchLive, threadSwitches } from '../core/threads.js';
import {
    MAX_SCHEDULES_PER_CHAR,
    SCHEDULE_STATUS_LABEL,
    TERMINAL_RIPPLE_STAGES,
    addManualWorldSimItem,
    groupSchedulesByChar,
    removeWorldSimItem,
    selectWorldSimForInject,
    setWorldSimDone,
    setWorldSimKnows,
    setWorldSimReachOut,
    setWorldSimScheduleStatus,
    toggleWorldSimForceInject,
    toggleWorldSimPin,
    upsertWorldSimProfile,
    worldSimState,
} from '../core/world-sim.js';
import { estimateTokens } from '../core/tokens.js';
import { cardKey, cardName } from '../host/st.js';
import { esc, menuDialog, openDialog, options, promptDialog } from './dom.js';
import { ICONS } from './styles.js';
import { startRewrite } from './tab-outline.js';

// 位置、深度、角色、顺序改的是本项目的默认，所有阶段一起生效；只有启用开关按段记。
// checked=true 为恢复未演；勾回走完的支线链时停在最后一步，免得显示空步骤。
function toggleNode(view, unitId, nodeId, checked) {
    const unit = view.runtime.units().find((item) => item.id === unitId);
    const node = unit && stageNodes(unit.stage.data).find((item) => item.id === nodeId);
    let next = setNodeChecked(view.runtime.progress(), unitId, nodeId, checked, node ? node.name : '');
    const hook = checked && viewLive(view).hooks.find((item) => item.key === `${unitId}:${nodeId}`);
    if (hook && hook.steps.length && hook.step >= hook.steps.length) next = patchLive(next, hook, { step: hook.steps.length - 1 });
    view.runtime.setProgress(next);
}

export function entryRow(entry, expanded) {
    const atDepth = entry.position === 4;
    const field = (name) => `data-kind="${entry.kind}" data-param="${name}"`;
    const body = expanded
        ? `<div class="pi-entry-bd">
        <div class="pi-pair ${atDepth ? 'is-c4' : ''}">
            <label class="pi-field"><span>位置</span><select class="pi-sel" ${field('position')}>${options(POSITIONS, entry.position)}</select></label>
            ${
                atDepth
                    ? `<label class="pi-field"><span>深度</span><input class="pi-inp" type="number" min="0" ${field('depth')} value="${entry.depth}"></label>
            <label class="pi-field"><span>角色</span><select class="pi-sel" ${field('role')}>${options(ROLES, entry.role)}</select></label>`
                    : ''
            }
            <label class="pi-field"><span>顺序</span><input class="pi-inp" type="number" ${field('order')} value="${entry.order}"></label>
        </div>
        <pre class="pi-pre">${esc(entry.content)}</pre></div>`
        : '';
    return `<div class="pi-entry${entry.enabled ? '' : ' is-off'}">
        <div class="pi-entry-hd" data-act="toggle-entry" data-slot="${esc(entry.slotId)}">
            <span class="pi-pos">${esc(positionLabel(entry))}</span>
            <span class="pi-etitle">${esc(entry.title)}</span>
            <span class="pi-meta">≈${estimateTokens(entry.content)}</span>
            <input type="checkbox" title="启用" data-slot="${esc(entry.slotId)}" data-slot-field="enabled"${entry.enabled ? ' checked' : ''}>
        </div>${body}</div>`;
}

// 阶段节点行：未演继续注入，已演不再注入（整行灰色）。
const nodeRow = (
    unitId,
    node,
    off,
    from = '',
    mark = '',
) => `<div class="pi-node-row${off ? ' is-off' : ''}"${from ? ` title="来自${esc(from)}"` : ''}>
        <span class="pi-node-name"><span class="pi-badge pi-kind is-${esc(node.kind)}">${esc(nodeWord(node))}</span> <span class="pi-node-txt">${esc(node.name)}</span></span>${mark || `<button type="button" class="pi-meta pi-meta-btn" data-act="node-toggle" data-node="${esc(node.id)}" data-unit="${esc(unitId)}">${off ? '已演' : '未演'}</button>`}</div>`;

// 状态文字本身是按钮，点开手动菜单。
function hookRow(hook) {
    const chain = hook.steps.length && (hook.status === 'active' || hook.status === 'queue');
    const mark =
        hook.status === 'done'
            ? '已演'
            : chain
              ? `第${hook.step + 1}/${hook.steps.length}步${hook.status === 'queue' ? '，排队' : ''}`
              : { wait: '待触发', active: '已激活', queue: '排队' }[hook.status];
    const markHtml = mark
        ? `<button type="button" class="pi-meta pi-meta-btn${hook.status === 'active' ? ' is-dot' : ''}" data-act="hook-menu" data-key="${esc(hook.key)}">${esc(mark)}</button>`
        : '';
    return nodeRow(
        hook.unit.id,
        hook.node,
        hook.status === 'done',
        hook.carried ? stageLabel(hook.unit.stage.key) : '',
        markHtml || '<span></span>',
    );
}

// 已过期的支线收成一行，点开后列出，行尾「已过期」可点开菜单恢复。
function expiredRows(hooks, open) {
    if (!hooks.length) return '';
    const rows = open
        ? hooks
              .map(
                  (
                      hook,
                  ) => `<div class="pi-hook is-quiet"><span class="pi-node-row is-quiet"><span class="pi-node-name">${esc(hook.node.name)}</span></span>
        <button type="button" class="pi-meta pi-meta-btn" data-act="hook-menu" data-key="${esc(hook.key)}">已过期</button></div>`,
              )
              .join('')
        : '';
    return `<p class="pi-hint"><button type="button" class="pi-meta pi-meta-btn" data-act="expired-toggle">已过期${hooks.length}条</button></p>${rows}`;
}

// 世界进度钟：每钟一行，点整行开手动菜单。
function worldRow(live) {
    if (!live.clocks.length) return '';
    const row = (clock) => {
        const phase = clockPhase(clock);
        const dots = Array.from({ length: clock.total }, (_, i) => `<i${i < clock.filled ? ' class="is-on"' : ''}></i>`).join('');
        const mark = phase === 'done' ? '已发生' : phase === 'due' ? '已满' : `${clock.filled}/${clock.total}`;
        return `<button type="button" class="pi-check pi-clock${phase === 'done' ? ' is-quiet' : ''}" data-act="clock-menu" data-key="${esc(clock.key)}" title="${esc(clock.event)}">
            <span class="pi-clock-name">${esc(clock.node.name)}</span><span class="pi-clock-dots">${dots}</span><span class="pi-meta">${mark}</span></button>`;
    };
    return `<p class="pi-hint">世界</p>${live.clocks.map(row).join('')}`;
}

// 支线、世界动态的项目开关：改动立即写进项目。
const switchCell = (key, label, on) =>
    `<div class="pi-pace-cell"><span>${esc(label)}</span><button type="button" class="pi-switch${on ? ' is-on' : ''}" role="switch" aria-checked="${on}" data-act="thread-switch" data-key="${key}" title="${on ? '已开启' : '已关闭'}"></button></div>`;

function switchRow(sw) {
    return `<div class="pi-pace"><span class="pi-pace-label">启用</span><div class="pi-pair">${switchCell('sideOn', '可选事件', sw.sideOn)}${switchCell('worldOn', '世界动态', sw.worldOn)}</div></div>`;
}

// carried：已过阶段中未演的支线与世界动态，标为已演即不再延续。关掉的一类已被遮罩，只留「已关闭」一行。
function nodeList(unit, progress, carried, live, sw, expiredOpen) {
    const off = new Set(offNodes(progress, unit));
    const nodes = stageNodes(unit.stage.data).filter((node) => !isThreadNode(node));
    const alive = (hook) => hook.status !== 'expired';
    const own = live.hooks.filter((hook) => !hook.carried && alive(hook));
    const later = live.hooks.filter((hook) => hook.carried && alive(hook));
    const expired = live.hooks.filter((hook) => !alive(hook));
    const closed = [...(sw.sideOn ? [] : ['可选事件']), ...(sw.worldOn ? [] : ['世界动态'])];
    if (!nodes.length && !carried.length && !live.hooks.length && !live.clocks.length && !closed.length) return '';
    return `<div class="pi-tl-nodes">${nodes.map((node) => nodeRow(unit.id, node, off.has(node.id))).join('')}${own.map(hookRow).join('')}
        ${carried.length || later.length ? `<p class="pi-hint">延续自前面阶段</p>${carried.map((item) => nodeRow(item.unit.id, item.node, item.off, stageLabel(item.unit.stage.key))).join('')}${later.map(hookRow).join('')}` : ''}
        ${expiredRows(expired, expiredOpen)}${worldRow(live)}${closed.map((label) => `<p class="pi-hint">${label}已关闭</p>`).join('')}</div>`;
}

// 阶段时间线：每卷一条；手动改状态、设为当前、恢复提醒收进行尾「⋯」。
function timeline(units, states, progress, carried, live, sw, expiredOpen) {
    const groups = [];
    for (const unit of units) {
        const last = groups[groups.length - 1];
        if (last && last.volume === unit.volume) last.units.push(unit);
        else groups.push({ volume: unit.volume, units: [unit] });
    }
    const item = (unit) => {
        const state = states[unit.id];
        const manual = progress.slots[unit.id] && progress.slots[unit.id].state;
        const muted = progress.muted.includes(unit.id);
        const range = unit.stage.data && unit.stage.data.时间范围;
        const label = state === 'done' || state === 'todo' ? '' : STATE_LABELS[state];
        const notes = [label, manual ? '手动' : '', muted ? '不提醒' : ''].filter(Boolean).join('，');
        return `<div class="pi-tl-item is-${state}"><span class="pi-tl-dot"></span><div class="pi-tl-box">
            <div class="pi-tl-hd"><span class="pi-tl-name" title="${esc(range || '')}">${esc(stageLabel(unit.stage.key))}</span>
                ${notes ? `<span class="pi-tl-state">${esc(notes)}</span>` : ''}
                <button type="button" class="pi-icon-btn" data-act="unit-menu" data-unit="${esc(unit.id)}" title="更多">${ICONS.more}</button></div>
            ${state === 'active' ? nodeList(unit, progress, carried, live, sw, expiredOpen) : ''}</div></div>`;
    };
    return groups
        .map(
            (group) =>
                `<div class="pi-tl-vol">${esc(volumeShowName(group.volume))}</div><div class="pi-tl">${group.units.map(item).join('')}</div>`,
        )
        .join('');
}

// 当前聊天未使用本项目时的启用卡；已在用返回空串。
export function activateCard(view, project) {
    const { data, runtime } = view;
    if (!cardKey()) return '<div class="pi-empty">请先打开角色卡聊天，再启用项目。</div>';
    const activeId = runtime.activeId();
    if (activeId === project.id) return '';
    const other = data.index().projects.find((item) => item.id === activeId);
    return `<div class="pi-card"><h3>启用</h3>
            <p class="pi-hint">${other ? `当前聊天使用「${esc(other.name)}」` : `「${esc(cardName())}」未启用项目`}。</p>
            <div class="pi-tools is-c2">
                <button type="button" class="pi-btn is-primary" data-act="activate">用于当前聊天</button>
                <button type="button" class="pi-btn" data-act="activate-card">设为本卡默认</button></div></div>`;
}

const PERSONA_TAG_TONE = { 读声望中: 'is-ok', 读不到声望: 'is-warn', 数值不在任何区间: 'is-warn', 手动: 'is-accent' };

// 人设阶段卡：每个角色一组，每条线一行阶段胶囊。
function personaCard(view, project, progress, st) {
    if (!hasPersonas(project)) return '';
    const all = project.personas;
    const env = personaEnv(project, progress, view.runtime.fame(), view.runtime.personaStates());
    const muted = new Set((progress.personas && progress.personas.muted) || []);
    const collapsed = new Set(st.personaFold || []);
    const line = (item) => {
        const info = currentStage(item, progress, env);
        const tags = [personaNote(item, progress, info), muted.has(item.id) ? '不提醒' : '']
            .filter(Boolean)
            .map((text) => `<span class="pi-pl-tag ${PERSONA_TAG_TONE[text] || ''}">${esc(text)}</span>`)
            .join('');
        const caps = item.stages
            .map((stage, index) => {
                const tone = index === info.index ? ' is-on' : index < info.index ? ' is-past' : ' is-next';
                return `<button type="button" class="pi-chip${tone}" data-act="persona-pick" data-line="${esc(item.id)}" data-stage="${esc(stage.id)}"${index === info.index ? ' aria-current="true"' : ''}>${esc(stage.name)}</button>`;
            })
            .join('');
        return `<div class="pi-pl-row${info.lost ? ' is-lost' : ''}"><div class="pi-pl-hd"><span class="pi-pl-name">${esc(item.name)}</span>${tags}
            <button type="button" class="pi-icon-btn" data-act="persona-menu" data-line="${esc(item.id)}" title="更多">${ICONS.more}</button></div><div class="pi-refs">${caps}</div></div>`;
    };
    const groups = groupLines(all.lines.filter((item) => item.enabled))
        .map((group) => {
            const key = group.name || '::none';
            const shut = collapsed.has(key);
            return `<div class="pi-group is-persona${shut ? ' is-collapsed' : ''}"><button type="button" class="pi-group-hd" data-act="persona-fold" data-group="${esc(key)}">${shut ? ICONS.caret : ICONS.caretDown}${esc(group.name || '未分组')}<small>${group.lines.length}</small></button>${shut ? '' : group.lines.map(line).join('')}</div>`;
        })
        .join('');
    return `<div class="pi-card"><h3>人设阶段</h3>${groups || '<p class="pi-hint">无启用的人设线。</p>'}</div>`;
}

export function render(view) {
    const { data, runtime } = view,
        project = view.project(),
        st = view.tabState('run'),
        notActive = activateCard(view, project);
    if (notActive) return notActive;
    if (isClueMode(project)) return renderClueRun(view, project, st);
    const progress = runtime.progress(),
        entries = runtime.entries(),
        sw = threadSwitches(project),
        units = maskUnits(flattenUnits(project.outline.volumes), sw),
        ov = runtime.olInfo ? runtime.olInfo() : null,
        states = ov ? ov.states : unitStates(units, progress),
        tlUnits = ov ? units.filter((u) => ov.own.has(u.id)) : units,
        seqBack = !ov && progress.lineFlow === 'seq' && project.outline.volumes.some((v) => v.line && typeof v.line === 'object'),
        total = entries.filter((entry) => entry.enabled).reduce((sum, entry) => sum + estimateTokens(entry.content), 0),
        settings = data.settings(),
        checking = runtime.isChecking(),
        book = runtime.injectMode() === 'virtual' ? '' : '<span class="pi-badge is-warn">专用世界书</span>',
        gap = settings.checkEvery - (runtime.floorCount() - checkBase(progress));
    return `${modeCard(project)}<div class="pi-card"><h3>注入条目${book}<span class="pi-meta">≈${total} token</span><span class="pi-spacer"></span>
            <button type="button" class="pi-btn is-sm is-ghost" data-act="preview">预览</button></h3>
        ${
            entries.filter((entry) => entry.kind !== 'persona').length
                ? entries
                      .filter((entry) => entry.kind !== 'persona')
                      .map((entry) => entryRow(entry, st.open === entry.slotId))
                      .join('')
                : '<p class="pi-hint">设定和大纲为空，无可注入内容。</p>'
        }
        </div>
        ${personaCard(view, project, progress, st)}
        ${worldSimCard(view, progress, settings, sw, st)}
        ${ov ? olLineCard(ov, st) : ''}
        <div class="pi-card"><h3>阶段<span class="pi-meta">${gap > 0 ? `${gap}楼后检测` : '下一楼检测'}</span><span class="pi-spacer"></span>
            ${units.length ? `<button type="button" class="pi-btn is-sm is-ghost" data-act="index-toggle">${st.indexOpen ? '收起索引' : '剧情索引'}</button>` : ''}</h3>
        ${
            units.length
                ? `${seqBack ? '<div class="pi-row"><p class="pi-hint">本聊天按顺序推进，整本当一条线。</p><span class="pi-spacer"></span><button type="button" class="pi-btn is-sm is-ghost" data-act="ol-flow" data-flow="line">改回按线</button></div>' : ''}${st.indexOpen ? `<pre class="pi-pre pi-index">${esc(buildIndexText(units, states, progress, { carryOver: settings.carryOver, hookCap: settings.hookCap, olView: ov }))}</pre>` : ''}
        <div class="pi-pace"><span class="pi-pace-label">推进速度</span><div class="pi-seg">${PACES.map((pace) => `<button type="button" class="pi-seg-btn${pace.value === progress.pace ? ' is-sel' : ''}" data-act="pace" data-pace="${pace.value}">${pace.label}</button>`).join('')}</div></div>
        ${switchRow(sw)}
        <div class="pi-tools is-c4">
            <button type="button" class="pi-btn is-primary is-sm" data-act="next">打开下一段</button>
            <button type="button" class="pi-btn is-sm" data-act="check"${checking ? ' disabled' : ''}>${checking ? '<span class="pi-spin"></span>检测中' : '立即检测'}</button>
            <button type="button" class="pi-btn is-sm" data-act="rewrite">改写后续</button>
            <button type="button" class="pi-btn is-sm" data-act="reset-stages">重置阶段</button></div>
        ${ov ? `<p class="pi-hint">${ov.cur ? '只显示正在演的线。其他线在上面「剧情线」里查看。' : '没有正在演的剧情线。在上面「剧情线」里开始一条。'}</p>` : ''}
        ${timeline(tlUnits, states, progress, settings.carryOver ? carriedNodes(tlUnits, states, progress, { withOff: !0 }) : [], liveOf(units, states, progress, settings), sw, st.expiredOpen)}`
                : '<p class="pi-hint">大纲为空。可在「大纲」页导入剧情YAML、导入长文或由AI生成。</p>'
        }
        </div>`;
}

// ---------- 大纲推进按线（方案 五）：剧情线卡、只显示当前线的时间线、按顺序兜底 ----------
const OL_TABS = [
    ['now', '进行中'],
    ['idle', '未进行'],
    ['end', '已结束'],
];
const OL_LABEL = { 可开启: '可开始', 未触发: '未开始' };
const OL_BADGE = { 进行中: 'is-ok', 可开启: 'is-warn', 暂停: 'is-warn', 完成: 'is-ok' };
const olGroup = (s) => (s.state === '进行中' ? 'now' : ['完成', '放弃', '已过'].includes(s.state) ? 'end' : 'idle');
function olStageNote(s) {
    let k = s.line.units.findIndex((u) => u.id === s.at);
    return k >= 0 && ['进行中', '暂停', '放弃'].includes(s.state) ? stageLabel(s.line.units[k].stage.key) : '';
}
function olLineCard(ov, st) {
    let tab = OL_TABS.some(([k]) => k === st.olTab) ? st.olTab : 'now',
        of = (g) => ov.ls.filter((s) => olGroup(s) === g),
        btn = (id, v, label, cls = ' is-ghost') => `<button type="button" class="pi-btn is-sm${cls}" data-act="ol-line" data-id="${esc(id)}" data-value="${v}">${label}</button>`,
        row = (s) => {
            let id = s.line.id,
                main0 = s.state === '可开启' ? btn(id, 'start', '开始', ' is-primary') : s.state === '暂停' ? btn(id, 'resume', '继续', ' is-primary') : '',
                g1 = [
                    ...(s.state === '进行中' ? [btn(id, 'pause', '暂停'), btn(id, 'done', '标记完成'), btn(id, 'abandon', '放弃', ' is-ghost is-danger')] : []),
                    ...(s.state === '暂停' ? [btn(id, 'abandon', '放弃', ' is-ghost is-danger')] : []),
                    ...(s.state === '未触发' ? [btn(id, 'start', '直接开始')] : []),
                ].join(''),
                undo = s.ever || ['完成', '放弃', '暂停'].includes(s.state) ? btn(id, '', '还原') : '',
                groups = [g1, undo].filter(Boolean),
                more = groups.length ? `<details class="pi-line-more"><summary class="pi-icon-btn" title="更多">${ICONS.more}</summary><div class="pi-line-menu">${groups.map((g) => `<div class="pi-line-menu-g">${g}</div>`).join('')}</div></details>` : '',
                note = olStageNote(s),
                why = ['可开启', '未触发'].includes(s.state) && !s.auto && s.why ? s.why : '';
            return `<div class="pi-line-row" data-line-row="${esc(id)}"><div class="pi-line-head"><b class="pi-line-name">${esc(lineDisplayName(s.line))}</b><div class="pi-line-acts">${main0}${more}</div></div>
          <div class="pi-line-tags"><span class="pi-badge ${s.missed ? '' : OL_BADGE[s.state] || ''}">${esc(s.missed ? '已错过' : OL_LABEL[s.state] || s.state)}</span>${note ? `<span class="pi-meta">${esc(note)}</span>` : ''}</div>
          ${s.line.brief ? `<p class="pi-hint">${esc(s.line.brief)}</p>` : ''}${why ? `<p class="pi-hint">${esc(why)}</p>` : ''}</div>`;
        },
        empty = { now: '没有正在演的剧情线。', idle: '暂无未进行的剧情线。', end: '暂无已结束的剧情线。' };
    return `<div class="pi-card pi-line-card"><h3>剧情线<span class="pi-meta">共${ov.ls.length}条</span></h3>
        <div class="pi-seg pi-line-seg">${OL_TABS.map(([k, label]) => `<button type="button" class="pi-seg-btn${k === tab ? ' is-sel' : ''}" data-act="ol-line-tab" data-tab="${k}">${label} ${of(k).length}</button>`).join('')}</div>
        ${OL_TABS.map(([k]) => `<div class="pi-line-grp" data-line-grp="${k}"${k === tab ? '' : ' hidden'}>${of(k).map(row).join('') || `<p class="pi-hint">${empty[k]}</p>`}</div>`).join('')}
        <div class="pi-row pi-line-foot"><p class="pi-hint">同一时间只演一条线。开始另一条时，当前这条暂停，阶段和已演节点都保留。</p><span class="pi-spacer"></span><button type="button" class="pi-btn is-sm is-ghost" data-act="ol-flow" data-flow="seq">按顺序推进…</button></div></div>`;
}

function liveOf(units, states, progress, settings) {
    return liveThreads(units, states, progress, { carryOver: settings.carryOver, hookCap: settings.hookCap });
}

// ---------- 大纲模式「平行生活」卡片：角色近况与日程（按人分类，每人最新3条）/ 生活插曲 / 因果暗流 ----------
const WS_TABS = [
    ['schedules', '角色日程'],
    ['slices', '生活插曲'],
    ['ripples', '因果暗流'],
];
const RIPPLE_BADGE = { 起线: '', 发酵: 'is-warn', 挑明: 'is-accent', 了结: 'is-ok', 淡出: '' };
const SCHED_BADGE = { ongoing: 'is-accent', pending: '', done: '', missed: '' };

function worldSimCard(view, progress, settings, sw, st) {
    const swBtn = `<button type="button" class="pi-switch${sw.worldSimOn ? ' is-on' : ''}" role="switch" aria-checked="${sw.worldSimOn}" data-act="thread-switch" data-key="worldSimOn" title="${sw.worldSimOn ? '已开启' : '已关闭'}"></button>`;
    if (!sw.worldSimOn) {
        return `<div class="pi-card pi-ws-off"><h3>平行生活<span class="pi-meta">后台活动、角色日程与旁人因果</span><span class="pi-spacer"></span>${swBtn}</h3></div>`;
    }
    const sim = worldSimState(progress);
    const tab = WS_TABS.some(([k]) => k === st.wsTab) ? st.wsTab : 'schedules';
    const busy = view.runtime.isSimulating && view.runtime.isSimulating();
    const floors = view.runtime.floorCount();
    const gap = Math.max(0, (settings.worldSimEvery || 10) - (floors - sim.lastSimFloor));
    const clockText = [sim.clock.day, sim.clock.time, sim.clock.place].filter(Boolean).join(' · ');
    const wsCtx = view.runtime.worldSimContext ? view.runtime.worldSimContext() : { recentText: '', latestUserText: '', floor: floors };
    const picked = selectWorldSimForInject(sim, { ...wsCtx, sliceMode: settings.worldSimSlice });
    const directWho = new Set(picked.scheduleGroups.map((g) => g.who));
    const encounterByWho = new Map(picked.encounterGroups.map((g) => [g.who, g.hitPlace]));
    const reachWho = new Set(picked.reachGroups.map((g) => g.who));
    const pickedSliceIds = new Set(picked.slices.map((s) => s.id));
    const pickedRippleIds = new Set(picked.ripples.map((r) => r.id));
    const charGroups = groupSchedulesByChar(sim.schedules, sim.profiles);
    const counts = {
        schedules: charGroups.length ? `${charGroups.length}人` : '0',
        slices: String(sim.slices.filter((x) => x.status === 'ready').length),
        ripples: String(sim.ripples.filter((x) => !TERMINAL_RIPPLE_STAGES.has(x.stage)).length),
    };
    const revealMap = st.wsReveal || {};

    const renderSchedules = () => {
        if (!charGroups.length) return '<p class="pi-hint">暂无角色日程。点右上角「立刻验算」，或等对话自动触发；角色平时在后台活动，主角找人/撞见时才注入正文。</p>';
        return charGroups
            .map((grp) => {
                const p = grp.profile;
                const stateBadge = directWho.has(grp.who)
                    ? '<span class="pi-badge is-ok">本轮触发</span>'
                    : encounterByWho.has(grp.who)
                      ? `<span class="pi-badge is-warn">同地偶遇·${esc(encounterByWho.get(grp.who))}</span>`
                      : reachWho.has(grp.who)
                        ? '<span class="pi-badge is-accent">主动来讯</span>'
                        : '<span class="pi-meta">后台</span>';
                const profBits = [];
                if (p && p.busy) profBits.push(`在忙：${p.busy}`);
                if (p && p.want) profBits.push(`想干嘛：${p.want}`);
                const rowsHtml = grp.items.length
                    ? grp.items
                          .map((item) => {
                              const done = item.status === 'done' || item.status === 'missed';
                              const when = [item.day, item.when].filter(Boolean).join(' ');
                              const stLabel = SCHEDULE_STATUS_LABEL[item.status] || item.status;
                              return `<div class="pi-ws-item${done ? ' is-done' : ''}">
                                  <div class="pi-ws-head">
                                      <span class="pi-badge ${SCHED_BADGE[item.status] || ''}">${esc(stLabel)}</span>
                                      ${when ? `<span class="pi-meta">${esc(when)}</span>` : ''}
                                      ${item.place ? `<span class="pi-meta">· ${esc(item.place)}</span>` : ''}
                                      ${item.forceInject ? '<span class="pi-badge is-ok">直推</span>' : ''}
                                      ${item.pin ? '<span class="pi-badge is-accent">锁定</span>' : ''}
                                      <span class="pi-spacer"></span>
                                      <button type="button" class="pi-icon-btn" data-act="ws-menu" data-group="schedules" data-id="${esc(item.id)}" title="操作">${ICONS.more}</button>
                                  </div>
                                  <p class="pi-ws-desc">${esc(item.what)}</p>
                              </div>`;
                          })
                          .join('')
                    : '<p class="pi-hint pi-ws-empty">暂无具体日程</p>';
                return `<div class="pi-ws-char">
                    <div class="pi-ws-char-hd">
                        <span class="pi-ws-title">${esc(grp.who)}</span>
                        ${grp.aliases.length ? `<span class="pi-meta">${esc(grp.aliases.slice(0, 3).join('·'))}</span>` : ''}
                        <span class="pi-badge">${grp.items.length}/${MAX_SCHEDULES_PER_CHAR}</span>
                        ${stateBadge}
                        <span class="pi-spacer"></span>
                        <button type="button" class="pi-icon-btn" data-act="ws-char-menu" data-who="${esc(grp.who)}" title="角色近况与日程操作">${ICONS.more}</button>
                    </div>
                    ${profBits.length ? `<p class="pi-ws-prof">${esc(profBits.join(' ｜ '))}</p>` : ''}
                    ${p && p.reachOut ? `<p class="pi-ws-reach">主动来意：${esc(p.reachNote || p.want)}</p>` : ''}
                    <div class="pi-ws-items">${rowsHtml}</div>
                </div>`;
            })
            .join('');
    };

    const renderSlices = () => {
        if (!sim.slices.length) return '<p class="pi-hint">暂无待触发生活插曲。验算后会按当前生活环境为主角低频准备日常小插曲。</p>';
        return sim.slices
            .map((item) => {
                const done = item.status === 'done';
                const hit = !done && pickedSliceIds.has(item.id);
                return `<div class="pi-ws-row${done ? ' is-done' : ''}">
                    <div class="pi-ws-head">
                        <span class="pi-ws-title">${esc(item.title)}</span>
                        ${item.when ? `<span class="pi-badge">${esc(item.when)}</span>` : ''}
                        ${hit ? '<span class="pi-badge is-ok">本轮触发</span>' : ''}
                        ${item.forceInject ? '<span class="pi-badge is-ok">直推</span>' : ''}
                        ${item.pin ? '<span class="pi-badge is-accent">锁定</span>' : ''}
                        ${done ? '<span class="pi-meta">已演</span>' : hit ? '' : '<span class="pi-meta">待触发</span>'}
                        <span class="pi-spacer"></span>
                        <button type="button" class="pi-icon-btn" data-act="ws-menu" data-group="slices" data-id="${esc(item.id)}" title="操作">${ICONS.more}</button>
                    </div>
                    <p class="pi-ws-desc">${esc(item.detail)}</p>
                </div>`;
            })
            .join('');
    };

    const renderRipples = () => {
        if (!sim.ripples.length) return '<p class="pi-hint">暂无因果暗流。暗流平时在后台发酵，主角接触到相关人物或场景时才浮出正文。</p>';
        return sim.ripples
            .map((item) => {
                const done = TERMINAL_RIPPLE_STAGES.has(item.stage);
                const hit = !done && pickedRippleIds.has(item.id);
                const hide = settings.worldSimHideSecret && !item.playerKnows && !done && !revealMap[item.id];
                if (hide) {
                    return `<div class="pi-ws-row">
                        <div class="pi-ws-mask">
                            <span>后台暗流（${esc(item.stage)} · 主角尚不知情）</span>
                            ${hit ? '<span class="pi-badge is-ok">本轮触发</span>' : '<span class="pi-meta">后台</span>'}
                            ${item.pin ? '<span class="pi-badge is-accent">锁定</span>' : ''}
                            <span class="pi-spacer"></span>
                            <button type="button" class="pi-btn is-sm is-ghost" data-act="ws-reveal" data-id="${esc(item.id)}">查看</button>
                            <button type="button" class="pi-icon-btn" data-act="ws-menu" data-group="ripples" data-id="${esc(item.id)}" title="操作">${ICONS.more}</button>
                        </div>
                    </div>`;
                }
                return `<div class="pi-ws-row${done ? ' is-done' : ''}">
                    <div class="pi-ws-head">
                        <span class="pi-ws-title">${esc(item.title)}</span>
                        <span class="pi-badge ${RIPPLE_BADGE[item.stage] || ''}">${esc(item.stage)}</span>
                        ${!done ? (hit ? '<span class="pi-badge is-ok">本轮触发</span>' : '<span class="pi-meta">后台</span>') : ''}
                        ${!done ? `<span class="pi-meta">${item.playerKnows ? '主角已知' : '主角不知'}</span>` : ''}
                        ${item.forceInject ? '<span class="pi-badge is-ok">直推</span>' : ''}
                        ${item.pin ? '<span class="pi-badge is-accent">锁定</span>' : ''}
                        <span class="pi-spacer"></span>
                        ${settings.worldSimHideSecret && !item.playerKnows && !done ? `<button type="button" class="pi-btn is-sm is-ghost" data-act="ws-reveal" data-id="${esc(item.id)}">隐藏</button>` : ''}
                        <button type="button" class="pi-icon-btn" data-act="ws-menu" data-group="ripples" data-id="${esc(item.id)}" title="操作">${ICONS.more}</button>
                    </div>
                    <p class="pi-ws-desc">${esc(item.desc)}</p>
                    ${item.next && !done ? `<p class="pi-ws-next">可能走向：${esc(item.next)}</p>` : ''}
                    ${item.outcome && done ? `<p class="pi-ws-next">落地结果：${esc(item.outcome)}</p>` : ''}
                </div>`;
            })
            .join('');
    };

    const body = tab === 'schedules' ? renderSchedules() : tab === 'slices' ? renderSlices() : renderRipples();
    const statusMeta = sim.lastSimFloor > 0 ? (gap > 0 ? `${gap}楼或跨天后验算` : '下次扫描后验算') : '尚未验算';
    const llmMode = settings.worldSimLlm || 'check';
    const llmRole = llmMode === 'tavern' ? null : settings.llm && settings.llm[llmMode === 'outline' ? 'outline' : 'check'];
    const llmTag =
        llmMode === 'tavern'
            ? '酒馆当前连接'
            : llmRole && llmRole.source === 'custom' && llmRole.model
              ? `${llmMode === 'outline' ? '写大纲' : '检测'}·${llmRole.model}`
              : `${llmMode === 'outline' ? '写大纲' : '检测'}（酒馆连接）`;
    const injectedLabels = [
        ...picked.scheduleGroups.map((g) => g.who),
        ...picked.encounterGroups.map((g) => `${g.who}(偶遇)`),
        ...picked.reachGroups.map((g) => `${g.who}(来讯)`),
        ...picked.slices.map((s) => s.title),
        ...picked.ripples.map((r) => r.title),
    ];
    const injectStatus = injectedLabels.length ? `本轮注入：${injectedLabels.join('、')}` : '后台运转中 · 本轮未注入正文';

    return `<div class="pi-card">
        <h3>平行生活<span class="pi-meta">${esc(clockText || statusMeta)}</span><span class="pi-spacer"></span>
            <button type="button" class="pi-btn is-sm" data-act="ws-run"${busy ? ' disabled' : ''}>${busy ? '<span class="pi-spin"></span>验算中' : '立刻验算'}</button>
            ${swBtn}</h3>
        <p class="pi-hint">${esc(clockText ? `${statusMeta} · ` : '')}模型：${esc(llmTag)}${sim.seeds.length ? ` · 新苗头 ${sim.seeds.length} 条` : ''}<br>${esc(injectStatus)}</p>
        <div class="pi-seg">${WS_TABS.map(([k, label]) => `<button type="button" class="pi-seg-btn${k === tab ? ' is-sel' : ''}" data-act="ws-tab" data-tab="${k}">${label} ${counts[k]}</button>`).join('')}</div>
        <div>${body}</div>
        <div class="pi-ws-foot">
            <span class="pi-spacer"></span>
            <button type="button" class="pi-btn is-sm is-ghost" data-act="ws-add" data-group="${esc(tab)}">+ 手动添加</button>
        </div>
    </div>`;
}

function viewLive(view) {
    const { runtime } = view;
    const units = maskUnits(runtime.units(), threadSwitches(view.project()));
    const progress = runtime.progress();
    return liveOf(units, unitStates(units, progress), progress, view.data.settings());
}

function setSlot(view, slotId, patch) {
    const { runtime } = view;
    runtime.setProgress(patchSlot(runtime.progress(), slotId, patch));
}

export const actions = {
    'ol-line-tab'(view, target) {
        ((view.tabState('run').olTab = target.dataset.tab), view.renderBody());
    },
    'ws-tab'(view, target) {
        ((view.tabState('run').wsTab = target.dataset.tab), view.renderBody());
    },
    'ws-run'(view) {
        view.runtime.runWorldSim && view.runtime.runWorldSim({ manual: !0 });
    },
    'ws-reveal'(view, target) {
        const st = view.tabState('run');
        const map = { ...(st.wsReveal || {}) };
        map[target.dataset.id] = !map[target.dataset.id];
        st.wsReveal = map;
        view.renderBody();
    },
    async 'ws-char-menu'(view, target) {
        const who = target.dataset.who;
        if (!who) return;
        const progress = view.runtime.progress();
        const sim = worldSimState(progress);
        const prof = sim.profiles.find((p) => p.who === who) || null;
        const floor = view.runtime.floorCount();
        const items = [
            { label: `给「${who}」添加一条日程`, value: 'add-sched' },
            { label: '编辑近况（在忙什么 / 想干嘛）', value: 'edit-prof' },
            { label: prof && prof.reachOut ? '取消主动联系（标为已触达）' : '设为有动机主动联系主角', value: 'toggle-reach' },
            ...(prof ? [{ label: prof.forceInject ? '取消直推正文' : '本轮直推该角色进正文', value: 'force' }] : []),
        ];
        const pick = await menuDialog({ title: `角色 · ${who}`, items });
        if (!pick) return;
        if (pick === 'add-sched') {
            const what = await promptDialog({ title: `给「${who}」添加日程`, label: '安排内容（可带上时间）', placeholder: '如：下午两点在旧书店查资料' });
            if (!what || !what.trim()) return;
            const place = await promptDialog({ title: `给「${who}」添加日程`, label: '地点关键词（可选，具体地点可触发同地偶遇）', placeholder: '如：旧书店、万象城（可留空）' });
            view.runtime.setProgress(
                addManualWorldSimItem(progress, 'schedules', { who, what: what.trim(), place: place ? place.trim() : '', status: 'ongoing' }, floor),
            );
            return;
        }
        if (pick === 'edit-prof') {
            const busy = await promptDialog({ title: `「${who}」近况`, label: '最近在忙什么（可留空）', value: (prof && prof.busy) || '', placeholder: '如：赶下周的项目方案' });
            if (busy === null) return;
            const want = await promptDialog({ title: `「${who}」近况`, label: '最近想干嘛 / 心里惦记什么（可留空）', value: (prof && prof.want) || '', placeholder: '如：找机会请主角吃顿饭' });
            if (want === null) return;
            view.runtime.setProgress(upsertWorldSimProfile(progress, { who, busy: busy.trim(), want: want.trim() }, floor));
            return;
        }
        if (pick === 'toggle-reach') {
            if (prof && prof.reachOut) {
                view.runtime.setProgress(setWorldSimReachOut(progress, prof.id, false, '', floor));
            } else {
                const note = await promptDialog({
                    title: `「${who}」主动联系主角`,
                    label: '来意或联系方式',
                    value: (prof && (prof.reachNote || prof.want)) || '',
                    placeholder: '如：发微信问主角今晚方不方便还书',
                });
                if (!note || !note.trim()) return;
                view.runtime.setProgress(setWorldSimReachOut(progress, who, true, note.trim(), floor));
            }
            return;
        }
        if (pick === 'force' && prof) {
            view.runtime.setProgress(toggleWorldSimForceInject(progress, 'profiles', prof.id));
        }
    },
    async 'ws-menu'(view, target) {
        const { group, id } = target.dataset;
        const progress = view.runtime.progress();
        const sim = worldSimState(progress);
        const item = (sim[group] || []).find((x) => x.id === id);
        if (!item) return;
        const done =
            group === 'schedules'
                ? item.status === 'done' || item.status === 'missed'
                : group === 'slices'
                  ? item.status === 'done'
                  : TERMINAL_RIPPLE_STAGES.has(item.stage);
        const items = [
            ...(group === 'schedules'
                ? [
                      ...(item.status !== 'ongoing' ? [{ label: '标为进行中（此刻正在做）', value: 'st-ongoing' }] : []),
                      ...(item.status !== 'pending' ? [{ label: '标为计划中', value: 'st-pending' }] : []),
                      ...(item.status !== 'done' ? [{ label: '标为已过', value: 'st-done' }] : []),
                  ]
                : [{ label: done ? '恢复进行中' : group === 'ripples' ? '标记已了结' : '标记已演', value: done ? 'undo' : 'done' }]),
            ...(!done
                ? [{ label: item.forceInject ? '改回后台按需触发' : '本轮直推正文（免触发词）', value: 'force' }]
                : []),
            { label: item.pin ? '取消锁定' : '锁定（防验算删改）', value: 'pin' },
            ...(group === 'ripples' && !done
                ? [{ label: item.playerKnows ? '标为主角不知情' : '标为主角已知情', value: item.playerKnows ? 'unknow' : 'know' }]
                : []),
            { label: '删除', value: 'del', danger: !0 },
        ];
        const title = group === 'schedules' ? `${item.who}·${item.what.slice(0, 14)}` : item.title;
        const pick = await menuDialog({ title, items });
        if (!pick) return;
        const floor = view.runtime.floorCount();
        let next = progress;
        if (pick === 'pin') next = toggleWorldSimPin(progress, group, id);
        else if (pick === 'force') next = toggleWorldSimForceInject(progress, group, id);
        else if (pick === 'st-ongoing') next = setWorldSimScheduleStatus(progress, id, 'ongoing', floor);
        else if (pick === 'st-pending') next = setWorldSimScheduleStatus(progress, id, 'pending', floor);
        else if (pick === 'st-done') next = setWorldSimScheduleStatus(progress, id, 'done', floor);
        else if (pick === 'done' || pick === 'undo') next = setWorldSimDone(progress, group, id, pick === 'done', floor);
        else if (pick === 'know' || pick === 'unknow') next = setWorldSimKnows(progress, id, pick === 'know', floor);
        else if (pick === 'del') next = removeWorldSimItem(progress, group, id);
        view.runtime.setProgress(next);
    },
    async 'ws-add'(view, target) {
        const group = target.dataset.group || 'schedules';
        const progress = view.runtime.progress();
        const floor = view.runtime.floorCount();
        if (group === 'schedules') {
            const who = await promptDialog({ title: '添加角色日程', label: '角色名', placeholder: '如：对象名字或配角名' });
            if (!who || !who.trim()) return;
            const what = await promptDialog({ title: '添加角色日程', label: '安排内容（可带上时间）', placeholder: '如：下午两点回公司加班' });
            if (!what || !what.trim()) return;
            const place = await promptDialog({ title: '添加角色日程', label: '地点关键词（可选，具体地点可触发同地偶遇）', placeholder: '如：旧书店、万象城（可留空）' });
            view.runtime.setProgress(
                addManualWorldSimItem(progress, 'schedules', { who: who.trim(), what: what.trim(), place: place ? place.trim() : '', status: 'ongoing' }, floor),
            );
            return;
        }
        if (group === 'slices') {
            const title = await promptDialog({ title: '添加生活插曲', label: '插曲标题', placeholder: '如：物业上门查水表' });
            if (!title || !title.trim()) return;
            const detail = await promptDialog({ title: '添加生活插曲', label: '具体情况', placeholder: '如：楼下管道渗水，物业师傅上门看看水阀' });
            if (!detail || !detail.trim()) return;
            view.runtime.setProgress(addManualWorldSimItem(progress, 'slices', { title: title.trim(), detail: detail.trim() }, floor));
            return;
        }
        const title = await promptDialog({ title: '添加因果暗流', label: '暗流名称', placeholder: '如：同事私下传流言' });
        if (!title || !title.trim()) return;
        const desc = await promptDialog({ title: '添加因果暗流', label: '当前现状', placeholder: '如：茶水间有人看见你和某人走得近，开始小声议论' });
        if (!desc || !desc.trim()) return;
        view.runtime.setProgress(addManualWorldSimItem(progress, 'ripples', { title: title.trim(), desc: desc.trim(), stage: '起线', playerKnows: false }, floor));
    },
    async 'ol-line'(view, target) {
        let ov = view.runtime.olInfo(),
            id = target.dataset.id,
            v = target.dataset.value,
            s = ov && ov.ls.find((x) => x.line.id === id);
        if (!s) return;
        let name = lineDisplayName(s.line);
        if ((v === 'start' || v === 'resume') && ov.cur && ov.cur.line.id !== id) {
            let k = ov.cur.line.units.findIndex((u) => u.id === ov.cur.at);
            if (!(await confirmDialog({ title: `开始${name}`, body: `同一时间只演一条线。${lineDisplayName(ov.cur.line)}会暂停${k >= 0 ? `在第${k + 1}段` : ''}，阶段和已演节点都保留，之后点「继续」回来。`, okLabel: '开始' })))
                return;
        }
        if ((v === 'done' || v === 'abandon') && !(await confirmDialog({ title: `${v === 'done' ? '标记完成' : '放弃'} ${name}`, body: v === 'done' ? '这条线算完成，没演到的阶段不算发生。' : '这条线算放弃，之后不再提示。', okLabel: v === 'done' ? '标记完成' : '放弃', danger: v === 'abandon' })))
            return;
        (view.runtime.olAct(id, v), view.renderBody());
    },
    async 'ol-flow'(view, target) {
        let ov = view.runtime.olInfo(),
            seq = target.dataset.flow === 'seq',
            k = ov && ov.cur ? ov.cur.line.units.findIndex((u) => u.id === ov.cur.at) : -1,
            at = ov && ov.cur ? `${ov.cur.line.id} ${k >= 0 ? `第${k + 1}段` : '当前阶段'}` : '当前阶段';
        if (
            !(await confirmDialog({
                title: seq ? '改为按顺序推进' : '改回按线推进',
                body: seq ? `改为按顺序推进：从${at}往后依次推进，各剧情线的状态保留，切回按线时继续使用。` : '改回按线推进：各剧情线按原来的状态继续，同一时间只演一条。',
                okLabel: seq ? '按顺序' : '按线',
            }))
        )
            return;
        (view.runtime.olSetFlow(seq ? 'seq' : ''), view.renderBody());
    },
    ...clueActions,
    ...kpActions,
    activate: (view) => view.runtime.switchProject(view.projectId, 'chat'),
    'activate-card': (view) => view.runtime.switchProject(view.projectId, 'card'),
    // 推进速度随聊天保存，改完立即换掉详细条目开头的说明。
    pace(view, target) {
        (view.runtime.setProgress({ ...view.runtime.progress(), pace: target.dataset.pace }), view.renderBody());
    },
    'index-toggle'(view) {
        const st = view.tabState('run');
        ((st.indexOpen = !st.indexOpen), view.renderBody());
    },
    'expired-toggle'(view) {
        const st = view.tabState('run');
        ((st.expiredOpen = !st.expiredOpen), view.renderBody());
    },
    'toggle-entry'(view, target, event) {
        if (event.target.closest('input,select')) return;
        const st = view.tabState('run');
        ((st.open = st.open === target.dataset.slot ? '' : target.dataset.slot), view.renderBody());
    },
    'persona-fold'(view, target) {
        const st = view.tabState('run');
        const set = new Set(st.personaFold || []);
        if (set.has(target.dataset.group)) set.delete(target.dataset.group);
        else set.add(target.dataset.group);
        st.personaFold = [...set];
        view.renderBody();
    },
    'persona-pick'(view, target) {
        const line = view.project().personas.lines.find((item) => item.id === target.dataset.line);
        if (!line) return;
        view.runtime.setProgress(setPersonaStage(view.runtime.progress(), line, target.dataset.stage));
    },
    async 'persona-menu'(view, target) {
        const line = view.project().personas.lines.find((item) => item.id === target.dataset.line);
        if (!line) return;
        const progress = view.runtime.progress();
        const pp = progress.personas || {};
        const muted = (pp.muted || []).includes(line.id);
        const manual = (pp.manual || []).includes(line.id);
        const items = [
            ...(line.mode !== 'manual' && manual ? [{ label: '恢复自动判断', value: 'release' }] : []),
            muted ? { label: '恢复提醒', value: 'unmute' } : { label: '不再提醒', value: 'mute' },
        ];
        const pick = await menuDialog({ title: line.name, items });
        if (!pick) return;
        view.runtime.setProgress(pick === 'release' ? releasePersona(progress, line.id) : mutePersona(progress, line.id, pick === 'mute'));
    },
    next: (view) => view.runtime.openNext(),
    check: (view) => view.runtime.checkNow({ manual: !0 }),
    async 'unit-menu'(view, target) {
        const { runtime } = view,
            id = target.dataset.unit,
            unit = runtime.units().find((item) => item.id === id);
        if (!unit) return;
        const progress = runtime.progress(),
            state = unitStates(runtime.units(), progress)[id],
            manual = progress.slots[id] && progress.slots[id].state,
            items = [
                ...(state === 'active' ? [] : [{ label: '设为当前', value: 'goto' }]),
                ...Object.entries(STATE_LABELS)
                    .filter(([value]) => value !== manual)
                    .map(([value, label]) => ({ label: `标为${label}`, value: `state:${value}` })),
                ...(manual ? [{ label: '恢复自动判断', value: 'state:' }] : []),
                ...(progress.muted.includes(id) ? [{ label: '恢复提醒', value: 'unmute' }] : []),
            ],
            pick = await menuDialog({ title: stageLabel(unit.stage.key), items });
        if (pick) {
            if (pick === 'goto') return runtime.setProgress(goTo(progress, runtime.units(), id));
            if (pick === 'unmute') return runtime.setProgress({ ...progress, muted: progress.muted.filter((item) => item !== id) });
            setSlot(view, id, { state: pick.slice(6) || void 0 });
        }
    },
    async 'clock-menu'(view, target) {
        const clock = viewLive(view).clocks.find((item) => item.key === target.dataset.key);
        if (!clock) return;
        const items = clock.done
                ? [{ label: '重置', value: 'reset' }]
                : [
                      ...(clock.filled < clock.total ? [{ label: '推进一格', value: 'up' }] : []),
                      ...(clock.filled > 0 ? [{ label: '倒退一格', value: 'down' }] : []),
                      { label: '标记已发生', value: 'done' },
                      { label: '重置', value: 'reset' },
                  ],
            pick = await menuDialog({ title: `${clock.node.name} ${clock.filled}/${clock.total}`, items });
        if (!pick) return;
        const progress = view.runtime.progress(),
            patch =
                pick === 'reset'
                    ? null
                    : pick === 'done'
                      ? { filled: clock.total, done: !0 }
                      : { filled: Math.max(0, Math.min(clock.total, clock.filled + (pick === 'up' ? 1 : -1))) };
        view.runtime.setProgress(patchLive(progress, clock, patch));
    },
    async 'hook-menu'(view, target) {
        const hook = viewLive(view).hooks.find((item) => item.key === target.dataset.key);
        if (!hook) return;
        const open = hook.status === 'active' || hook.status === 'queue',
            items = [
                ...(hook.status === 'wait' ? [{ label: '标为已激活', value: 'on' }] : []),
                ...(open && hook.pooled ? [{ label: '退回待触发', value: 'off' }] : []),
                ...(open && hook.step + 1 < hook.steps.length ? [{ label: '进入下一步', value: 'next' }] : []),
                ...(open && hook.step > 0 ? [{ label: '回到上一步', value: 'prev' }] : []),
                ...(hook.status === 'expired' ? [{ label: '恢复', value: 'restore' }] : []),
                ...(open && hook.limit ? [{ label: '标为过期', value: 'expire' }] : []),
                { label: hook.status === 'done' ? '恢复未演' : '标记已演', value: hook.status === 'done' ? 'unplay' : 'played' },
            ];
        if (!items.length) return;
        const pick = await menuDialog({
            title: hook.carried ? `${hook.node.name}（来自${stageLabel(hook.unit.stage.key)}）` : hook.node.name,
            items,
        });
        if (!pick) return;
        if (pick === 'played' || pick === 'unplay') return toggleNode(view, hook.unit.id, hook.node.id, pick === 'unplay');
        const floor = Math.max(1, view.runtime.floorCount()),
            restore = hook.pooled ? { at: floor, shownAt: void 0 } : { since: floor },
            patch = {
                on: { at: floor },
                off: { at: void 0, shownAt: void 0 },
                next: { step: hook.step + 1 },
                prev: { step: hook.step - 1 },
                restore: { expired: void 0, ...restore, keepVol: hook.limit && hook.limit.volume ? viewLive(view).activeVol : void 0 },
                expire: { expired: !0 },
            }[pick];
        view.runtime.setProgress(patchLive(view.runtime.progress(), hook, patch));
    },
    'node-toggle'(view, target) {
        const { unit, node } = target.dataset,
            found = view.runtime.units().find((item) => item.id === unit);
        toggleNode(view, unit, node, !!found && offNodes(view.runtime.progress(), found).includes(node));
    },
    'thread-switch'(view, target) {
        const key = target.dataset.key;
        (view.data.updateProject(view.projectId, (project) => {
            const sw = threadSwitches(project);
            return { ...project, threads: { ...sw, [key]: !sw[key] } };
        }),
            view.runtime.refresh(),
            view.renderBody());
    },
    rewrite: (view) => startRewrite(view),
    async 'reset-stages'(view) {
        const ok = await confirmDialog({
            title: '重置阶段',
            body: '本聊天所有阶段回到初始状态：从第一段开始，清除手动设置的状态、已演节点、不再提醒、可选事件与世界动态的进度、剧情线记录。大纲、设定和人设阶段不变。',
            okLabel: '重置',
            danger: !0,
        });
        ok && view.runtime.resetStages();
    },
    preview(view) {
        let entries = view.runtime.entries().filter((entry) => entry.enabled && entry.content),
            html = entries.length
                ? POSITIONS.map((pos) => {
                      let list = entries.filter((entry) => entry.position === pos.value).sort((a, b) => a.order - b.order);
                      return list.length
                          ? list
                                .map(
                                    (entry) =>
                                        `<p class="pi-hint">${esc(positionLabel(entry))}，${esc(entry.title)}，顺序${entry.order}</p><pre class="pi-pre">${esc(entry.content)}</pre>`,
                                )
                                .join('')
                          : '';
                  }).join('')
                : '<p class="pi-hint">无启用的条目。</p>';
        return openDialog({ title: '最终注入预览', html: `${html}`, actions: [{ label: '关闭', value: !0, primary: !0 }] });
    },
};

export function onInput(view, target) {
    clueOnInput(view, target);
}

export function onChange(view, target) {
    if (clueOnChange(view, target)) return;
    const { runtime } = view;
    if (target.dataset.param) {
        const value = Math.round(Number(target.value));
        if (!Number.isFinite(value)) return;
        const { kind, param } = target.dataset;
        (view.data.updateProject(view.projectId, (project) => ({
            ...project,
            defaults: {
                ...DEFAULT_PARAMS,
                ...project.defaults,
                [kind]: {
                    ...DEFAULT_PARAMS[kind],
                    ...project.defaults[kind],
                    [param]: param === 'depth' || param === 'order' ? Math.max(0, value) : value,
                },
            },
        })),
            runtime.refresh(),
            view.renderBody());
        return;
    }
    if (target.dataset.slotField === 'enabled') {
        (setSlot(view, target.dataset.slot, { enabled: target.checked }), view.renderBody());
        return;
    }
}
