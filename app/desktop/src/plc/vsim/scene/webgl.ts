export type SceneQuality = 'standard' | 'high'

export function inspectWebGL2() {
  let context: WebGL2RenderingContext | null = null
  try {
    context = document.createElement('canvas').getContext('webgl2')
    if (!context) return { available: false, highQuality: false }
    const info = context.getExtension('WEBGL_debug_renderer_info')
    const renderer = String(context.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? context.RENDERER))
    const highQuality = !/software|swiftshader|llvmpipe|basic render driver|warp\b/i.test(renderer)
      && !!context.getExtension('EXT_color_buffer_float')
      && context.getParameter(context.MAX_TEXTURE_SIZE) >= 4096
      && context.getParameter(context.MAX_RENDERBUFFER_SIZE) >= 4096
    return { available: true, highQuality }
  } catch {
    return { available: !!context, highQuality: false }
  } finally {
    context?.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
