const ALLOWED_ORIGIN = "https://muscletonus-cmyk.github.io";
const MODEL = "@cf/google/gemma-4-26b-a4b-it";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: {
    "Content-Type":"application/json; charset=utf-8",
    "Access-Control-Allow-Origin":ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods":"POST, OPTIONS",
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

    // Multiplayer rooms use Durable Objects only. No AI model is called.
    if(pathname==="/api/room") {
      if(request.method!=="GET" && request.method!=="POST") return json({error:"Method not allowed"},405);
      const code=(url.searchParams.get("code")||"").toUpperCase();
      if(!/^\\d{5}$/.test(code)) return json({error:"Код кімнати має містити рівно 5 цифр."},400);
      const id=env.GAME_ROOMS.idFromName(code);
      return env.GAME_ROOMS.get(id).fetch(request);
    }

    // Fail closed: no paid or metered AI generation.
    const AI_BILLING_DISABLED=true;
    if(AI_BILLING_DISABLED && (pathname==="/api/chat"||pathname==="/api/image"))
      return json({error:"AI generation is paused to prevent any possible model charges. No AI model was called."},503);
    return json({error:"Not found"},404);
  }
};

export class GameRoom {
  constructor(state, env) { this.state=state; this.env=env; this.room=null; }
  async fetch(request) {
    if(!this.room) this.room=await this.state.storage.get("room")||null;
    if(request.headers.get("Upgrade")!=="websocket") return new Response("WebSocket required",{status:426});
    const pair=new WebSocketPair(), client=pair[0], server=pair[1];
    this.state.acceptWebSocket(server);
    server.serializeAttachment({joined:false,playerId:null});
    return new Response(null,{status:101,webSocket:client});
  }
  async onMessage(ws, raw) {
    if(!this.room) this.room=await this.state.storage.get("room")||null;
    let msg; try { msg=JSON.parse(raw); } catch { return this.send(ws,{type:"error",message:"Некоректне повідомлення."}); }
    if(msg.type==="create" || msg.type==="join") {
      const name=String(msg.name||"Гравець").trim().slice(0,22)||"Гравець";
      if(!this.room) {
        if(msg.type!=="create") return this.send(ws,{type:"error",message:"Кімнату ще не створено."});
        this.room={players:[],game:null,createdAt:Date.now()};
      }
      if(msg.type==="create" && this.room.players.length) return this.send(ws,{type:"error",message:"Кімната вже існує."});
      if(this.room.players.length>=4) return this.send(ws,{type:"error",message:"У кімнаті вже 4 учасники."});
      if(msg.type==="join" && this.room.game) return this.send(ws,{type:"error",message:"Гра вже почалася. Приєднатися можна до наступної гри."});
      const existing=this.room.players.find(p=>p.name===name);
      const id=existing?.id||crypto.randomUUID();
      if(!existing) this.room.players.push({id,name});
      ws.serializeAttachment({joined:true,playerId:id});
      this.send(ws,{type:"joined",playerId:id});
      await this.save(); this.broadcast(); return;
    }
    const attachment=ws.deserializeAttachment()||{};
    if(!attachment.joined || !this.room) return this.send(ws,{type:"error",message:"Спочатку приєднайтеся до кімнати."});
    if(msg.type==="state") {
      const activeId=this.room.game ? this.room.players[this.room.game.current]?.id : this.room.players[0]?.id;
      if(activeId!==attachment.playerId) return this.send(ws,{type:"error",message:"Зараз не твій хід."});
      if(msg.state && typeof msg.state==="object" && JSON.stringify(msg.state).length<90000) {
        this.room.game=msg.state; await this.save(); this.broadcast();
      }
    } else if(msg.type==="rename") {
      const player=this.room.players.find(p=>p.id===attachment.playerId);
      if(player && typeof msg.name==="string") { player.name=msg.name.trim().slice(0,22)||player.name; await this.save(); this.broadcast(); }
    }
  }
  async save(){await this.state.storage.put("room",this.room);}
  send(ws,data){try{ws.send(JSON.stringify(data));}catch{}}
  broadcast(){
    const payload=JSON.stringify({type:"room",room:this.room});
    for(const ws of this.state.getWebSockets()) try{ws.send(payload);}catch{}
  }
  async webSocketMessage(ws,message){await this.onMessage(ws,message);}
  async webSocketClose(){this.broadcast();}
  async webSocketError(){this.broadcast();}
  async alarm(){}
  async blockConcurrencyWhileInit(){}
  async fetchInit(){this.room=await this.state.storage.get("room")||null;}
}
