import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

const { pairLinkScope, pipeNames } = createRequire(import.meta.url)('../linkscope-control.cjs') as {
  pairLinkScope(code: string, options?: object): Promise<void>
  pipeNames(sid: string, env: Record<string, string>, home?: string): string[]
}
const code = 'LS4-' + 'a'.repeat(32)
const servers: Server[] = []
afterEach(() => { servers.splice(0).forEach(server => server.close()) })

async function linkScope(reply: unknown, split = false) {
  const path = '\\\\.\\pipe\\hmi-studio-test-' + randomUUID()
  const seen: unknown[] = []
  const server = createServer(socket => {
    let data = Buffer.alloc(0)
    socket.on('error', () => {})
    socket.on('data', chunk => {
      data = Buffer.concat([data, chunk])
      if (data.length < 4 || data.length < data.readUInt32LE() + 4) return
      seen.push(JSON.parse(data.subarray(4).toString()))
      const body = Buffer.from(JSON.stringify(reply)), head = Buffer.alloc(4)
      head.writeUInt32LE(body.length)
      const all = Buffer.concat([head, body])
      if (!split) { socket.write(all); return }
      socket.write(all.subarray(0, 3))
      setTimeout(() => socket.write(all.subarray(3)), 20)
    })
  })
  servers.push(server)
  await new Promise<void>(done => server.listen(path, done))
  return { path, seen }
}

describe('direct LinkScope pairing', () => {
  it('derives the same per-user pipe as LinkScope', () => {
    const expected = '\\\\.\\pipe\\cdt-mcp-v1-' + createHash('sha256')
      .update('S-1-5-21-1\nC:\\USERS\\A\\APPDATA\\LOCAL\\COMMUNICATIONDEBUGTOOL').digest('hex').toUpperCase()
    const home = 'C:\\Users\\a'
    expect(pipeNames('S-1-5-21-1', { LOCALAPPDATA: home + '\\AppData\\Local' }, home)).toEqual([expected])
    // An isolated test window redirects LOCALAPPDATA, LinkScope does not follow it.
    expect(pipeNames('S-1-5-21-1', { LOCALAPPDATA: 'D:\\test\\local' }, home)).toEqual([expected, expect.any(String)])
    expect(pipeNames('S-1-5-21-1', { CDT_DATA_DIR: 'c:/users/a/AppData/local/CommunicationDebugTool/' }, home)).toEqual([expected])
    expect(() => pipeNames('S-1-5-21-1', {}, '')).toThrow('粘贴')
  })
  it('sends the code as a secret and accepts a fragmented answer', async () => {
    const { path, seen } = await linkScope({ result: { action: 'hmiPair' } }, true)
    await pairLinkScope(code, { paths: ['\\\\.\\pipe\\hmi-studio-test-missing', path] })
    expect(seen).toEqual([{ operation: 'desktop_action', arguments: { action: 'hmiPair', secret: code } }])
  })
  it('reports refusals and a closed application without repeating the code', async () => {
    const { path } = await linkScope({ error: { code: 'access_restricted', message: '已限制 ' + code, steps: ['请打开开关'] } })
    await expect(pairLinkScope(code, { paths: [path] })).rejects.toThrow('LinkScope 未接受连接：已限制 [已隐藏] 请打开开关')
    await expect(pairLinkScope(code, { paths: ['\\\\.\\pipe\\hmi-studio-test-missing'] })).rejects.toThrow('未找到 LinkScope')
  })
})
