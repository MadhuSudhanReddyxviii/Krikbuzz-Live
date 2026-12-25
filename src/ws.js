import { createHash } from 'node:crypto';
const MAGIC='258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function frame(payload,opcode=1){
  const data=Buffer.isBuffer(payload)?payload:Buffer.from(payload);
  let header;
  if(data.length<126) header=Buffer.from([0x80|opcode,data.length]);
  else if(data.length<=65535){header=Buffer.alloc(4);header[0]=0x80|opcode;header[1]=126;header.writeUInt16BE(data.length,2);}
  else {header=Buffer.alloc(10);header[0]=0x80|opcode;header[1]=127;header.writeBigUInt64BE(BigInt(data.length),2);}
  return Buffer.concat([header,data]);
}
export function upgrade(req,socket,head){
  const key=req.headers['sec-websocket-key'];
  if(req.headers.upgrade?.toLowerCase()!=='websocket'||req.headers['sec-websocket-version']!=='13'||!key) {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');return null;
  }
  const accept=createHash('sha1').update(key+MAGIC).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
  socket.setNoDelay(true);
  let buffer=Buffer.alloc(0),closed=false;
  const close=()=>{if(!closed){closed=true;socket.end(frame(Buffer.from([3,232]),8));}};
  const send=(message)=>{
    if(closed||socket.destroyed)return false;
    if(socket.writableLength>8*1024*1024){socket.destroy();return false;}
    return socket.write(frame(typeof message==='string'?message:JSON.stringify(message)));
  };
  function consume(chunk){
    buffer=Buffer.concat([buffer,chunk]);
    while(buffer.length>=2){
      const opcode=buffer[0]&15,masked=(buffer[1]&128)!==0;
      let size=buffer[1]&127,offset=2;
      if(size===126){if(buffer.length<4)return;size=buffer.readUInt16BE(2);offset=4;}
      else if(size===127){if(buffer.length<10)return;const n=buffer.readBigUInt64BE(2);if(n>65536n){socket.destroy();return;}size=Number(n);offset=10;}
      if(!masked||size>65536){socket.destroy();return;}
      if(buffer.length<offset+4+size)return;
      const mask=buffer.subarray(offset,offset+4),payload=Buffer.from(buffer.subarray(offset+4,offset+4+size));
      for(let j=0;j<size;j++)payload[j]^=mask[j%4];
      buffer=buffer.subarray(offset+4+size);
      if(opcode===8){close();return;}
      if(opcode===9)socket.write(frame(payload,10));
    }
  }
  socket.on('data',consume);
  socket.on('error',()=>socket.destroy());
  if(head.length)consume(head);
  return {send,close,socket};
}
