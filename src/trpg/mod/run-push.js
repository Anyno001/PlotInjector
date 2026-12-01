// 跑团新结构的 KP 推一把：kpFind / kpPushTarget / kpInject 的新结构版（线索来自场景 clues，进度读 trpgMod）。
// 文案直接用 trpg-kp.js 的 kpPushLines；这里只换「查线索」和「选推的目标」。
import { splitBlocks } from '../../core/setting.js';
import { KP_BLOCK, trpgCheckResults } from '../trpg.js';
import { moduleClueIndex, moduleScene, sceneAt } from './module.js';
import { kpPushLines } from '../trpg-kp.js';
import { currentBeat, clockText, placesOf, allGot, modState } from './run-state.js';
import { modTableGot } from './run-table.js';

// 设定里的「KP规则」分块（导入时整理的机制、理智检定、随机表、NPC 数据等），取法同 trpg-timeline.js 的 parseTimeline
export function kpRulesBlock(settingText) {
    let block = splitBlocks(settingText).find((b) => b.title === KP_BLOCK && !b.cont);
    return block ? block.text.trim() : '';
}

// 「卡住了吗」「对照剧本」给模型看的作者视角材料（steerContext 的新结构版）：
// { recent, stage, rules, facts, pending }；stage 含未获线索内容和真相，只给模型，不进界面
export function modKpContext(project, prog, chat) {
    let mod = project.trpg.module,
        st = { ...modState(mod, prog, chat), table: modTableGot(project, mod) },
        got = allGot(mod, st, trpgCheckResults(chat)),
        b = currentBeat(mod, st),
        scene = sceneAt(mod, st.scene, st.beat) || (b && b.kind === 'fixed' ? sceneAt(mod, b.scene, st.beat) : null),
        index = moduleClueIndex(mod),
        stage = [
            b ? `当前日程：${clockText(b)}。${b.kind === 'fixed' ? `固定幕：${b.what || ''}` : `自由探索，剩${st.roundsLeft}回合，可去：${placesOf(mod, b).map((s) => s.name).join('、')}`}` : '',
            scene ? `当前场景：${scene.name}\n${scene.desc || scene.entry || ''}` : '',
            scene && scene.clues.length ? `这里的线索：\n${scene.clues.map((c) => `- ${c.content}${c.check ? `（需要${c.check.skills.join('、')}检定）` : ''}${got[c.id] ? '（已得知）' : ''}`).join('\n')}` : '',
            scene && scene.reveals.length ? `应让玩家得知：\n${scene.reveals.map((r) => `- ${r}`).join('\n')}` : '',
            mod.truth ? `真相：${mod.truth}` : '',
        ]
            .filter(Boolean)
            .join('\n');
    return {
        recent: (chat || [])
            .filter((m) => m && !m.is_system && String(m.mes || '').trim())
            .slice(-6)
            .map((m) => ({ user: !!m.is_user, text: m.mes })),
        stage,
        rules: kpRulesBlock(project.setting && project.setting.text),
        facts: Object.keys(got).filter((id) => index.has(id)).map((id) => index.get(id).content),
        pending: ((scene && scene.clues) || []).filter((c) => !got[c.id]).map((c) => ({ fact: c.id, node: scene.name, text: c.content })),
        st,
    };
}

// 线索 id → { discovery, node }，形状同 kpFind，kpPushLines 直接吃
export function modFind(mod, id) {
    let clue = moduleClueIndex(mod).get(id);
    if (!clue) return null;
    let scene = moduleScene(mod, clue.scene);
    return { clue, discovery: { text: clue.content, check: clue.check, record: '' }, node: { item: { 地点: scene ? scene.name : '', 入口: scene ? scene.entry : '' } } };
}

// 选一条要推的线索：当前场景里还没拿到的，关键线索优先；没有当前场景就看这一幕能去的地点。返回 { fact } 或 null
export function modPushTarget(mod, st, checks) {
    let got = allGot(mod, st, checks),
        b = currentBeat(mod, st),
        ids = st.scene ? [st.scene] : b && b.kind === 'fixed' && b.scene ? [b.scene] : placesOf(mod, b).map((s) => s.id),
        pending = ids.flatMap((id) => (sceneAt(mod, id, st.beat) || { clues: [] }).clues).filter((c) => c.id && !got[c.id]),
        pick = pending.find((c) => c.nature === '关键') || pending[0];
    return pick ? { fact: pick.id } : null;
}

// 已开放的场景里掷过但判定没成功、线索还没到手的带判定线索（给上轮检测标「判定没成功」用，同 kpFailedChecks）：[线索 id]
export function modFailedChecks(mod, st, checks) {
    let got = allGot(mod, st, checks),
        b = currentBeat(mod, st),
        ids = [...new Set([st.scene, b && b.kind === 'fixed' ? b.scene : ''].filter(Boolean))];
    return ids
        .flatMap((id) => (sceneAt(mod, id, st.beat) || { clues: [] }).clues)
        .filter((c) => c.check && checks && checks[c.id] && !got[c.id])
        .map((c) => c.id);
}

// 推一把、拉回、刚掷出的补救检定 → 追加给正文的行。返回 { lines, revealed: [线索 id] }；revealed 是这一轮会写出内容的
export function modKpLines({ mod, st, checks, settings, push, floors }) {
    let lines = [],
        revealed = [],
        seen = new Set(),
        got = allGot(mod, st, checks),
        add = (p) => {
            let hit = modFind(mod, p.fact);
            // 补救检定刚掷成功时线索已算拿到，但内容还要在这一轮写出来，所以刚掷出的不跳过
            if (!hit || seen.has(p.fact) || (got[p.fact] && !(checks && checks[`${p.fact}-KP`] && checks[`${p.fact}-KP`].fresh))) return;
            let r = kpPushLines(p, hit.discovery, hit.node, checks, settings);
            lines.push(...r.lines);
            r.reveal && revealed.push(p.fact);
            seen.add(p.fact);
        };
    if (push && push.floor === floors) {
        if (push.kind === 'steer') String(push.text || '').trim() && lines.push(`KP 拉回（只管这一轮）：${String(push.text).trim()}`);
        else add(push);
    }
    for (let [code, r] of Object.entries(checks || {})) r.fresh && /-KP$/.test(code) && add({ fact: code.slice(0, -3), level: 2 });
    return { lines, revealed };
}
