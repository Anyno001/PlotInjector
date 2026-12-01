// 跑团新结构的「判定」区块数据（trpgCheckBoard 的新结构版）：行的形状同旧版，交给 trpg-check-card.js 的 checkSectionHtml 画。
// 线索来自模组场景里带 check 的线索；未获线索只给技能和难度，不给内容。
import { GOT_ANYWAY } from '../trpg.js';
import { checkWhat, checkProblems, aiFloorsSince, NUDGE_FLOORS } from '../trpg-check-board.js';
import { kpFactLabel } from '../trpg-kp-check.js';
import { moduleClues, moduleScene, sceneAt } from './module.js';
import { currentBeat } from './run-state.js';

const rollText = (r, hidden) => (hidden ? '已掷' : r.die != null ? `1D100=${r.die}${r.value ? `/${r.value}` : ''}` : r.tier);

// st：modState（可带 table）；checks：trpgCheckResults(chat)
export function modCheckBoard({ mod, st, checks, labels = {}, messages = null }) {
    let b = currentBeat(mod, st),
        open = new Set([st.scene, b && b.kind === 'fixed' ? b.scene : ''].filter(Boolean)),
        here = new Set([...open].flatMap((id) => (sceneAt(mod, id, st.beat) || { clues: [] }).clues.map((c) => c.id))),
        requests = (checks && checks.requests) || [],
        rows = [],
        known = new Set(moduleClues(mod).map((c) => c.id));
    for (let c of moduleClues(mod)) {
        if (!c.check || !c.id) continue;
        let r = checks ? checks[c.id] : null,
            kp = checks ? checks[`${c.id}-KP`] : null,
            asked = requests.some((q) => q.code === c.id),
            confirmed = !!(st.got[c.id] || (st.table && st.table[c.id]));
        // 这一幕还没到的场景里、也没有任何检定痕迹的不列（列出来就是剧透）
        if (!here.has(c.id) && !r && !asked && !confirmed) continue;
        let status = r ? (r.ok ? 'ok' : 'fail') : asked ? 'roll' : confirmed ? 'got' : 'wait',
            anyway = !!(c.check.fail && GOT_ANYWAY.test(c.check.fail)),
            rescued = !!(kp && kp.ok),
            reveal = status === 'ok' || (status === 'fail' && (anyway || rescued)),
            clue = confirmed ? 'confirmed' : reveal ? 'pending' : '',
            skill = r ? r.skill : c.check.skills.join('/'),
            level = r ? r.level : c.check.level,
            nudge = '';
        if (messages && reveal && !confirmed) {
            let rolledAt = Math.max(r ? r.at : -1, rescued ? kp.at : -1);
            rolledAt >= 0 && aiFloorsSince(messages, rolledAt, false) >= NUDGE_FLOORS && (nudge = 'unconfirmed');
        }
        let sc = moduleScene(mod, c.scene);
        rows.push({
            skill,
            nudge,
            fact: c.id,
            node: sc ? sc.name : '',
            what: checkWhat(skill, level),
            hidden: !!c.check.hidden,
            status,
            roll: r ? rollText(r, c.check.hidden) : '',
            anyway,
            kp: kp ? { ok: kp.ok, roll: rollText(kp, c.check.hidden) } : null,
            // 标签只在拿到线索之后给
            label: confirmed || status === 'ok' || rescued ? kpFactLabel(labels, c.id, c.content) : '',
            clue,
            done: confirmed && status !== 'wait' && status !== 'roll',
        });
    }
    return { rows, problems: checkProblems(checks, known) };
}
