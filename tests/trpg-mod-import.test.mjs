// 跑团新结构导入（src/trpg/mod/import-prompts.js）的纯逻辑测试。样本全部自造。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../src/trpg/mod/import-prompts.js';

const BODY = (n) => `${'这里是一段很长的描写，没有任何特别的内容。'.repeat(n)}\n\n`;
const SRC = `目录\n祠堂\n后山\n\n祠堂\n${BODY(30)}祠堂里供着一排牌位。\n\n后山\n${BODY(900)}后山的小路很陡。`;

test('按原文章节切段：目录里的同名条目不当起点；过长的场景在段落边界再切', () => {
    let r = P.splitByChapters(SRC, [
        { id: 'S_hall', name: '祠堂', from: '祠堂', to: '' },
        { id: 'S_hill', name: '后山', from: '后山', to: '' },
        { id: 'S_none', name: '地窖', from: '一个原文没有的标题', to: '' },
    ]);
    assert.deepEqual(r.missing, ['S_none']);
    assert.equal(r.scenes.length, 2);
    let [hall, hill] = r.scenes;
    assert.ok(SRC.slice(hall.start).startsWith('祠堂\n这里'));
    assert.equal(hall.end, hill.start);
    assert.ok(hill.chunks.length > 1);
    assert.ok(hill.chunks.every((c) => c.text.length <= P.SCENE_MAX));
    assert.equal(hill.chunks.map((c) => c.text).join(''), SRC.slice(hill.start, hill.end));
});

test('疑似漏判定：原文有技能名却没有对应检定的线索；有对应的不报；理智检定不报', () => {
    let scene = (skills) => ({ id: 'S_a', clues: skills.map((s) => ({ id: `C_${s}`, check: s ? { skills: [s] } : null })) });
    let text = '玩家可以进行侦查，发现地板的划痕。理智检定失败损失1D3。图书馆使用困难成功可以查到旧报纸。';
    let miss = P.suspectChecks(text, scene([null]));
    assert.equal(miss.length, 2);
    assert.ok(miss.some((p) => p.text.includes('侦查')) && miss.some((p) => p.text.includes('图书馆使用')));
    assert.equal(P.suspectChecks(text, scene(['侦察', '图书馆'])).length, 0);
    assert.equal(P.suspectChecks('请进行一次理智检定。', scene([])).length, 0);
    assert.equal(P.suspectChecks('请进行一次检定。', scene([])).length, 1);
});

test('截断识别：yaml 代码块没有闭合；闭合的读成场景', () => {
    assert.equal(P.isTruncated('```yaml\nid: S_a\n线索:\n  - id: C_1'), true);
    assert.equal(P.isTruncated('```yaml\nid: S_a\n```'), false);
    let r = P.parseChapterReply('```yaml\nid: S_a\n线索:\n  - id: C_1\n```'.slice(0, 20));
    assert.equal(r.truncated, true);
    assert.equal(r.ok, false);
});

test('变化归并：地点常驻部分按 id 拼接去重，变化挂到对应幕，线索按 id 去重；通用章节里的变化并回地点', () => {
    let places = [{ id: 'S_a', name: '祠堂' }],
        beats = [{ id: 'D1', 天: 1, 时段: '白天', 类型: '固定' }, { id: 'D2', 天: 2, 时段: '白天', 类型: '固定' }],
        clue = (id) => ({ id, 内容: id, 获取: '直接' });
    let r = P.mergeChapters(places, beats, [
        { beat: '', obj: { 地点: [{ id: 'S_a', 描写: '老祠堂。', 线索: [clue('C_1')] }], 变化: [], 切片: [] } },
        { beat: '', obj: { 地点: [{ id: 'S_a', 描写: '老祠堂。', 线索: [clue('C_1'), clue('C_2')] }], 变化: [], 切片: [] } },
        { beat: 'D2', obj: { 地点: [], 变化: [{ 场景: 'S_a', 持续: true, 描写: '牌位倒了。', 线索: [clue('C_3')] }], 切片: [] } },
    ]);
    let a = r.scenes[0];
    assert.equal(a.描写, '老祠堂。');
    assert.deepEqual(a.线索.map((c) => c.id), ['C_1', 'C_2']);
    assert.equal(r.schedule[0].变化, undefined);
    let fin = P.finalSchedule([{ id: 'D1', 接下来: ['D2'], 条件: '去祠堂', 终局: true }], r.schedule);
    assert.deepEqual(fin[0].接下来, ['D2']);
    assert.equal(fin[0].终局, true);
    assert.equal(fin[1].id, 'D2');
    assert.equal(r.schedule[1].变化.length, 1);
    assert.equal(r.schedule[1].变化[0].持续, true);
    assert.equal(r.schedule[1].变化[0].线索[0].beat, undefined);
});
