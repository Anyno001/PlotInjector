import test from 'node:test';
import assert from 'node:assert/strict';
import YAML from 'yaml';
import { setYamlLib } from '../src/core/yaml.js';
setYamlLib(YAML);

import {
    WORLD_SIM_SLOT,
    addManualWorldSimItem,
    applyWorldSimCheck,
    applyWorldSimResult,
    buildWorldSimInjection,
    buildWorldSimMessages,
    checkWorldSimPayload,
    didDayAdvance,
    extractClockFromText,
    parseWorldSimReply,
    pickSimAngles,
    removeWorldSimItem,
    rollbackWorldSim,
    setWorldSimDone,
    setWorldSimKnows,
    shouldRunWorldSim,
    toggleWorldSimPin,
    worldSimState,
} from '../src/core/world-sim.js';
import { buildCheckMessages, parseCheckReply } from '../src/core/check.js';
import { buildEntries } from '../src/core/inject.js';
import { emptyProgress, resetStages } from '../src/core/progress.js';
import { newProject, normalizeSettings } from '../src/core/store.js';
import { parseOutlineText } from '../src/core/outline.js';

function sampleOutlineProject(worldSimOn = true) {
    const project = newProject('测试日常项目');
    project.setting.text = '主角和对象林砚同居，在一家设计公司上班，同事陈舟坐在邻桌。';
    project.outline.volumes = parseOutlineText(`剧情_卷一_日常:
  阶段一_普通一周:
    时间范围: 周一到周五
    AI指令: 推进日常相处。
    主线节点:
      - 名称: 周末约好见朋友
        地点: 家中
        事件: 两人商量周末安排。
`);
    project.threads = { sideOn: true, worldOn: true, worldSimOn };
    return project;
}

test('时钟解析、跨天判断与触发条件', () => {
    assert.equal(didDayAdvance('3月12日', '03月12日'), false);
    assert.equal(didDayAdvance('3月12日', '3月13日'), true);
    assert.equal(didDayAdvance('第1天', '第二天'), true);

    const c = extractClockFromText('时间：3月12日 下午14:30\n地点：公司茶水间\n正文内容');
    assert.equal(c.day, '3月12日');
    assert.equal(c.time, '下午14:30');
    assert.equal(c.place, '公司茶水间');

    const empty = worldSimState(emptyProgress('p1'));
    assert.equal(shouldRunWorldSim(empty, { floor: 2, every: 10 }).run, true);
    assert.equal(shouldRunWorldSim({ ...empty, lastSimFloor: 4, lastSimDay: '3月12日' }, { floor: 8, day: '3月12日', every: 10 }).run, false);
    assert.equal(shouldRunWorldSim({ ...empty, lastSimFloor: 4, lastSimDay: '3月12日' }, { floor: 6, day: '3月13日', every: 10 }).run, true);
    assert.equal(shouldRunWorldSim({ ...empty, lastSimFloor: 4, lastSimDay: '3月12日' }, { floor: 14, day: '3月12日', every: 10 }).run, true);
});

test('常规 2-4 楼扫描搭顺风车：更新时钟、勾选日程与插曲、推进暗流、收集苗头并保护锁定项', () => {
    let prog = emptyProgress('p1');
    prog = applyWorldSimResult(
        prog,
        {
            clock: { day: '3月12日', time: '上午10:00', place: '家中' },
            schedules: [{ who: '林砚', day: '今天', when: '下午14:00', what: '回公司处理临时需求', place: '公司', tags: ['林砚', '公司'] }],
            slices: [{ title: '物业上门检修水管', when: '白天/在家', detail: '物业师傅敲门查水阀', tags: ['家', '客厅'] }],
            ripples: [
                {
                    title: '同事私下议论你和陈舟走得近',
                    cause: '两次一起吃午饭',
                    stage: '起线',
                    who: ['茶水间同事', '陈舟'],
                    tags: ['公司', '同事', '陈舟'],
                    desc: '两个同事在茶水间小声议论。',
                    next: '可能传进部门小群。',
                    playerKnows: false,
                },
            ],
        },
        { floor: 4, sliceMode: 'normal' },
    );
    const rippleId = worldSimState(prog).ripples[0].id;
    prog = toggleWorldSimPin(prog, 'ripples', rippleId);

    const payload = checkWorldSimPayload(prog);
    assert.equal(payload.schedules.length, 1);
    assert.equal(payload.slices.length, 1);
    assert.equal(payload.ripples.length, 1);

    const msgs = buildCheckMessages(null, '【当前】\n- 卷一·阶段一', [{ index: 6, text: '下午两点林砚收拾包去公司上班，物业也敲门修完了水管。' }], null, null, null, payload);
    assert.match(msgs[0].content, /worldClock/);
    assert.match(msgs[1].content, /\[S1\] 林砚/);
    assert.match(msgs[1].content, /\[I1\] 物业上门检修水管/);

    const parsed = parseCheckReply(
        JSON.stringify({
            done: [],
            stageDone: false,
            offTrack: false,
            offReason: '',
            reason: '日常推进',
            worldClock: { day: '3月12日', time: '下午15:00', place: '公司' },
            worldDone: ['S1', 'I1'],
            worldRipples: [{ id: 'R1', stage: '淡出', desc: '没人提了' }],
            worldSeeds: ['下班时主角又顺路送陈舟去地铁站'],
        }),
    );

    const { progress: next, events } = applyWorldSimCheck(prog, payload, parsed, { floor: 6 });
    const sim = worldSimState(next);
    assert.equal(sim.schedules[0].status, 'done');
    assert.equal(sim.slices[0].status, 'done');
    assert.equal(sim.lastSliceFloor, 6);
    // 锁定的暗流不会被常规核对擅自淡出
    assert.equal(sim.ripples[0].stage, '起线');
    assert.equal(sim.seeds.length, 1);
    assert.ok(events.length >= 2);
});

test('低频世界验算：解析带思考块 JSON、保护锁定条目、拒绝新生终态、消耗苗头', () => {
    let prog = emptyProgress('p1');
    prog = addManualWorldSimItem(prog, 'schedules', { who: '林砚', what: '晚上七点带蛋糕回家' }, 2);
    const pinnedId = worldSimState(prog).schedules[0].id;

    const msgs = buildWorldSimMessages({
        setting: '设定文本',
        stageSummary: '当前阶段：阶段一',
        sim: worldSimState(prog),
        floors: [{ index: 10, text: '主角在公司茶水间听见同事笑了一声。' }],
        settings: normalizeSettings({}),
        angles: pickSimAngles([], () => 0.1),
    });
    assert.match(msgs[0].content, /反狗血/);
    assert.match(msgs[1].content, /\[锁定\]/);

    const raw = `<think>分析中</think>\n\`\`\`json\n${JSON.stringify({
        clock: { day: '3月13日', time: '上午9:30', place: '公司' },
        schedules: [{ who: '陈舟', day: '今天', when: '中午12:00', what: '约主角去楼下吃面', place: '公司楼下', tags: ['陈舟'] }],
        slices: [{ title: '快递到了前台', when: '上午', detail: '前台发消息让去拿一个大件快递。', tags: ['公司', '前台'] }],
        ripples: [
            { title: '凭空直接了结的假暗流', stage: '了结', desc: '不应被接受', outcome: '假结果' },
            { title: '部门小群传流言', stage: '发酵', who: ['同事'], tags: ['公司', '同事'], desc: '小群里有人发了偷拍背影。', next: '可能传到林砚耳边。', playerKnows: false },
        ],
    })}\n\`\`\``;

    const parsed = parseWorldSimReply(raw);
    const next = applyWorldSimResult(prog, parsed, { floor: 10, sliceMode: 'normal', angles: ['work-duty'] });
    const sim = worldSimState(next);

    // 即使模型没返回锁定条目，代码层也必须完整保留
    assert.ok(sim.schedules.some((s) => s.id === pinnedId && s.pin));
    assert.equal(sim.schedules.filter((s) => s.status === 'pending').length, 2);
    assert.equal(sim.ripples.length, 1);
    assert.equal(sim.ripples[0].title, '部门小群传流言');
    assert.equal(sim.lastSimFloor, 10);
    assert.equal(sim.lastSimDay, '3月13日');
    assert.equal(sim.seeds.length, 0);
});

test('纯代码场景筛选、冷却与防剧透注入 + 了结后果自动进入设定背景', () => {
    const projectOff = sampleOutlineProject(false);
    const projectOn = sampleOutlineProject(true);
    const settings = normalizeSettings({ worldSimSlice: 'normal' });

    let prog = emptyProgress(projectOn.id);
    prog = applyWorldSimResult(
        prog,
        {
            clock: { day: '3月12日', time: '下午14:00', place: '家中' },
            schedules: [{ who: '林砚', day: '今天', when: '下午14:30', what: '临时回公司加班', tags: ['林砚'] }],
            slices: [{ title: '物业上门检修', when: '白天在家', detail: '物业师傅敲门查水阀', tags: ['家', '客厅'] }],
            ripples: [
                {
                    title: '同事私下议论流言',
                    stage: '发酵',
                    who: ['同事'],
                    tags: ['公司', '同事'],
                    desc: '部门小群里有人私下聊起你和陈舟。',
                    next: '碰面时眼神会很微妙。',
                    playerKnows: false,
                },
            ],
        },
        { floor: 10, sliceMode: 'normal' },
    );

    // 关闭动态世界时，绝不注入 @worldsim
    const entriesOff = buildEntries(projectOff, prog, settings, { worldSim: { recentText: '在客厅和林砚说话', floor: 11 } });
    assert.equal(entriesOff.some((e) => e.slotId === WORLD_SIM_SLOT), false);

    // 在家时：命中日程和“物业上门”，未在公司所以暗流不强塞（除非刚变化<=4楼，设 floor=20 验证静默）
    const atHome = buildWorldSimInjection(prog, { recentText: '你在客厅里给林砚倒水。', floor: 20, sliceMode: 'normal' });
    assert.match(atHome, /林砚/);
    assert.match(atHome, /物业上门检修/);
    assert.doesNotMatch(atHome, /同事私下议论流言/);

    // 到了公司：命中“同事”关键词，暗流浮出并带防剧透标注；物业上门不命中公司场景所以不注入
    const atOffice = buildWorldSimInjection(prog, { recentText: '回到公司工位，旁边的同事欲言又止。', floor: 20, sliceMode: 'normal' });
    assert.match(atOffice, /同事私下议论流言/);
    assert.match(atOffice, /主角尚不知情·切勿直接点破/);
    assert.doesNotMatch(atOffice, /物业上门检修/);

    // 冷却期内，未锁定的生活插曲不会重复投放
    const cooling = { ...prog, worldSim: { ...worldSimState(prog), lastSliceFloor: 19 } };
    const cooledText = buildWorldSimInjection(cooling, { recentText: '你在客厅休息。', floor: 20, sliceMode: 'normal' });
    assert.doesNotMatch(cooledText, /物业上门检修/);

    // 暗流标为了结后，落地结果自动进设定条目的 changesText
    const rid = worldSimState(prog).ripples[0].id;
    const closed = setWorldSimDone(prog, 'ripples', rid, true);
    const entriesOn = buildEntries(projectOn, closed, settings, { worldSim: { recentText: '在客厅聊天', floor: 20 } });
    const settingEntry = entriesOn.find((e) => e.kind === 'setting');
    assert.match(settingEntry.content, /动态世界「同事私下议论流言」/);
    assert.ok(entriesOn.some((e) => e.slotId === WORLD_SIM_SLOT));
});

test('删楼/重roll 自动回退快照与重置阶段', () => {
    let prog = emptyProgress('p1');
    prog = applyWorldSimResult(
        prog,
        {
            clock: { day: '3月12日', time: '上午', place: '家' },
            schedules: [{ who: '林砚', what: '上午在家休息' }],
            slices: [],
            ripples: [],
        },
        { floor: 4 },
    );
    prog = applyWorldSimResult(
        prog,
        {
            clock: { day: '3月13日', time: '下午', place: '公司' },
            schedules: [{ who: '林砚', what: '出差去了外地' }],
            slices: [{ title: '停水通知', detail: '小区停水两小时' }],
            ripples: [],
        },
        { floor: 10 },
    );
    assert.equal(worldSimState(prog).clock.day, '3月13日');

    // 删楼退回到第 6 楼：应自动回到第 4 楼时的状态，不残留第 10 楼的“出差”和“停水”
    const rolled = rollbackWorldSim(prog, 6);
    const sim = worldSimState(rolled);
    assert.equal(sim.clock.day, '3月12日');
    assert.equal(sim.lastSimFloor, 4);
    assert.equal(sim.slices.length, 0);
    assert.equal(sim.schedules[0].what, '上午在家休息');

    // 手动改知情/删除 + 重置阶段清除 worldSim
    const withRipple = addManualWorldSimItem(rolled, 'ripples', { title: '测试暗流', desc: '现状' }, 4);
    const rId = worldSimState(withRipple).ripples[0].id;
    const known = setWorldSimKnows(withRipple, rId, true);
    assert.equal(worldSimState(known).ripples[0].playerKnows, true);
    const removed = removeWorldSimItem(known, 'ripples', rId);
    assert.equal(worldSimState(removed).ripples.length, 0);

    const reset = resetStages(rolled);
    assert.equal(reset.worldSim, undefined);
});

test('反狗血切面抽签：避开上一轮切面且不同时抽两条冲突波澜', () => {
    for (let i = 0; i < 30; i += 1) {
        const picked = pickSimAngles(['work-duty', 'home-visit']);
        assert.equal(picked.length, 2);
        assert.notEqual(picked[0].id, picked[1].id);
        assert.ok(!picked.some((p) => p.id === 'work-duty' || p.id === 'home-visit'));
        assert.ok(picked.filter((p) => p.tone === 'ripple').length <= 1);
    }
});
