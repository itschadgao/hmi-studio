(() => {
  if (window.top !== window || location.origin !== HMI_PREVIEW_ORIGIN) return
  const api = () => window.__TAURI__.core.invoke
  let nextFileId = 0
  const files = new Map()
  window.chrome.webview.addEventListener('message', ({ data }) => {
    if (data?.hmi_bridge !== 'file-path') return
    files.get(data.id)?.(data.path)
  })
  Object.defineProperty(window, 'hmiDesktop', {
    value: Object.freeze({
      pickWorkspace: () => api()('pick_workspace'),
      supportCall: (projectId, command, args = {}) => api()('support_call', { projectId, command, args }),
      getMcpConfig: () => api()('get_mcp_config'),
      pathFor: file => new Promise((resolve, reject) => {
        const id = ++nextFileId
        const finish = callback => value => {
          clearTimeout(timer)
          files.delete(id)
          callback(value)
        }
        const fail = finish(reject)
        const timer = setTimeout(() => fail(new Error('未能读取本机文件路径')), 5000)
        files.set(id, finish(resolve))
        try {
          // Wry's earlier WebMessageReceived listener accepts strings on Windows.
          window.chrome.webview.postMessageWithAdditionalObjects(JSON.stringify({ hmi_bridge: 'file-path', id }), [file])
        } catch (reason) { fail(reason) }
      }),
      onPrepareClose: listener => {
        window.addEventListener('hmi-prepare-close', listener)
        return () => window.removeEventListener('hmi-prepare-close', listener)
      },
      finishClose: ready => void api()('finish_close', { ready }),
      savePdf: name => api()('save_pdf', { name }),
      windowControl: action => api()('window_control', { action }),
    }),
  })
})()
