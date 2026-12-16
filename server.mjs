import http from 'node:http';
import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import {resolve,dirname,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,timingSafeEqual} from 'node:crypto';
import {initialState,CARDS} from './public/engine.mjs';
const root=dirname(fileURLToPath(import.meta.url)),pub=resolve(root,'public');
const key=process.env.CONTROL_KEY;
if(!key||key.length<16)throw Error('Задайте секрет CONTROL_KEY длиной не менее 16 символов.');
const hash=s=>createHash('sha256').update(s).digest();
const credential=hash(key),cookie=hash('nit-energii-session:'+key).toString('hex');
const storage=resolve(process.env.DATA_DIR||'/data'),file=resolve(storage,'session.json');
await mkdir(storage,{recursive:true});
const empty=()=>({state:initialState(),history:[],hint:false,showErrors:false,selected:'anchor',group:'build',inspectedId:null,feedback:{text:'Ведущий готовит игру.',type:'info'}});
const map=JSON.parse(await readFile(resolve(pub,'map-data.json'),'utf8'));
const nodes=new Set(map.nodes.map(n=>n.id)),stations=new Set(map.stations.map(n=>n.id)),targets=new Set([...nodes,...stations,'source']);
const ids=new Set(CARDS.map(c=>c.id)),shields=new Set(CARDS.filter(c=>c.group==='protect').map(c=>c.id)),events=new Set(CARDS.filter(c=>c.group==='event').map(c=>c.id));
const record=v=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>!['__proto__','constructor','prototype'].includes(k));
function validState(s){
 return record(s)&&typeof s.up==='boolean'&&record(s.placed)&&record(s.down)&&record(s.protections)&&record(s.damaged)
 &&Object.entries(s.placed).every(([k,v])=>nodes.has(k)&&['anchor','intermediate'].includes(v))
 &&Object.entries(s.down).every(([k,v])=>stations.has(k)&&typeof v==='boolean')
 &&Object.entries(s.protections).every(([k,v])=>targets.has(k)&&Array.isArray(v)&&v.length<=4&&new Set(v).size===v.length&&v.every(x=>shields.has(x)))
 &&Object.entries(s.damaged).every(([k,v])=>targets.has(k)&&events.has(v));
}
function validate(p){return record(p)&&validState(p.state)&&Array.isArray(p.history)&&p.history.length<=100&&p.history.every(validState)&&typeof p.hint==='boolean'&&typeof p.showErrors==='boolean'&&['build','protect','event'].includes(p.group)&&(ids.has(p.selected)||p.selected==='remove')&&(p.inspectedId===null||targets.has(p.inspectedId))&&record(p.feedback)&&typeof p.feedback.text==='string'&&p.feedback.text.length<=1500&&['info','success','error'].includes(p.feedback.type);}
let session={revision:0,packet:empty()};
try{const saved=JSON.parse(await readFile(file,'utf8'));if(!Number.isSafeInteger(saved.revision)||!validate(saved.packet))throw Error('Некорректное сохранение');session=saved;}catch(e){if(e.code!=='ENOENT')throw e;}
const clients=new Set();let writes=Promise.resolve();
const json=(res,code,value)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
const authorized=req=>(req.headers.cookie||'').split(';').some(c=>c.trim()===`control=${cookie}`);
function broadcast(){const payload=`data: ${JSON.stringify(session)}\n\n`;for(const c of clients)c.write(payload);}
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json','.webp':'image/webp'};
const attempts=new Map();
const server=http.createServer(async(req,res)=>{
 try{
  const u=new URL(req.url,'http://local');
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
  if(req.method==='GET'&&u.pathname==='/health')return json(res,200,{ok:true});
  if(req.method==='GET'&&u.pathname==='/api/state')return json(res,200,session);
  if(req.method==='GET'&&u.pathname==='/api/auth')return json(res,200,{authorized:authorized(req)});
  if(req.method==='GET'&&u.pathname==='/api/events'){
   if(clients.size>=200)return json(res,503,{error:'Слишком много подключений'});
   res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});res.write(`data: ${JSON.stringify(session)}\n\n`);clients.add(res);
   const heartbeat=setInterval(()=>res.write(': keep-alive\n\n'),15000);res.on('close',()=>{clients.delete(res);clearInterval(heartbeat);});return;
  }
  if(req.method==='POST'&&['/api/login','/api/state'].includes(u.pathname)){
   const origin=req.headers.origin;if(origin&&new URL(origin).host!==req.headers.host)return json(res,403,{error:'Недопустимый источник запроса'});
   if(!(req.headers['content-type']||'').startsWith('application/json'))return json(res,415,{error:'Требуется JSON'});
   if(u.pathname==='/api/state'&&!authorized(req))return json(res,401,{error:'Требуется вход ведущего'});
   const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>1_000_000){json(res,413,{error:'Запрос слишком большой'});return;}chunks.push(chunk);}
   let body;try{body=JSON.parse(Buffer.concat(chunks).toString());}catch{return json(res,400,{error:'Некорректный запрос'});}
   if(u.pathname==='/api/login'){
    const ip=req.socket.remoteAddress,now=Date.now();let a=attempts.get(ip);if(!a||now-a.at>60000){a={at:now,n:0};attempts.set(ip,a);}if(++a.n>10)return json(res,429,{error:'Повторите вход через минуту'});
    if(typeof body.key!=='string'||!timingSafeEqual(hash(body.key),credential))return json(res,401,{error:'Неверный пароль ведущего'});
    attempts.delete(ip);res.setHeader('Set-Cookie',`control=${cookie}; HttpOnly; SameSite=Strict; Path=/${req.socket.encrypted||req.headers['x-forwarded-proto']==='https'?'; Secure':''}`);return json(res,200,{ok:true});
   }
   if(!validate(body.packet))return json(res,400,{error:'Некорректное состояние игры'});
   const commit=async()=>{
    if(body.revision!==session.revision)return json(res,409,{error:'Игра изменена в другом окне ведущего',session});
    const next={revision:session.revision+1,packet:body.packet};
    await writeFile(file+'.tmp',JSON.stringify(next));await rename(file+'.tmp',file);session=next;broadcast();json(res,200,{revision:session.revision});
   };
   writes=writes.then(commit).catch(e=>{console.error('Не удалось сохранить игру:',e.message);if(!res.headersSent)json(res,500,{error:'Не удалось сохранить игру. Повторите действие.'});});return;
  }
  if(req.method!=='GET')return json(res,405,{error:'Метод не поддерживается'});
  if(u.pathname==='/'){res.writeHead(302,{Location:'/control'});return res.end();}
  const path=['/control','/screen'].includes(u.pathname)?'/index.html':decodeURIComponent(u.pathname);
  const local=resolve(pub,'.'+path);if(!local.startsWith(pub+'/'))return json(res,404,{error:'Не найдено'});
  let bytes;try{bytes=await readFile(local);}catch{return json(res,404,{error:'Не найдено'});}
  res.writeHead(200,{'Content-Type':mime[extname(local)]||'application/octet-stream','Cache-Control':extname(local)==='.webp'?'public, max-age=86400':'no-cache'});res.end(bytes);
 }catch(e){console.error(e.message);if(!res.headersSent)json(res,500,{error:'Ошибка сервера'});else res.end();}
});
server.listen(Number(process.env.PORT||3000),'0.0.0.0',()=>console.log('Нить энергии: сервер запущен'));
