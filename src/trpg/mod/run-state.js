// 跑团新结构的运行时进度（纯逻辑）：progress.trpgMod = { got, scene, beat, roundsLeft, revealed, events, due }
//   got：{ 线索id: { floor, by: 'direct' | 'check' } }；scene：当前场景 id；beat：当前日程幕 id；roundsLeft：自由幕剩余回合
//   revealed：已让玩家得知的信息原文；events：已用掉的时间线事件下标；due：KP 判定「情况」已成立、还没用掉的事件下标
// 读进度不写盘：没有 trpgMod 时按日程第一幕现算。
import { moduleClueIndex, moduleScene } from './module.js';
import { GOT_ANYWAY } from '../trpg.js';

export const beatIndex = (mod, id) => (mod.schedule || []).findIndex((b) => b.id === id);

// 进入某一幕后的场景与回合
function enter(mod, b) {
    return b ? { beat: b.id, scene: b.kind === 'fixed' ? b.scene : '', roundsLeft: b.kind === 'free' ? b.rounds : 0 } : { beat: '', scene: '', roundsLeft: 0 };
}

export function modState(mod, prog) {
    let raw = (prog && prog.trpgMod) || null,
        first = enter(mod, (mod.schedule || [])[0]);
    if (!raw || typeof raw != 'object') return { got: {}, ...first, revealed: [], events: [], due: [] };
    let has = beatIndex(mod, raw.beat) >= 0;
    return {
        got: raw.got && typeof raw.got == 'object' ? raw.got : {},
        beat: has ? raw.beat : first.beat,
        scene: typeof raw.scene == 'string' ? raw.scene : '',
        roundsLeft: Math.max(0, Number(raw.roundsLeft) || 0),
        revealed: Array.isArray(raw.revealed) ? raw.revealed : [],
        events: Array.isArray(raw.events) ? raw.events : [],
        due: Array.isArray(raw.due) ? raw.due : [],
    };
}

export const currentBeat = (mod, st) => (mod.schedule || []).find((b) => b.id === st.beat) || null;

// 走到下一幕（已是最后一幕则不动）。本幕还没用掉的时间线事件一并算用掉
export function advanceBeat(mod, st) {
    let i = beatIndex(mod, st.beat),
        next = (mod.schedule || [])[i + 1];
    return next ? { ...st, ...enter(mod, next), events: usedEvents(mod, st) } : st;
}
export function prevBeat(mod, st) {
    let i = beatIndex(mod, st.beat),
        prev = (mod.schedule || [])[i - 1];
    return prev ? { ...st, ...enter(mod, prev) } : st;
}

// 判定成功（或失败但文字写了「仍然得到」）的线索 → { id: { floor, by:'check' } }
export function checkGot(mod, checks) {
    let out = {};
    for (let [id, c] of moduleClueIndex(mod)) {
        let r = c.check && checks ? checks[id] : null;
        r && (r.ok || (c.check.fail && GOT_ANYWAY.test(c.check.fail))) && (out[id] = { floor: r.at, by: 'check' });
    }
    return out;
}
// 已获线索：进度里记的 + 判定算出来的（同编号以进度里的为准）
export const allGot = (mod, st, checks) => ({ ...checkGot(mod, checks), ...st.got });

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
export function applyDetection(mod, st, det, { floor = 0, checks = null } = {}) {
    let next = { ...st, got: { ...checkGot(mod, checks), ...st.got }, revealed: [...st.revealed], due: [...st.due] },
        index = moduleClueIndex(mod);
    for (let id of det.clues || []) {
        let c = index.get(id);
        c && c.how === 'direct' && !next.got[id] && (next.got[id] = { floor, by: 'direct' });
    }
    moduleScene(mod, det.scene) && (next.scene = det.scene);
    for (let r of det.reveals || []) next.revealed.includes(r) || next.revealed.push(r);
    for (let i of det.events || []) next.events.includes(i) || next.due.includes(i) || next.due.push(i);
    let b = currentBeat(mod, next);
    if (!b) return next;
    // 先把这一轮用上的事件记为用掉（它们已经注入过），再决定要不要换幕
    let used = usedEvents(mod, st);
    next.events = used;
    next.due = next.due.filter((i) => !used.includes(i));
    if (b.kind === 'free' && det.freeUsed) next.roundsLeft = Math.max(0, next.roundsLeft - 1);
    if ((b.kind === 'fixed' && det.beatDone) || (b.kind === 'free' && next.roundsLeft <= 0)) return { ...advanceBeat(mod, next), events: next.events };
    return next;
}
