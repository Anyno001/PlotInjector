// 跑团新结构的执行页 KP 卡：第几天·时段·剩余回合、当前场景名、已获线索数；不显示未获线索内容。
// 外壳沿用 trpg-kp-card.js 的 pi-card，不另起样式。按钮事件挂进 kpActions（见 trpg-kp-card.js 末尾）。
import { esc } from '../../ui/dom.js';
import { chatMessages } from '../../host/st.js';
import { trpgCheckResults } from '../trpg.js';
import { moduleScene } from './module.js';
import { modState, currentBeat, clockText, allGot, clueCounts, advanceBeat, prevBeat, beatIndex } from './run-state.js';

export function renderModRun(view, project) {
    let mod = project.trpg.module,
        prog = view.runtime.progress(),
        st = modState(mod, prog),
        b = currentBeat(mod, st),
        scene = moduleScene(mod, st.scene) || (b && b.kind === 'fixed' ? moduleScene(mod, b.scene) : null),
        n = clueCounts(mod, allGot(mod, st, trpgCheckResults(chatMessages()))),
        i = beatIndex(mod, st.beat),
        last = i >= mod.schedule.length - 1,
        clock = clockText(b);
    let row = (label, text) => `<div class="pi-row"><b>${label}</b><span class="pi-meta pi-grow">${esc(text)}</span></div>`;
    return `<div class="pi-card"><h3>KP<span class="pi-spacer"></span>
        <button type="button" class="pi-btn is-sm is-ghost" data-act="mod-prev"${i > 0 ? '' : ' disabled'} title="回到上一幕：已获线索不变">回到上一幕</button>
        <button type="button" class="pi-btn is-sm" data-act="mod-next"${last ? ' disabled' : ''} title="手动推进到下一幕">下一幕</button></h3>
        ${b ? row('日程', `${clock}${b.kind === 'free' ? `，剩余${st.roundsLeft}个回合` : ''}`) : '<p class="pi-hint">这个模组没有日程，只有场景池，由KP按玩家行动主持。</p>'}
        ${row('当前场景', scene ? scene.name : '尚未确定')}
        ${row('已获线索', `${n.got}条${n.keyTotal ? `，关键线索${n.keyGot}/${n.keyTotal}` : ''}`)}
        <p class="pi-hint">未获线索的内容不在这里显示，避免剧透。</p></div>`;
}

const save = (view, next) => view.runtime.setProgress({ ...view.runtime.progress(), trpgMod: next }, 'trpg-mod');

export const modActions = {
    'mod-next'(view) {
        let mod = view.project().trpg.module;
        save(view, advanceBeat(mod, modState(mod, view.runtime.progress())));
        view.renderBody();
    },
    'mod-prev'(view) {
        let mod = view.project().trpg.module;
        save(view, prevBeat(mod, modState(mod, view.runtime.progress())));
        view.renderBody();
    },
};
