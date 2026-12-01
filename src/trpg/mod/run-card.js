// 跑团新结构的执行页 KP 卡：第几天·时段·剩余回合、当前场景名、已获线索数；不显示未获线索内容。
// 外壳沿用 trpg-kp-card.js 的 pi-card，不另起样式。按钮事件挂进 kpActions（见 trpg-kp-card.js 末尾）。
// 「卡住了吗」三档推一把、上轮检测、对照剧本沿用旧版 KP 卡的写法，线索和进度换成新结构的。
import { esc, confirmDialog, menuDialog } from '../../ui/dom.js';
import { ICONS } from '../../ui/styles.js';
import { ask, runTask } from '../../ui/ai.js';
import { chatMessages, toast } from '../../host/st.js';
import { trpgCheckResults } from '../trpg.js';
import { KP_LEVELS, KP_STUCK_ROUNDS, aiFloorCount, stuckMessages, parseStuckReply } from '../trpg-kp.js';
import { steerResultHtml } from '../trpg-steer.js';
import { lastCheckHtml } from '../trpg-kp-log-ui.js';
import { moduleScene, nextBeats } from './module.js';
import { modState, currentBeat, clockText, allGot, clueCounts, advanceBeat, prevBeat } from './run-state.js';
import { modPushTarget, modKpContext } from './run-push.js';
import { modTableGot } from './run-table.js';
import { modCheckBoard } from './run-check.js';
import { checkSectionHtml } from '../trpg-check-card.js';

// 「卡住了吗」的结果只留在内存里，换项目就丢
let shown = null;

const BADGE = { ok: ['is-ok', '顺利进行'], loop: ['is-warn', '在打转'], bad: ['is-warn', '卡住了'] };
const AI_LEVEL = { 顺利进行: 'ok', 在打转: 'loop', 卡住了: 'bad' };

const kpState = (view) => (view.runtime.progress() || {}).trpgKp || {};
const saveKp = (view, patch) => {
    let prog = view.runtime.progress();
    view.runtime.setProgress({ ...prog, trpgKp: { ...(prog.trpgKp || {}), ...patch } }, 'trpg-kp');
};

export function renderModRun(view, project) {
    let mod = project.trpg.module,
        prog = view.runtime.progress(),
        chat = chatMessages(),
        st = { ...modState(mod, prog, chat), table: modTableGot(project, mod) },
        b = currentBeat(mod, st),
        scene = moduleScene(mod, st.scene) || (b && b.kind === 'fixed' ? moduleScene(mod, b.scene) : null),
        checks = trpgCheckResults(chat),
        n = clueCounts(mod, allGot(mod, st, checks)),
        clock = clockText(b),
        floors = aiFloorCount(chat),
        kp = kpState(view),
        // 已获线索数变了（多了或少了）就重新计轮数；放到渲染之后再写，避免渲染中途触发重绘
        pulseOk = kp.pulse && kp.pulse.facts === n.got;
    pulseOk ||
        Promise.resolve().then(() => {
            let now = kpState(view).pulse;
            (!now || now.facts !== n.got) && saveKp(view, { pulse: { facts: n.got, floor: floors } });
        });
    let stuck = pulseOk ? floors - kp.pulse.floor : 0,
        push = kp.push && kp.push.floor === floors ? kp.push : null,
        pushLabel = push ? (push.kind === 'steer' ? '按建议拉回' : (KP_LEVELS.find((x) => x.level === push.level) || {}).label) : '',
        // 结果只对当时那一楼有效：聊天往下走了就不再显示
        mine = shown && shown.projectId === project.id && shown.floor === floors ? shown : null,
        thinking = !!view.busy['kp-health'],
        ai = mine && mine.ai,
        level = mine ? (ai && AI_LEVEL[ai.verdict]) || 'ok' : 'ok',
        spoils = (ai && ai.spoil) || [],
        advice = ai && ai.advice;
    let row = (label, text) => `<div class="pi-row"><b>${label}</b><span class="pi-meta pi-grow">${esc(text)}</span></div>`;
    return `<div class="pi-card"><h3>KP<span class="pi-spacer"></span>
        <button type="button" class="pi-btn is-sm is-ghost" data-act="mod-prev"${st.trail.length ? '' : ' disabled'} title="回到上一幕：已获线索不变">回到上一幕</button>
        ${st.ended ? '' : '<button type="button" class="pi-btn is-sm" data-act="mod-next" title="手动推进到下一幕">下一幕</button>'}
        <button type="button" class="pi-btn is-sm is-ghost" data-act="mod-health" title="让 AI 读最近的正文，判断是不是卡住了，并可以推一把；只给结论，展开才剧透">卡住了吗</button>
        ${thinking ? '<span class="pi-spin"></span>' : `<button type="button" class="pi-icon-btn" data-act="kp-menu" title="更多" aria-label="更多">${ICONS.more}</button>`}</h3>
        ${st.ended ? '<p class="pi-hint"><span class="pi-badge is-ok">已到结局</span></p>' : st.pendingBranch ? '<p class="pi-hint">这一幕之后有多条走向，等待选择。</p>' : ''}
        ${b ? row('日程', `${clock}${b.kind === 'free' ? `，剩余${st.roundsLeft}个回合` : ''}`) : '<p class="pi-hint">这个模组没有日程，只有场景池，由KP按玩家行动主持。</p>'}
        ${row('当前场景', scene ? scene.name : '尚未确定')}
        ${row('已获线索', `${n.got}条${n.keyTotal ? `，关键线索${n.keyGot}/${n.keyTotal}` : ''}`)}
        <p class="pi-hint">未获线索的内容不在这里显示，避免剧透。</p>
        ${checkSectionHtml(modCheckBoard({ mod, st, checks, labels: (project.clue && project.clue.labels) || {}, messages: chat }))}${lastCheckHtml(kp)}${steerResultHtml(project)}
        ${view.busy['kp-verify'] ? '<p class="pi-hint"><span class="pi-badge">核实中</span> KP 正在读最近的正文，重新判断线索、信息和这一幕有没有演完…</p>' : ''}
        ${
            mine
                ? `<p class="pi-hint">${thinking ? '<span class="pi-badge">判断中</span>' : `<span class="pi-badge ${BADGE[level][0]}">${BADGE[level][1]}</span>`} ${esc(
                      ai && ai.plain.length ? ai.plain.join('；') : thinking ? 'AI 正在读最近的正文…' : mine.aiError ? `AI 判断失败（${mine.aiError}）。` : ai ? 'AI 没有给出说明。' : '',
                  )}${spoils.length && !thinking ? ` <button type="button" class="pi-btn is-sm is-ghost" data-act="mod-spoil">${mine.open ? '收起' : '展开（会剧透）'}</button>` : ''}${
                      thinking ? '' : ' <button type="button" class="pi-btn is-sm is-ghost" data-act="mod-health-clear">清除</button>'
                  }</p>${mine.open && !thinking ? spoils.map((t) => `<p class="pi-hint">${esc(t)}</p>`).join('') : ''}${advice && advice !== '不用推' && !push ? `<p class="pi-hint">AI 建议：${esc(advice)}</p>` : ''}${
                      mine.fact && !push && !thinking
                          ? `<div class="pi-tools is-c3">${KP_LEVELS.map((x) => `<button type="button" class="pi-btn is-sm${advice === x.label ? ' is-primary' : ''}" data-act="mod-push" data-level="${x.level}">${esc(x.label)}</button>`).join('')}</div>`
                          : mine.fact || push ? '' : '<p class="pi-hint">眼下没有能推的线索。</p>'
                  }`
                : ''
        }
        ${push ? `<p class="pi-hint">下一轮：${esc(pushLabel)} <button type="button" class="pi-btn is-sm is-ghost" data-act="kp-cancel">取消</button></p>` : ''}
        ${stuck >= KP_STUCK_ROUNDS && !push ? `<p class="pi-hint is-warn">已经${stuck}轮没拿到新线索。</p>` : ''}</div>`;
}

const save = (view, next) => view.runtime.setProgress({ ...view.runtime.progress(), trpgMod: next }, 'trpg-mod');

export const modActions = {
    async 'mod-next'(view) {
        let mod = view.project().trpg.module,
            st = modState(mod, view.runtime.progress(), chatMessages()),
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
        save(view, prevBeat(mod, modState(mod, view.runtime.progress(), chatMessages())));
        view.renderBody();
    },
    // 「卡住了吗」：AI 读最近的正文判断（旧版没有推演，新结构只有这一步）
    async 'mod-health'(view) {
        if (view.busy['kp-health']) return;
        let project = view.project(),
            ctx = modKpContext(project, view.runtime.progress(), chatMessages()),
            target = modPushTarget(project.trpg.module, ctx.st, trpgCheckResults(chatMessages())),
            mine = { projectId: view.projectId, floor: aiFloorCount(chatMessages()), fact: target ? target.fact : '', open: !1, ai: null, aiError: '' };
        shown = mine;
        try {
            let reply = await runTask(view, 'kp-health', () => ask(view, 'outline', stuckMessages({ ...ctx, health: [] })));
            if (reply == null || shown !== mine) return;
            mine.ai = parseStuckReply(reply);
            mine.ai.verdict || (mine.aiError = '没有认出结论');
        } catch (error) {
            shown === mine && (mine.aiError = (error && error.message) || String(error));
        }
        view.renderBody();
    },
    'mod-health-clear'(view) {
        ((shown = null), view.renderBody());
    },
    'mod-spoil'(view) {
        (shown && (shown.open = !shown.open), view.renderBody());
    },
    // 推的目标按点击时重新选（体检之后可能已经拿到了那条线索）
    'mod-push'(view, target) {
        let project = view.project(),
            st = { ...modState(project.trpg.module, view.runtime.progress(), chatMessages()), table: modTableGot(project, project.trpg.module) },
            t = modPushTarget(project.trpg.module, st, trpgCheckResults(chatMessages()));
        if (!t) return (toast('info', '眼下没有能推的线索。'), view.renderBody());
        (saveKp(view, { push: { fact: t.fact, level: Number(target.dataset.level), floor: aiFloorCount(chatMessages()) } }), view.renderBody());
    },
};
