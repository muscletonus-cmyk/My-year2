const ALLOWED_ORIGIN = "https://muscletonus-cmyk.github.io";
const MODEL = "@cf/google/gemma-4-26b-a4b-it";

// Short-lived in-memory throttling only: no IP addresses or device identifiers are persisted.
const requestWindows = new Map();
function allowRequest(key, limit, windowMs) {
  const now=Date.now(), current=requestWindows.get(key);
  if(!current || now-current.started>=windowMs) {
    requestWindows.set(key,{started:now,count:1});
    if(requestWindows.size>5000) for(const [k,v] of requestWindows) if(now-v.started>windowMs*2) requestWindows.delete(k);
    return true;
  }
  if(current.count>=limit) return false;
  current.count++;
  return true;
}

async function hashRecoveryToken(token) {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
}
async function makeAdminToken(secret, expires) {
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const sig=new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(String(expires))));
  const encoded=Array.from(sig,b=>b.toString(16).padStart(2,"0")).join("");
  return String(expires)+"."+encoded;
}
async function validAdminToken(secret, token) {
  if(!secret||typeof token!=="string")return false;
  const [rawExpiry,signature,...extra]=token.split(".");
  const expires=Number(rawExpiry);
  if(extra.length||!Number.isSafeInteger(expires)||expires<Date.now()||expires>Date.now()+10*365*24*60*60*1000+24*60*60*1000)return false;
  return token===await makeAdminToken(secret,expires);
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: {
    "Content-Type":"application/json; charset=utf-8",
    "Access-Control-Allow-Origin":ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods":"GET, POST, OPTIONS",
    "Access-Control-Allow-Headers":"Content-Type",
    "Vary":"Origin","Cache-Control":"no-store"
  }});
}

export default {
  async fetch(request, env) {
    const origin=request.headers.get("Origin")||"";
    if(origin!==ALLOWED_ORIGIN) return new Response("Forbidden",{status:403});
    const url=new URL(request.url), pathname=url.pathname;
    if(request.method==="OPTIONS") return new Response(null,{status:204,headers:{
      "Access-Control-Allow-Origin":ALLOWED_ORIGIN,"Access-Control-Allow-Methods":"GET, POST, OPTIONS",
      "Access-Control-Allow-Headers":"Content-Type","Vary":"Origin"
    }});
    const clientKey=request.headers.get("CF-Connecting-IP")||"unknown";
    if(pathname==="/api/admin/auth") {
      if(!allowRequest("admin-auth:"+clientKey,5,15*60*1000))return json({error:"Забагато спроб входу. Спробуй пізніше."},429);
      if(request.method!=="POST")return json({error:"Method not allowed"},405);
      if(!env.ADMIN_PASSWORD)return json({error:"Адміністратор ще не налаштований на сервері."},503);
      let body;try{body=await request.json()}catch{return json({error:"Некоректний запит."},400)}
      if(typeof body.password!=="string"||body.password!==env.ADMIN_PASSWORD)return json({error:"Неправильний пароль адміністратора."},401);
      const expires=Date.now()+10*365*24*60*60*1000;
      return json({ok:true,token:await makeAdminToken(env.ADMIN_PASSWORD,expires)});
    }
    if(pathname==="/api/admin/verify") {
      if(!allowRequest("admin-verify:"+clientKey,40,60*1000))return json({ok:false,error:"Забагато запитів."},429);
      if(request.method!=="POST")return json({error:"Method not allowed"},405);
      if(!env.ADMIN_PASSWORD)return json({ok:false},503);
      let body;try{body=await request.json()}catch{return json({ok:false},400)}
      return json({ok:await validAdminToken(env.ADMIN_PASSWORD,body.token)});
    }
    if(pathname==="/api/admin/athletes") {
      if(!allowRequest("admin-list:"+clientKey,20,60*1000))return json({error:"Забагато запитів."},429);
      if(request.method!=="POST")return json({error:"Method not allowed"},405);
      if(!env.ADMIN_PASSWORD)return json({error:"Адміністратор не налаштований."},503);
      let body;try{body=await request.json()}catch{return json({error:"Некоректний запит."},400)}
      if(!await validAdminToken(env.ADMIN_PASSWORD,body.token))return json({error:"Сеанс адміністратора завершився."},401);
      const id=env.SOCIAL_HUB.idFromName("global");
      return env.SOCIAL_HUB.get(id).fetch(new Request("https://social.internal/admin-list",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"adminList",adminKey:env.ADMIN_PASSWORD})}));
    }
    if(pathname==="/api/social") {
      if(request.method!=="POST")return json({error:"Method not allowed"},405);
      if(!allowRequest("social:"+clientKey,90,60*1000))return json({error:"Забагато запитів. Спробуй за хвилину."},429);
      const length=Number(request.headers.get("Content-Length")||0);
      if(length>32000)return json({error:"Запит завеликий."},413);
      const actualLength=(await request.clone().arrayBuffer()).byteLength;
      if(actualLength>32000)return json({error:"Запит завеликий."},413);
      const id=env.SOCIAL_HUB.idFromName("global");
      return env.SOCIAL_HUB.get(id).fetch(request);
    }
    if(pathname==="/api/room") {
      if(!allowRequest("room:"+clientKey,30,60*1000))return json({error:"Забагато спроб підключення до кімнат. Спробуй пізніше."},429);
      if(request.method!=="GET" && request.method!=="POST") return json({error:"Method not allowed"},405);
      const code=(url.searchParams.get("code")||"");
      if(!/^\d{5}$/.test(code)) return json({error:"Код кімнати має містити рівно 5 цифр."},400);
      const id=env.GAME_ROOMS.idFromName(code);
      return env.GAME_ROOMS.get(id).fetch(request);
    }
    const AI_BILLING_DISABLED=true;
    if(AI_BILLING_DISABLED && (pathname==="/api/chat"||pathname==="/api/image"))
      return json({error:"AI generation is paused to prevent any possible model charges. No AI model was called."},503);
    return json({error:"Not found"},404);
  }
};

export class GameRoom {
  constructor(state, env) { this.state=state; this.env=env; this.room=null; }
  async load(){if(!this.room)this.room=await this.state.storage.get("room")||null;}
  async fetch(request) {
    if(request.headers.get("Upgrade")!=="websocket") return new Response("WebSocket required",{status:426});
    const pair=new WebSocketPair(), client=pair[0], server=pair[1];
    this.state.acceptWebSocket(server);
    server.serializeAttachment({joined:false,playerId:null});
    return new Response(null,{status:101,webSocket:client});
  }
  async onMessage(ws, raw) {
    await this.load();
    if(typeof raw!=="string"||raw.length>100000)return this.send(ws,{type:"error",message:"Повідомлення завелике або некоректне."});
    let msg; try { msg=JSON.parse(raw); } catch { return this.send(ws,{type:"error",message:"Некоректне повідомлення."}); }
    if(msg.type==="create" || msg.type==="join") {
      const name=String(msg.name||"").trim().slice(0,22);
      if(!name) return this.send(ws,{type:"error",message:"Введи ім’я спортсмена."});
      if(msg.type==="create") {
        if(this.room && this.room.players?.length) return this.send(ws,{type:"error",message:"Кімната з таким кодом уже існує. Обери інші 5 цифр."});
        this.room={hostId:crypto.randomUUID(),players:[],game:null,boardSize:[25,50,100,150].includes(Number(msg.boardSize))?Number(msg.boardSize):50,createdAt:Date.now()};
      } else if(!this.room) return this.send(ws,{type:"error",message:"Кімнату ще не створено. Перевір код."});
      if(this.room.game) return this.send(ws,{type:"error",message:"Гра вже почалася. Приєднатися можна до наступної гри."});
      if(this.room.players.length>=4) return this.send(ws,{type:"error",message:"У кімнаті вже 4 спортсмени."});
      const id=msg.type==="create"?this.room.hostId:crypto.randomUUID();
      this.room.players.push({id,name});
      ws.serializeAttachment({joined:true,playerId:id});
      this.send(ws,{type:"joined",playerId:id});
      await this.save(); this.broadcast(); return;
    }
    const attachment=ws.deserializeAttachment()||{};
    if(!attachment.joined || !this.room) return this.send(ws,{type:"error",message:"Спочатку приєднайся до кімнати."});
    if(msg.type==="start") {
      if(attachment.playerId!==this.room.hostId) return this.send(ws,{type:"error",message:"Почати гру може лише творець кімнати."});
      if(this.room.game) return this.send(ws,{type:"error",message:"Гра вже розпочалася."});
      if(!msg.state || !Array.isArray(msg.state.tasks) || msg.state.tasks.length!==this.room.boardSize)
        return this.send(ws,{type:"error",message:"Не вдалося підготувати ігрове поле."});
      msg.state.players=this.room.players.map(p=>p.name);
      this.room.game=msg.state;
      await this.save();this.broadcast();return;
    }
    if(msg.type==="state") {
      if(!this.room.game) return this.send(ws,{type:"error",message:"Гра ще не почалася."});
      const previousIndex=this.room.game.current||0;
      const previousPlayer=this.room.players[previousIndex]?.id;
      if(previousPlayer!==attachment.playerId) return this.send(ws,{type:"error",message:"Зараз не твій хід."});
      if(msg.state && typeof msg.state==="object" && Array.isArray(msg.state.tasks) && msg.state.tasks.length===this.room.boardSize && JSON.stringify(msg.state).length<90000) {
        msg.state.players=this.room.players.map(p=>p.name);
        this.room.game=msg.state;await this.save();this.broadcast();
      }
    }
  }
  async save(){await this.state.storage.put("room",this.room);}
  send(ws,data){try{ws.send(JSON.stringify(data));}catch{}}
  broadcast(){
    if(!this.room)return;
    const payload=JSON.stringify({type:"room",room:this.room});
    for(const ws of this.state.getWebSockets())try{ws.send(payload);}catch{}
  }
  async webSocketMessage(ws,message){await this.onMessage(ws,message);}
  async webSocketClose(){await this.load();this.broadcast();}
  async webSocketError(){await this.load();this.broadcast();}
}
export class SocialHub {
  constructor(state,env){this.state=state;this.env=env;this.data=null}
  async load(){
    if(!this.data){
      this.data=await this.state.storage.get("social")||{users:{}};
      let migrated=false;
      for(const user of Object.values(this.data.users||{})){
        if(Object.prototype.hasOwnProperty.call(user,"city")){delete user.city;migrated=true;}
        if(typeof user.token==="string"){
          user.tokenHash=await hashRecoveryToken(user.token);
          delete user.token;
          migrated=true;
        }
      }
      if(migrated)await this.state.storage.put("social",this.data);
    }
  }
  async fetch(request){
    await this.load();
    let b;try{b=await request.json()}catch{return json({error:"Некоректний запит."},400)}
    const users=this.data.users,action=String(b.action||""),token=String(b.token||"");
    if(action==="adminList"){
      if(!this.env.ADMIN_PASSWORD||b.adminKey!==this.env.ADMIN_PASSWORD)return json({error:"Доступ заборонено."},403);
      const athletes=Object.values(users).filter(u=>u.adminVisible===true).map(u=>({
        nickname:u.nickname,name:u.name,stats:u.stats||{},records:u.records||{}
      })).sort((a,b)=>String(a.nickname).localeCompare(String(b.nickname)));
      return json({athletes});
    }
    const suppliedTokenHash=token?await hashRecoveryToken(token):"";
    const me=Object.values(users).find(u=>u.tokenHash===suppliedTokenHash);
    const pub=u=>({nickname:u.nickname,name:u.name,stats:u.stats||{}});
    if(action==="register"){
      const p=b.profile||{},nickname=String(p.nickname||"").toLowerCase(),key=String(b.recoveryCode||"");
      if(!/^[a-z0-9_]{3,20}$/.test(nickname)||!/^[A-Fa-f0-9]{16,128}$/.test(key))return json({error:"Перевір нікнейм і код відновлення."},400);
      const keyHash=await hashRecoveryToken(key),old=users[nickname];
      if(old&&old.tokenHash!==keyHash)return json({error:"Цей нікнейм уже зайнятий."},409);
      users[nickname]={
        nickname,name:String(p.name||"").slice(0,40),tokenHash:keyHash,
        adminVisible:p.adminVisible===true,stats:p.adminVisible===true?(old?.stats||p.stats||{}):{},
        records:p.adminVisible===true?(old?.records||{}):{},updatedAt:Date.now(),
        friends:old?.friends||[],requests:old?.requests||[]
      };
      await this.state.storage.put("social",this.data);
      return json({ok:true,token:key});
    }
    if(action==="restore"){
      const u=users[String(b.nickname||"").toLowerCase()];
      if(!u||u.tokenHash!==suppliedTokenHash)return json({error:"Нікнейм або код відновлення не збігаються."},404);
      return json({ok:true,profile:pub(u)});
    }
    if(!me)return json({error:"Профіль не знайдено. Використай код відновлення."},401);
    if(action==="stats"){
      if(me.adminVisible!==true)return json({error:"Спочатку надай дозвіл на синхронізацію спортивної активності."},403);
      const stats=b.stats&&typeof b.stats==="object"?b.stats:{};
      me.stats={
        completed:Math.max(0,Number(stats.completed)||0),reps:Math.max(0,Number(stats.reps)||0),
        seconds:Math.max(0,Number(stats.seconds)||0),sets:Math.max(0,Number(stats.sets)||0),
        games:Math.max(0,Number(stats.games)||0),
        unlocked:Array.isArray(stats.unlocked)?stats.unlocked.slice(0,30).map(x=>String(x).slice(0,40)):[],
        history:Array.isArray(stats.history)?stats.history.slice(0,20).map(x=>({
          date:String(x.date||"").slice(0,40),text:String(x.text||"").slice(0,180)
        })):[],
      };
      me.updatedAt=Date.now();await this.state.storage.put("social",this.data);return json({ok:true});
    }
    if(action==="records"){
      if(me.adminVisible!==true)return json({error:"Спочатку надай дозвіл на синхронізацію спортивних рекордів."},403);
      const records=b.records&&typeof b.records==="object"?b.records:{};
      if(JSON.stringify(records).length>20000)return json({error:"Забагато даних рекордів."},413);
      const safe={};
      for(const [key,entries] of Object.entries(records).slice(0,20)){
        if(!/^[a-zA-Z0-9_-]{1,30}$/.test(key)||!Array.isArray(entries))continue;
        safe[key]=entries.slice(-20).map(e=>({value:Number(e.value)||0,date:String(e.date||"").slice(0,40),timestamp:Number(e.timestamp)||0}));
      }
      me.records=safe;me.updatedAt=Date.now();await this.state.storage.put("social",this.data);return json({ok:true});
    }
    if(action==="search"){
      const u=users[String(b.nickname||"").toLowerCase()];
      if(!u)return json({error:"Нікнейм не знайдено."},404);
      if(u===me)return json({error:"Це твій профіль."},400);
      // Discovery reveals identity only; sports statistics are available only after friendship acceptance.
      return json({profile:{nickname:u.nickname,name:u.name}});
    }
    if(action==="request"){
      const u=users[String(b.target||"").toLowerCase()];
      if(!u||u===me)return json({error:"Користувача не знайдено."},404);
      u.requests=u.requests||[];
      if(!u.requests.includes(me.nickname)){
        if(u.requests.length>=100)return json({error:"Забагато запитів у друзі. Спробуй пізніше."},429);
        u.requests.push(me.nickname);
      }
      await this.state.storage.put("social",this.data);return json({ok:true});
    }
    if(action==="friends")return json({
      // Pending requests reveal identity only; sports stats are shared only after acceptance.
      requests:(me.requests||[]).map(n=>users[n]).filter(Boolean).map(u=>({nickname:u.nickname,name:u.name})),
      friends:(me.friends||[]).map(n=>users[n]).filter(Boolean).map(pub)
    });
    if(action==="accept"){
      const u=users[String(b.nickname||"").toLowerCase()];
      if(!u||!(me.requests||[]).includes(u.nickname))return json({error:"Запит не знайдено."},404);
      me.requests=me.requests.filter(n=>n!==u.nickname);me.friends=me.friends||[];u.friends=u.friends||[];
      if(me.friends.length>=100||u.friends.length>=100)return json({error:"Досягнуто ліміту друзів."},429);
      if(!me.friends.includes(u.nickname))me.friends.push(u.nickname);
      if(!u.friends.includes(me.nickname))u.friends.push(me.nickname);
      await this.state.storage.put("social",this.data);return json({ok:true});
    }
    return json({error:"Невідома дія."},400);
  }
}
