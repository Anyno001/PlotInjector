import { PLOT_SUFFIX, PLOT_SCENE_NONE, withSceneTask, sceneTaskCurrent, readPlotScene, readPlotTime, plotOutputOf } from '../core/plot-scene.js';
import { chatMessages, hostWindow } from '../host/st.js';

// 推进预设的复制品和每轮的场景判断（见 core/plot-scene.js）。
// 复制品按聊天绑定（官方 switchPlotPreset 只改当前聊天），原预设改了就重新生成；手改复制品会被覆盖。
// 只给线索模式（跑团项目由外层 runtime.js 挡住）；d.off() 为真时不复制、不切换、不读场景。
// d.timeText()：要加时间判断时返回那一段（大纲里有时间条件、时间绑定能用 SQL 读），否则 ''。
// d.own() 为真（项目设了「用卡自带的推进任务」）：不复制、不追加；正用着复制品就切回原预设；每轮照样读当前预设输出的标签。
// 和复制一样只在 SQLite 存储下生效：原生存储看不到这个开关，项目带着这个值也照旧不读（GPT D69 审阅 P2）。
export const PLOT_WAIT = { ms: 2e3, step: 100 };
const SYNC_GAP_MS = 2e4;
const API_FNS = ['getCurrentPlotPreset', 'getPlotPresetDetails', 'importPlotPresetFromData', 'switchPlotPreset'];

export function createPlotOps(d) {
    let lastSync = 0,
        builtFor = {},
        scene = null,
        time = null;
    const usable = (api) => !!api && API_FNS.every((k) => typeof api[k] == 'function') && !(d.off && d.off());
    const current = (api) => {
        try {
            return String(api.getCurrentPlotPreset() || '');
        } catch {
            return '';
        }
    };
    // 线索模式、SQLite 模式下：确保这个聊天用的是带场景判断的复制品
    async function syncPreset({ force = !1 } = {}) {
        let api = d.api();
        if (!usable(api) || typeof api.querySql != 'function') return;
        if (!force && Date.now() - lastSync < SYNC_GAP_MS) return;
        let cur = current(api);
        // 数据库还没准备好（刚打开酒馆时常见）读不到预设：不算查过，下次照样查
        if (!cur) return;
        lastSync = Date.now();
        let src = cur.endsWith(PLOT_SUFFIX) ? cur.slice(0, -PLOT_SUFFIX.length) : cur,
            name = src + PLOT_SUFFIX,
            base = api.getPlotPresetDetails(src);
        if (!base) return;
        // 复制品留着不删（别的聊天可能还在用），原预设不动
        if (d.own && d.own()) return void (cur !== src && api.switchPlotPreset(src) && d.note(`本聊天的推进预设换回「${src}」（项目用卡自带的推进任务）`));
        let timeText = (d.timeText && d.timeText()) || '',
            want = withSceneTask(base, name, timeText);
        if (!want) return;
        let have = api.getPlotPresetDetails(name),
            key = JSON.stringify(base) + timeText;
        if (!have || (!sceneTaskCurrent(have, base, timeText) && builtFor[name] !== key)) {
            let r = await api.importPlotPresetFromData(want, { overwrite: !0 });
            if (!r || !r.success) return void d.note(`推进预设复制失败：${(r && r.message) || '数据库未返回结果'}`);
            ((builtFor[name] = key), d.note(`已按「${src}」生成推进预设「${name}」`));
        }
        cur !== name && api.switchPlotPreset(name) && d.note(`本聊天的推进预设换成「${name}」`);
    }
    // 推进结果是按读到时那条用户消息的原文做的：记下原文，之后消息被编辑过就不再用（GPT v0.4.20 审阅 R2）。
    // 数据库重新生成时不重跑推进、沿用消息上存的旧结果，所以只能这样认。只在内存里，刷新页面后认不出编辑（已知限制）。
    const readFor = new WeakMap();
    const fresh = (msg) => !!msg && readFor.get(msg) === String(msg.mes ?? '');
    // 本轮的推进结果：这一轮那条用户消息上存的原文。正常发送时数据库稍后才写上，最多等 PLOT_WAIT.ms。
    // type：这次生成的类型。最后一条是用户消息时就是它；右滑、继续时最后一条是 AI 回复，用它前面那条用户消息（数据库不重跑推进，
    // 直接读存着的）；别的情况最后一条不是用户消息时不动已有的判断（试算等不该把本轮跳时清掉）。
    async function awaitScene(type = '') {
        let api = d.api();
        if (!usable(api) || !((d.own && d.own() && typeof api.querySql == 'function') || current(api).endsWith(PLOT_SUFFIX))) return void ((scene = null), (time = null));
        let chat = chatMessages(),
            i = chat.length - 1;
        while (i >= 0 && chat[i] && chat[i].is_system) i--;
        if (i < 0 || !chat[i]) return void ((scene = null), (time = null));
        let tailUser = !!chat[i].is_user;
        if (!tailUser && type !== 'swipe' && type !== 'continue') return;
        while (i >= 0 && !(chat[i] && chat[i].is_user)) i--;
        ((scene = null), (time = null));
        if (i < 0) return;
        let msg = chat[i],
            end = Date.now() + PLOT_WAIT.ms,
            text = plotOutputOf(msg);
        while (tailUser && !text && Date.now() < end) (await new Promise((r) => hostWindow().setTimeout(r, PLOT_WAIT.step)), (text = plotOutputOf(msg)));
        if (!text) return void d.note('本轮没读到剧情推进的结果，场景按填表结果走');
        readFor.has(msg) || readFor.set(msg, String(msg.mes ?? ''));
        if (!fresh(msg)) return void d.note('这条用户消息改过，存着的剧情推进结果对应改之前的内容，本轮不用（场景、时间按表格走）');
        let uid = readPlotScene(text);
        scene = { msg, uid: uid && uid !== PLOT_SCENE_NONE ? uid : '' };
        d.note(uid ? `剧情推进判断本轮${scene.uid ? `进入场景${scene.uid}` : '没有进入新场景'}` : '剧情推进的结果里没有场景判断');
        let t = readPlotTime(text);
        t && ((time = { msg, value: t }), d.note(`剧情推进判断本轮时间跳到 ${t}`));
    }
    // 本轮判断出的时间跳跃（同样只认这一轮那条用户消息）
    function roundTime() {
        if (!time || (d.off && d.off())) return '';
        let chat = chatMessages();
        for (let i = chat.length - 1; i >= 0; i--) if (chat[i] && chat[i].is_user) return chat[i] === time.msg && fresh(time.msg) ? time.value : '';
        return '';
    }
    // 本轮判断出的场景（只认这一轮那条用户消息仍是最后一条用户消息时）
    function roundScene() {
        if (!scene || !scene.uid || (d.off && d.off())) return '';
        let chat = chatMessages();
        for (let i = chat.length - 1; i >= 0; i--) if (chat[i] && chat[i].is_user) return chat[i] === scene.msg && fresh(scene.msg) ? scene.uid : '';
        return '';
    }
    return { syncPreset, awaitScene, roundScene, roundTime, clear: () => ((scene = null), (time = null), (lastSync = 0)) };
}
