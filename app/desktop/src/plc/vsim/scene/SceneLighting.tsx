import { useLayoutEffect, useMemo } from 'react'
import { useThree } from '@react-three/fiber'
import { Object3D, PMREMGenerator, Vector3, type Box3 } from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import type { SceneQuality } from './webgl.ts'

export function SceneLighting({ bounds, floor, quality }: { bounds: Box3; floor: number; quality: SceneQuality }) {
  const gl = useThree(state => state.gl)
  const scene = useThree(state => state.scene)
  const invalidate = useThree(state => state.invalidate)
  const high = quality === 'high'
  const light = useMemo(() => {
    const center = bounds.getCenter(new Vector3())
    const radius = Math.max(.1, bounds.getSize(new Vector3()).length() * .5)
    const target = new Object3D()
    target.position.copy(center)
    const position = new Vector3(-1.5, 3, 2.1).normalize().multiplyScalar(radius * 3).add(center)
    return { target, position, radius }
  }, [bounds])

  useLayoutEffect(() => {
    gl.shadowMap.autoUpdate = false
    gl.shadowMap.needsUpdate = high
    invalidate()
    // PMREM needs a renderable half-float target, even in standard quality.
    if (!gl.extensions.has('EXT_color_buffer_float')) return
    const room = new RoomEnvironment()
    const generator = new PMREMGenerator(gl)
    const environment = generator.fromScene(room, 0, .1, 100, { size: high ? 256 : 128 })
    scene.environment = environment.texture
    scene.environmentIntensity = .57
    room.dispose()
    generator.dispose()
    return () => {
      scene.environment = null
      environment.dispose()
    }
  }, [gl, scene, high, invalidate])

  const extent = light.radius * 1.18
  return <>
    <hemisphereLight intensity={.43} args={['#f4f8ff', '#a0a6af']} />
    <primitive object={light.target} />
    <directionalLight position={light.position} target={light.target} intensity={2.35} castShadow={high}
      shadow-mapSize={[1024, 1024]} shadow-bias={-.00018} shadow-normalBias={light.radius * .002}
      shadow-camera-left={-extent} shadow-camera-right={extent} shadow-camera-bottom={-extent} shadow-camera-top={extent}
      shadow-camera-near={light.radius} shadow-camera-far={light.radius * 5} />
    <directionalLight intensity={.48} position={[4, 2, -3]} />
    {high && <mesh rotation={[-Math.PI / 2, 0, 0]} position={[light.target.position.x, floor, light.target.position.z]} receiveShadow>
      <planeGeometry args={[extent * 3.2, extent * 3.2]} />
      <shadowMaterial opacity={.32} depthWrite={false} toneMapped={false} />
    </mesh>}
  </>
}
