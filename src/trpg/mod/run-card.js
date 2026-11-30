// 跑团新结构的执行页 KP 卡：第几天·时段·剩余回合、当前场景名、已获线索数；不显示未获线索内容。
// 外壳沿用 trpg-kp-card.js 的 pi-card，不另起样式。按钮事件挂进 kpActions（见 trpg-kp-card.js 末尾）。
import { esc, confirmDialog, menuDialog } from '../../ui/dom.js';
import { chatMessages } from '../../host/st.js';
import { trpgCheckResults } from '../trpg.js';
import { moduleScene, nextBeats } from './module.js';
import { modState, currentBeat, clockText, allGot, clueCounts, advanceBeat, prevBeat } from './run-state.js';

export function renderModRun(view, project) {
    let mod = project.trpg.module,
        prog = view.runtime.progress(),
        st = modState(mod, prog),
        b = currentBeat(mod, st),
        scene = moduleScene(mod, st.scene) || (b && b.kind === 'fixed' ? moduleScene(mod, b.scene) : null),
        n = clueCounts(mod, allGot(mod, st, trpgCheckResults(chatMessages()))),
        clock = clockText(b);
    let row = (label, text) => `<div class="pi-row"><b>${label}</b><span class="pi-meta pi-grow">${esc(text)}</span></div>`;
    return `<div class="pi-card"><h3>KP<span class="pi-spacer"></span>
        <button type="button" class="pi-btn is-sm is-ghost" data-act="mod-prev"${st.trail.length ? '' : ' disabled'} title="回到上一幕：已获线索不变">回到上一幕</button>
        ${st.ended ? '' : '<button type="button" class="pi-btn is-sm" data-act="mod-next" title="手动推进到下一幕">下一幕</button>'}</h3>
        ${st.ended ? '<p class="pi-hint"><span class="pi-badge is-ok">已到结局</span></p>' : st.pendingBranch ? '<p class="pi-hint">这一幕之后有多条走向，等待选择。</p>' : ''}
        ${b ? row('日程', `${clock}${b.kind === 'free' ? `，剩余${st.roundsLeft}个回合` : ''}`) : '<p class="pi-hint">这个模组没有日程，只有场景池，由KP按玩家行动主持。</p>'}
        ${row('当前场景', scene ? scene.name : '尚未确定')}
        ${row('已获线索', `${n.got}条${n.keyTotal ? `，关键线索${n.keyGot}/${n.keyTotal}` : ''}`)}
        <p class="pi-hint">未获线索的内容不在这里显示，避免剧透。</p></div>`;
}

const save = (view, next) => view.runtime.setProgress({ ...view.runtime.progress(), trpgMod: next }, 'trpg-mod');

export const modActions = {
    async 'mod-next'(view) {
        let mod = view.project().trpg.module,
            st = modState(mod, view.runtime.progress()),
            cands = st.ended ? [] : nextBeats(mod, st.beat),
            pick = '';
        if (cands.length > 1) {
            if (!(await confirmDialog({ title: '选择下一幕', body: '接下来会列出各条走向的时段和进入条件，属于 KP 视角，会剧透。', okLabel: '展开' }))) return;
            pick = await menuDialog({ title: '选择下一幕（会剧透）', items: cands.map((x) => ({ label: `${clockText(x) || x.id}${x.cond ? `：${x.cond}` : ''}`, value: x.id })) });
            if (!pick) return;
        }
        save(view, advanceBeat(mod, st, pick));
        view.renderBody();
    },
    'mod-prev'(view) {
        let mod = view.project().trpg.module;
        save(view, prevBeat(mod, modState(mod, view.runtime.progress())));
        view.renderBody();
    },
};
