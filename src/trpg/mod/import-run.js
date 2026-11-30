// 跑团新结构导入流程：结构识别 → 按章节切段 → 逐段提取（地点常驻部分 + 幕的变化 + 切片）→ 程序校验
// → 有问题的段 AI 自查 → 程序按地点归并 → 后台整理 → 存模组、写人物档案、写切片。
// 请求、停止、并发都由调用方（trpg-long-import-ui.js）传入，这里不自造。进度存在 job.mod，点「继续」跳过已完成的步骤。
import { stringifyYaml } from '../../core/yaml.js';
import { isPlainObject } from '../../core/outline.js';
import { normalizePersonas } from '../../core/personas.js';
import { mergeSlices, verifySlices } from '../trpg-slices.js';
import { peopleLines } from '../trpg-people.js';
import { normalizeClue } from '../trpg-clue-model.js';
import { normalizeModule, readCheck, moduleClueIndex } from './module.js';
import {
    structureInput,
    structureMessages,
    parseStructure,
    splitByChapters,
    chapterMessages,
    parseChapterReply,
    chapterClues,
    mergeChapters,
    sliceItems,
    suspectChecks,
    selfCheckMessages,
    organizeMessages1,
    organizeMessages2,
    parseOrganizeReply,
    finalSchedule,
} from './import-prompts.js';

export const normalizeText = (s) => String(s || '').replace(/\r\n?/g, '\n');
const text = (v) => (v == null ? '' : typeof v == 'string' ? v.trim() : typeof v == 'number' ? String(v) : '');
const arr = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);

// 一段章节输出的问题：检定写法认不出、获取写了检定却没技能、疑似漏判定。返回 {kind, where, text}[]
export function chunkProblems(obj, srcText, key) {
    let problems = [],
        clues = chapterClues(obj).map((c) => {
            let { check, problem } = readCheck(c.检定 ?? c.判定);
            problem && problems.push({ kind: 'check-format', where: key, text: `${text(c.id) || '线索'}：${problem}` });
            text(c.获取) === '检定' && !check && problems.push({ kind: 'check-missing', where: key, text: `${text(c.id) || '线索'}：获取写了检定，但没写技能` });
            return { id: text(c.id), check };
        });
    return [...problems, ...suspectChecks(srcText, { id: key, clues })];
}

// 整份模组的校验：normalizeModule 的问题 + 按章节段的疑似漏判定（对着这一段产出的线索，在最终模组里找）。mod = job.mod
export function revalidate(raw, srcText, mod) {
    let { module, problems } = normalizeModule(raw),
        index = moduleClueIndex(module),
        out = [...problems];
    for (let ck of (mod && mod.chunks) || []) {
        let e = ((mod.chapters || {})[ck.key] || {}).obj;
        if (!e) continue;
        let clues = chapterClues(e)
            .map((c) => index.get(text(c.id)))
            .filter(Boolean);
        out.push(...suspectChecks(srcText.slice(ck.start, ck.end), { id: ck.key, clues }));
    }
    return { module, problems: out };
}

export function composeRaw({ structure, premise, lore, truth, schedule, scenes, npcs, timeline, endings }) {
    let out = { 结构: structure || '混合' };
    premise && (out.开场前提 = premise);
    lore && (out.世界百科 = lore);
    truth && (out.真相 = truth);
    schedule && schedule.length && (out.日程 = schedule);
    out.场景 = scenes;
    npcs && npcs.length && (out.NPC = npcs);
    timeline && timeline.length && (out.时间线 = timeline);
    endings && endings.length && (out.结局 = endings);
    return out;
}

// 存进项目：project.trpg.module / moduleYaml。运行时分流靠线索推进（isClueMode），顺带切过去。
export function saveModule(view, projectId, module, yaml) {
    view.data.updateProject(projectId, (p) => ({
        ...p,
        clue: normalizeClue({ ...p.clue, mode: 'clue' }),
        trpg: { ...(p.trpg || { on: !0, rule: 'coc7' }), on: !0, module, moduleYaml: yaml },
    }));
}

// NPC 的玩家可见部分并进现有人物档案：按名字合并，已有的（含用户手改的）不覆盖，用户删过的名字（peopleSeen）不补回
export function writePeople(view, projectId, npcs) {
    let people = arr(npcs)
        .filter(isPlainObject)
        .map((n) => ({
            名称: text(n.名字),
            别名: arr(n.别名).map(text).filter(Boolean),
            外貌: n.外貌,
            性格: n.性格,
            口吻: n.口吻,
            对玩家的态度: n.对玩家的态度,
            底线: n.底线,
            台词: n.台词,
            名字保密: n.名字保密,
        }));
    if (!people.length) return;
    view.data.updateProject(projectId, (p) => {
        let seen = (p.trpg && p.trpg.peopleSeen) || [],
            lines = (p.personas && p.personas.lines) || [],
            r = peopleLines({ 人物: people }, lines, seen);
        return r.lines.length ? { ...p, personas: normalizePersonas({ ...p.personas, lines: [...lines, ...r.lines] }), trpg: { ...p.trpg, peopleSeen: [...new Set([...seen, ...r.names])] } } : p;
    });
    view.runtime.refresh && view.runtime.refresh();
}

export async function runModImport({ view, jobId, text: rawText, still, ask, runPool, concurrency = 3 }) {
    let store = view.data.imports,
        projectId = view.projectId,
        src = normalizeText(rawText),
        mod = () => store.get(jobId).mod || {},
        patch = (o) => store.update(jobId, (j) => ({ ...j, mod: { ...(j.mod || {}), ...o } })),
        patchChunk = (key, entry) => store.update(jobId, (j) => ({ ...j, mod: { ...(j.mod || {}), chapters: { ...((j.mod || {}).chapters || {}), [key]: entry } } })),
        redraw = () => view.renderBody(),
        needs = store.get(jobId).needs || '';

    // 1. 结构识别（只出骨架）
    if (!mod().structure) {
        let { text: input, byHeads } = structureInput(src),
            parsed = null,
            error = '';
        for (let k = 0; k < 2 && !parsed; k++) {
            try {
                parsed = parseStructure(await ask(k ? '结构识别（重试）' : '结构识别', structureMessages({ input, byHeads, needs })));
            } catch (e) {
                if (e && e.name === 'AbortError') throw e;
                error = (e && e.message) || String(e);
            }
            if (!still()) return;
        }
        if (!parsed) throw new Error(`结构识别失败：${error}`);
        await patch({ structure: parsed, step: 'scenes' });
        redraw();
    }
    let structure = mod().structure;

    // 2. 按原文章节切段
    let split = splitByChapters(src, structure.chapters),
        chunks = split.scenes.flatMap((c) => c.chunks.map((x, k) => ({ key: `${c.id}#${k}`, chapterId: c.id, name: c.name, beat: c.beat, k, n: c.chunks.length, start: x.start, end: x.end }))),
        chunkText = (ck) => src.slice(ck.start, ck.end);
    await patch({ chunks, missing: split.missing });

    // 3. 逐段提取
    let todo = chunks.filter((ck) => !((mod().chapters || {})[ck.key] || {}).obj);
    await runPool(
        todo.map((ck) => async () => {
            if (!still()) return;
            let r = null;
            for (let attempt = 0; attempt < 2; attempt++) {
                let msgs = chapterMessages({ chapter: ck, chunk: chunkText(ck), k: ck.k, n: ck.n, places: structure.places, beats: structure.beats, needs, short: attempt > 0 });
                r = parseChapterReply(await ask(`章节「${ck.name}」${ck.n > 1 ? `第${ck.k + 1}/${ck.n}段` : ''}${attempt ? '（精简重做）' : ''}`, msgs));
                if (!still()) return;
                if (r.ok) break;
            }
            await patchChunk(ck.key, r.ok ? { obj: r.obj, yaml: stringifyYaml(r.obj) } : { error: r.error });
            redraw();
        }),
        concurrency,
        still,
    );
    if (!still()) return;

    // 4. 程序校验
    let entryOf = (ck) => (mod().chapters || {})[ck.key] || {},
        problemsOf = (ck) => (entryOf(ck).obj ? chunkProblems(entryOf(ck).obj, chunkText(ck), ck.key) : []);
    await patch({ step: 'check' });
    redraw();

    // 5. 只对有问题的段自查一次
    await runPool(
        chunks
            .filter((ck) => entryOf(ck).obj && !entryOf(ck).checked && problemsOf(ck).length)
            .map((ck) => async () => {
                if (!still()) return;
                let e = entryOf(ck),
                    r = parseChapterReply(await ask(`自查「${ck.name}」`, selfCheckMessages({ chapter: ck, source: chunkText(ck).slice(0, 40000), yaml: e.yaml, problems: problemsOf(ck) })));
                if (!still()) return;
                await patchChunk(ck.key, r.ok ? { obj: r.obj, yaml: stringifyYaml(r.obj), checked: !0 } : { ...e, checked: !0 });
                redraw();
            }),
        concurrency,
        still,
    );
    if (!still()) return;

    // 6. 程序归并：地点常驻部分按 id 归并，变化挂到对应幕
    let merged = mergeChapters(
            structure.places,
            structure.beats,
            chunks.filter((ck) => entryOf(ck).obj).map((ck) => ({ beat: ck.beat, obj: entryOf(ck).obj })),
        ),
        // 7. 后台整理
        structureYaml = stringifyYaml({ 结构: structure.structure, 结局数: structure.endings }),
        head = src.slice(0, 8000),
        tail = src.length > 16000 ? src.slice(-8000) : '',
        run = async (label, msgs) => {
            let v = parseOrganizeReply(await ask(label, msgs));
            return v || (still() ? parseOrganizeReply(await ask(`${label}（重做）`, msgs)) : null);
        },
        shared = { structure: structureYaml, scenes: merged.scenes, schedule: merged.schedule, head, tail, needs };
    if (!(mod().organize || {}).a) {
        let a = await run('整理背景与人物', organizeMessages1(shared));
        if (!still()) return;
        a && (await patch({ organize: { ...mod().organize, a } }));
    }
    if (!(mod().organize || {}).b) {
        let b = await run('整理时间线、结局与日程', organizeMessages2({ ...shared, skeleton: structure.beats.length ? stringifyYaml(structure.beats) : '' }));
        if (!still()) return;
        b && (await patch({ organize: { ...mod().organize, b } }));
    }
    let a = (mod().organize || {}).a || {},
        b = (mod().organize || {}).b || {};

    // 8. 合成、规范化、存进项目
    let raw = composeRaw({
            structure: structure.structure,
            premise: a.开场前提,
            lore: a.世界百科,
            truth: a.真相,
            schedule: finalSchedule(b.日程, merged.schedule),
            scenes: merged.scenes,
            npcs: arr(a.NPC).filter(isPlainObject),
            timeline: b.时间线,
            endings: b.结局,
        }),
        yaml = stringifyYaml(raw),
        { module, problems } = revalidate(raw, src, mod());
    for (let id of split.missing) problems.push({ kind: 'chapter-missing', where: id, text: `章节「${(structure.chapters.find((c) => c.id === id) || {}).name || id}」没有在原文里定位到` });
    for (let ck of chunks) entryOf(ck).error && problems.push({ kind: 'chunk-failed', where: ck.key, text: `章节「${ck.name}」提取失败：${entryOf(ck).error}` });
    saveModule(view, projectId, module, yaml);
    await patch({ problems, problemsLeft: problems.length, yaml });

    // 9. NPC 写进人物档案；切片来自提取结果，核对后挂靠地点 id（node），走 trpg-slices 的合并与存储
    writePeople(view, projectId, a.NPC);
    let incoming = chunks.flatMap((ck, i) =>
        sliceItems(((entryOf(ck).obj || {}).切片 || []).slice(0, 8), structure.places).flatMap((it) => verifySlices([it], chunkText(ck), i).map((s) => ({ ...s, node: it.node, stage: ck.beat || '' }))),
    );
    incoming.length && view.data.updateProject(projectId, (p) => (p.trpg ? { ...p, trpg: { ...p.trpg, slices: mergeSlices(p.trpg.slices || [], incoming) } } : p));

    await store.update(jobId, (j) => ({ ...j, step: 'review' }));
    redraw();
}
