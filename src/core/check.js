import { worldSimCheckIndexLines } from './world-sim.js';

// 检测只看正文：去掉思维链、代码块、状态栏一类的标签块。
export function cleanFloorText(text, limit = 3000) {
    let out = String(text || '');
    out = out.replace(/<(think|thinking|reasoning|status|statusbar|状态栏|details)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    out = out.replace(/```[\s\S]*?```/g, '');
    out = out.replace(/<\s*剧情推进\s*\/?\s*>/g, '');
    out = out.replace(/<[^>\n]{1,80}>/g, '');
    out = out.replace(/\n{3,}/g, '\n\n').trim();
    return out.length > limit ? out.slice(-limit) : out;
}

// 检测提示里支线钩子、进度钟、玩家自开的线的说明；threads 为 null 或都为空时不加，提示与旧版一致。
function threadRules(threads) {
    if (!threads) return null;
    const clocks = Array.isArray(threads.clocks) ? threads.clocks : [];
    const keys = [];
    const rules = [];
    if (clocks.length) {
        keys.push('"clocks":[{"name":"进度钟名称","tick":推进格数,"happened":true或false}]');
        rules.push(
            `clocks 对照剧情索引里的【世界进度钟】（${clocks.map((clock) => `${clock.name} ${clock.filled}/${clock.total}`).join('、')}）：正文里有推动这件事的进展就填正数，每次最多 2 格；玩家出手阻止、使局势缓和就填负数；没有变化就省略。只有正文已经写出这件事发生时，happened 才填 true。`,
        );
    }
    if (threads.hooks) {
        keys.push('"hooks":["支线名"]');
        rules.push(
            'hooks 填【支线钩子】里标为「待触发」、出现条件已在正文中满足的支线名。支线已经在正文里演出时，把支线名填进 done；支线链只在当前这一步演出时填。',
        );
    }
    if (threads.newThread) {
        keys.push('"newThread":{"name":"线名","summary":"一句话概括"}');
        rules.push(
            '玩家在正文里主动开了一条大纲和剧情索引里都没有的线（例如接下新的委托、追查新的线索、发展新的关系）时填 newThread，没有就填 null。',
        );
        const ignored = Array.isArray(threads.ignored) ? threads.ignored.slice(-10) : [];
        if (ignored.length) rules.push(`以下线已被忽略，不要再填进 newThread：${ignored.join('、')}。`);
    }
    if (clocks.length && threads.readTo > 0) {
        rules.push('标有「已读」的楼层上次检测已经读过，clocks 只按之后的新楼层推进；没有新楼层时省略 clocks 的推进。');
    }
    return keys.length ? { keys, rules, hooks: Boolean(threads.hooks), readTo: clocks.length ? Number(threads.readTo) || 0 : 0 } : null;
}

// 检测提示里人设阶段的说明；items 为空时不加，提示与旧版逐字一致。每条只带线名、当前阶段、下一阶段与进入条件。
const PERSONA_KEY = '"personas":[{"line":"线名","to":"下一阶段名","floor":依据所在楼号,"reason":"一句话依据"}]';
const PERSONA_RULE =
    'personas 对照【人设阶段】：只填正文里已经写出、满足该线「进入条件」的线；to 只能填该线的下一阶段名，不能跳段、不能退回；floor 填依据所在的楼号，reason 写一句依据。没有满足的就填空数组。';

export function personaLines(items) {
    return items
        .map(
            (item) =>
                `- ${item.group ? `${item.group}·` : ''}${item.name}：当前「${item.from}」；下一阶段「${item.to}」，进入条件：${item.cond || '（未写，按阶段名判断）'}`,
        )
        .join('\n');
}

// 大纲推进按线（方案 五.4）：剧情线开启条件里等着确认的事。只给公开说明，不给答案；items 为空时不加，提示与旧版逐字一致。
const FACT_KEY = '"facts":[{"id":"编号","floor":写出这件事的楼号}]';
const FACT_RULE =
    'facts 对照【待确认的事】：只有正文已经明确写出这件事发生了才填，id 原样照抄，floor 填写出它的楼号。只是提到、计划、猜测、角色以为的都不算。没有就填空数组。';
export function factLines(items) {
    return items.map((item) => `- ${item.id}：${item.text}`).join('\n');
}

// 大纲模式「动态世界」常规顺风车核对：worldSim 为空时不加，保持旧版提示逐字一致。
const WORLD_SIM_KEYS = [
    '"worldClock":{"day":"日期或第几天，未提留空","time":"时刻或时段，未提留空","place":"主角当前地点，未提留空"}',
    '"worldDone":["已演出的日程/主动联系/插曲编号，如S1、C1、I1"]',
    '"worldRipples":[{"id":"R1","stage":"起线/发酵/挑明/了结/淡出","desc":"已落地的新现状","playerKnows":false,"outcome":"若已了结写一句结果"}]',
    '"worldSeeds":["这几楼主角或角色做出的、可能影响他人安排或引发旁人议论的新苗头（一句话，最多2条，没有留空数组）"]',
];
const WORLD_SIM_RULE =
    'worldClock/worldDone/worldRipples/worldSeeds 对照【平行生活·待核对】：worldDone 只填最近正文里已经明确演出或时间明显已过的日程/主动联系/插曲编号（如 S1、C1、I1；未在正文出现且时间未过的后台日程不要误勾）；worldRipples 只填正文里有明确新进展或已解决的暗流（没有变化就填空数组，不要凭空推进）；worldSeeds 只记录这几楼里真正值得后续发酵的新行为或新约会（日常寒暄不记，最多 2 条）。';

// newThread 的占位值：AI 没有新线时常写成这些。比对前去掉首尾空白与末尾标点。
const EMPTY_NAMES = /^(?:无|没有|暂无|空|none|null|nil|n\/a|na|undefined|-|—|无新线|没有新线|没有新的线)$/i;
const isEmptyName = (name) =>
    EMPTY_NAMES.test(
        String(name)
            .trim()
            .replace(/[。．.！!？?；;，,、\s]+$/, '')
            .trim(),
    );

// index 是 buildIndexText 生成的剧情索引，里面已有当前段各节点的已演/未演。threads 见 threadRules。
export function buildCheckMessages(unit, index, floors, threads = null, personas = null, facts = null, worldSim = null) {
    const extra = threadRules(threads);
    const pItems = Array.isArray(personas) ? personas : [];
    const fItems = Array.isArray(facts) ? facts : [];
    const wsLines = worldSim ? worldSimCheckIndexLines(worldSim) : [];
    const format =
        '{"done":["节点名"],"stageDone":true或false,"offTrack":true或false,"offReason":"偏离说明，没有就留空","reason":"一句话"}';
    const extraKeys = [
        ...(extra ? extra.keys : []),
        ...(pItems.length ? [PERSONA_KEY] : []),
        ...(fItems.length ? [FACT_KEY] : []),
        ...(worldSim ? WORLD_SIM_KEYS : []),
    ];
    const system = [
        '你是剧情进度核对员。根据最近的正文，对照剧情索引判断进度。',
        '只认正文里已经写出的事件，计划、预告、角色设想不算发生。',
        '若剧情走了某个节点的「偏转」分支，在 reason 里写明是哪个节点、怎么偏的。',
        '另外判断剧情是否严重偏离大纲：正文的走向已经和【当前】【下一段】冲突，照原计划写下去会接不上（例如关键人物已死、关键事件已不可能发生、地点或立场彻底改变）。普通的细节出入、走了偏转分支都不算严重偏离。',
        `只输出一个 JSON 对象，不加说明：${extraKeys.length ? `${format.slice(0, -1)}${extraKeys.map((key) => `,${key}`).join('')}}` : format}`,
        `done 只填${extra && extra.hooks ? '【当前】或【支线钩子】' : '【当前】'}里出现过的节点名，原样照抄；stageDone 表示当前段所有主线节点都已发生、剧情已进入下一段。`,
        ...(extra ? extra.rules : []),
        ...(pItems.length ? [PERSONA_RULE] : []),
        ...(fItems.length ? [FACT_RULE] : []),
        ...(worldSim ? [WORLD_SIM_RULE] : []),
    ].join('\n');
    // floor.index 是楼层下标，小于上次检测时楼数的楼上次已经读过。
    const readTo = extra ? extra.readTo : 0;
    const user = [
        `【剧情索引】\n${index}`,
        ...(pItems.length ? ['', `【人设阶段】\n${personaLines(pItems)}`] : []),
        ...(fItems.length ? ['', `【待确认的事】\n${factLines(fItems)}`] : []),
        ...(wsLines.length ? ['', wsLines.join('\n')] : []),
        '',
        '【最近正文】',
        ...floors.map((floor) => `【第 ${floor.index} 楼${readTo > 0 && floor.index < readTo ? '·已读' : ''}】\n${floor.text}`),
    ].join('\n');
    return [
        { role: 'system', content: system },
        { role: 'user', content: user },
    ];
}

// 没有活跃大纲阶段时只检测人设阶段、剧情线待确认事项与平行生活：不带剧情索引。worldSim 为空时提示与旧版逐字一致。
export function buildPersonaCheckMessages(items, floors, facts = [], worldSim = null) {
    const fItems = Array.isArray(facts) ? facts : [];
    const wsLines = worldSim ? worldSimCheckIndexLines(worldSim) : [];
    const lead = items.length
        ? '你是人设阶段核对员。根据最近的正文，判断下列人设线是否已经进入下一阶段。'
        : fItems.length
          ? '你是剧情核对员。根据最近的正文，判断下列事情是否已经在正文中发生。'
          : '你是平行生活核对员。根据最近的正文，对照【平行生活·待核对】记录当前故事时间地点、已演事项与新苗头。';
    const also = [
        ...(items.length && fItems.length ? ['同时判断【待确认的事】是否已经发生。'] : []),
        ...((items.length || fItems.length) && worldSim ? ['同时对照【平行生活·待核对】核对后台日程、主动联系、生活插曲与因果暗流。'] : []),
    ];
    const keys = [
        ...(items.length ? [PERSONA_KEY] : []),
        ...(fItems.length ? [FACT_KEY] : []),
        ...(worldSim ? WORLD_SIM_KEYS : []),
    ];
    const system = [
        lead,
        ...also,
        '只认正文里已经写出的事件，计划、预告、角色设想不算发生。',
        `只输出一个 JSON 对象，不加说明：{${keys.join(',')}}`,
        ...(items.length ? [PERSONA_RULE] : []),
        ...(fItems.length ? [FACT_RULE] : []),
        ...(worldSim ? [WORLD_SIM_RULE] : []),
    ].join('\n');
    const blocks = [
        ...(items.length ? [`【人设阶段】\n${personaLines(items)}`] : []),
        ...(fItems.length ? [`【待确认的事】\n${factLines(fItems)}`] : []),
        ...(wsLines.length ? [wsLines.join('\n')] : []),
    ];
    const user = [
        blocks.join('\n\n'),
        '',
        '【最近正文】',
        ...floors.map((floor) => `【第 ${floor.index} 楼】\n${floor.text}`),
    ].join('\n');
    return [
        { role: 'system', content: system },
        { role: 'user', content: user },
    ];
}

export function parseCheckReply(text) {
    const raw = String(text || '').replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('检测结果不是 JSON');
    let value;
    try {
        value = JSON.parse(raw.slice(start, end + 1));
    } catch {
        throw new Error('检测结果 JSON 无法解析');
    }
    const done = Array.isArray(value.done) ? value.done.map((item) => String(item).trim()).filter(Boolean) : [];
    const flag = (item) => item === true || item === 'true';
    return {
        done,
        stageDone: flag(value.stageDone),
        offTrack: flag(value.offTrack),
        offReason: String(value.offReason || '').trim(),
        reason: String(value.reason || '').trim(),
        clocks: parseClocks(value.clocks, flag),
        hooks: names(value.hooks),
        newThread: parseThread(value.newThread),
        ...(Array.isArray(value.personas) ? { personas: parsePersonaMoves(value.personas) } : {}),
        ...(Array.isArray(value.facts) ? { facts: parseFactHits(value.facts) } : {}),
        ...(value.worldClock && typeof value.worldClock === 'object' ? { worldClock: parseWorldClock(value.worldClock) } : {}),
        ...(Array.isArray(value.worldDone) ? { worldDone: names(value.worldDone) } : {}),
        ...(Array.isArray(value.worldRipples) ? { worldRipples: parseWorldRipples(value.worldRipples, flag) } : {}),
        ...(Array.isArray(value.worldSeeds) ? { worldSeeds: names(value.worldSeeds).slice(0, 4) } : {}),
    };
}

function parseWorldClock(raw) {
    return {
        day: String(raw.day ?? raw.日期 ?? '').trim().slice(0, 32),
        time: String(raw.time ?? raw.时间 ?? '').trim().slice(0, 32),
        place: String(raw.place ?? raw.地点 ?? '').trim().slice(0, 48),
    };
}

function parseWorldRipples(raw, flag) {
    return (Array.isArray(raw) ? raw : [])
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({
            id: String(item.id ?? item.编号 ?? '').trim(),
            stage: String(item.stage ?? item.阶段 ?? '').trim(),
            desc: String(item.desc ?? item.现状 ?? '').trim(),
            ...(item.playerKnows !== undefined || item.主角知情 !== undefined ? { playerKnows: flag(item.playerKnows ?? item.主角知情) } : {}),
            outcome: String(item.outcome ?? item.结果 ?? '').trim(),
        }))
        .filter((item) => item.id);
}

const CLOCK_TICK_MAX = 2;
const names = (list) => (Array.isArray(list) ? list.map((item) => String(item ?? '').trim()).filter(Boolean) : []);

// clocks 可写成数组 [{name,tick,happened}] 或映射 {名称: 格数 或 {tick,happened}}；缺字段按 0。推进夹在 -总格..+2，合并时再夹到 0..总格。
function parseClocks(raw, flag) {
    const list = Array.isArray(raw)
        ? raw
        : raw && typeof raw === 'object'
          ? Object.entries(raw).map(([name, item]) => (item && typeof item === 'object' ? { name, ...item } : { name, tick: item }))
          : [];
    return list
        .filter((item) => item && typeof item === 'object')
        .map((item) => {
            const tick = Math.round(Number(item.tick ?? item.advance ?? item.推进));
            return {
                name: String(item.name ?? item.名称 ?? '').trim(),
                tick: Number.isFinite(tick) ? Math.min(CLOCK_TICK_MAX, tick) : 0,
                happened: flag(item.happened ?? item.发生),
            };
        })
        .filter((item) => item.name);
}

// facts：[{id, floor}]，也接受直接写编号的字符串
function parseFactHits(raw) {
    return (Array.isArray(raw) ? raw : [])
        .map((item) => (typeof item === 'string' ? { id: item } : item))
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({ id: String(item.id ?? item.编号 ?? '').trim(), floor: Math.round(Number(item.floor ?? item.楼)) || 0 }))
        .filter((item) => item.id);
}

// personas 只认数组里 line 与 to 都有内容的对象。
function parsePersonaMoves(raw) {
    return (Array.isArray(raw) ? raw : [])
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({
            line: String(item.line ?? item.线 ?? '').trim(),
            to: String(item.to ?? item.到 ?? '').trim(),
            floor: Math.round(Number(item.floor ?? item.楼)) || 0,
            reason: String(item.reason ?? item.依据 ?? '').trim(),
        }))
        .filter((item) => item.line && item.to);
}

function parseThread(raw) {
    if (!raw) return null;
    const item = typeof raw === 'string' ? { name: raw } : raw;
    if (typeof item !== 'object') return null;
    const name = String(item.name ?? item.名称 ?? '')
        .trim()
        .slice(0, 40);
    return name && !isEmptyName(name)
        ? {
              name,
              summary: String(item.summary ?? item.概括 ?? '')
                  .trim()
                  .slice(0, 200),
          }
        : null;
}

export function buildClueCheckMessages(material, floors, personas = []) {
    let system = [
            '你是剧情核对员。根据最近的正文，判断下面这个场景里列出的发现是否已经在正文中实际发生。',
            '只认正文里已经写出的事件：到了地点不等于找到证据，答应提供不等于已经拿到，计划和猜测都不算。',
            `只输出一个 JSON 对象，不加说明：{"done":["已发生的发现原文"],"stageDone":true或false,"offTrack":false,"offReason":"","reason":"一句话说明依据"${personas.length ? `,${PERSONA_KEY}` : ''}}`,
            'done 只能照抄下面【可能的发现】里的条目；stageDone 表示这个场景已经结束。',
            ...(personas.length ? [PERSONA_RULE] : []),
        ].join('\n'),
        user = ['【场景】', material, ...(personas.length ? [`【人设阶段】\n${personaLines(personas)}`] : []), '', '【最近正文】', ...floors.map((floor) => `【第 ${floor.index} 楼】\n${floor.text}`)].join('\n');
    return [
        { role: 'system', content: system },
        { role: 'user', content: user },
    ];
}
