#!/usr/bin/env node
/**
 * skill_usage_collect.js —— 技能调用数据采集器
 *
 * 从 DSH 会话 transcript（~/.dsh/sessions/<proj>/<sid>/session.v4.jsonl.zstd）提取技能调用记录。
 *
 * 关键实现要点
 * ------------
 * 1. **多帧 zstd**：session 文件是「一行一帧」的 zstd 流拼接（实测 10931 帧 / 23 MB）。
 *    必须按魔数 28 b5 2f fd 切帧、**逐帧** zstdDecompressSync；一次性解压只出第一帧。
 * 2. **事件三类**：
 *    - tool/call  → 工具调用（name=skill 时 args.name 就是技能名）
 *    - tool/result→ 结果（按 callId 关联，判定成功/失败）
 *    - user/message→ 用户消息（匹配 /技能名 即「点名调用」）
 * 3. 输出 JSON 到 .state/skill_usage.json，供 server 读。
 *
 * 用法
 * ----
 *   node skill_usage_collect.js [--days 7] [--debug] [--out <path>]
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');

const SESS_ROOT = path.join(os.homedir(), '.dsh', 'sessions');
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]); // zstd frame magic
const HERE = __dirname;

/** 技能台账（pack.json = 单一事实源）：既做点名白名单，也算健康度 */
const PACK = (() => {
  const cands = [
    path.join(HERE, '..', 'pack.json'),
    path.join(HERE, '..', '..', 'pack.json'),
  ];
  for (const c of cands) {
    try {
      const d = JSON.parse(fs.readFileSync(c, 'utf8'));
      return { root: path.dirname(c), skills: d.skills || [] };
    } catch { /* 下一个 */ }
  }
  // fallback：pack.json 不存在时扫描 DSH 技能目录（任何 DSH 用户都有，开源版用）
  const skillsRoot = path.join(os.homedir(), '.dsh', 'skills');
  try {
    if (fs.existsSync(skillsRoot)) {
      const found = fs.readdirSync(skillsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => ({
          name: d.name, category: 'unknown', install: 'user',
          capability: 'unknown', domains: [], source: { type: 'unknown' },
        }));
      if (found.length) return { root: skillsRoot, skills: found };
    }
  } catch { /* 忽略 */ }
  return { root: path.join(HERE, '..'), skills: [] };
})();
const KNOWN_SKILLS = new Set(PACK.skills.map((s) => s.name));

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
const DAYS = Number(arg('days', 7)) || 7;
const DEBUG = !!arg('debug', false);
const OUT = String(arg('out', path.join(HERE, '.state', 'skill_usage.json')));

/** 切帧解压：返回 { frames, lines } */
function readTranscript(file) {
  const buf = fs.readFileSync(file);
  const starts = [];
  let p = 0;
  while (true) {
    const i = buf.indexOf(MAGIC, p);
    if (i < 0) break;
    starts.push(i);
    p = i + 1;
  }
  let text = '';
  let okFrames = 0;
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k];
    const e = k + 1 < starts.length ? starts[k + 1] : buf.length;
    try {
      text += zlib.zstdDecompressSync(buf.subarray(s, e)).toString('utf8');
      okFrames++;
    } catch (e2) {
      /* 坏帧跳过 */
    }
  }
  return { frames: starts.length, okFrames, lines: text.split('\n').filter(Boolean) };
}

/** 列出会话文件，按 mtime 倒序 */
function listSessions(days) {
  const out = [];
  if (!fs.existsSync(SESS_ROOT)) return out;
  const cutoff = Date.now() - days * 86400000;
  for (const proj of fs.readdirSync(SESS_ROOT)) {
    const pd = path.join(SESS_ROOT, proj);
    let st;
    try { st = fs.statSync(pd); } catch { continue; }
    if (!st.isDirectory()) continue;
    for (const sid of fs.readdirSync(pd)) {
      const sd = path.join(pd, sid);
      try { if (!fs.statSync(sd).isDirectory()) continue; } catch { continue; }
      const f = path.join(sd, 'session.v4.jsonl.zstd');
      try {
        const fs2 = fs.statSync(f);
        if (fs2.mtimeMs < cutoff) continue;
        out.push({ proj, sid, file: f, size: fs2.size, mtime: fs2.mtimeMs });
      } catch { /* 没有 transcript 就跳过 */ }
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** 从 tool/result 文本判定技能失败 */
const FAIL_PATTERNS = [
  /unknown or no longer available/i,
  /no such skill/i,
  /skill .{0,40}not found/i,
  /failed to load skill/i,
];

function classifyResult(text) {
  if (!text) return null;
  for (const re of FAIL_PATTERNS) if (re.test(text)) return 'fail';
  return 'ok';
}

function collect() {
  const sessions = listSessions(DAYS);

  // ===== 浅缓存：所有 session 文件的 (size+mtime) 指纹没变且产物还在 → 直接复用，跳过全量解析 =====
  // 不用「按字节 offset 读增量」：那要处理 zstd 帧边界与文件重写，数据错乱风险高；
  // 而实际场景里 transcript 大部分时间没变，指纹比对就能把 1s 降到 ~10ms。
  const STAMP = path.join(HERE, '.state', 'collect_stamp.json');
  const fingerprint = sessions.map((s) => s.file + ':' + s.size + ':' + Math.round(s.mtime)).join('|') +
    '|days=' + DAYS + '|known=' + KNOWN_SKILLS.size;
  if (!arg('no-cache', false) && fs.existsSync(STAMP) && fs.existsSync(OUT)) {
    try {
      const st = JSON.parse(fs.readFileSync(STAMP, 'utf8'));
      if (st.fingerprint === fingerprint) {
        const cached = JSON.parse(fs.readFileSync(OUT, 'utf8'));
        cached.cacheHit = true;
        console.log('[cache] 指纹未变，复用上次结果（跳过全量解析）');
        return cached;
      }
    } catch { /* 指纹坏了就重采 */ }
  }

  const calls = [];        // { ts, session, skill, mode, ok, err }
  const slashMap = {};     // sessionKey -> [{skill, ts}] 用户点名
  let scannedLines = 0, scannedFrames = 0, scannedBytes = 0;

  for (const s of sessions) {
    let t;
    try { t = readTranscript(s.file); } catch { continue; }
    scannedFrames += t.frames;
    scannedLines += t.lines.length;
    scannedBytes += s.size;

    const key = s.proj + '/' + s.sid;
    slashMap[key] = slashMap[key] || [];

    const pending = new Map(); // callId -> call 对象
    let lastUserSlash = null;

    for (const ln of t.lines) {
      let o;
      try { o = JSON.parse(ln); } catch { continue; }
      const type = o.type || '';
      const ts = o.time || o.ts || o.timestamp || null;
      const data = o.data || {};

      // 用户消息里出现 /技能名 → 记为点名
      // 只认「**短消息**里以 /名字 开头」：全局约定 AGENTS.md 里满是「请打 /cm-xxx」的示例，
      // 若对整个消息 JSON 做正则，会把那段规则文本反复算成点名（实测 6 个技能同样 179 次）。
      if (type === 'user/message') {
        const msg = data.message || {}
        const raw = msg.content !== undefined ? msg.content : data.content
        let txt = ''
        if (typeof raw === 'string') txt = raw
        else if (Array.isArray(raw)) {
          txt = raw.map((x) => (typeof x === 'string' ? x : (x && (x.text || x.content)) || '')).join('\n')
        }
        txt = txt.trim()
        // 只看**第一行**：用户常写「/cm-skill-router 题目 + 多行问题」，整条很长；
        // 若按整条长度设限会把这些真实点名全部漏掉（实测漏了当天 5 次）。
        // 规则：第一行以 /名字 开头且该名字在台账里 → 算一次点名。
        const firstLine = (txt.split('\n')[0] || '').trim()
        if (firstLine.length && firstLine.length <= 120) {
          const m = firstLine.match(/^\/([a-z0-9][a-z0-9-]{2,60})/i)
          const cand = m ? m[1].toLowerCase() : null
          if (cand && KNOWN_SKILLS.has(cand)) {
            lastUserSlash = cand
            slashMap[key].push({ skill: cand, ts })
          }
        }
        continue
      }

      // 工具调用
      if (type === 'tool/call') {
        const msg = data.message || {};
        const src = msg.source || {};
        const callId = src.callId || data.callId || null;
        const toolName = src.name || msg.name || data.name || '';
        let args = src.arguments || msg.arguments || data.arguments;
        if (typeof args === 'string') {
          try { args = JSON.parse(args); } catch { args = null; }
        }
        if (toolName === 'skill' && args && args.name) {
          const call = {
            ts, session: key, skill: String(args.name),
            mode: lastUserSlash === args.name ? 'slash' : 'auto',
            ok: null, err: null,
          };
          calls.push(call);
          if (callId) pending.set(callId, call);
          lastUserSlash = null;
        }
        continue;
      }

      // 工具结果 → 关联回调用
      if (type === 'tool/result') {
        const msg = data.message || {};
        const src = msg.source || {};
        const callId = src.callId || data.callId || null;
        const call = callId ? pending.get(callId) : null;
        if (!call) continue;
        const text = JSON.stringify(msg.content || msg.result || data.result || data.content || '').slice(0, 4000);
        const verdict = classifyResult(text);
        if (verdict) {
          call.ok = verdict === 'ok';
          if (verdict === 'fail') {
            const m = text.match(/unknown or no longer available|no such skill|not found|failed to load/i);
            call.err = (m ? m[0] : 'load failed');
          }
        }
        pending.delete(callId);
      }
    }

    if (DEBUG && key.includes('session-e89e')) {
      console.log('[debug] 样本 tool/call（第一条 skill）:');
      const sample = calls.find((c) => c.session === key);
      console.log('  ' + JSON.stringify(sample));
    }
  }

  // 全局按时间排序（calls 原本按 session 遍历顺序收集，不是时间序）
  calls.sort((a, b) => (a.ts || 0) - (b.ts || 0));

  // ===== 把「点名」也变成事件，与 tool/call 合并成统一事件流 =====
  // 路径 C（用户打 /技能名）不产生 tool/call，但显然算「用了这个技能」——
  // 不并入的话：趋势图/时间线/热力表全都看不到点名（实测 router 点名 110 次却显示 0）。
  // ok 记为 **true**：能把技能正文注入对话就说明加载成功了；若记为 null 会把成功率
  // 从 ~97% 拉到 15%（分母 +114、分子不变）——那是统计假象，不是真实失败。
  const slashEvents = [];
  for (const [sessKey, list] of Object.entries(slashMap)) {
    for (const it of list) {
      slashEvents.push({ ts: it.ts, session: sessKey, skill: it.skill, mode: 'slash', ok: true, err: null, viaSlash: true });
    }
  }
  const events = calls.concat(slashEvents).sort((a, b) => (a.ts || 0) - (b.ts || 0));

  // 汇总（基于 events：自动 + 点名都在内）
  const perSkill = {};
  const failures = [];
  for (const c of events) {
    const k = c.skill;
    if (!perSkill[k]) perSkill[k] = { skill: k, calls: 0, ok: 0, fail: 0, unknown: 0, lastTs: 0, auto: 0, slash: 0 };
    const s = perSkill[k];
    s.calls++;
    if (c.ok === true) s.ok++;
    else if (c.ok === false) { s.fail++; failures.push({ ts: c.ts, skill: k, err: c.err, session: c.session }); }
    else s.unknown++;
    if (c.mode === 'slash') s.slash++; else s.auto++;
    if (c.ts && c.ts > s.lastTs) s.lastTs = c.ts;
  }

  const total = events.length;
  const ok = events.filter((c) => c.ok === true).length;
  const fail = events.filter((c) => c.ok === false).length;
  const toolCalls = calls.length;
  const slashTotal = slashEvents.length;
  const todayStart = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); })();
  const today = events.filter((c) => c.ts && Number(c.ts) >= todayStart).length;

  // 点名但无 tool/call 记录 ≠ 异常：用户打 /技能名 走的是「路径 C：DSH 直接把正文注进对话」，
  // 本来就不产生 tool/call name=skill 事件。真正的问题只看 failures（tool/call 返回加载失败）。
  // 保留字段以兼容前端，恒为空数组。
  const invokable = [];

  // ===== 技能闲置检测：55 个已知技能里哪些从未被调用 =====
  // 「被调用」= ① tool/call name=skill（自动匹配或派发）② 用户打 /技能名（路径 C：直接注入正文，
  //   不产生 tool/call 事件，但显然算「用过」）。漏掉 ② 会把天天点名的 router 误判成闲置。
  const slashUsed = new Map() // skill -> { count, lastTs }
  for (const list of Object.values(slashMap)) {
    for (const it of list) {
      const e = slashUsed.get(it.skill) || { count: 0, lastTs: 0 }
      e.count++
      if (it.ts && it.ts > e.lastTs) e.lastTs = it.ts
      slashUsed.set(it.skill, e)
    }
  }
  const usedNames = new Set([...calls.map((c) => c.skill), ...slashUsed.keys()])
  // 点名但没产生 tool/call 的技能，补进 perSkill（否则面板看不到）
  for (const [sk, e] of slashUsed) {
    if (!perSkill[sk]) {
      perSkill[sk] = { skill: sk, calls: 0, ok: 0, fail: 0, unknown: 0, lastTs: 0, auto: 0, slash: 0 }
    }
    const ps = perSkill[sk]
    if (ps.slash < e.count) ps.slash = e.count
    if (e.lastTs > ps.lastTs) ps.lastTs = e.lastTs
  }
  const neverUsed = [...KNOWN_SKILLS].filter((n) => !usedNames.has(n)).sort()
  const usedKnownCount = KNOWN_SKILLS.size - neverUsed.length
  // 旧名调用（改名前的历史）：不在 KNOWN_SKILLS 里的调用名
  const legacyCalls = {}
  for (const c of calls) {
    if (!KNOWN_SKILLS.has(c.skill)) legacyCalls[c.skill] = (legacyCalls[c.skill] || 0) + 1
  }
  const legacyList = Object.entries(legacyCalls).map(([skill, n]) => ({ skill, calls: n }))
    .sort((a, b) => b.calls - a.calls)

  // ===== 失败归因：把原始错误文本归类，并给出「该修什么 / 怎么修」=====
  const FAIL_RULES = [
    {
      key: 'not-found', label: '技能不存在/被改名',
      re: /unknown or no longer available|no such skill|not found|failed to load/i,
      what: 'DSH 按 name 找不到该技能：技能被改名、被删除，或 frontmatter 的 name 与目录名不一致',
      how: '① 查 94-tools\\check_router_coverage.py 是否 PASS；② 若技能刚改名，用新名调用并清理旧名引用；③ 核对 SKILL.md 的 name 与目录名一致（skill_lint 会报）',
    },
    {
      key: 'yaml', label: 'frontmatter / YAML 损坏',
      re: /yaml|frontmatter|unexpected|parse/i,
      what: 'SKILL.md 的 frontmatter 解析失败 → DSH 静默丢弃该技能（不报错、只在调用时说不存在）',
      how: '① description 用单引号标量（内部单引号写两遍），不要在双引号值后接中文；② 跑 skill_lint --name <技能>；③ 确认文件无 UTF-8 BOM',
    },
    {
      key: 'perm', label: '权限/沙箱拒绝',
      re: /permission|denied|EACCES|EPERM|sandbox/i,
      what: '技能内的脚本或文件访问被沙箱拦下',
      how: '① 需要写工作区外时用放宽执行（danger-full-access）；② 只读操作确认路径在允许范围；③ 见 cm-skill-creator 的沙箱说明',
    },
    {
      key: 'timeout', label: '超时/网络',
      re: /timeout|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|socket hang up/i,
      what: '技能依赖的外部服务/代理不通（本机常见：代理未开或节点失效）',
      how: '① 跑 cm-mihomo-proxy 的 status / update；② 若是 API key 缺失，查 .credentials.yaml',
    },
    {
      key: 'arg', label: '参数/调用方式错',
      re: /invalid|required|missing|unexpected argument|bad request|400/i,
      what: '调用时传参不符合技能要求',
      how: '① 读该技能 SKILL.md 的「流程」段确认参数；② 检查是否漏了必填项或用了旧参数名',
    },
  ]

  function attribute(errText) {
    const t = String(errText || '')
    for (const r of FAIL_RULES) {
      if (r.re.test(t)) return r
    }
    return {
      key: 'other', label: '未归类',
      what: '错误文本不在已知模式内',
      how: '人工看原始错误；若是新类型，建议补一条归因规则到 skill_usage_collect.js 的 FAIL_RULES',
    }
  }

  // 按技能聚合失败归因
  const failBySkill = {}
  for (const f of failures) {
    const rule = attribute(f.err)
    const k = f.skill + '||' + rule.key
    if (!failBySkill[k]) {
      failBySkill[k] = {
        skill: f.skill, cause: rule.key, label: rule.label,
        what: rule.what, how: rule.how,
        count: 0, lastErr: f.err, lastTs: 0,
      }
    }
    const e = failBySkill[k]
    e.count++
    if (f.ts && f.ts > e.lastTs) { e.lastTs = f.ts; e.lastErr = f.err }
  }
  // ===== 判定每条失败「是否已修复」=====
  // 只对能自动验证的原因下结论（not-found 可验证：技能现在存不存在/装没装）；
  // 其它原因（YAML/权限/超时/参数）无法凭当前状态判定，一律视为未修复、继续显示。
  const INSTALL_ROOT = path.join(os.homedir(), '.dsh', 'skills')
  const installHas = (skill) => {
    try { return fs.existsSync(path.join(INSTALL_ROOT, skill, 'SKILL.md')) } catch { return false }
  }
  const bundledSet = new Set(PACK.skills.filter((s) => s.install === 'bundled').map((s) => s.name))

  function resolutionOf(skill, cause) {
    if (cause !== 'not-found') return { resolved: false, how: null }
    const inPack = KNOWN_SKILLS.has(skill)
    const installed = installHas(skill) || bundledSet.has(skill)
    if (inPack && installed) return { resolved: true, how: '技能现已存在且可加载（当时的不存在已解决）' }
    // 旧名已改名为 cm-<去前缀>：例如 mp-to-spec → cm-to-spec
    const legacyNew = skill.startsWith('mp-') ? 'cm-' + skill.slice(3) : null
    if (legacyNew && KNOWN_SKILLS.has(legacyNew) && (installHas(legacyNew) || bundledSet.has(legacyNew))) {
      return { resolved: true, how: '已改名为 ' + legacyNew + '，新名可正常加载' }
    }
    return { resolved: false, how: null }
  }

  const diagnosesAll = Object.values(failBySkill).sort((a, b) => b.count - a.count)
  for (const d of diagnosesAll) {
    const r = resolutionOf(d.skill, d.cause)
    d.resolved = r.resolved
    d.resolvedHow = r.how
  }
  // 面板只显示未修复的；已修复的单独计数（用户要求：已修复不再显示）
  const diagnoses = diagnosesAll.filter((d) => !d.resolved)
  const resolvedCount = diagnosesAll.length - diagnoses.length
  const resolvedList = diagnosesAll.filter((d) => d.resolved)

  // ===== 按天趋势（补齐最近 DAYS 天，含 0 调用的日子）=====
  const pad2 = (n) => String(n).padStart(2, '0')
  const dayKey = (ms) => {
    const d = new Date(Number(ms))
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
  }
  const byDay = {}
  for (const c of events) {
    if (!c.ts) continue
    const k = dayKey(c.ts)
    if (!byDay[k]) byDay[k] = { date: k, calls: 0, ok: 0, fail: 0, slash: 0 }
    byDay[k].calls++
    if (c.ok === true) byDay[k].ok++
    else if (c.ok === false) byDay[k].fail++
    if (c.mode === 'slash') byDay[k].slash++
  }
  const daily = []
  const base = new Date()
  base.setHours(0, 0, 0, 0)
  for (let i = DAYS - 1; i >= 0; i--) {
    const d = new Date(base.getTime())
    d.setDate(d.getDate() - i)
    const k = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
    daily.push(byDay[k] || { date: k, calls: 0, ok: 0, fail: 0 })
  }
  const dailyMax = Math.max(1, ...daily.map((x) => x.calls))
  const activeDays = daily.filter((x) => x.calls > 0).length

  // ===== 技能健康度：行数 / desc / 7 段 / 盖章 / 签名 / 使用量 =====
  const SECTION_KEYS = ['何时用', '铁律', '流程', '判据', '反模式', '示例', '资源指针'];
  const SIG_DIR = path.join(PACK.root, '15-export', '03-signatures');
  const health = [];
  for (const s of PACK.skills) {
    const isBundled = s.install === 'bundled';
    const fp = path.join(PACK.root, s.category || '', s.folder || s.name, 'SKILL.md');
    let lines = 0, descLen = 0, missing = [], placeholders = false, readable = false;
    try {
      const body = fs.readFileSync(fp, 'utf8');
      readable = true;
      lines = body.split('\n').length;
      const dm = body.match(/^description:\s*(['"]?)([\s\S]*?)\1\s*$/m);
      descLen = dm ? dm[2].replace(/\s+/g, ' ').trim().length : 0;
      for (const sec of SECTION_KEYS) {
        if (!new RegExp('^##\\s*\\d+\\.\\s*' + sec, 'm').test(body)) missing.push(sec);
      }
      placeholders = /\{\{[^}]{2,40}\}\}/.test(body);
    } catch { /* 读不到 */ }
    const signed = fs.existsSync(path.join(SIG_DIR, s.name));
    const sealed = !!s.sha256;
    let grade = 'A';
    if (isBundled) grade = '-';            // 内置技能不参与「技能规范 v2」，另行标注
    else if (!readable) grade = 'F';
    else if (!s.name.startsWith('cm-')) grade = 'F';
    else if (placeholders) grade = 'F';
    else if (missing.length) grade = 'C';
    else if (lines > 300 || descLen > 200) grade = 'B';
    const ps = perSkill[s.name];
    health.push({
      skill: s.name,
      install: isBundled ? 'bundled' : 'user',
      grade, lines, descLen,
      missing, sealed, signed,
      used: ps ? ps.calls : 0,
      fails: ps ? ps.fail : 0,
    });
  }
  const healthSummary = {
    A: health.filter((x) => x.grade === 'A').length,
    B: health.filter((x) => x.grade === 'B').length,
    C: health.filter((x) => x.grade === 'C').length,
    F: health.filter((x) => x.grade === 'F').length,
    userTotal: health.filter((x) => x.install === 'user').length,
    bundled: health.filter((x) => x.install === 'bundled').length,
    signed: health.filter((x) => x.signed).length,
    sealed: health.filter((x) => x.sealed).length,
    selfBuilt: health.filter((x) => x.install === 'user' && x.signed).length,
  };

  const result = {
    generatedAt: Date.now(),
    days: DAYS,
    sessions: sessions.length,
    scannedFrames,
    scannedLines,
    scannedMB: +(scannedBytes / 1048576).toFixed(1),
    totals: {
      calls: total, ok, fail, today, unknown: total - ok - fail,
      auto: events.filter((e) => e.mode === 'auto').length,
      slash: events.filter((e) => e.mode === 'slash').length,
      toolCalls, slashTotal,
    },
    perSkill: Object.values(perSkill).sort((a, b) => b.calls - a.calls),
    failures: failures.slice(-50).reverse(),
    diagnoses,
    resolvedCount,
    resolvedList,
    daily,
    dailyMax,
    activeDays,
    health,
    healthSummary,
    neverUsed,
    neverUsedCount: neverUsed.length,
    knownCount: KNOWN_SKILLS.size,
    usedKnownCount,
    legacyList,
    notInvoked: invokable.slice(-30).reverse(),
    timeline: events.slice(-60).reverse().map((c) => ({
      ts: c.ts, skill: c.skill, mode: c.mode, ok: c.ok, err: c.err,
      session: (c.session.split('/')[1] || '').replace('session-', '').slice(0, 8),
    })),
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2), 'utf8');
  try {
    fs.writeFileSync(path.join(path.dirname(OUT), 'collect_stamp.json'),
      JSON.stringify({ fingerprint, at: Date.now(), sessions: sessions.length }), 'utf8');
  } catch { /* 写指纹失败不影响主流程 */ }
  return result;
}

const r = collect();
console.log('[OK] 采集完成 → %s', OUT);
console.log('  会话 %d 个 · 帧 %d · 行 %d · 原始 %s MB', r.sessions, r.scannedFrames, r.scannedLines, r.scannedMB);
console.log('  调用 %d 次（成功 %d / 失败 %d / 未知 %d）· 自动 %d / 点名 %d', r.totals.calls, r.totals.ok, r.totals.fail, r.totals.unknown, r.totals.auto, r.totals.slash);
console.log('  涉及技能 %d 个 · 失败记录 %d 条 · 点名未加载 %d 条', r.perSkill.length, r.failures.length, r.notInvoked.length);
console.log('  闲置：%d / %d 个已知技能从未被调用（用过 %d 个）', r.neverUsedCount, r.knownCount, r.usedKnownCount);
console.log('  失败归因 %d 类：%s', r.diagnoses.length,
  r.diagnoses.map((d) => d.skill + '(' + d.count + '×' + d.label + ')').join(', ') || '无');
console.log('  健康度 A=%d B=%d C=%d F=%d（user %d / 内置 %d）· 已签名 %d · 已盖章 %d',
  r.healthSummary.A, r.healthSummary.B, r.healthSummary.C, r.healthSummary.F,
  r.healthSummary.userTotal, r.healthSummary.bundled, r.healthSummary.signed, r.healthSummary.sealed);
console.log('  趋势：近 %d 天有 %d 天活跃，单日峰值 %d 次', r.days, r.activeDays, r.dailyMax);
if (r.resolvedCount) {
  console.log('  已修复失败 %d 类（不再显示）：%s', r.resolvedCount,
    r.resolvedList.map((d) => d.skill + '→' + d.resolvedHow).join('; '));
}
