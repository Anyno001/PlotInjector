import {
    changeLines,
    filterStageData,
    flattenUnits,
    splitStageKey,
    splitVolumeKey,
    stageLabel,
    stageNodes,
    volumeLabel,
} from './outline.js';
import { INFINITE_SLOT } from './infinite.js';
import { buildInfiniteDetail, emptyInfinite } from './infinite-flow.js';
import { NO_LINKS, outlineLinks } from './align.js';
import { buildPersonaEntries } from './personas.js';
import { SETTING_SLOT, offNodes, unitStates } from './progress.js';
import { injectedSetting } from './setting.js';
import { isThreadNode, liveThreads, maskUnits, threadChangeLines, threadIndexLines, threadSwitches, threadsText } from './threads.js';
import { WORLD_SIM_SLOT, buildWorldSimInjection, worldSimChangeLines } from './world-sim.js';
import { stringifyYaml } from './yaml.js';

// 位置编号与酒馆 world_info_position 一致。
export const POSITIONS = [
    { value: 0, label: '角色定义前', short: '↑Char' },
    { value: 1, label: '角色定义后', short: '↓Char' },
    { value: 2, label: '作者注释前', short: '↑AN' },
    { value: 3, label: '作者注释后', short: '↓AN' },
    { value: 5, label: '示例消息前', short: '↑EM' },
    { value: 6, label: '示例消息后', short: '↓EM' },
    { value: 4, label: '@D 深度', short: '@D' },
];
export const ROLES = [
    { value: 0, label: '系统' },
    { value: 1, label: '用户' },
    { value: 2, label: 'AI' },
];

export const DEFAULT_PARAMS = {
    setting: { position: 0, depth: 4, role: 0, order: 80, enabled: true },
    detail: { position: 0, depth: 4, role: 0, order: 100, enabled: true },
    worldSim: { position: 4, depth: 3, role: 0, order: 105, enabled: true },
};

// v0.1.11 及以前新建项目时写进项目文件的默认值；读到原样未改的就换成现在的默认。
export const OLD_DEFAULT_PARAMS = {
    setting: { position: 1, depth: 4, role: 0, order: 80 },
    detail: { position: 4, depth: 4, role: 0, order: 100 },
};

export function positionLabel(entry) {
    const pos = POSITIONS.find((item) => item.value === Number(entry.position));
    if (!pos) return '?';
    if (pos.value !== 4) return pos.short;
    const role = ROLES.find((item) => item.value === Number(entry.role));
    return `@D${Number(entry.depth) || 0}${role && role.value ? `·${role.label}` : ''}`;
}

// 位置、深度、角色、顺序只认项目默认：每段都一样，切到下一段不用再改。单段只记是否启用。
function pickParams(base, slot) {
    const out = { ...base };
    for (const key of ['enabled']) {
        if (slot && slot[key] !== undefined && slot[key] !== null && slot[key] !== '') out[key] = slot[key];
    }
    out.position = Number(out.position);
    out.depth = Math.max(0, Number(out.depth) || 0);
    out.role = Number(out.role) || 0;
    out.order = Number(out.order) || 0;
    out.enabled = out.enabled !== false;
    return out;
}

function stagePlace(unit) {
    return `${volumeLabel(unit.volume.key)}·${stageLabel(unit.stage.key)}`;
}

function rangeOf(unit) {
    const value = unit.stage.data && unit.stage.data.时间范围;
    return value ? String(value).trim() : '';
}

// 剧情索引：插件内部用，只给进度检测模型看，不注入正文。
// 不占正文 token，所以写全：已过各段的主线节点、当前段节点完成情况、下一段的时间范围/AI指令/主线节点、其后各段名称。
const LATER_LIMIT = 6;

function nodeLine(node, mark) {
    const event = node.item && node.item.事件 ? `：${String(node.item.事件).replace(/\s+/g, ' ').slice(0, 120)}` : '';
    return `  - ${mark ? `[${mark}] ` : ''}${node.label}｜${node.name}${event}`;
}

// links：大纲对照表（core/align.js），已演标记、钟、钩子按名称与改名链对回当前节点。
// olView（大纲推进按线）：{ states, own: 当前线的阶段 id 集合, others: 其他线各一行 }。只列当前线，延续也只取当前线。
export function buildIndexText(units, states, progress, { carryOver = true, hookCap, links = NO_LINKS, olView = null } = {}) {
    const lines = [],
        all = units;
    olView && ((states = olView.states), (units = units.filter((u) => olView.own.has(u.id))));
    const done = units.filter((unit) => states[unit.id] === 'done');
    const active = units.filter((unit) => states[unit.id] === 'active');
    const next = units.filter((unit) => states[unit.id] === 'next');
    const later = units.filter((unit) => states[unit.id] === 'todo');
    if (done.length) {
        lines.push('【已过】');
        for (const unit of done) {
            const names = stageNodes(unit.stage.data)
                .filter((node) => node.kind === 'main')
                .map((node) => node.name);
            lines.push(`- ${stagePlace(unit)}${names.length ? `（${names.join('／')}）` : ''}`);
        }
    }
    for (const unit of active) {
        const off = new Set(offNodes(progress, unit, links));
        const range = rangeOf(unit);
        lines.push('【当前】', `- ${stagePlace(unit)}${range ? `｜时间范围：${range}` : ''}`);
        for (const node of stageNodes(unit.stage.data).filter((item) => item.kind !== 'world' && !isThreadNode(item)))
            lines.push(nodeLine(node, off.has(node.id) ? '已演' : '未演'));
        if (carryOver)
            for (const { node } of carriedNodes(units, states, progress, { links }))
                if (node.kind !== 'world') lines.push(nodeLine(node, '未演·延续'));
    }
    if (active.length) lines.push(...threadIndexLines(liveThreads(units, states, progress, { carryOver, hookCap, links })));
    for (const unit of next) {
        const range = rangeOf(unit);
        const instr = unit.stage.data && unit.stage.data.AI指令;
        lines.push('【下一段】', `- ${stagePlace(unit)}${range ? `｜时间范围：${range}` : ''}`);
        if (instr) lines.push(`  AI指令：${String(instr).trim()}`);
        for (const node of stageNodes(unit.stage.data).filter((item) => item.kind === 'main')) lines.push(nodeLine(node, ''));
    }
    if (later.length) {
        lines.push('【之后】');
        for (const unit of later.slice(0, LATER_LIMIT)) lines.push(`- ${stagePlace(unit)}`);
        if (later.length > LATER_LIMIT) lines.push(`- ……另有 ${later.length - LATER_LIMIT} 段`);
    }
    olView && olView.others && lines.push(olView.others);
    return lines.join('\n');
}

// 推进速度：执行页选择，决定详细条目开头那段说明。三段默认文字可在设置里改。
export const PACES = [
    { value: 'slow', label: '慢速' },
    { value: 'normal', label: '正常' },
    { value: 'fast', label: '快速' },
];
const PLAN = '以下是当前正在进行、尚未演完的剧情规划，列出的事件还没有发生，不要当作已发生的事实或前情。';
export const PACE_TEXT = {
    slow: `${PLAN}节奏放慢：以眼前正在进行的场景和人物互动为主，细写当下，每次回复最多推进一小步，不急于触发下一个节点。`,
    normal: `${PLAN}按正文进展自然推进到这些事件，不必一次写完。`,
    fast: `${PLAN}节奏加快：尽快让尚未发生的节点依次发生，次要细节一笔带过，收束本阶段并过渡到下一阶段。`,
};

export function paceText(settings, pace) {
    const key = PACE_TEXT[pace] ? pace : 'normal';
    return String((settings.paceText && settings.paceText[key]) || '').trim() || PACE_TEXT[key];
}

// 延续：已过阶段里还勾着（没演）的支线事件与世界动态，带到当前阶段继续可用。返回 [{ unit, node, off }]
// withOff：连已取消的也返回（off 为 true），供执行页显示灰色项以便勾回。
export function carriedNodes(units, states, progress, { withOff = false, links = NO_LINKS } = {}) {
    const out = [];
    for (const unit of units) {
        if (states[unit.id] !== 'done') continue;
        const off = new Set(offNodes(progress, unit, links));
        for (const node of stageNodes(unit.stage.data)) {
            if (node.kind === 'main' || isThreadNode(node)) continue;
            if (!off.has(node.id)) out.push({ unit, node, off: false });
            else if (withOff) out.push({ unit, node, off: true });
        }
    }
    return out;
}

function carriedText(carried) {
    if (!carried.length) return '';
    const lines = carried.map(({ unit, node }) => {
        const item = node.item && typeof node.item === 'object' ? node.item : {};
        const parts = [item.地点, item.事件 || item.内容, item.触发 ? `触发：${item.触发}` : '']
            .filter(Boolean)
            .map((value) => String(value).trim());
        return `- ${node.label}｜${node.name}（来自${splitStageKey(unit.stage.key).short}）${parts.length ? `：${parts.join('；')}` : ''}`;
    });
    return `\n延续自前面阶段、尚未发生的支线与世界动态（可在合适时机自然安排，不必强行发生）：\n${lines.join('\n')}`;
}

// next：下一阶段，快速时写在说明末尾，让正文知道往哪里收。threads：钩子与进度钟的注入文字，带新键的节点不再原样写进阶段 YAML。
export function buildDetailText(unit, off, settings, { pace = 'normal', next = null, carried = [], threads = '', withGuide = !0, stay = '' } = {}) {
    const tag = String(settings.tagName || '剧情参考').trim() || '剧情参考',
        data = filterStageData(unit.stage.data, [
            ...off,
            ...stageNodes(unit.stage.data)
                .filter(isThreadNode)
                .map((node) => node.id),
        ]),
        body = stringifyYaml({ [unit.stage.key]: data }).trimEnd(),
        vol = splitVolumeKey(unit.volume.key).short;
    let note = paceText(settings, pace);
    if (pace === 'fast' && next) {
        const range = rangeOf(next);
        note += `
下一阶段：${stagePlace(next)}${range ? `（${range}）` : ''}`;
    }
    let guide = withGuide ? bodyGuideText(settings) : '';
    return `<${tag} 卷="${vol}" 阶段="${unit.stage.key}">
${
    guide
        ? `${guide}

`
        : ''
}${note}
${
    stay
        ? `${stay}
`
        : ''
}${body}${carriedText(carried)}${threads}
</${tag}>`;
}

// 已演完阶段的状态变化，接在设定后面注入；live 给出时再接上已发生的世界动态后果与错过支线的后果。
// 写明是当前的背景状态，免得正文模型当成新情节反复交代。
export const CHANGES_HEAD = '已演完的剧情带来的变化（设定里对应的开局状态以这里为准；这些是当前状态，正文照此写即可，不必特意提起或复述）：';
export function changesText(units, states, live = null, progress = null) {
    const lines = units
        .filter((unit) => states[unit.id] === 'done')
        .flatMap((unit) => changeLines(unit.stage.data).map((text) => `- ${text}（${stagePlace(unit)}）`))
        .concat(threadChangeLines(live))
        .concat(worldSimChangeLines(progress));
    return lines.length ? `${CHANGES_HEAD}\n${lines.join('\n')}` : '';
}

// 执行页与注入共用：返回本轮要注入的条目（含停用的，UI 需要显示），注入时只取 enabled。
// options：人设的 recentText/globals/fame/stageStates，以及剧情承接 stayOf；也兼容开发版直接传入 stayOf 回调。
export function buildEntries(project, progress, settings, personaOpts = {}) {
    const options = typeof personaOpts === 'function' ? { stayOf: personaOpts } : (personaOpts || {});
    const base = buildOutlineEntries(project, progress, settings, options.stayOf, options.olView, options.worldSim),
        persona = project ? buildPersonaEntries(project, progress, options) : [];
    return persona.length ? [...base, ...persona] : base;
}

// 按线时延续每轮最多 5 条，按楼数轮流（方案 五.5）；按顺序不限，和以前一样
export const OL_CARRY_CAP = 5;
function olCap(list, olView) {
    if (!olView || list.length <= OL_CARRY_CAP) return list;
    let start = ((olView.turn || 0) * OL_CARRY_CAP) % list.length;
    return [...list, ...list].slice(start, start + OL_CARRY_CAP);
}
function buildOutlineEntries(project, progress, settings, stayOf = () => '', olView = null, worldSimOpts = null) {
    const defaults = { ...DEFAULT_PARAMS, ...(project && project.defaults) };
    const entries = [];
    if (!project) return entries;
    const infinite = project.mode === 'infinite',
        sw = threadSwitches(project),
        allUnits = infinite ? [] : flattenUnits(project.outline && project.outline.volumes),
        units = maskUnits(allUnits, sw),
        links = infinite ? NO_LINKS : outlineLinks(project.outline, allUnits),
        states = olView ? olView.states : unitStates(units, progress, links),
        threadOpts = { carryOver: settings.carryOver !== !1, hookCap: settings.hookCap, links },
        // 按线：活动的钩子、进度钟只取当前线；已发生的后果（changesText）仍看全书
        own = olView ? units.filter((u) => olView.own.has(u.id)) : units,
        live = infinite ? null : liveThreads(own, states, progress, threadOpts),
        done = infinite ? live : units === allUnits && !olView ? live : liveThreads(allUnits, states, progress, threadOpts),
        settingText = [injectedSetting(project.setting), changesText(units, states, done, sw.worldSimOn ? progress : null)].filter(Boolean).join(`

`);
    if (
        (settingText &&
            entries.push({
                slotId: SETTING_SLOT,
                kind: 'setting',
                title: '设定',
                content: settingText,
                ...pickParams(defaults.setting, progress.slots[SETTING_SLOT]),
            }),
        infinite)
    ) {
        const inf = progress.infinite || emptyInfinite();
        return (
            entries.push({
                slotId: INFINITE_SLOT,
                kind: 'detail',
                title: '无限流状态',
                content: buildInfiniteDetail(inf, project.infinite && project.infinite.config),
                ...pickParams(defaults.detail, progress.slots[INFINITE_SLOT]),
            }),
            entries
        );
    }
    if (units.length) {
        const next = own.find((unit) => states[unit.id] === 'next') || null,
            carried = settings.carryOver === !1 ? [] : olCap(carriedNodes(olView ? units.filter((u) => olView.own.has(u.id)) : units, states, progress, { links }), olView);
        let threads = threadsText(live);
        let guided = false;
        for (const unit of own) {
            if (states[unit.id] !== 'active') continue;
            const off = offNodes(progress, unit, links),
                params = pickParams(defaults.detail, progress.slots[unit.id]),
                own = params.enabled ? threads : '';
            (entries.push({
                slotId: unit.id,
                kind: 'detail',
                title: `${volumeLabel(unit.volume.key)}·${splitStageKey(unit.stage.key).short}`,
                unit,
                content: buildDetailText(unit, off, settings, {
                    pace: progress.pace,
                    next,
                    carried,
                    threads: own,
                    stay: stayOf(unit),
                    withGuide: !guided && params.enabled,
                }),
                ...params,
            }),
                params.enabled && ((threads = ''), (guided = true)));
        }
    }
    if (!infinite && sw.worldSimOn) {
        const wsText = buildWorldSimInjection(progress, {
            recentText: (worldSimOpts && worldSimOpts.recentText) || '',
            latestUserText: (worldSimOpts && worldSimOpts.latestUserText) || '',
            floor: (worldSimOpts && worldSimOpts.floor) || 0,
            sliceMode: settings.worldSimSlice,
        });
        if (wsText) {
            entries.push({
                slotId: WORLD_SIM_SLOT,
                kind: 'worldSim',
                title: '平行生活',
                content: wsText,
                ...pickParams(defaults.worldSim || DEFAULT_PARAMS.worldSim, progress.slots[WORLD_SIM_SLOT]),
            });
        }
    }
    return entries;
}

const VIRTUAL_BASE_UID = 990000;

// 世界书管线要求的完整字段；constant + ignoreBudget，不进定时效果、不参与关键词。
export function toWorldInfoEntry(entry, index, world) {
    return {
        uid: VIRTUAL_BASE_UID + index,
        world,
        key: [],
        keysecondary: [],
        comment: `剧情注入器·${entry.title}`,
        content: entry.content,
        constant: true,
        vectorized: false,
        selective: false,
        selectiveLogic: 0,
        addMemo: true,
        order: entry.order,
        position: entry.position,
        disable: false,
        ignoreBudget: true,
        excludeRecursion: true,
        preventRecursion: false,
        matchPersonaDescription: false,
        matchCharacterDescription: false,
        matchCharacterPersonality: false,
        matchCharacterDepthPrompt: false,
        matchScenario: false,
        matchCreatorNotes: false,
        delayUntilRecursion: 0,
        probability: 100,
        useProbability: false,
        depth: entry.depth,
        outletName: '',
        group: '',
        groupOverride: false,
        groupWeight: 100,
        scanDepth: null,
        caseSensitive: null,
        matchWholeWords: null,
        useGroupScoring: null,
        automationId: '',
        role: entry.role,
        sticky: null,
        cooldown: null,
        delay: null,
        triggers: [],
    };
}

export const BODY_GUIDE = [
    '<knowledge>',
    // 2026-12-16 重写：少用顿号（正文里会增殖），能正面说就正面说，正面说不清的照样用否定
    '每个角色只凭自己亲历和听说的事行动。设定和旁白是写给读者的，角色知道的只有实际传到自己这里的部分，别人的心思和私下的谈话也是如此。',
    '角色可以起疑，可以猜错，也可以藏着自己的心事，但判断要从他自己掌握的情况和已有经验出发，不照着答案倒推理由。角色不知道的事，不会无缘无故去暗示和试探，也不会话里有话。有人说出一个猜测时，角色按自己掌握的信息回应；即使猜测碰巧说中，旁白也不替任何人确认。',
    '</knowledge>',
    '',
    '<progression>',
    '从人物眼前正在做的事接着写，每个人带着自己的目的行动。这一步该有的反应和结果就让它发生，有了结果就让它落地，平常的事就平常地发生。',
    '对白和日常细节可以临场发挥。还没查明的事只按材料和前文已有的依据写，不另编证据或证词；材料没写到的，不等于已经查明不存在。',
    '下一步需要用户表态或选择时，写到那一步之前为止；这一轮停在人物的言行或眼前的情形上，接下来说什么做什么由用户自己决定。',
    '用户或人物的行动改变了原定情节，就沿着实际的变化继续写。原先安排的一幕可以换个时机或换种方式，也可以就此错过；被阻止的事就真的没有发生。',
    '</progression>',
].join('\n');

export function bodyGuideText(settings) {
    if (settings && settings.bodyGuide === !1) return '';
    let custom = settings && String(settings.bodyGuideText || '').trim();
    return custom || BODY_GUIDE;
}

export { pickParams };
