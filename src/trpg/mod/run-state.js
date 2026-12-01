// 跑团新结构的运行时进度（纯逻辑）：progress.trpgMod = { got, scene, beat, roundsLeft, revealed, events, due }
//   got：{ 线索id: { floor, by: 'direct' | 'check' } }；scene：当前场景 id；beat：当前日程幕 id；roundsLeft：自由幕剩余回合
//   revealed：已让玩家得知的信息原文；events：已用掉的时间线事件下标；due：KP 判定「情况」已成立、还没用掉的事件下标
//   trail：走过的幕 id（回退用）；pendingBranch：多个候选下一幕、等检测或手动选；ended：终局已演完
// 读进度不写盘：没有 trpgMod 时按日程第一幕现算。
import { moduleClueIndex, moduleScene, nextBeats } from './module.js';
import { GOT_ANYWAY } from '../trpg.js';
import { anchorOf, anchorValid } from '../trpg-clue-progress.js';

// got 里每条带 swipe、stamp（同旧版线索操作的锚点）：删楼、重 roll 之后对不上的当没拿到
const anchored = (chat, floor) => {
    if (!chat) return {};
    let a = anchorOf(chat, floor);
    return a.i === floor ? { swipe: a.swipe, stamp: a.stamp } : {};
};
const gotValid = (chat, g) => !chat || !g || g.swipe === undefined || anchorValid({ i: g.floor, swipe: g.swipe, stamp: g.stamp }, chat);

export const beatIndex = (mod, id) => (mod.schedule || []).findIndex((b) => b.id === id);

// 进入某一幕后的场景与回合
function enter(mod, b) {
    return b ? { beat: b.id, scene: b.kind === 'fixed' ? b.scene : '', roundsLeft: b.kind === 'free' ? b.rounds : 0 } : { beat: '', scene: '', roundsLeft: 0 };
}

// 日程字段：每次自动推进前存一份，删楼、重 roll 后按顺序撤回（hist 里每条 { at: {floor,swipe,stamp}, prev: 推进前的这些字段 }）
const SCHED = ['beat', 'scene', 'roundsLeft', 'revealed', 'events', 'due', 'trail', 'pendingBranch', 'ended'];
const HIST_MAX = 40;
const pickSched = (st) => Object.fromEntries(SCHED.map((k) => [k, Array.isArray(st[k]) ? [...st[k]] : st[k]]));
const histValid = (chat, h) => !chat || !h || !h.at || anchorValid({ i: h.at.floor, swipe: h.at.swipe, stamp: h.at.stamp }, chat);

// chat 可不传（不核对锚点）。传了就把删楼、重 roll 后对不上的已获线索去掉，并把对不上的日程推进按顺序撤回
export function modState(mod, prog, chat = null) {
    let raw = (prog && prog.trpgMod) || null,
        first = enter(mod, (mod.schedule || [])[0]);
    if (!raw || typeof raw != 'object') return { got: {}, ...first, revealed: [], events: [], due: [], trail: [], pendingBranch: false, ended: false, hist: [] };
    let hist = (Array.isArray(raw.hist) ? raw.hist : []).filter((h) => h && h.prev && typeof h.prev == 'object'),
        bad = hist.findIndex((h) => !histValid(chat, h)),
        src = bad >= 0 ? { ...raw, ...hist[bad].prev } : raw;
    bad >= 0 && (hist = hist.slice(0, bad));
    let has = beatIndex(mod, src.beat) >= 0;
    return {
        got: raw.got && typeof raw.got == 'object' ? Object.fromEntries(Object.entries(raw.got).filter(([, g]) => gotValid(chat, g))) : {},
        beat: has ? src.beat : first.beat,
        scene: typeof src.scene == 'string' ? src.scene : '',
        roundsLeft: Math.max(0, Number(src.roundsLeft) || 0),
        revealed: Array.isArray(src.revealed) ? src.revealed : [],
        events: Array.isArray(src.events) ? src.events : [],
        due: Array.isArray(src.due) ? src.due : [],
        trail: Array.isArray(src.trail) ? src.trail.map(String) : [],
        pendingBranch: src.pendingBranch === true,
        ended: src.ended === true,
        hist,
    };
}

export const currentBeat = (mod, st) => (mod.schedule || []).find((b) => b.id === st.beat) || null;

// 进入某一幕（记下来路）
const go = (mod, st, b) => ({ ...st, ...enter(mod, b), trail: [...st.trail, st.beat], pendingBranch: false, events: usedEvents(mod, st) });

// 候选下一幕：只有一个直接进；多个时必须给 pick（候选之一），否则标 pendingBranch 等检测或手动选；终局或没有后继 → ended。
export function advanceBeat(mod, st, pick = '') {
    if (st.ended) return st;
    let cands = nextBeats(mod, st.beat),
        chosen = cands.find((x) => x.id === pick) || (cands.length === 1 ? cands[0] : null);
    if (chosen) return go(mod, st, chosen);
    return cands.length ? { ...st, pendingBranch: true } : { ...st, ended: true, pendingBranch: false, events: usedEvents(mod, st) };
}
// 按来路回退一幕
export function prevBeat(mod, st) {
    let trail = [...st.trail],
        id = trail.pop();
    return id && beatIndex(mod, id) >= 0 ? { ...st, ...enter(mod, (mod.schedule || []).find((b) => b.id === id)), trail, pendingBranch: false, ended: false } : st;
}

// 判定成功（或失败但文字写了「仍然得到」，或补救检定「编号-KP」成功）的线索 → { id: { floor, by:'check' } }
export function checkGot(mod, checks, chat = null) {
    let out = {};
    for (let [id, c] of moduleClueIndex(mod)) {
        let r = c.check && checks ? checks[id] : null,
            kp = checks ? checks[`${id}-KP`] : null;
        if (r && (r.ok || (c.check && c.check.fail && GOT_ANYWAY.test(c.check.fail)))) out[id] = { floor: r.at, by: 'check', ...anchored(chat, r.at) };
        else if (kp && kp.ok) out[id] = { floor: kp.at, by: 'check', ...anchored(chat, kp.at) };
    }
    return out;
}
// 已获线索：进度里记的 + 判定算出来的（同编号以进度里的为准）；st.table 是表格里已核实的（读表得到，不写进进度）
export const allGot = (mod, st, checks) => ({ ...(st.table || {}), ...checkGot(mod, checks), ...st.got });

// 日程「第几天·时段」
export const clockText = (b) => (b ? [b.day ? `第${b.day}天` : '', b.slot].filter(Boolean).join('·') : '');

// 当前幕到点的时间线事件下标：时点文字里有「第N天」且（没写时段，或写了本幕时段）；加上 KP 判成立的「情况」事件
export function dueEvents(mod, st) {
    let b = currentBeat(mod, st),
        out = [];
    (mod.timeline || []).forEach((t, i) => {
        if (st.events.includes(i)) return;
        let day = /第\s*(\d+)\s*天/.exec(t.at || ''),
            rest = (t.at || '').replace(/第\s*\d+\s*天/, '').trim(),
            hit = b && day && Number(day[1]) === b.day && (!rest || (b.slot && rest.includes(b.slot)));
        (hit || st.due.includes(i)) && out.push(i);
    });
    return out;
}
const usedEvents = (mod, st) => [...new Set([...st.events, ...dueEvents(mod, st)])];

// 还没有 at 的「情况」类事件：交给 KP 检测
export const whenEvents = (mod, st) =>
    (mod.timeline || []).map((t, i) => ({ i, when: t.when, at: t.at })).filter((x) => !x.at && x.when && !st.events.includes(x.i) && !st.due.includes(x.i));

// 本幕可去的场景：没写就是所有没有门槛的场景
export function placesOf(mod, b) {
    let all = mod.scenes || [];
    return b && b.places.length ? b.places.map((id) => moduleScene(mod, id)).filter(Boolean) : all.filter((s) => !s.gate);
}

export function clueCounts(mod, got) {
    let all = [...moduleClueIndex(mod).values()],
        key = all.filter((c) => c.nature === '关键');
    return { got: all.filter((c) => got[c.id]).length, total: all.length, keyGot: key.filter((c) => got[c.id]).length, keyTotal: key.length };
}

// 把 KP 检测结果并进进度。det = { scene, clues:[id], reveals:[信息原文], freeUsed, beatDone, events:[下标] }（已核对）
function detect(mod, st, det, { floor = 0, checks = null, chat = null } = {}) {
    let { table: _table, ...base } = st,
        next = { ...base, got: { ...checkGot(mod, checks, chat), ...st.got }, revealed: [...st.revealed], due: [...st.due] },
        index = moduleClueIndex(mod),
        viaPush = det.viaPush || [];
    for (let id of det.clues || []) {
        let c = index.get(id);
        // 带判定的线索只有被「直接给线索」推过的才能按正文直接算拿到
        c && (c.how === 'direct' || viaPush.includes(id)) && !next.got[id] && (next.got[id] = { floor, by: 'direct', ...anchored(chat, floor) });
    }
    moduleScene(mod, det.scene) && (next.scene = det.scene);
    for (let r of det.reveals || []) next.revealed.includes(r) || next.revealed.push(r);
    for (let i of det.events || []) next.events.includes(i) || next.due.includes(i) || next.due.push(i);
    let b = currentBeat(mod, next);
    if (!b || next.ended) return next;
    // 先把这一轮用上的事件记为用掉（它们已经注入过），再决定要不要换幕
    let used = usedEvents(mod, st);
    next.events = used;
    next.due = next.due.filter((i) => !used.includes(i));
    if (b.kind === 'free' && det.freeUsed) next.roundsLeft = Math.max(0, next.roundsLeft - 1);
    if ((b.kind === 'fixed' && det.beatDone) || (b.kind === 'free' && next.roundsLeft <= 0) || next.pendingBranch) return { ...advanceBeat(mod, next, det.next), events: next.events };
    return next;
}

// 并入检测结果；日程有变化（换幕、换场景、用掉回合、揭示信息、事件、分支）且知道楼层时，记下推进前的日程和楼层锚点，供删楼、重 roll 后撤回
export function applyDetection(mod, st, det, opts = {}) {
    let next = detect(mod, st, det, opts),
        at = opts.chat ? anchored(opts.chat, opts.floor ?? 0) : {},
        hist = Array.isArray(st.hist) ? st.hist : [];
    if (at.swipe !== undefined && JSON.stringify(pickSched(st)) !== JSON.stringify(pickSched(next)))
        hist = [...hist, { at: { floor: opts.floor ?? 0, ...at }, prev: pickSched(st) }].slice(-HIST_MAX);
    return { ...next, hist };
}
