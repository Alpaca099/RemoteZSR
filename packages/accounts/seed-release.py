import hashlib,subprocess,json,pathlib
def ops(path,headers,content):
 args=["curl","-fsS","--unix-socket","/run/lmp-ops/admin.sock","http://127.0.0.1:13114/"+path,"-H","Origin: http://127.0.0.1:13114","-H","X-LMP-Ops: 1"]
 for k,v in headers.items():args+=["-H",k+": "+v]
 return json.loads(subprocess.check_output(args+["--data-binary",content]))
def api(**data):return ops("ops",{"Content-Type":"application/json"},json.dumps(data))
files=[("windows","LMP-Setup-0.23.0-x64.exe","c4274507de633ec9c61d6db3bd66c0f82038e49506f8a385a623a539baccc1a7"),("android","LMP-Beta-0.23.0-arm64.apk","00a5277314c4baf480ed33773e4e4909a63447d382b4a8e9720eea1417bc7b4b")]
for platform,name,sha in files:
 assert hashlib.sha256(pathlib.Path(name).read_bytes()).hexdigest()==sha
for platform,name,sha in files:
 rows=api(action="releases")["rows"]
 if not any(r["sha256"]==sha for r in rows):
  result=ops("upload",{"Content-Type":"application/octet-stream","X-Platform":platform,"X-Version":"0.23.0","X-Sha256":sha},"@"+name)
  assert result["sha256"]==sha
rows=api(action="releases")["rows"]
for platform,name,sha in files:
 row=next(r for r in rows if r["sha256"]==sha)
 if not row["published"]:
  print(platform,api(action="publishRelease",id=row["id"],rollout=100,notes="新增 LMP 内测更新通道。今后可在应用内检查新版、查看更新说明并下载更新。"))
