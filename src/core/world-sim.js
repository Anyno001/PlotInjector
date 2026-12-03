// 大纲模式「动态世界验算」核心纯逻辑：
// 1. 角色日程（schedules）：对象与配角各自要做的事，到点自然离场或行动，不围着主线转。
// 2. 生活插曲（slices）：与主线无关的突发日常（物业上门、快递、天气变化等），按场景与冷却低频投放。
// 3. 因果暗流（ripples）：根据正文里的言行，后台验算第三方视角下的连锁发酵（同事流言、人际余波等），带主角知情隔离。
// 4. 轻量故事时钟（clock）与楼层快照（history）：支持跨天自动触发，删楼/重 roll 自动回退。

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const int = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : fallback);

export const WORLD_SIM_SLOT = '@worldsim';

export const RIPPLE_STAGES = ['起线', '发酵', '挑明', '了结', '淡出'];
export const TERMINAL_RIPPLE_STAGES = new Set(['了结', '淡出']);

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

const MAX_ACTIVE_SCHEDULES = 6;
const MAX_DONE_SCHEDULES = 4;
const MAX_READY_SLICES = 2;
const MAX_DONE_SLICES = 3;
const MAX_ACTIVE_RIPPLES = 5;
const MAX_DONE_RIPPLES = 8;
const MAX_SEEDS = 8;
const MAX_HISTORY = 12;

// 反狗血生活切面池：仅供后台世界验算抽签，绝不注入正文。
// 权重倾向 65% 中性日常 / 20% 温暖琐事 / 15% 轻微波澜，防止模型动不动编阴谋、绑架或彻底决裂。
const SIM_ANGLES = [
    { id: 'work-duty', tone: 'neutral', label: '临时工作或学业安排', hint: '某角色因上班、开会、外勤、值班、交稿或家务需要离开或改期，属于正常生活节奏。' },
    { id: 'home-visit', tone: 'neutral', label: '物业/快递/邻里琐事', hint: '物业检修、抄表、快递派送、邻居敲门或社区通知等日常小打断，办完即走，不强行上升为阴谋。' },
    { id: 'weather-traffic', tone: 'neutral', label: '天气或出行小变动', hint: '骤雨、降温、堵车、地铁延误或店铺临时休息，轻微改变接下来的出行或相处方式。' },
    { id: 'routine-errand', tone: 'neutral', label: '个人私事与常规待办', hint: '看病复查、取东西、家人来电、朋友临时约饭、缴费或维修等角色自己的日常待办。' },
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
        lastAngles: [],
        schedules: [],
        slices: [],
        ripples: [],
        seeds: [],
        history: [],
    };
}

function normSchedule(raw) {
    if (!isObj(raw)) return null;
    const who = str(raw.who || raw.角色, 32);
    const what = str(raw.what || raw.事件 || raw.安排, 160);
    if (!who || !what) return null;
    const status = ['pending', 'done', 'missed'].includes(raw.status) ? raw.status : 'pending';
    const tags = normList(raw.tags, 8);
    if (!tags.includes(who)) tags.unshift(who);
    return {
        id: str(raw.id, 40) || uid('ws'),
        who,
        day: str(raw.day || raw.日期, 24) || '今天',
        when: str(raw.when || raw.时间 || raw.时段, 40),
        what,
        place: str(raw.place || raw.地点, 40),
        tags,
        status,
        pin: Boolean(raw.pin),
        floor: Math.max(0, int(raw.floor)),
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

function normSnapshotState(raw) {
    const src = isObj(raw) ? raw : {};
    const c = isObj(src.clock) ? src.clock : {};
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
        lastAngles: normList(src.lastAngles, 4),
        schedules: (Array.isArray(src.schedules) ? src.schedules : []).map(normSchedule).filter(Boolean),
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
        schedules: base.schedules.filter((x) => x.pin || x.floor <= top),
        slices: base.slices.filter((x) => x.pin || x.floor <= top),
        ripples: base.ripples.filter((x) => x.pin || x.floor <= top),
        seeds: base.seeds.filter((x) => x.floor <= top),
        history: validHistory,
    };
    return { ...progress, worldSim: clamped };
}

// ---------- 故事时钟与跨天判断 ----------

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function cnSmallInt(s) {
    const t = String(s || '').trim();
    if (/^\d+$/.test(t)) return Number(t);
    if (t === '十') return 10;
    const m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(t);
    if (m) return (m[1] ? CN_DIGIT[m[1]] : 1) * 10 + (m[2] ? CN_DIGIT[m[2]] : 0);
    if (t.length === 1 && CN_DIGIT[t] != null) return CN_DIGIT[t];
    return null;
}

export function normalizeDayKey(day) {
    let s = str(day, 40).replace(/\s+/g, '');
    if (!s) return '';
    // 统一 "2026-03-05" / "03月05日" -> "3月5日"
    let m = /^(?:\d{2,4}[-/年])?0?(\d{1,2})[-/月]0?(\d{1,2})日?/.exec(s);
    if (m) return `${Number(m[1])}月${Number(m[2])}日`;
    m = /^第([0-9一二两三四五六七八九十]+)[天日]/.exec(s);
    if (m) {
        const n = cnSmallInt(m[1]);
        if (n != null) return `第${n}天`;
    }
    m = /^(?:周|星期|礼拜)([一二三四五六日天])/.exec(s);
    if (m) return `周${m[1] === '天' ? '日' : m[1]}`;
    return s;
}

export function didDayAdvance(prevDay, nextDay) {
    const a = normalizeDayKey(prevDay);
    const b = normalizeDayKey(nextDay);
    return Boolean(a && b && a !== b);
}

// 从正文中提取显式日期/时间/地点标记（兼容常见状态栏、注释时间戳、行首标记；跳过省略号模板）
export function extractClockFromText(text) {
    const raw = String(text || '');
    if (!raw) return { day: '', time: '', place: '' };
    const head = raw.slice(0, 1200) + '\n' + raw.slice(-1200);
    let day = '';
    let time = '';
    let place = '';

    const md = /(?:(?:20\d{2}|19\d{2})[-/年]\s*)?(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*日?/.exec(head);
    if (md && Number(md[1]) >= 1 && Number(md[1]) <= 12 && Number(md[2]) >= 1 && Number(md[2]) <= 31) {
        day = `${Number(md[1])}月${Number(md[2])}日`;
    }
    if (!day) {
        const dn = /第\s*([0-9一二两三四五六七八九十]{1,3})\s*[天日]/.exec(head);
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

// ---------- 1) 常规 2-4 楼扫描搭顺风车（+0 次额外调用） ----------

export function checkWorldSimPayload(progress) {
    const sim = worldSimState(progress);
    const schedules = sim.schedules.filter((s) => s.status === 'pending').map((s, i) => ({ code: `S${i + 1}`, item: s }));
    const slices = sim.slices.filter((s) => s.status === 'ready').map((s, i) => ({ code: `I${i + 1}`, item: s }));
    const ripples = sim.ripples.filter((r) => !TERMINAL_RIPPLE_STAGES.has(r.stage)).map((r, i) => ({ code: `R${i + 1}`, item: r }));
    return { clock: sim.clock, schedules, slices, ripples };
}

export function worldSimCheckIndexLines(payload) {
    if (!payload) return [];
    const lines = ['【动态世界·待核对】'];
    const c = payload.clock || {};
    if (c.day || c.time || c.place) {
        lines.push(`  当前记录：${[c.day, c.time, c.place].filter(Boolean).join(' · ')}`);
    }
    if (payload.schedules.length) {
        lines.push('  角色日程：');
        for (const { code, item } of payload.schedules) {
            lines.push(`  - [${code}] ${item.who}｜${[item.day, item.when].filter(Boolean).join(' ')}：${item.what}`);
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
    if (!payload.schedules.length && !payload.slices.length && !payload.ripples.length) {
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
        day: str(rc.day, 32) || str(tc.day, 32) || sim.clock.day,
        time: str(rc.time, 32) || str(tc.time, 32) || sim.clock.time,
        place: str(rc.place, 48) || str(tc.place, 48) || sim.clock.place,
        floor: f || sim.clock.floor,
    };
    if (nextClock.day !== sim.clock.day || nextClock.time !== sim.clock.time || nextClock.place !== sim.clock.place) {
        changed = true;
    }
    const dayChanged = didDayAdvance(prevDay, nextClock.day) || didDayAdvance(sim.lastSimDay, nextClock.day);

    // 勾选已演出的日程与插曲
    const doneCodes = new Set((Array.isArray(result.worldDone) ? result.worldDone : []).map((x) => str(x, 16).toUpperCase()));
    const schedIdByCode = new Map(payload.schedules.map((x) => [x.code, x.item.id]));
    const sliceIdByCode = new Map(payload.slices.map((x) => [x.code, x.item.id]));
    const doneSchedIds = new Set();
    const doneSliceIds = new Set();
    for (const code of doneCodes) {
        if (schedIdByCode.has(code)) doneSchedIds.add(schedIdByCode.get(code));
        if (sliceIdByCode.has(code)) doneSliceIds.add(sliceIdByCode.get(code));
    }

    const schedules = sim.schedules.map((s) => {
        if (s.status === 'pending' && doneSchedIds.has(s.id)) {
            changed = true;
            events.push(`角色日程「${s.who}·${s.what.slice(0, 14)}」已演出`);
            return { ...s, status: 'done', floor: f || s.floor };
        }
        return s;
    });

    let lastSliceFloor = sim.lastSliceFloor;
    const slices = sim.slices.map((s) => {
        if (s.status === 'ready' && doneSliceIds.has(s.id)) {
            changed = true;
            lastSliceFloor = Math.max(lastSliceFloor, f);
            events.push(`生活插曲「${s.title}」已演出`);
            return { ...s, status: 'done', floor: f || s.floor };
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
        // 锁定条目不允许常规核对擅自淡出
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
        { ...sim, clock: nextClock, lastSliceFloor, schedules, slices, ripples, seeds: seeds.slice(-MAX_SEEDS) },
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
        // 禁止两条同时抽到 ripple（防止同轮全变矛盾/八卦）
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

export function buildWorldSimMessages({ setting = '', stageSummary = '', sim, floors = [], settings = {}, angles = [], nowClock = null } = {}) {
    const s = normalizeWorldSim(sim);
    const prof = sliceProfile(settings.worldSimSlice);
    const clock = nowClock || s.clock;
    const activeSchedules = s.schedules.filter((x) => x.status === 'pending');
    const readySlices = s.slices.filter((x) => x.status === 'ready');
    const activeRipples = s.ripples.filter((x) => !TERMINAL_RIPPLE_STAGES.has(x.stage));

    const system = [
        '你是故事的「后台动态世界验算员」。你的职责是推演主线之外、正在同时运转的真实生活与旁观者反应，让角色和世界活起来。',
        '',
        '【核心原则】',
        '1. 角色有自己的生活：对象与配角不是围着主角 24 小时待命的工具人。按他们的职业、性格与人际关系，安排他们接下来半天到一两天的个人事务（上班、开会、外勤、聚餐、家务、临时被叫走等）。',
        '2. 去主角中心化：因果暗流要站在旁观者、同事、邻居、亲友等第三方的视角验算——主角做过的事（如跟某异性走得近、爽约、当众表态）会在主角看不见的地方按常理慢慢发酵。',
        '3. 严格防幻觉与反狗血：',
        '   - 只能基于已有设定、人物和近期正文推演，不得凭空造反派阴谋、绑架、车祸、出轨实锤或极端灾难。',
        '   - 旧条目里的「下一步(next)」只是之前的推演，绝不是既成事实；没有新依据时原地保持现状和入口，不要因为本次调用就硬把事情结算或强行推向爆发。',
        '   - 绝不替主角做决定；普通日常互动或一次亲近不要夸大为彻底决裂或全员敌视。',
        '   - 不要剧透或抢跑主线大纲里的未来大事件；动态世界只做主线之外的真实生活伴生变化。',
        '4. 锁定保护：标有 [锁定] 的条目不可删除，也不可标为「淡出」。',
        '5. 宁缺毋滥：没有新苗头就不要硬编暗流；生活插曲偏自然日常（物业上门、快递、天气、临时来电等），办完即走。',
        '',
        '【只输出一个 JSON 对象，不加任何解释或多余文字】',
        '{',
        '  "clock": {"day":"当前日期或第几天","time":"当前时刻或时段","place":"主角当前地点"},',
        '  "schedules": [',
        '    {"id":"已有id或留空新建","who":"角色名","day":"今天/明天/具体日期","when":"时段或钟点","what":"具体要做的事（一句话）","place":"地点（可选）","tags":["角色名","关键词"],"status":"pending或done或missed"}',
        '  ],',
        '  "slices": [',
        '    {"id":"已有id或留空新建","title":"简短标题","when":"触发时机（如白天/在家时）","detail":"发生了什么（1-2句生活化描写，办完即走）","tags":["触发地点或场景词"],"status":"ready或done"}',
        '  ],',
        '  "ripples": [',
        '    {"id":"已有id或留空新建","title":"暗流名称（不超过16字）","cause":"起因（基于正文事实）","stage":"起线/发酵/挑明/了结/淡出","who":["涉及人物或群体"],"tags":["命中正文的场景/人名关键词"],"desc":"此刻已经落地的真实状态（不含未发生猜测）","next":"若不管，下一步可能怎么演（了结/淡出时留空）","playerKnows":false,"outcome":"仅在stage为「了结」时写一句落地后果，其余留空"}',
        '  ]',
        '}',
        `数量控制：待发生 schedules 保持 2–4 条（最多 ${MAX_ACTIVE_SCHEDULES} 条）；待触发 slices 保持 1–${prof.maxGen} 条（最多 ${MAX_READY_SLICES} 条）；进行中 ripples 按实际依据增减（最多 ${MAX_ACTIVE_RIPPLES} 条，新起线不能直接是「了结/淡出」）。`,
    ].join('\n');

    const parts = [];
    if (setting) parts.push(`【世界与人物设定（节选）】\n${setting.slice(0, 3200)}`);
    if (stageSummary) parts.push(`【当前大纲背景（只作边界参考，勿抢跑主线）】\n${stageSummary}`);
    if (clock && (clock.day || clock.time || clock.place)) {
        parts.push(`【当前故事时间与地点】${[clock.day, clock.time, clock.place].filter(Boolean).join(' · ')}`);
    }
    if (angles.length) {
        parts.push(`【本轮生活取材参考方向（仅作灵感角度，贴合当前世界观才用，切勿生搬硬套）】\n${angles.map((a) => `- ${a.label}：${a.hint}`).join('\n')}`);
    }

    const curLines = [];
    if (activeSchedules.length) {
        curLines.push('◆ 现有角色日程：');
        for (const item of activeSchedules) {
            curLines.push(`  - id=${item.id}${item.pin ? ' [锁定]' : ''}｜${item.who}｜${[item.day, item.when].filter(Boolean).join(' ')}｜${item.what}`);
        }
    }
    if (readySlices.length) {
        curLines.push('◆ 现有待触发生活插曲：');
        for (const item of readySlices) {
            curLines.push(`  - id=${item.id}${item.pin ? ' [锁定]' : ''}｜${item.title}（${item.when || '不限'}）｜${item.detail}`);
        }
    }
    if (activeRipples.length) {
        curLines.push('◆ 现有因果暗流：');
        for (const item of activeRipples) {
            curLines.push(
                `  - id=${item.id}${item.pin ? ' [锁定]' : ''}｜${item.title}（${item.stage}｜${item.playerKnows ? '主角知情' : '主角尚不知情'}）\n    现状：${item.desc}${item.next ? `\n    原推演下一步：${item.next}` : ''}`,
            );
        }
    }
    if (s.seeds.length) {
        curLines.push('◆ 近期正文捕捉到的苗头（可按需孵化为暗流或日程，无必要可忽略）：');
        for (const seed of s.seeds) curLines.push(`  - 第${seed.floor}楼：${seed.text}`);
    }
    parts.push(`【当前动态世界池】\n${curLines.length ? curLines.join('\n') : '（首次验算，池子为空）'}`);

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
        schedules: Array.isArray(obj.schedules) ? obj.schedules : [],
        slices: Array.isArray(obj.slices) ? obj.slices : [],
        ripples: Array.isArray(obj.ripples) ? obj.ripples : [],
    };
}

function mergeByPinAndCap(prevList, incomingList, normFn, { isDone, maxActive, maxDone, floor, rejectNewDone = false }) {
    const prevById = new Map(prevList.map((item) => [item.id, item]));
    const kept = [];
    const seenIds = new Set();

    for (const raw of incomingList) {
        const prev = isObj(raw) && raw.id ? prevById.get(str(raw.id, 40)) : null;
        const item = normFn({
            ...(prev || {}),
            ...(isObj(raw) ? raw : {}),
            id: prev ? prev.id : uid(normFn === normSchedule ? 'ws' : normFn === normSlice ? 'wi' : 'wr'),
            pin: prev ? prev.pin : false,
            floor: floor || (prev ? prev.floor : 0),
        });
        if (!item) continue;
        // 禁止新生因果暗流一出生就是终态
        if (!prev && rejectNewDone && isDone(item)) continue;
        // 锁定条目不允许模型擅自标为淡出
        if (prev && prev.pin && item.stage === '淡出') item.stage = prev.stage;
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        kept.push(item);
    }

    // 保护所有未被返回但已锁定的旧条目 + 保留已有已结束的记录（用于 changesText / 历史查看）
    for (const prev of prevList) {
        if (seenIds.has(prev.id)) continue;
        if (prev.pin || isDone(prev)) {
            seenIds.add(prev.id);
            kept.push(prev);
        }
    }

    const active = kept.filter((x) => !isDone(x));
    const done = kept.filter((x) => isDone(x));
    // 锁定的永远排前面，不因容量裁剪被挤掉
    active.sort((a, b) => Number(b.pin) - Number(a.pin) || b.floor - a.floor);
    const trimmedActive = active.filter((x) => x.pin).concat(active.filter((x) => !x.pin).slice(0, Math.max(0, maxActive - active.filter((x) => x.pin).length)));
    const trimmedDone = done.slice(-maxDone);
    return [...trimmedActive, ...trimmedDone];
}

export function applyWorldSimResult(progress, parsed, { floor = 0, sliceMode = 'normal', angles = [] } = {}) {
    const sim = worldSimState(progress);
    const f = Math.max(0, int(floor));
    const prof = sliceProfile(sliceMode);

    const nextClock = {
        day: str(parsed.clock && parsed.clock.day, 32) || sim.clock.day,
        time: str(parsed.clock && parsed.clock.time, 32) || sim.clock.time,
        place: str(parsed.clock && parsed.clock.place, 48) || sim.clock.place,
        floor: f || sim.clock.floor,
    };

    const schedules = mergeByPinAndCap(sim.schedules, parsed.schedules, normSchedule, {
        isDone: (x) => x.status !== 'pending',
        maxActive: MAX_ACTIVE_SCHEDULES,
        maxDone: MAX_DONE_SCHEDULES,
        floor: f,
    });

    const slices = mergeByPinAndCap(sim.slices, parsed.slices, normSlice, {
        isDone: (x) => x.status === 'done',
        maxActive: Math.min(MAX_READY_SLICES, prof.maxGen),
        maxDone: MAX_DONE_SLICES,
        floor: f,
    });

    const ripples = mergeByPinAndCap(sim.ripples, parsed.ripples, normRipple, {
        isDone: (x) => TERMINAL_RIPPLE_STAGES.has(x.stage),
        maxActive: MAX_ACTIVE_RIPPLES,
        maxDone: MAX_DONE_RIPPLES,
        floor: f,
        rejectNewDone: true,
    });

    const nextState = {
        clock: nextClock,
        lastSimFloor: f || sim.lastSimFloor,
        lastSimDay: nextClock.day || sim.lastSimDay,
        lastSliceFloor: sim.lastSliceFloor,
        lastAngles: angles.map((a) => (typeof a === 'string' ? a : a.id)).filter(Boolean).slice(0, 4),
        schedules,
        slices,
        ripples,
        seeds: [], // 已在本次验算中消化
    };
    return withWorldSim(progress, nextState, { floor: f, recordHistory: true });
}

// ---------- 3) 纯代码场景筛选与正文注入（0 调用） ----------

const GENERIC_TAGS = new Set(['日常', '生活', '事情', '时间', '现在', '今天', '明天', '这里', '那里', '主角', '人物', '自己']);

function hitScore(tags, haystack) {
    if (!haystack || !tags || !tags.length) return 0;
    let score = 0;
    for (const tag of tags) {
        if (!tag || tag.length < 2 || GENERIC_TAGS.has(tag)) continue;
        if (haystack.includes(tag)) score += 1;
    }
    return score;
}

export function selectWorldSimForInject(sim, { recentText = '', floor = 0, sliceMode = 'normal' } = {}) {
    const s = normalizeWorldSim(sim);
    const prof = sliceProfile(sliceMode);
    const f = Math.max(0, int(floor));
    const haystack = [s.clock.day, s.clock.time, s.clock.place, recentText].filter(Boolean).join('\n');

    // 1. 角色日程：优先锁定、命中近期正文或今日安排，最多 3 条
    const pendingSchedules = s.schedules
        .filter((x) => x.status === 'pending')
        .map((item) => {
            const hits = hitScore(item.tags, haystack) + (item.place && haystack.includes(item.place) ? 1 : 0);
            const todayBoost = !item.day || item.day === '今天' || (s.clock.day && normalizeDayKey(item.day) === normalizeDayKey(s.clock.day)) ? 2 : 0;
            return { item, score: (item.pin ? 10 : 0) + hits * 3 + todayBoost };
        })
        .filter((x) => x.item.pin || x.score >= 2)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map((x) => x.item);

    // 2. 生活插曲：遵守冷却间隔；锁定的不受冷却限制；优先命中当前地点/场景关键词
    const readySlices = s.slices.filter((x) => x.status === 'ready');
    const inCooldown = s.lastSliceFloor > 0 && f > 0 && f - s.lastSliceFloor < prof.cooldown;
    const pickedSlices = readySlices
        .map((item) => {
            const hits = hitScore(item.tags, haystack);
            const unlocated = !item.tags.length;
            return { item, hits, score: (item.pin ? 10 : 0) + hits * 4 + (unlocated ? 1 : 0) };
        })
        .filter((x) => {
            if (x.item.pin) return true;
            if (inCooldown) return false;
            return x.hits > 0 || !x.item.tags.length;
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, prof.maxInject)
        .map((x) => x.item);

    // 3. 因果暗流：锁定 / 挑明 / 命中场景关键词 / 刚变化（<= 4 楼）才放进正文，最多 3 条
    const activeRipples = s.ripples
        .filter((x) => !TERMINAL_RIPPLE_STAGES.has(x.stage))
        .map((item) => {
            const hits = hitScore(item.tags, haystack);
            const fresh = f > 0 && item.floor > 0 && f - item.floor <= 4;
            const stageBoost = item.stage === '挑明' ? 5 : item.stage === '发酵' ? 2 : 0;
            const salient = item.pin || item.stage === '挑明' || hits > 0 || (fresh && item.stage !== '起线');
            return { item, salient, score: (item.pin ? 10 : 0) + hits * 4 + stageBoost + (fresh ? 1 : 0) };
        })
        .filter((x) => x.salient)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map((x) => x.item);

    return { clock: s.clock, schedules: pendingSchedules, slices: pickedSlices, ripples: activeRipples };
}

export function buildWorldSimInjection(progress, { recentText = '', floor = 0, sliceMode = 'normal' } = {}) {
    const sim = worldSimState(progress);
    const picked = selectWorldSimForInject(sim, { recentText, floor, sliceMode });
    if (!picked.schedules.length && !picked.slices.length && !picked.ripples.length) return '';

    const blocks = [
        '<平行生活>',
        '以下是独立于主线大纲的真实生活运转与旁观者动态，供正文自然穿插，切勿当成强制主线或强行扯进阴谋：',
        '- 未发生的事不要写成既成事实，也不要替主角做决定。',
        '- 标有「主角尚不知情」的暗流，正文只允许通过周围人的神态、言辞细节或侧面迹象隐约体现，不得让主角凭空得知。',
    ];

    if (picked.clock.day || picked.clock.time || picked.clock.place) {
        blocks.push(`当前参考时点：${[picked.clock.day, picked.clock.time, picked.clock.place].filter(Boolean).join(' · ')}`);
    }

    if (picked.schedules.length) {
        blocks.push('\n【角色各自日程（到点自然离场或处理，不必一直陪着主角）】');
        for (const s of picked.schedules) {
            const when = [s.day, s.when].filter(Boolean).join(' ');
            blocks.push(`- ${s.who}${when ? `（${when}）` : ''}：${s.what}${s.place ? `（地点：${s.place}）` : ''}`);
        }
    }

    if (picked.slices.length) {
        blocks.push('\n【可自然穿插的生活插曲（时机合适时偶发，办完即走，不必强行发生）】');
        for (const s of picked.slices) {
            blocks.push(`- ${s.title}${s.when ? `（${s.when}）` : ''}：${s.detail}`);
        }
    }

    if (picked.ripples.length) {
        blocks.push('\n【正在发酵的因果与旁观者反应】');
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
    return withWorldSim(progress, { ...sim, [group]: fn(sim[group]) });
}

export function toggleWorldSimPin(progress, group, id) {
    return mutateList(progress, group, (list) => list.map((x) => (x.id === id ? { ...x, pin: !x.pin } : x)));
}

export function setWorldSimDone(progress, group, id, done) {
    return mutateList(progress, group, (list) =>
        list.map((x) => {
            if (x.id !== id) return x;
            if (group === 'schedules') return { ...x, status: done ? 'done' : 'pending' };
            if (group === 'slices') return { ...x, status: done ? 'done' : 'ready' };
            if (group === 'ripples') return { ...x, stage: done ? '了结' : '发酵', outcome: done ? x.outcome || x.desc : x.outcome };
            return x;
        }),
    );
}

export function setWorldSimKnows(progress, id, knows) {
    return mutateList(progress, 'ripples', (list) => list.map((x) => (x.id === id ? { ...x, playerKnows: Boolean(knows) } : x)));
}

export function removeWorldSimItem(progress, group, id) {
    return mutateList(progress, group, (list) => list.filter((x) => x.id !== id));
}

export function addManualWorldSimItem(progress, group, raw, floor = 0) {
    const norm = group === 'schedules' ? normSchedule : group === 'slices' ? normSlice : normRipple;
    const item = norm({ ...raw, pin: true, floor });
    if (!item) return progress;
    return mutateList(progress, group, (list) => [item, ...list]);
}
