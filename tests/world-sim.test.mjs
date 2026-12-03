import test from 'node:test';
import assert from 'node:assert/strict';
import YAML from 'yaml';
import { setYamlLib } from '../src/core/yaml.js';
setYamlLib(YAML);

import {
    MAX_SCHEDULES_PER_CHAR,
    WORLD_SIM_SLOT,
    addManualWorldSimItem,
    applyWorldSimCheck,
    applyWorldSimResult,
    buildWorldSimInjection,
    buildWorldSimMessages,
    checkWorldSimPayload,
    didDayAdvance,
    extractClockFromText,
    groupSchedulesByChar,
    parseWorldSimReply,
    pickSimAngles,
    removeWorldSimItem,
    rollbackWorldSim,
    selectWorldSimForInject,
    setWorldSimDone,
    setWorldSimKnows,
    setWorldSimReachOut,
    setWorldSimScheduleStatus,
    shouldRunWorldSim,
    toggleWorldSimForceInject,
    toggleWorldSimPin,
    upsertWorldSimProfile,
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

test('常规 2-4 楼扫描搭顺风车：更新时钟、勾选日程/主动联系/插曲、推进暗流、收集苗头并保护锁定项', () => {
    let prog = emptyProgress('p1');
    prog = applyWorldSimResult(
        prog,
        {
            clock: { day: '3月12日', time: '上午10:00', place: '家中' },
            profiles: [
                {
                    who: '林砚',
                    aliases: ['阿砚'],
                    busy: '准备下午的客户提案',
                    want: '想提醒主角今晚记得带钥匙',
                    reachOut: true,
                    reachNote: '发微信问主角今晚几点的车回来',
                },
            ],
            schedules: [{ who: '林砚', day: '今天', when: '下午14:00', what: '回公司处理临时需求', place: '公司', status: 'ongoing' }],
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
    assert.equal(payload.reachOuts.length, 1);
    assert.equal(payload.slices.length, 1);
    assert.equal(payload.ripples.length, 1);

    const msgs = buildCheckMessages(
        null,
        '【当前】\n- 卷一·阶段一',
        [{ index: 6, text: '下午两点林砚收拾包去公司上班并给主角发了微信，物业也敲门修完了水管。' }],
        null,
        null,
        null,
        payload,
    );
    assert.match(msgs[0].content, /worldClock/);
    assert.match(msgs[1].content, /\[S1\] 林砚/);
    assert.match(msgs[1].content, /\[C1\] 林砚/);
    assert.match(msgs[1].content, /\[I1\] 物业上门检修水管/);

    const parsed = parseCheckReply(
        JSON.stringify({
            done: [],
            stageDone: false,
            offTrack: false,
            offReason: '',
            reason: '日常推进',
            worldClock: { day: '3月12日', time: '下午15:00', place: '公司' },
            worldDone: ['S1', 'C1', 'I1'],
            worldRipples: [{ id: 'R1', stage: '淡出', desc: '没人提了' }],
            worldSeeds: ['下班时主角又顺路送陈舟去地铁站'],
        }),
    );

    const { progress: next, events } = applyWorldSimCheck(prog, payload, parsed, { floor: 6 });
    const sim = worldSimState(next);
    assert.equal(sim.schedules[0].status, 'done');
    assert.equal(sim.profiles[0].reachOut, false);
    assert.equal(sim.lastReachFloor, 6);
    assert.equal(sim.slices[0].status, 'done');
    assert.equal(sim.lastSliceFloor, 6);
    // 锁定的暗流不会被常规核对擅自淡出
    assert.equal(sim.ripples[0].stage, '起线');
    assert.equal(sim.seeds.length, 1);
    assert.ok(events.length >= 3);
});

test('按角色分类日程且每个角色严格只保留最新 3 条（含后台推进、锁定保护与未提及角色留存）', () => {
    let prog = emptyProgress('p1');
    prog = applyWorldSimResult(
        prog,
        {
            clock: { day: '3月12日', time: '上午10:00', place: '家中' },
            schedules: [
                { who: '林砚', day: '今天', when: '上午09:00', what: '早会复盘', status: 'done' },
                { who: '林砚', day: '今天', when: '上午10:00', what: '在会议室改方案', status: 'ongoing' },
                { who: '林砚', day: '今天', when: '下午15:00', what: '见客户', status: 'pending' },
                { who: '林砚', day: '今天', when: '晚上19:00', what: '去超市买菜', status: 'pending' },
                { who: '陈舟', day: '今天', when: '上午10:30', what: '在旧书店查资料', place: '旧书店', status: 'ongoing' },
            ],
        },
        { floor: 4 },
    );

    let sim = worldSimState(prog);
    let groups = groupSchedulesByChar(sim.schedules, sim.profiles);
    const lin = groups.find((g) => g.who === '林砚');
    const chen = groups.find((g) => g.who === '陈舟');
    assert.equal(lin.items.length, MAX_SCHEDULES_PER_CHAR);
    assert.equal(chen.items.length, 1);
    // 林砚超过 3 条时，最旧的 done 被裁掉，保留进行中 + 2 条计划中
    assert.equal(lin.items.some((x) => x.what === '早会复盘'), false);

    // 下一轮验算只更新林砚，不提陈舟 -> 陈舟在后台原样保留；林砚新增后仍严格 <= 3 条
    prog = applyWorldSimResult(
        prog,
        {
            clock: { day: '3月12日', time: '晚上20:00', place: '家中' },
            schedules: [
                { who: '林砚', day: '今天', when: '下午15:00', what: '见完客户回来', status: 'done' },
                { who: '林砚', day: '今天', when: '晚上20:00', what: '在超市挑水果', place: '生鲜超市', status: 'ongoing' },
                { who: '林砚', day: '明天', when: '上午09:30', what: '去总部汇报', status: 'pending' },
            ],
        },
        { floor: 10 },
    );
    sim = worldSimState(prog);
    groups = groupSchedulesByChar(sim.schedules, sim.profiles);
    assert.equal(groups.find((g) => g.who === '林砚').items.length, 3);
    assert.equal(groups.find((g) => g.who === '陈舟').items.length, 1);

    // 手动连续为同一角色添加第 4 条，依然严格只保留最新 3 条
    prog = addManualWorldSimItem(prog, 'schedules', { who: '苏晴', what: '第1条', status: 'pending' }, 10);
    prog = addManualWorldSimItem(prog, 'schedules', { who: '苏晴', what: '第2条', status: 'pending' }, 10);
    prog = addManualWorldSimItem(prog, 'schedules', { who: '苏晴', what: '第3条', status: 'pending' }, 10);
    prog = addManualWorldSimItem(prog, 'schedules', { who: '苏晴', what: '第4条', status: 'pending' }, 10);
    const suItems = worldSimState(prog).schedules.filter((x) => x.who === '苏晴');
    assert.equal(suItems.length, 3);
    assert.equal(suItems.some((x) => x.what === '第1条'), false);
    assert.equal(suItems.some((x) => x.what === '第4条'), true);
});

test('低频世界验算：解析带思考块 JSON、保护锁定条目、拒绝新生终态、限制同轮主动联系数量、消耗苗头', () => {
    let prog = emptyProgress('p1');
    prog = addManualWorldSimItem(prog, 'schedules', { who: '林砚', what: '晚上七点带蛋糕回家', status: 'pending' }, 2);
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
    assert.match(msgs[0].content, /profiles/);
    assert.match(msgs[1].content, /\[锁定\]/);

    const raw = `<think>分析中</think>\n\`\`\`json\n${JSON.stringify({
        clock: { day: '3月13日', time: '上午9:30', place: '公司' },
        profiles: [
            { who: '陈舟', aliases: ['舟哥'], busy: '盯印刷厂打样', want: '想把上次借的画册还给主角', reachOut: true, reachNote: '发微信问主角中午有没有空拿画册' },
            { who: '苏晴', busy: '整理新店清单', want: '想找人聊天', reachOut: true, reachNote: '发消息约喝奶茶' },
        ],
        schedules: [{ who: '陈舟', day: '今天', when: '中午12:00', what: '约主角去楼下吃面', place: '老字号面馆', status: 'pending' }],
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
    // 同轮模型最多保留 1 位新 reachOut，防止多配角同时找上门
    assert.equal(sim.profiles.filter((p) => p.reachOut).length, 1);
    assert.equal(sim.profiles.find((p) => p.who === '陈舟').reachOut, true);
    assert.equal(sim.profiles.find((p) => p.who === '苏晴').reachOut, false);
    assert.equal(sim.ripples.length, 1);
    assert.equal(sim.ripples[0].title, '部门小群传流言');
    assert.equal(sim.lastSimFloor, 10);
    assert.equal(sim.lastSimDay, '3月13日');
    assert.equal(sim.seeds.length, 0);
});

test('后台静默运转 + 找人/别名触发 + 同地点具体关键词偶遇 + 动机主动联系冷却 + 防剧透注入', () => {
    const projectOff = sampleOutlineProject(false);
    const projectOn = sampleOutlineProject(true);
    const settings = normalizeSettings({ worldSimSlice: 'normal' });

    let prog = emptyProgress(projectOn.id);
    prog = applyWorldSimResult(
        prog,
        {
            clock: { day: '3月12日', time: '下午14:00', place: '家中' },
            profiles: [
                { who: '林砚', aliases: ['阿砚'], busy: '改客户方案', want: '晚上想早点回家做饭', reachOut: false },
                { who: '陈舟', aliases: ['舟哥'], busy: '查画册资料', want: '想把书还给主角', reachOut: false },
            ],
            schedules: [
                { who: '林砚', day: '今天', when: '下午14:00', what: '在公司改方案，手机静音', place: '公司', status: 'ongoing' },
                { who: '陈舟', day: '今天', when: '下午14:00', what: '翻找绝版画册', place: '旧书店', status: 'ongoing' },
            ],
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

    // 关闭平行生活时，绝不注入 @worldsim
    const entriesOff = buildEntries(projectOff, prog, settings, { worldSim: { recentText: '在客厅和林砚说话', floor: 11 } });
    assert.equal(entriesOff.some((e) => e.slotId === WORLD_SIM_SLOT), false);

    // 1. 主角独自待着、未提及任何人且插曲处于冷却期 -> 完全不注入正文（0 干扰！）
    const quietProg = { ...prog, worldSim: { ...worldSimState(prog), lastSliceFloor: 19 } };
    const aloneText = buildWorldSimInjection(quietProg, { recentText: '你一个人窝在沙发上看电影，没看手机。', floor: 20, sliceMode: 'normal' });
    assert.equal(aloneText, '');

    // 2. 主角通过专属别名找林砚 -> 只注入林砚（含近况与日程），陈舟和无关暗流都不出现
    const askLin = buildWorldSimInjection(quietProg, {
        recentText: '我拿出手机给阿砚发了条消息，问他忙完了没。',
        latestUserText: '我拿出手机给阿砚发了条消息，问他忙完了没。',
        floor: 20,
        sliceMode: 'normal',
    });
    assert.match(askLin, /林砚/);
    assert.match(askLin, /改客户方案/);
    assert.match(askLin, /进行中/);
    assert.doesNotMatch(askLin, /陈舟/);
    assert.doesNotMatch(askLin, /同事私下议论流言/);

    // 3. 主角去了具体地点「旧书店」-> 触发陈舟同地点偶遇候选，但不拉出在「公司」的林砚
    const atBookstore = buildWorldSimInjection(quietProg, { recentText: '午后散步时推门进了街角的旧书店。', floor: 20, sliceMode: 'normal' });
    assert.match(atBookstore, /同地点偶遇候选/);
    assert.match(atBookstore, /陈舟/);
    assert.doesNotMatch(atBookstore, /林砚/);

    // 4. 主角仅仅提到宽泛地点「公司」-> 不会因为林砚在「公司」就把她当偶遇塞进来，但命中了带「公司/同事」标签的暗流
    const atOffice = buildWorldSimInjection(quietProg, { recentText: '回到公司工位，旁边的同事欲言又止。', floor: 20, sliceMode: 'normal' });
    assert.match(atOffice, /同事私下议论流言/);
    assert.match(atOffice, /主角尚不知情·切勿直接点破/);
    assert.doesNotMatch(atOffice, /林砚/);
    assert.doesNotMatch(atOffice, /物业上门检修/);

    // 5. NPC 有动机主动联系主角（reachOut=true）-> 冷却外浮出轻量来讯入口，冷却内静默
    const withReach = setWorldSimReachOut(quietProg, '陈舟', true, '发微信问主角今晚方不方便把书送过去', 20);
    const reachOutText = buildWorldSimInjection(withReach, { recentText: '你刚洗完澡准备看书。', floor: 20, sliceMode: 'normal' });
    assert.match(reachOutText, /有动机主动联系主角/);
    assert.match(reachOutText, /陈舟/);
    const reachCooled = { ...withReach, worldSim: { ...worldSimState(withReach), lastReachFloor: 19 } };
    const cooledReachText = buildWorldSimInjection(reachCooled, { recentText: '你刚洗完澡准备看书。', floor: 20, sliceMode: 'normal' });
    assert.doesNotMatch(cooledReachText, /有动机主动联系主角/);

    // 6. pin 保护不被删除，但不会强塞无关配角；只有显式 forceInject 才无视触发词直推
    const linSchedId = worldSimState(quietProg).schedules.find((s) => s.who === '林砚').id;
    const pinnedOnly = toggleWorldSimPin(quietProg, 'schedules', linSchedId);
    assert.equal(buildWorldSimInjection(pinnedOnly, { recentText: '你独自吃着晚饭。', floor: 20 }), '');
    const forced = toggleWorldSimForceInject(pinnedOnly, 'schedules', linSchedId);
    assert.match(buildWorldSimInjection(forced, { recentText: '你独自吃着晚饭。', floor: 20 }), /林砚/);

    // 7. 暗流标为了结后，落地结果自动进设定条目的 changesText
    const rid = worldSimState(prog).ripples[0].id;
    const closed = setWorldSimDone(prog, 'ripples', rid, true);
    const entriesOn = buildEntries(projectOn, closed, settings, { worldSim: { recentText: '在客厅和林砚聊天', floor: 20 } });
    const settingEntry = entriesOn.find((e) => e.kind === 'setting');
    assert.match(settingEntry.content, /平行生活「同事私下议论流言」/);
    assert.ok(entriesOn.some((e) => e.slotId === WORLD_SIM_SLOT));
});

test('删楼/重roll 自动回退快照（含角色近况）与手动状态操作、重置阶段', () => {
    let prog = emptyProgress('p1');
    prog = applyWorldSimResult(
        prog,
        {
            clock: { day: '3月12日', time: '上午', place: '家' },
            profiles: [{ who: '林砚', busy: '在家休息', want: '下午去买菜' }],
            schedules: [{ who: '林砚', what: '上午在家休息', status: 'ongoing' }],
            slices: [],
            ripples: [],
        },
        { floor: 4 },
    );
    prog = applyWorldSimResult(
        prog,
        {
            clock: { day: '3月13日', time: '下午', place: '公司' },
            profiles: [{ who: '林砚', busy: '外地出差', want: '给主角带特产', reachOut: true, reachNote: '发机场定位' }],
            schedules: [{ who: '林砚', what: '出差去了外地', status: 'ongoing' }],
            slices: [{ title: '停水通知', detail: '小区停水两小时' }],
            ripples: [],
        },
        { floor: 10 },
    );
    assert.equal(worldSimState(prog).clock.day, '3月13日');
    assert.equal(worldSimState(prog).profiles[0].busy, '外地出差');

    // 删楼退回到第 6 楼：自动回到第 4 楼时的状态，不残留第 10 楼的出差与停水
    const rolled = rollbackWorldSim(prog, 6);
    const sim = worldSimState(rolled);
    assert.equal(sim.clock.day, '3月12日');
    assert.equal(sim.lastSimFloor, 4);
    assert.equal(sim.slices.length, 0);
    assert.equal(sim.schedules[0].what, '上午在家休息');
    assert.equal(sim.profiles[0].busy, '在家休息');
    assert.equal(sim.profiles[0].reachOut, false);

    // 手动改日程状态、更新近况、改知情/删除 + 重置阶段清除 worldSim
    const schedId = sim.schedules[0].id;
    const statusChanged = setWorldSimScheduleStatus(rolled, schedId, 'done');
    assert.equal(worldSimState(statusChanged).schedules[0].status, 'done');

    const profUpdated = upsertWorldSimProfile(statusChanged, { who: '林砚', busy: '刚回城', want: '想吃火锅' }, 6);
    assert.equal(worldSimState(profUpdated).profiles[0].want, '想吃火锅');

    const withRipple = addManualWorldSimItem(profUpdated, 'ripples', { title: '测试暗流', desc: '现状' }, 4);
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
