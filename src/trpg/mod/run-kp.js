// 跑团新结构的每轮 KP 检测：触发点、模型、排队同 trpg-kp-run.js 的 run()，提示词与结果解析另写。
// 输出：当前场景、本轮拿到的直接线索（附正文原句，程序核对）、自由回合是否用掉、固定幕是否结束、是否偏离。
import { chatMessages } from '../../host/st.js';
import { requestLlm } from '../../host/llm.js';
import { resolveLlm } from '../../core/store.js';
import { trpgCheckResults } from '../trpg.js';
import { recentTwo, kpAutoOn } from '../trpg-kp-check.js';
import { moduleScene, sceneAt, nextBeats } from './module.js';
import { modState, currentBeat, clockText, applyDetection, whenEvents, placesOf } from './run-state.js';

const RETRIES = 2;
const RETRY_GAP_MS = 2e3;
const strip = (s) => String(s || '').replace(/[\s　"'“”‘’「」『』]/g, '');

// 本轮可能出现的场景：当前场景，和固定幕指定的场景（刚换幕时正文已经写到那里了）
function candidates(mod, st) {
    let b = currentBeat(mod, st),
        scenes = [...new Set([st.scene, b && b.kind === 'fixed' ? b.scene : ''])].map((id) => sceneAt(mod, id, st.beat)).filter(Boolean);
    return {
        scene: sceneAt(mod, st.scene, st.beat),
        direct: scenes.flatMap((s) => s.clues).filter((c) => !c.check && !st.got[c.id]),
        reveals: [...new Set(scenes.flatMap((s) => s.reveals))].filter((r) => !st.revealed.includes(r)),
    };
}

export function modCheckMessages({ mod, st, recent }) {
    let b = currentBeat(mod, st),
        { scene, direct, reveals } = candidates(mod, st),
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
                '8. off：正文明显偏离了模组（编了模组里没有的重要人物、地点、线索，或提前说破了真相）才写一句话说明，否则留空。玩家做了计划外的小事不算。',
                '严格输出一个 JSON，不要写别的：',
                '{"scene":"","clues":[{"id":"","quote":""}],"reveals":[{"n":1,"quote":""}],"freeRound":false,"beatDone":false,"events":[],"next":"","off":""}',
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

// 解析并核对：原句必须真在正文里；id、序号必须在清单里。返回 { scene, clues, reveals, freeUsed, beatDone, events, off }
export function parseModReply(text, { mod, st, haystack }) {
    let raw = String(text || ''),
        a = raw.indexOf('{'),
        b = raw.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('检测结果不是 JSON');
    let v;
    try {
        v = JSON.parse(raw.slice(a, b + 1));
    } catch {
        throw new Error('检测结果 JSON 无法解析');
    }
    let hay = strip(haystack),
        quoted = (q) => strip(q).length >= 4 && hay.includes(strip(q)),
        list = (x) => (Array.isArray(x) ? x.filter((i) => i && typeof i == 'object') : []),
        cand = candidates(mod, st),
        direct = new Set(cand.direct.map((c) => c.id)),
        reveals = cand.reveals,
        whens = new Set(whenEvents(mod, st).map((x) => x.i)),
        cb = currentBeat(mod, st),
        nexts = cb ? nextBeats(mod, cb.id).map((x) => x.id) : [];
    return {
        scene: typeof v.scene == 'string' ? v.scene.trim() : '',
        clues: list(v.clues).filter((c) => direct.has(String(c.id)) && quoted(c.quote)).map((c) => String(c.id)),
        reveals: list(v.reveals).filter((r) => reveals[Number(r.n) - 1] && quoted(r.quote)).map((r) => reveals[Number(r.n) - 1]),
        freeUsed: v.freeRound === !0,
        beatDone: v.beatDone === !0,
        events: (Array.isArray(v.events) ? v.events : []).map(Number).filter((i) => whens.has(i)),
        next: typeof v.next == 'string' && nexts.length > 1 && nexts.includes(v.next.trim()) ? v.next.trim() : '',
        off: typeof v.off == 'string' ? v.off.trim() : '',
    };
}

// deps：data、notice、log、getProject / getProgress / setProgress、ticket / ticketValid、setTimeout
export function createModKp(deps) {
    let running = !1,
        again = !1,
        lastKey = '';
    async function run({ floor = -1, manual = !1 } = {}) {
        let project = deps.getProject();
        if (!project || !kpAutoOn(deps.data.settings())) return null;
        if (running) return ((again = !0), null);
        let chat = chatMessages(),
            at = floor >= 0 && chat[floor] && !chat[floor].is_user ? floor : chat.length - 1,
            msg = chat[at];
        if (!msg || msg.is_user || msg.is_system) return null;
        let key = `${deps.ticket().chat}:${at}:${Number(msg.swipe_id) || 0}:${msg.send_date ?? ''}`;
        if (!manual && key === lastKey) return null;
        let mod = project.trpg.module,
            st = modState(mod, deps.getProgress()),
            t = deps.ticket();
        running = !0;
        try {
            lastKey = key;
            let recent = recentTwo(chat),
                messages = modCheckMessages({ mod, st, recent }),
                parsed = null;
            deps.log(`跑团检测（场景池）：第 ${at} 楼`);
            for (let attempt = 0; ; attempt += 1)
                try {
                    if (!deps.ticketValid(t)) return null;
                    parsed = parseModReply(await requestLlm(messages, resolveLlm(deps.data.settings(), 'check'), { timeoutMs: 12e4 }), { mod, st, haystack: `${msg.mes || ''}\n${recent.map((m) => m.text).join('\n')}` });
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
            let prog = deps.getProgress(),
                next = applyDetection(mod, modState(mod, prog), parsed, { floor: at, checks: trpgCheckResults(chatMessages()) });
            prog && deps.setProgress({ ...prog, trpgMod: next }, 'trpg-mod');
            parsed.off && deps.notice.show({ id: 'kp-offtrack', title: '剧情偏离模组', body: parsed.off, actions: [{ label: '知道了', run: () => {} }], timeout: 8e3 });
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
    return { run, reset: () => ((again = !1), (lastKey = '')) };
}
