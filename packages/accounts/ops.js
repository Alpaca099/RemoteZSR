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
  for(const [key,title] of Object.entries({total:"注册用户",fresh:"今日新增",members:"有效会员",ending:"7 天内到期",devices:"绑定设备",blocked:"已封禁",desktop:"已绑电脑",mobile:"已绑手机",recent:"近90秒活跃设备"}))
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
    const line=add(el("devices"),"p",({desktop:"电脑",mobile:"手机"}[d.kind]??"未知设备")+" · "+d.label+" · "+(d.online?"近90秒活跃":"近期无心跳")+" · "+date(d.seen)+" ");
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


let offset=0;
async function showInvites(){
  const rows=await api("invites",{offset});
  el("codes").replaceChildren();
  el("older").disabled=!offset;
  el("newer").disabled=rows.length<25;
  for(const r of rows){
    const tr=add(el("codes"),"tr","");
    const active=!r.used&&!r.revoked&&r.expires>Date.now();
    for(const value of [r.tail,r.used?"已注册":r.revoked?"已撤销":!active?"已过期":r.bound?"待登录":"可兑换",date(r.expires),r.used||"—"])add(tr,"td",value);
    const cell=add(tr,"td","");
    if(active)add(cell,"button","撤销").onclick=async()=>{
      if(!confirm("撤销尾号 "+r.tail+" 的邀请码？"))return;
      try{await api("cancelInvite",{id:r.id});if(el("invitation").dataset.id===r.id){el("invitation").textContent="";el("copyInvite").disabled=true}await showInvites()}catch(e){report(e)}
    };
  }
}
el("issue").onclick=async()=>{
  el("issue").disabled=true;
  try{
    const {code,id}=await api("issue");
    el("invitation").dataset.id=id;
    el("invitation").textContent="欢迎参加 LMP 内测！请在 https://api.letmeplay.cn:8446/beta 用邮箱兑换邀请码 "+code+" ，并在发码后 7 天内用该邮箱登录客户端。";
    el("copyInvite").disabled=false;
    el("copyInvite").textContent="复制邀请文案";
    offset=0;await showInvites();
  }catch(e){report(e)}finally{el("issue").disabled=false}
};
el("copyInvite").onclick=()=>navigator.clipboard.writeText(el("invitation").textContent).then(()=>el("copyInvite").textContent="已复制").catch(()=>report(Error("请手动复制文案")));
for(const [id,step] of [["older",-25],["newer",25],["refreshInvite",0]])el(id).onclick=()=>{offset=Math.max(0,offset+step);showInvites().catch(report)};
showInvites().catch(report);

const platformName=p=>p==="windows"?"Windows":"Android";
async function refreshVersions(){
  const {rows,stats}=await api("releases");
  const select=el("candidate");
  select.replaceChildren();el("versions").replaceChildren();
  for(const row of rows){
    const title=platformName(row.platform)+" "+row.version;
    add(select,"option",title).value=row.id;
    const tr=add(el("versions"),"tr","");
    const cell=add(tr,"td",title);
    const details=add(cell,"details","");
    add(details,"summary","说明与校验");
    add(details,"p",row.notes);add(details,"small",row.sha256);
    add(tr,"td",row.published?date(row.published):"未发布");
    add(tr,"td",(row.recipient?"指定用户 "+row.recipient:row.rollout+"%")+(row.mandatory?" · 强制":""));
    add(tr,"td",String(row.downloads));
    add(tr,"td",row.expected?row.upgraded+"/"+row.expected+" · "+Math.round(row.upgraded*100/row.expected)+"%":"—");
    const ops=add(tr,"td","");
    if(row.published)add(ops,"button","撤回").onclick=async()=>{
      if(confirm("撤回 "+title+"？"))try{await api("withdrawRelease",{id:row.id});await refreshVersions()}catch(e){report(e)}
    };
  }
  select.onchange=()=>{
    const row=rows.find(x=>x.id===select.value);
    el("notes").value=row?.notes||"";el("audience").value="";
    el("mandatory").checked=false;el("percent").value="100";
  };
  select.onchange();
  el("distribution").textContent=stats.map(s=>platformName(s.platform)+" "+s.version+" · "+s.total+" 人（版本变化 "+s.changed+" 人）").join(" / ")||"暂无上报";
}
el("publish").onclick=async()=>{
  const id=el("candidate").value,notes=el("notes").value.trim(),email=el("audience").value.trim(),rollout=Number(el("percent").value),mandatory=el("mandatory").checked;
  if(!id||!notes||((email||mandatory)&&rollout!==100))return report(Error("请选择版本并填写说明，定向或强制升级需将比例设为 100%。"));
  if(!confirm("发布 "+el("candidate").selectedOptions[0].textContent+" 至 "+(email||rollout+"% 用户")+(mandatory?"，限制低版本远程控制":"")+"？"))return;
  try{await api("publishRelease",{id,notes,email,rollout,mandatory});await refreshVersions()}catch(e){report(e)}
};
el("upload").onclick=async()=>{
  const file=el("binary").files[0],status=el("uploadStatus");
  const match=/^LMP-(Setup|Beta)-(\d+\.\d+\.\d+)-(x64\.exe|arm64\.apk)$/.exec(file?.name||"");
  if(!match||((match[1]==="Setup")!==(match[3]==="x64.exe"))||file.size>524288000){status.textContent="请核对文件名和大小（最大 500 MiB）。";return}
  el("upload").disabled=true;
  try{
    status.textContent="计算 SHA-256…";
    const digest=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
    const sha=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,"0")).join("");
    await new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();xhr.open("POST","/upload");
      for(const [k,v] of Object.entries({"X-LMP-Ops":"1","Content-Type":"application/octet-stream","X-Version":match[2],"X-Platform":match[1]==="Setup"?"windows":"android","X-Sha256":sha}))xhr.setRequestHeader(k,v);
      xhr.upload.onprogress=e=>status.textContent="上传中 "+Math.floor(e.loaded/file.size*100)+"%";
      xhr.onerror=reject;xhr.onload=()=>xhr.status===200?resolve():reject();xhr.send(file);
    });
    status.textContent="校验通过，已保存草稿。";await refreshVersions();
  }catch{status.textContent="上传失败，请检查连接、文件格式和版本号是否重复。"}finally{el("upload").disabled=false}
};
el("reloadVersions").onclick=()=>refreshVersions().catch(report);
refreshVersions().catch(report);
