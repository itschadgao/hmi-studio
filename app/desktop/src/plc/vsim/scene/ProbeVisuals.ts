import {
  BoxGeometry, CylinderGeometry, EdgesGeometry, Group, LineBasicMaterial, LineSegments, Matrix4,
  Mesh, MeshBasicMaterial, SphereGeometry, Vector3,
} from 'three'
import type { Reading } from '../kernel/spatial.ts'

const vertical = new Vector3(0,1,0)
function marker() {
  const root=new Group()
  const solid=new MeshBasicMaterial({toneMapped:false,transparent:true,opacity:.94,depthWrite:false})
  const line=new LineBasicMaterial({toneMapped:false,transparent:true,opacity:.9,depthWrite:false})
  const fill=new MeshBasicMaterial({toneMapped:false,transparent:true,opacity:.10,depthWrite:false})
  const beam=new Mesh(new CylinderGeometry(1,1,1,8),solid)
  const dot=new Mesh(new SphereGeometry(.004,12,8),solid)
  const sphere=new Mesh(new SphereGeometry(1,24,16),fill)
  const field=new Mesh(new BoxGeometry(),fill)
  const outline=new LineSegments(new EdgesGeometry(field.geometry),line)
  field.add(outline)
  root.add(beam,dot,field,sphere)
  function update(r:Reading) {
    // Shaft feedback is mechanical. Only optical probes should draw a ray to the target.
    root.visible=r.kind!=='encoder'
    if(!root.visible)return
    const color=r.raw?'#05c789':r.hit&&r.kind==='vision'?'#ff5547':r.kind==='laser'?'#ff563b':'#e5a320'
    solid.color.set(color); line.color.set(color); fill.color.set(color)
    const start=new Vector3(...r.start), end=new Vector3(...r.end)
    const v=end.clone().sub(start), length=v.length()
    sphere.visible=r.kind==='proximity'
    field.visible=['limit','weight','vision'].includes(r.kind)
    beam.visible=!sphere.visible&&!field.visible&&length>1e-6
    dot.visible=!field.visible
    dot.position.copy(sphere.visible?start:end)
    if(beam.visible) {
      const radius=.0015
      beam.position.lerpVectors(start,end,.5)
      beam.scale.set(radius,length,radius)
      beam.quaternion.setFromUnitVectors(vertical,v.normalize())
    }
    if(field.visible) {
      const forward=new Vector3(...r.direction), right=new Vector3(...r.right)
      field.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(right,forward.clone().cross(right),forward))
      field.scale.set(r.width,r.height,r.range)
      field.position.copy(start).addScaledVector(forward,r.range/2)
    }
    if(sphere.visible) {
      sphere.position.copy(start)
      sphere.scale.setScalar(r.range)
    }
  }
  return {root,update,dispose(){
    root.removeFromParent()
    for(const o of [beam,dot,sphere,field,outline])o.geometry.dispose()
    for(const m of [solid,line,fill])m.dispose()
  }}
}

// Keep overlays outside the model tree so they never affect picking, bounds or GLB export.
export class ProbeVisuals {
  readonly root = new Group()
  private readonly markers:ReturnType<typeof marker>[]=[]
  update(readings:Reading[]) {
    while(this.markers.length>readings.length)this.markers.pop()!.dispose()
    readings.forEach((r,i)=>{
      if(!this.markers[i]) {
        const entry=marker()
        this.markers.push(entry)
        this.root.add(entry.root)
      }
      this.markers[i]!.update(r)
    })
  }
  dispose(){this.update([])}
}
