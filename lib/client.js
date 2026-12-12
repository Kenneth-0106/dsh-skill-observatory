/**
 * dsh-skill-observatory — client half.
 *
 * 在右侧 Sidebar 注册一个「技能观测」页签：六卡片概览 + 技能热力表 + 加载失败清单 + 时间线。
 * 数据来自本插件 host 半的 GET /api/skill-observatory/stats（复用个人技能总包的采集器）。
 *
 * 注册三步（照 dsh-sidebar-qa 的公开路径）：
 *   1. tab 类型 → ctx.get('sidebarRightTabs').register({ id, kind, title, description, order })
 *   2. tab 正文 → slots.inject('sidebar.right.pane.tab', () => slots.register({name,key}, Body))
 *   3. tab 标题 → slots.inject('sidebar.right.pane.tab.title', () => slots.register(...))
 *
 * 依赖服务全部用 ctx.get 探测（cordis 没有可选依赖形式），并监听 internal/service 等待就绪。
 */
window.__ModuleLoader__.load({
  id: 'dsh-skill-observatory',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const react = require('react')
    const h = react.createElement

    const TAB_ID = 'dsh-skill-observatory:stats'
    const TAB_KIND = 'skill-observatory'
    const API = '/api/skill-observatory'

    // ---------- 小工具 ----------
    const pad = (n) => String(n).padStart(2, '0')
    function fmtTime(ts) {
      if (!ts) return '—'
      const d = new Date(Number(ts))
      if (isNaN(d.getTime())) return '—'
      return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
    }
    function hasMethod(o, m) {
      return !!o && typeof o[m] === 'function'
    }
    function slotsServiceOf(ctx) {
      const slots = ctx.get('slots')
      if (slots === void 0) return void 0
      if (typeof slots.register !== 'function' || typeof slots.inject !== 'function') return void 0
      return slots
    }

    // ---------- 样式（内联，避免依赖外部 CSS）----------
    const C = {
      bg: '#0f172a', card: '#1e293b', line: '#334155', txt: '#e2e8f0', dim: '#94a3b8',
      ok: '#22c55e', bad: '#ef4444', warn: '#f59e0b', accent: '#38bdf8',
    }
    const S = {
      wrap: { padding: '10px 12px', color: C.txt, fontSize: 12.5, lineHeight: 1.5, overflowY: 'auto', height: '100%', boxSizing: 'border-box' },
      cards: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 14 },
      card: { background: C.card, border: '1px solid ' + C.line, borderRadius: 8, padding: '8px 10px' },
      k: { color: C.dim, fontSize: 10.5, marginBottom: 3 },
      v: { fontSize: 19, fontWeight: 600, lineHeight: 1.15 },
      sub: { color: C.dim, fontSize: 10, marginTop: 2 },
      h2: { fontSize: 12.5, margin: '14px 0 6px', paddingLeft: 7, borderLeft: '3px solid ' + C.accent, color: C.txt },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 11.5 },
      th: { textAlign: 'left', padding: '4px 5px', borderBottom: '1px solid ' + C.line, color: C.dim, fontWeight: 500, fontSize: 10.5 },
      td: { padding: '4px 5px', borderBottom: '1px solid ' + C.line, verticalAlign: 'top' },
      num: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
      bar: { height: 5, background: C.line, borderRadius: 3, overflow: 'hidden', minWidth: 40 },
      mono: { fontFamily: 'Consolas,monospace', fontSize: 11 },
      empty: { color: C.dim, padding: 10, border: '1px dashed ' + C.line, borderRadius: 6, textAlign: 'center' },
      tagOld: { color: '#64748b', border: '1px solid ' + C.line, borderRadius: 8, padding: '0 4px', fontSize: 9.5, marginLeft: 4 },
      err: { color: C.bad, fontSize: 11 },
      meta: { color: C.dim, fontSize: 10.5 },
    }

    // ---------- 面板组件 ----------
    function SkillObsPanel() {
      const [data, setData] = react.useState(null)
      const [err, setErr] = react.useState(null)

      react.useEffect(() => {
        let alive = true
        async function tick() {
          try {
            const r = await fetch(API + '/stats', { cache: 'no-store' })
            const j = await r.json()
            if (alive) { setData(j); setErr(null) }
          } catch (e) {
            if (alive) setErr(String(e))
          }
        }
        tick()
        const id = setInterval(tick, 10000)
        return () => { alive = false; clearInterval(id) }
      }, [])

      if (err) return h('div', { style: S.wrap }, h('div', { style: S.err }, '⚠️ 读取失败：' + err))
      if (!data) return h('div', { style: S.wrap }, h('div', { style: S.empty }, '加载中…'))

      const t = data.totals || {}
      const calls = t.calls || 0
      const ok = t.ok || 0
      const fail = t.fail || 0
      const rate = calls ? ((100 * ok) / calls).toFixed(1) : '0.0'

      const cards = [
        ['今日调用', t.today || 0, '次', C.accent],
        ['7 天调用', calls, '次', C.accent],
        ['成功', ok, '次', C.ok],
        ['失败', fail, '次', fail ? C.bad : C.ok],
        ['成功率', rate + '%', calls ? ok + '/' + calls : '—', rate >= 90 ? C.ok : rate >= 70 ? C.warn : C.bad],
        ['自动/点名', (t.auto || 0) + '/' + (t.slash || 0), 'vs /名字', C.accent],
      ]

      const skills = data.perSkill || []
      const max = Math.max(1, ...skills.map((x) => x.calls || 0))
      const fails = data.failures || []

      return h('div', { style: S.wrap },
        // 六卡片
        h('div', { style: S.cards }, cards.map(([k, v, s, color], i) =>
          h('div', { key: i, style: S.card },
            h('div', { style: S.k }, k),
            h('div', { style: { ...S.v, color } }, String(v)),
            h('div', { style: S.sub }, s)))),

        // 📈 近 N 天趋势
        h('div', { style: S.h2 },
          '📈 近 ' + (data.days || 7) + ' 天趋势（活跃 ' + (data.activeDays || 0) + ' 天）'),
        (() => {
          const dd = data.daily || []
          if (!dd.length) return h('div', { style: S.empty }, '还没有按天数据')
          const dmax = Math.max(1, data.dailyMax || 1)
          return h('div', null,
            h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: 3, height: 74, padding: '2px 0 0' } },
              dd.map((x, i) => h('div', {
                key: i,
                title: x.date + '：' + x.calls + ' 次（成功 ' + x.ok + ' / 失败 ' + x.fail + '）',
                style: { flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%' },
              },
                h('div', { style: { fontSize: 9, color: x.calls ? C.txt : C.dim, lineHeight: 1 } }, x.calls ? x.calls : ''),
                h('div', {
                  style: {
                    width: '100%', marginTop: 1, borderRadius: 2,
                    height: Math.max(x.calls ? 3 : 0, Math.round(56 * x.calls / dmax)) + 'px',
                    background: x.fail ? C.bad : (x.calls ? C.accent : 'transparent'),
                  },
                })))),
            h('div', { style: { display: 'flex', gap: 3, marginTop: 2 } },
              dd.map((x, i) => h('div', {
                key: i, style: { flex: 1, textAlign: 'center', fontSize: 8.5, color: C.dim },
              }, x.date.slice(5)))))
        })(),

        // 🩺 技能健康度（与 pack.json / skill_lint 口径一致）
        h('div', { style: S.h2 }, '🩺 技能健康度（规范 v2）'),
        (() => {
          const hs = data.healthSummary || {}
          const bad = (hs.B || 0) + (hs.C || 0) + (hs.F || 0)
          const cells = [
            ['A 级', hs.A || 0, 'user ' + (hs.userTotal || 0) + ' + 内置 ' + (hs.bundled || 0) + ' = ' + ((hs.userTotal || 0) + (hs.bundled || 0)) + ' 全量', C.ok],
            ['B / C / F', (hs.B || 0) + ' / ' + (hs.C || 0) + ' / ' + (hs.F || 0), bad ? '需修 ' + bad + ' 个' : 'user 全部达标', bad ? C.bad : C.ok],
            ['已签名', hs.signed || 0, '自制技能 / 共 ' + (hs.userTotal || 0) + ' user', C.accent],
            ['已盖章', hs.sealed || 0, '/ ' + ((hs.userTotal || 0) + (hs.bundled || 0)) + ' 全量（含内置）', C.accent],
          ]
          // 内置技能不参与「技能规范 v2」，单独列出，避免「为什么只有 46」的困惑
          const bundledList = (data.health || []).filter((x) => x.grade === '-').map((x) => x.skill)
          const ill = (data.health || []).filter((x) => x.grade !== 'A' && x.grade !== '-')
          const fatIdle = (data.health || []).filter((x) => x.used === 0).sort((a, b) => (b.lines || 0) - (a.lines || 0)).slice(0, 5)
          return h('div', null,
            h('div', { style: { ...S.cards, gridTemplateColumns: 'repeat(4, 1fr)' } },
              cells.map(([k, v, s, color], i) =>
                h('div', { key: i, style: S.card },
                  h('div', { style: S.k }, k),
                  h('div', { style: { ...S.v, color } }, String(v)),
                  h('div', { style: S.sub }, s)))),
            ill.length
              ? h('table', { style: S.table },
                  h('tbody', null, ill.slice(0, 12).map((x, i) =>
                    h('tr', { key: i },
                      h('td', { style: { ...S.td, width: 26 } },
                        h('span', { style: { ...S.tagOld, color: x.grade === 'F' ? C.bad : C.warn, borderColor: x.grade === 'F' ? '#5c1a1a' : '#5c4415', fontWeight: 600 } }, x.grade)),
                      h('td', { style: { ...S.td, ...S.mono } }, x.skill),
                      h('td', { style: { ...S.td, ...S.meta } }, (x.lines || 0) + ' 行 · desc ' + (x.descLen || 0)),
                      h('td', { style: { ...S.td, ...S.err, fontSize: 10.5 } },
                        (x.missing && x.missing.length) ? '缺 ' + x.missing.slice(0, 3).join('/') : (x.lines > 300 ? '超 300 行' : 'desc 超 200'))))))
              : h('div', { style: { ...S.empty, marginTop: 6 } }, '✅ 所有 user 技能均 A 级'),
            bundledList.length
              ? h('div', { style: { ...S.meta, marginTop: 5 } },
                  'ℹ️ 另有 ' + bundledList.length + ' 个内置技能不参与「技能规范 v2」评估：' + bundledList.join('、') +
                  '（所以 A 级只统计 ' + (hs.userTotal || 0) + ' 个 user 技能，合计 ' +
                  ((hs.userTotal || 0) + (hs.bundled || 0)) + ' 个）')
              : null,
            fatIdle.length
              ? h('div', { style: { ...S.meta, marginTop: 6 } },
                  '💡 最长的闲置技能（体量大又没人用，可考虑瘦身/归档）：' +
                  fatIdle.map((x) => x.skill + '(' + (x.lines || 0) + '行)').join(' · '))
              : null)
        })(),

        // 技能热力表
        h('div', { style: S.h2 }, '技能热力表'),
        skills.length
          ? h('table', { style: S.table },
              h('thead', null, h('tr', null,
                h('th', { style: S.th }, '技能'),
                h('th', { style: S.th }, '量'),
                h('th', { style: { ...S.th, ...S.num } }, '调用'),
                h('th', { style: { ...S.th, ...S.num } }, '成功'),
                h('th', { style: { ...S.th, ...S.num } }, '失败'),
                h('th', { style: S.th }, '最近'))),
              h('tbody', null, skills.map((x, i) => {
                const isOld = !String(x.skill).startsWith('cm-') && !String(x.skill).startsWith('office')
                return h('tr', { key: i },
                  h('td', { style: S.td },
                    h('span', { style: S.mono }, x.skill),
                    isOld ? h('span', { style: S.tagOld }, '旧名') : null),
                  h('td', { style: S.td },
                    h('div', { style: S.bar },
                      h('i', { style: { display: 'block', height: '100%', width: Math.round((100 * (x.calls || 0)) / max) + '%', background: x.fail ? C.bad : C.accent } }))),
                  h('td', { style: { ...S.td, ...S.num } }, x.calls || 0),
                  h('td', { style: { ...S.td, ...S.num, color: C.ok } }, x.ok || 0),
                  h('td', { style: { ...S.td, ...S.num, color: x.fail ? C.bad : undefined } }, x.fail || 0),
                  h('td', { style: { ...S.td, ...S.meta } }, fmtTime(x.lastTs)))
              })))
          : h('div', { style: S.empty }, '还没有技能调用记录'),

        // ⚠️ 失败归因（带「该修什么 / 怎么修」）
        h('div', { style: S.h2 }, '⚠️ 失败归因与修复建议'),
        (data.diagnoses || []).length
          ? h('div', null, data.diagnoses.map((d, i) =>
              h('div', { key: i, style: { ...S.card, marginBottom: 6 } },
                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' } },
                  h('div', null,
                    h('span', { style: { ...S.mono, fontWeight: 600 } }, d.skill),
                    h('span', { style: { ...S.tagOld, marginLeft: 6, color: C.bad, borderColor: '#5c1a1a' } }, d.label),
                    h('span', { style: { ...S.meta, marginLeft: 6 } }, '×' + d.count)),
                  h('span', { style: S.meta }, fmtTime(d.lastTs))),
                h('div', { style: { ...S.meta, marginTop: 4 } }, '📌 该修什么：' + (d.what || '')),
                h('div', { style: { color: C.warn, fontSize: 11, marginTop: 2 } }, '🔧 怎么修：' + (d.how || '')),
                d.lastErr ? h('div', { style: { ...S.err, fontSize: 10.5, marginTop: 3 } }, '原始错误：' + d.lastErr) : null)))
          : h('div', { style: S.empty },
              (data.resolvedCount
                ? '✅ 全部已修复（' + data.resolvedCount + ' 条历史失败已解决：' +
                  (data.resolvedList || []).map((x) => x.skill).join('、') + '）'
                : '✅ 没有失败的技能调用')),

        // 🕳 从未调用
        h('div', { style: S.h2 },
          '🕳 从未调用 ' + (data.neverUsedCount || 0) + ' / ' + (data.knownCount || 0) + ' 个'),
        (data.neverUsed || []).length
          ? h('div', { style: { ...S.meta, marginBottom: 4 } },
              '长期没用的技能可考虑归档或删（用过 ' + (data.usedKnownCount || 0) + ' 个）')
          : null,
        (data.neverUsed || []).length
          ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4 } },
              data.neverUsed.map((n, i) =>
                h('span', { key: i, style: { ...S.mono, background: C.card, border: '1px solid ' + C.line, borderRadius: 4, padding: '1px 5px', fontSize: 10.5, color: C.dim } }, n)))
          : h('div', { style: S.empty }, '✅ 所有已知技能都被调用过'),

        // 旧名历史
        (data.legacyList || []).length
          ? h('div', { style: { ...S.meta, marginTop: 6 } },
              '旧名历史调用：' + data.legacyList.map((x) => x.skill + '(' + x.calls + ')').join(' · '))
          : null,

        // 时间线
        h('div', { style: S.h2 }, '最近调用'),
        (data.timeline || []).length
          ? h('table', { style: S.table },
              h('tbody', null, data.timeline.slice(0, 25).map((x, i) =>
                h('tr', { key: i },
                  h('td', { style: { ...S.td, ...S.meta } }, fmtTime(x.ts)),
                  h('td', { style: { ...S.td, ...S.mono } }, x.skill),
                  h('td', { style: { ...S.td, color: x.mode === 'slash' ? C.warn : C.accent } }, x.mode === 'slash' ? '点名' : '自动'),
                  h('td', { style: { ...S.td, color: x.ok === false ? C.bad : C.ok } }, x.ok === false ? '失败' : x.ok === true ? '成功' : '未知')))))
          : h('div', { style: S.empty }, '还没有调用记录'),

        // 底部信息
        h('div', { style: { ...S.meta, marginTop: 12 } },
          '采集于 ' + fmtTime(data.generatedAt) + ' · 范围 ' + (data.days || 7) + ' 天 · 会话 ' +
          (data.sessions || 0) + ' 个 · ' + (data.scannedFrames || 0) + ' 帧 · ' + (data.scannedMB || 0) + ' MB' +
          (data.collectorError ? ' · ⚠️ ' + data.collectorError : '')))
    }

    // ---------- 注册 ----------
    function tabSpec() {
      return {
        id: TAB_ID,
        kind: TAB_KIND,
        priority: 'extension',
        title: () => '技能观测',
        guide: [{
          id: 'skill-obs',
          order: 80,
          title: () => '技能观测',
          description: () => '技能调用统计：成功率、失败清单、时间线',
        }],
      }
    }

    function apply(ctx) {
      let installed = false

      function install() {
        if (installed) return
        const tabs = ctx.get('sidebarRightTabs')
        const slots = slotsServiceOf(ctx)
        if (!hasMethod(tabs, 'register') || slots === void 0) return
        installed = true

        const spec = tabSpec()
        const disposers = []

        try {
          disposers.push(tabs.register({
            id: spec.id,
            kind: spec.kind,
            priority: spec.priority,
            title: spec.title,
            guide: spec.guide,
          }))
        } catch (e) {
          console.error('[skill-observatory] 注册 tab 类型失败', e)
          return
        }

        // 正文
        try {
          disposers.push(slots.inject('sidebar.right.pane.tab', () => slots.register({
            name: 'sidebar.right.pane.tab',
            key: spec.id,
          }, SkillObsPanel)))
        } catch (e) {
          console.error('[skill-observatory] 注册 pane 失败', e)
        }

        // 标题
        try {
          disposers.push(slots.inject('sidebar.right.pane.tab.title', () => slots.register({
            name: 'sidebar.right.pane.tab.title',
            key: spec.id,
          }, () => '技能观测')))
        } catch (e) {
          console.error('[skill-observatory] 注册 title 失败', e)
        }

        ctx.effect(() => () => {
          for (const off of disposers.slice().reverse()) {
            try { off() } catch { /* ignore */ }
          }
        }, 'dsh-skill-observatory: sidebar tab')

        console.log('[skill-observatory] 已注册侧边栏页签「技能观测」')
      }

      ctx.effect(() => {
        const off = ctx.on('internal/service', () => { install() })
        install()
        return off
      }, 'dsh-skill-observatory: service watch')
    }

    exports.apply = apply
    exports.inject = []
    return module.exports
  },
})
