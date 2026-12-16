'use strict'
// Isolated LinkScope desktop fixture on loopback only.
const {createConnection}=require('node:net')
const {once}=require('node:events')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(done=>setTimeout(done,ms))
async function open(){
  const socket=createConnection({host:'127.0.0.1',port:21588})
  socket.setTimeout(5000,()=>socket.destroy(Error('Local test timed out')))
  await once(socket,'connect')
  socket.on('error',()=>{})
  let seq=0
  async function request(fc,addr,count,data=Buffer.alloc(0)){
    const packet=Buffer.alloc(12+data.length)
    packet.writeUInt16BE(++seq)
    packet.writeUInt16BE(6+data.length,4)
    packet[6]=1;packet[7]=fc
    packet.writeUInt16BE(addr,8);packet.writeUInt16BE(count,10);data.copy(packet,12)
    socket.write(packet)
    let buf=Buffer.alloc(0)
    while(buf.length<6||buf.length<6+buf.readUInt16BE(4)){
      const [chunk]=await once(socket,'data')
      buf=Buffer.concat([buf,chunk])
    }
    assert.equal(buf.readUInt16BE(0),seq);assert.equal(buf.readUInt16BE(2),0);assert.equal(buf[6],1)
    if(buf[7]!==fc)throw Error('fc '+fc+' exception '+buf[8])
    return buf.subarray(8)
  }
  return {
    async bits(i,n){const reply=await request(1,i,n);return Array.from({length:n},(_,k)=>!!(reply[1+(k>>3)]&(1<<(k%8))))},
    async bit(i,val){const b=await request(5,i,val?0xff00:0);assert.equal(b.readUInt16BE(0),i);assert.equal(b.readUInt16BE(2),val?0xff00:0)},
    async number(i,int=false){const r=await request(3,i,2);assert.equal(r[0],4);return int?r.readInt32BE(1):+r.readFloatBE(1).toFixed(5)},
    async write(i,val,int=false){const b=Buffer.alloc(5);b[0]=4;if(int)b.writeInt32BE(val,1);else b.writeFloatBE(val,1)
      const r=await request(16,i,2,b);assert.equal(r.readUInt16BE(0),i);assert.equal(r.readUInt16BE(2),2)},
    close(){socket.destroy()}
  }
}
module.exports={open,wait}
