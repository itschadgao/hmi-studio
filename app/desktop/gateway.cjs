const http = require('node:http')
const { createLoopHost } = require('./closed-loop-host.cjs')
const { createLinkScopeSessions } = require('./linkscope-sessions.cjs')
const { createVariableShareHost } = require('./variable-share-host.cjs')
const { createLineHost } = require('./line-host.cjs')
const { createAgentTools } = require('./agent-tools.cjs')

const SHARE_PATH = '/api/plc/variable-share'
const VARIABLES_PATH = /^\/api\/plc\/(?:project-variables|agent-data\/variables)\/?$/

const AGENT_WORK = /^\/api\/plc\/agent-work\/(export|run)$/

function agentOperation(method, path) {
  if (method === 'GET') return path === '/api/agent/history' ||
    /^\/api\/plc\/agent-data\/(?:schema|variables|variable-targets|devices|device-sources|line|line-reports|line-stations)$/.test(path) ||
    /^\/api\/plc\/agent-scene\/(?:models|schema|assemblies\/[a-f0-9]{12})$/.test(path) ||
    /^\/api\/workbench-context\/navigation\/[a-f0-9]{32}$/.test(path)
  return method === 'POST' && (
    /^\/api\/agent\/projects\/[a-f0-9]{32}\/commit$/.test(path) ||
    /^\/api\/plc\/agent-data\/(?:variables|devices|line)$/.test(path) ||
    AGENT_WORK.test(path) ||
    /^\/api\/plc\/agent-scene\/(?:assemblies(?:\/[a-f0-9]{12})?|vsims)$/.test(path) ||
    path === '/api/workbench-context/navigation' || path === '/api/workbench-context/linkage')
}

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(data))
}

async function readToken(request) {
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > 128 * 1024) throw new Error('授权文件过大')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')).token ?? ''
}

function createGateway({ port, instance, proxyToken, rendererToken, license, management, updates, allowTauriIpc = false, linkScopeOptions, variableShareOptions, lineOptions }) {
  const origin = 'http://127.0.0.1:' + port
  const hosts = new Set(['127.0.0.1:' + port, 'localhost:' + port])
  const origins = new Set([origin, 'http://localhost:' + port])
  // Embedded GLB textures are decoded from object URLs by the 3D viewer.
  const connectSource = allowTauriIpc ? "'self' blob: http://ipc.localhost" : "'self' blob:"
  const linkScope = createLinkScopeSessions(linkScopeOptions)
  let backendPort
  const pendingVariableEdits = new Map()
  const loop = createLoopHost({ port: () => backendPort, proxyToken, license, canStart: () => !variableShare.active() && !line.active() })
  const variableShare = createVariableShareHost({ ...variableShareOptions, port: () => backendPort, proxyToken, license,
    onWrites: (wid,values)=>line.onWrites(wid,values), onReady:wid=>line.onReady(wid),
    canStart: workspaceId => !loop.active() && !pendingVariableEdits.has(workspaceId) })
  const agentTools = createAgentTools({ port: () => backendPort, proxyToken,
    canRun: workspaceId => !line.locked(workspaceId) && !loop.locked(workspaceId) })
  const line = createLineHost({ ...lineOptions, port: () => backendPort, proxyToken, license, share:variableShare,
    canStart: workspaceId => !loop.active() && !pendingVariableEdits.has(workspaceId) })

  function beginVariableEdit(workspaceId) {
    pendingVariableEdits.set(workspaceId, (pendingVariableEdits.get(workspaceId) || 0) + 1)
    let settled = false
    return () => {
      if (settled) return
      settled = true
      const remaining = pendingVariableEdits.get(workspaceId) - 1
      if (remaining) pendingVariableEdits.set(workspaceId, remaining)
      else pendingVariableEdits.delete(workspaceId)
    }
  }

  const server = http.createServer(async (request, response) => {
    if (!hosts.has(request.headers.host)
        || request.headers.origin && !origins.has(request.headers.origin)
        || request.headers['sec-fetch-site'] === 'cross-site') {
      return json(response, 403, { detail: '仅接受本机 HMI Studio 请求' })
    }
    let url
    try { url = new URL(request.url, origin) } catch { return json(response, 400, { detail: '无效的本机请求' }) }
    if (url.origin !== origin) return json(response, 403, { detail: '无效的本机地址' })
    const fromRenderer = url.pathname.startsWith('/api/hmi/')
    const path = fromRenderer ? '/api/' + url.pathname.slice('/api/hmi/'.length) : url.pathname
    let decodedPath
    try { decodedPath = decodeURIComponent(path) } catch { return json(response, 400, { detail: '无效的本机地址' }) }
    const renderer = request.headers['x-hmistudio-renderer'] === rendererToken
    if (fromRenderer && !renderer) return json(response, 403, { detail: '请在 HMI Studio 窗口操作' })
    const expectedInstance = request.headers['x-hmistudio-instance']
    if (expectedInstance && expectedInstance !== instance) {
      return json(response, 409, { detail: 'APP 实例已变更，请重新读取工程后再提交' })
    }

    const agent = agentOperation(request.method, path)
    const navigation = path.startsWith('/api/workbench-context/navigation')
    const linkage = path.startsWith('/api/workbench-context/linkage')
    // Granting access and carrying out commands belong to the window. An agent may only submit.
    const linkageWindow = linkage && renderer && fromRenderer && rendererToken && !url.search && (
      request.method === 'POST' && /^\/api\/workbench-context\/linkage\/(?:claim|[a-f0-9]{32}\/complete)$/.test(path) ||
      ['GET', 'PUT'].includes(request.method) && path === '/api/workbench-context/linkage/access')
    if (agent) {
      if (renderer || fromRenderer || !instance || expectedInstance !== instance ||
          'origin' in request.headers || 'sec-fetch-site' in request.headers || 'sec-fetch-mode' in request.headers) {
        return json(response, 403, { detail: '请从本机 Agent 核对当前实例后操作。' })
      }
      if (navigation || linkage ? url.search : url.searchParams.getAll('workspaceId').length !== 1 ||
          !/^(local|[a-f0-9]{32})$/.test(url.searchParams.get('workspaceId'))) {
        return json(response, 400, { detail: '项目标识缺失、重复或格式错误。' })
      }
      if (navigation && request.method === 'POST' && (line.active() || loop.active() || variableShare.active())) {
        return json(response, 409, { detail: '请先停止仿真联调和变量共享。' })
      }
    } else if (/^\/api\/(?:agent(?:\/|$)|plc\/agent-|workbench-context\/(?:navigation|linkage))/.test(decodedPath) && !linkageWindow &&
               !(navigation && renderer && fromRenderer && rendererToken && !url.search && request.method === 'POST' &&
                 /^\/api\/workbench-context\/navigation\/(?:claim|[a-f0-9]{32}\/complete)$/.test(path))) {
      return json(response, 403, { detail: '无效的工作台自动化请求。' })
    }

    if (decodedPath.startsWith('/api/plc/line/runtime/')) {
      if (!fromRenderer || !renderer || !rendererToken) return json(response,403,{detail:'只能从桌面工作台运行仿真。'})
      const wid=url.searchParams.get('workspaceId')
      if(url.searchParams.size!==1 || !wid || !/^(local|[a-f0-9]{32})$/.test(wid))return json(response,400,{detail:'请指定唯一项目。'})
      return line.serve(decodedPath.slice('/api/plc/line/runtime/'.length),wid,request,response,json)
    }
    if (decodedPath === SHARE_PATH || decodedPath.startsWith(SHARE_PATH + '/')) {
      if (!fromRenderer || !renderer || !rendererToken) return json(response, 403, { detail: '变量共享只在桌面窗口开放' })
      const workspaceId = url.searchParams.get('workspaceId')
      if (url.searchParams.size !== 1 || !(workspaceId === 'local' || workspaceId?.length === 32 && /^[a-f0-9]{32}$/.test(workspaceId))) {
        return json(response, 400, { detail: '请指定唯一有效项目' })
      }
      return variableShare.serve(decodedPath.slice(SHARE_PATH.length + 1), workspaceId, request, response, json)
    }
    if (path.startsWith('/api/plc/closed-loop/runtime/')) {
      if (!fromRenderer || !renderer || !rendererToken) return json(response, 403, { detail: '仿真联调只在桌面窗口开放' })
      const wid=url.searchParams.get('workspaceId')
      if (url.searchParams.size!==1 || !wid || !/^(local|[a-f0-9]{32})$/.test(wid)) return json(response, 400, {detail:'请指定唯一项目'})
      return loop.serve(path.slice('/api/plc/closed-loop/runtime/'.length),wid,request,response,json)
    }
    // Changes to the active configuration must not race the simulation worker.
    if (path.startsWith('/api/plc/') && url.searchParams.getAll('workspaceId').length>1) return json(response,400,{detail:'只能指定一个项目'})
    const workspaceId = url.searchParams.get('workspaceId') || 'local'
    const editingVariables = !['GET', 'HEAD', 'OPTIONS'].includes(request.method) && VARIABLES_PATH.test(decodedPath)
    const editingLine = !['GET','HEAD','OPTIONS'].includes(request.method) &&
      /^\/api\/plc\/(?:line(?:\/order)?\/?$|agent-data\/line$|agent-scene\/(?:vsims$|assemblies(?:\/|$))|vsims(?:\/|$)|sequences(?:\/|$))/.test(decodedPath)
    if ((editingLine || editingVariables) && line.locked(workspaceId)) {
      return json(response,409,{detail:'请先停止仿真，再修改变量定义、设备或步序。'})
    }
    if (editingVariables && variableShare.locked(workspaceId)) {
      return json(response, 409, { detail: '请先停止 LinkScope 变量共享，再修改项目变量。' })
    }
    if (request.method!=='GET' && loop.locked(workspaceId) &&
        /^\/api\/plc\/(?:project-variables\/?$|agent-data\/(?:variables|line)$|agent-scene\/(?:vsims$|assemblies(?:\/|$))|closed-loop\/?$|vsims(?:\/|$)|sequences(?:\/|$))/.test(decodedPath)) {
      return json(response,409,{detail:'请先结束闭环联调，再修改项目变量、仿真或步序。'})
    }
    // This namespace belongs exclusively to the renderer and the fixed read-only local pipe.
    if (path === '/api/plc/linkscope/pipe' || path.startsWith('/api/plc/linkscope/pipe/')) {
      if (!fromRenderer || !renderer || !rendererToken) return json(response, 403, { detail: '请在 HMI Studio 窗口操作' })
      const operation = /^\/api\/plc\/linkscope\/pipe\/(connect|read|close)$/.exec(path)
      if (!operation) return json(response, 404, { detail: 'LinkScope 操作不存在' })
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST')
        return json(response, 405, { detail: 'LinkScope 操作仅接受 POST' })
      }
      const workspaces = url.searchParams.getAll('workspaceId')
      if (workspaces.length !== 1 || url.searchParams.size !== 1 || !/^(?:local|[a-f0-9]{32})$/.test(workspaces[0])) {
        return json(response, 400, { detail: '请明确指定一个有效的项目编号' })
      }
      return linkScope.serve(operation[1], workspaces[0], request, response, json, license)
    }

    if (decodedPath === '/api/updates' || decodedPath.startsWith('/api/updates/')) {
      if (!fromRenderer || !renderer || !rendererToken || !updates) {
        return json(response, 403, { detail: '请在桌面窗口管理软件更新。' })
      }
      if (path !== '/api/updates' || url.search) return json(response, 400, { detail: '无效的更新请求。' })
      return updates.serve(request, response, json)
    }

    if (decodedPath.startsWith('/api/project-tree/support') && !(fromRenderer && renderer && rendererToken)) {
      return json(response, 403, { detail: '请在画面工坊窗口管理技术支持项目' })
    }
    if (path.startsWith('/api/management/')) {
      if (!fromRenderer || !renderer || !management) return json(response, 403, { detail: '请在桌面窗口使用项目管理' })
      return management.serve(path.slice('/api/management/'.length), request, response, json)
    }

    // Agents may see what the licence allows (so they know which writes will be refused), never who holds it.
    if (path === '/api/license/summary' && request.method === 'GET') {
      try {
        const status = license.getStatus()
        return json(response, 200, {
          state: status.state, valid: status.valid, edition: status.edition, products: status.products,
          platforms: status.platforms, expiresAt: status.expiresAt ?? null, daysRemaining: status.daysRemaining ?? null,
          message: status.message,
        })
      } catch (error) {
        return json(response, 500, { detail: error.message })
      }
    }
    if (path.startsWith('/api/license/')) {
      if (!renderer) return json(response, 403, { detail: '请在 HMI Studio 窗口管理授权' })
      try {
        if (path.endsWith('/status') && request.method === 'GET') return json(response, 200, license.getStatus())
        if (path.endsWith('/activate') && request.method === 'POST') return json(response, 200, license.activate(await readToken(request)))
        if (path.endsWith('/deactivate') && request.method === 'POST') return json(response, 200, license.deactivate())
        return json(response, 404, { detail: '授权入口不存在' })
      } catch (error) {
        if (!response.destroyed) return json(response, 422, { detail: error.message })
        return
      }
    }

    // Raw project writes and applying drafts are renderer-only. Versioned agent commits use a separate route.
    if (request.method === 'PUT' && /^\/api\/projects\/[^/]+(?:\/ai-edit\/direct)?$/.test(path) && !renderer) {
      return json(response, 409, { detail: '独立 APP 请使用 hmi_propose_project，草案由工程师在工作台应用' })
    }
    if (!renderer && !['GET', 'HEAD'].includes(request.method)) {
      if (path === '/api/plc/vsims' && url.searchParams.has('sample')) {
        return json(response, 403, { detail: '请在 HMI Studio 窗口创建带场景的仿真示例' })
      }
      // External requests to open a project or a project index only queue a prompt. Only the renderer can accept it.
      const pmPrompt = request.method === 'POST' && ['/api/pm/open', '/api/project-tree/open'].includes(path) && !url.search &&
        !request.headers.origin && !request.headers['sec-fetch-site'] && expectedInstance === instance
      const mcpWrite = agent || pmPrompt || request.method === 'POST' && /^\/api\/(?:projects(?:\/[^/]+\/exports)?|validate)$/.test(path)
        || request.method === 'PUT' && /^\/api\/projects\/[^/]+\/ai-edit\/draft$/.test(path)
        || request.method === 'POST' && /^\/api\/plc\/projects\/[a-f0-9]{12}\/(?:workfiles\/[^/]+\/(?:names|terms|exports|rename)|frameworks|plan|devices|sources|workfiles)$/.test(path)
        // Creating and editing PLC projects, user templates, cam profiles, timing charts, step sequences, servo sizings, PID loops, motion plans and library imports; deleting stays in the window.
        // Importing an MCGS or Weintek project from a local file creates a new HMI project; the original file is only read.
        || request.method === 'POST' && /^\/api\/desktop\/(?:import-(?:mcgs|weintek)|read-mcgs-variables)$/.test(path)
        || request.method === 'POST' && /^\/api\/plc\/(?:projects(?:\/[a-f0-9]{12})?|templates(?:\/u[0-9a-f]{10})?|cams(?:\/check|\/[0-9a-f]{12})?|timings(?:\/check|\/[0-9a-f]{12})?|sequences(?:\/check|\/[0-9a-f]{12})?|vsims(?:\/check|\/[0-9a-f]{12}(?:\/merge)?)?|sizings(?:\/check|\/[0-9a-f]{12})?|pid-loops(?:\/check|\/[0-9a-f]{12})?|motions(?:\/check|\/[0-9a-f]{12})?|implementation-plans(?:\/check|\/[0-9a-f]{12})?|library\/exports|library\/imports(?:\/[A-Za-z0-9_-]{1,64}\/commit)?|library\/blocks\/[A-Za-z_][A-Za-z0-9_]{0,127}\/meta)$/.test(path)
      if (!mcpWrite) return json(response, 403, { detail: '请在 HMI Studio 窗口操作' })
      if (!expectedInstance) return json(response, 409, { detail: '请先校验运行中的 APP 实例' })
    }

    try {
      if (request.method === 'POST' && (path === '/api/projects' || agent && path.startsWith('/api/agent/projects/'))) license.assertFeature('create')
      if (!renderer && request.method === 'POST' && /^\/api\/desktop\/import-(?:mcgs|weintek)$/.test(path)) license.assertFeature('create')
      if (request.method === 'POST' && /^\/api\/projects\/[^/]+\/exports$/.test(path)) license.assertFeature('export')
      // Reading and revealing point tables stays open so an expired licence never hides customer data.
      if (['POST', 'DELETE'].includes(request.method) && path.startsWith('/api/plc/') && !path.endsWith('/reveal')) license.assertFeature('plc')
    } catch (error) {
      return json(response, 403, { detail: error.message })
    }
    if (!backendPort) return json(response, 503, { detail: '组态内核正在启动' })
    if (agent && AGENT_WORK.test(path)) return agentTools.serve(AGENT_WORK.exec(path)[1], workspaceId, request, response, json)

    // Preserve bodies and chunked SSE, and ignore user-supplied private proxy credentials.
    const finishVariableEdit = editingVariables || editingLine ? beginVariableEdit(workspaceId) : null
    let upstreamReply
    const upstream = http.request({
      hostname: '127.0.0.1',
      port: backendPort,
      path: path + url.search,
      method: request.method,
      headers: { ...request.headers, host: '127.0.0.1:' + backendPort, 'x-hmistudio-proxy': proxyToken,
        'x-hmistudio-window': renderer ? '1' : '0', 'x-hmistudio-mcp': agent ? '1' : '0' },
    }, reply => {
      if (finishVariableEdit) {
        upstreamReply = reply
        reply.once('end', finishVariableEdit)
        reply.once('close', finishVariableEdit)
      }
      if (response.destroyed) return reply.resume()
      // Only the two local simulation workers instantiate the bundled physics WASM.
      const wasm = /^\/assets\/(?:runner|rigidTrial)\.worker-[\w-]+\.js$/.test(path) ? " 'wasm-unsafe-eval'" : ""
      const supportPage = path === '/support/index.html'
      const wiringPage = path === '/wiring/index.html'
      // Only the reviewed offline viewer script may run inline, and only in its own sandboxed page.
      const viewer = wiringPage ? " 'sha256-PKb2bxvpmvL8w9cU06IWaCSBkuBAyJVXcLlH+ExmTfs='" : ''
      const ancestors = supportPage || wiringPage ? "'self'" : "'none'"
      response.writeHead(reply.statusCode, {
        ...reply.headers,
        // The HTML selects the current hashed assets. Keep asset and API caching unchanged.
        ...(path === '/' || path === '/index.html' || supportPage || wiringPage ? { 'cache-control': 'no-store' } : {}),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; script-src 'self'" + wasm + viewer + "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src " + connectSource + "; frame-ancestors " + ancestors + "; base-uri 'none'; form-action 'self'",
      })
      reply.on('error', error => response.destroy(error))
      reply.pipe(response)
    })
    upstream.on('error', () => {
      finishVariableEdit?.()
      if (response.destroyed) return
      if (!response.headersSent) json(response, 502, { detail: '组态内核连接已中断' })
      else response.destroy()
    })
    response.once('close', () => {
      // A submitted definition may still commit after its window closes. Keep the lock until the kernel answers.
      if (finishVariableEdit && request.complete) upstreamReply?.resume()
      else upstream.destroy()
    })
    request.pipe(upstream)
  })

  return {
    origin,
    setBackendPort(value) { backendPort = value },
    updateBlocked: () => loop.active() || line.active() || variableShare.active() || linkScope.active() || pendingVariableEdits.size > 0,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve() })
    }),
    close: () => {
      loop.close()
    line.close()
      linkScope.close()
      variableShare.close()
      server.close()
      server.closeAllConnections()
    },
  }
}

module.exports = { createGateway }
