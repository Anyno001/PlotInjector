// 跑团项目：已结束阶段的「状态变化」接在公共设定后面注入（复用大纲模式的 changesText）。
// c = 线索运行时的 compute() 结果；没有已结束的阶段、或阶段没写状态变化，返回空串。
import { changesText } from '../core/inject.js';

// 公共设定开头的说明：设定里写着主角已知的前提（如「今年被选为蛙徒」），
// 不加说明时正文会把它当新消息写进来、反复宣布。（用户 2026-11-30，《蛙祭》）
export const TRPG_SETTING_NOTE =
    '以下是公共设定，即主角与这个世界的已知背景。主角本来就知道这些事，正文不要复述、解说，也不要当成新消息宣布；只在对话或情节用到时自然带出。眼下发生什么，以剧情注入为准。';

export function trpgSettingText(setting, c) {
    const body = [setting, trpgChangesText(c)].filter(Boolean).join('\n\n');
    return setting ? `${TRPG_SETTING_NOTE}\n\n${body}` : body;
}

export function trpgChangesText(c) {
    if (!c || !c.compiled || !c.state) return '';
    const states = {};
    for (const [id, s] of c.state.stageStates) s && s.done && (states[id] = 'done');
    return changesText(c.compiled.units, states);
}
