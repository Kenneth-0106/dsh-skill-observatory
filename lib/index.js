/**
 * dsh-skill-observatory — host half.
 *
 * 职责：把「技能调用观测」的数据以只读 HTTP API 暴露给 Web 客户端。
 *
 * 数据来源（复用既有采集器，口径与独立面板 8791 完全一致）：
 *   <插件内置采集器>\94-tools\skill_usage_collect.js
 *     → 扫 ~/.dsh/sessions/**\/session.v4.jsonl.zstd（多帧 zstd，按魔数切帧解压）
 *     → 写 <插件内置采集器>\94-tools\.state\skill_usage.json
 *
 * 端点（仅限本机回环访问）：
 *   GET /api/skill-observatory/stats?days=7&force=1  → 采集结果 JSON
 *   GET /api/skill-observatory/refresh              → 强制重采，返回 {ok,msg}
 *   GET /api/skill-observatory/health               → {ok, collector, json, node}
 *
 * 设计要点：
 * 1. **不重写采集逻辑**（单一事实源）：只 spawn 既有 collector，避免两套口径漂移。
 * 2. **缓存 120 秒**：JSON 过期才重跑采集，避免每次前端轮询都扫 40 MB transcript。
 * 3. **采集失败不抛错**：返回上一次的 JSON + 错误提示，面板仍可显示。
 * 4. **仅本机**：所有路由先校验回环地址，与其它插件一致。
 */
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-skill-observatory'

export const inject = ['webServer']

const __dirname = dirname(fileURLToPath(import.meta.url))

/** 采集器与产物位置（可移植：默认用插件内置采集器，可用环境变量覆盖）
 *
 *  DSH_SKILL_OBSERVATORY_COLLECTOR  自定义采集器脚本路径
 *  DSH_SKILL_OBSERVATORY_STATE      自定义统计 JSON 输出路径
 *  DSH_SKILL_OBSERVATORY_ROOT       自定义数据根目录（默认 ~/.dsh/skill-observatory）
 */
const DATA_ROOT = process.env.DSH_SKILL_OBSERVATORY_ROOT
  || join(homedir(), '.dsh', 'skill-observatory')
const COLLECTOR = process.env.DSH_SKILL_OBSERVATORY_COLLECTOR
  || join(__dirname, '..', 'collector', 'collect.cjs')
const STATE_JSON = process.env.DSH_SKILL_OBSERVATORY_STATE
  || join(DATA_ROOT, 'skill_usage.json')
const API = '/api/skill-observatory'
const REFRESH_AFTER_MS = 120000

/** 捆绑 Node（DSH 运行时自带） */
const NODE_CANDIDATES = [
  join(homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'node', 'bin', 'node.exe'),
  'C:\\Program Files\\nodejs\\node.exe',
]

function findNode() {
  for (const p of NODE_CANDIDATES) {
    try { if (existsSync(p)) return p } catch { /* next */ }
  }
  return null
}

function isLoopback(req) {
  const a = req.socket && req.socket.remoteAddress
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'
}

function send(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

/** 缓存状态 */
let lastRunAt = 0
let lastError = null
let running = null

/** 跑一次采集（串行：同一时刻只允许一个） */
function collect(days = 7) {
  if (running) return running
  const node = findNode()
  if (!node) {
    lastError = '找不到 node.exe'
    return Promise.resolve(false)
  }
  if (!existsSync(COLLECTOR)) {
    lastError = '采集器不存在: ' + COLLECTOR
    return Promise.resolve(false)
  }
  running = new Promise((resolve) => {
    let out = ''
    let err = ''
    let child
    try {
      child = spawn(node, [COLLECTOR, '--days', String(days), '--out', STATE_JSON], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (e) {
      lastError = String(e)
      running = null
      return resolve(false)
    }
    child.stdout.on('data', (d) => { out += d.toString('utf8') })
    child.stderr.on('data', (d) => { err += d.toString('utf8') })
    child.on('error', (e) => {
      lastError = String(e)
      running = null
      resolve(false)
    })
    child.on('close', (code) => {
      running = null
      lastRunAt = Date.now()
      if (code !== 0) {
        lastError = '采集退出码 ' + code + (err ? ' | ' + err.slice(-400) : '')
        return resolve(false)
      }
      lastError = null
      console.log('[skill-observatory] 采集完成\n' + out.split('\n').slice(0, 4).join('\n'))
      resolve(true)
    })
  })
  return running
}

/** 读 JSON；过期先采集 */
async function loadStats(days, force) {
  const stale = !existsSync(STATE_JSON) ||
    (Date.now() - statSync(STATE_JSON).mtimeMs) > REFRESH_AFTER_MS
  if (force || stale) await collect(days)
  if (!existsSync(STATE_JSON)) {
    return {
      error: lastError || '还没有数据（采集器未成功运行）',
      totals: {}, perSkill: [], failures: [], notInvoked: [], timeline: [],
    }
  }
  try {
    const j = JSON.parse(readFileSync(STATE_JSON, 'utf8'))
    if (lastError) j.collectorError = lastError
    return j
  } catch (e) {
    return {
      error: 'JSON 解析失败: ' + e,
      totals: {}, perSkill: [], failures: [], notInvoked: [], timeline: [],
    }
  }
}

export function apply(ctx) {
  const disposers = []
  const webServer = ctx.get('webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    console.warn('[skill-observatory] webServer 不可用，API 未注册')
    return
  }

  const guard = (fn) => async (req, res) => {
    if (!isLoopback(req)) return send(res, 403, { ok: false, error: '这些端点只允许从本机访问' })
    try {
      return await fn(req, res)
    } catch (e) {
      return send(res, 500, { ok: false, error: String(e) })
    }
  }

  const routes = [
    {
      path: API + '/stats',
      handler: guard(async (req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1')
        const days = Math.max(1, Math.min(90, Number(u.searchParams.get('days') || 7) || 7))
        const force = u.searchParams.get('force') === '1'
        send(res, 200, await loadStats(days, force))
      }),
    },
    {
      path: API + '/refresh',
      handler: guard(async (req, res) => {
        const ok = await collect(7)
        send(res, 200, { ok, error: ok ? null : lastError, at: lastRunAt })
      }),
    },
    {
      path: API + '/health',
      handler: guard(async (req, res) => {
        const node = findNode()
        send(res, 200, {
          ok: !!(node && existsSync(COLLECTOR)),
          collector: COLLECTOR,
          json: STATE_JSON,
          node,
          collectorExists: existsSync(COLLECTOR),
          jsonExists: existsSync(STATE_JSON),
          jsonMtime: existsSync(STATE_JSON) ? statSync(STATE_JSON).mtime.toISOString() : null,
          lastRunAt: lastRunAt || null,
          lastError,
          skillRoot: SKILL_ROOT,
        })
      }),
    },
  ]

  for (const r of routes) {
    try {
      disposers.push(webServer.register({ kind: 'exact', path: r.path, handler: r.handler }))
    } catch (e) {
      console.error('[skill-observatory] 注册失败 ' + r.path, e)
    }
  }

  // 挂载即预热一次（不阻塞启动）
  setTimeout(() => { collect(7).catch(() => {}) }, 3000)

  console.log('[skill-observatory] 已注册 ' + disposers.length + ' 个 API：' + API + '/* （仅限本机）')
  ctx.effect(() => () => {
    for (const off of disposers) { try { off() } catch { /* ignore */ } }
  }, name + ': routes')
}
