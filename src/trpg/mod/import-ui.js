// 跑团新结构导入的界面：整理进度、不剧透的审阅页、KP 展开后可编辑的完整 YAML。
// 页面由 trpg-long-import-ui.js 的 renderImport 分流进来；按钮 data-act 的 import-run / import-stop 沿用旧导入的动作。
import { esc } from '../../ui/dom.js';
import { toast } from '../../host/st.js';
import { parseYaml } from '../../core/yaml.js';
import { isPlainObject } from '../../core/outline.js';
import { normalizeText, saveModule, revalidate } from './import-run.js';

const modState = (view) => {
    let all = view.tabState('import'),
        id = view.projectId || '';
    return all[id] || (all[id] = {});
};

const STRUCTURE_WORD = { 线性: '线性推进', 沙盒: '沙盒式', 混合: '混合式' };

function progressCard(view, job, { crumbs, busy, liveText }) {
    let m = job.mod || {},
        chunks = m.chunks || [],
        got = Object.values(m.chapters || {}).filter((e) => e && e.obj).length,
        failed = Object.values(m.chapters || {}).filter((e) => e && e.error).length,
        lines = [
            m.structure ? `结构识别完成，共${m.structure.places.length}个地点、${m.structure.chapters.length}个章节。` : '正在识别模组结构。',
            m.structure && chunks.length ? `已逐段整理${got}/${chunks.length}段${failed ? `，${failed}段失败，点「继续」会重做` : ''}。` : '',
            m.step === 'check' ? '正在核对并整理背景、时间线与结局。' : '',
        ].filter(Boolean);
    return `${crumbs}<div class="pi-card"><h3>导入跑团模组<span class="pi-spacer"></span><button type="button" class="pi-btn is-sm is-ghost" data-act="import-close">回到模组</button></h3>
        ${lines.map((x) => `<p class="pi-hint">${esc(x)}</p>`).join('')}${busy ? `<p class="pi-hint" data-imp-live="${esc(job.id)}">${esc(liveText)}</p>` : ''}
        <div class="pi-tools is-end">${busy ? '<button type="button" class="pi-btn is-sm is-danger" data-act="import-stop">停止</button>' : ''}<button type="button" class="pi-btn is-primary is-sm" data-act="import-run"${busy ? ' disabled' : ''}>${busy ? '<span class="pi-spin"></span>整理中' : m.structure ? '继续' : '开始'}</button></div></div>`;
}

export function renderModImport(view, job, opts) {
    if (job.step !== 'review') return progressCard(view, job, opts);
    let s = modState(view),
        m = job.mod || {},
        project = view.project(),
        mod = (project && project.trpg && project.trpg.module) || null,
        scenes = mod ? mod.scenes.length : ((m.structure && m.structure.places) || []).length,
        endings = mod && mod.endings.length ? mod.endings.length : (m.structure && m.structure.endings) || 0,
        days = mod ? new Set(mod.schedule.map((b) => b.day).filter((d) => d > 0)).size : 0,
        left = m.problemsLeft || 0,
        word = STRUCTURE_WORD[(mod && mod.structure) || (m.structure && m.structure.structure)] || '混合式',
        summary = `识别为${word}：${scenes}个地点${endings ? `、${endings}种结局` : ''}${days ? `、${days}天日程` : ''}`,
        open = !!s.modOpen,
        beats = mod ? mod.schedule : [],
        beatLine = (b, i) => `${b.day ? `第${b.day}天` : `第${i + 1}幕`}${b.slot ? ` ${b.slot}` : ''}：${b.changes.length}处变化${b.next.length > 1 ? `，分支${b.next.length}路` : ''}${b.end ? '，结局' : ''}`;
    return `${opts.crumbs}<div class="pi-card"><h3>导入结果<span class="pi-spacer"></span><button type="button" class="pi-btn is-sm is-ghost" data-act="import-back">返回</button></h3>
        <p class="pi-hint"><b>${esc(summary)}</b></p>
        <p class="pi-hint">${left ? `程序核对后还有${left}处疑点没能自动解决，内容涉及剧情，默认不显示。` : '程序核对没有发现需要处理的问题。'}已保存到模组，可以直接开始游戏。</p>
        ${
            open
                ? `${beats.length ? `<p class="pi-hint"><b>各幕的变化</b></p>${beats.map((b, i) => `<p class="pi-hint">${esc(beatLine(b, i))}</p>`).join('')}` : ''}${(m.problems || []).length ? `<p class="pi-hint"><b>疑点（含剧透）</b></p>${m.problems.map((p) => `<p class="pi-hint is-warn">${esc(p.text)}</p>`).join('')}` : ''}
        <label class="pi-field"><span>完整内容（YAML，可编辑）</span><textarea class="pi-ta" rows="28" data-mod-yaml>${esc((project.trpg && project.trpg.moduleYaml) || m.yaml || '')}</textarea></label>
        <div class="pi-tools is-end"><button type="button" class="pi-btn is-sm is-ghost" data-act="mod-collapse">收起</button><button type="button" class="pi-btn is-primary is-sm" data-act="mod-save">保存修改</button></div>`
                : '<div class="pi-tools is-end"><button type="button" class="pi-btn is-sm" data-act="mod-expand">我是KP，展开完整内容</button></div>'
        }</div>`;
}

export const modImportActions = {
    'mod-expand'(view) {
        ((modState(view).modOpen = !0), view.renderBody());
    },
    'mod-collapse'(view) {
        ((modState(view).modOpen = !1), view.renderBody());
    },
    // 保存编辑后的 YAML：重新规范化、重算疑点，写回项目
    async 'mod-save'(view, target) {
        let jobId = modState(view).jobId,
            store = view.data.imports,
            projectId = view.projectId,
            yaml = target.closest('.pi-card').querySelector('[data-mod-yaml]').value,
            raw;
        try {
            raw = parseYaml(yaml);
        } catch (error) {
            return toast('error', `YAML格式有误，没有保存：${(error && error.message) || error}`);
        }
        if (!isPlainObject(raw)) return toast('error', '内容不是有效的模组格式，没有保存。');
        let job = jobId && store.get(jobId),
            src = job ? normalizeText(await store.source(jobId)) : '',
            { module, problems } = revalidate(raw, src, job && job.mod);
        if (view.projectId !== projectId) return toast('warning', '保存期间切换了项目，没有保存。');
        saveModule(view, projectId, module, yaml);
        job && (await store.update(jobId, (j) => ({ ...j, mod: { ...(j.mod || {}), yaml, problems, problemsLeft: problems.length } })));
        (toast('success', '已保存。'), view.renderBody());
    },
};
