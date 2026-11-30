// 跑团新结构运行时（trpg/mod/run-*.js）：纯逻辑。样本自造。
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeModule } from '../src/trpg/mod/module.js';
import { modStoryText } from '../src/trpg/mod/run-inject.js';
import { modState, advanceBeat, applyDetection } from '../src/trpg/mod/run-state.js';

const { module: mod } = normalizeModule({
    结构: '混合',
    日程: [
        { id: 'D1', 天: 1, 时段: '清晨', 类型: '固定', 场景: 'S_a', 这一幕: '家人催主角出门。' },
        { id: 'D2', 天: 1, 时段: '课后', 类型: '自由', 回合: 2, 可去: ['S_a'] },
    ],
    场景: [
        {
            id: 'S_a',
            名称: '老屋',
            描写: '一间旧屋。',
            线索: [
                { id: 'C_direct', 内容: '直接线索甲乙丙', 获取: '直接' },
                { id: 'C_check', 内容: '暗格里的日记', 获取: '检定', 检定: { 技能: '侦查', 难度: '普通', 失败: '什么也没找到' } },
            ],
        },
    ],
    时间线: [{ 时点: '第1天 清晨', 事件: '窗外传来钟声', 影响: '' }],
});
const ok = { C_check: { ok: !0, tier: '成功', die: 20, value: 60, skill: '侦查', at: 3, fresh: !0 } };
const bad = { C_check: { ok: !1, tier: '失败', die: 90, value: 60, skill: '侦查', at: 3, fresh: !0 } };

test('未获检定线索不给内容，直接线索给内容', () => {
    let text = modStoryText(mod, modState(mod, null), {}, {});
    assert.ok(text.includes('这里还有可调查的东西'));
    assert.ok(text.includes('#C_check') && text.includes('侦查'));
    assert.ok(text.includes('直接线索甲乙丙') && !text.includes('暗格里的日记'));
    assert.ok(text.includes('家人催主角出门') && text.includes('窗外传来钟声'));
});

test('判定成功才给内容，失败不给', () => {
    let st = modState(mod, null);
    assert.ok(modStoryText(mod, st, ok, {}).includes('暗格里的日记'));
    assert.ok(!modStoryText(mod, st, bad, {}).includes('暗格里的日记'));
});

test('幕推进：固定幕结束进自由幕，回合用尽停在最后一幕；直接线索需在清单内', () => {
    let st = modState(mod, null);
    st = applyDetection(mod, st, { scene: 'S_a', clues: ['C_direct', 'C_check'], beatDone: !0 }, { floor: 1 });
    assert.equal(st.beat, 'D2');
    assert.equal(st.roundsLeft, 2);
    assert.ok(st.got.C_direct && !st.got.C_check);
    assert.ok(st.events.includes(0));
    st = applyDetection(mod, st, { freeUsed: !0 }, { floor: 2 });
    assert.equal(st.roundsLeft, 1);
    st = applyDetection(mod, st, { freeUsed: !0 }, { floor: 3 });
    assert.equal(st.beat, 'D2');
    assert.equal(advanceBeat(mod, st).beat, 'D2');
});

test('同一地点不同幕：只注入已到幕的叠加内容', () => {
    let { module: m } = normalizeModule({
        日程: [
            { id: 'B1', 天: 1, 时段: '白天', 类型: '固定', 场景: 'S_x', 这一幕: '白天的事。', 变化: [{ 场景: 'S_x', 描写: '白天人来人往。', 线索: [{ id: 'C_day', 内容: '白天的账本', 获取: '直接' }] }] },
            { id: 'B2', 天: 1, 时段: '夜晚', 类型: '固定', 场景: 'S_x', 这一幕: '夜里的事。', 变化: [{ 场景: 'S_x', 描写: '夜里空无一人。', 线索: [{ id: 'C_night', 内容: '夜里的血迹', 获取: '直接' }] }] },
        ],
        场景: [{ id: 'S_x', 名称: '集市', 描写: '一处集市。' }],
    });
    let st = modState(m, null),
        t1 = modStoryText(m, st, {}, {});
    assert.ok(t1.includes('白天人来人往') && t1.includes('白天的账本'));
    assert.ok(!t1.includes('夜里空无一人') && !t1.includes('夜里的血迹'));
    let t2 = modStoryText(m, advanceBeat(m, st), {}, {});
    assert.ok(t2.includes('夜里空无一人') && t2.includes('夜里的血迹'));
    assert.ok(!t2.includes('白天人来人往') && !t2.includes('白天的账本'));
});

test('日程分支：多候选不自动进，选中后进对应幕，终局不再推进', () => {
    let { module: m } = normalizeModule({
        日程: [
            { id: 'A', 天: 1, 时段: '开始', 类型: '固定', 这一幕: '开场。', 接下来: ['B', 'C'] },
            { id: 'B', 天: 2, 时段: '甲路', 类型: '固定', 这一幕: '甲。', 条件: '玩家去了甲', 终局: true },
            { id: 'C', 天: 2, 时段: '乙路', 类型: '固定', 这一幕: '乙。', 条件: '玩家去了乙' },
        ],
        场景: [],
    });
    let st = advanceBeat(m, modState(m, null));
    assert.equal(st.beat, 'A');
    assert.ok(st.pendingBranch);
    assert.ok(modStoryText(m, st, {}, {}).includes('不要替玩家决定'));
    assert.ok(!modStoryText(m, st, {}, {}).includes('玩家去了甲'));
    st = applyDetection(m, st, { next: 'Z' }, {});
    assert.equal(st.beat, 'A');
    st = applyDetection(m, st, { next: 'B' }, {});
    assert.equal(st.beat, 'B');
    assert.deepEqual(st.trail, ['A']);
    assert.ok(modStoryText(m, st, {}, {}).includes('这是结局'));
    st = advanceBeat(m, st);
    assert.ok(st.ended && st.beat === 'B');
    assert.equal(advanceBeat(m, st).beat, 'B');
});
