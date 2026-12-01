// 跑团新结构读事实表：表格里已核实的线索算拿到（旧版 effectiveFact 里「进度确认或表格确认」的后一半）。
// 表是进度的镜像，聊天回滚时数据库会带着表格一起退回；这里只读、不写，读不到就当没有。
import { acuApi } from '../trpg-clue-runtime.js';
import { cloneTables, readFacts } from '../trpg-clue-tables.js';
import { moduleClueIndex } from './module.js';

// 返回 { 线索id: { floor: -1, by: 'table' } }。没绑定事实表、没有状态列或已核实值（有行即核实，没法区分预建行）时不读
export function modTableGot(project, mod) {
    try {
        let api = acuApi(),
            fb = ((project.clue && project.clue.bindings && project.clue.bindings.facts) || [])[0];
        if (!api || typeof api.exportTableAsJson != 'function' || !fb || !fb.状态列 || fb.已核实值 === undefined || fb.已核实值 === '') return {};
        let { facts } = readFacts(cloneTables(api.exportTableAsJson()), [fb]),
            index = moduleClueIndex(mod),
            out = {};
        for (let [id, f] of facts) f.status === 'confirmed' && index.has(id) && (out[id] = { floor: -1, by: 'table' });
        return out;
    } catch {
        return {};
    }
}
