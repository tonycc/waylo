import subprocess,sys,time,collections,re
# 每秒记录全系统每个进程的累计 CPU；结束后按程序汇总，并给出每秒最忙的几个
cmd=sys.argv[1:]; p=subprocess.Popen(cmd); last={}; total=collections.Counter(); rows=[]; t0=time.time()
def sec(s):
    d=0
    if '-' in s: a,s=s.split('-'); d=int(a)
    v=0
    for x in s.split(':'): v=v*60+float(x)
    return v+d*86400
def name(c):
    c=c.strip(); m=re.search(r'--type=([\w-]+)',c); u=re.search(r'--utility-sub-type=([\w.]+)',c)
    if 'lectron' in c: return 'Electron '+((u.group(1).split('.')[-1] if u else m.group(1)) if m else '主进程')
    return c.split(' ')[0].split('/')[-1][:40]
first=True
while p.poll() is None:
    out=subprocess.run(['ps','-Axo','pid=,time=,command='],capture_output=True,text=True,errors='replace').stdout; now=collections.Counter()
    for l in out.splitlines():
        a=l.split(None,2)
        if len(a)<3: continue
        s=sec(a[1]); d=s-last.get(a[0],s if first else 0); last[a[0]]=s
        if d>0: now[name(a[2])]+=d
    first=False; total.update(now); rows.append((time.time()-t0,sum(now.values()),now.most_common(6))); time.sleep(1)
print('==== CPU 合计'); 
for k,v in total.most_common(22): print(f'{v:7.1f}s {k}')
print('==== 每秒')
for t,s,m in rows: print(f'{t:5.1f} 共{s:4.1f} '+' '.join(f'{k}:{v:.1f}' for k,v in m))
sys.exit(0)
