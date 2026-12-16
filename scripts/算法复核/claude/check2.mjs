import { cutting, cam, modbus, path, winder, motion } from '../frontend.mjs'
const r = { ...cutting.defaultRotary, length: 580, maxTorque: 1000, ratedTorque: 100, maxSpeed: 50000 }
const p = cutting.planCut(r)
console.log('CUT-01 law', r.law, 'sync', cutting.syncOf(r), 'pitch', cutting.pitchOf(r), 'mode', p.mode, 'parts', p.parts.map(x => x.kind + ':' + x.len.toFixed(2)).join(' '), 'feasible', p.feasible)
// scan L range where dwell negative
let bad = []
for (let L = 320; L < 700; L += 5) { const q = cutting.planCut({ ...r, length: L }); const d = q.parts.find(x => x.kind === 'dwell'); if (d && d.len < 0) bad.push(L) }
console.log('neg dwell L range', bad[0], '-', bad.at(-1))
// CUT-02
const c2 = { ...cutting.defaultRotary, length: 800, speed: 60, maxTorque: 0.2, ratedTorque: 0.1, maxSpeed: 3000 }
console.log('CUT-02 min', cutting.minCutLength(c2), 'equal feasible', cutting.planCut({ ...c2, length: cutting.pitchOf(c2) }, 4000).feasible)
const m = cutting.minCutLength(c2); if (m) { const q = cutting.planCut({ ...c2, length: m }, 4000); console.log(' at min 4000pts feasible', q.feasible, 'peakT', q.peakTorque) }
console.log(' default rotary min', cutting.minCutLength(cutting.defaultRotary), 'default len', cutting.defaultRotary.length)
// CAM-01
const prof = { ...cam.blankProfile(), cycle: 360, rpm: 60, vLimit: 5000, aLimit: 10000, points: [[0,0],[10.1,0],[10.2,100],[10.3,0],[360,0]].map(([x,y],i,a)=>({x,y,curve:i<a.length-1?'quintic':null})) }
const mt = cam.metrics(prof); console.log('CAM-01', mt.travel, mt.vMax, mt.vOver)
const prof2 = { ...prof, points: [[0,0],[10,0],[13,100],[16,0],[360,0]].map(([x,y],i,a)=>({x,y,curve:i<a.length-1?'quintic':null})) }
const m2 = cam.metrics(prof2); const exact = 100*(15/8)/(3/360); console.log('CAM 3deg seg vMax sampled', m2.vMax.toFixed(0), 'exact', exact.toFixed(0), 'ratio', (m2.vMax/exact).toFixed(4))
