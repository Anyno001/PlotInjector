// 跑团新结构（场景池 + 日程）：project.trpg.module 的格式与规范化。
// 计划见 特殊文件/剧情注入器/跑团场景池重做计划.md「实现规格」。导入、运行时两边共用，只放纯逻辑。
// 有 project.trpg.module = 新结构项目；没有就是旧项目，旧代码照走。
import { isPlainObject } from '../../core/outline.js';
import { isTrpg } from '../trpg.js';

export const STRUCTURES = ['线性', '沙盒', '混合'];
export const NATURES = ['关键', '辅助', '氛围'];
const LEVELS = ['普通', '困难', '极难'];

export const isModuleProject = (project) => !!(isTrpg(project) && isPlainObject(project.trpg.module));

const text = (v) => (v == null ? '' : typeof v == 'string' ? v.trim() : typeof v == 'number' ? String(v) : '');
const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);
const ids = (v) =>
    list(v)
        .flatMap((x) => (typeof x == 'string' ? x.split(/[、,，\s]+/) : [x]))
        .map(text)
        .filter(Boolean);

// 难度的各种写法 → 普通 / 困难 / 极难；认不出返回 ''
export function readLevel(v) {
    let s = text(v).replace(/\s/g, '');
    if (!s) return '普通';
    if (/极难|extreme|1\/5|五分之一/i.test(s)) return '极难';
    if (/困难|hard|1\/2|二分之一|一半/i.test(s)) return '困难';
    if (/普通|常规|regular|normal|一般/i.test(s)) return '普通';
    return '';
}
const readHidden = (v) => v === !0 || /^(true|是|是的|kp暗骰|暗骰|yes)$/i.test(text(v).replace(/\s/g, ''));

// 线索的「检定」：对象 {技能,难度,暗骰,失败}（键名宽松），或一句话「侦查（困难）」。
// 返回 {check, problem}：check = {skills, level, hidden, fail} 或 null；problem 为认不出时的说明。
export function readCheck(value) {
    if (value == null || value === '' || value === !1) return { check: null, problem: '' };
    if (typeof value == 'string') {
        let s = value.trim(),
            level = LEVELS.find((l) => s.includes(l)) || readLevel(s) || '普通',
            skills = s
                .replace(/[（(][^）)]*[）)]/g, '')
                .replace(/(普通|困难|极难)(成功)?|检定|判定|暗骰|难度/g, '')
                .split(/[\/、,，或\s]+/)
                .map((x) => x.trim())
                .filter(Boolean);
        return skills.length ? { check: { skills, level, hidden: /暗骰/.test(s), fail: '' }, problem: '' } : { check: null, problem: `检定「${s}」里没有技能名` };
    }
    if (!isPlainObject(value)) return { check: null, problem: '检定格式无法识别' };
    let raw = value.技能 ?? value.检定 ?? value.技能检定 ?? value.skill ?? value.skills ?? '',
        skills = (Array.isArray(raw) ? raw : String(raw).split(/[\/、,，或]+/)).map((x) => String(x).trim()).filter(Boolean);
    if (!skills.length) return { check: null, problem: `检定缺少技能（写了：${Object.keys(value).join('、') || '空'}）` };
    let rawLevel = value.难度 ?? value.level ?? value.difficulty,
        level = readLevel(rawLevel);
    return {
        check: { skills, level: level || '普通', hidden: readHidden(value.暗骰 ?? value.hidden), fail: text(value.失败 ?? value.fail) },
        problem: level ? '' : `难度「${text(rawLevel)}」认不出，暂按普通`,
    };
}

function normClue(raw, sceneId, problems) {
    if (!isPlainObject(raw)) return null;
    let id = text(raw.id),
        where = `${sceneId} 的线索 ${id || '（无编号）'}`;
    if (!id) problems.push({ kind: 'clue-id', where, text: '线索缺少id' });
    let how = text(raw.获取) || (raw.检定 != null || raw.判定 != null ? '检定' : '直接'),
        { check, problem } = readCheck(raw.检定 ?? raw.判定);
    problem && problems.push({ kind: 'check-format', where, text: problem });
    if (how === '检定' && !check) problems.push({ kind: 'check-missing', where, text: '获取写了检定，但没写技能' });
    let nature = text(raw.性质);
    return {
        id,
        content: text(raw.内容),
        how: check ? 'check' : 'direct',
        check,
        nature: NATURES.includes(nature) ? nature : '辅助',
        points: ids(raw.指向),
        scene: sceneId,
    };
}

function normScene(raw, problems) {
    if (!isPlainObject(raw)) return null;
    let id = text(raw.id);
    id || problems.push({ kind: 'scene-id', where: text(raw.名称) || '场景', text: '场景缺少id' });
    return {
        id,
        name: text(raw.名称) || id,
        entry: text(raw.入口),
        desc: text(raw.描写),
        gate: text(raw.门槛),
        reveals: list(raw.揭示).map(text).filter(Boolean),
        clues: list(raw.线索)
            .map((c) => normClue(c, id, problems))
            .filter(Boolean),
    };
}

// 幕上的「变化」：同一地点在这一幕的样子。持续: true = 从这一幕起一直有效；否则只在这一幕。
function normChange(raw, beatId, problems) {
    if (!isPlainObject(raw)) return null;
    let scene = text(raw.场景);
    if (!scene) return problems.push({ kind: 'change-scene', where: beatId, text: '变化没写场景' }), null;
    return {
        scene,
        keep: raw.持续 === !0 || /^(true|是)$/.test(text(raw.持续)),
        desc: text(raw.描写),
        reveals: list(raw.揭示).map(text).filter(Boolean),
        clues: list(raw.线索)
            .map((c) => normClue(c, scene, problems))
            .filter(Boolean)
            .map((c) => ({ ...c, beat: beatId })),
    };
}

function normBeat(raw, i, problems) {
    if (!isPlainObject(raw)) return null;
    let kind = text(raw.类型) === '自由' ? 'free' : 'fixed',
        id = text(raw.id) || `D${i + 1}`;
    let rounds = Math.max(0, Math.floor(Number(raw.回合) || 0));
    kind === 'free' && !rounds && (rounds = 1);
    kind === 'fixed' && !text(raw.这一幕) && !text(raw.场景) && problems.push({ kind: 'beat-empty', where: id, text: '固定幕既没写场景也没写这一幕' });
    return {
        id,
        day: Number(raw.天) || 0,
        slot: text(raw.时段),
        kind,
        scene: text(raw.场景),
        what: text(raw.这一幕),
        rounds,
        places: ids(raw.可去),
        // 分支：接下来 = 候选的下一幕（多于一个时按各幕的「条件」选）；空 = 日程里的下一幕。终局 = 演完就结束，不再往下推。
        next: ids(raw.接下来),
        cond: text(raw.条件),
        end: raw.终局 === !0 || /^(true|是)$/.test(text(raw.终局)),
        changes: list(raw.变化)
            .map((c) => normChange(c, id, problems))
            .filter(Boolean),
    };
}

// raw = 导入 AI 输出解析后的对象（键为中文）。返回 {module, problems}；problems 只报不丢。
export function normalizeModule(raw) {
    let problems = [],
        r = isPlainObject(raw) ? raw : {},
        structure = text(r.结构),
        scenes = list(r.场景)
            .map((s) => normScene(s, problems))
            .filter(Boolean),
        module = {
            structure: STRUCTURES.includes(structure) ? structure : '混合',
            premise: text(r.开场前提),
            lore: text(r.世界百科),
            truth: text(r.真相),
            schedule: list(r.日程)
                .map((b, i) => normBeat(b, i, problems))
                .filter(Boolean),
            scenes,
            npcs: list(r.NPC)
                .filter(isPlainObject)
                .map((n) => ({ name: text(n.名字), face: text(n.公开印象), secret: text(n.秘密), knows: ids(n.知道) }))
                .filter((n) => n.name),
            timeline: list(r.时间线)
                .filter(isPlainObject)
                .map((t) => ({ at: text(t.时点), when: text(t.情况), event: text(t.事件), effect: text(t.影响) }))
                .filter((t) => t.event),
            endings: list(r.结局)
                .filter(isPlainObject)
                .map((e) => ({ name: text(e.名称), cond: text(e.条件), clues: ids(e.关联) }))
                .filter((e) => e.name),
        };
    // 引用核对：日程场景、可去、指向、结局关联、NPC 知道
    let sceneIds = new Set(scenes.map((s) => s.id)),
        allClues = moduleClues(module),
        clueIds = new Set(allClues.map((c) => c.id));
    for (let b of module.schedule) {
        b.scene && !sceneIds.has(b.scene) && problems.push({ kind: 'ref', where: b.id, text: `日程引用了不存在的场景 ${b.scene}` });
        for (let p of b.places) sceneIds.has(p) || problems.push({ kind: 'ref', where: b.id, text: `可去里有不存在的场景 ${p}` });
        for (let ch of b.changes) sceneIds.has(ch.scene) || problems.push({ kind: 'ref', where: b.id, text: `变化里有不存在的场景 ${ch.scene}` });
    }
    let beatIds = new Set(module.schedule.map((b) => b.id));
    for (let b of module.schedule) {
        for (let n of b.next) beatIds.has(n) || problems.push({ kind: 'ref', where: b.id, text: `接下来里有不存在的幕 ${n}` });
        b.next.length > 1 && b.next.some((n) => !(module.schedule.find((x) => x.id === n) || {}).cond) && problems.push({ kind: 'branch-cond', where: b.id, text: '有多个候选的下一幕，但其中有的没写条件' });
    }
    for (let c of allClues) for (let p of c.points) sceneIds.has(p) || clueIds.has(p) || problems.push({ kind: 'ref', where: `${c.scene} 的 ${c.id}`, text: `指向不存在的 ${p}` });
    for (let e of module.endings) for (let c of e.clues) clueIds.has(c) || problems.push({ kind: 'ref', where: `结局 ${e.name}`, text: `关联了不存在的线索 ${c}` });
    let seen = new Set();
    for (let id of [...scenes.map((s) => s.id), ...allClues.map((c) => c.id)]) id && (seen.has(id) ? problems.push({ kind: 'dup', where: id, text: `编号 ${id} 重复` }) : seen.add(id));
    return { module, problems };
}

// 全部线索：地点常驻的 + 各幕变化里的（后者带 beat）
export function moduleClues(module) {
    let out = [];
    for (let s of (module && module.scenes) || []) out.push(...s.clues);
    for (let b of (module && module.schedule) || []) for (let ch of b.changes || []) out.push(...ch.clues);
    return out;
}

// 线索 id → 线索（含 scene，幕变化里的另带 beat）
export function moduleClueIndex(module) {
    let map = new Map();
    for (let c of moduleClues(module)) c.id && map.set(c.id, c);
    return map;
}

// 某地点在某一幕时的样子 = 常驻部分 + 之前各幕「持续」的变化 + 当前幕的变化（按日程顺序叠加）。
// beatId 为空或不在日程里时只给常驻部分。返回 {...scene, desc, reveals, clues, notes[]}，notes 为各变化的描写。
export function sceneAt(module, sceneId, beatId) {
    let base = moduleScene(module, sceneId);
    if (!base) return null;
    let schedule = (module && module.schedule) || [],
        at = schedule.findIndex((b) => b.id === beatId),
        notes = [],
        reveals = [...base.reveals],
        clues = [...base.clues];
    if (at >= 0)
        schedule.slice(0, at + 1).forEach((b, i) => {
            for (let ch of b.changes || [])
                if (ch.scene === sceneId && (ch.keep || i === at)) {
                    ch.desc && notes.push(ch.desc);
                    reveals.push(...ch.reveals);
                    clues.push(...ch.clues);
                }
        });
    return { ...base, desc: [base.desc, ...notes].filter(Boolean).join('\n'), reveals, clues, notes };
}

export const moduleScene = (module, id) => ((module && module.scenes) || []).find((s) => s.id === id) || null;
export const moduleBeat = (module, id) => ((module && module.schedule) || []).find((b) => b.id === id) || null;

// 某一幕之后的候选幕：终局 → []；写了接下来 → 那几幕；否则日程里的下一幕（若下一幕是只能从分支进入的幕，则跳过它往后找）。
export function nextBeats(module, id) {
    let schedule = (module && module.schedule) || [],
        i = schedule.findIndex((b) => b.id === id),
        b = schedule[i];
    if (!b || b.end) return [];
    if (b.next.length) return b.next.map((n) => schedule.find((x) => x.id === n)).filter(Boolean);
    let branchOnly = new Set(schedule.flatMap((x) => (x.next.length > 1 ? x.next : [])));
    for (let k = i + 1; k < schedule.length; k++) if (!branchOnly.has(schedule[k].id)) return [schedule[k]];
    return [];
}
