const el=id=>document.getElementById(id);
const plan={free:"免费版",pro:"专业版",business:"企业版"};
const date=t=>t?new Date(t).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false}):"—";
let page=0,query="",current,busy=false;
function add(parent,tag,text){
  const node=document.createElement(tag);
  node.textContent=text;
  parent.append(node);
  return node;
}
async function api(action,data={}){
  const r=await fetch("/ops",{method:"POST",headers:{"Content-Type":"application/json","X-LMP-Ops":"1"},body:JSON.stringify({action,...data})});
  if(!r.ok)throw Error(r.status===409?"资料已更新，请重新打开用户详情。":r.status===400?"请检查输入。":"操作失败，请检查后台连接并刷新。");
  return r.json();
}
function report(e){el(el("detail").open?"error":"notice").textContent=e.message}
function logs(id,rows){
  const target=el(id);
  target.textContent=rows.length?"":"暂无记录";
  for(const row of rows){
    const p=add(target,"p","");
    add(p,"time",date(row.at)+"  "+(row.uid||"")+"  ");
    const [prefix,op,...rest]=row.event.split(" ");
    const label={disable:"封禁",enable:"解封",revoke:"退出全部登录",unbind:"解绑",plan:"设置会员"}[op];
    add(p,"span",prefix==="ops"&&label?label+" "+(op==="plan"?plan[rest[0]]+" → "+plan[rest[2]]+"  "+date(Number(rest[3])):rest.join(" ")):row.event);
  }
}
async function load(){
  const data=await api("overview",{page,query});
  el("notice").textContent="";
  el("stats").replaceChildren();
  for(const [key,title] of Object.entries({total:"注册用户",fresh:"今日新增",members:"有效会员",ending:"7 天内到期",devices:"绑定设备",blocked:"已封禁"}))
    add(add(el("stats"),"article",title),"strong",data.stats[key]);
  el("users").replaceChildren();
  for(const u of data.users){
    const tr=add(el("users"),"tr","");
    for(const value of [u.id.slice(0,8),u.provider,date(u.created),plan[u.plan],u.plan==="free"?"—":date(u.expires),u.devices,u.disabled?"已封禁":"正常"])add(tr,"td",value);
    add(add(tr,"td",""),"button","管理").onclick=()=>openUser(u.id).catch(report);
  }
  if(!data.users.length)add(add(el("users"),"tr",""),"td","无匹配用户").colSpan=8;
  el("page").textContent="第 "+(page+1)+" 页";
  el("prev").disabled=!page;
  el("next").disabled=!data.more;
  logs("recent",data.events);
}
async function openUser(id){
  const data=await api("detail",{id});
  current=data.user;
  el("error").textContent="";
  el("info").textContent=id+" · "+(current.disabled?"已封禁":"正常")+" · 原到期时间 "+date(current.expires);
  el("plan").value=current.expires>Date.now()?current.plan:"free";
  el("days").disabled=el("plan").value==="free";
  el("toggle").textContent=current.disabled?"解封账号":"封禁并退出全部登录";
  el("devices").textContent=data.devices.length?"":"暂无绑定设备";
  for(const d of data.devices){
    const line=add(el("devices"),"p",d.label+" · "+(d.online?"账号页在线":"离线")+" · "+date(d.seen)+" ");
    const btn=add(line,"button","解绑");
    btn.className="warn";
    btn.onclick=()=>change("unbind","解绑 "+d.label+" 并退出关联登录",d.id);
  }
  logs("logs",data.logs);
  if(!el("detail").open)el("detail").showModal();
}
async function change(action,title,device){
  if(busy || !confirm("用户 "+current.id+"\n确定"+title+"？"))return;
  busy=true;
  const id=current.id;
  try{
    await api(action,{id,previous:{...current,device},plan:el("plan").value,days:Number(el("days").value)});
    await load();
    if(el("detail").open && current.id===id)await openUser(id);
    el("notice").textContent="已完成"+title;
  }catch(e){report(e)}finally{busy=false}
}
el("plan").onchange=()=>el("days").disabled=el("plan").value==="free";
el("save").onclick=()=>{
  const p=el("plan").value;
  if(p!=="free" && (!el("days").value || !el("days").reportValidity()))return;
  change("plan","改为"+plan[p]+(p==="free"?"并取消剩余会员期":"，从现在起 "+el("days").value+" 天，覆盖原有效期"));
};
el("toggle").onclick=()=>change(current.disabled?"enable":"disable",el("toggle").textContent);
el("revoke").onclick=()=>change("revoke","退出全部登录");
el("close").onclick=()=>el("detail").close();
el("search").onclick=()=>{query=el("query").value;page=0;load().catch(report)};
el("query").onkeydown=e=>{if(e.key==="Enter")el("search").click()};
el("reset").onclick=()=>{el("query").value="";el("search").click()};
el("next").onclick=()=>{page++;load().catch(report)};
el("prev").onclick=()=>{page--;load().catch(report)};
load().catch(report);

