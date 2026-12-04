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
import { buildCheckMessages, buildPersonaCheckMessages, parseCheckReply } from '../src/core/check.js';
import { buildEntries } from '../src/core/inject.js';
import { normalizePersonas, personaEnv, personaSimSummary } from '../src/core/personas.js';
import { emptyProgress, patchSlot, resetStages } from '../src/core/progress.js';
import { newProject, normalizeSettings } from '../src/core/store.js';
import { parseOutlineText } from '../src/core/outline.js';
import { createRuntime } from '../src/app/runtime.js';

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

test('时钟跳过思考块、仅同类日期判跨天、日程自动落具体日期', () => {
    const longThink = `<think>${'先盘算一下，明天3月15日周四去医院复查。'.repeat(80)}</think>\n时间：3月12日 晚上20:15\n地点：家里书房\n正文内容`;
    const c = extractClockFromText(longThink);
    assert.equal(c.day, '3月12日');
    assert.equal(c.time, '晚上20:15');
    assert.equal(c.place, '家里书房');

    // 不同日期写法与相对词不误判跨天
    assert.equal(didDayAdvance('3月12日', '周三'), false);
    assert.equal(didDayAdvance('3月12日', '当天'), false);
    assert.equal(didDayAdvance('3月12日', '今天'), false);
    assert.equal(didDayAdvance('第2天', '第1天'), false);
    assert.equal(didDayAdvance('周三', '周四'), true);

    // 已知具体日期时，模型填“今天”或手动新增日程直接记为具体日期；后续核对返回“当天/周三”不冲掉具体日期
    let prog = emptyProgress('p1');
    prog = applyWorldSimResult(
        prog,
        {
            clock: { day: '3月12日', time: '下午14:00', place: '办公室' },
            schedules: [{ who: '林砚', day: '今天', when: '下午16:00', what: '审阅设计稿', status: 'ongoing' }],
        },
        { floor: 4 },
    );
    assert.equal(worldSimState(prog).schedules[0].day, '3月12日');

    prog = addManualWorldSimItem(prog, 'schedules', { who: '陈舟', what: '傍晚送样品', status: 'pending' }, 5);
    assert.equal(worldSimState(prog).schedules.find((s) => s.who === '陈舟').day, '3月12日');

    const payload = checkWorldSimPayload(prog);
    const { progress: checked, dayChanged } = applyWorldSimCheck(
        prog,
        payload,
        { worldClock: { day: '当天', time: '傍晚18:00', place: '' }, worldDone: [], worldRipples: [], worldSeeds: [] },
        { floor: 6, textClock: { day: '周三', time: '', place: '茶水间' } },
    );
    assert.equal(dayChanged, false);
    assert.equal(worldSimState(checked).clock.day, '3月12日');
    assert.equal(worldSimState(checked).clock.place, '茶水间');
});

test('后台验算提示读取已启用人设线的当前阶段与状态简述', () => {
    const project = sampleOutlineProject(true);
    project.personas = normalizePersonas({
        lines: [
            {
                id: 'pl_lin',
                group: '林砚',
                name: '关系阶段',
                enabled: true,
                mode: 'manual',
                stages: [
                    {
                        id: 'ps_1',
                        name: '阶段一：防备疏离',
                        text: '<林砚_关系>\n[关系]\n状态：对主角保持礼貌距离，公事之外不主动私聊。\n公开：“有事工作群说。”\n</林砚_关系>',
                    },
                ],
            },
            {
                id: 'pl_off',
                group: '路人甲',
                name: '停用线',
                enabled: false,
                mode: 'manual',
                stages: [{ id: 'ps_off', name: '不该出现', text: '状态：停用内容' }],
            },
        ],
    });
    const prog = emptyProgress(project.id);
    const summary = personaSimSummary(project, prog, personaEnv(project, prog));
    assert.match(summary, /林砚（关系阶段）｜当前阶段：阶段一：防备疏离/);
    assert.match(summary, /对主角保持礼貌距离/);
    assert.doesNotMatch(summary, /路人甲/);

    const msgs = buildWorldSimMessages({
        setting: project.setting.text,
        personaSummary: summary,
        stageSummary: '',
        sim: worldSimState(prog),
        floors: [{ index: 2, text: '两人在走廊擦肩而过。' }],
    });
    assert.match(msgs[1].content, /【当前人物关系与人设阶段/);
    assert.match(msgs[1].content, /阶段一：防备疏离/);
});

test('边聊边验算防倒退：等待期间已完成的事项、更新的时钟与新产生的苗头不被旧快照结果覆盖', () => {
    let prog = emptyProgress('p1');
    // 第 6 楼已有初始状态与第 8 楼旧苗头
    prog = applyWorldSimResult(
        prog,
        {
            clock: { day: '3月12日', time: '下午14:00', place: '公司' },
            profiles: [{ id: 'wp_lin', who: '林砚', busy: '开会', want: '问晚饭', reachOut: true, reachNote: '发消息问晚上吃什么' }],
            schedules: [{ id: 'ws_lin', who: '林砚', day: '3月12日', when: '下午14:00', what: '项目评审会', status: 'ongoing' }],
            slices: [{ id: 'wi_pack', title: '快递派送', detail: '顺丰小哥打电话取件', status: 'ready' }],
            ripples: [{ id: 'wr_rumor', title: '茶水间传言', stage: '发酵', desc: '有人小声议论', playerKnows: false }],
        },
        { floor: 6 },
    );
    const payloadAt8 = checkWorldSimPayload(prog);
    prog = applyWorldSimCheck(prog, payloadAt8, { worldSeeds: ['第8楼旧苗头：顺手帮前台修打印机'] }, { floor: 8 }).progress;
    const snapIds = {
        prof: worldSimState(prog).profiles[0].id,
        sched: worldSimState(prog).schedules[0].id,
        slice: worldSimState(prog).slices[0].id,
        ripple: worldSimState(prog).ripples[0].id,
    };

    // 假设第 10 楼发起后台验算（baseFloor = 10），等待期间聊到第 12 楼并通过常规核对完成了上述事项、记下新苗头
    const payloadAt12 = checkWorldSimPayload(prog);
    prog = applyWorldSimCheck(
        prog,
        payloadAt12,
        {
            worldClock: { day: '3月12日', time: '晚上21:30', place: '家中卧室' },
            worldDone: ['S1', 'C1', 'I1'],
            worldRipples: [{ id: 'R1', stage: '了结', desc: '当面澄清了误会', playerKnows: true, outcome: '传言平息' }],
            worldSeeds: ['第12楼新苗头：约好周六一起去邻市看展'],
        },
        { floor: 12 },
    ).progress;

    // 此时基于第 10 楼旧状态推演的慢结果才返回：模型仍把旧条目写成未完成，且带着第 10 楼旧时钟
    const staleParsed = {
        clock: { day: '3月12日', time: '下午15:30', place: '公司' },
        profiles: [{ id: snapIds.prof, who: '林砚', busy: '刚开完会', want: '问晚饭', reachOut: true, reachNote: '发消息问晚上吃什么' }],
        schedules: [
            { id: snapIds.sched, who: '林砚', day: '3月12日', when: '下午14:00', what: '项目评审会', status: 'ongoing' },
            { who: '林砚', day: '3月13日', when: '上午10:00', what: '整理会议纪要', status: 'pending' },
        ],
        slices: [{ id: snapIds.slice, title: '快递派送', detail: '顺丰小哥打电话取件', status: 'ready' }],
        ripples: [{ id: snapIds.ripple, title: '茶水间传言', stage: '发酵', desc: '有人小声议论', playerKnows: false }],
    };

    const merged = applyWorldSimResult(prog, staleParsed, { floor: 12, baseFloor: 10, sliceMode: 'normal' });
    const sim = worldSimState(merged);

    // 第 12 楼的时钟、已完成状态、已触达状态与已了结暗流全部保持，绝不倒退
    assert.equal(sim.clock.time, '晚上21:30');
    assert.equal(sim.clock.place, '家中卧室');
    assert.equal(sim.profiles.find((p) => p.who === '林砚').reachOut, false);
    assert.equal(sim.schedules.find((s) => s.id === snapIds.sched).status, 'done');
    assert.ok(sim.schedules.some((s) => s.what === '整理会议纪要' && s.status === 'pending'));
    assert.equal(sim.slices.find((s) => s.id === snapIds.slice).status, 'done');
    assert.equal(sim.ripples.find((r) => r.id === snapIds.ripple).stage, '了结');
    assert.equal(sim.ripples.find((r) => r.id === snapIds.ripple).playerKnows, true);
    // 第 8 楼旧苗头已被消耗，第 12 楼新苗头完整保留
    assert.deepEqual(
        sim.seeds.map((s) => s.text),
        ['第12楼新苗头：约好周六一起去邻市看展'],
    );
});

test('空大纲与主线演完后平行生活端到端自动记账与自动验算（含人设阶段透传）', async () => {
    const checkMsgs = buildPersonaCheckMessages(
        [],
        [{ index: 4, text: '下午取完快递，阿砚发消息过来约好了晚饭。' }],
        [],
        {
            clock: { day: '3月12日', time: '下午', place: '家' },
            schedules: [],
            reachOuts: [{ code: 'C1', item: { id: 'wp1', who: '林砚', reachNote: '约晚饭' } }],
            slices: [{ code: 'I1', item: { id: 'wi1', title: '取快递', when: '下午', detail: '门口拿包裹' } }],
            ripples: [],
        },
    );
    assert.match(checkMsgs[0].content, /worldDone/);
    assert.match(checkMsgs[1].content, /\[C1\] 林砚/);
    assert.match(checkMsgs[1].content, /\[I1\] 取快递/);

    let simCalls = 0;
    let checkCalls = 0;
    let lastSimPrompt = '';
    const listeners = new Map();
    const eventTypes = {
        WORLDINFO_ENTRIES_LOADED: 'worldinfo_entries_loaded',
        CHAT_CHANGED: 'chat_id_changed',
        MESSAGE_RECEIVED: 'message_received',
        MESSAGE_UPDATED: 'message_updated',
        MESSAGE_DELETED: 'message_deleted',
        GENERATION_STARTED: 'generation_started',
        GENERATION_ENDED: 'generation_ended',
        GENERATION_STOPPED: 'generation_stopped',
    };
    const eventSource = {
        on(name, fn) {
            (listeners.get(name) || listeners.set(name, []).get(name)).push(fn);
        },
        removeListener(name, fn) {
            const l = listeners.get(name) || [];
            const i = l.indexOf(fn);
            if (i >= 0) l.splice(i, 1);
        },
        async emit(name, ...args) {
            for (const fn of [...(listeners.get(name) || [])]) await fn(...args);
        },
    };
    const chat = [];
    const chatMetadata = {};
    const prevWin = globalThis.window;
    globalThis.window = {
        setTimeout,
        clearTimeout,
        AbortController,
        toastr: { info() {}, success() {}, warning() {}, error() {} },
        SillyTavern: {
            libs: { yaml: YAML },
            getContext: () => ({
                chat,
                chatMetadata,
                characterId: 0,
                characters: [{ avatar: 'card.png', name: '测试卡' }],
                eventSource,
                eventTypes,
                getCurrentChatId: () => 'chat-empty-outline',
                getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
                saveMetadataDebounced: () => {},
                saveMetadata: async () => {},
                generateRaw: async (args) => {
                    const sys = String(args.systemPrompt || '');
                    const usr = String(args.prompt || '');
                    if (sys.includes('后台平行生活验算员')) {
                        simCalls += 1;
                        lastSimPrompt = usr;
                        return JSON.stringify({
                            clock: { day: simCalls === 1 ? '3月12日' : '3月13日', time: '上午10:00', place: '家中' },
                            profiles: [{ who: '林砚', aliases: ['阿砚'], busy: '居家办公', want: '观察主角态度', reachOut: true, reachNote: '敲门递热茶' }],
                            schedules: [{ who: '林砚', day: '今天', when: '上午10:00', what: '在书房核对账目', place: '书房', status: 'ongoing' }],
                            slices: [{ title: '快递敲门', when: '白天', detail: '驿站送来生活用品', tags: ['家'] }],
                            ripples: [],
                        });
                    }
                    checkCalls += 1;
                    return JSON.stringify({
                        personas: [],
                        worldClock: { day: '3月13日', time: '上午09:00', place: '家中' },
                        worldDone: ['C1', 'I1'],
                        worldRipples: [],
                        worldSeeds: ['主角收下热茶并道谢'],
                    });
                },
            }),
        },
    };

    try {
        let project = newProject('空大纲日常卡');
        project = {
            ...project,
            setting: { ...project.setting, text: '日常同居背景。' },
            outline: { volumes: [] },
            threads: { sideOn: true, worldOn: true, worldSimOn: true },
            personas: normalizePersonas({
                lines: [
                    {
                        id: 'pl_1',
                        group: '林砚',
                        name: '感情阶段',
                        enabled: true,
                        mode: 'manual',
                        stages: [{ id: 'ps_1', name: '初识试探', text: '状态：表面客气克制，留心主角生活习惯。' }],
                    },
                ],
            }),
        };
        let settings = normalizeSettings({ checkEvery: 2, worldSimEvery: 10 });
        const data = {
            index: () => ({ projects: [{ id: project.id, name: project.name }] }),
            project: (id) => (id === project.id ? project : null),
            loadProject: async (id) => (id === project.id ? project : null),
            updateProject: (id, fn) => {
                if (id === project.id) project = fn(project);
                return project;
            },
            activeIdFor: () => project.id,
            setActive: () => {},
            settings: () => settings,
        };
        const notice = { show() {}, hide() {} };
        const runtime = createRuntime({ data, notice, emit() {} });
        runtime.start();
        await runtime.switchProject(project.id);

        const pushRound = async (userText, aiText) => {
            chat.push({ is_user: true, mes: userText });
            chat.push({ is_user: false, mes: aiText });
            await eventSource.emit(eventTypes.MESSAGE_RECEIVED, chat.length - 1);
            await new Promise((r) => setTimeout(r, 35));
        };

        // 第 1 轮对话（共 2 楼）：空大纲下到达 checkEvery=2，自动触发首次平行生活验算，且提示词包含当前人设阶段
        await pushRound('早安', '时间：3月12日 上午09:00\n地点：家中\n清晨阳光照进客厅。');
        assert.equal(simCalls, 1, '空大纲首次自动触发平行生活验算');
        assert.match(lastSimPrompt, /初识试探/, '验算请求携带了人设页当前阶段');
        const sim = worldSimState(runtime.progress());
        assert.equal(sim.schedules[0].day, '3月12日');
        assert.equal(sim.slices[0].status, 'ready');
        assert.equal(sim.profiles[0].reachOut, true);

        // 第 2 轮对话（共 4 楼）：自动运行无大纲核对，勾掉 C1/I1 并因跨天到 3月13日 自动触发第 2 次验算
        await pushRound('去开门拿快递，接过阿砚递来的茶', '时间：3月13日 上午09:00\n地点：家中\n第二天一早你收下了热茶和包裹。');
        assert.equal(checkCalls, 1, '空大纲自动执行平行生活记账核对');
        assert.equal(simCalls, 2, '跨天后自动触发新一轮平行生活验算');

        // 再验证：有大纲但所有阶段均已标为 done（主线演完进番外）时，同样走轻量平行生活核对而不卡死在旧阶段
        const stages = parseOutlineText('剧情_卷一:\n  阶段一_终章:\n    主线节点:\n      - 名称: 结局节点\n');
        data.updateProject(project.id, (p) => ({ ...p, outline: { volumes: stages } }));
        const unitId = runtime.units()[0].id;
        runtime.setProgress(patchSlot(runtime.progress(), unitId, { state: 'done' }));
        await pushRound('番外日常散步', '时间：3月13日 下午15:00\n地点：公园\n两人在树荫下散步。');
        assert.equal(checkCalls, 2, '主线全部标为已过后继续自动执行平行生活核对');

        runtime.stop();
    } finally {
        globalThis.window = prevWin;
    }
});
