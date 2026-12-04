import service from "./service.ts";
import { SQL } from "bun";
import tls from "node:tls";

const { db } = service.load();
const sql = new SQL({ url: db.url, max: 3, idleTimeout: 10, prepare: false });
const PORT = service.port();
const COOKIE = "pymonitor_session";
const input = service.input();
const SESSION_SECRET = input.sessionSecret.expose();
const CRON_TOKEN = input.cronToken?.expose() ?? "";
const ADMIN_USER = input.adminUser ?? "admin";
const ADMIN_PASSWORD = input.adminPassword?.expose() ?? "";
const TELEGRAM_BOT_TOKEN = input.telegramBotToken?.expose();
const TELEGRAM_CHAT_ID = input.telegramChatId;
const CHECK_TIMEOUT = 10000;

const schema = `
CREATE TABLE IF NOT EXISTS users (
 id BIGSERIAL PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS monitors (
 id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, target TEXT NOT NULL,
 interval INTEGER NOT NULL DEFAULT 60, enabled BOOLEAN NOT NULL DEFAULT TRUE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_status TEXT DEFAULT 'pending',
 last_latency DOUBLE PRECISION, last_code TEXT, last_message TEXT, last_check TIMESTAMPTZ,
 ssl_days INTEGER
);
CREATE TABLE IF NOT EXISTS checks (
 id BIGSERIAL PRIMARY KEY, monitor_id BIGINT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
 checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), status TEXT NOT NULL,
 latency DOUBLE PRECISION, code TEXT, message TEXT
);
CREATE INDEX IF NOT EXISTS idx_checks_monitor_time ON checks(monitor_id, checked_at DESC);
CREATE TABLE IF NOT EXISTS sessions (
 token TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires_at TIMESTAMPTZ NOT NULL
);`;

for (const statement of schema.split(";").map(x => x.trim()).filter(Boolean)) await sql.unsafe(statement);
const users = await sql`SELECT id FROM users LIMIT 1`;
if (users.length === 0 && ADMIN_PASSWORD) {
  await sql`INSERT INTO users(username,password_hash) VALUES(${ADMIN_USER},${await Bun.password.hash(ADMIN_PASSWORD,{algorithm:"argon2id"})}) ON CONFLICT(username) DO NOTHING`;
}

function esc(v: unknown) { return String(v ?? "").replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!)); }
function page(title: string, body: string) {
 return new Response(`<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} - PyMonitor</title><script src="https://cdn.jsdelivr.net/npm/chart.js"></script><style>
*{box-sizing:border-box}body{margin:0;background:#f3f6fb;color:#172033;font:15px system-ui,-apple-system,Arial}header{background:#15243a;color:white;padding:16px 5%;display:flex;justify-content:space-between;align-items:center}header a{color:white;margin-left:14px;text-decoration:none}.wrap{max-width:1100px;margin:24px auto;padding:0 14px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:14px}.card{background:white;border-radius:13px;padding:18px;margin-bottom:15px;box-shadow:0 2px 12px #1720330b}.num{font-size:30px;font-weight:700}.muted{color:#69758a}.ok{color:#07834f}.bad{color:#d33}.btn,button{background:#1769d2;color:white;border:0;border-radius:8px;padding:9px 14px;cursor:pointer;text-decoration:none;display:inline-block}.danger{background:#c43c43}.secondary{background:#65748b}input,select{padding:10px;border:1px solid #ccd4df;border-radius:8px;width:100%;margin:5px 0 12px}label{display:block;font-weight:600}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:10px;border-bottom:1px solid #edf0f4}form.inline{display:inline}h2{font-size:19px}small{color:#68758a}.row{display:flex;gap:12px;flex-wrap:wrap}.row>*{flex:1;min-width:130px}@media(max-width:600px){table{font-size:13px}td,th{padding:7px}.wrap{margin:14px auto}}
</style></head><body><header><b>◉ PyMonitor</b><nav><a href="/">仪表盘</a><a href="/monitors">监控管理</a><a href="/status">状态页</a><a href="/settings">设置</a><a href="/logout">退出</a></nav></header><main class="wrap">${body}</main></body></html>`,{headers:{"content-type":"text/html; charset=utf-8"}});
}
async function currentUser(req: Request) {
 const token = req.headers.get("cookie")?.split(";").map(x=>x.trim()).find(x=>x.startsWith(COOKIE+"="))?.slice(COOKIE.length+1);
 if (!token) return null;
 const rows = await sql`SELECT u.id,u.username FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=${decodeURIComponent(token)} AND s.expires_at>NOW()`;
 return rows[0] || null;
}
function redirect(path: string, cookie?: string) {
 const h = new Headers({location:path}); if(cookie) h.append("set-cookie",cookie); return new Response(null,{status:303,headers:h});
}
async function requireUser(req:Request) { return await currentUser(req); }
async function telegram(text:string) {
 const token=TELEGRAM_BOT_TOKEN, chat=TELEGRAM_CHAT_ID;
 if(!token||!chat) return;
 try { await fetch(`https://api.telegram.org/bot${token}/sendMessage`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:chat,text})}); } catch {}
}
async function checkOne(m:any) {
 const start=Date.now(); let status="down", code="", message="", sslDays:number|null=null;
 try {
  if(m.type==="http"||m.type==="https") {
   const url=m.target.startsWith("http")?m.target:`${m.type}://${m.target}`;
   const r=await fetch(url,{signal:AbortSignal.timeout(CHECK_TIMEOUT),redirect:"follow"});
   code=String(r.status); status=r.status>=200&&r.status<400?"up":"down"; message=r.statusText||"HTTP response";
   if(url.startsWith("https://")) {
    try {
      const host = new URL(url).hostname;
      sslDays = await new Promise<number | null>((resolve) => {
        const socket = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false }, () => {
          const cert = socket.getPeerCertificate();
          const days = cert?.valid_to ? Math.ceil((new Date(cert.valid_to).getTime() - Date.now()) / 86400000) : null;
          socket.end();
          resolve(days);
        });
        socket.setTimeout(5000, () => { socket.destroy(); resolve(null); });
        socket.on("error", () => resolve(null));
      });
    } catch {}
   }
  } else if(m.type==="tcp") {
   const [host,p]=m.target.split(":"); const socket=await Bun.connect({hostname:host,port:Number(p),socket:{data(){},open(){},close(){},error(){}}}); socket.end(); status="up"; code="TCP"; message="Connection successful";
  } else if(m.type==="ping") {
   const p=Bun.spawn(["ping","-c","1","-W","5",m.target],{stdout:"ignore",stderr:"pipe"}); const result=await p.exited; status=result===0?"up":"down"; code="PING"; message=result===0?"Ping successful":"Ping failed";
  } else { message="Unsupported monitor type"; }
 } catch(e) { message=e instanceof Error?e.message:"Check failed"; }
 const latency=Date.now()-start;
 const previous=m.last_status;
 await sql`INSERT INTO checks(monitor_id,status,latency,code,message) VALUES(${m.id},${status},${latency},${code},${message.slice(0,500)})`;
 await sql`UPDATE monitors SET last_status=${status},last_latency=${latency},last_code=${code},last_message=${message.slice(0,500)},last_check=NOW(),ssl_days=${sslDays} WHERE id=${m.id}`;
 if(previous && previous!=="pending" && previous!==status) await telegram(`${m.name}: ${previous==="up"?"恢复为在线":"变为离线"}\n${m.target}\n${message}`);
}
async function runDue() {
 const due=await sql`SELECT * FROM monitors WHERE enabled=TRUE AND (last_check IS NULL OR last_check < NOW() - (interval || ' seconds')::interval) ORDER BY id LIMIT 100`;
 for(const m of due) await checkOne(m);
 return due.length;
}

Bun.serve({
 port:PORT,hostname:"0.0.0.0",
 async fetch(req) {
  const url=new URL(req.url), path=url.pathname, method=req.method;
  try {
   if(path==="/health") return Response.json({ok:true,service:"pymonitor",database:"postgres"});
   if(path==="/api/summary") {
    const rows=await sql`SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE last_status='up')::int online,COUNT(*) FILTER(WHERE last_status='down')::int offline,COUNT(*) FILTER(WHERE last_status='pending')::int pending FROM monitors`;
    return Response.json(rows[0]);
   }
   if(path==="/api/run-checks" && method==="POST") {
    if(!CRON_TOKEN || req.headers.get("x-cron-token")!==CRON_TOKEN) return new Response("Unauthorized",{status:401});
    return Response.json({processed:await runDue()});
   }
   if(path==="/setup" && method==="GET") {
    const u=await sql`SELECT id FROM users LIMIT 1`; if(u.length) return redirect("/login");
    return page("首次设置",`<section class="card"><h2>创建管理员</h2><form method="post" action="/setup"><label>管理员用户名</label><input name="username" value="admin" required><label>管理员密码（至少 10 位）</label><input name="password" type="password" minlength="10" required><button>创建管理员</button></form></section>`);
   }
   if(path==="/setup" && method==="POST") {
    const u=await sql`SELECT id FROM users LIMIT 1`; if(u.length) return redirect("/login");
    const f=await req.formData(), username=String(f.get("username")||"admin"), password=String(f.get("password")||"");
    if(password.length<10) return new Response("Password too short",{status:400});
    await sql`INSERT INTO users(username,password_hash) VALUES(${username},${await Bun.password.hash(password,{algorithm:"argon2id"})})`;
    return redirect("/login");
   }
   if(path==="/login" && method==="GET") {
    
    return page("管理员登录",`<section class="card" style="max-width:420px;margin:45px auto"><h2>管理员登录</h2><form method="post"><label>用户名</label><input name="username" required><label>密码</label><input type="password" name="password" required><button>登录</button></form><p><a href="/setup">首次创建管理员</a></p></section>`);
   }
   if(path==="/login" && method==="POST") {
    const f=await req.formData(), username=String(f.get("username")||""), password=String(f.get("password")||"");
    const rows=await sql`SELECT * FROM users WHERE username=${username}`;
    if(!rows.length || !await Bun.password.verify(password,rows[0].password_hash)) return page("登录失败",`<section class="card">用户名或密码错误。<a href="/login">重试</a></section>`);
    const token=crypto.randomUUID()+crypto.randomUUID();
    await sql`INSERT INTO sessions(token,user_id,expires_at) VALUES(${token},${rows[0].id},NOW()+INTERVAL '7 days')`;
    return redirect("/",`${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800`);
   }
   if(path==="/logout") { const u=await currentUser(req); const token=req.headers.get("cookie")?.split(";").map(x=>x.trim()).find(x=>x.startsWith(COOKIE+"="))?.slice(COOKIE.length+1); if(token) await sql`DELETE FROM sessions WHERE token=${decodeURIComponent(token)}`; return redirect("/login",`${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`); }
   if(path==="/status") {
    const rows=await sql`SELECT id,name,type,target,last_status,last_latency,last_check,ssl_days FROM monitors ORDER BY id`;
    return page("公共状态",`<h2>服务状态</h2><section class="card"><table><tr><th>监控项目</th><th>状态</th><th>延迟</th><th>最后检测</th></tr>${rows.map((m:any)=>`<tr><td>${esc(m.name)}</td><td class="${m.last_status==="up"?"ok":"bad"}">${esc(m.last_status||"pending")}</td><td>${m.last_latency??"-"} ms</td><td>${esc(m.last_check||"-")}</td></tr>`).join("")}</table></section>`);
   }
   const user=await requireUser(req);
   if(!user) return redirect("/login");
   if(path==="/" ) {
    const r=await sql`SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE last_status='up')::int online,COUNT(*) FILTER(WHERE last_status='down')::int offline,COUNT(*) FILTER(WHERE last_status='pending')::int pending FROM monitors`;
    const m=await sql`SELECT * FROM monitors ORDER BY id DESC LIMIT 20`;
    const x=r[0];
    return page("仪表盘",`<div class="grid">${[["总监控",x.total],["在线",x.online],["离线",x.offline],["待检测",x.pending]].map(([a,b])=>`<div class="card"><div class="muted">${a}</div><div class="num">${b}</div></div>`).join("")}</div><section class="card"><div class="row"><h2>监控项目</h2><a class="btn" href="/monitors">管理监控</a></div><table><tr><th>名称</th><th>目标</th><th>状态</th><th>延迟</th></tr>${m.map((v:any)=>`<tr><td><a href="/monitor/${v.id}">${esc(v.name)}</a></td><td>${esc(v.target)}</td><td class="${v.last_status==="up"?"ok":"bad"}">${esc(v.last_status)}</td><td>${v.last_latency??"-"} ms</td></tr>`).join("")}</table></section>`);
   }
   if(path==="/monitors" && method==="GET") {
    const m=await sql`SELECT * FROM monitors ORDER BY id DESC`;
    return page("监控管理",`<section class="card"><h2>添加监控</h2><form method="post" action="/monitors/add"><div class="row"><div><label>名称</label><input name="name" required></div><div><label>类型</label><select name="type"><option value="https">HTTPS</option><option value="http">HTTP</option><option value="tcp">TCP</option><option value="ping">Ping</option></select></div></div><label>目标（网址、IP 或 host:port）</label><input name="target" required><label>检测间隔（秒，15–3600）</label><input name="interval" type="number" min="15" max="3600" value="60"><button>添加监控</button></form></section><section class="card"><h2>监控列表</h2><table><tr><th>名称</th><th>目标</th><th>状态</th><th>操作</th></tr>${m.map((v:any)=>`<tr><td>${esc(v.name)}</td><td>${esc(v.target)}</td><td>${esc(v.last_status)}</td><td><form class="inline" method="post" action="/monitors/toggle"><input type="hidden" name="id" value="${v.id}"><button class="secondary">启停</button></form> <form class="inline" method="post" action="/monitors/delete" onsubmit="return confirm('确定删除？')"><input type="hidden" name="id" value="${v.id}"><button class="danger">删除</button></form></td></tr>`).join("")}</table></section>`);
   }
   if(path==="/monitors/add" && method==="POST") {
    const f=await req.formData(), name=String(f.get("name")||""), type=String(f.get("type")||"https"), target=String(f.get("target")||""), interval=Math.max(15,Math.min(3600,Number(f.get("interval")||60)));
    if(!["http","https","tcp","ping"].includes(type)||!name||!target) return new Response("Invalid input",{status:400});
    await sql`INSERT INTO monitors(name,type,target,interval) VALUES(${name},${type},${target},${interval})`; return redirect("/monitors");
   }
   if(path==="/monitors/toggle" && method==="POST") { const f=await req.formData(),id=Number(f.get("id")); await sql`UPDATE monitors SET enabled=NOT enabled WHERE id=${id}`; return redirect("/monitors"); }
   if(path==="/monitors/delete" && method==="POST") { const f=await req.formData(),id=Number(f.get("id")); await sql`DELETE FROM monitors WHERE id=${id}`; return redirect("/monitors"); }
   if(path.startsWith("/monitor/")) {
    const id=Number(path.split("/")[2]), m=await sql`SELECT * FROM monitors WHERE id=${id}`;
    if(!m.length) return new Response("Not found",{status:404});
    const h=await sql`SELECT * FROM checks WHERE monitor_id=${id} ORDER BY checked_at DESC LIMIT 100`;
    return page("监控详情",`<section class="card"><h2>${esc(m[0].name)}</h2><p>${esc(m[0].target)}</p><p>状态：${esc(m[0].last_status)}　延迟：${m[0].last_latency??"-"} ms　SSL剩余：${m[0].ssl_days??"-"} 天</p><canvas id="chart"></canvas><script>new Chart(document.getElementById('chart'),{type:'line',data:{labels:${JSON.stringify(h.map((v:any)=>new Date(v.checked_at).toLocaleString()).reverse())},datasets:[{label:'响应时间 ms',data:${JSON.stringify(h.map((v:any)=>v.latency).reverse())}}]}})</script><h2>最近检测记录</h2><table><tr><th>时间</th><th>状态</th><th>延迟</th><th>结果</th></tr>${h.map((v:any)=>`<tr><td>${esc(v.checked_at)}</td><td>${esc(v.status)}</td><td>${v.latency??"-"}</td><td>${esc(v.message)}</td></tr>`).join("")}</table></section>`);
   }
   if(path==="/settings" && method==="GET") return page("设置",`<section class="card"><h2>修改管理员密码</h2><form method="post"><label>当前密码</label><input type="password" name="old" required><label>新密码（至少 10 位）</label><input type="password" name="next" minlength="10" required><button>保存密码</button></form></section>`);
   if(path==="/settings" && method==="POST") {
    const f=await req.formData(),old=String(f.get("old")||""),next=String(f.get("next")||"");
    const rows=await sql`SELECT * FROM users WHERE id=${user.id}`;
    if(!await Bun.password.verify(old,rows[0].password_hash)||next.length<10) return new Response("密码错误或新密码太短",{status:400});
    await sql`UPDATE users SET password_hash=${await Bun.password.hash(next,{algorithm:"argon2id"})} WHERE id=${user.id}`;
    await sql`DELETE FROM sessions WHERE user_id=${user.id}`;
    return redirect("/login");
   }
   return new Response("Not found",{status:404});
  } catch(e) {
   console.error(e);
   return new Response("Internal Server Error",{status:500});
  }
 }
});
console.log(`PyMonitor listening on ${PORT}`);
