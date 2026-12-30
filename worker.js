const ALLOWED_ORIGIN = "https://muscletonus-cmyk.github.io";
const MODEL = "@cf/google/gemma-4-26b-a4b-it";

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
    if(pathname==="/api/room") {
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
    let msg; try { msg=JSON.parse(raw); } catch { return this.send(ws,{type:"error",message:"Некоректне повідомлення."}); }
    if(msg.type==="create" || msg.type==="join") {
      const name=String(msg.name||"").trim().slice(0,22);
      if(!name) return this.send(ws,{type:"error",message:"Введи ім’я спортсмена."});
      if(msg.type==="create") {
        if(this.room && this.room.players?.length) return this.send(ws,{type:"error",message:"Кімната з таким кодом уже існує. Обери інші 5 цифр."});
        this.room={hostId:crypto.randomUUID(),players:[],game:null,boardSize:[50,100,150].includes(Number(msg.boardSize))?Number(msg.boardSize):50,createdAt:Date.now()};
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