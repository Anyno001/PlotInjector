// 大纲设计提醒（D64，2026-12-02）：机械检查查不出、但实玩会卡关或出戏的写法。
// 来自一张线索卡的完整实测和写卡复核规则（同一阶段串成直线、玩家不知道的日期门槛、
// 限时事件没有上限、登记标准写内心判断或限定做法）。只提醒，不拦。
import { conditionRefs, computeClueState, emptyClueProgress, evalCondition, TRI, nodeConds } from './clue-rules.js';
import { discoveryList, clueText } from './clue-project.js';
import { isPlainObject, stageLabel } from './outline.js';
import { stripAuthorBlocks } from './clue-model.js';

const walk = (c, fn) => c && (fn(c), c.kind === 'group' && (c.items || []).forEach((x) => walk(x, fn)));
const timeAtoms = (c) => {
    let out = [];
    walk(c, (x) => x.kind === 'time' && out.push(x));
    return out;
};
const clockOnly = (v) => /^\d{1,2}[:：]\d{2}$/.test(String(v).trim());
const lower = (a) => a.op === '>=' || a.op === '>';
const upper = (a) => a.op === '<=' || a.op === '<';
const nodeName = (n) => `${stageLabel(n.unit.stage.key)}·${n.name || n.uid}`;
const gives = (n) => discoveryList(isPlainObject(n.item) ? n.item : {});

// ---------- 文字里的日期（月-日） ----------
const CN = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function cn2n(s) {
    if (s === '十') return 10;
    if (s.includes('十')) {
        let [a, b] = s.split('十'),
            t = a ? CN[a] : 1,
            o = b ? CN[b] : 0;
        return t == null || o == null ? null : t * 10 + o;
    }
    return s.length === 1 && s in CN ? CN[s] : null;
}
export function dateKeys(text) {
    let keys = new Set(),
        t = String(text ?? ''),
        add = (m, d) => m >= 1 && m <= 12 && d >= 1 && d <= 31 && keys.add(`${m}-${d}`);
    for (let m of t.matchAll(/(?:(\d{4})\s*[-年/.]\s*)?(\d{1,2})\s*[-月/.]\s*(\d{1,2})\s*(?:[日号]|(?!\d))/g)) add(Number(m[2]), Number(m[3]));
    for (let m of t.matchAll(/([零一二三四五六七八九十]{1,3})\s*月\s*([零一二三四五六七八九十]{1,3})\s*[日号]?/g)) {
        let mo = cn2n(m[1]),
            d = cn2n(m[2]);
        mo != null && d != null && add(mo, d);
    }
    return keys;
}

// ---------- 登记标准 / 口径的写法 ----------
// 「认定」常是跨词拼出来的（确认定时、默认定位、承认定罪），前面是这几个字的不算（D66）
const INNER = [['确信', /确信/], ['怀疑锁定', /怀疑锁定/], ['认定', /(?<![确默辨承公否])认定/], ['意识到', /意识到/], ['下定决心', /下定决心/], ['心动', /心动/]];
// 「亲自查看」「亲手打开读到」是在分清亲眼看到和听人转述，口径提示词也这样要求，不算限定做法
const CHOICE = ['主角决定', '主角选择', '没有同行'];
const METHOD = /经(?:由|过)?[^，。；、]{1,12}(?:未果|之后)|(?:必须|只有|只能)(?:先|通过|经过|靠|亲自)/;
// 只看正面的登记要求：「…不算 / 不登记」那几句是排除条件，里面提到「认定」「试探」正是在防误登记（GPT v0.4.27 审阅 R4）。
// 逗号也要切开：中文常写「…时登记，…不算」，整句丢掉会把前面的正面要求一起漏掉（复核 R4）。只是启发式提醒，不做完整的否定分析。
// 顿号多是在列替代途径（「原件、翻拍、副本、转述任一种」），不算复合门槛；只认明确的「且 / 同时 / 并且」。
// 返回提醒（不带前缀），没有问题返回 []
export function criterionIssues(text) {
    let t = clueText(text),
        out = [];
    if (!t) return out;
    let pos = t
        .split(/[，,；;。\n]/)
        .filter((s) => !/不算|不登记|不计|不能算|不能登记/.test(s))
        .join('；');
    let inner = INNER.filter(([, re]) => re.test(pos)).map(([w]) => w);
    inner.length && out.push(`写了内心活动「${inner.join('、')}」：正文不替主角写心理，填表模型也看不到，可能一直登记不上。改成看得见的言行或事件`);
    let choice = CHOICE.filter((w) => pos.includes(w));
    choice.length && out.push(`限定了由谁、怎么做「${choice.join('、')}」：主角换个做法或别人代劳就可能登记不上。写结果，谁做到都算`);
    let m = METHOD.exec(pos);
    m && out.push(`限定了做法「${m[0]}」：换一种办法达到同样的结果也该能登记。写结果，可以列几种做法「…都算」；「不算」只用来防提前登记`);
    (pos.split(/[；;]/)[0].match(/且|同时|并且/g) || []).length >= 2 && out.push('要同时满足好几件事，很容易只做到一部分就卡住。拆成几条，或只留最关键的一件');
    return out;
}

// ---------- 结构 ----------
// 同一阶段的必需节点一个接一个开放，串成 3 个以上
function chainHints(compiled) {
    let producer = new Map(),
        byUid = new Map(compiled.nodes.filter((n) => n.uid).map((n) => [n.uid, n])),
        pred = new Map(),
        out = [];
    for (let n of compiled.nodes) for (let d of gives(n)) d.fact && producer.set(d.fact, producer.has(d.fact) ? null : n);
    for (let n of compiled.nodes) {
        if (!n.required || !n.open) continue;
        let refs = conditionRefs(n.open),
            ps = new Set();
        for (let u of refs.nodes || []) byUid.get(u) && ps.add(byUid.get(u));
        for (let f of refs.facts || []) producer.get(f) && ps.add(producer.get(f));
        let same = [...ps].filter((p) => p !== n && p.unit === n.unit && p.required);
        same.length === 1 && pred.set(n, same[0]);
    }
    let heads = new Set(pred.values());
    for (let tail of compiled.nodes) {
        if (!pred.has(tail) || heads.has(tail)) continue;
        let chain = [tail];
        for (let p = pred.get(tail); p && !chain.includes(p); p = pred.get(p)) chain.unshift(p);
        chain.length >= 3 &&
            out.push(
                `阶段「${stageLabel(tail.unit.stage.key)}」的必需节点串成一条直线：${chain.map((n) => n.name || n.uid).join(' → ')}。逐个确认没有前一个、后一个真的不会发生；只是原作里的先后就改成并行。主角同一时间只能在一处：别处发生、主角需要得知的结果，放进他能走进去的报信或善后场景，不要求他逐处到场`,
            );
    }
    return out;
}
// 可选节点、支线只有时间下限没有上限：过期了还一直开着
function deadlineHints(compiled) {
    let out = [],
        judge = (label, conds) => {
            let atoms = conds.flatMap(timeAtoms).filter((a) => !clockOnly(a.value));
            if (!atoms.some(lower) || atoms.some(upper)) return;
            let lo = atoms.find(lower);
            out.push(`${label}只写了「时间 ${lo.op} ${lo.value}」，没有上限，到点以后会一直开着。限时的事（生日、节日、期限内才有的机会）再补一个「时间 <= …」；常驻的可以不管`);
        };
    // 必需节点带时间上限：过了那个日子永远打不开，主线卡死
    for (let n of compiled.nodes) {
        if (!n.required || n.kind === 'side') continue;
        let up = [n.open, n.unit.clue && n.unit.clue.enter].filter(Boolean).flatMap(timeAtoms).find((a) => upper(a) && !clockOnly(a.value));
        up && out.push(`必需节点「${nodeName(n)}」写了「时间 ${up.op} ${up.value}」：过了这个日子它就永远打不开，主线会卡死。只在那几天才有的机会设为可选（必需: false）；必需的事不写上限`);
    }
    for (let n of compiled.nodes) (!n.required || n.kind === 'side') && judge(`可选节点「${nodeName(n)}」`, [n.open, n.early, n.unit.clue && n.unit.clue.enter].filter(Boolean));
    for (let l of compiled.lines || []) l.kind === 'side' && judge(`支线 ${l.id}`, [l.open, ...l.units.map((u) => u.clue && u.clue.enter)].filter(Boolean));
    return out;
}
// 要等到某个日期，但更早的节点从没提过这个日期：玩家不知道要等到哪天
// setting：项目设定，每轮都发给正文，里面公开写出的日期玩家知道（<仅作者> 里的不算）
function timeGapHints(compiled, setting = '') {
    let out = [],
        required = (c) => (!c ? [] : c.kind === 'time' ? (lower(c) && !clockOnly(c.value) ? [c] : []) : c.kind === 'group' && c.mode === 'all' ? c.items.flatMap(required) : []),
        texts = (n) => {
            let it = isPlainObject(n.item) ? n.item : {};
            return [clueText(it.入口), clueText(it.场景), ...gives(n).map((d) => d.text)].filter(Boolean);
        },
        hints = (compiled.lines || []).filter((l) => l.kind === 'side' && l.entryHint).map((l) => l.entryHint),
        seen = new Set(),
        open = setting ? stripAuthorBlocks(String(setting)) : '',
        check = (label, atom, before) => {
            let keys = dateKeys(atom.value),
                sig = `${label}|${atom.value}`;
            if (!keys.size || seen.has(sig)) return;
            seen.add(sig);
            let corpus = [...before.flatMap(texts), ...hints, open];
            corpus.some((t) => [...dateKeys(t)].some((k) => keys.has(k))) ||
                out.push(`${label}要等到 ${atom.value}，但设定和前面的节点（入口、场景、发现）里都没有出现过这个日期，玩家可能不知道要等到哪天。在更早的场景里让人说出这个日期，或放一个不设时间门槛的过渡节点交代它`);
        };
    compiled.nodes.forEach((n, i) => {
        if (n.early) return;
        for (let a of required(n.open)) check(`节点「${nodeName(n)}」`, a, compiled.nodes.slice(0, i).concat(compiled.nodes.filter((x) => x !== n && x.unit === n.unit)));
    });
    for (let u of compiled.units) {
        let first = compiled.nodes.findIndex((n) => n.unit === u),
            before = first < 0 ? compiled.nodes.filter((n) => n.unit.index < u.index) : compiled.nodes.slice(0, first);
        for (let a of required(u.clue && u.clue.enter)) check(`阶段「${stageLabel(u.stage.key)}」`, a, before);
    }
    return out;
}
// 必需节点完成要用的事实，作者写的登记标准
function recordHints(compiled) {
    let out = [],
        need = new Set();
    for (let n of compiled.nodes) n.required && n.done && conditionRefs(n.done).facts.forEach((f) => need.add(f));
    for (let n of compiled.nodes)
        for (let d of gives(n)) d.fact && need.has(d.fact) && criterionIssues(d.record).forEach((t) => out.push(`${d.fact}（${nodeName(n)}）的登记标准${t}`));
    return out;
}

// 可选节点要等的事实一拿到，整条线就结束了（D65），或者写了「阶段结束时关闭」而所在阶段已经结束了（D66）：
// 节点不再开放，它从来没有可进入的时机。
// 只报能确定的：只给「一定会拿到」的事实——前面阶段的进入、结束条件和必需节点完成条件里「全部」要的，加上它自己开放条件里「全部」要的；
// 可选节点的发现、必需节点的附带发现都不给（玩家可以不拿）。{事实} 只要求出现过，按存疑给，{核实} 才按已核实给（D66 复审 V33-2）。
// 这样开放条件成立、线或阶段却已经结束，才报。开放条件里有任一、时间、表格、知情的，或有提前条件的，证明不了就不报。
function noWindowHints(compiled) {
    let out = [],
        cfg = { mode: 'clue', bindings: { facts: [], knowledge: [] } },
        need = (c) => (!c ? [] : c.kind === 'fact' ? [c] : c.kind === 'group' && c.mode === 'all' ? c.items.flatMap(need) : []);
    for (let n of compiled.nodes) {
        let line = n.unit.line,
            wants = need(n.open);
        if (n.required || n.early || (!line && !n.closeWithStage) || !wants.length) continue;
        let earlier = compiled.units.filter((u) => u.line === line && u.index < n.unit.index),
            atoms = [
                ...wants,
                ...need(n.unit.clue && n.unit.clue.enter),
                ...earlier.flatMap((u) => [...need(u.clue && u.clue.enter), ...need(u.clue && u.clue.end)]),
                ...compiled.nodes.filter((x) => x.required && earlier.includes(x.unit)).flatMap((x) => need(x.done)),
            ],
            verified = new Map();
        for (let a of atoms) verified.set(a.fact, !!verified.get(a.fact) || !!a.verified);
        let st = computeClueState(
                compiled,
                {
                    facts: new Map([...verified].map(([f, v]) => [f, v ? { id: f, status: 'confirmed', raw: '已核实' } : { id: f, status: 'unconfirmed', claimed: !0, raw: '存疑' }])),
                    knowledge: [],
                    tables: {},
                    problems: [],
                },
                { ...emptyClueProgress(), lines: line ? { [line.id]: { started: !0 } } : {} },
                cfg,
                { endedOpen: !0 },
            ),
            ss = st.stageStates.get(n.unit.id),
            ls = line && st.lineStates.find((s) => s.line === line),
            canOpen = ss && ss.entered.v === TRI.t && evalCondition(n.open, st.env).v === TRI.t,
            ended = ls && ls.state === '完成' ? `线 ${line.id} 已经结束，线结束后里面的节点不再开放` : n.closeWithStage && ss && ss.done ? '所在阶段已经结束，它写了「阶段结束时关闭」' : '';
        canOpen &&
            ended &&
            out.push(
                `可选节点「${nodeName(n)}」要等 ${[...new Set(wants.map((a) => a.fact))].join('、')} 才开放，可这时${ended}，它没有可进入的时机。把它挪到后面仍在进行的阶段或线里，或者给这条线留一个独立的收尾节点${n.closeWithStage ? '；不需要互斥的话，去掉「阶段结束时关闭」' : ''}`,
            );
    }
    return out;
}

// 条件成立时一定成立的单项（只看「全部」，任一里的不算）
const sure = (c) => (!c ? [] : c.kind === 'fact' || c.kind === 'know' ? [c] : c.kind === 'group' && c.mode === 'all' ? c.items.flatMap(sure) : []);
// 这些单项都成立时，cond 一定成立吗（推不出的写法一律当不一定）
function implies(atoms, cond) {
    if (!cond) return !1;
    if (cond.kind === 'group') return cond.items.length > 0 && (cond.mode === 'all' ? cond.items.every((x) => implies(atoms, x)) : cond.items.some((x) => implies(atoms, x)));
    if (cond.kind === 'fact') return atoms.some((a) => a.kind === 'fact' && a.fact === cond.fact && (!cond.verified || a.verified));
    if (cond.kind === 'know') return atoms.some((a) => a.kind === 'know' && a.fact === cond.fact && a.actor === cond.actor && (!cond.verified || a.verified));
    return !1;
}
// 只记录、揭示条件的写法（D67）：只记录还写了内容；揭示条件等它自己、或同一节点里几条互相等（只看「全部」都要的，任一里有别的出路就不算）
function revealHints(compiled) {
    let out = [],
        must = (c) => {
            if (!c) return new Set();
            if (c.kind === 'fact' || c.kind === 'know') return new Set([c.fact]);
            if (c.kind !== 'group' || !c.items.length) return new Set();
            let sets = c.items.map(must);
            return c.mode === 'all' ? new Set(sets.flatMap((s) => [...s])) : sets.reduce((a, s) => new Set([...a].filter((x) => s.has(x))));
        };
    // 只记录的事实后面有没有地方用：条件（线、阶段、节点、揭示条件）或某一场的相关事实
    let used = new Set(),
        refs = (c) => conditionRefs(c).facts.forEach((f) => used.add(f));
    for (let u of compiled.units) u.clue && (refs(u.clue.enter), refs(u.clue.end));
    for (let l of compiled.lines || []) refs(l.open);
    for (let n of compiled.nodes) {
        nodeConds(n).forEach(refs);
        let extra = isPlainObject(n.item) ? n.item.相关事实 : null;
        for (let f of Array.isArray(extra) ? extra : extra ? [extra] : []) used.add(String(f).trim());
    }
    for (let n of compiled.nodes) {
        let raw = isPlainObject(n.item) ? n.item.发现 : null;
        for (let d of Array.isArray(raw) ? raw : raw ? [raw] : []) {
            if (!isPlainObject(d) || ![!0, '是', 'true'].includes(d.只记录)) continue;
            let id = String(d.事实 || '').trim();
            clueText(d.内容) && out.push(`「${nodeName(n)}」的 ${id || '发现'} 标了只记录，「内容」不会交给正文；要让正文主动演出就去掉只记录`);
            id && !used.has(id) && out.push(`「${nodeName(n)}」的 ${id} 是只记录的，但没有哪一场的相关事实或条件用到它；后面用不上可以删掉，要用就写进那一场的相关事实`);
        }
        if (!n.reveal) continue;
        let next = new Map([...n.reveal].map(([f, c]) => [f, [...must(c)].filter((x) => n.reveal.has(x))])),
            loops = [...n.reveal.keys()].filter((f) => {
                let seen = new Set(),
                    todo = [...next.get(f)];
                while (todo.length) {
                    let x = todo.pop();
                    if (x === f) return !0;
                    seen.has(x) || (seen.add(x), todo.push(...next.get(x)));
                }
                return !1;
            });
        loops.length &&
            out.push(
                `「${nodeName(n)}」里 ${loops.join('、')} 的揭示条件${loops.length > 1 ? '互相等' : '等的是它自己'}，插件不会主动给出，只能靠玩家自己做到；确实想这样，改成只记录`,
            );
        // 揭示条件一成立，节点的完成条件也一定成立：节点当场结束，这条转折没有下一轮可给（GPT D67 审阅 P3）。
        // 只在能保证时报（D67 复审 P1）：揭示条件「全部」都要的单项，逐项推得出完成条件才算；核实推得出事实，反过来不行，知情要同一人。
        let late = n.done ? [...n.reveal].filter(([, c]) => implies(sure(c), n.done)).map(([f]) => f) : [];
        late.length &&
            out.push(`「${nodeName(n)}」的完成条件在 ${late.join('、')} 的揭示条件成立时就满足了，节点会当场结束，${late.join('、')} 没机会交给正文；完成条件改成写 ${late[0]}（或更后面的一步）`);
    }
    return out;
}

// compiled：compileClue 的结果；setting：项目设定（可空）。返回提醒文字列表
export function clueDesignHints(compiled, { setting = '' } = {}) {
    if (!compiled || !compiled.nodes) return [];
    return [...chainHints(compiled), ...timeGapHints(compiled, setting), ...deadlineHints(compiled), ...recordHints(compiled), ...noWindowHints(compiled), ...revealHints(compiled)];
}
