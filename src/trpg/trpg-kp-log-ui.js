// 执行页 KP 卡里的「上轮检测」一行（旧结构、新结构共用）：一句话概览，点开看每条线索和条件的通过情况与理由
import { esc } from '../ui/dom.js';
import { kpSummary, kpOffText } from './trpg-kp-check.js';

// 带判定的线索没通过的原因
const CHECK_WHY = { roll: '判定未成功', text: '正文未写出' };

export function lastCheckHtml(kp) {
    let log = Array.isArray(kp.log) ? kp.log : [],
        last = log[log.length - 1];
    if (!last) return '';
    let row = (ok, text, why) => `<p class="pi-hint"><span class="pi-badge ${ok ? 'is-ok' : 'is-warn'}">${ok ? '通过' : '没通过'}</span> ${esc(text)}${why ? `：${esc(why)}` : ''}</p>`,
        items = [...last.facts.map((x) => row(x.ok, x.label, x.check ? CHECK_WHY[x.check] : x.why)), ...last.conds.map((x) => row(x.ok, x.text, x.why))];
    return `<details class="pi-fold"><summary><b>上轮检测</b><span>${esc(kpSummary(last))}</span></summary>${items.join('') || '<p class="pi-hint">这一轮没有要判断的线索和条件。</p>'}${
        last.off
            ? `<p class="pi-hint is-warn">${esc(kpOffText(last.offKind))}</p>${last.offReason ? `<details class="pi-fold"><summary>查看原因（可能剧透）</summary><p class="pi-hint">${esc(last.offReason)}</p></details>` : ''}`
            : ''
    }</details>`;
}
