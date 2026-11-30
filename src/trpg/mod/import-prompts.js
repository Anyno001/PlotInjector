// 跑团新结构（场景池 + 日程）的导入：提示词、原文切段、程序校验。全部是纯逻辑，不发请求。
// 流程见 import-run.js，界面见 import-ui.js，格式见 module.js。
import { CHAPTER_HEAD } from '../trpg-long-import.js';
import { parseYaml } from '../../core/yaml.js';
import { extractYaml } from '../../core/prompts.js';
import { isPlainObject } from '../../core/outline.js';

export const SCENE_MAX = 12000;

const sys = (lines) => ({ role: 'system', content: lines.filter(Boolean).join('\n') });
const user = (content) => ({ role: 'user', content });

// ---------------- 结构识别 ----------------

// 目录和章节标题，加上每章开头约 300 字。没有章节标题时按位置取样。
export function structureInput(text, { head = 300, maxHeads = 160 } = {}) {
    let src = String(text || '').replace(/\r\n?/g, '\n'),
        lines = src.split('\n'),
        heads = [];
    for (let i = 0, pos = 0; i < lines.length; pos += lines[i].length + 1, i++) CHAPTER_HEAD.test(lines[i].trim()) && heads.push({ pos, title: lines[i].trim().replace(/^#+\s*/, '') });
    if (heads.length < 2) {
        let n = Math.max(1, Math.ceil(src.length / 4000));
        return {
            byHeads: !1,
            text: Array.from({ length: n }, (_, k) => `【第${k + 1}块，原文第${k * 4000}字起】\n${src.slice(k * 4000, k * 4000 + head).trim()}`).join('\n---\n'),
        };
    }
    let step = Math.ceil(heads.length / maxHeads),
        pick = heads.filter((_, k) => k % step === 0);
    return { byHeads: !0, text: pick.map((h) => `【${h.title}】\n${src.slice(h.pos + h.title.length, h.pos + h.title.length + head + 20).trim().slice(0, head)}`).join('\n---\n') };
}

export const STRUCTURE_FORMAT = [
    '```yaml',
    '结构: 沙盒          # 线性 | 沙盒 | 混合',
    '结局数: 2',
    '章节:               # 按原文顺序列出所有有剧情内容的章节',
    '  - {标题: 原文里的章节标题, 起: 章节开头的标题或句子（一字不差地抄原文，10 到 30 字）, 幕: D1_morning}',
    '  - {标题: 村子介绍, 起: 原文开头, 幕: 通用}    # 地点介绍、背景、通用资料写「通用」',
    '地点:               # 玩家可以前往的地点，一个地点一条',
    '  - {id: S_school, 名称: 学校}',
    '日程:               # 模组按天、按时段推进时才写；没有就整段省略',
    '  - {id: D1_morning, 天: 1, 时段: 清晨, 类型: 固定, 场景: S_home}',
    '  - {id: D1_free, 天: 1, 时段: 课后, 类型: 自由, 回合: 4, 接下来: [D2_a, D2_b]}   # 有分支才写接下来',
    '  - {id: D2_a, 天: 2, 时段: 白天, 类型: 固定, 场景: S_x, 条件: 玩家选择去祠堂}',
    '  - {id: D2_end, 天: 3, 时段: 夜晚, 类型: 固定, 场景: S_y, 终局: true}',
    '```',
].join('\n');

export function structureMessages({ input, byHeads, needs = '' }) {
    return [
        sys([
            '你在帮作者把一份跑团模组（CoC 7 版）整理成「地点池 + 日程」的格式。先做结构识别：只读目录、章节标题和每章开头的一小段，只出骨架，不展开细节。',
            '判断：',
            '- 结构：线性（有固定先后）、沙盒（玩家自由去各个地点调查）、混合。',
            '- 章节：原文的章节顺序，程序要按它切分原文。起必须一字不差地抄原文里的标题或句子。每章写所属的「幕」：这一章写的是日程里哪一幕发生的事；地点介绍、背景、规则等不属于某一幕的写「通用」。',
            '- 地点：玩家可以前往调查或经历的地方，宁可多分不要合并；规则说明、KP 须知、角色卡、附录不是地点。id 用 S_ 加英文或拼音，全模组唯一。同一个地点在不同的天可能有不同的样子，仍然只列一个地点。',
            '- 日程：模组按「第几天、哪个时段」推进时才写，只写骨架（幕 id、天、时段、类型、回合）。固定幕写它发生的地点；自由幕按回合数调查若干地点。幕 id 用 D 加天数和时段，如 D1_morning。',
            '- 分支：模组有多条路线或结局分支时，分叉前的那一幕写「接下来」（各路线第一幕的 id 列表），各路线的幕写「条件」（进入这一幕的条件，一句话）；路线内部按顺序；每条路线的最后一幕（或死亡结局）写「终局: true」；路线汇合就在路线最后一幕的「接下来」写汇合幕的 id。没有分支就不写这三项。',
            '- 结局数只写数量。NPC、结局内容、真相不在这一步写。',
            byHeads ? '' : '材料没有章节标题，是按位置取样的开头，起请尽量抄取样里能看到的句子。',
            '只输出一个 yaml 代码块，格式如下：',
            STRUCTURE_FORMAT,
            needs ? `作者的要求：${needs}` : '',
        ]),
        user(input),
    ];
}

const text = (v) => (v == null ? '' : typeof v == 'string' ? v.trim() : typeof v == 'number' ? String(v) : '');
const arr = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);

// 返回 {structure, endings, chapters:[{id,name,from,to,beat}], places:[{id,name}], beats:[骨架]}；读不出章节或地点时抛错
export function parseStructure(reply) {
    let v = parseYaml(extractYaml(reply));
    if (!isPlainObject(v)) throw new Error('没有读到结构内容');
    let seen = new Set(),
        places = arr(v.地点)
            .filter(isPlainObject)
            .map((s, i) => {
                let base = text(s.id) || `S_${i + 1}`,
                    id = base;
                for (let k = 2; seen.has(id); k++) id = `${base}_${k}`;
                seen.add(id);
                return { id, name: text(s.名称) || id };
            }),
        beats = arr(v.日程)
            .filter(isPlainObject)
            .map((b, i) => ({
                id: text(b.id) || `D${i + 1}`,
                天: Number(b.天) || 0,
                时段: text(b.时段),
                类型: text(b.类型) === '自由' ? '自由' : '固定',
                ...(Number(b.回合) ? { 回合: Number(b.回合) } : {}),
                ...(text(b.场景) ? { 场景: text(b.场景) } : {}),
                ...(arr(b.接下来).length ? { 接下来: arr(b.接下来).map(text).filter(Boolean) } : {}),
                ...(text(b.条件) ? { 条件: text(b.条件) } : {}),
                ...(b.终局 === !0 || /^(true|是)$/.test(text(b.终局)) ? { 终局: !0 } : {}),
            })),
        beatIds = new Set(beats.map((b) => b.id)),
        chapters = arr(v.章节)
            .filter(isPlainObject)
            .map((c, i) => ({ id: `H${i + 1}`, name: text(c.标题) || `第${i + 1}章`, from: text(c.起) || text(c.标题), to: '', beat: beatIds.has(text(c.幕)) ? text(c.幕) : '' }));
    if (!chapters.length) throw new Error('没有识别出任何章节');
    if (!places.length) throw new Error('没有识别出任何地点');
    return { structure: text(v.结构), endings: Number(v.结局数) || 0, chapters, places, beats };
}

// ---------------- 按场景切段 ----------------

const SKIP = /[\s#*_>\-]/;
function compactOf(src) {
    let chars = [],
        map = [];
    for (let i = 0; i < src.length; i++) SKIP.test(src[i]) || (chars.push(src[i]), map.push(i));
    return { s: chars.join(''), map };
}
// 忽略空白和 Markdown 标记地找一段文字，返回原文里的所有起点
function findAll(c, needle) {
    let n = String(needle || '').replace(/[\s#*_>\-]/g, ''),
        out = [];
    if (n.length < 2) return out;
    for (let at = c.s.indexOf(n); at >= 0; at = c.s.indexOf(n, at + 1)) out.push({ pos: c.map[at], end: c.map[at + n.length - 1] + 1 });
    return out;
}
// 目录里的条目：后面紧跟一串很短的行
function looksLikeToc(src, pos) {
    let lines = src.slice(pos, pos + 400).split('\n').filter((l) => l.trim()).slice(0, 6);
    return lines.length >= 5 && lines.filter((l) => l.trim().length <= 24).length >= 5;
}

function splitLong(src, start, end, max) {
    let out = [];
    for (let at = start; at < end; ) {
        let cut = Math.min(end, at + max);
        if (cut < end) {
            let para = src.lastIndexOf('\n\n', cut),
                line = src.lastIndexOf('\n', cut);
            cut = para > at + max * 0.5 ? para + 2 : line > at + max * 0.5 ? line + 1 : cut;
        }
        out.push({ start: at, end: cut, text: src.slice(at, cut) });
        at = cut;
    }
    return out;
}

// scenes = parseStructure 的场景清单；src 要先把换行统一成 \n。
// 返回 {scenes:[{id,name,start,end,chunks:[{start,end,text}]}], missing:[id]}。一个场景一段，超过 max 字在段落边界再切。
export function splitByScenes(src, scenes, { max = SCENE_MAX } = {}) {
    src = String(src || '');
    let c = compactOf(src),
        found = [],
        missing = [],
        prev = 0;
    for (let sc of scenes) {
        let cands = findAll(c, sc.from);
        if (!cands.length && sc.name) cands = findAll(c, sc.name).filter((x) => x.end - x.pos < 40 && (x.pos === 0 || src[x.pos - 1] === '\n' || /[#\s]/.test(src[x.pos - 1])));
        let ahead = cands.filter((x) => x.pos >= prev),
            list = ahead.length ? ahead : cands,
            hit = list.find((x, i) => !looksLikeToc(src, x.pos) && !(list[i + 1] && list[i + 1].pos - x.pos < 200)) || list.find((x) => !looksLikeToc(src, x.pos)) || list[list.length - 1];
        if (!hit) {
            missing.push(sc.id);
            continue;
        }
        // 起点退到所在行行首，把标题行也带上
        let lineStart = src.lastIndexOf('\n', hit.pos) + 1;
        found.push({ ...sc, start: lineStart, _to: sc.to });
        prev = hit.pos;
    }
    found.sort((a, b) => a.start - b.start);
    let out = found.map((f, k) => {
        let end = k + 1 < found.length ? found[k + 1].start : src.length;
        if (k + 1 === found.length && f._to) {
            let hit = findAll(c, f._to).find((x) => x.pos >= f.start);
            if (hit) {
                let para = src.indexOf('\n\n', hit.end);
                end = para < 0 ? src.length : para;
            }
        }
        let { _to, ...rest } = f;
        return { ...rest, end, chunks: splitLong(src, f.start, end, max) };
    });
    return { scenes: out, missing };
}

// ---------------- 逐章节提取 ----------------

export const splitByChapters = splitByScenes;

export const CHAPTER_FORMAT = [
    '```yaml',
    '地点:                  # 本段涉及的地点的「常驻部分」：不随时间变的样子和常驻线索；没有就省略',
    '  - id: S_school',
    '    名称: 学校',
    '    入口: 一句话，玩家在入口处能看到什么（不剧透）',
    '    描写: 读给玩家听的描写，只写不随时间变化的部分',
    '    门槛: ""            # 只写原文明写的进入条件，没有就留空',
    '    线索:',
    '      - id: C_poster',
    '        内容: 这条线索告诉玩家什么（写具体）',
    '        获取: 直接       # 直接 | 检定，必填',
    '        性质: 关键       # 关键 | 辅助 | 氛围',
    '        指向: [S_library]  # 指向别的地点 id 或线索 id，可空',
    '      - id: C_old_book',
    '        内容: ……',
    '        获取: 检定',
    '        检定: {技能: 图书馆使用, 难度: 普通, 暗骰: false, 失败: 失败时发生什么}',
    '        性质: 辅助',
    '变化:                  # 只有本章属于某一幕才写；这一幕里某个地点不同于常驻的样子',
    '  - 场景: S_school',
    '    持续: false          # true = 从这一幕起一直有效（比如已经发生、不会再变回去的事）',
    '    描写: 这一幕里这个地点的样子',
    '    揭示: [这一幕该让玩家得知的公开信息]',
    '    线索: []             # 只在这一幕出现的线索，格式同上',
    '切片:                  # 本段原文里值得原样保留的片段',
    '  - {类型: line, 说话人: 老周, 地点: S_school, 原文: 一字不差的原文, 提示: ""}',
    '```',
].join('\n');

export const CHAPTER_RULES = [
    '规则：',
    '1. 线索不限条数：原文里玩家能发现、查到、问到的信息，每一条都单独写成线索，不要合并，不要因为多就省略。',
    '2. 每条线索必须写「获取」：直接拿到写「直接」；要过检定才拿到写「检定」，并写上检定的技能、难度（普通 / 困难 / 极难）、是否暗骰、失败后果。',
    '3. 原文出现技能名（侦查、聆听、图书馆使用、心理学、说服、话术、魅惑、恐吓、神秘学、幸运等）或「检定」「判定」「鉴定」「掷」的地方，必须对应一条带检定的线索，不能漏。',
    '4. 理智检定、战斗不写成线索，由 KP 规则处理。',
    '5. 「指向」只写原文明确引出的去向，id 必须来自下面的地点清单或线索。线索 id 以 C_ 开头，全模组唯一。只写原文有的内容，不补充、不发挥。',
    '6. 地点的 id 必须来自地点清单。「地点」里只写不随时间变的部分；这一幕里才有的描写、揭示、线索写在「变化」里。',
    '7. 切片：类型 line（NPC 台词）、scene（读给玩家听的场景描写）、seed（伏笔）、taboo（此时玩家还不该知道的内容）；原文必须一字不差地抄，不超过 400 字，最多 8 条；seed 和 taboo 要写提示，只写玩家能看到、不揭晓真相的样子；说话人只在 line 里写；没有值得挑的就省略整段。',
].join('\n');

export const placeListText = (places) => places.map((s) => `${s.id}：${s.name}`).join('\n');
export const beatListText = (beats) => beats.map((b) => `${b.id}：第${b.天 || '?'}天 ${b.时段}，${b.类型}${b.场景 ? `，${b.场景}` : ''}${b.回合 ? `，${b.回合}回合` : ''}`).join('\n');

export function chapterMessages({ chapter, chunk, k = 0, n = 1, places, beats, needs = '', short = !1, have = [] }) {
    let beat = chapter.beat && beats.find((b) => b.id === chapter.beat);
    return [
        sys([
            '你在帮作者把跑团模组（CoC 7 版）的一个章节整理成固定格式。下面给的是这个章节的完整原文。',
            beat ? `这一章写的是日程里的「${beat.id}」（第${beat.天 || '?'}天 ${beat.时段}）。输出里要写「变化」。` : '这一章不属于某一幕（通用内容），不要写「变化」，地点的内容都写进「地点」。',
            n > 1 ? `原文太长，分成 ${n} 段，现在是第 ${k + 1} 段；只整理这一段里的内容。${have.length ? `前面已经写过的线索 id：${have.join('、')}，不要重复。` : ''}` : '',
            CHAPTER_RULES,
            '全部地点清单：',
            placeListText(places),
            beats.length ? `日程骨架：\n${beatListText(beats)}` : '',
            short ? '上一次的输出太长被截断了。这一次描写和线索内容尽量精简，每条线索一两句话，但线索一条都不能少。' : '',
            needs ? `作者的要求：${needs}` : '',
            '只输出一个 yaml 代码块，格式如下（没有的部分整段省略）：',
            CHAPTER_FORMAT,
        ]),
        user(`【章节：${chapter.name}${n > 1 ? `（第 ${k + 1}/${n} 段）` : ''}】\n${chunk}`),
    ];
}

// 输出被截断：代码块开了没有关
export const isTruncated = (reply) => ((String(reply || '').match(/```/g) || []).length % 2 === 1);

// 返回 {ok, truncated, obj:{地点[],变化[],切片[]}, error}
export function parseChapterReply(reply) {
    if (isTruncated(reply)) return { ok: !1, truncated: !0, obj: null, error: '输出被截断' };
    try {
        let v = parseYaml(extractYaml(reply));
        if (!isPlainObject(v) || (v.地点 == null && v.变化 == null && v.切片 == null)) return { ok: !1, truncated: !1, obj: null, error: '没有读到章节内容' };
        return { ok: !0, truncated: !1, obj: { 地点: arr(v.地点).filter(isPlainObject), 变化: arr(v.变化).filter(isPlainObject), 切片: arr(v.切片).filter(isPlainObject) }, error: '' };
    } catch (error) {
        return { ok: !1, truncated: !1, obj: null, error: `格式读不出来：${(error && error.message) || error}` };
    }
}

// 一段章节输出里所有线索（常驻的 + 变化里的）
export const chapterClues = (obj) => [...arr(obj && obj.地点).flatMap((p) => arr(p.线索)), ...arr(obj && obj.变化).flatMap((c) => arr(c.线索))].filter(isPlainObject);

const addText = (old, add) => {
    let a = text(old),
        b = text(add);
    return !b || a.includes(b) ? a : b.includes(a) ? b : `${a}\n${b}`.trim();
};
const addList = (list, items) => items.map(text).filter((x) => x && !list.includes(x)).forEach((x) => list.push(x));
const isKeep = (v) => v === !0 || /^(true|是)$/.test(text(v));

// 程序归并：entries = [{beat, obj}]（每段章节输出）。
// 地点常驻部分按 id 归并（描写拼接去重、线索按 id 去重）；变化挂到对应幕。
// 返回 {scenes:[原始场景对象], schedule:[原始幕对象，带变化]}
export function mergeChapters(places, beats, entries) {
    let blank = (id, name) => ({ id, 名称: name || id, 入口: '', 描写: '', 门槛: '', 揭示: [], 线索: [] }),
        map = new Map(places.map((p) => [p.id, blank(p.id, p.name)])),
        seen = new Set(),
        beatIds = new Set(beats.map((b) => b.id)),
        changes = new Map(beats.map((b) => [b.id, new Map()])),
        place = (id, name) => map.get(id) || (map.set(id, blank(id, name)), map.get(id)),
        clues = (target, list, sceneId) => {
            for (let c of list) {
                let id = text(c.id) || `C_${sceneId.replace(/^S_/, '')}_${seen.size + 1}`;
                if (seen.has(id)) continue;
                (seen.add(id), target.push({ ...c, id }));
            }
        };
    for (let { beat, obj } of entries) {
        for (let p of obj.地点) {
            let id = text(p.id);
            if (!id) continue;
            let s = place(id, text(p.名称));
            ((s.入口 ||= text(p.入口)), (s.门槛 ||= text(p.门槛)), (s.描写 = addText(s.描写, p.描写)));
            (addList(s.揭示, arr(p.揭示)), clues(s.线索, arr(p.线索).filter(isPlainObject), id));
        }
        for (let ch of obj.变化) {
            let id = text(ch.场景);
            if (!id) continue;
            if (beat && beatIds.has(beat)) {
                let m = changes.get(beat),
                    c = m.get(id) || (m.set(id, { 场景: id, 持续: !1, 描写: '', 揭示: [], 线索: [] }), m.get(id));
                place(id);
                ((c.持续 = c.持续 || isKeep(ch.持续)), (c.描写 = addText(c.描写, ch.描写)));
                (addList(c.揭示, arr(ch.揭示)), clues(c.线索, arr(ch.线索).filter(isPlainObject), id));
            } else {
                let s = place(id);
                ((s.描写 = addText(s.描写, ch.描写)), addList(s.揭示, arr(ch.揭示)), clues(s.线索, arr(ch.线索).filter(isPlainObject), id));
            }
        }
    }
    let tidy = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => !(v === '' || (Array.isArray(v) && !v.length))));
    return {
        scenes: [...map.values()],
        schedule: beats.map((b) => {
            let list = [...changes.get(b.id).values()].filter((c) => c.描写 || c.揭示.length || c.线索.length).map((c) => ({ ...tidy(c), 持续: c.持续 }));
            return { ...b, ...(list.length ? { 变化: list } : {}) };
        }),
    };
}

// 切片：AI 输出 → trpg-slices 核对前的格式（kind/who/where/quote/hint），地点 id 写进 node
export function sliceItems(list, places) {
    let kinds = { line: 'line', scene: 'scene', seed: 'seed', taboo: 'taboo', 台词: 'line', 场景描写: 'scene', 伏笔: 'seed', 暂不说破: 'taboo' },
        name = new Map(places.map((p) => [p.id, p.name]));
    return arr(list)
        .filter(isPlainObject)
        .map((x) => ({ kind: kinds[text(x.类型)] || text(x.类型), who: text(x.说话人), where: name.get(text(x.地点)) || '', quote: text(x.原文), hint: text(x.提示), node: name.has(text(x.地点)) ? text(x.地点) : '' }));
}

// ---------------- 程序校验：疑似漏判定 ----------------

// 光出现就很可能是判定的技能名
const STRONG = ['侦查', '侦察', '聆听', '图书馆使用', '心理学', '说服', '话术', '魅惑', '恐吓', '潜行', '灵感', '幸运', '神秘学', '克苏鲁神话', '急救', '锁匠', '追踪', '读唇', '妙手', '乔装'];
// 日常用词也会撞上的，句子里还要有检定的语气才算
const WEAK = ['历史', '医学', '母语', '外语', '人类学', '考古学', '博物学', '导航', '驾驶', '攀爬', '跳跃', '游泳', '闪避', '斗殴', '射击', '估价', '会计', '法律', '电子学', '机械维修', '电气维修', '操作重型机械', '生存', '艺术与手艺', '科学'];
export const COC_SKILLS = [...STRONG, ...WEAK];
const CUE = /检定|判定|鉴定|掷|骰|成功|失败|\d+\s*%|[【\[（(]/;
const norm = (s) => String(s || '').replace(/侦察/g, '侦查').replace(/[\s（）()]/g, '');
const same = (a, b) => {
    let x = norm(a),
        y = norm(b);
    return !!x && !!y && (x.includes(y) || y.includes(x));
};

// srcText = 这个场景的原文；scene = normalizeModule 规范化后的场景（线索带 check）。返回问题数组 {kind, where, text}
export function suspectChecks(srcText, scene) {
    let skills = new Set(),
        generic = !1,
        sample = new Map(),
        checks = (scene.clues || []).flatMap((c) => (c.check ? c.check.skills : []));
    for (let s of String(srcText || '').split(/[。！？!?\n]+/)) {
        let hit = [...STRONG.filter((k) => s.includes(k)), ...(CUE.test(s) ? WEAK.filter((k) => s.includes(k)) : [])].filter((k) => !(k === '射击' || k === '闪避' || k === '斗殴') || !/战斗|攻击|伤害/.test(s));
        for (let k of hit) {
            let key = norm(k);
            skills.add(key);
            sample.has(key) || sample.set(key, s.trim().slice(0, 40));
        }
        !hit.length && /检定/.test(s) && !/理智|SAN|san|战斗|伤害/.test(s) && ((generic = !0), sample.has('') || sample.set('', s.trim().slice(0, 40)));
    }
    let out = [];
    for (let k of skills) checks.some((c) => same(c, k)) || out.push({ kind: 'suspect-check', where: scene.id, text: `原文提到「${k}」，但没有对应这个技能检定的线索（${sample.get(k)}…）` });
    generic && !checks.length && out.push({ kind: 'suspect-check', where: scene.id, text: `原文有检定的描述，但这个场景没有任何带检定的线索（${sample.get('')}…）` });
    return out;
}

// ---------------- AI 自查 ----------------

export function selfCheckMessages({ chapter, source, yaml, problems }) {
    return [
        sys([
            '你在帮作者核对一个已经整理好的跑团章节。下面是原文和当前整理结果（地点常驻部分、幕的变化、切片），以及程序检查出的问题清单。请对照原文逐条处理：补上漏掉的线索和检定，改正格式问题，其余内容保持不变。',
            CHAPTER_RULES,
            '只输出一个 yaml 代码块，内容是修正后的完整整理结果（格式与当前整理结果一致）。如果某个问题核对原文后确实不成立，就不用改。',
        ]),
        user(`【章节：${chapter.name}】\n${source}\n\n【当前整理结果】\n${yaml}\n\n【问题清单】\n${problems.map((p, i) => `${i + 1}. ${p.text}`).join('\n')}`),
    ];
}

// ---------------- 后台整理 ----------------

export function sceneSummary(scenes, schedule = []) {
    let line = (c) => `${c.id}（${text(c.获取) || '直接'}，${text(c.性质) || '辅助'}）${text(c.内容).slice(0, 36)}`,
        places = scenes.map((s) => `${s.id} ${s.名称}：${arr(s.线索).filter(isPlainObject).map(line).join('；') || '暂无常驻线索'}`).join('\n'),
        beats = schedule
            .filter((b) => arr(b.变化).length)
            .map((b) => `${b.id}：${arr(b.变化).map((c) => `${c.场景}${c.持续 ? '（持续）' : ''}${arr(c.线索).length ? `线索 ${arr(c.线索).map(line).join('；')}` : ''}`).join('；')}`)
            .join('\n');
    return beats ? `${places}\n各幕的变化：\n${beats}` : places;
}

const ORGANIZE_SHARED = '只输出一个 yaml 代码块，不要写别的。写 YAML 里的长文字用「|」块写法。只写原文有的内容，不发挥。';

export function organizeMessages1({ structure, scenes, schedule, head, tail, needs = '' }) {
    return [
        sys([
            '你在帮作者整理跑团模组的背景部分。给你模组的结构识别结果、各地点线索摘要，以及原文开头和结尾的章节。请整理：',
            '- 开场前提：主角本来就知道的事（身份、处境、为什么在这里）。写的时候就当作已知背景，不要写成正在发生的新闻。',
            '- 世界百科：公开的名词、地名、传说、历史，玩家可以随时查阅。不含真相。',
            '- 真相：只给 KP 的幕后真相、因果、凶手、结局走向，写完整。',
            '- NPC：每人写名字、别名（可空）、公开印象（玩家见到时看到的）、外貌、性格、口吻、对玩家的态度、底线、台词（原文原句，可空）——这几项只写玩家在游戏里能观察到的；秘密（只给 KP）；知道的线索（线索 id）。名字本身是秘密的人，加一行「名字保密: true」。没写的项省略。',
            ORGANIZE_SHARED,
            '```yaml\n开场前提: |\n  ……\n世界百科: |\n  ……\n真相: |\n  ……\nNPC:\n  - 名字: ……\n    别名: []\n    公开印象: ……\n    外貌: ……\n    性格: ……\n    口吻: ……\n    对玩家的态度: ……\n    底线: ……\n    台词: ……\n    秘密: ……\n    知道: [C_xxx]\n```',
            needs ? `作者的要求：${needs}` : '',
        ]),
        user(`【结构识别结果】\n${structure}\n\n【各地点线索摘要】\n${sceneSummary(scenes, schedule)}\n\n【原文开头】\n${head}\n\n【原文结尾】\n${tail}`),
    ];
}

export function organizeMessages2({ structure, scenes, schedule, head, tail, skeleton, needs = '' }) {
    return [
        sys([
            '你在帮作者整理跑团模组的时间线、结局和日程。给你模组的结构识别结果、各地点线索摘要，以及原文开头和结尾的章节。请整理：',
            '- 时间线：世界上到点会发生的事（和主角在哪无关）。写「时点」（如「第2天 夜晚」），没有明确时点的写「情况」（一句话），再写事件和影响。没有就省略。',
            '- 结局：每种结局写名称、条件（一句话，由 KP 判断）、关联线索（线索 id）。',
            '- 日程：按时间顺序排好，补全或修正下面给的骨架。固定幕写场景 id 和「这一幕」（这一幕发生什么，不剧透后面）；自由幕写回合数和可去的场景 id。场景 id 只能用摘要里有的。各幕的「变化」由程序合并，你不用写，保留幕 id 即可。模组没有日程就整段省略。',
            '分支：模组有多条路线或结局分支时，分叉前的那一幕写「接下来」（各路线第一幕的 id 列表），各路线的幕写「条件」（进入这一幕的条件，一句话）；路线内部按顺序；每条路线的最后一幕（或死亡结局）写「终局: true」；路线汇合就在路线最后一幕的「接下来」写汇合幕的 id。骨架里已有的分支字段要保留，缺的补全；没有分支就不写。',
            ORGANIZE_SHARED,
            '```yaml\n时间线:\n  - 时点: 第2天 夜晚\n    事件: ……\n    影响: ……\n结局:\n  - 名称: ……\n    条件: ……\n    关联: [C_xxx]\n日程:\n  - id: D1_morning\n    天: 1\n    时段: 清晨\n    类型: 固定\n    场景: S_home\n    这一幕: ……\n  - id: D1_free\n    天: 1\n    时段: 课后\n    类型: 自由\n    回合: 4\n    可去: [S_village]\n    接下来: [D2_a, D2_b]\n  - id: D2_a\n    天: 2\n    时段: 白天\n    类型: 固定\n    场景: S_x\n    条件: 玩家选择去祠堂\n  - id: D2_end\n    天: 3\n    时段: 夜晚\n    类型: 固定\n    场景: S_y\n    终局: true\n```',
            needs ? `作者的要求：${needs}` : '',
        ]),
        user(`【结构识别结果】\n${structure}\n\n【日程骨架】\n${skeleton || '（没有）'}\n\n【各地点线索摘要】\n${sceneSummary(scenes, schedule)}\n\n【原文开头】\n${head}\n\n【原文结尾】\n${tail}`),
    ];
}

// 整理回复读成对象；读不出或截断返回 null
export function parseOrganizeReply(reply) {
    if (isTruncated(reply)) return null;
    try {
        let v = parseYaml(extractYaml(reply));
        return isPlainObject(v) ? v : null;
    } catch {
        return null;
    }
}

// 整理出的日程并回程序归并的变化：以整理的日程为准，幕上的变化用程序归并的；整理漏掉的幕补回
export function finalSchedule(organized, merged) {
    let by = new Map(merged.map((b) => [b.id, b])),
        out = arr(organized)
            .filter(isPlainObject)
            .map((b) => {
                let m = by.get(text(b.id)),
                    { 变化: _drop, ...rest } = b;
                by.delete(text(b.id));
                return m && m.变化 ? { ...rest, 变化: m.变化 } : rest;
            });
    return [...out, ...by.values()];
}
