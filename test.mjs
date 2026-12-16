import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';
import net from 'node:net';
import {once} from 'node:events';
import {initialState} from './public/engine.mjs';
const root=dirname(fileURLToPath(import.meta.url)),dir=await mkdtemp(join(tmpdir(),'nit-test-'));
const socket=net.createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');const port=socket.address().port;await new Promise(r=>socket.close(r));
const secret=randomBytes(24).toString('hex'),base=`http://127.0.0.1:${port}`;
let child;
async function start(){child=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:String(port),CONTROL_KEY:secret,DATA_DIR:dir},stdio:'ignore'});for(let n=0;n<100;n++){try{if((await fetch(base+'/health')).ok)return;}catch{}await new Promise(r=>setTimeout(r,30));}throw Error('Server did not start');}
async function stop(){child.kill('SIGTERM');await once(child,'exit');}
const post=(path,body,cookie)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:base,...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)});
try{
 await start();
 assert.equal((await fetch(base+'/screen')).status,200);assert.equal((await fetch(base+'/control')).status,200);
 assert.equal((await post('/api/login',{key:'wrong-password'})).status,401);
 const login=await post('/api/login',{key:secret}),cookie=login.headers.get('set-cookie').split(';')[0];assert.equal(login.status,200);
 const initial=await fetch(base+'/api/state').then(r=>r.json());assert.deepEqual(initial.packet.state,initialState());
 assert.equal((await post('/api/state',{revision:0,packet:initial.packet})).status,401);
 const malformed=structuredClone(initial);malformed.packet.state.placed.bad='anchor';assert.equal((await post('/api/state',malformed,cookie)).status,400);
 const controller=new AbortController();const stream=await fetch(base+'/api/events',{signal:controller.signal});const reader=stream.body.getReader();await reader.read();
 const packet=structuredClone(initial.packet);packet.state.up=true;packet.state.down.ps1=true;for(const id of ['n3-1','n2-1','n1-1','n0-1'])packet.state.placed[id]='anchor';
 packet.history=[initialState()];packet.feedback={text:'Пример цепи',type:'success'};
 assert.equal((await post('/api/state',{revision:0,packet},cookie)).status,200);
 const update=new TextDecoder().decode((await reader.read()).value);assert.match(update,/"revision":1/);controller.abort();
 const screen=await fetch(base+'/api/state').then(r=>r.json());assert.deepEqual(screen.packet,packet);
 assert.equal((await post('/api/state',{revision:0,packet},cookie)).status,409);
 assert.equal((await fetch(base+'/server.mjs')).status,404);
 assert.equal((await fetch(base+'/api/state',{method:'POST',headers:{Cookie:cookie,Origin:'https://other.invalid','Content-Type':'application/json'},body:JSON.stringify({revision:1,packet})})).status,403);
 await stop();await start();const restored=await fetch(base+'/api/state').then(r=>r.json());assert.deepEqual(restored,screen);
 console.log('PASS: authentication, read-only viewer, live stream, revision conflicts, input validation, persistence across restart');
}finally{if(child?.exitCode===null)await stop();await rm(dir,{recursive:true,force:true});}
