// 跑团新结构的注入文本（纯逻辑）：开场前提 + 世界百科；当前这一幕、当前场景、检定、已获线索、到点事件、KP 口径。
// 真相、NPC 秘密不在这里出现；没拿到的线索内容只有判定成功（或失败但写了「仍然得到」）才进来。
import { moduleScene, moduleClues, sceneAt, nextBeats } from './module.js';
import { trpgSettingText } from '../trpg-changes.js';
import { checkLine, checkRule } from '../trpg.js';
import { KP_HOST_RULE } from '../trpg-kp.js';
import { heldSlices, pickSlices, sliceLines } from '../trpg-slices.js';
import { chatMessages } from '../../host/st.js';
import { aiFloorCount } from '../trpg-kp.js';
import { allGot, currentBeat, clockText, dueEvents, placesOf, modState } from './run-state.js';
import { modKpLines, kpRulesBlock } from './run-push.js';
import { modTableGot } from './run-table.js';

export function modSettingText(mod, settingText = '') {
    let parts = [mod.premise && `【开场前提】\n${mod.premise}`, mod.lore && `【世界百科】\n${mod.lore}`, kpRulesBlock(settingText)].filter(Boolean);
    return parts.length ? trpgSettingText(parts.join('\n\n'), null) : '';
}

// 当前幕的描述
function beatLines(mod, b, st) {
    if (!b) return [];
    let out = [`当前日程：${clockText(b) || '这一幕'}。`];
    if (b.kind === 'fixed') {
        let sc = moduleScene(mod, b.scene);
        out.push(`这一幕：${b.what || (sc ? `在${sc.name}` : '')}${b.what && sc ? `（地点：${sc.name}）` : ''}。这一幕由你主动推进，不等玩家自己提起；这一幕的事情演完后，剧情自然过渡到下一幕。`);
    } else {
        let places = placesOf(mod, b).map((s) => s.name);
        out.push(`自由探索，还剩${st.roundsLeft}个回合，每个回合调查一个地点。可去的地点：${places.join('、') || '（未列出）'}。`);
    }
    return out;
}

// st = 进度（modState），checks = trpgCheckResults(chat)，settings = 注入器设置（取检定写法）
// kp = { push, floors }：progress.trpgKp.push 和当前 AI 楼数（push.floor 对得上才生效）
export function modStoryText(mod, st, checks, settings, kp = null) {
    let b = currentBeat(mod, st),
        scene = sceneAt(mod, st.scene, st.beat) || (b && b.kind === 'fixed' ? sceneAt(mod, b.scene, st.beat) : null),
        got = allGot(mod, st, checks),
        out = [...beatLines(mod, b, st)],
        skills = [];
    if (b && (b.end || st.ended)) out.push('这是结局，演完后收尾。');
    else if (b && nextBeats(mod, b.id).length > 1) out.push('这一幕的走向取决于玩家此刻的选择与行动，不要替玩家决定。');
    if (scene) {
        out.push('', `当前场景：${scene.name}`, scene.desc || scene.entry);
        let lines = [],
            direct = [];
        for (let c of scene.clues) {
            if (got[c.id]) {
                // 刚掷出的判定在下面「判定结果」里连内容一起给
                continue;
            }
            if (!c.check) {
                direct.push(`- ${c.content}`);
                continue;
            }
            let ck = checkLine({ fact: c.id, check: c.check, text: c.content }, checks);
            ck && (lines.push(ck.line), skills.push(...c.check.skills));
        }
        // 已获的判定线索：本轮刚出结果的，把内容放进同一个请求
        let fresh = scene.clues
            .filter((c) => c.check && got[c.id] && checks && checks[c.id] && checks[c.id].fresh)
            .map((c) => checkLine({ fact: c.id, check: c.check, text: c.content }, checks))
            .filter(Boolean)
            .map((x) => x.line);
        direct.length && out.push('', '玩家在此调查、问到或看到时可写出；不要一次全部倒出，等玩家的行动触及：', ...direct);
        lines.length && out.push('', '这里还有可调查的东西，具体是什么不要写出来，玩家的行动到了才有结果。');
        lines.length && out.push(...lines);
        fresh.length && out.push('刚才的判定结果（用户这一轮掷的骰）：', ...fresh);
        let reveals = scene.reveals.filter((r) => !st.revealed.includes(r));
        reveals.length && out.push('', '这一幕应让玩家得知（通过对话、物件或见闻自然带出，不要当成旁白宣布）：', ...reveals.map((r) => `- ${r}`));
    } else if (b && b.kind === 'free') {
        let list = placesOf(mod, b).filter((s) => s.entry);
        list.length && out.push('', '各地点的入口：', ...list.map((s) => `- ${s.name}：${s.entry}`));
    }
    // 已获线索（本轮刚出结果的判定线索已在上面给过，这里不重复）
    let seen = new Set(),
        known = [];
    for (let c of moduleClues(mod)) {
        if (!got[c.id] || seen.has(c.id)) continue;
        seen.add(c.id);
        const fresh = c.check && checks && checks[c.id] && checks[c.id].fresh && scene && scene.clues.includes(c);
        // 补救检定刚掷成功的，内容在下面「KP 的安排」里写
        fresh || (checks && checks[`${c.id}-KP`] && checks[`${c.id}-KP`].fresh) || known.push(`- ${c.content}`);
    }
    known.length && out.push('', '玩家已经得知的线索（可以直接引用，不必再当新发现写）：', ...known);
    // 推一把、拉回、补救检定（旧版 kpInject 的新结构版）
    let arrange = modKpLines({ mod, st, checks, settings, push: kp && kp.push, floors: kp ? kp.floors : -1 }).lines;
    arrange.length && out.push('', 'KP 的安排（只管这一轮）：', ...arrange);
    let events = dueEvents(mod, st).map((i) => mod.timeline[i]);
    events.length && out.push('', '到点的时间线事件（这一轮自然发生）：', ...events.map((t) => `- ${t.event}${t.effect ? `（影响：${t.effect}）` : ''}`));
    let rule = skills.length ? checkRule(settings, skills) : '';
    return [out.join('\n').trim(), rule, KP_HOST_RULE].filter(Boolean).join('\n\n');
}

export const MOD_SLOT = '@trpgmod';

// 原文切片：只给挂在当前地点（node = 地点 id）、且属于当前这一幕或不限幕（stage = 幕 id 或空）的台词和场景描写。
// 与未获检定线索、NPC 秘密有 6 字重合的扣住不给，防止原文把线索带出来。伏笔、暂不说破要记录埋设，新结构暂不注入。
export function modSliceLines(project, mod, st, checks) {
    let slices = (!project.trpg.sliceOff && project.trpg.slices) || [],
        b = currentBeat(mod, st),
        sceneId = st.scene || (b && b.kind === 'fixed' ? b.scene : '');
    if (!slices.length || !sceneId) return [];
    let got = allGot(mod, st, checks),
        secrets = [
            ...moduleClues(mod)
                .filter((c) => c.check && !got[c.id])
                .map((c) => c.content),
            ...(mod.npcs || []).map((n) => n.secret).filter(Boolean),
        ],
        pool = slices.filter((s) => s.node === sceneId && (!s.stage || s.stage === st.beat) && (s.kind === 'line' || s.kind === 'scene'));
    if (!pool.length) return [];
    return sliceLines(pickSlices(pool, { sceneUid: sceneId, activeUids: new Set([sceneId]), held: heldSlices(pool, secrets), planted: new Set(), counts: new Map() }));
}

// 注入条目（沿用 buildClueEntries 的 slot/kind 结构）：设定 + 剧情。pick = pickParams，defaults = 项目默认参数
export function modEntries(project, prog, { settingSlot, defaults, pick, settings, checks }) {
    let mod = project.trpg.module,
        out = [],
        setting = modSettingText(mod, project.setting && project.setting.text),
        chat = chatMessages(),
        // 表格里已核实的线索也算拿到（同旧版：表格确认或进度确认都行）；删楼、重 roll 后对不上的进度记录已在 modState 里去掉
        st = { ...modState(mod, prog, chat), table: modTableGot(project, mod) },
        slices = modSliceLines(project, mod, st, checks),
        kp = { push: prog.trpgKp && prog.trpgKp.push, floors: aiFloorCount(chat) },
        story = [modStoryText(mod, st, checks, settings, kp), slices.join('\n')].filter(Boolean).join('\n\n');
    setting && out.push({ slotId: settingSlot, kind: 'setting', title: '设定', content: setting, ...pick(defaults.setting, prog.slots[settingSlot]) });
    story && out.push({ slotId: MOD_SLOT, kind: 'detail', title: '剧情场景', content: story, ...pick(defaults.detail, prog.slots[MOD_SLOT]) });
    return out;
}
