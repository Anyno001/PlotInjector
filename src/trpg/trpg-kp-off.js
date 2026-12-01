// 偏离提醒（旧结构、新结构共用）：写法照大纲模式的偏离提醒。
// deps：notice、saveKp(patch)、pushTarget()（返回 { fact } 或 null，给「给点线索」用）
import { menuDialog, promptDialog, openDialog, esc } from '../ui/dom.js';
import { chatMessages } from '../host/st.js';
import { aiFloorCount, KP_LEVELS } from './trpg-kp.js';
import { kpOffText } from './trpg-kp-check.js';

// result：{ pullBack, offReason, offKind }；stage：本阶段的键（旧结构是阶段 id，新结构是当前幕 id），点「本阶段不再提醒」记进 offMuted
export function offerOffTrack({ result, stage }, deps) {
    const { notice, saveKp } = deps;
    let actions = [],
        steer = (text) => (saveKp({ push: { kind: 'steer', text, floor: aiFloorCount(chatMessages()) } }), notice.hide('kp-offtrack'));
    if (result.pullBack) {
        actions.push({ label: '按建议拉回', primary: !0, run: () => steer(result.pullBack) });
        // 预览里可能带剧透，所以单独放一个按钮；取消就把提示卡放回去
        actions.push({
            label: '先看再改（可能剧透）',
            run: async () => {
                let text = await promptDialog({ title: '按建议拉回', label: '下一轮正文会这样把剧情引回来，可以修改', value: result.pullBack, multiline: !0 });
                if (text == null || !String(text).trim()) return offerOffTrack({ result, stage }, deps);
                steer(String(text).trim());
            },
        });
    }
    result.offReason &&
        actions.push({
            label: '查看原因（可能剧透）',
            run: async () => {
                await openDialog({ title: '偏离原因', html: `<p class="pi-hint">${esc(result.offReason)}</p>` });
                offerOffTrack({ result, stage }, deps);
            },
        });
    actions.push({
        label: '给点线索',
        run: async () => {
            let target = deps.pushTarget();
            if (!target) return notice.show({ id: 'kp-offtrack', title: '眼下没有能推的线索', body: '', timeout: 4e3 });
            let pick = await menuDialog({ title: '给点线索', items: KP_LEVELS.map((x) => ({ label: x.label, value: String(x.level) })) });
            pick && (saveKp({ push: { fact: target.fact, level: Number(pick), floor: aiFloorCount(chatMessages()) } }), notice.hide('kp-offtrack'));
        },
    });
    actions.push({ label: '这次不管', run: () => notice.hide('kp-offtrack') });
    stage && actions.push({ label: '本阶段不再提醒', run: () => (saveKp({ offMuted: stage }), notice.hide('kp-offtrack')) });
    notice.show({ id: 'kp-offtrack', title: '剧情偏离模组', body: kpOffText(result.offKind), actions });
}
