// 大纲模式「平行生活」核心纯逻辑：
// 1. 角色近况与后台日程（profiles + schedules）：对象与配角在后台自主活动（在忙什么、最近想干嘛、有无动机主动联系，
//    以及按角色分类、每人最多保留最新 3 条的「已过 / 进行中 / 计划中」日程）。
//    默认静默存在注入器内运转，不塞进无关正文，仅按 3 种精确条件按需浮出：
//    a) 找人/提及/同场：最新上下文命中角色名或专属别名；
//    b) 同地点偶遇：最新上下文命中某角色「进行中」日程的具体地点关键词（排除宽泛地点词，每轮最多 1 人）；
//    c) 有动机主动来讯：角色确有动机主动联系/找上门（受冷却限制且每轮最多 1 人，不强打断主线）。
// 2. 生活插曲（slices）：直接发生在主角身边的突发日常（物业上门、快递、天气变化等），按当前场景与冷却低频投放。
// 3. 因果暗流（ripples）：后台验算第三方视角下的连锁发酵，默认静默演化，仅命中相关人物/场景或手动直推时浮出。
// 4. 轻量故事时钟（clock）与楼层快照（history）：支持跨天自动触发，删楼/重 roll 自动回退。

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const int = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : fallback);

export const WORLD_SIM_SLOT = '@worldsim';

export const MAX_SCHEDULES_PER_CHAR = 3;
export const SCHEDULE_STATUSES = ['done', 'ongoing', 'pending', 'missed'];
export const SCHEDULE_STATUS_LABEL = {
    done: '已过',
    ongoing: '进行中',
    pending: '计划中',
    missed: '已取消',
};

const SCHEDULE_STATUS_ALIAS = {
    done: 'done',
    已过: 'done',
    已完成: 'done',
    完成: 'done',
    已演: 'done',
    结束: 'done',
    finished: 'done',
    ongoing: 'ongoing',
    进行中: 'ongoing',
    正在进行: 'ongoing',
    正在: 'ongoing',
    active: 'ongoing',
    in_progress: 'ongoing',
    pending: 'pending',
    计划中: 'pending',
    待办: 'pending',
    待发生: 'pending',
    未开始: 'pending',
    即将: 'pending',
    upcoming: 'pending',
    missed: 'missed',
    已取消: 'missed',
    取消: 'missed',
    错过: 'missed',
    已错过: 'missed',
    skipped: 'missed',
};

const SCHEDULE_KEEP_RANK = { ongoing: 3, pending: 2, done: 1, missed: 0 };
const SCHEDULE_DISPLAY_RANK = { done: 0, missed: 0, ongoing: 1, pending: 2 };

export const RIPPLE_STAGES = ['起线', '发酵', '挑明', '了结', '淡出'];
export const TERMINAL_RIPPLE_STAGES = new Set(['了结', '淡出']);
const RIPPLE_STAGE_RANK = { 起线: 0, 发酵: 1, 挑明: 2, 了结: 3, 淡出: 3 };

const STAGE_ALIAS = {
    萌芽: '起线', 开始: '起线', 初始: '起线', 新生: '起线',
    延展: '发酵', 酝酿: '发酵', 扩散: '发酵', 发展: '发酵', 进行中: '发酵',
    成形: '挑明', 逼近: '挑明', 爆发: '挑明', 显露: '挑明', 浮出水面: '挑明',
    收束: '了结', 结束: '了结', 完成: '了结', 解决: '了结', 落定: '了结', 已结束: '了结',
    消散: '淡出', 冷却: '淡出', 取消: '淡出', 无疾而终: '淡出',
};

export const SLICE_PROFILES = {
    quiet: { value: 'quiet', label: '安静', cooldown: 8, maxInject: 1, maxGen: 1 },
    normal: { value: 'normal', label: '适中', cooldown: 4, maxInject: 1, maxGen: 2 },
    lively: { value: 'lively', label: '热闹', cooldown: 2, maxInject: 2, maxGen: 2 },
};

export const WORLD_SIM_LLM_MODES = [
    { value: 'check', label: '跟随进度检测（推荐）' },
    { value: 'outline', label: '跟随写设定与大纲' },
    { value: 'tavern', label: '酒馆当前连接' },
];

const MAX_SCHEDULE_CHARS = 12;
const MAX_INJECT_CHARS = 3;
const MAX_READY_SLICES = 2;
const MAX_DONE_SLICES = 3;
const MAX_ACTIVE_RIPPLES = 5;
const MAX_DONE_RIPPLES = 8;
const MAX_SEEDS = 8;
const MAX_HISTORY = 12;

// 通用停用词（过滤过宽关键词，防止无关场景误触发）
const GENERIC_TAGS = new Set([
    '日常', '生活', '事情', '时间', '现在', '今天', '明天', '这里', '那里', '主角', '人物', '自己', '大家', '别人', '对方', '他们', '她们',
]);

// 过于宽泛的地点词：不能单独触发“同地点偶遇”（避免主角一在家里/公司就把一堆配角偶遇刷进正文）
const GENERIC_PLACES = new Set([
    ...GENERIC_TAGS,
    '家', '家里', '家中', '客厅', '卧室', '厨房', '卫生间', '阳台', '房间', '屋内', '宿舍', '公寓',
    '公司', '办公室', '工位', '单位', '学校', '教室', '校园', '外面', '室外', '街上', '路上', '市区', '城里', '市内', '附近', '本地', '外地', '楼下', '楼上',
]);

// 角色别名额外排除地点与宽泛关系词，避免主人公提到“公司/家/同事”就把无关配角日程注入正文
const GENERIC_CHAR_ALIASES = new Set([
    ...GENERIC_PLACES,
    '商场', '超市', '餐厅', '咖啡馆', '茶水间', '医院',
    '同事', '同学', '朋友', '熟人', '邻居', '路人', '群里', '部门',
]);

// 反狗血生活切面池：仅供后台世界验算抽签，绝不注入正文。
// 权重倾向 65% 中性日常 / 20% 温暖琐事 / 15% 轻微波澜，防止模型动不动编阴谋、绑架或彻底决裂。
const SIM_ANGLES = [
    { id: 'work-duty', tone: 'neutral', label: '临时工作或学业安排', hint: '某角色因上班、开会、外勤、值班、交稿或家务需要离开或改期，属于正常生活节奏。' },
    { id: 'home-visit', tone: 'neutral', label: '物业/快递/邻里琐事', hint: '物业检修、抄表、快递派送、邻居敲门或社区通知等主角身边的日常小打断，办完即走，不强行上升为阴谋。' },
    { id: 'weather-traffic', tone: 'neutral', label: '天气或出行小变动', hint: '骤雨、降温、堵车、地铁延误或店铺临时休息，轻微改变接下来的出行或相处方式。' },
    { id: 'routine-errand', tone: 'neutral', label: '个人私事与常规待办', hint: '看病复查、取东西、家人来电、朋友临时约饭、缴费或维修等角色自己的后台日常待办。' },
    { id: 'quiet-space', tone: 'neutral', label: '错峰与短暂独处', hint: '各自忙手头的事，出现短时间联系不上、回复变慢或各回各处的生活间隙。' },
    { id: 'warm-favor', tone: 'warm', label: '顺手照应或小惊喜', hint: '熟人顺路带东西、偶遇打招呼、收到好消息或对方默默记住的小细节。' },
    { id: 'warm-gather', tone: 'warm', label: '轻松邀约或日常聚会', hint: '同事聚餐、朋友组局或家人喊回家吃饭，提供普通社交选择。' },
    { id: 'social-chatter', tone: 'ripple', label: '旁人闲聊与小道风声', hint: '同事、同学或熟人根据自己看到的片段私下议论、传话或起好奇心（仅基于已发生言行，不凭空造谣诬陷）。' },
    { id: 'mild-friction', tone: 'ripple', label: '轻微错位或小心思', hint: '爽约余波、回复冷淡、被误解了一点小事或某人心里存着一点别扭与试探，保持克制不升级为极端冲突。' },
];

const TONE_WEIGHT = { neutral: 0.65, warm: 0.2, ripple: 0.15 };

function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function normList(value, max = 8) {
    const arr = Array.isArray(value)
        ? value
        : String(value ?? '')
              .split(/[、,，;；\n]+/)
              .map((s) => s.trim());
    const out = [];
    for (const raw of arr) {
        const item = str(raw, 24);
        if (item && !out.includes(item)) out.push(item);
        if (out.length >= max) break;
    }
    return out;
}

export function normalizeScheduleStatus(value) {
    const raw = str(value, 16).toLowerCase();
    return SCHEDULE_STATUS_ALIAS[raw] || SCHEDULE_STATUS_ALIAS[str(value, 16)] || 'pending';
}

export function normalizeRippleStage(value) {
    const raw = str(value, 16);
    if (RIPPLE_STAGES.includes(raw)) return raw;
    return STAGE_ALIAS[raw] || '起线';
}

export function sliceProfile(mode) {
    return SLICE_PROFILES[mode] || SLICE_PROFILES.normal;
}

export function emptyWorldSim() {
    return {
        clock: { day: '', time: '', place: '', floor: 0 },
        lastSimFloor: 0,
        lastSimDay: '',
        lastSliceFloor: 0,
        lastReachFloor: 0,
        lastAngles: [],
        profiles: [],
        schedules: [],
        slices: [],
        ripples: [],
        seeds: [],
        history: [],
    };
}

function normAliases(rawAliases, who, place = '') {
    return normList(rawAliases, 6).filter((a) => a !== who && a !== place && !GENERIC_CHAR_ALIASES.has(a));
}

function normProfile(raw) {
    if (!isObj(raw)) return null;
    const who = str(raw.who || raw.角色 || raw.name, 32);
    if (!who) return null;
    const busy = str(raw.busy || raw.在忙 || raw.近期在忙, 120);
    const want = str(raw.want || raw.想干嘛 || raw.近期想法 || raw.动机, 120);
    const reachNote = str(raw.reachNote || raw.来意 || raw.联系内容, 140);
    const reachOut = Boolean((raw.reachOut ?? raw.主动联系 ?? raw.找上门) && (reachNote || want));
    const aliases = normAliases(raw.aliases ?? raw.别名 ?? raw.称呼, who);
    if (!busy && !want && !reachOut && !aliases.length) return null;
    return {
        id: str(raw.id, 40) || uid('wp'),
        who,
        aliases,
        busy,
        want,
        reachOut,
        reachNote: reachOut ? reachNote || want : '',
        pin: Boolean(raw.pin),
        forceInject: Boolean(raw.forceInject),
        floor: Math.max(0, int(raw.floor)),
    };
}

function normSchedule(raw, seqFallback = 0, clockDay = '') {
    if (!isObj(raw)) return null;
    const who = str(raw.who || raw.角色, 32);
    const what = str(raw.what || raw.事件 || raw.安排, 160);
    if (!who || !what) return null;
    const place = str(raw.place || raw.地点, 40);
    const status = normalizeScheduleStatus(raw.status || raw.状态);
    const aliases = normAliases(raw.aliases ?? raw.别名 ?? raw.称呼, who, place);
    const tags = normList(raw.tags, 8);
    if (!tags.includes(who)) tags.unshift(who);
    return {
        id: str(raw.id, 40) || uid('ws'),
        who,
        aliases,
        day: resolveScheduleDay(raw.day || raw.日期, clockDay),
        when: str(raw.when || raw.时间 || raw.时段, 40),
        what,
        place,
        tags,
        status,
        pin: Boolean(raw.pin),
        forceInject: Boolean(raw.forceInject),
        floor: Math.max(0, int(raw.floor)),
        seq: Math.max(0, int(raw.seq, seqFallback)),
    };
}

function normSlice(raw) {
    if (!isObj(raw)) return null;
    const title = str(raw.title || raw.名称, 40);
    const detail = str(raw.detail || raw.内容 || raw.描述, 200);
    if (!title && !detail) return null;
    return {
        id: str(raw.id, 40) || uid('wi'),
        title: title || detail.slice(0, 16),
        when: str(raw.when || raw.时机 || raw.条件, 48),
        detail: detail || title,
        tags: normList(raw.tags || raw.场景, 8),
        status: raw.status === 'done' ? 'done' : 'ready',
        pin: Boolean(raw.pin),
        forceInject: Boolean(raw.forceInject),
        floor: Math.max(0, int(raw.floor)),
    };
}

function normRipple(raw) {
    if (!isObj(raw)) return null;
    const title = str(raw.title || raw.名称, 48);
    const desc = str(raw.desc || raw.现状, 220);
    if (!title && !desc) return null;
    const stage = normalizeRippleStage(raw.stage || raw.阶段);
    const who = normList(raw.who || raw.人物 || raw.牵扯, 8);
    const tags = normList(raw.tags || raw.关键词, 10);
    for (const w of who) if (!tags.includes(w) && tags.length < 10) tags.push(w);
    return {
        id: str(raw.id, 40) || uid('wr'),
        title: title || desc.slice(0, 20),
        cause: str(raw.cause || raw.起因, 140),
        stage,
        who,
        tags,
        desc: desc || title,
        next: TERMINAL_RIPPLE_STAGES.has(stage) ? '' : str(raw.next || raw.下一步, 180),
        playerKnows: Boolean(raw.playerKnows ?? raw.主角知情),
        outcome: str(raw.outcome || raw.结果, 180),
        pin: Boolean(raw.pin),
        forceInject: Boolean(raw.forceInject),
        floor: Math.max(0, int(raw.floor)),
    };
}

function normSeed(raw) {
    if (typeof raw === 'string') {
        const text = str(raw, 140);
        return text ? { text, floor: 0 } : null;
    }
    if (!isObj(raw)) return null;
    const text = str(raw.text || raw.内容, 140);
    return text ? { text, floor: Math.max(0, int(raw.floor)) } : null;
}

function nextScheduleSeq(list) {
    let max = 0;
    for (const item of list || []) {
        if (item && Number.isFinite(item.seq) && item.seq > max) max = item.seq;
    }
    return max + 1;
}

function dedupeProfiles(list) {
    const byWho = new Map();
    for (const item of Array.isArray(list) ? list : []) {
        if (!item || !item.who) continue;
        const prev = byWho.get(item.who);
        if (!prev) {
            byWho.set(item.who, item);
            continue;
        }
        const aliases = [...new Set([...prev.aliases, ...item.aliases])].slice(0, 6);
        byWho.set(item.who, {
            ...prev,
            ...item,
            id: prev.id,
            aliases,
            pin: prev.pin || item.pin,
            forceInject: prev.forceInject || item.forceInject,
        });
    }
    return [...byWho.values()]
        .sort(
            (a, b) =>
                Number(b.forceInject) - Number(a.forceInject) ||
                Number(b.reachOut) - Number(a.reachOut) ||
                Number(b.pin) - Number(a.pin) ||
                b.floor - a.floor,
        )
        .slice(0, MAX_SCHEDULE_CHARS);
}

// 按角色整理日程：每个角色严格只保留最新 limit（默认 3）条；组内按时间线顺序（已过 → 进行中 → 计划中）排列。
export function trimSchedulesPerChar(list, limit = MAX_SCHEDULES_PER_CHAR) {
    const cap = Math.max(1, int(limit, MAX_SCHEDULES_PER_CHAR));
    const byChar = new Map();
    const items = Array.isArray(list) ? list : [];
    for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (!item || !item.who) continue;
        const withSeq = item.seq > 0 ? item : { ...item, seq: i + 1 };
        if (!byChar.has(withSeq.who)) byChar.set(withSeq.who, []);
        byChar.get(withSeq.who).push(withSeq);
    }

    const groups = [];
    for (const [who, arr] of byChar.entries()) {
        const picked =
            arr.length <= cap
                ? arr.slice()
                : arr
                      .slice()
                      .sort(
                          (a, b) =>
                              Number(b.forceInject) - Number(a.forceInject) ||
                              Number(b.pin) - Number(a.pin) ||
                              (SCHEDULE_KEEP_RANK[b.status] ?? 1) - (SCHEDULE_KEEP_RANK[a.status] ?? 1) ||
                              b.floor - a.floor ||
                              b.seq - a.seq,
                      )
                      .slice(0, cap);
        picked.sort(
            (a, b) =>
                (SCHEDULE_DISPLAY_RANK[a.status] ?? 1) - (SCHEDULE_DISPLAY_RANK[b.status] ?? 1) ||
                a.floor - b.floor ||
                a.seq - b.seq,
        );
        const charScore = {
            force: picked.some((x) => x.forceInject) ? 1 : 0,
            pin: picked.some((x) => x.pin) ? 1 : 0,
            ongoing: picked.some((x) => x.status === 'ongoing') ? 1 : 0,
            pending: picked.some((x) => x.status === 'pending') ? 1 : 0,
            maxFloor: Math.max(...picked.map((x) => x.floor)),
            maxSeq: Math.max(...picked.map((x) => x.seq)),
        };
        groups.push({ who, items: picked, charScore });
    }

    groups.sort(
        (a, b) =>
            b.charScore.force - a.charScore.force ||
            b.charScore.ongoing - a.charScore.ongoing ||
            b.charScore.pending - a.charScore.pending ||
            b.charScore.pin - a.charScore.pin ||
            b.charScore.maxFloor - a.charScore.maxFloor ||
            b.charScore.maxSeq - a.charScore.maxSeq,
    );

    return groups.slice(0, MAX_SCHEDULE_CHARS).flatMap((g) => g.items);
}

// 按角色分类日程并合并对应角色近况（profiles）：返回 [{ who, aliases, profile, items, hasOngoing, hasActive, hasForced }]
export function groupSchedulesByChar(schedules, profiles = []) {
    const byChar = new Map();
    const ensure = (who) => {
        if (!byChar.has(who)) byChar.set(who, { who, aliases: [], profile: null, items: [] });
        return byChar.get(who);
    };
    for (const p of Array.isArray(profiles) ? profiles : []) {
        if (!p || !p.who) continue;
        const grp = ensure(p.who);
        grp.profile = p;
        for (const a of Array.isArray(p.aliases) ? p.aliases : []) {
            if (a && a !== p.who && !grp.aliases.includes(a)) grp.aliases.push(a);
        }
    }
    for (const raw of Array.isArray(schedules) ? schedules : []) {
        if (!raw || !raw.who) continue;
        const grp = ensure(raw.who);
        grp.items.push(raw);
        for (const a of Array.isArray(raw.aliases) ? raw.aliases : []) {
            if (a && a !== raw.who && !grp.aliases.includes(a)) grp.aliases.push(a);
        }
    }
    const out = [];
    for (const grp of byChar.values()) {
        grp.items.sort(
            (a, b) =>
                (SCHEDULE_DISPLAY_RANK[a.status] ?? 1) - (SCHEDULE_DISPLAY_RANK[b.status] ?? 1) ||
                a.floor - b.floor ||
                (a.seq || 0) - (b.seq || 0),
        );
        out.push({
            who: grp.who,
            aliases: grp.aliases,
            profile: grp.profile,
            items: grp.items,
            hasOngoing: grp.items.some((x) => x.status === 'ongoing'),
            hasActive: grp.items.some((x) => x.status === 'ongoing' || x.status === 'pending'),
            hasForced: grp.items.some((x) => x.forceInject) || Boolean(grp.profile && grp.profile.forceInject),
            hasReachOut: Boolean(grp.profile && grp.profile.reachOut),
            maxFloor: Math.max(grp.profile ? grp.profile.floor || 0 : 0, ...grp.items.map((x) => x.floor || 0)),
            maxSeq: Math.max(0, ...grp.items.map((x) => x.seq || 0)),
        });
    }
    out.sort(
        (a, b) =>
            Number(b.hasForced) - Number(a.hasForced) ||
            Number(b.hasReachOut) - Number(a.hasReachOut) ||
            Number(b.hasOngoing) - Number(a.hasOngoing) ||
            Number(b.hasActive) - Number(a.hasActive) ||
            b.maxFloor - a.maxFloor ||
            b.maxSeq - a.maxSeq,
    );
    return out;
}

function normSnapshotState(raw) {
    const src = isObj(raw) ? raw : {};
    const c = isObj(src.clock) ? src.clock : {};
    const rawSchedules = (Array.isArray(src.schedules) ? src.schedules : [])
        .map((item, idx) => normSchedule(item, idx + 1))
        .filter(Boolean);
    const rawProfiles = (Array.isArray(src.profiles) ? src.profiles : []).map(normProfile).filter(Boolean);
    return {
        clock: {
            day: str(c.day, 32),
            time: str(c.time, 32),
            place: str(c.place, 48),
            floor: Math.max(0, int(c.floor)),
        },
        lastSimFloor: Math.max(0, int(src.lastSimFloor)),
        lastSimDay: str(src.lastSimDay, 32),
        lastSliceFloor: Math.max(0, int(src.lastSliceFloor)),
        lastReachFloor: Math.max(0, int(src.lastReachFloor)),
        lastAngles: normList(src.lastAngles, 4),
        profiles: dedupeProfiles(rawProfiles),
        schedules: trimSchedulesPerChar(rawSchedules, MAX_SCHEDULES_PER_CHAR),
        slices: (Array.isArray(src.slices) ? src.slices : []).map(normSlice).filter(Boolean),
        ripples: (Array.isArray(src.ripples) ? src.ripples : []).map(normRipple).filter(Boolean),
        seeds: (Array.isArray(src.seeds) ? src.seeds : []).map(normSeed).filter(Boolean).slice(-MAX_SEEDS),
    };
}

export function normalizeWorldSim(raw) {
    if (!isObj(raw)) return emptyWorldSim();
    const state = normSnapshotState(raw);
    const history = (Array.isArray(raw.history) ? raw.history : [])
        .filter((h) => isObj(h) && isObj(h.state))
        .map((h) => ({ floor: Math.max(0, int(h.floor)), state: normSnapshotState(h.state) }))
        .slice(-MAX_HISTORY);
    return { ...state, history };
}

export function worldSimState(progress) {
    return progress && isObj(progress.worldSim) ? normalizeWorldSim(progress.worldSim) : emptyWorldSim();
}

function stripHistory(sim) {
    const { history: _drop, ...rest } = sim;
    return rest;
}

export function withWorldSim(progress, nextState, { floor = 0, recordHistory = false } = {}) {
    const prev = worldSimState(progress);
    const cleanNext = normSnapshotState(nextState);
    let history = prev.history.slice();
    if (recordHistory) {
        const snapFloor = Math.max(0, int(floor));
        const entry = { floor: snapFloor, state: stripHistory(prev) };
        if (history.length && history[history.length - 1].floor === snapFloor) history[history.length - 1] = entry;
        else history.push(entry);
        if (history.length > MAX_HISTORY) history = history.slice(-MAX_HISTORY);
    }
    return { ...progress, worldSim: { ...cleanNext, history } };
}

// 删楼 / 重 roll 回退：楼数变小时回退到 <= floors 的最新快照，并清理高于当前楼数的条目。
export function rollbackWorldSim(progress, floors) {
    if (!progress || !isObj(progress.worldSim)) return progress;
    const sim = normalizeWorldSim(progress.worldSim);
    const top = Math.max(0, int(floors));
    const over =
        sim.clock.floor > top ||
        sim.lastSimFloor > top ||
        sim.lastSliceFloor > top ||
        sim.lastReachFloor > top ||
        sim.profiles.some((x) => x.floor > top) ||
        sim.schedules.some((x) => x.floor > top) ||
        sim.slices.some((x) => x.floor > top) ||
        sim.ripples.some((x) => x.floor > top) ||
        sim.seeds.some((x) => x.floor > top) ||
        sim.history.some((h) => h.floor > top);
    if (!over) return progress;

    // 找一个 floor <= top 且记录前状态未超过 top 的最新快照
    const validHistory = sim.history.filter((h) => h.floor <= top);
    const futureSnap = sim.history.find((h) => h.floor > top);
    let base = futureSnap ? futureSnap.state : stripHistory(sim);
    if (base.lastSimFloor > top || base.clock.floor > top) {
        const fallback = [...validHistory].reverse().find((h) => h.state.lastSimFloor <= top && h.state.clock.floor <= top);
        if (fallback) base = fallback.state;
    }
    const clamped = {
        ...base,
        clock: {
            ...base.clock,
            floor: Math.min(base.clock.floor, top),
        },
        lastSimFloor: Math.min(base.lastSimFloor, top),
        lastSliceFloor: Math.min(base.lastSliceFloor, top),
        lastReachFloor: Math.min(base.lastReachFloor, top),
        profiles: dedupeProfiles(base.profiles.filter((x) => x.pin || x.floor <= top)),
        schedules: trimSchedulesPerChar(base.schedules.filter((x) => x.pin || x.floor <= top)),
        slices: base.slices.filter((x) => x.pin || x.floor <= top),
        ripples: base.ripples.filter((x) => x.pin || x.floor <= top),
        seeds: base.seeds.filter((x) => x.floor <= top),
        history: validHistory,
    };
    return { ...progress, worldSim: clamped };
}

// ---------- 故事时钟与跨天判断 ----------

const THINK_BLOCK_RE = /<(think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/\1>/gi;
const UNCLOSED_THINK_RE = /<(think|thinking|reasoning)\b[^>]*>[\s\S]*$/i;

function stripThinkBlocks(text) {
    return String(text || '').replace(THINK_BLOCK_RE, '').replace(UNCLOSED_THINK_RE, '');
}

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function cnSmallInt(s) {
    const t = String(s || '').trim();
    if (/^\d+$/.test(t)) return Number(t);
    if (t === '十') return 10;
    let m = /^([一二两三四五六七八九])百(?:零([一二三四五六七八九])|([一二三四五六七八九])十([一二三四五六七八九])?)?$/.exec(t);
    if (m) {
        return CN_DIGIT[m[1]] * 100 + (m[2] ? CN_DIGIT[m[2]] : m[3] ? CN_DIGIT[m[3]] * 10 + (m[4] ? CN_DIGIT[m[4]] : 0) : 0);
    }
    m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(t);
    if (m) return (m[1] ? CN_DIGIT[m[1]] : 1) * 10 + (m[2] ? CN_DIGIT[m[2]] : 0);
    if (t.length === 1 && CN_DIGIT[t] != null) return CN_DIGIT[t];
    return null;
}

function parseDayInfo(day) {
    const s = str(day, 40).replace(/\s+/g, '');
    if (!s) return null;
    if (/^(?:今天|今日|当天|当日|同日|现在|目前|此刻)$/.test(s)) {
        return { kind: 'rel', key: '今天', relative: true, offset: 0 };
    }
    if (/^(?:明天|明日|次日)$/.test(s)) {
        return { kind: 'rel', key: '明天', relative: true, offset: 1 };
    }
    if (s === '后天') {
        return { kind: 'rel', key: '后天', relative: true, offset: 2 };
    }
    if (/^(?:昨天|昨日|前一天)$/.test(s)) {
        return { kind: 'rel', key: '昨天', relative: true, offset: -1 };
    }
    let m = /^(?:\d{2,4}[-/年])?0?(\d{1,2})[-/月]0?(\d{1,2})日?/.exec(s);
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= 12 && Number(m[2]) >= 1 && Number(m[2]) <= 31) {
        return { kind: 'md', key: `${Number(m[1])}月${Number(m[2])}日`, relative: false };
    }
    m = /^第([0-9一二两三四五六七八九十百]+)[天日]/.exec(s);
    if (m) {
        const n = cnSmallInt(m[1]);
        if (n != null) return { kind: 'nth', key: `第${n}天`, num: n, relative: false };
    }
    m = /^(?:周|星期|礼拜)([一二三四五六日天])/.exec(s);
    if (m) return { kind: 'week', key: `周${m[1] === '天' ? '日' : m[1]}`, relative: false };
    return { kind: 'other', key: s, relative: false };
}

// 合并时钟日期：忽略“今天/当天”这类相对词对已有具体日期的覆盖；正文仅检出星期几时也不覆盖已有的具体月日或第几天。
function resolveClockDay(prevDay, modelDay = '', textDay = '') {
    const prev = str(prevDay, 32);
    const prevInfo = parseDayInfo(prev);
    const applyOne = (candRaw, fromText = false) => {
        const cand = str(candRaw, 32);
        if (!cand) return '';
        const info = parseDayInfo(cand);
        if (!info) return '';
        if (info.relative) {
            if (info.offset > 0 && prevInfo && prevInfo.kind === 'nth' && Number.isFinite(prevInfo.num)) {
                return `第${prevInfo.num + info.offset}天`;
            }
            return prevInfo && !prevInfo.relative ? prev : '';
        }
        if (prevInfo && (prevInfo.kind === 'md' || prevInfo.kind === 'nth') && info.kind === 'week') {
            return prev;
        }
        if (fromText && prevInfo && !prevInfo.relative && prevInfo.kind !== info.kind && info.kind === 'other') {
            return prev;
        }
        return cand;
    };
    return applyOne(modelDay, false) || applyOne(textDay, true) || prev;
}

// 日程日期：已知当前具体日期时，把缺省或“今天/当天”落为具体日期，避免跨天后仍挂着“今天”。
function resolveScheduleDay(rawDay, clockDay = '') {
    const raw = str(rawDay, 24);
    const cInfo = parseDayInfo(clockDay);
    const concrete = cInfo && !cInfo.relative ? str(clockDay, 24) : '';
    const compact = raw.replace(/\s+/g, '');
    if (!compact || /^(?:今天|今日|当天|当日|同日)$/.test(compact)) {
        return concrete || '今天';
    }
    if (/^(?:明天|明日|次日)$/.test(compact) && cInfo && cInfo.kind === 'nth' && Number.isFinite(cInfo.num)) {
        return `第${cInfo.num + 1}天`;
    }
    return raw;
}

export function normalizeDayKey(day) {
    const info = parseDayInfo(day);
    return info ? info.key : str(day, 40).replace(/\s+/g, '');
}

export function didDayAdvance(prevDay, nextDay) {
    const a = parseDayInfo(prevDay);
    const b = parseDayInfo(nextDay);
    if (!a || !b || a.relative || b.relative) return false;
    if (a.kind !== b.kind) return false;
    if (a.kind === 'nth' && Number.isFinite(a.num) && Number.isFinite(b.num)) return b.num > a.num;
    return a.key !== b.key;
}

// 从正文中提取显式日期/时间/地点标记（先剥除思考过程，兼容常见状态栏、注释时间戳、行首标记；跳过省略号模板）
export function extractClockFromText(text) {
    const raw = stripThinkBlocks(text).trim();
    if (!raw) return { day: '', time: '', place: '' };
    const head = raw.length <= 2400 ? raw : `${raw.slice(0, 1200)}\n${raw.slice(-1200)}`;
    let day = '';
    let time = '';
    let place = '';

    const md = /(?:(?:20\d{2}|19\d{2})[-/年]\s*)?(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*日?/.exec(head);
    if (md && Number(md[1]) >= 1 && Number(md[1]) <= 12 && Number(md[2]) >= 1 && Number(md[2]) <= 31) {
        day = `${Number(md[1])}月${Number(md[2])}日`;
    }
    if (!day) {
        const dn = /第\s*([0-9一二两三四五六七八九十百]{1,4})\s*[天日]/.exec(head);
        if (dn) day = normalizeDayKey(dn[0]);
    }
    if (!day) {
        const wd = /(?:周|星期|礼拜)([一二三四五六日天])/.exec(head);
        if (wd) day = `周${wd[1] === '天' ? '日' : wd[1]}`;
    }

    const hm = /(?:^|[\s|｜,，：:(（])((?:凌晨|早上|上午|中午|下午|傍晚|晚上|深夜)?\s*(?:[01]?\d|2[0-3])\s*[:：]\s*[0-5]\d)(?=$|[\s|｜,，。)）\n])/.exec(head);
    if (hm) {
        time = hm[1].replace(/\s+/g, '').replace('：', ':');
    } else {
        const period = /(?:时间|时段)\s*[:：=]\s*([^\n|｜,，;；]{1,16})/.exec(head);
        if (period && !/^[.…xX]+$/.test(period[1].trim())) time = str(period[1], 24);
    }

    const loc = /(?:当前地点|地点|位置|场景)\s*[:：=]\s*([^\n|｜,，;；<>]{1,24})/.exec(head);
    if (loc && !/^[.…xX]+$/.test(loc[1].trim())) place = str(loc[1], 32);

    return { day, time, place };
}

export function shouldRunWorldSim(sim, { floor = 0, day = '', every = 10, hasChat = true } = {}) {
    if (!hasChat) return { run: false, reason: '' };
    const f = Math.max(0, int(floor));
    const step = Math.max(2, Math.min(50, int(every, 10)));
    if (sim.lastSimFloor === 0 && f >= 2) return { run: true, reason: '首次世界验算' };
    if (didDayAdvance(sim.lastSimDay, day || sim.clock.day)) return { run: true, reason: `故事进入新的一天（${day || sim.clock.day}）` };
    if (f - sim.lastSimFloor >= step) return { run: true, reason: `距上次世界验算已过 ${f - sim.lastSimFloor} 楼` };
    return { run: false, reason: '' };
}

// ---------- 1) 常规 2-4 楼扫描搭顺风车（+0 次额外调用，纯事后记账） ----------

export function checkWorldSimPayload(progress) {
    const sim = worldSimState(progress);
    const schedules = sim.schedules
        .filter((s) => s.status === 'pending' || s.status === 'ongoing')
        .map((s, i) => ({ code: `S${i + 1}`, item: s }));
    const slices = sim.slices.filter((s) => s.status === 'ready').map((s, i) => ({ code: `I${i + 1}`, item: s }));
    const reachOuts = sim.profiles.filter((p) => p.reachOut).map((p, i) => ({ code: `C${i + 1}`, item: p }));
    const ripples = sim.ripples.filter((r) => !TERMINAL_RIPPLE_STAGES.has(r.stage)).map((r, i) => ({ code: `R${i + 1}`, item: r }));
    return { clock: sim.clock, schedules, slices, reachOuts, ripples };
}

export function worldSimCheckIndexLines(payload) {
    if (!payload) return [];
    const lines = ['【平行生活·待核对】'];
    const c = payload.clock || {};
    if (c.day || c.time || c.place) {
        lines.push(`  当前记录：${[c.day, c.time, c.place].filter(Boolean).join(' · ')}`);
    }
    if (payload.schedules.length) {
        lines.push('  角色后台日程（仅正文已明确写出发生或时间明显已过的才勾）：');
        for (const { code, item } of payload.schedules) {
            const st = SCHEDULE_STATUS_LABEL[item.status] || item.status;
            lines.push(`  - [${code}] ${item.who}（${st}）｜${[item.day, item.when].filter(Boolean).join(' ')}：${item.what}`);
        }
    }
    if (payload.reachOuts && payload.reachOuts.length) {
        lines.push('  待响应的主动联系（若正文里该角色已联系上/找上门，勾选编号）：');
        for (const { code, item } of payload.reachOuts) {
            lines.push(`  - [${code}] ${item.who}：${item.reachNote || item.want}`);
        }
    }
    if (payload.slices.length) {
        lines.push('  待触发生活插曲：');
        for (const { code, item } of payload.slices) {
            lines.push(`  - [${code}] ${item.title}${item.when ? `（${item.when}）` : ''}：${item.detail}`);
        }
    }
    if (payload.ripples.length) {
        lines.push('  进行中因果暗流：');
        for (const { code, item } of payload.ripples) {
            lines.push(`  - [${code}] ${item.title}（${item.stage}｜${item.playerKnows ? '主角知情' : '主角不知情'}）：${item.desc}`);
        }
    }
    if (!payload.schedules.length && !(payload.reachOuts && payload.reachOuts.length) && !payload.slices.length && !payload.ripples.length) {
        lines.push('  （暂无待核对条目，仅记录当前故事时间/地点与新苗头）');
    }
    return lines;
}

export function applyWorldSimCheck(progress, payload, result, { floor = 0, textClock = null } = {}) {
    if (!payload || !result) return { progress, events: [], dayChanged: false };
    const sim = worldSimState(progress);
    const f = Math.max(0, int(floor));
    const events = [];
    let changed = false;

    const prevDay = sim.clock.day;
    const rc = isObj(result.worldClock) ? result.worldClock : {};
    const tc = isObj(textClock) ? textClock : {};
    const nextClock = {
        day: resolveClockDay(sim.clock.day, rc.day, tc.day),
        time: str(rc.time, 32) || str(tc.time, 32) || sim.clock.time,
        place: str(rc.place, 48) || str(tc.place, 48) || sim.clock.place,
        floor: f || sim.clock.floor,
    };
    if (nextClock.day !== sim.clock.day || nextClock.time !== sim.clock.time || nextClock.place !== sim.clock.place) {
        changed = true;
    }
    const dayChanged = didDayAdvance(prevDay, nextClock.day) || didDayAdvance(sim.lastSimDay, nextClock.day);

    // 勾选已演出/已过的日程、插曲与主动联系
    const doneCodes = new Set((Array.isArray(result.worldDone) ? result.worldDone : []).map((x) => str(x, 16).toUpperCase()));
    const schedIdByCode = new Map(payload.schedules.map((x) => [x.code, x.item.id]));
    const sliceIdByCode = new Map(payload.slices.map((x) => [x.code, x.item.id]));
    const reachIdByCode = new Map((payload.reachOuts || []).map((x) => [x.code, x.item.id]));
    const doneSchedIds = new Set();
    const doneSliceIds = new Set();
    const doneReachIds = new Set();
    for (const code of doneCodes) {
        if (schedIdByCode.has(code)) doneSchedIds.add(schedIdByCode.get(code));
        if (sliceIdByCode.has(code)) doneSliceIds.add(sliceIdByCode.get(code));
        if (reachIdByCode.has(code)) doneReachIds.add(reachIdByCode.get(code));
    }

    let seq = nextScheduleSeq(sim.schedules);
    const schedules = sim.schedules.map((s) => {
        if ((s.status === 'pending' || s.status === 'ongoing') && doneSchedIds.has(s.id)) {
            changed = true;
            events.push(`角色日程「${s.who}·${s.what.slice(0, 14)}」已过`);
            return { ...s, status: 'done', forceInject: false, floor: f || s.floor, seq: seq++ };
        }
        return s;
    });

    let lastReachFloor = sim.lastReachFloor;
    const profiles = sim.profiles.map((p) => {
        if (p.reachOut && doneReachIds.has(p.id)) {
            changed = true;
            lastReachFloor = Math.max(lastReachFloor, f);
            events.push(`主动联系「${p.who}」已触达`);
            return { ...p, reachOut: false, reachNote: '', forceInject: false, floor: f || p.floor };
        }
        return p;
    });

    let lastSliceFloor = sim.lastSliceFloor;
    const slices = sim.slices.map((s) => {
        if (s.status === 'ready' && doneSliceIds.has(s.id)) {
            changed = true;
            lastSliceFloor = Math.max(lastSliceFloor, f);
            events.push(`生活插曲「${s.title}」已演出`);
            return { ...s, status: 'done', forceInject: false, floor: f || s.floor };
        }
        return s;
    });

    // 顺手更新有明确正文依据的因果暗流
    const rippleIdByCode = new Map(payload.ripples.map((x) => [x.code, x.item.id]));
    const ripplePatchById = new Map();
    for (const item of Array.isArray(result.worldRipples) ? result.worldRipples : []) {
        if (!isObj(item)) continue;
        const id = rippleIdByCode.get(str(item.id, 16).toUpperCase());
        if (id) ripplePatchById.set(id, item);
    }
    const ripples = sim.ripples.map((r) => {
        const patch = ripplePatchById.get(r.id);
        if (!patch) return r;
        const stage = patch.stage ? normalizeRippleStage(patch.stage) : r.stage;
        const finalStage = r.pin && stage === '淡出' ? r.stage : stage;
        const desc = str(patch.desc, 220) || r.desc;
        const playerKnows = typeof patch.playerKnows === 'boolean' ? patch.playerKnows : r.playerKnows;
        const outcome = finalStage === '了结' ? str(patch.outcome, 180) || desc : r.outcome;
        if (finalStage === r.stage && desc === r.desc && playerKnows === r.playerKnows && outcome === r.outcome) return r;
        changed = true;
        events.push(`因果暗流「${r.title}」→ ${finalStage}`);
        return {
            ...r,
            stage: finalStage,
            desc,
            next: TERMINAL_RIPPLE_STAGES.has(finalStage) ? '' : r.next,
            playerKnows,
            outcome,
            forceInject: TERMINAL_RIPPLE_STAGES.has(finalStage) ? false : r.forceInject,
            floor: f || r.floor,
        };
    });

    // 收集常规扫描顺手记下的新苗头
    const seeds = sim.seeds.slice();
    for (const raw of Array.isArray(result.worldSeeds) ? result.worldSeeds : []) {
        const text = str(raw, 140);
        if (!text || seeds.some((s) => s.text === text)) continue;
        seeds.push({ text, floor: f });
        changed = true;
    }

    if (!changed) return { progress, events, dayChanged };
    const next = withWorldSim(
        progress,
        {
            ...sim,
            clock: nextClock,
            lastSliceFloor,
            lastReachFloor,
            profiles,
            schedules: trimSchedulesPerChar(schedules),
            slices,
            ripples,
            seeds: seeds.slice(-MAX_SEEDS),
        },
        { floor: f, recordHistory: true },
    );
    return { progress: next, events, dayChanged };
}

// ---------- 2) 低频世界验算（独立调用：约每 10 楼或跨天） ----------

export function pickSimAngles(lastAngles = [], random = Math.random) {
    const avoid = new Set(Array.isArray(lastAngles) ? lastAngles : []);
    const pool = SIM_ANGLES.filter((a) => !avoid.has(a.id));
    const source = pool.length >= 2 ? pool : SIM_ANGLES.slice();
    const picked = [];
    const avail = source.slice();
    for (let k = 0; k < 2 && avail.length; k += 1) {
        const candidates = picked.some((p) => p.tone === 'ripple') ? avail.filter((a) => a.tone !== 'ripple') : avail;
        const list = candidates.length ? candidates : avail;
        const total = list.reduce((sum, item) => sum + (TONE_WEIGHT[item.tone] || 0.2), 0);
        let r = random() * total;
        let hit = list[list.length - 1];
        for (const item of list) {
            r -= TONE_WEIGHT[item.tone] || 0.2;
            if (r <= 0) {
                hit = item;
                break;
            }
        }
        picked.push(hit);
        const idx = avail.indexOf(hit);
        if (idx >= 0) avail.splice(idx, 1);
    }
    return picked;
}

export function buildWorldSimMessages({
    setting = '',
    personaSummary = '',
    stageSummary = '',
    sim,
    floors = [],
    settings = {},
    angles = [],
    nowClock = null,
} = {}) {
    const s = normalizeWorldSim(sim);
    const prof = sliceProfile(settings.worldSimSlice);
    const clock = nowClock || s.clock;
    const charGroups = groupSchedulesByChar(s.schedules, s.profiles);
    const readySlices = s.slices.filter((x) => x.status === 'ready');
    const activeRipples = s.ripples.filter((x) => !TERMINAL_RIPPLE_STAGES.has(x.stage));

    const system = [
        '你是故事的「后台平行生活验算员」。你的职责是在后台维护主角之外各角色的真实近况、动机、日程轨迹与旁观者动态——这些数据平时静默存在注入器里运转，不会打扰无关正文，只在主角找人、撞到同一具体地点或对方确有动机主动联系时才按需浮出。',
        '',
        '【核心原则】',
        '1. 角色近况与动机（profiles）：',
        '   - 为活跃的对象与重要配角各维护一条近况：最近在忙什么（busy）、最近想干嘛/心里惦记什么（want）、专属别名（aliases，如小名/林哥，严禁填地点词或“同事/朋友”等泛称）。',
        '   - 只有当某角色基于近期正文、约定或暗流**确有明确动机**主动联系主角或找上门（如还东西、赴约、有事求助、暗流到挑明想当面说清）时，才把 reachOut 设为 true 并写一句轻量来意（reachNote）；平时绝大多数角色 reachOut 应为 false，且同轮最多 1 位角色 reachOut 为 true。',
        '   - 若提供了【当前人物关系与人设阶段】，角色的想法（want）、日程（schedules）与是否主动联系（reachOut）必须符合其当前阶段的亲疏态度与边界（例如处于防备、冷淡或刻意保持距离的阶段时，不要安排过于熟稔或主动热情邀约的来讯）。',
        '2. 角色在后台自主活动（schedules）：',
        '   - 配角不会因为正文没写到就静止不动。对照【当前故事时间与地点】，把时间已过的旧日程更新为 done（已过），把此刻正在做的标为 ongoing（进行中，写清人在哪、在干嘛、方不方便联系），并安排接下来的 pending（计划中）。',
        `   - 按角色独立维护轨迹：每个活跃角色最多保留最新 ${MAX_SCHEDULES_PER_CHAR} 条（推荐覆盖「刚做完的 done → 此刻 ongoing → 接下来 pending」）。`,
        '   - 已知具体日期时，day 直接填具体日期（如“3月12日”或“第2天”），仅未知具体日期时填“今天/明天”；place 尽量写简短具体的地点关键词（2–8字，如“旧书店”“万象城”“茶水间”“图书馆”），方便主角恰好前往同一具体地点时触发轻度偶遇。',
        '3. 生活插曲只写主角身边（slices）：',
        '   - slices 只安排直接发生在主角身边的小插曲（物业上门、快递、天气、邻里琐事等），办完即走；配角在别处发生的事放进该角色的 schedules。',
        '4. 去主角中心化的因果暗流（ripples）：',
        '   - ripples 站在第三方视角验算主角已做言行的连锁发酵，平时在后台慢慢演进；tags 填直接牵涉的具体人名或明确场景词。',
        '5. 严格防幻觉与反狗血：',
        '   - 只能基于已有设定、人物和近期正文推演，不得凭空造反派阴谋、绑架、车祸、出轨实锤或极端灾难。',
        '   - 旧暗流里的「下一步(next)」只是之前的推演，绝不是既成事实；没有新依据时原地保持现状，不要硬推爆发。',
        '   - 绝不替主角做决定，不要抢跑主线大纲里的未来大事件；标有 [锁定] 的条目不可删除或标为「淡出」。',
        '',
        '【只输出一个 JSON 对象，不加任何解释或多余文字】',
        '{',
        '  "clock": {"day":"当前具体日期或第几天","time":"当前时刻或时段","place":"主角当前地点"},',
        '  "profiles": [',
        '    {"id":"已有id或留空新建","who":"角色名","aliases":["专属别名或小名"],"busy":"最近在忙什么（一句话）","want":"最近想干嘛/心里惦记什么（一句话）","reachOut":false,"reachNote":"仅reachOut为true时写怎么联系/来意（如发消息或顺路来找），否则留空"}',
        '  ],',
        '  "schedules": [',
        '    {"id":"已有id或留空新建","who":"角色名","aliases":["专属别名（可选）"],"day":"具体日期（如3月12日/第2天；未知时填今天/明天）","when":"时段或钟点","what":"具体在做什么（一句话）","place":"简短具体地点名（可选）","status":"done或ongoing或pending或missed"}',
        '  ],',
        '  "slices": [',
        '    {"id":"已有id或留空新建","title":"简短标题","when":"触发时机（如白天/在家时）","detail":"发生在主角身边的事（1-2句生活化描写，办完即走）","tags":["主角所在地点或场景词"],"status":"ready或done"}',
        '  ],',
        '  "ripples": [',
        '    {"id":"已有id或留空新建","title":"暗流名称（不超过16字）","cause":"起因（基于正文事实）","stage":"起线/发酵/挑明/了结/淡出","who":["涉及人物或群体"],"tags":["命中正文的专属人名或具体场景词"],"desc":"此刻已经落地的真实状态（不含未发生猜测）","next":"若不管，下一步可能怎么演（了结/淡出时留空）","playerKnows":false,"outcome":"仅在stage为「了结」时写一句落地后果，其余留空"}',
        '  ]',
        '}',
        `数量控制：profiles 覆盖当前活跃的 2–6 位角色（reachOut=true 最多 1 位）；schedules 按角色分别维护，每人保持 2–${MAX_SCHEDULES_PER_CHAR} 条（最多 ${MAX_SCHEDULES_PER_CHAR} 条/人）；待触发 slices 保持 1–${prof.maxGen} 条（最多 ${MAX_READY_SLICES} 条）；进行中 ripples 按实际依据增减（最多 ${MAX_ACTIVE_RIPPLES} 条，新起线不能直接是「了结/淡出」）。`,
    ].join('\n');

    const parts = [];
    if (setting) parts.push(`【世界与人物设定（节选）】\n${setting.slice(0, 3200)}`);
    if (personaSummary) parts.push(`【当前人物关系与人设阶段（安排想法、日程与主动联系时须贴合当前阶段态度）】\n${personaSummary}`);
    if (stageSummary) parts.push(`【当前大纲背景（只作边界参考，勿抢跑主线）】\n${stageSummary}`);
    if (clock && (clock.day || clock.time || clock.place)) {
        parts.push(`【当前故事时间与地点】${[clock.day, clock.time, clock.place].filter(Boolean).join(' · ')}`);
    }
    if (angles.length) {
        parts.push(`【本轮生活取材参考方向（仅作灵感角度，贴合当前世界观才用，切勿生搬硬套）】\n${angles.map((a) => `- ${a.label}：${a.hint}`).join('\n')}`);
    }

    const curLines = [];
    if (charGroups.length) {
        curLines.push(`◆ 现有角色近况与后台日程（按角色分类，每人最多保留最新 ${MAX_SCHEDULES_PER_CHAR} 条）：`);
        for (const grp of charGroups) {
            const aliasText = grp.aliases.length ? `（别名：${grp.aliases.join('、')}）` : '';
            const p = grp.profile;
            curLines.push(`  ● ${grp.who}${aliasText}${p ? ` [profileId=${p.id}${p.pin ? ' 锁定' : ''}]` : ''}`);
            if (p && (p.busy || p.want || p.reachOut)) {
                const bits = [];
                if (p.busy) bits.push(`在忙：${p.busy}`);
                if (p.want) bits.push(`想干嘛：${p.want}`);
                if (p.reachOut) bits.push(`拟主动联系：${p.reachNote || p.want}`);
                curLines.push(`    近况：${bits.join('｜')}`);
            }
            for (const item of grp.items) {
                const st = SCHEDULE_STATUS_LABEL[item.status] || item.status;
                const when = [item.day, item.when].filter(Boolean).join(' ');
                curLines.push(
                    `    - id=${item.id}${item.pin ? ' [锁定]' : ''}｜[${st}] ${when}｜${item.what}${item.place ? `（${item.place}）` : ''}`,
                );
            }
        }
    }
    if (readySlices.length) {
        curLines.push('◆ 现有待触发生活插曲（主角身边）：');
        for (const item of readySlices) {
            curLines.push(`  - id=${item.id}${item.pin ? ' [锁定]' : ''}｜${item.title}（${item.when || '不限'}）｜${item.detail}`);
        }
    }
    if (activeRipples.length) {
        curLines.push('◆ 现有因果暗流（后台发酵中）：');
        for (const item of activeRipples) {
            curLines.push(
                `  - id=${item.id}${item.pin ? ' [锁定]' : ''}｜${item.title}（${item.stage}｜${item.playerKnows ? '主角知情' : '主角尚不知情'}）\n    现状：${item.desc}${item.next ? `\n    原推演下一步：${item.next}` : ''}`,
            );
        }
    }
    if (s.seeds.length) {
        curLines.push('◆ 近期正文捕捉到的苗头（可按需孵化为暗流、角色近况或日程，无必要可忽略）：');
        for (const seed of s.seeds) curLines.push(`  - 第${seed.floor}楼：${seed.text}`);
    }
    parts.push(`【当前平行生活后台池】\n${curLines.length ? curLines.join('\n') : '（首次验算，池子为空）'}`);

    if (floors.length) {
        parts.push(`【最近正文】\n${floors.map((f) => `【第 ${f.index} 楼】\n${f.text}`).join('\n')}`);
    }

    return [
        { role: 'system', content: system },
        { role: 'user', content: parts.join('\n\n') },
    ];
}

export function parseWorldSimReply(text) {
    let raw = String(text || '')
        .replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .trim();
    const fenced = /```(?:json)?\s*\n([\s\S]*?)```/i.exec(raw);
    if (fenced) raw = fenced[1].trim();
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('世界验算结果不是 JSON');
    let obj;
    try {
        obj = JSON.parse(raw.slice(start, end + 1));
    } catch {
        throw new Error('世界验算 JSON 无法解析');
    }
    if (!isObj(obj)) throw new Error('世界验算结果格式无效');
    return {
        clock: isObj(obj.clock) ? obj.clock : null,
        profiles: Array.isArray(obj.profiles) ? obj.profiles : [],
        schedules: Array.isArray(obj.schedules) ? obj.schedules : [],
        slices: Array.isArray(obj.slices) ? obj.slices : [],
        ripples: Array.isArray(obj.ripples) ? obj.ripples : [],
    };
}

function mergeProfiles(prevList, incomingList, { floor, baseFloor = floor }) {
    const prevById = new Map(prevList.map((item) => [item.id, item]));
    const prevByWho = new Map(prevList.map((item) => [item.who, item]));
    const seenWho = new Set();
    const kept = [];
    let reachCount = 0;

    for (const raw of incomingList) {
        if (!isObj(raw)) continue;
        const who = str(raw.who || raw.角色 || raw.name, 32);
        const prev = (raw.id ? prevById.get(str(raw.id, 40)) : null) || (who ? prevByWho.get(who) : null);
        const newerPrev = Boolean(prev && prev.floor > baseFloor);
        const item = normProfile({
            ...(prev || {}),
            ...raw,
            id: prev ? prev.id : uid('wp'),
            aliases:
                raw.aliases !== undefined || raw.别名 !== undefined || raw.称呼 !== undefined
                    ? (raw.aliases ?? raw.别名 ?? raw.称呼)
                    : prev
                      ? prev.aliases
                      : [],
            pin: prev ? prev.pin : false,
            forceInject: prev ? prev.forceInject : false,
            floor: newerPrev ? prev.floor : floor || (prev ? prev.floor : 0),
        });
        if (!item || seenWho.has(item.who)) continue;
        // 防倒退：验算等待期间若该角色的主动联系已在更新楼层触达或被手动改过，禁止被旧快照结果盖回
        if (newerPrev) {
            if (!prev.reachOut && item.reachOut) {
                item.reachOut = false;
                item.reachNote = '';
                item.forceInject = false;
            }
            if (prev.pin) {
                item.busy = prev.busy;
                item.want = prev.want;
                item.reachOut = prev.reachOut;
                item.reachNote = prev.reachNote;
            }
        }
        // 同一轮模型新标出的 reachOut 最多保留 1 位（已锁定的除外），防止多名配角同时找上门
        if (item.reachOut && !(prev && prev.pin)) {
            if (reachCount >= 1) {
                item.reachOut = false;
                item.reachNote = '';
            } else {
                reachCount += 1;
            }
        }
        seenWho.add(item.who);
        kept.push(item);
    }

    // 未在本轮出现的旧角色近况原样保留，避免后台角色记忆无故丢失
    for (const prev of prevList) {
        if (seenWho.has(prev.who)) continue;
        seenWho.add(prev.who);
        kept.push(prev);
    }

    return dedupeProfiles(kept);
}

function mergeSchedulesPerChar(prevList, incomingList, { floor, baseFloor = floor, clockDay = '' }) {
    const prevById = new Map(prevList.map((item) => [item.id, item]));
    const seenIds = new Set();
    const touchedChars = new Set();
    const kept = [];
    let seq = nextScheduleSeq(prevList);

    for (const raw of incomingList) {
        if (!isObj(raw)) continue;
        const prev = raw.id ? prevById.get(str(raw.id, 40)) : null;
        const newerPrev = Boolean(prev && prev.floor > baseFloor);
        const item = normSchedule(
            {
                ...(prev || {}),
                ...raw,
                id: prev ? prev.id : uid('ws'),
                aliases:
                    raw.aliases !== undefined || raw.别名 !== undefined || raw.称呼 !== undefined
                        ? (raw.aliases ?? raw.别名 ?? raw.称呼)
                        : prev
                          ? prev.aliases
                          : [],
                pin: prev ? prev.pin : false,
                forceInject: prev ? prev.forceInject : false,
                floor: newerPrev ? prev.floor : floor || (prev ? prev.floor : 0),
                seq: seq++,
            },
            seq,
            clockDay,
        );
        if (!item) continue;
        // 防倒退：等待期间已被标记为已过/已取消的日程，不被慢返回的旧结果倒退回未完成
        if (newerPrev && (prev.status === 'done' || prev.status === 'missed') && item.status !== 'done' && item.status !== 'missed') {
            item.status = prev.status;
            item.forceInject = false;
            item.floor = prev.floor;
        }
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        touchedChars.add(item.who);
        kept.push(item);
    }

    for (const prev of prevList) {
        if (seenIds.has(prev.id)) continue;
        if (
            prev.pin ||
            prev.forceInject ||
            prev.floor > baseFloor ||
            !touchedChars.has(prev.who) ||
            prev.status === 'done' ||
            prev.status === 'missed'
        ) {
            seenIds.add(prev.id);
            kept.push(prev);
        }
    }

    return trimSchedulesPerChar(kept, MAX_SCHEDULES_PER_CHAR);
}

function mergeByPinAndCap(prevList, incomingList, normFn, { isDone, maxActive, maxDone, floor, baseFloor = floor, rejectNewDone = false }) {
    const prevById = new Map(prevList.map((item) => [item.id, item]));
    const kept = [];
    const seenIds = new Set();

    for (const raw of incomingList) {
        const prev = isObj(raw) && raw.id ? prevById.get(str(raw.id, 40)) : null;
        const newerPrev = Boolean(prev && prev.floor > baseFloor);
        const item = normFn({
            ...(prev || {}),
            ...(isObj(raw) ? raw : {}),
            id: prev ? prev.id : uid(normFn === normSlice ? 'wi' : 'wr'),
            pin: prev ? prev.pin : false,
            forceInject: prev ? prev.forceInject : false,
            floor: newerPrev ? prev.floor : floor || (prev ? prev.floor : 0),
        });
        if (!item) continue;
        if (!prev && rejectNewDone && isDone(item)) continue;
        if (prev && prev.pin && item.stage === '淡出') item.stage = prev.stage;
        // 防倒退：等待期间已完成/已了结或阶段更靠后的条目，不被基于旧快照的结果盖回旧阶段
        if (newerPrev) {
            if (isDone(prev) && !isDone(item)) {
                if (normFn === normSlice) {
                    item.status = 'done';
                } else {
                    item.stage = prev.stage;
                    item.desc = prev.desc;
                    item.outcome = prev.outcome;
                    item.next = '';
                    item.playerKnows = prev.playerKnows;
                }
                item.forceInject = false;
            } else if (normFn === normRipple) {
                if ((RIPPLE_STAGE_RANK[prev.stage] ?? 0) > (RIPPLE_STAGE_RANK[item.stage] ?? 0)) {
                    item.stage = prev.stage;
                    item.desc = prev.desc;
                }
                if (prev.playerKnows && !item.playerKnows) item.playerKnows = true;
            }
        }
        if (isDone(item)) item.forceInject = false;
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        kept.push(item);
    }

    for (const prev of prevList) {
        if (seenIds.has(prev.id)) continue;
        if (prev.pin || prev.forceInject || prev.floor > baseFloor || isDone(prev)) {
            seenIds.add(prev.id);
            kept.push(prev);
        }
    }

    const active = kept.filter((x) => !isDone(x));
    const done = kept.filter((x) => isDone(x));
    active.sort((a, b) => Number(b.forceInject) - Number(a.forceInject) || Number(b.pin) - Number(a.pin) || b.floor - a.floor);
    const pinned = active.filter((x) => x.pin || x.forceInject);
    const trimmedActive = pinned.concat(active.filter((x) => !x.pin && !x.forceInject).slice(0, Math.max(0, maxActive - pinned.length)));
    const trimmedDone = done.slice(-maxDone);
    return [...trimmedActive, ...trimmedDone];
}

export function applyWorldSimResult(progress, parsed, { floor = 0, baseFloor, sliceMode = 'normal', angles = [] } = {}) {
    const sim = worldSimState(progress);
    const f = Math.max(0, int(floor));
    const reqFloor = baseFloor !== undefined && Number.isFinite(Number(baseFloor)) ? Math.max(0, int(baseFloor)) : f;
    const prof = sliceProfile(sliceMode);

    const parsedDay = str(parsed.clock && parsed.clock.day, 32);
    const parsedTime = str(parsed.clock && parsed.clock.time, 32);
    const parsedPlace = str(parsed.clock && parsed.clock.place, 48);
    const clockNewer = sim.clock.floor > reqFloor;
    const nextClock = clockNewer
        ? {
              day: sim.clock.day || resolveClockDay('', parsedDay),
              time: sim.clock.time || parsedTime,
              place: sim.clock.place || parsedPlace,
              floor: Math.max(f, sim.clock.floor),
          }
        : {
              day: resolveClockDay(sim.clock.day, parsedDay),
              time: parsedTime || sim.clock.time,
              place: parsedPlace || sim.clock.place,
              floor: f || sim.clock.floor,
          };

    const profiles = mergeProfiles(sim.profiles, Array.isArray(parsed.profiles) ? parsed.profiles : [], {
        floor: f,
        baseFloor: reqFloor,
    });
    const schedules = mergeSchedulesPerChar(sim.schedules, Array.isArray(parsed.schedules) ? parsed.schedules : [], {
        floor: f,
        baseFloor: reqFloor,
        clockDay: nextClock.day,
    });

    const slices = mergeByPinAndCap(sim.slices, Array.isArray(parsed.slices) ? parsed.slices : [], normSlice, {
        isDone: (x) => x.status === 'done',
        maxActive: Math.min(MAX_READY_SLICES, prof.maxGen),
        maxDone: MAX_DONE_SLICES,
        floor: f,
        baseFloor: reqFloor,
    });

    const ripples = mergeByPinAndCap(sim.ripples, Array.isArray(parsed.ripples) ? parsed.ripples : [], normRipple, {
        isDone: (x) => TERMINAL_RIPPLE_STAGES.has(x.stage),
        maxActive: MAX_ACTIVE_RIPPLES,
        maxDone: MAX_DONE_RIPPLES,
        floor: f,
        baseFloor: reqFloor,
        rejectNewDone: true,
    });

    const simMarkFloor = (reqFloor > 0 ? reqFloor : f) || sim.lastSimFloor;
    const simMarkDay = resolveClockDay(sim.lastSimDay, parsedDay) || nextClock.day || sim.lastSimDay;
    // 只消耗发起验算时已经存在的苗头，保留等待期间新楼层产生的苗头
    const keptSeeds = sim.seeds.filter((s) => s.floor > reqFloor).slice(-MAX_SEEDS);

    const nextState = {
        clock: nextClock,
        lastSimFloor: Math.max(sim.lastSimFloor, simMarkFloor),
        lastSimDay: simMarkDay,
        lastSliceFloor: sim.lastSliceFloor,
        lastReachFloor: sim.lastReachFloor,
        lastAngles: angles.map((a) => (typeof a === 'string' ? a : a.id)).filter(Boolean).slice(0, 4),
        profiles,
        schedules,
        slices,
        ripples,
        seeds: keptSeeds,
    };
    return withWorldSim(progress, nextState, { floor: f, recordHistory: true });
}

// ---------- 3) 纯代码按需触发筛选与正文注入（0 延迟、0 额外调用） ----------

function hitScore(tokens, haystack, stopwords = GENERIC_TAGS) {
    if (!haystack || !tokens || !tokens.length) return 0;
    let score = 0;
    const seen = new Set();
    for (const raw of tokens) {
        const tag = str(raw, 32);
        if (!tag || tag.length < 2 || stopwords.has(tag) || seen.has(tag)) continue;
        seen.add(tag);
        if (haystack.includes(tag)) score += 1;
    }
    return score;
}

// 拆出具体地点关键词（自动剔除“家里/公司/外面”等泛词）
function placeKeywords(place) {
    const raw = str(place, 40);
    if (!raw) return [];
    const parts = raw
        .split(/[·•/／\s,，、\-—()（）]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    const out = [];
    for (const token of [raw, ...parts]) {
        if (token.length >= 2 && !GENERIC_PLACES.has(token) && !out.includes(token)) out.push(token);
    }
    return out;
}

export function selectWorldSimForInject(sim, { recentText = '', latestUserText = '', floor = 0, sliceMode = 'normal' } = {}) {
    const s = normalizeWorldSim(sim);
    const prof = sliceProfile(sliceMode);
    const f = Math.max(0, int(floor));
    const focusText = String(recentText || '');
    const userText = String(latestUserText || '');
    const sliceHaystack = [s.clock.place, focusText].filter(Boolean).join('\n');

    const charGroups = groupSchedulesByChar(s.schedules, s.profiles);

    // 1. 直接联系 / 同场角色：姓名或专属别名命中近期焦点文本（或手动直推）
    const scheduleGroups = charGroups
        .map((grp) => {
            const visibleItems = grp.items.filter((x) => x.status !== 'missed' || x.forceInject);
            if (!visibleItems.length && !grp.profile) return null;
            const places = new Set(visibleItems.map((x) => x.place).filter(Boolean));
            const matchers = [grp.who, ...grp.aliases.filter((a) => !places.has(a))];
            const userHits = hitScore(matchers, userText, GENERIC_TAGS);
            const focusHits = hitScore(matchers, focusText, GENERIC_TAGS);
            const forced = visibleItems.some((x) => x.forceInject) || Boolean(grp.profile && grp.profile.forceInject);
            if (!forced && focusHits <= 0 && userHits <= 0) return null;
            const score = (forced ? 100 : 0) + userHits * 10 + focusHits * 3 + (grp.hasOngoing ? 2 : 0);
            return {
                who: grp.who,
                profile: grp.profile,
                items: visibleItems,
                trigger: forced ? 'force' : 'contact',
                score,
            };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_INJECT_CHARS);
    const directWho = new Set(scheduleGroups.map((g) => g.who));

    // 2. 同地点偶遇候选（关键词型）：仅匹配尚未直接命中的角色、且其「进行中」日程有具体地点命中近期焦点文本（最多 1 人）
    const encounterGroups = charGroups
        .filter((grp) => !directWho.has(grp.who))
        .map((grp) => {
            const ongoing = grp.items.filter((x) => x.status === 'ongoing' && x.place);
            if (!ongoing.length) return null;
            let bestItem = null;
            let bestScore = 0;
            let hitPlace = '';
            for (const item of ongoing) {
                const kws = placeKeywords(item.place);
                const uHits = hitScore(kws, userText, GENERIC_PLACES);
                const fHits = hitScore(kws, focusText, GENERIC_PLACES);
                const sc = uHits * 6 + fHits * 3;
                if (sc > bestScore) {
                    bestScore = sc;
                    bestItem = item;
                    hitPlace = item.place;
                }
            }
            if (!bestItem) return null;
            return {
                who: grp.who,
                profile: grp.profile,
                items: [bestItem],
                hitPlace,
                trigger: 'place',
                score: bestScore,
            };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score)
        .slice(0, 1);
    const encounterWho = new Set(encounterGroups.map((g) => g.who));

    // 3. 有动机主动联系主角的后台人物（reachOut）：受冷却限制，且每轮最多 1 位；若已在上方命中则合并展示不重复占名额
    const reachInCooldown = s.lastReachFloor > 0 && f > 0 && f - s.lastReachFloor < prof.cooldown;
    const reachGroups = charGroups
        .filter((grp) => !directWho.has(grp.who) && !encounterWho.has(grp.who) && grp.profile && grp.profile.reachOut)
        .filter((grp) => grp.profile.forceInject || !reachInCooldown)
        .map((grp) => ({
            who: grp.who,
            profile: grp.profile,
            items: grp.items.filter((x) => x.status === 'ongoing' || x.status === 'pending').slice(0, 2),
            trigger: 'reach',
            score: (grp.profile.forceInject ? 100 : 0) + (grp.profile.pin ? 10 : 0) + (grp.profile.floor || 0),
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 1);

    // 4. 生活插曲（主角身边）：遵守冷却间隔；仅匹配当前主角场景/地点或无场景限定的日常事件
    const readySlices = s.slices.filter((x) => x.status === 'ready');
    const inCooldown = s.lastSliceFloor > 0 && f > 0 && f - s.lastSliceFloor < prof.cooldown;
    const pickedSlices = readySlices
        .map((item) => {
            const hits = hitScore(item.tags, sliceHaystack, GENERIC_TAGS);
            const unlocated = !item.tags.length;
            return { item, hits, score: (item.forceInject ? 100 : 0) + (item.pin ? 10 : 0) + hits * 4 + (unlocated ? 1 : 0) };
        })
        .filter((x) => {
            if (x.item.forceInject) return true;
            if (inCooldown && !x.item.pin) return false;
            return x.hits > 0 || !x.item.tags.length;
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, prof.maxInject)
        .map((x) => x.item);

    // 5. 因果暗流（后台发酵）：平时静默演化，仅命中当前正文涉及的相关人物/场景或被手动直推时浮出
    const activeRipples = s.ripples
        .filter((x) => !TERMINAL_RIPPLE_STAGES.has(x.stage))
        .map((item) => {
            const matchers = [...item.who, ...item.tags];
            const userHits = hitScore(matchers, userText, GENERIC_TAGS);
            const hits = hitScore(matchers, focusText, GENERIC_TAGS);
            if (!item.forceInject && hits <= 0 && userHits <= 0) return null;
            const stageBoost = item.stage === '挑明' ? 4 : item.stage === '发酵' ? 2 : 0;
            return { item, score: (item.forceInject ? 100 : 0) + userHits * 8 + hits * 4 + stageBoost };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map((x) => x.item);

    return {
        clock: s.clock,
        scheduleGroups,
        encounterGroups,
        reachGroups,
        schedules: scheduleGroups.flatMap((g) => g.items),
        slices: pickedSlices,
        ripples: activeRipples,
    };
}

function formatProfileLine(profile, includeReach = true) {
    if (!profile) return '';
    const bits = [];
    if (profile.busy) bits.push(`最近在忙：${profile.busy}`);
    if (profile.want) bits.push(`最近想：${profile.want}`);
    if (includeReach && profile.reachOut && profile.reachNote) bits.push(`想主动找主角：${profile.reachNote}`);
    return bits.length ? `（${bits.join('；')}）` : '';
}

export function buildWorldSimInjection(progress, { recentText = '', latestUserText = '', floor = 0, sliceMode = 'normal' } = {}) {
    const sim = worldSimState(progress);
    const picked = selectWorldSimForInject(sim, { recentText, latestUserText, floor, sliceMode });
    if (
        !picked.scheduleGroups.length &&
        !picked.encounterGroups.length &&
        !picked.reachGroups.length &&
        !picked.slices.length &&
        !picked.ripples.length
    ) {
        return '';
    }

    const blocks = [
        '<平行生活>',
        '以下是与当前场景或主角动作相关的后台动态，请始终以主角视角推进正文，切勿切镜头去写无关配角的独角戏：',
        '- 未发生的事不要写成既成事实，也不要替主角做决定。',
        '- 角色的后台日程与近况仅在主角联系、询问、遇见或同处一室时自然体现，不要让主角凭空得知他人行踪。',
        '- 标有「主角尚不知情」的暗流，正文只允许通过周围人的神态、言辞细节或侧面迹象隐约体现，不得让主角凭空得知。',
    ];

    if (picked.clock.day || picked.clock.time || picked.clock.place) {
        blocks.push(`当前参考时点：${[picked.clock.day, picked.clock.time, picked.clock.place].filter(Boolean).join(' · ')}`);
    }

    if (picked.scheduleGroups.length) {
        blocks.push('\n【相关人物后台动向（仅含本轮出场或主角正在联系/提及的角色）】');
        for (const grp of picked.scheduleGroups) {
            blocks.push(`◆ ${grp.who}${formatProfileLine(grp.profile, true)}`);
            for (const s of grp.items) {
                const st = SCHEDULE_STATUS_LABEL[s.status] || s.status;
                const when = [s.day, s.when].filter(Boolean).join(' ');
                blocks.push(`  - [${st}] ${when ? `${when}：` : ''}${s.what}${s.place ? `（地点：${s.place}）` : ''}`);
            }
        }
    }

    if (picked.encounterGroups.length) {
        blocks.push('\n【同地点偶遇候选（仅当正文顺势合适时可自然撞见，不合适可完全略过，勿强行打断当前戏份）】');
        for (const grp of picked.encounterGroups) {
            const s = grp.items[0];
            const when = [s.day, s.when].filter(Boolean).join(' ');
            blocks.push(`- ${grp.who}${formatProfileLine(grp.profile, false)}：此刻正在「${grp.hitPlace}」${s.what}${when ? `（${when}）` : ''}`);
        }
    }

    if (picked.reachGroups.length) {
        blocks.push('\n【有动机主动联系主角的后台人物（仅在主角当前节奏合适时可顺势收到消息/来电或对方找来；若正忙于关键互动可延后，勿硬打断）】');
        for (const grp of picked.reachGroups) {
            const p = grp.profile;
            const ongoing = grp.items.find((x) => x.status === 'ongoing');
            blocks.push(
                `- ${grp.who}：${p.reachNote || p.want}${p.busy ? `（近况：${p.busy}）` : ''}${ongoing ? `；此刻状态：${ongoing.what}` : ''}`,
            );
        }
    }

    if (picked.slices.length) {
        blocks.push('\n【可自然穿插的生活插曲（发生在主角身边，时机合适时偶发，办完即走）】');
        for (const s of picked.slices) {
            blocks.push(`- ${s.title}${s.when ? `（${s.when}）` : ''}：${s.detail}`);
        }
    }

    if (picked.ripples.length) {
        blocks.push('\n【相关因果与旁观者反应】');
        for (const r of picked.ripples) {
            const know = r.playerKnows ? '主角已知情' : '主角尚不知情·切勿直接点破';
            blocks.push(`- ${r.title}（${r.stage}｜${know}）：${r.desc}${r.next ? `；若无干预可能走向：${r.next}` : ''}`);
        }
    }

    blocks.push('</平行生活>');
    return blocks.join('\n');
}

// 已了结的因果暗流落地后果，自动拼进 changesText（背景状态）
export function worldSimChangeLines(progress) {
    if (!progress || !isObj(progress.worldSim)) return [];
    const sim = normalizeWorldSim(progress.worldSim);
    return sim.ripples
        .filter((r) => r.stage === '了结' && r.outcome)
        .map((r) => `- ${r.outcome}（平行生活「${r.title}」）`);
}

// ---------- 4) 执行页手动操作 ----------

function mutateList(progress, group, fn) {
    const sim = worldSimState(progress);
    if (!Array.isArray(sim[group])) return progress;
    const nextList = fn(sim[group]);
    const cleaned = group === 'schedules' ? trimSchedulesPerChar(nextList) : group === 'profiles' ? dedupeProfiles(nextList) : nextList;
    return withWorldSim(progress, { ...sim, [group]: cleaned });
}

export function toggleWorldSimPin(progress, group, id) {
    return mutateList(progress, group, (list) => list.map((x) => (x.id === id ? { ...x, pin: !x.pin } : x)));
}

export function toggleWorldSimForceInject(progress, group, id) {
    return mutateList(progress, group, (list) => list.map((x) => (x.id === id ? { ...x, forceInject: !x.forceInject } : x)));
}

export function setWorldSimScheduleStatus(progress, id, status, floor = 0) {
    const nextStatus = normalizeScheduleStatus(status);
    const f = Math.max(0, int(floor));
    return mutateList(progress, 'schedules', (list) => {
        const seq = nextScheduleSeq(list);
        return list.map((x) =>
            x.id === id
                ? {
                      ...x,
                      status: nextStatus,
                      forceInject: nextStatus === 'done' || nextStatus === 'missed' ? false : x.forceInject,
                      floor: f || x.floor,
                      seq,
                  }
                : x,
        );
    });
}

export function setWorldSimReachOut(progress, whoOrId, reachOut, reachNote = '', floor = 0) {
    const sim = worldSimState(progress);
    const key = str(whoOrId, 40);
    if (!key) return progress;
    const idx = sim.profiles.findIndex((p) => p.id === key || p.who === key);
    if (idx < 0) {
        if (!reachOut) return progress;
        const created = normProfile({ who: key, reachOut: true, reachNote: reachNote || '想联系主角', pin: true, floor });
        if (!created) return progress;
        return withWorldSim(progress, { ...sim, profiles: dedupeProfiles([...sim.profiles, created]) });
    }
    const nextProfiles = sim.profiles.map((p, i) =>
        i === idx
            ? {
                  ...p,
                  reachOut: Boolean(reachOut),
                  reachNote: reachOut ? str(reachNote, 140) || p.reachNote || p.want || '想联系主角' : '',
                  forceInject: reachOut ? p.forceInject : false,
                  floor: floor || p.floor,
              }
            : p,
    );
    const lastReachFloor = !reachOut && floor > 0 ? Math.max(sim.lastReachFloor, floor) : sim.lastReachFloor;
    return withWorldSim(progress, { ...sim, lastReachFloor, profiles: nextProfiles });
}

export function upsertWorldSimProfile(progress, raw, floor = 0) {
    const sim = worldSimState(progress);
    const who = str(raw && (raw.who || raw.角色), 32);
    if (!who) return progress;
    const prev = sim.profiles.find((p) => p.who === who);
    const nextItem = normProfile({
        ...(prev || {}),
        ...raw,
        id: prev ? prev.id : uid('wp'),
        who,
        pin: raw && raw.pin !== undefined ? Boolean(raw.pin) : prev ? prev.pin : true,
        floor: floor || (prev ? prev.floor : 0),
    });
    if (!nextItem) return progress;
    const rest = sim.profiles.filter((p) => p.who !== who);
    return withWorldSim(progress, { ...sim, profiles: dedupeProfiles([nextItem, ...rest]) });
}

export function setWorldSimDone(progress, group, id, done, floor = 0) {
    const f = Math.max(0, int(floor));
    const sim = worldSimState(progress);
    const next = mutateList(progress, group, (list) =>
        list.map((x) => {
            if (x.id !== id) return x;
            const nextFloor = f || x.floor;
            if (group === 'schedules') return { ...x, status: done ? 'done' : 'pending', forceInject: done ? false : x.forceInject, floor: nextFloor };
            if (group === 'slices') return { ...x, status: done ? 'done' : 'ready', forceInject: done ? false : x.forceInject, floor: nextFloor };
            if (group === 'ripples')
                return {
                    ...x,
                    stage: done ? '了结' : '发酵',
                    outcome: done ? x.outcome || x.desc : x.outcome,
                    forceInject: done ? false : x.forceInject,
                    floor: nextFloor,
                };
            return x;
        }),
    );
    if (group === 'slices' && done && f > 0) {
        const after = worldSimState(next);
        return withWorldSim(next, { ...after, lastSliceFloor: Math.max(sim.lastSliceFloor, f) });
    }
    return next;
}

export function setWorldSimKnows(progress, id, knows, floor = 0) {
    const f = Math.max(0, int(floor));
    return mutateList(progress, 'ripples', (list) =>
        list.map((x) => (x.id === id ? { ...x, playerKnows: Boolean(knows), floor: f || x.floor } : x)),
    );
}

export function removeWorldSimItem(progress, group, id) {
    return mutateList(progress, group, (list) => list.filter((x) => x.id !== id));
}

export function addManualWorldSimItem(progress, group, raw, floor = 0) {
    const sim = worldSimState(progress);
    if (group === 'profiles') return upsertWorldSimProfile(progress, raw, floor);
    const seq = group === 'schedules' ? nextScheduleSeq(sim.schedules) : 0;
    const norm = group === 'schedules' ? (v) => normSchedule(v, seq, sim.clock.day) : group === 'slices' ? normSlice : normRipple;
    const item = norm({ ...raw, pin: raw && raw.pin !== undefined ? Boolean(raw.pin) : true, floor, seq });
    if (!item) return progress;
    return mutateList(progress, group, (list) => [...list, item]);
}
