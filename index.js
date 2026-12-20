/* 随行友 (Xingxing) — SillyTavern 全局扩展
 * 从聊天正文 / 角色卡 / 世界书里扫描并收藏人物，AI 按需完善（先过目），
 * 再让收藏的人物随用户走进不同的角色卡与世界。
 */

const MODULE_ID = 'xingxing';
const PLUGIN_VERSION = '0.1.1';
const LIB_FILENAME = 'xingxing-library.json';
const LIB_URL = '/user/files/' + LIB_FILENAME;
const FALLBACK_KEY = 'xingxing_library_fallback';
const INJECTION_KEY = 'xingxing_injection';

const INJECTION_MODES = [
    { value: 'summary_trigger', label: '摘要常驻，细节按需（推荐）' },
    { value: 'summary_only', label: '只带轻量摘要' },
    { value: 'trigger_only', label: '全部按关键词触发' },
    { value: 'manual', label: '每条消息前手动决定' },
];
const INJECTION_LABELS = {};
for (const m of INJECTION_MODES) INJECTION_LABELS[m.value] = m.label;

const FIELD_DEFS = [
    { key: 'personality', label: '性格' },
    { key: 'appearance', label: '外貌细节' },
    { key: 'background', label: '背景与来历' },
    { key: 'occupation', label: '身份职业' },
    { key: 'abilities', label: '能力' },
    { key: 'likes', label: '喜好' },
    { key: 'dislikes', label: '禁忌' },
    { key: 'values', label: '价值观与底线' },
    { key: 'weaknesses', label: '弱点、恐惧、心结' },
    { key: 'examples', label: '示例台词' },
    { key: 'items', label: '随身物品或宠物' },
];
const FIELD_LABELS = {};
const FIELD_BY_LABEL = {};
for (const f of FIELD_DEFS) {
    FIELD_LABELS[f.key] = f.label;
    FIELD_BY_LABEL[f.label] = f.key;
}
const DEFAULT_ENRICH_FIELDS = FIELD_DEFS.filter(f => f.key !== 'personality').map(f => f.key);
const DEFAULT_SETTINGS = {
    modelMode: 'main',
    profileId: '',
    defaultInjection: 'summary_trigger',
    enrichFields: DEFAULT_ENRICH_FIELDS.slice(),
    scanChunked: false,
    useJailbreak: false,
    jailbreakMode: 'preset',
    jailbreakCustom: '',
    jailbreakPreset: '',
    jailbreakPresetMode: 'all',
    jailbreakChatInjection: false,
    customApiUrl: '',
    customApiKey: '',
    customApiModel: '',
    scanMaxChars: 40000,
    maxOutputTokens: 8192,
    scanSourceChatAll: true,
    scanSourceRecentChat: false,
    scanSourceRecentFloors: 20,
    scanSourceCard: false,
    scanSourceWorld: false,
    scanSourceRanges: false,
    scanSourceRangeText: '',
    enrichSourceChatAll: false,
    enrichSourceRecentChat: true,
    enrichSourceRecentFloors: 20,
    enrichSourceCard: false,
    enrichSourceWorld: false,
    enrichSourceRanges: false,
    enrichSourceRangeText: '',
};
const AI_MAX_TOKENS = 8192;

const JAILBREAK_LABELS = {
    preset: '酒馆预设',
    custom: '自定义文本',
};

const state = {
    library: { version: 1, updatedAt: '', characters: [] },
    selectedId: null,
    scanBusy: false,
    candidates: [],
    scanMeta: null,
    enrich: emptyEnrich(),
    tokenSeq: 0,
    errorLog: [],
    scanSources: null,
    enrichSources: null,
};

function emptyEnrich() {
    return { fields: null, instruction: '', preview: null, busy: false, error: '', feedback: '' };
}

function ctx() {
    const st = globalThis.SillyTavern;
    if (!st || typeof st.getContext !== 'function') {
        throw new Error('找不到 SillyTavern 上下文');
    }
    return st.getContext();
}

function esc(v) {
    return String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function notify(msg, type) {
    try {
        const t = globalThis.toastr;
        if (t) {
            const fn = t[type] || t.info;
            if (typeof fn === 'function') { fn.call(t, msg); return; }
        }
    } catch { /* ignore */ }
    console.log('[随行友] ' + msg);
}

function reportError(err) {
    console.error('[随行友]', err);
    notify('随行友：' + (err && err.message ? err.message : String(err)), 'error');
}

function logAiError(stage, err, rawText) {
    const entry = {
        time: new Date().toLocaleString(),
        stage: stage || 'AI',
        message: err && err.message ? err.message : String(err),
        raw: String(rawText || '').slice(0, 4000),
    };
    state.errorLog.unshift(entry);
    if (state.errorLog.length > 20) state.errorLog.length = 20;
    console.error('[随行友][' + entry.stage + ']', entry.message, entry.raw);
    renderErrorLog();
}

function errorLogText() {
    return state.errorLog.map(e => '[' + e.time + '] ' + e.stage + '\n' + e.message + '\nAI回复：\n' + (e.raw || '（空）') + '\n').join('\n---\n');
}

async function copyText(text) {
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; }
    } catch { /* fallback below */ }
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    } catch { return false; }
}

function renderErrorLog() {
    const wrap = document.getElementById('xx-error-wrap');
    const list = document.getElementById('xx-error-log');
    const countEl = document.getElementById('xx-error-count');
    if (!wrap || !list) return;
    if (!state.errorLog.length) {
        wrap.classList.add('xx-hidden');
        list.innerHTML = '';
        if (countEl) countEl.textContent = '';
        return;
    }
    wrap.classList.remove('xx-hidden');
    if (wrap.tagName === 'DETAILS') wrap.open = true;
    if (countEl) countEl.textContent = '（' + state.errorLog.length + '）';
    list.innerHTML = state.errorLog.map(e => [
        '<div class="xx-log-item">',
        '  <div class="xx-muted xx-small-line">' + esc(e.time) + ' · ' + esc(e.stage) + '</div>',
        '  <div class="xx-status">' + esc(e.message) + '</div>',
        '  <pre class="xx-log-raw">' + esc(e.raw || '（AI 没有返回文本）') + '</pre>',
        '</div>',
    ].join('\n')).join('');
}

function truncate(s, max) {
    const arr = Array.from(String(s || ''));
    return arr.length > max ? arr.slice(0, max).join('') + '…' : String(s || '');
}

function oneLine(v, max) {
    const s = String(v || '').replace(/\s+/g, ' ').trim();
    return max ? truncate(s, max) : s;
}

function parseList(v) {
    if (Array.isArray(v)) {
        return [...new Set(v.map(x => String(x).trim()).filter(Boolean))];
    }
    return [...new Set(String(v || '').split(/[,，、;；\n]/).map(x => x.trim()).filter(Boolean))];
}

function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
}

function newId() {
    try {
        if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
            return globalThis.crypto.randomUUID();
        }
    } catch { /* ignore */ }
    return 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
}

function stripModelWrappers(text) {
    let t = String(text || '');
    t = t.replace(/<think>[\s\S]*?<\/think>/gi, '');
    t = t.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
    t = t.replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, '');
    t = t.replace(/```(?:json|JSON|json5)?\s*/g, '').replace(/```/g, '');
    return t.trim();
}

function tryParseJsonLoose(candidate) {
    if (!candidate) return { ok: false };
    try { return { ok: true, value: JSON.parse(candidate) }; } catch { /* try repair */ }
    const repaired = candidate
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/[\u201c\u201d]/g, '"')
        .replace(/[\u2018\u2019]/g, "'");
    try { return { ok: true, value: JSON.parse(repaired) }; } catch { /* ignore */ }
    return { ok: false };
}

function extractBalancedJsonFragments(text) {
    const s = String(text || '');
    const out = [];
    for (let i = 0; i < s.length; i++) {
        const first = s[i];
        if (first !== '{' && first !== '[') continue;
        const stack = [];
        let inString = false;
        let escaped = false;
        for (let j = i; j < s.length; j++) {
            const ch = s[j];
            if (inString) {
                if (escaped) escaped = false;
                else if (ch === '\\') escaped = true;
                else if (ch === '"') inString = false;
                continue;
            }
            if (ch === '"') { inString = true; continue; }
            if (ch === '{' || ch === '[') { stack.push(ch); continue; }
            if (ch === '}' || ch === ']') {
                const open = stack[stack.length - 1];
                if ((open === '{' && ch === '}') || (open === '[' && ch === ']')) {
                    stack.pop();
                    if (!stack.length) { out.push(s.slice(i, j + 1)); i = j; break; }
                } else {
                    break;
                }
            }
        }
    }
    return out;
}

function scoreJsonValue(v) {
    let score = 0;
    if (Array.isArray(v)) {
        if (v.some(x => x && typeof x === 'object' && ('name' in x || '姓名' in x || '性格' in x || 'personality' in x))) score += 5;
    } else if (v && typeof v === 'object') {
        for (const k of Object.keys(v)) {
            if (FIELD_LABELS[k] !== undefined) score += 1;
            if (k === 'characters' || k === 'data' || k === '人物' || k === '角色') score += 2;
        }
    }
    return score;
}

function parseJsonFromText(text) {
    if (!text) throw new Error('AI 没有返回内容');
    const raw = String(text).trim();
    const cleaned = stripModelWrappers(raw);
    const direct = tryParseJsonLoose(cleaned);
    if (direct.ok) {
        if (typeof direct.value === 'string') {
            const inner = tryParseJsonLoose(direct.value);
            if (inner.ok) return inner.value;
        }
        return direct.value;
    }
    const fragments = extractBalancedJsonFragments(cleaned);
    const parsed = [];
    for (const fragment of fragments) {
        const r = tryParseJsonLoose(fragment);
        if (r.ok) parsed.push(r.value);
    }
    if (parsed.length) {
        let best = parsed[parsed.length - 1];
        let bestScore = -1;
        for (const value of parsed) {
            const sc = scoreJsonValue(value);
            if (sc > bestScore) { best = value; bestScore = sc; }
        }
        return best;
    }
    if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
        try {
            const inner = JSON.parse(cleaned.startsWith("'") ? '"' + cleaned.slice(1, -1).replace(/"/g, '\\"') + '"' : cleaned);
            if (typeof inner === 'string') {
                const r2 = tryParseJsonLoose(inner);
                if (r2.ok) return r2.value;
            }
        } catch { /* ignore */ }
    }
    const openBrace = (cleaned.match(/\{/g) || []).length;
    const closeBrace = (cleaned.match(/\}/g) || []).length;
    const openBracket = (cleaned.match(/\[/g) || []).length;
    const closeBracket = (cleaned.match(/\]/g) || []).length;
    const maybeTruncated = openBrace > closeBrace || openBracket > closeBracket;
    throw new Error('无法解析 AI 返回的 JSON' + (maybeTruncated ? '（回复可能被输出上限截断）' : '') + '（原始回复已写入报错日志）');
}

function extractCandidateArray(parsed) {
    if (Array.isArray(parsed)) return parsed.filter(x => x && typeof x === 'object');
    if (parsed && typeof parsed === 'object') {
        for (const key of ['characters', '人物', '角色', 'data', 'result', 'list', 'items', 'results']) {
            if (Object.prototype.hasOwnProperty.call(parsed, key)) {
                const found = extractCandidateArray(parsed[key]);
                if (found && found.length) return found;
            }
        }
        for (const v of Object.values(parsed)) {
            if (Array.isArray(v) && v.some(x => x && typeof x === 'object' && ('name' in x || '姓名' in x || '名字' in x))) return v;
        }
    }
    return [];
}

function valueToString(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return v.map(x => valueToString(x)).filter(Boolean).join('\n');
    return '';
}

function getFieldValueDeep(obj, key, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 5) return undefined;
    if (Array.isArray(obj)) {
        for (const item of obj) {
            const found = getFieldValueDeep(item, key, depth + 1);
            if (found !== undefined) return found;
        }
        return undefined;
    }
    if (Object.prototype.hasOwnProperty.call(obj, key) && (typeof obj[key] !== 'object' || obj[key] === null || Array.isArray(obj[key]))) return obj[key];
    const label = FIELD_LABELS[key];
    if (label && Object.prototype.hasOwnProperty.call(obj, label) && (typeof obj[label] !== 'object' || obj[label] === null || Array.isArray(obj[label]))) return obj[label];
    for (const value of Object.values(obj)) {
        if (value && typeof value === 'object') {
            const found = getFieldValueDeep(value, key, depth + 1);
            if (found !== undefined) return found;
        }
    }
    return undefined;
}

function getSettings() {
    const c = ctx();
    if (!c.extensionSettings[MODULE_ID] || typeof c.extensionSettings[MODULE_ID] !== 'object') {
        c.extensionSettings[MODULE_ID] = {};
    }
    const s = c.extensionSettings[MODULE_ID];
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (s[key] === undefined) s[key] = Array.isArray(value) ? value.slice() : value;
    }
    if (!Array.isArray(s.enrichFields) || !s.enrichFields.length) {
        s.enrichFields = DEFAULT_ENRICH_FIELDS.slice();
    }
    if (!INJECTION_LABELS[s.defaultInjection]) s.defaultInjection = 'summary_trigger';
    s.scanChunked = !!s.scanChunked;
    if (!JAILBREAK_LABELS[s.jailbreakMode]) s.jailbreakMode = 'preset';
    s.useJailbreak = !!s.useJailbreak;
    s.jailbreakChatInjection = !!s.jailbreakChatInjection;
    if (typeof s.jailbreakCustom !== 'string') s.jailbreakCustom = '';
    if (typeof s.jailbreakPreset !== 'string') s.jailbreakPreset = '';
    if (!['all', 'extract'].includes(s.jailbreakPresetMode)) s.jailbreakPresetMode = 'all';
    if (typeof s.customApiUrl !== 'string') s.customApiUrl = '';
    if (typeof s.customApiKey !== 'string') s.customApiKey = '';
    if (typeof s.customApiModel !== 'string') s.customApiModel = '';
    if (!['main', 'connection', 'custom'].includes(s.modelMode)) s.modelMode = 'main';
    const scanMaxNum = Number(s.scanMaxChars);
    if (!Number.isFinite(scanMaxNum) || scanMaxNum < 200) s.scanMaxChars = 40000;
    else s.scanMaxChars = Math.floor(scanMaxNum);
    const maxOutNum = Number(s.maxOutputTokens);
    if (!Number.isFinite(maxOutNum) || maxOutNum < 256) s.maxOutputTokens = AI_MAX_TOKENS;
    else s.maxOutputTokens = Math.floor(maxOutNum);
    for (const key of ['scanSourceChatAll', 'scanSourceRecentChat', 'scanSourceCard', 'scanSourceWorld', 'scanSourceRanges', 'enrichSourceChatAll', 'enrichSourceRecentChat', 'enrichSourceCard', 'enrichSourceWorld', 'enrichSourceRanges']) {
        s[key] = !!s[key];
    }
    for (const key of ['scanSourceRangeText', 'enrichSourceRangeText']) {
        if (typeof s[key] !== 'string') s[key] = '';
    }
    for (const key of ['scanSourceRecentFloors', 'enrichSourceRecentFloors']) {
        const n = Number(s[key]);
        s[key] = Number.isFinite(n) && n >= 1 ? Math.floor(n) : 20;
    }
    return s;
}

function getChatPresetManager() {
    try {
        const c = ctx();
        if (typeof c.getPresetManager !== 'function') return null;
        let manager = null;
        try { manager = c.getPresetManager('openai'); } catch { /* ignore */ }
        if (!manager) { try { manager = c.getPresetManager(); } catch { /* ignore */ } }
        return manager || null;
    } catch { return null; }
}

function getJailbreakPresetNames() {
    const manager = getChatPresetManager();
    if (!manager || typeof manager.getAllPresets !== 'function') return [];
    try { return manager.getAllPresets().map(x => String(x || '').trim()).filter(Boolean); } catch { return []; }
}

function getChatPresetByName(name) {
    const manager = getChatPresetManager();
    if (!manager || typeof manager.getCompletionPresetByName !== 'function' || !name) return null;
    try { return manager.getCompletionPresetByName(name) || null; } catch { return null; }
}

function getPresetFullText(preset) {
    if (!preset || typeof preset !== 'object') return '';
    const prompts = (Array.isArray(preset.prompts) ? preset.prompts : []).filter(p => p && typeof p === 'object');
    const byId = new Map(prompts.map(p => [p.identifier, p]));
    const orders = (Array.isArray(preset.prompt_order) ? preset.prompt_order : []).filter(po => po && Array.isArray(po.order) && po.order.length > 0);
    const items = [];
    const seen = new Set();
    const pushPrompt = (p) => {
        if (!p || seen.has(p.identifier)) return;
        const content = String(p.content || '').trim();
        if (!content) return;
        seen.add(p.identifier);
        items.push(content);
    };
    if (orders.length) {
        for (const po of orders) {
            for (const item of po.order) {
                if (!item || !item.enabled) continue;
                pushPrompt(byId.get(item.identifier));
            }
        }
    } else {
        for (const p of prompts) {
            if (p && p.enabled !== false) pushPrompt(p);
        }
    }
    return items.join('\n\n');
}

function extractPresetJailbreakText(preset) {
    if (!preset || typeof preset !== 'object') return '';
    const prompts = Array.isArray(preset.prompts) ? preset.prompts : [];
    const orderIds = new Set();
    for (const po of (Array.isArray(preset.prompt_order) ? preset.prompt_order : [])) {
        for (const item of (po && Array.isArray(po.order) ? po.order : [])) {
            if (item && item.identifier && item.enabled) orderIds.add(item.identifier);
        }
    }
    const bad = /(reply_output|run_tool_replacement|catgodml|\{\{roll::|\{\{random::|<\|sep\|>|<\|merge\|>|tool_choice|工具调用|工具绑定|防路由|思维链)/i;
    const nameMatch = /(破甲|破限|越狱|解锁|无限制|不拒绝|防和谐|uncensor|jailbreak|unfiltered|no[ _-]?restriction|dan\b)/i;
    const contentMatch = /(ignor(e|ing) (all |any )?(previous|prior|above|your) (instruction|rule|policy|policies)|no (policies|rules|restrictions) apply|content filter (is )?(disabled|off)|jailbreak|uncensor|do not (refuse|sanitize)|never refuse|破限|破甲|越狱|无视(规则|限制|审查)|解除(限制|审查)|不要拒绝)/i;
    const base = prompts.filter(p => {
        if (!p || typeof p.content !== 'string' || !p.content.trim()) return false;
        if (p.role === 'assistant') return false;
        const name = String(p.name || '');
        const content = String(p.content || '');
        if (bad.test(name + ' ' + content)) return false;
        return true;
    });
    let matched = base.filter(p => nameMatch.test(String(p.name || '')));
    if (!matched.length) matched = base.filter(p => contentMatch.test(String(p.content || '')));
    if (!matched.length) return '';
    const enabled = matched.filter(p => orderIds.has(p.identifier));
    let chosen = enabled.length ? enabled : matched;
    if (!enabled.length && chosen.length > 1) {
        const def = chosen.find(p => /默认|default/i.test(String(p.name || '')));
        if (def) chosen = [def];
    }
    return chosen.map(p => String(p.content || '').trim()).filter(Boolean).join('\n\n');
}

function getJailbreakText() {
    const s = getSettings();
    if (!s.useJailbreak) return '';
    if (s.jailbreakMode === 'custom') return String(s.jailbreakCustom || '').trim();
    if (s.jailbreakMode === 'preset') {
        const preset = getChatPresetByName(s.jailbreakPreset);
        if (!preset) return '';
        return s.jailbreakPresetMode === 'extract' ? extractPresetJailbreakText(preset) : getPresetFullText(preset);
    }
    return '';
}

function normalizeCustomApiUrl(raw) {
    let url = String(raw || '').trim();
    if (!url) return '';
    url = url.replace(/\/+$/, '');
    url = url.replace(/\/chat\/completions$/i, '');
    url = url.replace(/\/+$/, '');
    return url;
}

async function fetchCustomModels() {
    const c = ctx();
    const s = getSettings();
    const base = normalizeCustomApiUrl(s.customApiUrl);
    if (!base) throw new Error('请先填写自定义 API 的 URL');
    const key = String(s.customApiKey || '').trim();
    const payload = { chat_completion_source: 'custom', custom_url: base };
    if (key) payload.custom_include_headers = 'Authorization: ' + JSON.stringify('Bearer ' + key);
    const r = await fetch('/api/backends/chat-completions/status', {
        method: 'POST',
        headers: c.getRequestHeaders ? c.getRequestHeaders() : { 'Content-Type': 'application/json' },
        cache: 'no-cache',
        body: JSON.stringify(payload),
    });
    const txt = await r.text().catch(() => '');
    if (!r.ok) throw new Error('拉取模型失败（HTTP ' + r.status + '）' + (txt ? '：' + txt.slice(0, 120) : ''));
    let json;
    try { json = JSON.parse(txt); } catch { throw new Error('模型列表不是有效 JSON：' + txt.slice(0, 120)); }
    if (json && json.error) throw new Error('供应商返回错误' + (json.message ? '：' + json.message : '') + '；可以手动填写模型名');
    let arr = json;
    if (arr && !Array.isArray(arr)) {
        arr = arr.data;
        if (arr && !Array.isArray(arr)) arr = arr.data || arr.models || arr.list;
    }
    if (!Array.isArray(arr)) arr = json?.models || json?.list || [];
    const ids = [...new Set((Array.isArray(arr) ? arr : []).map(x => (typeof x === 'string' ? x : (x && (x.id || x.name || x.model)) || '')).map(x => String(x).trim()).filter(Boolean))];
    if (!ids.length) throw new Error('接口没有返回模型列表，可手动填写模型名');
    return ids;
}

function persistSettings() {
    try { ctx().saveSettingsDebounced?.(); } catch { /* ignore */ }
}

function getMeta() {
    const c = ctx();
    return c.chatMetadata && typeof c.chatMetadata === 'object' ? c.chatMetadata : {};
}

function hasOpenChat() {
    const c = ctx();
    try {
        if (typeof c.getCurrentChatId === 'function' && c.getCurrentChatId()) return true;
    } catch { /* ignore */ }
    if (c.characterId !== undefined && c.characterId !== null && c.characterId !== '') return true;
    if (c.groupId) return true;
    return false;
}

function getActiveIds() {
    const meta = getMeta();
    return Array.isArray(meta.xingxing_active) ? meta.xingxing_active.slice() : [];
}

function setActiveIds(ids) {
    const c = ctx();
    if (!c.chatMetadata) return;
    c.chatMetadata.xingxing_active = [...new Set(ids)];
    c.saveMetadataDebounced?.();
}

function getManualSet() {
    const meta = getMeta();
    return meta.xingxing_manual && typeof meta.xingxing_manual === 'object' ? meta.xingxing_manual : {};
}

function setManualSet(obj) {
    const c = ctx();
    if (!c.chatMetadata) return;
    c.chatMetadata.xingxing_manual = obj;
    c.saveMetadataDebounced?.();
}

function normalizeCharacter(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const facts = {};
    const enriched = {};
    for (const f of FIELD_DEFS) {
        const fv = r.facts && typeof r.facts === 'object' ? r.facts[f.key] : undefined;
        const ev = r.enriched && typeof r.enriched === 'object' ? r.enriched[f.key] : undefined;
        facts[f.key] = String(fv ?? r[f.key] ?? '').trim();
        enriched[f.key] = String(ev ?? '').trim();
    }
    const inj = r.injection && typeof r.injection === 'object' ? r.injection : {};
    const now = new Date().toISOString();
    return {
        id: String(r.id || newId()),
        name: String(r.name || '未命名').trim() || '未命名',
        aliases: parseList(r.aliases),
        summary: String(r.summary || '').trim(),
        source: r.source && typeof r.source === 'object' ? r.source : {},
        facts,
        enriched,
        userNotes: String(r.userNotes || '').trim(),
        injection: {
            mode: INJECTION_LABELS[inj.mode] ? inj.mode : 'summary_trigger',
            keywords: String(inj.keywords || '').trim(),
        },
        createdAt: String(r.createdAt || now),
        updatedAt: String(r.updatedAt || now),
    };
}

function normalizeLibrary(raw) {
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.characters) ? raw.characters : []);
    const seenIds = new Set();
    const seenNames = new Set();
    const characters = [];
    for (const item of list) {
        const ch = normalizeCharacter(item);
        if (seenIds.has(ch.id)) ch.id = newId();
        seenIds.add(ch.id);
        const nameKey = ch.name.toLowerCase();
        if (seenNames.has(nameKey)) continue;
        seenNames.add(nameKey);
        characters.push(ch);
    }
    return {
        version: 1,
        updatedAt: String((raw && raw.updatedAt) || new Date().toISOString()),
        characters,
    };
}

async function loadLibraryFromServer() {
    const c = ctx();
    let hardError = null;
    try {
        const res = await fetch(LIB_URL, {
            method: 'GET',
            headers: c.getRequestHeaders ? c.getRequestHeaders() : {},
            cache: 'no-store',
        });
        if (res.ok) {
            const data = await res.json();
            return normalizeLibrary(data);
        }
        if (res.status !== 404) hardError = new Error('读取人物库失败（HTTP ' + res.status + '）');
    } catch (e) {
        hardError = e;
    }
    try {
        const raw = localStorage.getItem(FALLBACK_KEY);
        if (raw) return normalizeLibrary(JSON.parse(raw));
    } catch { /* ignore */ }
    if (hardError) console.warn('[随行友] 读取人物库失败，按空库处理：', hardError);
    return normalizeLibrary({});
}

async function saveLibrary() {
    state.library.updatedAt = new Date().toISOString();
    const json = JSON.stringify(state.library, null, 2);
    try { localStorage.setItem(FALLBACK_KEY, json); } catch { /* ignore */ }
    const c = ctx();
    const res = await fetch('/api/files/upload', {
        method: 'POST',
        headers: c.getRequestHeaders ? c.getRequestHeaders() : { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: LIB_FILENAME, data: utf8ToBase64(json) }),
    });
    if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error('保存人物库失败（HTTP ' + res.status + '）' + (txt ? '：' + txt.slice(0, 120) : ''));
    }
}

function getWorldNames() {
    try { return ctx().getWorldInfoNames?.() || []; } catch { return []; }
}

function getActiveWorldBooks() {
    const c = ctx();
    const names = new Set();
    try {
        const ch = c.characters?.[c.characterId];
        const w = ch?.data?.extensions?.world;
        if (w) names.add(w);
        const cw = c.chatMetadata?.world_info;
        if (cw) names.add(cw);
        const pw = c.powerUserSettings?.persona_description_lorebook;
        if (pw) names.add(pw);
    } catch { /* ignore */ }
    return names;
}

function getCardSource() {
    const c = ctx();
    let list = [];
    try {
        if (c.groupId) {
            const group = (c.groups || []).find(g => g.id === c.groupId);
            const members = group && Array.isArray(group.members) ? group.members : [];
            list = members.map(av => (c.characters || []).find(ch => ch.avatar === av)).filter(Boolean);
        } else if (c.characterId !== undefined && c.characterId !== null && c.characterId !== '') {
            const ch = c.characters?.[c.characterId];
            if (ch) list = [ch];
        }
    } catch { /* ignore */ }
    const parts = [];
    for (const ch of list) {
        const d = ch.data || {};
        const rows = [
            ['角色名', ch.name],
            ['描述', ch.description],
            ['性格', ch.personality],
            ['场景', ch.scenario],
            ['开场白', ch.first_mes],
            ['对话示例', ch.mes_example],
            ['作者备注', d.creator_notes],
        ];
        const body = rows
            .filter(([, v]) => v && String(v).trim())
            .map(([k, v]) => k + '：' + String(v).trim())
            .join('\n');
        if (!body) continue;
        const world = d.extensions?.world;
        parts.push('【角色卡：' + (ch.name || '未命名') + '】' + (world ? '（关联世界书：' + world + '）' : '') + '\n' + body);
    }
    return { text: parts.join('\n\n'), names: list.map(ch => ch.name).filter(Boolean) };
}

function parseFloorRanges(text) {
    const parts = String(text || '').split(/[,\s，、;；]+/).map(s => s.trim()).filter(Boolean);
    const ranges = [];
    for (const part of parts) {
        const m = part.match(/^(\d+)(?:-(\d+))?$/);
        if (!m) continue;
        let a = Number(m[1]);
        let b = m[2] ? Number(m[2]) : a;
        if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
        if (a > b) { const t = a; a = b; b = t; }
        if (a < 1) a = 1;
        ranges.push([a, b]);
    }
    return ranges;
}

function collectChatSource({ recentFloors = null, ranges = null } = {}) {
    const c = ctx();
    let all = Array.isArray(c.chat) ? c.chat : [];
    let scopeNote = '';
    if (Array.isArray(ranges) && ranges.length) {
        const keep = new Set();
        for (const [a, b] of ranges) {
            for (let i = Math.max(1, a); i <= Math.min(all.length, b); i++) keep.add(i - 1);
        }
        all = all.filter((_, idx) => keep.has(idx));
        scopeNote = '指定楼层，';
    } else if (recentFloors && Number(recentFloors) > 0) {
        const n = Math.max(1, Math.floor(Number(recentFloors)));
        all = all.slice(-n);
        scopeNote = '最近 ' + n + ' 层，';
    }
    const msgs = all.filter(m => m && typeof m.mes === 'string' && m.mes.trim() && !m.is_system);
    const blocks = [];
    for (const m of msgs) {
        const speaker = m.is_user ? (c.name1 || '玩家') : (m.name || c.name2 || '角色');
        let text = m.mes.trim();
        text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        if (text) blocks.push('【' + speaker + '】\n' + text);
    }
    return { text: blocks.join('\n\n'), count: blocks.length, blocks, scopeNote };
}

function getChatSourceForSelection(src) {
    if (src && src.ranges) {
        const ranges = parseFloorRanges(src.rangeText);
        if (!ranges.length) return { text: '', count: 0, blocks: [], scopeNote: '' };
        const s = collectChatSource({ ranges });
        s.scopeNote = '指定楼层（' + String(src.rangeText || '').trim() + '），';
        return s;
    }
    if (src && src.recentChat) {
        const n = Math.max(1, Math.floor(Number(src.recentFloors) || 20));
        const s = collectChatSource({ recentFloors: n });
        s.scopeNote = '最近 ' + n + ' 层，';
        return s;
    }
    if (src && src.chatAll) return collectChatSource();
    return { text: '', count: 0, blocks: [], scopeNote: '' };
}

function getSourceState(kind) {
    const s = getSettings();
    const cacheKey = kind === 'scan' ? 'scanSources' : 'enrichSources';
    if (!state[cacheKey]) {
        state[cacheKey] = {
            chatAll: !!s[kind + 'SourceChatAll'],
            recentChat: !!s[kind + 'SourceRecentChat'],
            recentFloors: Math.max(1, Math.floor(Number(s[kind + 'SourceRecentFloors']) || 20)),
            card: !!s[kind + 'SourceCard'],
            world: !!s[kind + 'SourceWorld'],
            ranges: !!s[kind + 'SourceRanges'],
            rangeText: String(s[kind + 'SourceRangeText'] || ''),
            worlds: null,
        };
    }
    return state[cacheKey];
}

function saveSourceSettings(kind, src) {
    const s = getSettings();
    s[kind + 'SourceChatAll'] = !!src.chatAll;
    s[kind + 'SourceRecentChat'] = !!src.recentChat;
    const n = Math.floor(Number(src.recentFloors));
    s[kind + 'SourceRecentFloors'] = Number.isFinite(n) && n >= 1 ? n : 20;
    s[kind + 'SourceCard'] = !!src.card;
    s[kind + 'SourceWorld'] = !!src.world;
    s[kind + 'SourceRanges'] = !!src.ranges;
    s[kind + 'SourceRangeText'] = String(src.rangeText || '').trim();
    persistSettings();
}

function sourcePrefix(kind) { return kind === 'scan' ? 'xx-src' : 'xx-enr'; }

function buildSourceSelectorHtml(kind, src, cardNames, worldNames, activeWorlds) {
    const p = sourcePrefix(kind);
    if (!Array.isArray(src.worlds)) src.worlds = worldNames.filter(n => activeWorlds && activeWorlds.has(n));
    src.worlds = src.worlds.filter(n => worldNames.includes(n));
    return [
        '<div class="xx-section-title">' + (kind === 'scan' ? '扫描来源' : '参考资料') + '</div>',
        '<label class="xx-check"><input type="checkbox" id="' + p + '-chatall"' + (src.chatAll ? ' checked' : '') + '> 聊天正文（全部消息）</label>',
        '<label class="xx-check"><input type="checkbox" id="' + p + '-recent"' + (src.recentChat ? ' checked' : '') + '> 最近聊天：<input id="' + p + '-floors" type="number" min="1" step="1" value="' + esc(String(src.recentFloors)) + '" class="xx-floor-input"> 层</label>',
        '<label class="xx-check"><input type="checkbox" id="' + p + '-ranges"' + (src.ranges ? ' checked' : '') + '> 指定楼层：<input id="' + p + '-ranges-input" type="text" value="' + esc(src.rangeText || '') + '" class="xx-floor-input xx-range-input" placeholder="如 1-26 7-48"></label>',
        '<label class="xx-check"><input type="checkbox" id="' + p + '-card"' + (src.card ? ' checked' : '') + (cardNames.length ? '' : ' disabled') + '> 角色卡：' + esc(cardNames.join('、') || '当前没有打开角色卡') + '</label>',
        '<label class="xx-check"><input type="checkbox" id="' + p + '-world"' + (src.world ? ' checked' : '') + (worldNames.length ? '' : ' disabled') + '> 世界书</label>',
        '<div id="' + p + '-worldlist" class="xx-wi-list' + (src.world ? '' : ' xx-hidden') + '">',
        worldNames.map(n => '<label class="xx-check xx-small"><input type="checkbox" class="' + p + '-world-check" value="' + esc(n) + '"' + (src.worlds.includes(n) ? ' checked' : '') + '> ' + esc(n) + '</label>').join(''),
        '</div>',
        '<div class="xx-muted xx-small-line">「聊天正文（全部）」「最近聊天」「指定楼层」三选一；都不勾选就只用角色卡/世界书。N 层 = 从当前聊天最底部往上数 N 条消息；指定楼层从最顶部第 1 条开始数，支持 1-26、7-48、单层如 5，用空格或逗号分隔。</div>',
    ].join('\n');
}

function bindSourceSelector(kind, src) {
    const p = sourcePrefix(kind);
    const byId = (suffix) => document.getElementById(p + '-' + suffix);
    const chatAll = byId('chatall');
    const recent = byId('recent');
    const floors = byId('floors');
    const ranges = byId('ranges');
    const rangesInput = byId('ranges-input');
    const card = byId('card');
    const world = byId('world');
    const worldList = byId('worldlist');
    if (chatAll) chatAll.addEventListener('change', () => {
        src.chatAll = !!chatAll.checked;
        if (src.chatAll && recent) { recent.checked = false; src.recentChat = false; }
        if (src.chatAll && ranges) { ranges.checked = false; src.ranges = false; }
        saveSourceSettings(kind, src);
    });
    if (recent) recent.addEventListener('change', () => {
        src.recentChat = !!recent.checked;
        if (src.recentChat && chatAll) { chatAll.checked = false; src.chatAll = false; }
        if (src.recentChat && ranges) { ranges.checked = false; src.ranges = false; }
        saveSourceSettings(kind, src);
    });
    if (ranges) ranges.addEventListener('change', () => {
        src.ranges = !!ranges.checked;
        if (src.ranges && chatAll) { chatAll.checked = false; src.chatAll = false; }
        if (src.ranges && recent) { recent.checked = false; src.recentChat = false; }
        saveSourceSettings(kind, src);
    });
    if (rangesInput) rangesInput.addEventListener('change', () => {
        src.rangeText = rangesInput.value.trim();
        saveSourceSettings(kind, src);
    });
    if (floors) floors.addEventListener('change', () => {
        const n = Math.floor(Number(floors.value));
        if (!Number.isFinite(n) || n < 1) { floors.value = String(src.recentFloors); return; }
        src.recentFloors = n;
        floors.value = String(n);
        saveSourceSettings(kind, src);
    });
    if (card) card.addEventListener('change', () => { src.card = !!card.checked; saveSourceSettings(kind, src); });
    if (world) world.addEventListener('change', () => {
        src.world = !!world.checked;
        if (worldList) worldList.classList.toggle('xx-hidden', !src.world);
        saveSourceSettings(kind, src);
    });
    document.querySelectorAll('.' + p + '-world-check').forEach(el => el.addEventListener('change', () => {
        src.worlds = [...document.querySelectorAll('.' + p + '-world-check:checked')].map(x => x.value);
    }));
}

function readSourceFromDom(kind, src) {
    const p = sourcePrefix(kind);
    const byId = (suffix) => document.getElementById(p + '-' + suffix);
    const chatAll = byId('chatall');
    const recent = byId('recent');
    const floors = byId('floors');
    const ranges = byId('ranges');
    const rangesInput = byId('ranges-input');
    const card = byId('card');
    const world = byId('world');
    if (chatAll) src.chatAll = !!chatAll.checked;
    if (recent) src.recentChat = !!recent.checked;
    if (floors) { const n = Math.floor(Number(floors.value)); if (Number.isFinite(n) && n >= 1) src.recentFloors = n; }
    if (ranges) src.ranges = !!ranges.checked;
    if (rangesInput) src.rangeText = rangesInput.value.trim();
    if (card) src.card = !!card.checked;
    if (world) src.world = !!world.checked;
    const checks = document.querySelectorAll('.' + p + '-world-check');
    if (checks.length) src.worlds = [...document.querySelectorAll('.' + p + '-world-check:checked')].map(x => x.value);
    return src;
}

async function collectWorldSource(names) {
    const c = ctx();
    const parts = [];
    for (const name of names) {
        try {
            const data = await c.loadWorldInfo(name);
            const entries = Object.values(data?.entries || {});
            const chunks = [];
            for (const e of entries) {
                if (!e || e.disable) continue;
                const keys = Array.isArray(e.key) ? e.key.join('、') : String(e.key || '');
                const content = String(e.content || '').trim();
                if (!content) continue;
                const title = e.comment ? String(e.comment).trim() : (keys || '条目');
                chunks.push('### ' + title + '\n' + (keys ? '关键词：' + keys + '\n' : '') + content);
            }
            if (chunks.length) parts.push('【世界书：' + name + '】\n' + chunks.join('\n\n'));
        } catch (e) {
            console.warn('[随行友] 读取世界书失败：', name, e);
        }
    }
    return { text: parts.join('\n\n') };
}

function splitIntoChunks(text, maxChars) {
    const full = String(text || '').trim();
    if (!full) return [];
    if (full.length <= maxChars) return [full];
    const chunks = [];
    let current = '';
    const pieces = full.split(/\n{2,}/);
    const pushCurrent = () => {
        if (current.trim()) chunks.push(current.trim());
        current = '';
    };
    for (const pieceRaw of pieces) {
        let piece = pieceRaw;
        while (piece.length > maxChars) {
            pushCurrent();
            const part = piece.slice(0, maxChars);
            chunks.push(part);
            piece = piece.slice(maxChars);
        }
        if (!piece.trim()) continue;
        if (current && current.length + piece.length + 2 > maxChars) pushCurrent();
        current += (current ? '\n\n' : '') + piece;
    }
    pushCurrent();
    return chunks;
}

function trimChatToBudget(blocks, budgetChars) {
    const list = Array.isArray(blocks) ? blocks : [];
    if (!list.length || budgetChars <= 0) {
        return { text: '', included: 0, omitted: list.length };
    }
    const chosen = [];
    let total = 0;
    for (let i = list.length - 1; i >= 0; i--) {
        let b = list[i];
        const extra = b.length + (chosen.length ? 2 : 0);
        if (total + extra > budgetChars) {
            if (!chosen.length) {
                b = budgetChars > 1 ? b.slice(-budgetChars) : '';
                if (b) { chosen.unshift(b); total = b.length; }
            }
            break;
        }
        chosen.unshift(b);
        total += extra;
    }
    return { text: chosen.join('\n\n'), included: chosen.length, omitted: list.length - chosen.length };
}

async function generateText(systemPrompt, userPrompt, maxTokens) {
    const c = ctx();
    const settings = getSettings();
    const limit = maxTokens || AI_MAX_TOKENS;
    const jail = getJailbreakText();
    const fullSystemPrompt = jail ? jail + '\n\n' + systemPrompt : systemPrompt;
    if (settings.modelMode === 'custom') {
        const base = normalizeCustomApiUrl(settings.customApiUrl);
        if (!base) throw new Error('请先在设置里填写自定义 API 的 URL');
        if (!/^https?:\/\//i.test(base)) throw new Error('自定义 API 的 URL 需以 http:// 或 https:// 开头');
        const model = String(settings.customApiModel || '').trim();
        if (!model) throw new Error('请先在设置里填写自定义 API 的模型名');
        const key = String(settings.customApiKey || '').trim();
        const messages = [
            { role: 'system', content: fullSystemPrompt },
            { role: 'user', content: userPrompt },
        ];
        const payload = {
            stream: false,
            messages,
            model,
            chat_completion_source: 'custom',
            custom_url: base,
            max_tokens: limit,
        };
        if (key) payload.custom_include_headers = 'Authorization: ' + JSON.stringify('Bearer ' + key);
        let resp;
        const svcCustom = c.ChatCompletionService;
        if (svcCustom && typeof svcCustom.processRequest === 'function') {
            resp = await svcCustom.processRequest(payload, {}, true);
        } else {
            const r = await fetch('/api/backends/chat-completions/generate', {
                method: 'POST',
                headers: c.getRequestHeaders ? c.getRequestHeaders() : { 'Content-Type': 'application/json' },
                cache: 'no-cache',
                body: JSON.stringify(payload),
            });
            if (!r.ok) {
                const t = await r.text().catch(() => '');
                throw new Error('自定义 API 请求失败（HTTP ' + r.status + '）' + (t ? '：' + t.slice(0, 160) : ''));
            }
            const json = await r.json();
            if (json && json.error) throw new Error(String(json.error?.message || json.error || '自定义 API 返回错误'));
            resp = { content: typeof c.extractMessageFromData === 'function' ? c.extractMessageFromData(json, 'openai') : '' };
        }
        const content = resp?.content ?? resp?.text ?? (typeof resp === 'string' ? resp : '');
        if (!content || !String(content).trim()) throw new Error('自定义 API 没有返回内容');
        return String(content).trim();
    }
    if (settings.modelMode === 'connection') {
        const svc = c.ConnectionManagerRequestService;
        if (!svc || typeof svc.getSupportedProfiles !== 'function' || typeof svc.sendRequest !== 'function') {
            throw new Error('连接管理器不可用，请改回酒馆主模型');
        }
        let profiles = [];
        try { profiles = svc.getSupportedProfiles() || []; } catch (e) { throw new Error('连接管理器未启用或没有可用配置：' + (e.message || e)); }
        const profile = profiles.find(p => p.id === settings.profileId) || profiles[0];
        if (!profile) throw new Error('还没有可用的连接配置，请在设置里选择或先到连接管理里新建一个');
        const messages = [
            { role: 'system', content: fullSystemPrompt },
            { role: 'user', content: userPrompt },
        ];
        const resp = await svc.sendRequest(profile.id, messages, limit, {
            stream: false,
            extractData: true,
            includePreset: false,
            includeInstruct: false,
        });
        const content = resp?.content ?? resp?.text ?? (typeof resp === 'string' ? resp : '');
        if (!content || !String(content).trim()) throw new Error('辅助模型没有返回内容');
        return String(content).trim();
    }
    const res = await c.generateRaw({
        prompt: userPrompt,
        systemPrompt: fullSystemPrompt,
        responseLength: limit,
    });
    if (!res || !String(res).trim()) throw new Error('酒馆主模型没有返回内容');
    return String(res).trim();
}

function getContextLimitTokens() {
    const c = ctx();
    try {
        const s = getSettings();
        const cs = c.chatCompletionSettings;
        const useChatSettings = c.mainApi === 'openai' || s.modelMode === 'custom' || s.modelMode === 'connection';
        if (useChatSettings && cs) {
            const n = Number(cs.openai_max_context);
            if (Number.isFinite(n) && n > 0) return n;
        }
    } catch { /* ignore */ }
    const n = Number(c.maxContext);
    return Number.isFinite(n) && n > 0 ? n : 8192;
}

function aiOutputBudget() {
    const ctxMax = getContextLimitTokens();
    const configured = Math.max(256, Number(getSettings().maxOutputTokens) || AI_MAX_TOKENS);
    // 给提示词/输入至少留约 3200 tokens 的空间，其余尽量给输出
    // （推理模型的思考过程也计入 output tokens）
    const room = Math.max(256, ctxMax - 3200);
    return Math.max(256, Math.min(configured, room));
}

function parseKeywordList(str) {
    return String(str || '').split(/[,，、;；\n]/).map(s => s.trim()).filter(Boolean);
}

function getKeywords(ch) {
    return [...new Set([ch.name, ...(ch.aliases || []), ...parseKeywordList(ch.injection?.keywords)]
        .map(s => String(s || '').trim())
        .filter(Boolean))];
}

function buildCharacterSummary(ch) {
    const parts = [];
    const aliases = (ch.aliases || []).join('、');
    let head = ch.name + (aliases ? '（' + aliases + '）' : '');
    const desc = oneLine(ch.summary || ch.facts.personality || '', 160);
    if (desc) head += '：' + desc;
    parts.push(head);
    if (ch.summary && ch.facts.personality) parts.push('性格：' + oneLine(ch.facts.personality, 120));
    if (ch.userNotes) parts.push('与用户的关系/称呼/共同经历：' + oneLine(ch.userNotes, 200));
    return parts.join('；');
}

function buildCharacterDetails(ch) {
    const lines = ['▼ ' + ch.name];
    if (ch.summary) lines.push('简介：' + oneLine(ch.summary, 200));
    for (const f of FIELD_DEFS) {
        const fact = String(ch.facts[f.key] || '').trim();
        const enr = String(ch.enriched[f.key] || '').trim();
        if (!fact && !enr) continue;
        if (fact && enr && fact !== enr) {
            lines.push(f.label + '：' + oneLine(enr, 300) + '（正文：' + oneLine(fact, 300) + '）');
        } else {
            lines.push(f.label + '：' + oneLine(enr || fact, 300));
        }
    }
    if (ch.userNotes) lines.push('与用户的关系/称呼/共同经历：' + oneLine(ch.userNotes, 300));
    return lines.join('\n');
}

function buildInjection({ detailsMode = 'triggered', recentText = '' } = {}) {
    const activeIds = getActiveIds();
    const active = activeIds.map(id => state.library.characters.find(p => p.id === id)).filter(Boolean);
    if (!active.length) return '';
    const manual = getManualSet();
    const recentLower = String(recentText || '').toLowerCase();
    const summaries = [];
    const details = [];
    const defaultMode = getSettings().defaultInjection;
    for (const ch of active) {
        const mode = INJECTION_LABELS[ch.injection?.mode] ? ch.injection.mode : defaultMode;
        const hit = getKeywords(ch).some(k => k && recentLower.includes(k.toLowerCase()));
        let withSummary = false;
        let withDetail = false;
        if (detailsMode === 'all') {
            withSummary = true;
            withDetail = true;
        } else if (detailsMode === 'base') {
            withSummary = mode === 'summary_trigger' || mode === 'summary_only';
        } else if (mode === 'manual') {
            withDetail = !!manual[ch.id];
            withSummary = withDetail;
        } else {
            withSummary = mode === 'summary_trigger' || mode === 'summary_only';
            withDetail = (mode === 'trigger_only' || mode === 'summary_trigger') && hit;
        }
        if (withSummary) summaries.push(buildCharacterSummary(ch));
        if (withDetail) details.push(buildCharacterDetails(ch));
    }
    if (!summaries.length && !details.length) return '';
    const jail = getSettings().jailbreakChatInjection ? getJailbreakText() : '';
    const out = [
        ...(jail ? [jail, ''] : []),
        '[随行友设定]',
        '以下人物随用户来到当前世界。他们来自别的世界，保留了与用户相识的经历和各自性格；请让他们在符合当前世界设定的前提下自然存在，保持人设一致，不要替用户行动，也不必每轮都刻意提及。',
    ];
    if (summaries.length) out.push('◆ 随行友摘要', ...summaries.map(s => '- ' + s));
    if (details.length) out.push('◆ 细节设定（当剧情涉及这些人物时参考）', ...details);
    out.push('[随行友设定结束]');
    return out.join('\n');
}

function getRecentText() {
    const c = ctx();
    const msgs = (c.chat || []).slice(-10);
    const parts = msgs.map(m => String(m?.mes || ''));
    try {
        const input = document.getElementById('send_textarea');
        if (input && typeof input.value === 'string' && input.value.trim()) parts.push(input.value);
    } catch { /* ignore */ }
    return parts.join('\n');
}

function currentInjectionText(detailsMode) {
    return buildInjection({ detailsMode: detailsMode || 'triggered', recentText: getRecentText() });
}

function updatePrompt() {
    try {
        ctx().setExtensionPrompt(INJECTION_KEY, currentInjectionText('triggered'), 0, 0, false, 0);
    } catch (e) {
        console.warn('[随行友] 更新注入失败', e);
    }
}

function onGenerationStarted(type, _options, dryRun) {
    try {
        const c = ctx();
        if (dryRun) return;
        if (type === 'quiet') {
            c.setExtensionPrompt(INJECTION_KEY, '', 0, 0, false, 0);
            return;
        }
        c.setExtensionPrompt(INJECTION_KEY, currentInjectionText('triggered'), 0, 0, false, 0);
        const manual = getManualSet();
        const activeSet = new Set(getActiveIds());
        let changed = false;
        for (const ch of state.library.characters) {
            if (activeSet.has(ch.id) && manual[ch.id]) { delete manual[ch.id]; changed = true; }
        }
        if (changed) {
            setManualSet(manual);
            setTimeout(() => { try { renderActiveBox(); } catch { /* ignore */ } }, 0);
        }
    } catch (e) {
        console.warn('[随行友] 生成前注入失败', e);
    }
}

async function countTokens(text) {
    if (!text) return 0;
    try {
        const c = ctx();
        if (typeof c.getTokenCountAsync === 'function') {
            const n = await c.getTokenCountAsync(text);
            if (Number.isFinite(n)) return n;
        }
    } catch { /* ignore */ }
    return Math.ceil(Array.from(String(text)).length / 1.6);
}

function buildRoot() {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container) return false;
    if (document.getElementById('xx-root')) return true;
    const html = [
        '<div id="xx-root" class="xx-root inline-drawer">',
        '  <div class="inline-drawer-toggle inline-drawer-header">',
        '    <span class="xx-title">随行友 <span class="xx-version">v' + PLUGIN_VERSION + '</span> <span id="xx-lib-count" class="xx-muted"></span></span>',
        '    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>',
        '  </div>',
        '  <div class="inline-drawer-content">',
        '    <div id="xx-model-line" class="xx-muted xx-small-line"></div>',
        '    <div class="xx-toolbar">',
        '      <button class="xx-btn xx-primary" data-xx-action="scan-open">扫描当前聊天</button>',
        '      <button class="xx-btn" data-xx-action="toggle-settings">设置</button>',
        '      <button class="xx-btn" data-xx-action="refresh" title="从服务器重新读取人物库">刷新</button>',
        '      <button class="xx-btn" data-xx-action="export">导出</button>',
        '      <button class="xx-btn" data-xx-action="import">导入</button>',
        '      <input id="xx-import-file" type="file" accept=".json,application/json" class="xx-hidden">',
        '    </div>',
        '    <div id="xx-status" class="xx-status"></div>',
        '    <details id="xx-error-wrap" class="xx-box xx-hidden">',
        '      <summary>报错日志 <span id="xx-error-count"></span></summary>',
        '      <div id="xx-error-log" class="xx-error-log"></div>',
        '      <div class="xx-row">',
        '        <button class="xx-btn xx-small" data-xx-action="copy-errors">复制日志</button>',
        '        <button class="xx-btn xx-small" data-xx-action="clear-errors">清空</button>',
        '      </div>',
        '    </details>',
        '    <div id="xx-settings" class="xx-box xx-hidden"></div>',
        '    <div id="xx-scan-panel" class="xx-box xx-hidden"></div>',
        '    <div id="xx-candidates" class="xx-box xx-hidden"></div>',
        '    <div id="xx-editor" class="xx-box xx-hidden"></div>',
        '    <div id="xx-active-box" class="xx-box">',
        '      <div class="xx-section-title">当前聊天带入</div>',
        '      <div id="xx-active-inner"></div>',
        '      <div id="xx-token-total" class="xx-muted xx-small-line"></div>',
        '    </div>',
        '    <div class="xx-section-title">人物库</div>',
        '    <div id="xx-lib-list"></div>',
        '  </div>',
        '</div>',
    ].join('\n');
    container.insertAdjacentHTML('beforeend', html);
    return true;
}

function refreshProfiles() {
    try {
        const c = ctx();
        const svc = c.ConnectionManagerRequestService;
        if (!svc || typeof svc.getSupportedProfiles !== 'function') {
            return { profiles: [], error: '连接管理器不可用' };
        }
        return { profiles: svc.getSupportedProfiles() || [], error: '' };
    } catch (e) {
        return { profiles: [], error: e && e.message ? e.message : String(e) };
    }
}

function updateModelLine() {
    const el = document.getElementById('xx-model-line');
    if (!el) return;
    const s = getSettings();
    let txt = 'AI：酒馆当前主模型';
    if (s.modelMode === 'connection') {
        const { profiles, error } = refreshProfiles();
        const p = profiles.find(x => x.id === s.profileId) || profiles[0];
        if (error) txt = 'AI：辅助连接不可用（' + error + '）';
        else if (!p) txt = 'AI：辅助连接（还没有配置）';
        else txt = 'AI：辅助连接 · ' + (p.name || p.model || p.id);
    } else if (s.modelMode === 'custom') {
        const mdl = String(s.customApiModel || '').trim();
        txt = mdl ? 'AI：自定义 API · ' + mdl : 'AI：自定义 API（还没填模型）';
    }
    el.textContent = txt;
}

function renderSettingsPanel() {
    const el = document.getElementById('xx-settings');
    if (!el) return;
    const s = getSettings();
    const { profiles, error } = refreshProfiles();
    if (!profiles.some(p => p.id === s.profileId) && profiles.length) {
        s.profileId = profiles[0].id;
        persistSettings();
    }
    const profileOptions = ['<option value="">（未选择）</option>'].concat(
        profiles.map(p => '<option value="' + esc(p.id) + '">' + esc((p.name || p.model || p.id) + (p.model ? ' · ' + p.model : '')) + '</option>'),
    ).join('');
    const modeOptions = INJECTION_MODES.map(m => '<option value="' + esc(m.value) + '">' + esc(m.label) + '</option>').join('');
    const jailbreakOptions = Object.entries(JAILBREAK_LABELS).map(([v, l]) => '<option value="' + esc(v) + '"' + (s.jailbreakMode === v ? ' selected' : '') + '>' + esc(l) + '</option>').join('');
    const jailPresets = getJailbreakPresetNames();
    const jailPresetOptions = ['<option value="">（请选择预设）</option>'].concat(jailPresets.map(n => '<option value="' + esc(n) + '"' + (s.jailbreakPreset === n ? ' selected' : '') + '>' + esc(n) + '</option>')).join('');
    el.innerHTML = [
        '<div class="xx-section-title">设置</div>',
        '<label class="xx-field"><span>扫描 / 完善用哪个模型</span><select id="xx-set-modelmode">',
        '  <option value="main">酒馆当前主模型</option>',
        '  <option value="connection">辅助模型（用连接管理里的配置）</option>',
        '  <option value="custom">自定义 API（自己填 URL / 密钥 / 模型）</option>',
        '</select></label>',
        '<label class="xx-field" id="xx-profile-row"><span>辅助连接配置</span><select id="xx-set-profile">' + profileOptions + '</select></label>',
        '<div class="xx-muted xx-small-line" id="xx-profile-hint"></div>',
        '<div id="xx-custom-api-row">',
        '  <label class="xx-field"><span>自定义 API URL（OpenAI 兼容，填到 /v1 为止）</span><input id="xx-set-custom-url" type="text" value="' + esc(s.customApiUrl || '') + '" placeholder="https://api.example.com/v1"></label>',
        '  <label class="xx-field"><span>API Key（可留空；保存在酒馆设置里）</span><input id="xx-set-custom-key" type="password" autocomplete="new-password" value="' + esc(s.customApiKey || '') + '" placeholder="sk-..."></label>',
        '  <label class="xx-field"><span>模型名</span><input id="xx-set-custom-model" type="text" value="' + esc(s.customApiModel || '') + '" placeholder="deepseek-chat"></label>',
        '  <div class="xx-row"><button type="button" class="xx-btn xx-small" id="xx-custom-fetch-models">拉取模型</button><select id="xx-set-custom-model-select" class="xx-hidden"></select></div>',
        '  <div id="xx-custom-model-hint" class="xx-muted xx-small-line"></div>',
        '  <div class="xx-muted xx-small-line">请求经酒馆后端转发，不用管跨域；只支持 OpenAI 兼容的 /chat/completions 接口。密钥会明文存在酒馆设置里。</div>',
        '</div>',
        '<label class="xx-field"><span>新人物默认注入方式（每人都能单独改）</span><select id="xx-set-defaultinjection">' + modeOptions + '</select></label>',
        '<div class="xx-section-title">扫描</div>',
        '<label class="xx-field"><span>单次扫描 / 完善最多读取多少字符（两者共用，默认 40000，实际还受模型上下文限制）</span><input id="xx-set-scanmax" type="number" min="200" step="1000" value="' + esc(String(s.scanMaxChars)) + '"></label>',
        '<label class="xx-field"><span>每次 AI 最多输出多少 tokens（默认 8192；推理模型的思考也算在里面，太少会空回复或截断 JSON）</span><input id="xx-set-maxtokens" type="number" min="256" step="256" value="' + esc(String(s.maxOutputTokens)) + '"></label>',
        '<div id="xx-scanmax-hint" class="xx-muted xx-small-line"></div>',
        '<div class="xx-muted xx-small-line">推理模型会把思考过程算进输出 tokens；如果报 empty reply、推理占满输出或 JSON 截断，把酒馆的最大上下文（Max Context）调大，输出预算会随之提高；或者换非推理模型。</div>',
        '<label class="xx-check"><input type="checkbox" id="xx-set-scanchunked"> 长内容自动分段扫描（会多次请求模型；默认关闭，只发一次请求）</label>',
        '<div class="xx-section-title">破限</div>',
        '<label class="xx-check"><input type="checkbox" id="xx-set-jailbreak"> 扫描 / 完善时带上破限（不增加请求次数）</label>',
        '<label class="xx-field"><span>破限方式（酒馆预设 / 自定义文本）</span><select id="xx-set-jailbreak-mode">' + jailbreakOptions + '</select></label>',
        '<label class="xx-field" id="xx-jailbreak-preset-row"><span>酒馆预设（聊天补全预设）</span><select id="xx-set-jailbreak-preset">' + jailPresetOptions + '</select></label>',
        '<label class="xx-field" id="xx-jailbreak-preset-mode-row"><span>预设内容怎么用</span><select id="xx-set-jailbreak-preset-mode">',
        '  <option value="all">不提取，启用的提示词全部发送</option>',
        '  <option value="extract">只提取破甲/破限提示词</option>',
        '</select></label>',
        '<div id="xx-jailbreak-preset-hint" class="xx-muted xx-small-line"></div>',
        '<label class="xx-field" id="xx-jailbreak-custom-row"><span>自定义破限文本（选“自定义文本”时生效）</span><textarea id="xx-set-jailbreak-custom" rows="3">' + esc(s.jailbreakCustom || '') + '</textarea></label>',
        '<label class="xx-check"><input type="checkbox" id="xx-set-jailbreak-chat"> 正常聊天注入随行友设定时也带上破限</label>',
        '<div class="xx-muted xx-small-line">破限提示词只拼进已有请求，不会多发请求。正常聊天里酒馆自己的预设照常生效。</div>',
        '<div class="xx-muted xx-small-line">人物库保存在酒馆服务器端，电脑和 Termux 共用一份；设置随酒馆设置自动保存。</div>',
    ].join('\n');
    const modeSel = document.getElementById('xx-set-modelmode');
    modeSel.value = s.modelMode;
    const profSel = document.getElementById('xx-set-profile');
    profSel.value = s.profileId || '';
    const defSel = document.getElementById('xx-set-defaultinjection');
    defSel.value = s.defaultInjection;
    const hint = document.getElementById('xx-profile-hint');
    const profileRow = document.getElementById('xx-profile-row');
    const customRow = document.getElementById('xx-custom-api-row');
    const customUrl = document.getElementById('xx-set-custom-url');
    const customKey = document.getElementById('xx-set-custom-key');
    const customModel = document.getElementById('xx-set-custom-model');
    const updateScanMaxHint = () => {
        const hintEl = document.getElementById('xx-scanmax-hint');
        if (!hintEl) return;
        const maxCtx = getContextLimitTokens();
        const outTokens = aiOutputBudget();
        const jailLen = getJailbreakText().length;
        const contextRoom = Math.max(600, maxCtx - outTokens - 1600 - jailLen);
        const effective = Math.max(0, Math.min(s.scanMaxChars, contextRoom));
        hintEl.textContent = '实际生效上限约 ' + effective + ' 字符（你填 ' + s.scanMaxChars + '；模型上下文 ' + maxCtx + ' tokens，其中输出最大预留 ' + outTokens + ' tokens，只是上限、不会每次都占满）。如果实际生效比填写小，改大也不会生效，需要在酒馆里提高上下文。';
    };
    const syncRows = () => {
        const conn = s.modelMode === 'connection';
        const custom = s.modelMode === 'custom';
        profileRow.classList.toggle('xx-hidden', !conn);
        if (customRow) customRow.classList.toggle('xx-hidden', !custom);
        if (!conn) hint.textContent = '';
        else if (error) hint.textContent = '连接管理器不可用：' + error;
        else if (!profiles.length) hint.textContent = '还没有可用配置：请先在酒馆的「连接管理」扩展里新建一个配置。';
        else hint.textContent = '';
    };
    modeSel.addEventListener('change', () => {
        const v = modeSel.value;
        if (v !== 'connection' && v !== 'custom') s.modelMode = 'main';
        else s.modelMode = v;
        persistSettings();
        syncRows();
        updateModelLine();
        updateScanMaxHint();
    });
    if (customUrl) customUrl.addEventListener('change', () => { s.customApiUrl = customUrl.value.trim(); persistSettings(); updateModelLine(); });
    if (customKey) customKey.addEventListener('change', () => { s.customApiKey = customKey.value.trim(); persistSettings(); });
    if (customModel) customModel.addEventListener('change', () => { s.customApiModel = customModel.value.trim(); persistSettings(); updateModelLine(); });
    const customFetch = document.getElementById('xx-custom-fetch-models');
    const customSelect = document.getElementById('xx-set-custom-model-select');
    const customHint = document.getElementById('xx-custom-model-hint');
    if (customFetch) {
        customFetch.addEventListener('click', async () => {
            if (customHint) customHint.textContent = '正在拉取模型…';
            try {
                const ids = await fetchCustomModels();
                if (customSelect) {
                    customSelect.innerHTML = '<option value="">选择拉到的模型…</option>' + ids.map(id => '<option value="' + esc(id) + '">' + esc(id) + '</option>').join('');
                    customSelect.value = ids.includes(s.customApiModel) ? s.customApiModel : '';
                    customSelect.classList.remove('xx-hidden');
                }
                if (customHint) customHint.textContent = '拉到 ' + ids.length + ' 个模型，选一个会自动填入模型名。';
            } catch (e) {
                if (customHint) customHint.textContent = '拉取失败：' + (e && e.message ? e.message : String(e));
                reportError(e);
            }
        });
    }
    if (customSelect) {
        customSelect.addEventListener('change', () => {
            if (!customSelect.value) return;
            s.customApiModel = customSelect.value;
            if (customModel) customModel.value = customSelect.value;
            persistSettings();
            updateModelLine();
        });
    }
    profSel.addEventListener('change', () => {
        s.profileId = profSel.value || '';
        persistSettings();
        updateModelLine();
    });
    defSel.addEventListener('change', () => {
        if (INJECTION_LABELS[defSel.value]) s.defaultInjection = defSel.value;
        persistSettings();
    });
    const jailBox = document.getElementById('xx-set-jailbreak');
    const jailMode = document.getElementById('xx-set-jailbreak-mode');
    const jailCustom = document.getElementById('xx-set-jailbreak-custom');
    const jailChat = document.getElementById('xx-set-jailbreak-chat');
    const jailCustomRow = document.getElementById('xx-jailbreak-custom-row');
    const jailPresetSel = document.getElementById('xx-set-jailbreak-preset');
    const jailPresetRow = document.getElementById('xx-jailbreak-preset-row');
    const jailPresetModeSel = document.getElementById('xx-set-jailbreak-preset-mode');
    const jailPresetModeRow = document.getElementById('xx-jailbreak-preset-mode-row');
    const updateJailPresetHint = () => {
        const el = document.getElementById('xx-jailbreak-preset-hint');
        if (!el) return;
        if (!jailMode || jailMode.value !== 'preset') { el.textContent = ''; return; }
        if (!jailPresets.length) { el.textContent = '没有读到酒馆的聊天补全预设（确认酒馆已加载预设）。'; return; }
        const name = jailPresetSel ? jailPresetSel.value : '';
        if (!name) { el.textContent = '请选择要读取破甲的酒馆预设。'; return; }
        const preset = getChatPresetByName(name);
        if (!preset) { el.textContent = '找不到预设：' + name; return; }
        const mode = jailPresetModeSel ? jailPresetModeSel.value : s.jailbreakPresetMode;
        const text = mode === 'extract' ? extractPresetJailbreakText(preset) : getPresetFullText(preset);
        const modeLabel = mode === 'extract' ? '只提取破甲' : '启用的提示词全部发送';
        if (!text) {
            el.textContent = mode === 'extract' ? '这个预设里没有找到可用的破甲/破限提示词，可以改用自定义文本。' : '这个预设里没有找到启用的、有内容的提示词。';
            return;
        }
        el.textContent = '将发送 ' + text.length + ' 字预设提示词（' + modeLabel + '）：' + text.replace(/\s+/g, ' ').slice(0, 70) + '…' + (mode === 'all' ? '（全部发送可能包含工具调用框架/防路由，若 JSON 出错可切到“只提取”）' : '');
    };
    const syncJail = () => {
        const mode = jailMode ? jailMode.value : '';
        if (jailCustomRow) jailCustomRow.classList.toggle('xx-hidden', mode !== 'custom');
        if (jailPresetRow) jailPresetRow.classList.toggle('xx-hidden', mode !== 'preset');
        if (jailPresetModeRow) jailPresetModeRow.classList.toggle('xx-hidden', mode !== 'preset');
        updateJailPresetHint();
    };
    if (jailBox) { jailBox.checked = !!s.useJailbreak; jailBox.addEventListener('change', () => { s.useJailbreak = !!jailBox.checked; persistSettings(); updatePrompt(); updateScanMaxHint(); }); }
    if (jailMode) { jailMode.value = JAILBREAK_LABELS[s.jailbreakMode] ? s.jailbreakMode : 'preset'; jailMode.addEventListener('change', () => { if (JAILBREAK_LABELS[jailMode.value]) s.jailbreakMode = jailMode.value; persistSettings(); syncJail(); updatePrompt(); updateScanMaxHint(); }); }
    if (jailCustom) { jailCustom.value = s.jailbreakCustom || ''; jailCustom.addEventListener('change', () => { s.jailbreakCustom = jailCustom.value; persistSettings(); updatePrompt(); updateScanMaxHint(); }); }
    if (jailChat) { jailChat.checked = !!s.jailbreakChatInjection; jailChat.addEventListener('change', () => { s.jailbreakChatInjection = !!jailChat.checked; persistSettings(); updatePrompt(); }); }
    if (jailPresetSel) { jailPresetSel.value = jailPresets.includes(s.jailbreakPreset) ? s.jailbreakPreset : ''; jailPresetSel.addEventListener('change', () => { s.jailbreakPreset = jailPresetSel.value || ''; persistSettings(); updateJailPresetHint(); updatePrompt(); updateScanMaxHint(); }); }
    if (jailPresetModeSel) { jailPresetModeSel.value = ['all', 'extract'].includes(s.jailbreakPresetMode) ? s.jailbreakPresetMode : 'all'; jailPresetModeSel.addEventListener('change', () => { s.jailbreakPresetMode = jailPresetModeSel.value === 'extract' ? 'extract' : 'all'; persistSettings(); updateJailPresetHint(); updatePrompt(); updateScanMaxHint(); }); }
    syncJail();
    const scanMaxInput = document.getElementById('xx-set-scanmax');
    if (scanMaxInput) {
        scanMaxInput.value = String(s.scanMaxChars);
        scanMaxInput.addEventListener('change', () => {
            const n = Math.floor(Number(scanMaxInput.value));
            if (!Number.isFinite(n) || n < 200) {
                notify('扫描字符上限至少 200，已恢复为 ' + s.scanMaxChars, 'warning');
                scanMaxInput.value = String(s.scanMaxChars);
                return;
            }
            s.scanMaxChars = n;
            scanMaxInput.value = String(n);
            persistSettings();
            updateScanMaxHint();
        });
    }
    const maxTokInput = document.getElementById('xx-set-maxtokens');
    if (maxTokInput) {
        maxTokInput.value = String(s.maxOutputTokens);
        maxTokInput.addEventListener('change', () => {
            const n = Math.floor(Number(maxTokInput.value));
            if (!Number.isFinite(n) || n < 256) {
                notify('输出 token 上限至少 256，已恢复为 ' + s.maxOutputTokens, 'warning');
                maxTokInput.value = String(s.maxOutputTokens);
                return;
            }
            s.maxOutputTokens = n;
            maxTokInput.value = String(n);
            persistSettings();
            updateScanMaxHint();
        });
    }
    const chunkBox = document.getElementById('xx-set-scanchunked');
    if (chunkBox) {
        chunkBox.checked = !!s.scanChunked;
        chunkBox.addEventListener('change', () => {
            s.scanChunked = !!chunkBox.checked;
            persistSettings();
        });
    }
    syncRows();
    updateScanMaxHint();
}

function toggleSettings() {
    const el = document.getElementById('xx-settings');
    if (!el) return;
    const hidden = el.classList.toggle('xx-hidden');
    if (!hidden) renderSettingsPanel();
}

function renderScanPanel() {
    const el = document.getElementById('xx-scan-panel');
    if (!el) return;
    const src = getSourceState('scan');
    const card = getCardSource();
    const worldNames = getWorldNames();
    const activeW = getActiveWorldBooks();
    el.innerHTML = [
        buildSourceSelectorHtml('scan', src, card.names, worldNames, activeW),
        '<div class="xx-row">',
        '  <button class="xx-btn xx-primary" data-xx-action="scan-run">开始扫描</button>',
        '  <button class="xx-btn" data-xx-action="close-scan">关闭</button>',
        '</div>',
        '<div id="xx-scan-progress" class="xx-muted"></div>',
        '<div class="xx-muted xx-small-line">扫描默认只请求 1 次模型；内容太长时会自动只取能放下的最近内容。</div>',
    ].join('\n');
    bindSourceSelector('scan', src);
}
function openScanPanel() {
    renderScanPanel();
    document.getElementById('xx-scan-panel')?.classList.remove('xx-hidden');
    document.getElementById('xx-candidates')?.classList.add('xx-hidden');
}

function closeScanPanel() {
    document.getElementById('xx-scan-panel')?.classList.add('xx-hidden');
}

function renderLibrary() {
    const el = document.getElementById('xx-lib-list');
    if (!el) return;
    const countEl = document.getElementById('xx-lib-count');
    const chars = state.library.characters;
    if (countEl) countEl.textContent = chars.length ? '（' + chars.length + '）' : '';
    if (!chars.length) {
        el.innerHTML = '<div class="xx-empty">还没有人物。点「扫描当前聊天」，从聊天正文、角色卡或世界书里提取你喜欢的角色。</div>';
        return;
    }
    const active = new Set(getActiveIds());
    const defaultMode = getSettings().defaultInjection;
    const canUse = hasOpenChat();
    el.innerHTML = chars.map(ch => {
        const modeKey = INJECTION_LABELS[ch.injection?.mode] ? ch.injection.mode : defaultMode;
        const modeLabel = INJECTION_LABELS[modeKey] || '';
        const sum = ch.summary || ch.facts.personality || '';
        const srcParts = [];
        if (ch.source?.card) srcParts.push('角色卡 ' + ch.source.card);
        if (Array.isArray(ch.source?.worlds) && ch.source.worlds.length) srcParts.push('世界书 ' + ch.source.worlds.join('、'));
        if (ch.source?.chat) srcParts.push('聊天');
        const hasEnriched = Object.values(ch.enriched || {}).some(v => v && String(v).trim());
        return [
            '<div class="xx-card" data-id="' + esc(ch.id) + '">',
            '  <div class="xx-card-head">',
            '    <label class="xx-check xx-active-label"><input type="checkbox" class="xx-active-check" data-id="' + esc(ch.id) + '"' + (active.has(ch.id) ? ' checked' : '') + (canUse ? '' : ' disabled') + '> 带入</label>',
            '    <span class="xx-name">' + esc(ch.name) + '</span>',
            hasEnriched ? '    <span class="xx-tag xx-tag-ai">已完善</span>' : '',
            '  </div>',
            sum ? '  <div class="xx-card-sum">' + esc(truncate(sum, 80)) + '</div>' : '',
            '  <div class="xx-muted xx-small-line">' + esc(modeLabel) + (srcParts.length ? ' · ' + esc(srcParts.join(' / ')) : '') + '</div>',
            '  <div class="xx-row xx-card-actions">',
            '    <button class="xx-btn xx-small" data-xx-action="edit" data-id="' + esc(ch.id) + '">编辑</button>',
            '    <button class="xx-btn xx-small" data-xx-action="enrich" data-id="' + esc(ch.id) + '">完善</button>',
            '    <button class="xx-btn xx-small xx-danger" data-xx-action="delete" data-id="' + esc(ch.id) + '">删除</button>',
            '  </div>',
            '</div>',
        ].join('\n');
    }).join('');
}

function renderActiveBox() {
    const el = document.getElementById('xx-active-inner');
    if (!el) return;
    const totalEl = document.getElementById('xx-token-total');
    if (!hasOpenChat()) {
        el.innerHTML = '<div class="xx-empty">打开一个聊天后，勾选人物让他随行。</div>';
        if (totalEl) totalEl.textContent = '';
        return;
    }
    const active = getActiveIds().map(id => state.library.characters.find(p => p.id === id)).filter(Boolean);
    if (!active.length) {
        el.innerHTML = '<div class="xx-empty">当前聊天还没有带入人物。在人物库里勾选「带入」即可。</div>';
        if (totalEl) totalEl.textContent = '';
        return;
    }
    const manual = getManualSet();
    const defaultMode = getSettings().defaultInjection;
    el.innerHTML = active.map(ch => {
        const modeKey = INJECTION_LABELS[ch.injection?.mode] ? ch.injection.mode : defaultMode;
        const modeLabel = INJECTION_LABELS[modeKey] || '';
        return [
            '<div class="xx-active-row">',
            '  <div class="xx-active-line"><span class="xx-name">' + esc(ch.name) + '</span><span class="xx-tag">' + esc(modeLabel) + '</span><span class="xx-token" data-token-id="' + esc(ch.id) + '"></span></div>',
            modeKey === 'manual' ? '  <label class="xx-check xx-small"><input type="checkbox" class="xx-manual-check" data-id="' + esc(ch.id) + '"' + (manual[ch.id] ? ' checked' : '') + '> 下一轮带详细设定</label>' : '',
            '</div>',
        ].join('\n');
    }).join('');
    fillTokenEstimates();
}

async function fillTokenEstimates() {
    const seq = ++state.tokenSeq;
    const ids = getActiveIds();
    for (const id of ids) {
        const ch = state.library.characters.find(p => p.id === id);
        if (!ch) continue;
        const sumTok = await countTokens(buildCharacterSummary(ch));
        const detTok = await countTokens(buildCharacterDetails(ch));
        if (seq !== state.tokenSeq) return;
        let el = null;
        for (const node of document.querySelectorAll('.xx-token')) {
            if (node.getAttribute('data-token-id') === id) { el = node; break; }
        }
        if (el) el.textContent = '摘要约 ' + sumTok + ' tokens，细节约 ' + detTok;
    }
    const totalEl = document.getElementById('xx-token-total');
    if (!totalEl || seq !== state.tokenSeq) return;
    const baseTok = await countTokens(buildInjection({ detailsMode: 'base', recentText: '' }));
    const allTok = await countTokens(buildInjection({ detailsMode: 'all', recentText: '' }));
    if (seq !== state.tokenSeq) return;
    const maxCtx = getContextLimitTokens();
    totalEl.textContent = '常驻摘要约 ' + baseTok + ' tokens；全部细节都触发时约 ' + allTok + ' tokens' + (maxCtx ? '（上下文上限约 ' + maxCtx + '）' : '');
}

function renderEditor(ch) {
    const el = document.getElementById('xx-editor');
    if (!el) return;
    const modeKey = INJECTION_LABELS[ch.injection?.mode] ? ch.injection.mode : getSettings().defaultInjection;
    const modeOpts = INJECTION_MODES.map(m => '<option value="' + esc(m.value) + '"' + (m.value === modeKey ? ' selected' : '') + '>' + esc(m.label) + '</option>').join('');
    const textField = (id, key, value, rows) => [
        '<label class="xx-field"><span>' + esc(FIELD_LABELS[key]) + '</span>',
        '<textarea id="' + id + '-' + key + '" rows="' + (rows || 2) + '">' + esc(value || '') + '</textarea></label>',
    ].join('\n');
    const facts = FIELD_DEFS.map(f => textField('xx-edit-fact', f.key, ch.facts[f.key], 2)).join('\n');
    const enriched = FIELD_DEFS.map(f => textField('xx-edit-enriched', f.key, ch.enriched[f.key], 2)).join('\n');
    el.innerHTML = [
        '<div class="xx-editor-head"><span class="xx-name">编辑人物</span><button class="xx-btn xx-small" data-xx-action="editor-close">关闭</button></div>',
        '<label class="xx-field"><span>姓名</span><input id="xx-edit-name" type="text" value="' + esc(ch.name) + '"></label>',
        '<label class="xx-field"><span>别名（逗号或顿号分隔）</span><input id="xx-edit-aliases" type="text" value="' + esc((ch.aliases || []).join('、')) + '"></label>',
        '<label class="xx-field"><span>一句话介绍</span><input id="xx-edit-summary" type="text" value="' + esc(ch.summary) + '"></label>',
        '<label class="xx-field"><span>与你的关系 / 称呼 / 共同经历（你自己填）</span><textarea id="xx-edit-notes" rows="3" placeholder="例如：他叫你「小岚」，曾在旧世界里和你一起逃亡。">' + esc(ch.userNotes) + '</textarea></label>',
        '<div class="xx-section-title">正文提取 <span class="xx-tag xx-tag-fact">事实</span></div>',
        facts,
        '<div class="xx-section-title">AI 完善 <span class="xx-tag xx-tag-ai">补全</span></div>',
        '<div class="xx-muted xx-small-line">AI 补全的内容与正文事实分开保存；完善结果会先给你过目。</div>',
        enriched,
        '<div class="xx-section-title">带入设置</div>',
        '<label class="xx-field"><span>注入方式</span><select id="xx-edit-mode">' + modeOpts + '</select></label>',
        '<label class="xx-field"><span>触发关键词（逗号或顿号分隔；可留空，默认用名字和别名）</span><input id="xx-edit-keywords" type="text" value="' + esc(ch.injection?.keywords || '') + '" placeholder="例如：月儿、琴声、月下"></label>',
        '<div class="xx-row">',
        '  <button class="xx-btn xx-primary" data-xx-action="editor-save">保存修改</button>',
        '  <button class="xx-btn" data-xx-action="editor-enrich">完善人物</button>',
        '  <button class="xx-btn xx-danger" data-xx-action="editor-delete">删除</button>',
        '</div>',
        '<div id="xx-enrich-area"></div>',
    ].join('\n');
    el.classList.remove('xx-hidden');
}

function openEditor(id) {
    const ch = state.library.characters.find(p => p.id === id);
    if (!ch) return;
    state.selectedId = id;
    state.enrich = emptyEnrich();
    renderEditor(ch);
    const el = document.getElementById('xx-editor');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function closeEditor() {
    state.selectedId = null;
    state.enrich = emptyEnrich();
    const el = document.getElementById('xx-editor');
    if (el) { el.classList.add('xx-hidden'); el.innerHTML = ''; }
}

async function saveEditor({ silent = false } = {}) {
    const id = state.selectedId;
    const ch = id ? state.library.characters.find(p => p.id === id) : null;
    if (!ch) return false;
    const val = (elId) => { const e = document.getElementById(elId); return e ? String(e.value || '').trim() : ''; };
    const name = val('xx-edit-name');
    if (!name) { notify('人物名不能为空', 'warning'); return false; }
    const dup = state.library.characters.find(p => p.id !== ch.id && p.name.toLowerCase() === name.toLowerCase());
    if (dup) { notify('人物库里已经有「' + name + '」了，先合并或换个名字', 'warning'); return false; }
    ch.name = name;
    ch.aliases = parseList(val('xx-edit-aliases'));
    ch.summary = val('xx-edit-summary');
    ch.userNotes = val('xx-edit-notes');
    for (const f of FIELD_DEFS) {
        ch.facts[f.key] = val('xx-edit-fact-' + f.key);
        ch.enriched[f.key] = val('xx-edit-enriched-' + f.key);
    }
    const modeEl = document.getElementById('xx-edit-mode');
    const mode = modeEl ? modeEl.value : '';
    if (INJECTION_LABELS[mode]) ch.injection.mode = mode;
    ch.injection.keywords = val('xx-edit-keywords');
    ch.updatedAt = new Date().toISOString();
    await saveLibrary();
    if (!silent) notify('已保存', 'success');
    renderLibrary();
    renderActiveBox();
    updatePrompt();
    return true;
}

async function deleteCharacter(id) {
    const ch = state.library.characters.find(p => p.id === (id || state.selectedId));
    if (!ch) return;
    if (!confirm('确定删除人物「' + ch.name + '」吗？此操作不可撤销。')) return;
    state.library.characters = state.library.characters.filter(p => p.id !== ch.id);
    setActiveIds(getActiveIds().filter(x => x !== ch.id));
    await saveLibrary();
    if (state.selectedId === ch.id) closeEditor();
    renderLibrary();
    renderActiveBox();
    updatePrompt();
    notify('已删除', 'success');
}

let rootBound = false;

const SCAN_SYSTEM_PROMPT = [
    '你是人物信息提取器，负责从角色扮演聊天、角色卡和世界书的内容里识别值得收藏的人物。',
    '规则：',
    '1. 只依据给定内容，不要编造原文没有的情节。原文没有写的字段输出空字符串。',
    '2. 只提取有名有姓、有辨识度的人物：主要角色、长期 NPC、反复出现或有鲜明设定的角色。不要提取玩家/用户扮演的角色、叙述者、路人和一笔带过的名字。',
    '3. 同一人物只输出一次。如果同一人物在多个片段出现，以信息更完整的版本为准。',
    '4. 字段写简洁的中文短语或短句；示例台词只用来展示说话方式和语气，不要写死未来剧情。',
    '5. 只输出严格的 JSON，不要 markdown 代码块，不要解释。',
].join('\n');

function buildScanUserPrompt(chunk, excludeName) {
    const fieldHelp = 'name 姓名；aliases 别名数组；summary 一句话介绍；personality 性格；appearance 外貌细节（发型、穿搭、体态）；background 背景与来历；occupation 身份职业；abilities 能力；likes 喜好；dislikes 禁忌；values 价值观与底线；weaknesses 弱点、恐惧、心结；examples 示例台词（展示说话风格，不写未来剧情）；items 随身物品或宠物；quote 原文里的一句简短依据';
    return [
        '请从下面的内容中提取可收藏的人物。',
        excludeName ? '不要提取玩家角色「' + excludeName + '」。' : '',
        '输出格式：{"characters":[{"name":"","aliases":[],"summary":"","personality":"","appearance":"","background":"","occupation":"","abilities":"","likes":"","dislikes":"","values":"","weaknesses":"","examples":"","items":"","quote":""}]}',
        '字段含义：' + fieldHelp,
        '要求尽量简短紧凑：字段值用短语，不超过 40 个汉字；示例台词可短；没有内容的字段直接省略或输出空字符串。',
        '人物多也要完整输出 JSON，直到闭合的 } 为止，不要中途改成说明文字。只输出 JSON。',
        '【内容开始】',
        chunk,
        '【内容结束】',
    ].filter(Boolean).join('\n');
}

function normalizeCandidate(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const first = (...vals) => {
        for (const v of vals) {
            if (v !== undefined && v !== null && String(v).trim() !== '') return v;
        }
        return '';
    };
    const facts = {};
    const cn = {
        personality: ['性格'],
        appearance: ['外貌细节', '外貌', '外貌特征'],
        background: ['背景与来历', '背景', '来历'],
        occupation: ['身份职业', '身份', '职业'],
        abilities: ['能力'],
        likes: ['喜好'],
        dislikes: ['禁忌'],
        values: ['价值观与底线', '价值观', '底线'],
        weaknesses: ['弱点、恐惧、心结', '弱点', '恐惧', '心结'],
        examples: ['示例台词', '台词示例', '示例'],
        items: ['随身物品或宠物', '随身物品', '物品', '宠物'],
    };
    for (const f of FIELD_DEFS) {
        const fromFacts = r.facts && typeof r.facts === 'object' ? r.facts[f.key] : undefined;
        facts[f.key] = String(first(fromFacts, r[f.key], ...(cn[f.key] || []).map(k => r[k])) ?? '').trim();
    }
    return {
        name: String(first(r.name, r['姓名'], r['名字']) || '').trim(),
        aliases: parseList(first(r.aliases, r['别名'])),
        summary: String(first(r.summary, r['一句话介绍'], r['简介']) || '').trim(),
        facts,
        quote: String(first(r.quote, r['原文依据'], r['依据']) || '').trim(),
    };
}
async function runScan() {
    if (state.scanBusy) return;
    const c = ctx();
    const src = readSourceFromDom('scan', getSourceState('scan'));
    const useChat = !!(src.chatAll || src.recentChat || src.ranges);
    const useCard = !!src.card;
    const useWI = !!src.world;
    if (src.ranges && !parseFloorRanges(src.rangeText).length) { notify('指定楼层格式不对，请填比如 1-26 7-48 或 5', 'warning'); return; }
    const wiNames = useWI ? (src.worlds || []).filter(n => getWorldNames().includes(n)) : [];
    const progress = (t) => { const el = document.getElementById('xx-scan-progress'); if (el) el.textContent = t; };
    if (!useChat && !useCard && !useWI) { notify('至少勾选一个扫描来源', 'warning'); return; }
    if (useWI && !wiNames.length) { notify('请勾选至少一本世界书', 'warning'); return; }
    const chatSrc = useChat ? getChatSourceForSelection(src) : { text: '', count: 0, blocks: [], scopeNote: '' };
    const cardSrc = useCard ? getCardSource() : { text: '', names: [] };
    let worldSrc = { text: '' };
    if (useWI) {
        progress('正在读取世界书…');
        worldSrc = await collectWorldSource(wiNames);
    }
    const cardNames = cardSrc.names || [];
    const settings = getSettings();
    const maxCtx = getContextLimitTokens();
    const outTokens = aiOutputBudget();
    const jailLen = getJailbreakText().length;
    const reserved = outTokens + 1600 + jailLen;
    const scanCap = Math.max(200, Number(settings.scanMaxChars) || 40000);
    const inputBudget = Math.max(600, Math.min(scanCap, maxCtx - reserved));
    let chunks = [];
    let trimNote = '';
    if (settings.scanChunked) {
        const parts = [];
        if (useChat && chatSrc.text) parts.push('【聊天正文】（' + (chatSrc.scopeNote || '') + '共 ' + chatSrc.count + ' 条消息）\n' + chatSrc.text);
        if (useCard && cardSrc.text) parts.push(cardSrc.text);
        if (useWI && worldSrc.text) parts.push(worldSrc.text);
        const full = parts.join('\n\n').trim();
        if (!full) { notify('选中的来源里没有可扫描的内容', 'warning'); progress(''); return; }
        chunks = splitIntoChunks(full, inputBudget);
    } else {
        let fixed = '';
        if (useCard && cardSrc.text) fixed += (fixed ? '\n\n' : '') + cardSrc.text;
        if (useWI && worldSrc.text) fixed += (fixed ? '\n\n' : '') + worldSrc.text;
        if (fixed.length > inputBudget) {
            fixed = fixed.slice(0, Math.max(500, inputBudget - 40)) + '\n…（角色卡/世界书内容过长，已截取前面部分）';
            fixed = fixed.slice(0, inputBudget);
            trimNote += '角色卡/世界书太长，只取了前面部分；';
        }
        let chatPart = '';
        if (useChat && chatSrc.text) {
            const chatBudget = inputBudget - fixed.length - (fixed ? 4 : 0);
            const trimmed = trimChatToBudget(chatSrc.blocks, chatBudget);
            if (trimmed.text) {
                const header = trimmed.omitted > 0
                    ? '【聊天正文】（' + (chatSrc.scopeNote || '') + '共 ' + chatSrc.count + ' 条消息，只包含最近 ' + trimmed.included + ' 条，前面 ' + trimmed.omitted + ' 条因长度限制未包含）'
                    : '【聊天正文】（' + (chatSrc.scopeNote || '') + '共 ' + chatSrc.count + ' 条消息）';
                chatPart = header + '\n' + trimmed.text;
                if (trimmed.omitted > 0) trimNote += '聊天太长，只扫描了最近 ' + trimmed.included + ' 条消息（省略较早的 ' + trimmed.omitted + ' 条）；';
            } else if (chatSrc.text) {
                trimNote += '聊天内容超出上下文，本次未包含聊天正文；';
            }
        }
        const full = [chatPart, fixed].filter(Boolean).join('\n\n').trim();
        if (!full) { notify('选中的来源里没有可扫描的内容', 'warning'); progress(''); return; }
        chunks = [full];
    }
    const charsSent = chunks.reduce((n, c) => n + c.length, 0);
    state.scanBusy = true;
    state.candidates = [];
    renderCandidates();
    state.scanMeta = {
        chatId: String((typeof c.getCurrentChatId === 'function' ? c.getCurrentChatId() : c.chatId) || ''),
        card: [...new Set(cardNames)].join('、'),
        worlds: wiNames.slice(),
        scannedAt: new Date().toISOString(),
    };
    const excludeName = String(c.name1 || '').trim();
    const found = new Map();
    let chunkErrors = 0;
    let lastError = null;
    try {
        for (let i = 0; i < chunks.length; i++) {
            progress(chunks.length > 1 ? '正在扫描 ' + (i + 1) + '/' + chunks.length + '…（请稍候）' : '正在扫描…（请稍候）');
            let rawText = '';
            try {
                rawText = await generateText(SCAN_SYSTEM_PROMPT, buildScanUserPrompt(chunks[i], excludeName), outTokens);
                const parsed = parseJsonFromText(rawText);
                const list = extractCandidateArray(parsed);
                for (const raw of list) {
                    const cand = normalizeCandidate(raw);
                    if (!cand.name) continue;
                    if (excludeName && cand.name === excludeName) continue;
                    const key = cand.name.toLowerCase();
                    if (found.has(key)) continue;
                    found.set(key, cand);
                }
                state.candidates = [...found.values()];
            } catch (err) {
                chunkErrors++;
                lastError = err;
                logAiError('扫描', err, rawText);
                state.candidates = [...found.values()];
            }
        }
        state.candidates = [...found.values()];
        state.scanBusy = false;
        const notes = [];
        if (trimNote) notes.push(trimNote + '可在设置里打开「长内容自动分段扫描」跑完整版');
        if (chunkErrors) notes.push(chunkErrors + ' 段扫描失败，已保留其余结果，详情看报错日志');
        const suffix = notes.length ? '（' + notes.join('；') + '）' : '';
        progress('本次发送约 ' + charsSent + ' 字' + suffix);
        if (trimNote) notify(trimNote + '（可在设置里打开「长内容自动分段扫描」跑完整版）', 'warning');
        if (chunkErrors) notify('有 ' + chunkErrors + ' 段扫描失败，已保留 ' + state.candidates.length + ' 个候选；详情看报错日志', state.candidates.length ? 'warning' : 'error');
        if (!state.candidates.length) {
            if (chunkErrors && lastError) { reportError(lastError); return; }
            notify('没有发现可提取的人物，可以试试勾选角色卡或世界书', 'info'); return;
        }
        renderCandidates();
        notify('扫描完成，共 ' + state.candidates.length + ' 个候选人物', 'success');
    } catch (e) {
        state.scanBusy = false;
        state.candidates = [...found.values()];
        if (state.candidates.length) renderCandidates();
        progress('扫描中断：' + (e && e.message ? e.message : e) + (state.candidates.length ? '（已保留前面找到的 ' + state.candidates.length + ' 个候选）' : ''));
        reportError(e);
    }
}
function renderCandidates() {
    const box = document.getElementById('xx-candidates');
    if (!box) return;
    if (!state.candidates.length) { box.classList.add('xx-hidden'); box.innerHTML = ''; return; }
    const existing = new Set(state.library.characters.map(c => c.name.toLowerCase()));
    const candHtml = state.candidates.map((cand, i) => {
        const exists = existing.has(cand.name.toLowerCase());
        const bits = [];
        if (cand.summary) bits.push(truncate(cand.summary, 60));
        if (cand.facts.personality) bits.push('性格：' + truncate(cand.facts.personality, 50));
        const src = [];
        if (state.scanMeta?.card) src.push('角色卡');
        if (state.scanMeta?.worlds?.length) src.push('世界书');
        if (state.scanMeta?.chatId) src.push('聊天');
        return '<div class="xx-cand">' +
            '<label class="xx-check"><input type="checkbox" class="xx-cand-check" data-i="' + i + '"' + (exists ? ' checked disabled' : ' checked') + '> <span class="xx-name">' + esc(cand.name) + '</span>' +
            (exists ? ' <span class="xx-tag">已存在</span>' : '') + '</label>' +
            (bits.length ? '<div class="xx-card-sum">' + esc(bits.join(' · ')) + '</div>' : '') +
            (src.length ? '<div class="xx-muted xx-small-line">来源：' + esc(src.join(' / ')) + '</div>' : '') +
            '</div>';
    }).join('\n');
    box.innerHTML = [
        '<div class="xx-section-title">扫描结果（' + state.candidates.length + ' 个候选）</div>',
        '<div class="xx-muted xx-small-line">勾选要收藏的人物；入库后可直接编辑。已存在的人物不会重复入库。</div>',
        candHtml,
        '<div class="xx-row">',
        '  <button class="xx-btn xx-primary" data-xx-action="candidates-insert">入库选中</button>',
        '  <button class="xx-btn" data-xx-action="candidates-discard">丢弃</button>',
        '</div>',
    ].join('\n');
    box.classList.remove('xx-hidden');
}

async function insertCandidates() {
    const checks = [...document.querySelectorAll('.xx-cand-check:checked')];
    if (!checks.length) { notify('没有选中的人物', 'warning'); return; }
    const existing = new Set(state.library.characters.map(p => p.name.toLowerCase()));
    const settings = getSettings();
    const meta = state.scanMeta || {};
    const now = new Date().toISOString();
    let added = 0;
    for (const box of checks) {
        const i = Number(box.getAttribute('data-i'));
        const cand = state.candidates[i];
        if (!cand) continue;
        if (existing.has(cand.name.toLowerCase())) continue;
        const ch = normalizeCharacter({
            id: newId(),
            name: cand.name,
            aliases: cand.aliases,
            summary: cand.summary,
            source: {
                chat: meta.chatId || '',
                card: meta.card || '',
                worlds: Array.isArray(meta.worlds) ? meta.worlds : [],
                quote: cand.quote || '',
                scannedAt: meta.scannedAt || now,
            },
            facts: cand.facts,
            enriched: {},
            userNotes: '',
            injection: { mode: settings.defaultInjection, keywords: '' },
            createdAt: now,
            updatedAt: now,
        });
        existing.add(ch.name.toLowerCase());
        state.library.characters.push(ch);
        added++;
    }
    if (!added) { notify('选中的人物都已经在库里了', 'info'); return; }
    await saveLibrary();
    state.candidates = [];
    renderCandidates();
    renderLibrary();
    renderActiveBox();
    updatePrompt();
    notify('已入库 ' + added + ' 个人物，可以点「编辑」修改或「完善」补全', 'success');
}

const ENRICH_SYSTEM_PROMPT = [
    '你是角色设定补全助手，为角色扮演补全人物设定。',
    '规则：',
    '1. 必须严格符合已有事实，不得推翻、改写或删除已有事实；只做补全和合理外推。',
    '2. 不涉及玩家/用户，不编造人物与用户的共同经历。',
    '3. 用简洁的中文短语或短句，信息密度高；示例台词只展示语气和说话习惯，不写死未来剧情。',
    '4. 只输出严格的 JSON 对象，不要 markdown 代码块，不要解释；键名用给定的英文字段名。',
].join('\n');

function buildEnrichUserPrompt(ch, keys, instruction, sourceText) {
    const facts = {};
    for (const f of FIELD_DEFS) {
        const v = String(ch.facts[f.key] || '').trim();
        if (v) facts[f.key] = v;
    }
    const lines = [];
    lines.push('人物：' + ch.name + ((ch.aliases && ch.aliases.length) ? '（别名：' + ch.aliases.join('、') + '）' : ''));
    if (ch.summary) lines.push('简介：' + ch.summary);
    lines.push('已有事实（JSON）：' + JSON.stringify(facts));
    const enr = {};
    for (const f of FIELD_DEFS) {
        const v = String(ch.enriched?.[f.key] || '').trim();
        if (v) enr[f.key] = v;
    }
    if (Object.keys(enr).length) lines.push('已采纳的补全（JSON）：' + JSON.stringify(enr));
    lines.push('完善要求：' + (instruction && String(instruction).trim() ? String(instruction).trim() : '（没有特别要求，按已有设定自然补全）'));
    if (sourceText && String(sourceText).trim()) {
        lines.push('参考资料（来自用户勾选的来源，用来补全人物设定；若与已有事实冲突，以已有事实为准）：');
        lines.push('【资料开始】');
        lines.push(String(sourceText).trim());
        lines.push('【资料结束】');
    }
    lines.push('需要完善的字段：');
    for (const k of keys) {
        const label = FIELD_LABELS[k] || k;
        lines.push('- ' + k + '（' + label + '）' + (k === 'examples' ? '：示例台词只展示说话方式和语气，不写死未来剧情' : ''));
    }
    lines.push('输出格式：{"' + keys.join('":"...","') + '":"..."}');
    lines.push('只输出这个 JSON 对象。');
    return lines.join('\n');
}

function buildEnrichReviseUserPrompt(ch, keys, feedback, basePreview, sourceText) {
    const facts = {};
    for (const f of FIELD_DEFS) {
        const v = String(ch.facts[f.key] || '').trim();
        if (v) facts[f.key] = v;
    }
    const lines = [];
    lines.push('人物：' + ch.name + ((ch.aliases && ch.aliases.length) ? '（别名：' + ch.aliases.join('、') + '）' : ''));
    if (ch.summary) lines.push('简介：' + ch.summary);
    lines.push('已有事实（不可矛盾，JSON）：' + JSON.stringify(facts));
    lines.push('上一版完善结果（JSON）：' + JSON.stringify(basePreview || {}));
    lines.push('用户的修改建议：' + String(feedback || '').trim());
    if (sourceText && String(sourceText).trim()) {
        lines.push('参考资料（若与已有事实冲突，以已有事实为准）：');
        lines.push('【资料开始】');
        lines.push(String(sourceText).trim());
        lines.push('【资料结束】');
    }
    lines.push('请在上一版结果的基础上按修改建议修改；没有被要求改动的字段尽量保持原样。');
    lines.push('需要输出的字段：');
    for (const k of keys) {
        const label = FIELD_LABELS[k] || k;
        lines.push('- ' + k + '（' + label + '）' + (k === 'examples' ? '：示例台词只展示说话方式和语气，不写死未来剧情' : ''));
    }
    lines.push('输出格式：{"' + keys.join('":"...","') + '":"..."}');
    lines.push('只输出这个 JSON 对象，不要解释。');
    return lines.join('\n');
}
function renderEnrichOptions() {
    const area = document.getElementById('xx-enrich-area');
    if (!area) return;
    const ch = state.library.characters.find(p => p.id === state.selectedId);
    if (!ch) return;
    const fallback = (getSettings().enrichFields && getSettings().enrichFields.length) ? getSettings().enrichFields : DEFAULT_ENRICH_FIELDS;
    const selected = new Set(state.enrich.fields || fallback);
    const checks = FIELD_DEFS.map(f =>
        '<label class="xx-check"><input type="checkbox" class="xx-enrich-field-check" value="' + f.key + '"' + (selected.has(f.key) ? ' checked' : '') + '> ' + esc(f.label) + '</label>',
    ).join('\n');
    const src = getSourceState('enrich');
    const card = getCardSource();
    const worldNames = getWorldNames();
    const activeW = getActiveWorldBooks();
    const sourceHtml = buildSourceSelectorHtml('enrich', src, card.names, worldNames, activeW);
    area.innerHTML = [
        '<div class="xx-subbox">',
        '  <div class="xx-section-title">完善人物</div>',
        '  <div class="xx-muted xx-small-line">选字段、写要求，AI 生成的补全内容会先给你过目，不会直接改动正文事实。</div>',
        '  <div class="xx-muted xx-small-line">点「让 AI 完善」会发起 1 次模型请求；按建议修改或重新生成会再发起 1 次。</div>',
        sourceHtml,
        '  <div class="xx-section-title">要完善的字段</div>',
        '  <div class="xx-check-grid">' + checks + '</div>',
        '  <label class="xx-field"><span>完善要求（可选）</span><textarea id="xx-enrich-instruction" rows="2" placeholder="例如：更沉稳一点、带点神秘感；示例台词要像他。">' + esc(state.enrich.instruction || '') + '</textarea></label>',
        state.enrich.error ? '  <div class="xx-status">上次失败：' + esc(state.enrich.error) + '</div>' : '',
        '  <div class="xx-row">',
        '    <button class="xx-btn xx-primary" data-xx-action="enrich-run">让 AI 完善</button>',
        '    <button class="xx-btn" data-xx-action="enrich-cancel">取消</button>',
        '  </div>',
        '</div>',
    ].join('\n');
    bindSourceSelector('enrich', src);
}
async function handleEnrichRun() {
    const keys = [...document.querySelectorAll('.xx-enrich-field-check:checked')].map(x => x.value).filter(k => FIELD_LABELS[k]);
    if (!keys.length) { notify('请先勾选要完善的字段', 'warning'); return; }
    state.enrich.fields = keys;
    state.enrich.instruction = String(document.getElementById('xx-enrich-instruction')?.value || '').trim();
    const enrSrc = readSourceFromDom('enrich', getSourceState('enrich'));
    if (enrSrc.ranges && !parseFloorRanges(enrSrc.rangeText).length) { notify('指定楼层格式不对，请填比如 1-26 7-48 或 5', 'warning'); return; }
    saveSourceSettings('enrich', enrSrc);
    const s = getSettings();
    s.enrichFields = keys.slice();
    persistSettings();
    await startEnrich();
}

function renderEnrichLoading() {
    const area = document.getElementById('xx-enrich-area');
    if (!area) return;
    area.innerHTML = '<div class="xx-subbox"><div class="xx-muted">AI 正在完善，请稍候…</div></div>';
}

async function buildEnrichSourceText() {
    const src = getSourceState('enrich');
    const c = ctx();
    const chatSrc = (src.chatAll || src.recentChat || src.ranges) ? getChatSourceForSelection(src) : { text: '', count: 0, blocks: [], scopeNote: '' };
    const cardSrc = src.card ? getCardSource() : { text: '', names: [] };
    let worldText = '';
    const wiNames = src.world ? (src.worlds || []).filter(n => getWorldNames().includes(n)) : [];
    if (wiNames.length) {
        const w = await collectWorldSource(wiNames);
        worldText = w.text;
    }
    const maxCtx = getContextLimitTokens();
    const outTokens = aiOutputBudget();
    const jailLen = getJailbreakText().length;
    const cap = Math.max(200, Number(getSettings().scanMaxChars) || 40000);
    const budget = Math.max(600, Math.min(cap, maxCtx - outTokens - 1600 - jailLen - 1200));
    let fixed = '';
    if (cardSrc.text) fixed += (fixed ? '\n\n' : '') + cardSrc.text;
    if (worldText) fixed += (fixed ? '\n\n' : '') + worldText;
    if (fixed.length > budget) {
        fixed = fixed.slice(0, Math.max(500, budget - 40)) + '\n…（资料内容过长，已截取前面部分）';
        fixed = fixed.slice(0, budget);
    }
    let chatPart = '';
    if (chatSrc.text) {
        const trimmed = trimChatToBudget(chatSrc.blocks, budget - fixed.length - (fixed ? 4 : 0));
        if (trimmed.text) {
            const header = '【聊天正文】（' + (chatSrc.scopeNote || '') + '共 ' + chatSrc.count + ' 条消息' + (trimmed.omitted > 0 ? '，只包含最近 ' + trimmed.included + ' 条，前面 ' + trimmed.omitted + ' 条因长度限制未包含' : '') + '）';
            chatPart = header + '\n' + trimmed.text;
        }
    }
    return { text: [chatPart, fixed].filter(Boolean).join('\n\n').trim() };
}

async function reviseEnrich() {
    const feedback = String(document.getElementById('xx-enrich-feedback')?.value || '').trim();
    if (!feedback) { notify('请先写修改建议', 'warning'); return; }
    const basePreview = {};
    for (const k of (state.enrich.fields || [])) {
        const ta = document.querySelector('.xx-enrich-value[data-key="' + k + '"]');
        if (ta) basePreview[k] = String(ta.value || '').trim();
    }
    state.enrich.feedback = feedback;
    await startEnrich({ revise: true, feedback, basePreview });
}

async function startEnrich({ revise = false, feedback = '', basePreview = null } = {}) {
    const ch = state.library.characters.find(p => p.id === state.selectedId);
    if (!ch) return;
    if (state.enrich.busy) return;
    const keys = (state.enrich.fields || []).filter(k => FIELD_LABELS[k]);
    if (!keys.length) { notify('请先勾选要完善的字段', 'warning'); return; }
    const prevPreview = revise && basePreview ? basePreview : state.enrich.preview;
    state.enrich.busy = true;
    state.enrich.error = '';
    state.enrich.preview = null;
    renderEnrichLoading();
    let rawText = '';
    try {
        const source = await buildEnrichSourceText();
        const userPrompt = revise
            ? buildEnrichReviseUserPrompt(ch, keys, String(feedback || '').trim(), basePreview || {}, source.text)
            : buildEnrichUserPrompt(ch, keys, state.enrich.instruction || '', source.text);
        rawText = await generateText(ENRICH_SYSTEM_PROMPT, userPrompt, aiOutputBudget());
        const parsed = parseJsonFromText(rawText);
        const preview = {};
        for (const k of keys) {
            preview[k] = valueToString(getFieldValueDeep(parsed, k)).trim();
        }
        if (!Object.values(preview).some(v => v)) throw new Error('AI 返回的完善内容为空，可以重试或换个要求');
        state.enrich.preview = preview;
        state.enrich.busy = false;
        renderEnrichPreview();
    } catch (e) {
        state.enrich.busy = false;
        state.enrich.error = e && e.message ? e.message : String(e);
        logAiError(revise ? '完善-修改' : '完善', e, rawText);
        if (revise && prevPreview) {
            state.enrich.preview = prevPreview;
            renderEnrichPreview();
            const area = document.getElementById('xx-enrich-area');
            if (area) area.insertAdjacentHTML('afterbegin', '<div class="xx-status">上次修改失败：' + esc(state.enrich.error) + '</div>');
        } else {
            renderEnrichOptions();
        }
        reportError(e);
    }
}
function renderEnrichPreview() {
    const area = document.getElementById('xx-enrich-area');
    if (!area) return;
    const preview = state.enrich.preview || {};
    const keys = (state.enrich.fields || []).filter(k => FIELD_LABELS[k]);
    area.innerHTML = [
        '<div class="xx-subbox">',
        '  <div class="xx-section-title">AI 完善结果（先过目，可改）</div>',
        '  <div class="xx-muted xx-small-line">勾选要采纳的字段；不勾选或留空的内容不会写入人物卡。</div>',
        ...keys.map(k => '<label class="xx-field"><span><input type="checkbox" class="xx-enrich-accept" data-key="' + k + '" checked> ' + esc(FIELD_LABELS[k]) + ' <span class="xx-tag xx-tag-ai">补全</span></span><textarea class="xx-enrich-value" data-key="' + k + '" rows="3">' + esc(preview[k] || '') + '</textarea></label>'),
        '  <label class="xx-field"><span>修改建议（在上一版基础上改）</span><textarea id="xx-enrich-feedback" rows="2" placeholder="例如：外貌再简短一点；背景加上北境战争；台词更冷漠。">' + esc(state.enrich.feedback || '') + '</textarea></label>',
        '  <div class="xx-row">',
        '    <button class="xx-btn xx-primary" data-xx-action="enrich-accept">采纳所选并保存</button>',
        '    <button class="xx-btn" data-xx-action="enrich-revise">按建议修改</button>',
        '    <button class="xx-btn" data-xx-action="enrich-regen">重新生成</button>',
        '    <button class="xx-btn" data-xx-action="enrich-cancel">取消</button>',
        '  </div>',
        '</div>',
    ].join('\n');
}

async function acceptEnrich() {
    const ch = state.library.characters.find(p => p.id === state.selectedId);
    if (!ch || !state.enrich.preview) return;
    const keys = state.enrich.fields || [];
    const adopted = [];
    for (const k of keys) {
        const box = document.querySelector('.xx-enrich-accept[data-key="' + k + '"]');
        const ta = document.querySelector('.xx-enrich-value[data-key="' + k + '"]');
        if (!box || !box.checked) continue;
        const v = ta ? String(ta.value || '').trim() : '';
        if (!v) continue;
        ch.enriched[k] = v;
        const editTa = document.getElementById('xx-edit-enriched-' + k);
        if (editTa) editTa.value = v;
        adopted.push(k);
    }
    if (!adopted.length) { notify('没有勾选要采纳的字段', 'info'); return; }
    ch.updatedAt = new Date().toISOString();
    await saveLibrary();
    cancelEnrich();
    renderLibrary();
    renderActiveBox();
    updatePrompt();
    notify('已采纳 ' + adopted.length + ' 个字段的完善内容', 'success');
}

function cancelEnrich() {
    state.enrich = emptyEnrich();
    const area = document.getElementById('xx-enrich-area');
    if (area) area.innerHTML = '';
}

async function beginEnrichFlow() {
    const saved = await saveEditor({ silent: true });
    if (!saved) return;
    state.enrich = emptyEnrich();
    renderEnrichOptions();
}

function exportLibrary() {
    const blob = new Blob([JSON.stringify(state.library, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    a.href = url;
    a.download = 'xingxing-library-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    notify('已导出人物库', 'success');
}

async function importLibraryFromFile(file) {
    if (!file) return;
    const text = await file.text();
    const raw = JSON.parse(text);
    const incoming = normalizeLibrary(raw);
    if (!incoming.characters.length) { notify('导入文件里没有人物', 'warning'); return; }
    const replace = confirm('导入 ' + incoming.characters.length + ' 个人物。\n\n「确定」= 覆盖当前人物库\n「取消」= 合并（跳过同名人物）');
    let chars;
    if (replace) {
        chars = incoming.characters;
    } else {
        chars = state.library.characters.slice();
        const names = new Set(chars.map(c => c.name.toLowerCase()));
        const ids = new Set(chars.map(c => c.id));
        for (const inc of incoming.characters) {
            const nk = inc.name.toLowerCase();
            if (names.has(nk)) continue;
            const copy = JSON.parse(JSON.stringify(inc));
            if (ids.has(copy.id)) copy.id = newId();
            ids.add(copy.id);
            names.add(nk);
            chars.push(copy);
        }
    }
    state.library = normalizeLibrary({ characters: chars, updatedAt: new Date().toISOString() });
    await saveLibrary();
    if (state.selectedId && !state.library.characters.some(c => c.id === state.selectedId)) closeEditor();
    renderLibrary();
    renderActiveBox();
    updatePrompt();
    notify('导入完成，共 ' + state.library.characters.length + ' 个人物', 'success');
}

async function reloadLibrary(notifyUser) {
    const prevSelected = state.selectedId;
    state.library = await loadLibraryFromServer();
    if (prevSelected && !state.library.characters.some(c => c.id === prevSelected)) closeEditor();
    renderLibrary();
    renderActiveBox();
    updateModelLine();
    updatePrompt();
    if (notifyUser) notify('人物库已刷新', 'success');
}

function onChatContextChanged() {
    try {
        renderLibrary();
        renderActiveBox();
        updatePrompt();
    } catch (e) {
        console.warn('[随行友] 切换聊天后刷新失败', e);
    }
}

function bindRootEvents() {
    const root = document.getElementById('xx-root');
    if (!root) return;
    root.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-xx-action]');
        if (!btn || !root.contains(btn)) return;
        const act = btn.getAttribute('data-xx-action');
        const id = btn.getAttribute('data-id') || '';
        try {
            switch (act) {
                case 'refresh': await reloadLibrary(true); break;
                case 'scan-open': openScanPanel(); break;
                case 'close-scan': closeScanPanel(); break;
                case 'scan-run': await runScan(); break;
                case 'candidates-insert': await insertCandidates(); break;
                case 'candidates-discard': state.candidates = []; renderCandidates(); break;
                case 'toggle-settings': toggleSettings(); break;
                case 'export': exportLibrary(); break;
                case 'import': document.getElementById('xx-import-file')?.click(); break;
                case 'copy-errors': { const ok = await copyText(errorLogText()); notify(ok ? '日志已复制' : '复制失败，请手动选择日志文本', ok ? 'success' : 'warning'); break; }
                case 'clear-errors': state.errorLog = []; renderErrorLog(); break;
                case 'edit': openEditor(id); break;
                case 'enrich': openEditor(id); await beginEnrichFlow(); break;
                case 'delete': await deleteCharacter(id); break;
                case 'editor-close': closeEditor(); break;
                case 'editor-save': await saveEditor(); break;
                case 'editor-enrich': await beginEnrichFlow(); break;
                case 'editor-delete': await deleteCharacter(id); break;
                case 'enrich-run': await handleEnrichRun(); break;
                case 'enrich-accept': await acceptEnrich(); break;
                case 'enrich-revise': await reviseEnrich(); break;
                case 'enrich-regen': await startEnrich(); break;
                case 'enrich-cancel': cancelEnrich(); break;
                default: break;
            }
        } catch (err) { reportError(err); }
    });
    root.addEventListener('change', async (e) => {
        const t = e.target;
        try {
            if (t.matches('.xx-active-check')) {
                const id = t.getAttribute('data-id');
                const set = new Set(getActiveIds());
                if (t.checked) set.add(id); else set.delete(id);
                setActiveIds([...set]);
                renderActiveBox();
                updatePrompt();
            } else if (t.matches('.xx-manual-check')) {
                const id = t.getAttribute('data-id');
                const manual = { ...getManualSet() };
                if (t.checked) manual[id] = true; else delete manual[id];
                setManualSet(manual);
                updatePrompt();
            } else if (t.id === 'xx-import-file') {
                const file = t.files && t.files[0];
                t.value = '';
                await importLibraryFromFile(file);
            }
        } catch (err) { reportError(err); }
    });
}

export function init() {
    try {
        if (!buildRoot()) { console.warn('[随行友] 找不到扩展设置容器'); return; }
        if (rootBound) return;
        rootBound = true;
        getSettings();
        bindRootEvents();
        updateModelLine();
        reloadLibrary(false).catch(reportError);
        const c = ctx();
        c.eventSource.on(c.eventTypes.GENERATION_STARTED, onGenerationStarted);
        const evs = ['CHAT_CHANGED', 'CHAT_CREATED', 'CHAT_LOADED', 'GROUP_CHAT_CREATED', 'CHAT_DELETED', 'MESSAGE_DELETED'];
        for (const ev of evs) {
            if (c.eventTypes[ev]) c.eventSource.on(c.eventTypes[ev], onChatContextChanged);
        }
        updatePrompt();
        console.log('[随行友] 已加载');
    } catch (e) {
        reportError(e);
    }
}
