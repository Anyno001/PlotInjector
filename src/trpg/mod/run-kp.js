// 跑团新结构的每轮 KP 检测：触发点、模型、排队同 trpg-kp-run.js 的 run()，提示词与结果解析另写。
// 输出：当前场景、本轮拿到的直接线索（附正文原句，程序核对）、自由回合是否用掉、固定幕是否结束、是否偏离。
// 检测记录、偏离提醒、写表、核实沿用旧版（trpg-kp-check.js / trpg-kp-off.js / trpg-kp-run.js 的 mirrorTables），由 trpg-kp-run.js 通过 deps 传进来。
import { chatMessages } from '../../host/st.js';
import { requestLlm } from '../../host/llm.js';
import { resolveLlm } from '../../core/store.js';
import { isPlainObject } from '../../core/outline.js';
import { trpgCheckResults } from '../trpg.js';
import { aiFloorCount } from '../trpg-kp.js';
import { recentTwo, recentFloors, kpAutoOn, kpFactLabel, kpLogEntry, pushLog, KP_OFF_KINDS } from '../trpg-kp-check.js';
import { moduleScene, moduleClueIndex, sceneAt, nextBeats } from './module.js';
import { modState, currentBeat, clockText, applyDetection, whenEvents, placesOf } from './run-state.js';
import { modFailedChecks } from './run-push.js';
import { modTableGot } from './run-table.js';

const RETRIES = 2;
const RETRY_GAP_MS = 2e3;
const strip = (s) => String(s || '').replace(/[\s　"'“”‘’「」『』]/g, '');
// 重新核实时「这一幕已经演完」当作一个条件给用户勾选
export const BEAT_DONE_TEXT = '这一幕已经演完';

// 本轮可能出现的场景：当前场景，和固定幕指定的场景（刚换幕时正文已经写到那里了）。
// pushed：刚被「直接给线索」推过的带判定线索，这一轮也按直接线索判
function candidates(mod, st, pushed = []) {
    let b = currentBeat(mod, st),
        scenes = [...new Set([st.scene, b && b.kind === 'fixed' ? b.scene : ''])].map((id) => sceneAt(mod, id, st.beat)).filter(Boolean),
        has = (id) => st.got[id] || (st.table && st.table[id]);
    return {
        scene: sceneAt(mod, st.scene, st.beat),
        direct: scenes.flatMap((s) => s.clues).filter((c) => (!c.check || pushed.includes(c.id)) && !has(c.id)),
        reveals: [...new Set(scenes.flatMap((s) => s.reveals))].filter((r) => !st.revealed.includes(r)),
    };
}

// 上一轮推一把里「直接给线索」的目标（推的是下一轮，检测在正文回来之后，楼数已多一）
function pushedClues(prog, floors) {
    let p = prog && prog.trpgKp && prog.trpgKp.push;
    return p && p.kind !== 'steer' && p.level === 3 && p.fact && (p.floor === floors - 1 || p.floor === floors) ? [p.fact] : [];
}

export function modCheckMessages({ mod, st, recent, pushed = [] }) {
    let b = currentBeat(mod, st),
        { scene, direct, reveals } = candidates(mod, st, pushed),
        whens = whenEvents(mod, st),
        cands = b ? nextBeats(mod, b.id) : [],
        beat = b ? `${clockText(b)}，${b.kind === 'fixed' ? `固定幕：${b.what || ''}${moduleScene(mod, b.scene) ? `（${moduleScene(mod, b.scene).name}）` : ''}` : `自由探索，剩${st.roundsLeft}回合，可去：${placesOf(mod, b).map((s) => s.name).join('、')}`}` : '（没有日程）';
    return [
        {
            role: 'system',
            content: [
                '你是跑团模组的 KP 助手。读最近的正文，判断下面几件事。只判断，不续写。',
                '规则：',
                '1. scene：这一轮故事主要发生的场景，填「场景」列表里的编号；不确定或没变就留空。',
                '2. clues：「直接线索」里本轮在正文中真的写出来、玩家已经得知的，每条给 id 和 quote（从正文里原样抄的一句话）。抄不出原句就不要列；只是暗示、路过、没写明的不算。',
                '3. reveals：「应让玩家得知的信息」里本轮已经在正文里写明的，写序号和 quote。',
                '4. freeRound：当前是自由探索时，本轮玩家是否去调查了一个地点、用掉一个回合；不是自由探索填 false。',
                '5. beatDone：当前是固定幕时，这一幕的事情本轮是否已经演完；不是固定幕填 false。',
                '6. events：「待判断的情况」里本轮已经成立的，填序号。',
                '7. next：只在【候选的下一幕】存在、且本幕已经结束时填，写其中一个 id；还不能判断就留空。',
                '8. off：正文明显偏离了模组（编了模组里没有的重要人物、地点、线索，或提前说破了真相）才写一句玩家看得到的说明，不写具体真相，否则留空。玩家做了计划外的小事不算。偏离时 offKind 从 stray（离开了当前场景，去做模组外的事）、invent（编了模组里没有的重要人物、地点、线索）、skip（跳过了该进行的内容）、reveal（提前说破了后面的真相）里选一种，pullBack 写一小段给正文的拉回建议，只引用最近正文里已经写出来的内容，不提玩家还没得知的东西。没偏离时 offKind、pullBack 留空。',
                '严格输出一个 JSON，不要写别的：',
                '{"scene":"","clues":[{"id":"","quote":""}],"reveals":[{"n":1,"quote":""}],"freeRound":false,"beatDone":false,"events":[],"next":"","off":"","offKind":"","pullBack":""}',
            ].join('\n'),
        },
        {
            role: 'user',
            content: [
                `【最近正文】\n${recent.map((m) => `${m.user ? '玩家' : '正文'}：${m.text}`).join('\n\n') || '（没有）'}`,
                `【当前这一幕】\n${beat}`,
                scene ? `【当前场景】\n${scene.name}` : '',
                `【直接线索】\n${direct.map((c) => `- id ${c.id}：${c.content}`).join('\n') || '（没有）'}`,
                `【应让玩家得知的信息】\n${reveals.map((r, i) => `- ${i + 1}：${r}`).join('\n') || '（没有）'}`,
                `【场景】\n${mod.scenes.map((s) => `- ${s.id}：${s.name}`).join('\n') || '（没有）'}`,
                cands.length > 1 ? `【候选的下一幕】\n${cands.map((x) => `- ${x.id}：${clockText(x)}${x.cond ? `，条件：${x.cond}` : ''}`).join('\n')}` : '',
                whens.length ? `【待判断的情况】\n${whens.map((x) => `- ${x.i}：${x.when}`).join('\n')}` : '',
                mod.truth ? `【真相（只用来判断是否偏离或说破，不要写进结果）】\n${mod.truth}` : '',
            ]
                .filter(Boolean)
                .join('\n\n'),
        },
    ];
}

const jsonOf = (text) => {
    let raw = String(text || ''),
        a = raw.indexOf('{'),
        b = raw.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('检测结果不是 JSON');
    try {
        return JSON.parse(raw.slice(a, b + 1));
    } catch {
        throw new Error('检测结果 JSON 无法解析');
    }
};

// 解析并核对：原句必须真在正文里；id、序号必须在清单里。
// 返回 { scene, clues, quotes, reveals, revealQuotes, viaPush, freeUsed, beatDone, events, next, off, offKind, pullBack }
export function parseModReply(text, { mod, st, haystack, pushed = [] }) {
    let v = jsonOf(text),
        hay = strip(haystack),
        quoted = (q) => strip(q).length >= 4 && hay.includes(strip(q)),
        list = (x) => (Array.isArray(x) ? x.filter((i) => i && typeof i == 'object') : []),
        cand = candidates(mod, st, pushed),
        direct = new Set(cand.direct.map((c) => c.id)),
        reveals = cand.reveals,
        whens = new Set(whenEvents(mod, st).map((x) => x.i)),
        cb = currentBeat(mod, st),
        nexts = cb ? nextBeats(mod, cb.id).map((x) => x.id) : [],
        okClues = list(v.clues).filter((c) => direct.has(String(c.id)) && quoted(c.quote)),
        okReveals = list(v.reveals).filter((r) => reveals[Number(r.n) - 1] && quoted(r.quote)),
        offKind = typeof v.offKind == 'string' && Object.hasOwn(KP_OFF_KINDS, v.offKind.trim()) ? v.offKind.trim() : '';
    return {
        scene: typeof v.scene == 'string' ? v.scene.trim() : '',
        clues: okClues.map((c) => String(c.id)),
        quotes: Object.fromEntries(okClues.map((c) => [String(c.id), String(c.quote).trim()])),
        reveals: okReveals.map((r) => reveals[Number(r.n) - 1]),
        revealQuotes: Object.fromEntries(okReveals.map((r) => [reveals[Number(r.n) - 1], String(r.quote).trim()])),
        viaPush: okClues.map((c) => String(c.id)).filter((id) => pushed.includes(id)),
        freeUsed: v.freeRound === !0,
        beatDone: v.beatDone === !0,
        events: (Array.isArray(v.events) ? v.events : []).map(Number).filter((i) => whens.has(i)),
        next: typeof v.next == 'string' && nexts.length > 1 && nexts.includes(v.next.trim()) ? v.next.trim() : '',
        off: typeof v.off == 'string' ? v.off.trim() : '',
        offKind,
        pullBack: typeof v.pullBack == 'string' ? v.pullBack.trim() : '',
    };
}

// 重新核实的请求：读最近几楼，判直接线索、应让玩家得知的信息、固定幕是否演完
export function modRecheckMessages({ mod, st, recent, direct, reveals, fixed }) {
    return [
        {
            role: 'system',
            content: [
                '你是跑团模组的 KP 助手。玩家觉得进度卡住了，请回头读下面这几楼正文，逐条判断列出的线索、信息是不是已经在这段正文里发生过。只判断，不续写。',
                '规则：',
                '1. 只判断列出来的条目，不要判断别的，也不要补充没列出来的。',
                '2. clues、reveals 每条必须给 quote：从正文里原样抄下来的一句话作为证据；抄不出原句就不要列。只是暗示、猜测、路过、还没真正到手的不算。',
                fixed ? '3. beatDone：当前这一幕的事情在这段正文里是否已经演完。' : '3. beatDone：填 false。',
                '严格输出一个 JSON，不要写别的：',
                '{"clues":[{"id":"","quote":""}],"reveals":[{"n":1,"quote":""}],"beatDone":false}',
            ].join('\n'),
        },
        {
            role: 'user',
            content: [
                `【正文（第${recent.length ? recent[0].floor : 0}–${recent.length ? recent[recent.length - 1].floor : 0}楼）】\n${recent.map((m) => `[第${m.floor}楼] ${m.user ? '玩家' : '正文'}：${m.text}`).join('\n\n') || '（没有）'}`,
                `【直接线索】\n${direct.map((c) => `- id ${c.id}：${c.content}`).join('\n') || '（没有）'}`,
                `【应让玩家得知的信息】\n${reveals.map((r, i) => `- ${i + 1}：${r}`).join('\n') || '（没有）'}`,
                fixed ? `【当前这一幕】\n${clockText(currentBeat(mod, st))}：${currentBeat(mod, st).what || ''}` : '',
            ]
                .filter(Boolean)
                .join('\n\n'),
        },
    ];
}

// deps：data、notice、log、getProject / getProgress / setProgress、ticket / ticketValid、setTimeout、clue.opScope，
//   以及 trpg-kp-run.js 传进来的 mirrorTables、offerOffTrack、saveKp、kpOf
export function createModKp(deps) {
    let running = !1,
        again = !1,
        lastKey = '';
    const labelsOf = (project) => (isPlainObject(project.clue && project.clue.labels) ? project.clue.labels : {});
    // 读进度：删楼、重 roll 后对不上的已获线索去掉，再并上表格里已核实的
    const stateOf = (project, mod, chat) => ({ ...modState(mod, deps.getProgress(), chat), table: modTableGot(project, mod) });
    // 新拿到、还没在表格里的线索 → 写表条目
    function mirrorItems(project, mod, before, next) {
        let index = moduleClueIndex(mod),
            labels = labelsOf(project);
        return Object.keys(next.got)
            .filter((id) => !before.got[id] && !before.table[id] && index.has(id))
            .map((id) => ({ id, text: index.get(id).content, label: kpFactLabel(labels, id, index.get(id).content), create: !0 }));
    }
    async function run({ floor = -1, manual = !1 } = {}) {
        let project = deps.getProject();
        if (!project || !kpAutoOn(deps.data.settings())) return null;
        if (running) return ((again = !0), deps.log('跑团检测：上一次还没结束，结束后再检测'), null);
        let chat = chatMessages(),
            at = floor >= 0 && chat[floor] && !chat[floor].is_user ? floor : chat.length - 1,
            msg = chat[at];
        if (!msg || msg.is_user || msg.is_system) return null;
        let key = `${deps.ticket().chat}:${at}:${Number(msg.swipe_id) || 0}:${msg.send_date ?? ''}`;
        if (!manual && key === lastKey) return null;
        let mod = project.trpg.module,
            st = stateOf(project, mod, chat),
            t = deps.ticket(),
            iso0 = deps.clue.opScope().iso;
        running = !0;
        try {
            lastKey = key;
            let recent = recentTwo(chat),
                pushed = pushedClues(deps.getProgress(), aiFloorCount(chat)),
                messages = modCheckMessages({ mod, st, recent, pushed }),
                parsed = null;
            deps.log(`跑团检测（场景池）：第 ${at} 楼`);
            for (let attempt = 0; ; attempt += 1)
                try {
                    if (!deps.ticketValid(t)) return null;
                    parsed = parseModReply(await requestLlm(messages, resolveLlm(deps.data.settings(), 'check'), { timeoutMs: 12e4 }), { mod, st, pushed, haystack: `${msg.mes || ''}\n${recent.map((m) => m.text).join('\n')}` });
                    break;
                } catch (error) {
                    if (!deps.ticketValid(t) || attempt >= RETRIES) throw error;
                    await new Promise((resolve) => deps.setTimeout(resolve, RETRY_GAP_MS));
                }
            if (!deps.ticketValid(t)) return null;
            let now = chatMessages()[at];
            if (!now || now.send_date !== msg.send_date || (Number(now.swipe_id) || 0) !== (Number(msg.swipe_id) || 0)) return null;
            deps.notice.hide('checkfail');
            // 进度可能在等待期间被手动改过：以现在的为底，再并入这一轮的结果
            let chatNow = chatMessages(),
                checks = trpgCheckResults(chatNow),
                before = stateOf(project, mod, chatNow),
                prog = deps.getProgress(),
                next = applyDetection(mod, before, parsed, { floor: at, checks, chat: chatNow }),
                items = mirrorItems(project, mod, before, next),
                labels = labelsOf(project),
                labelOf = (id) => kpFactLabel(labels, id, (moduleClueIndex(mod).get(id) || {}).content),
                sc = moduleScene(mod, parsed.scene),
                kp = deps.kpOf(),
                stage = st.beat,
                muted = !!stage && kp.offMuted === stage,
                result = {
                    facts: parsed.clues.map((id) => ({ id, ok: !0, why: '', quote: parsed.quotes[id] || '', note: '' })),
                    conds: parsed.reveals.map((text) => ({ text, ok: !0, why: '', quote: parsed.revealQuotes[text] || '', note: '' })),
                    sceneName: sc ? sc.name : '',
                    offTrack: !!parsed.off,
                    offKind: parsed.offKind,
                    offReason: parsed.off,
                    pullBack: parsed.pullBack,
                };
            prog && deps.setProgress({ ...prog, trpgMod: next }, 'trpg-mod');
            // 表格是镜像，写不进去只记日志（行不存在就补建）
            let tables = items.length ? await deps.mirrorTables(items, project, t, iso0) : [];
            if (!deps.ticketValid(t)) return (deps.log('跑团检测写表后聊天或项目已切换，不再保存日志'), null);
            deps.saveKp({ log: pushLog(deps.kpOf().log, { ...kpLogEntry({ floor: at, result, labelOf, off: result.offTrack, failed: modFailedChecks(mod, before, checks) }), ...(tables.length ? { tables } : {}) }) });
            parsed.off && !muted && deps.offerOffTrack({ result, stage });
            deps.log(`跑团检测（场景池）完成：拿到 ${parsed.clues.length} 条直接线索${parsed.beatDone || parsed.freeUsed ? '，推进日程' : ''}${parsed.off ? '，偏离模组' : ''}`);
            return parsed;
        } catch (error) {
            if (deps.ticketValid(t)) {
                lastKey = '';
                deps.log(`跑团检测失败：${error.message}`);
                deps.notice.show({
                    id: 'checkfail',
                    title: '跑团检测失败',
                    body: `已自动重试${RETRIES}次：${error.message}`,
                    actions: [
                        { label: '重试', primary: !0, run: () => run({ floor: at, manual: !0 }) },
                        { label: '关闭', run: () => {} },
                    ],
                });
            }
            return null;
        } finally {
            running = !1;
            again && ((again = !1), deps.setTimeout(() => run({ floor: -1 }), 0));
        }
    }

    // 重新核实（手动「重新核实阶段」和每 N 层自动核实共用）：读最近 floors 楼，判直接线索、应得知的信息、固定幕是否演完。
    // 只判断不写入；返回 { mod: true, result, labelOf, from, to, t, iso0 } 交给 confirmRecheck 勾选；不能核实时返回 { error } 或 { empty: true }
    async function recheck({ floors = 10 } = {}) {
        let project = deps.getProject();
        if (!project) return { error: '没有启用的跑团项目' };
        if (running) return { error: '上一次检测还没结束，稍后再试' };
        let mod = project.trpg.module,
            chat = chatMessages(),
            recent = recentFloors(chat, floors);
        if (!recent.length) return { error: '聊天里还没有正文' };
        let st = stateOf(project, mod, chat),
            { direct, reveals } = candidates(mod, st),
            b = currentBeat(mod, st),
            fixed = !!b && b.kind === 'fixed' && !st.ended;
        if (!direct.length && !reveals.length && !fixed) return { empty: !0 };
        let messages = modRecheckMessages({ mod, st, recent, direct, reveals, fixed }),
            t = deps.ticket(),
            iso0 = deps.clue.opScope().iso,
            labels = labelsOf(project),
            labelOf = (id) => kpFactLabel(labels, id, (moduleClueIndex(mod).get(id) || {}).content);
        running = !0;
        deps.log(`重新核实阶段：第 ${recent[0].floor}–${recent[recent.length - 1].floor} 楼，${direct.length} 条线索、${reveals.length} 条信息`);
        try {
            let v = null,
                hay = recent.filter((m) => !m.user).map((m) => m.text).join('\n');
            for (let attempt = 0; ; attempt += 1)
                try {
                    if (!deps.ticketValid(t)) return null;
                    v = jsonOf(await requestLlm(messages, resolveLlm(deps.data.settings(), 'check'), { timeoutMs: 18e4 }));
                    break;
                } catch (error) {
                    if (!deps.ticketValid(t) || attempt >= RETRIES) throw error;
                    deps.log(`重新核实请求失败：${error.message}，${RETRY_GAP_MS / 1e3} 秒后第 ${attempt + 1} 次重试`);
                    await new Promise((resolve) => deps.setTimeout(resolve, RETRY_GAP_MS));
                }
            if (!deps.ticketValid(t)) return null;
            let h = strip(hay),
                quoted = (q) => strip(q).length >= 4 && h.includes(strip(q)),
                list = (x) => (Array.isArray(x) ? x.filter((i) => i && typeof i == 'object') : []),
                cl = list(v.clues),
                rv = list(v.reveals),
                result = {
                    facts: direct.map((c) => {
                        let r = cl.find((x) => String(x.id) === c.id),
                            ok = !!r && quoted(r.quote);
                        return { id: c.id, ok, why: '', quote: ok ? String(r.quote).trim() : '', note: ok ? '' : r ? '给出的原句在正文里找不到' : '正文里没有拿到' };
                    }),
                    conds: [
                        ...reveals.map((text, i) => {
                            let r = rv.find((x) => Number(x.n) === i + 1),
                                ok = !!r && quoted(r.quote);
                            return { text, ok, why: '', quote: ok ? String(r.quote).trim() : '', note: ok ? '' : '还没得知' };
                        }),
                        ...(fixed ? [{ text: BEAT_DONE_TEXT, ok: v.beatDone === !0, why: '', quote: '', note: v.beatDone === !0 ? '' : '还没演完' }] : []),
                    ],
                    sceneName: '',
                };
            return { mod: !0, result, labelOf, from: recent[0].floor, to: recent[recent.length - 1].floor, t, iso0 };
        } finally {
            running = !1;
            again && ((again = !1), deps.setTimeout(() => run({ floor: -1 }), 0));
        }
    }

    // 写入用户勾选的核实结果：pick = { facts: [线索 id], conds: [信息原文或「这一幕已经演完」] }
    async function applyRecheck(r, pick) {
        let project = deps.getProject();
        if (!r || !project || !deps.ticketValid(r.t)) return null;
        let mod = project.trpg.module,
            chat = chatMessages(),
            facts = new Set(pick.facts || []),
            condSet = new Set(pick.conds || []),
            before = stateOf(project, mod, chat),
            okFacts = r.result.facts.filter((f) => f.ok && facts.has(f.id)).map((f) => f.id),
            okReveals = r.result.conds.filter((x) => x.ok && x.text !== BEAT_DONE_TEXT && condSet.has(x.text)).map((x) => x.text),
            beatDone = r.result.conds.some((x) => x.ok && x.text === BEAT_DONE_TEXT) && condSet.has(BEAT_DONE_TEXT),
            checks = trpgCheckResults(chat),
            next = applyDetection(mod, before, { clues: okFacts, reveals: okReveals, beatDone }, { floor: r.to, checks, chat }),
            items = mirrorItems(project, mod, before, next),
            prog = deps.getProgress();
        prog && deps.setProgress({ ...prog, trpgMod: next }, 'trpg-mod');
        let tables = items.length ? await deps.mirrorTables(items, project, r.t, r.iso0) : [];
        if (!deps.ticketValid(r.t)) return null;
        // 日志里只把真正写入的算通过
        let applied = {
            ...r.result,
            facts: r.result.facts.map((f) => (f.ok && !facts.has(f.id) ? { ...f, ok: !1, note: '没选写入' } : f)),
            conds: r.result.conds.map((x) => (x.ok && !condSet.has(x.text) ? { ...x, ok: !1, note: '没选写入' } : x)),
        };
        deps.saveKp({ log: pushLog(deps.kpOf().log, { ...kpLogEntry({ floor: r.to, result: applied, labelOf: r.labelOf, off: !1 }), recheck: r.from, ...(tables.length ? { tables } : {}) }) });
        deps.log(`重新核实写入：${okFacts.length} 条线索、${okReveals.length + (beatDone ? 1 : 0)} 个条件`);
        return { facts: okFacts.length, conds: okReveals.length + (beatDone ? 1 : 0) };
    }

    // 清空 KP 记录：撤销按正文判的直接线索（掷骰得到的由聊天重算，不动）
    function clearDetected() {
        let prog = deps.getProgress(),
            raw = prog && prog.trpgMod,
            got = (raw && raw.got) || {},
            keep = Object.fromEntries(Object.entries(got).filter(([, g]) => !g || g.by !== 'direct')),
            n = Object.keys(got).length - Object.keys(keep).length;
        n && deps.setProgress({ ...prog, trpgMod: { ...raw, got: keep } }, 'trpg-mod');
        lastKey = '';
        return n;
    }
    return { run, recheck, applyRecheck, clearDetected, reset: () => ((again = !1), (lastKey = '')) };
}
