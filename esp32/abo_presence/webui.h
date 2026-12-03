#pragma once
// 管理网页（单文件）
static const char INDEX_HTML[] PROGMEM = R"rawliteral(<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0b0f1a">
<title>阿波在家</title>
<style>
:root{--bg:#0b0f1a;--card:rgba(255,255,255,.06);--line:rgba(255,255,255,.10);--txt:#e9eefb;--sub:#8f9ab3;--acc:#5b8cff;--ok:#34d399;--warn:#fbbf24;--bad:#f87171}
*{box-sizing:border-box}
body{margin:0;font:15px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--txt);background:var(--bg);min-height:100vh}
body:before{content:"";position:fixed;inset:-20%;z-index:-1;background:radial-gradient(40% 35% at 20% 10%,rgba(91,140,255,.28),transparent 70%),radial-gradient(35% 30% at 90% 30%,rgba(52,211,153,.16),transparent 70%),radial-gradient(40% 40% at 50% 100%,rgba(168,85,247,.16),transparent 70%)}
.wrap{max-width:720px;margin:0 auto;padding:20px 14px 60px}
h1{font-size:24px;margin:6px 2px 2px;letter-spacing:.5px}
.meta{color:var(--sub);font-size:12px;margin:0 2px 14px}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px}
.chip{font-size:12px;padding:4px 10px;border-radius:99px;background:var(--card);border:1px solid var(--line);color:var(--sub)}
.chip.ok{color:var(--ok)}.chip.bad{color:var(--bad)}.chip.warn{color:var(--warn)}
.card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:16px;margin-bottom:14px;backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px)}
.card h2{font-size:15px;margin:0 0 12px;color:var(--sub);font-weight:600}
.row{display:flex;align-items:center;justify-content:space-between;gap:10px}
.big{font-size:22px;font-weight:700}
.badge{font-size:12px;padding:3px 10px;border-radius:99px;font-weight:600}
.home{background:rgba(52,211,153,.15);color:var(--ok)}.away{background:rgba(143,154,179,.15);color:var(--sub)}
.dev{display:flex;align-items:center;gap:10px;padding:10px 0;border-top:1px solid var(--line)}
.dev:first-of-type{border-top:0}
.ico{width:34px;height:34px;border-radius:10px;display:grid;place-items:center;background:rgba(255,255,255,.06);font-size:18px;flex:none}
.dot{width:8px;height:8px;border-radius:50%;background:#55607a;flex:none}.dot.on{background:var(--ok);box-shadow:0 0 8px var(--ok)}
.grow{flex:1;min-width:0}.small{font-size:12px;color:var(--sub)}
.name{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
button,.btn{appearance:none;border:1px solid var(--line);background:rgba(255,255,255,.07);color:var(--txt);border-radius:11px;padding:8px 12px;font:inherit;font-size:13px;cursor:pointer}
button.pri{background:var(--acc);border-color:transparent;color:#fff}
button.danger{color:var(--bad)}
button.link{background:none;border:0;padding:4px 6px;color:var(--sub)}
.actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.sw{position:relative;width:50px;height:30px;flex:none}
.sw input{display:none}.sw span{position:absolute;inset:0;border-radius:99px;background:#39435a;transition:.2s}
.sw span:after{content:"";position:absolute;left:3px;top:3px;width:24px;height:24px;border-radius:50%;background:#fff;transition:.2s}
.sw input:checked+span{background:var(--ok)}.sw input:checked+span:after{transform:translateX(20px)}
label.f{display:block;margin:10px 0 4px;font-size:12px;color:var(--sub)}
input[type=text],input[type=number],input[type=password],select{width:100%;padding:10px 12px;border-radius:11px;border:1px solid var(--line);background:rgba(0,0,0,.25);color:var(--txt);font:inherit}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}
.code{font:600 26px/1.2 ui-monospace,Menlo,monospace;letter-spacing:3px}
.mask{position:fixed;inset:0;background:rgba(0,0,0,.55);display:none;align-items:flex-end;justify-content:center;z-index:9}
.mask.show{display:flex}
.sheet{width:100%;max-width:560px;background:#141a2b;border:1px solid var(--line);border-radius:20px 20px 0 0;padding:18px 16px 26px;max-height:88vh;overflow:auto}
@media(min-width:600px){.mask{align-items:center}.sheet{border-radius:20px}}
.sheet h3{margin:0 0 6px}
.steps{margin:10px 0 0;padding-left:18px;color:var(--sub);font-size:13px}
.steps b{color:var(--txt)}
.count{font-size:40px;font-weight:700;text-align:center;margin:8px 0}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#1e2740;border:1px solid var(--line);padding:10px 16px;border-radius:12px;display:none;z-index:10}
.hint{font-size:12px;color:var(--sub);margin-top:8px}
</style></head><body><div class="wrap">
<h1>阿波在家</h1>
<div class="meta" id="meta">连接中…</div>
<div class="chips" id="chips"></div>

<div class="card">
  <div class="row"><div><div class="small">家里</div><div class="big" id="anyone">—</div></div>
  <div class="row" style="gap:10px"><span class="small">小爱播报</span><label class="sw"><input type="checkbox" id="xiaoai" onchange="setXiaoai(this.checked)"><span></span></label></div></div>
</div>

<div id="people"></div>
<div class="actions" style="margin:-4px 0 14px"><button onclick="editPerson()">＋ 添加成员</button></div>

<div class="card"><h2>HomeKit</h2>
  <div class="row"><div><div class="small">配对码（家庭 App → 添加配件 → 更多选项）</div><div class="code" id="code">382-91-746</div></div><span class="badge" id="hkst">—</span></div>
  <div class="hint">加入时提示「未认证配件」点「仍然添加」。新增或删除成员后会自动重启，家庭 App 里会自动多出 / 少掉对应开关。每台录入的设备也会单独有一个传感器（例如「阿波的手表」），录入后自动出现。</div>
</div>

<div class="card"><h2>设置</h2>
  <div class="grid2">
    <div><label class="f">离家判定（秒）</label><input type="number" id="s_away" min="0" max="3600"></div>
    <div><label class="f">最弱信号（dBm）</label><input type="number" id="s_rssi" min="-110" max="-30"></div>
  </div>
  <div class="grid2">
    <div><label class="f">MQTT 地址</label><input type="text" id="s_mh" placeholder="192.168.31.2"></div>
    <div><label class="f">端口</label><input type="number" id="s_mp"></div>
    <div><label class="f">用户名</label><input type="text" id="s_mu" autocomplete="off"></div>
    <div><label class="f">密码</label><input type="password" id="s_mw" placeholder="不改留空" autocomplete="new-password"></div>
  </div>
  <label class="f">主题前缀</label><input type="text" id="s_pre">
  <div class="grid2">
    <div><label class="f">指示灯亮度（0 = 平时不亮）</label><input type="number" id="s_lb" min="0" max="100"></div>
    <div><label class="f">指示灯引脚</label><input type="number" id="s_lp" min="0" max="48"></div>
  </div>
  <label class="f">网页密码（用户名 admin，留空不改；填一个空格 = 取消密码）</label><input type="password" id="s_wp" autocomplete="new-password">
  <div class="actions"><button class="pri" onclick="saveSettings()">保存设置</button></div>
</div>

<div class="card"><h2>系统</h2>
  <div class="small" id="sys">—</div>
  <div class="actions">
    <button onclick="act('restart','确定重启？')">重启</button>
    <button onclick="act('wifireset','清除 Wi-Fi 后会重新开热点 ABO-Setup 让你配网，确定？')">重新配网</button>
    <button class="danger" onclick="act('unpair','解除后家庭 App 里的配件会失效，需要重新添加，确定？')">解除 HomeKit 配对</button>
  </div>
  <label class="f">固件升级（选择 .bin 文件）</label>
  <input type="file" id="fw" accept=".bin" style="width:100%;color:var(--sub)">
  <div class="actions"><button onclick="upload()">上传并升级</button><span class="small" id="upst"></span></div>
</div>
</div>

<div class="mask" id="mask" onclick="if(event.target===this)closeSheet()"><div class="sheet" id="sheet"></div></div>
<div class="toast" id="toast"></div>

<script>
let S=null,timer=null;
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const typeIco={watch:'⌚',phone:'📱',other:'🔹'},typeTxt={watch:'手表',phone:'手机',other:'其他'};
function toast(t){const e=$('toast');e.textContent=t;e.style.display='block';clearTimeout(e._t);e._t=setTimeout(()=>e.style.display='none',2600)}
async function api(path,body){const r=await fetch('/api/'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json().catch(()=>({ok:false,msg:'返回异常'}));if(j.msg)toast(j.msg);return j}
function ago(s){if(s<0)return'未检测到';if(s<60)return s+'秒前';if(s<3600)return Math.floor(s/60)+'分钟前';return Math.floor(s/3600)+'小时前'}
function up(s){const d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);return(d?d+'天':'')+h+'小时'+m+'分'}
let settingsLoaded=false;
async function load(){
  try{S=await api('state')}catch(e){$('meta').textContent='连不上设备…';return}
  $('meta').textContent=`${S.ip} · 固件 ${S.v} · 已运行 ${up(S.up)}`;
  const c=[];
  c.push(`<span class="chip ${S.wrssi>-70?'ok':'warn'}">Wi-Fi ${S.wrssi} dBm</span>`);
  c.push(S.mqtt.host?`<span class="chip ${S.mqtt.on?'ok':'bad'}">MQTT ${S.mqtt.on?'已连接':'未连接'}</span>`:`<span class="chip warn">MQTT 未设置</span>`);
  c.push(`<span class="chip ${S.hk.paired?'ok':'warn'}">HomeKit ${S.hk.paired?'已配对':'待配对'}</span>`);
  c.push(`<span class="chip">蓝牙广播 ${S.adv} · 私有地址 ${S.rpa} · 认出 ${S.hit}</span>`);
  $('chips').innerHTML=c.join('');
  $('anyone').textContent=S.anyone?'有人在家':'没人在家';
  $('anyone').style.color=S.anyone?'var(--ok)':'var(--sub)';
  $('xiaoai').checked=S.xiaoai;
  $('hkst').textContent=S.hk.paired?'已配对':'待配对';$('hkst').className='badge '+(S.hk.paired?'home':'away');
  $('code').textContent=S.hk.code;
  $('sys').textContent=`节点 ${S.node} · 可用内存 ${Math.round(S.heap/1024)} KB · PSRAM ${Math.round(S.psram/1024)} KB · 已存设备 ${S.devices.length}/${S.maxdev} · 启动原因 ${S.rst} · Wi-Fi 断开 ${S.drops} 次${S.drops?'（原因 '+S.reason+'）':''} · 看门狗重连 ${S.kicks} 次`;
  let h='';
  for(const p of S.people){
    const devs=S.devices.filter(d=>d.person===p.id);
    h+=`<div class="card"><div class="row"><div class="grow"><div class="name" style="font-size:17px">${esc(p.name)}</div><div class="small">${p.rule===0?'以手表为准':'任一设备在家都算'}</div></div><span class="badge ${p.home?'home':'away'}">${p.home?'在家':'不在家'}</span></div><div style="margin-top:8px">`;
    if(!devs.length)h+=`<div class="small" style="padding:8px 0">还没有录入设备</div>`;
    for(const d of devs){
      const w=d.ip?(d.wifi===null?'Wi-Fi 等待 TR3000':`Wi-Fi ${d.wifi?'在线':'离线'}`):'';
      h+=`<div class="dev"><div class="ico">${typeIco[d.type]}</div><div class="grow"><div class="name">${esc(d.name)}</div><div class="small">蓝牙 ${d.age<0?'未检测到':d.rssi+' dBm · '+ago(d.age)}${w?' · '+w:''}${d.zone&&S.zones?' · 在'+esc((S.zones.find(z=>z.id===d.zone)||{}).name||''):''}</div></div><span class="dot ${d.here?'on':''}"></span><button class="link" onclick="editDevice(${d.id})">编辑</button></div>`;
    }
    h+=`</div><div class="actions"><button class="pri" onclick="enroll(${p.id})">录入设备</button><button onclick="manualDevice(${p.id})">手动填 IRK</button><button onclick="editPerson(${p.id})">编辑</button><button class="danger" onclick="delPerson(${p.id})">删除</button></div></div>`;
  }
  $('people').innerHTML=h;
  if(!settingsLoaded){settingsLoaded=true;const s=S.s;$('s_away').value=s.away;$('s_rssi').value=s.rssi;$('s_mh').value=s.mh;$('s_mp').value=s.mp;$('s_mu').value=s.mu;$('s_pre').value=s.pre;$('s_lb').value=s.lb;$('s_lp').value=s.lp;$('s_mw').placeholder=s.mwset?'已设置，不改留空':'未设置'}
  if(S.enroll.on||sheetMode==='enroll')renderEnroll();
}
let sheetMode='';
function openSheet(html,mode){sheetMode=mode||'';$('sheet').innerHTML=html;$('mask').classList.add('show')}
function closeSheet(){$('mask').classList.remove('show');sheetMode=''}
function editPerson(id){
  const p=id?S.people.find(x=>x.id===id):{name:'',rule:0};
  openSheet(`<h3>${id?'编辑成员':'添加成员'}</h3><label class="f">名字</label><input type="text" id="pn" value="${esc(p.name)}" maxlength="16">
  <label class="f">判断规则</label><select id="pr"><option value="0">以手表为准（手机留在家里不会误判）</option><option value="1">任一设备在家都算</option></select>
  <div class="hint">${id?'改名后家庭 App 里的名字不会自动变，可以在家庭 App 里手动改。':'添加后设备会自动重启，家庭 App 里会多出「名字在家」开关和传感器。'}</div>
  <div class="actions"><button class="pri" onclick="savePerson(${id||0})">保存</button><button onclick="closeSheet()">取消</button></div>`);
  $('pr').value=p.rule;
}
async function savePerson(id){const name=$('pn').value.trim();if(!name)return toast('请填名字');const j=await api('person',{id,name,rule:+$('pr').value});if(j.ok){closeSheet();load()}}
async function delPerson(id){const p=S.people.find(x=>x.id===id);if(!confirm(`删除「${p.name}」和他的所有设备？设备会自动重启。`))return;await api('person/del',{id});load()}
function enroll(pid){
  const p=S.people.find(x=>x.id===pid);
  openSheet(`<h3>给「${esc(p.name)}」录入设备</h3><label class="f">设备类型</label><select id="et"><option value="watch">手表</option><option value="phone">手机</option><option value="other">其他</option></select>
  <label class="f">名字（可不填）</label><input type="text" id="en" placeholder="例如：Apple Watch" maxlength="20">
  <div class="actions"><button class="pri" onclick="startEnroll(${pid})">开始录入</button><button onclick="closeSheet()">取消</button></div>`,'enroll-pre');
}
async function startEnroll(pid){const j=await api('enroll',{person:pid,type:$('et').value,name:$('en').value.trim()});if(j.ok){sheetMode='enroll';await load()}}
function renderEnroll(){
  const e=S.enroll;
  if(sheetMode!=='enroll'){openSheet('','enroll')}
  const p=S.people.find(x=>x.id===e.person);
  let html=`<h3>录入中${p?'：'+esc(p.name):''}</h3>`;
  if(e.on){
    html+=`<div class="count">${e.left}s</div>
    <ol class="steps">${e.type==='phone'?`<li>打开 iPhone <b>设置 → 蓝牙</b></li><li>在「其他设备」里找到 <b>阿波在家</b>，点它</li><li>弹出配对请求点 <b>配对</b></li><li>如果列表里没有：装免费 App <b>nRF Connect</b>，扫描后连接「阿波在家」，同样会弹配对</li>`:`<li>在手表上打开 <b>设置 → 蓝牙</b></li><li>在「健康设备」里找到 <b>阿波在家</b>，点它</li><li>弹出配对请求点 <b>配对</b></li><li>30 秒没出现：把手表蓝牙关了再开</li>`}</ol>
    <div class="hint">录好后到设备蓝牙列表里把「阿波在家」<b>忽略</b>掉即可，不影响检测。</div>
    <div class="actions"><button class="danger" onclick="api('enroll/cancel',{}).then(load)">取消录入</button></div>`;
  }else{
    html+=`<p>${esc(e.result||'已结束')}</p><div class="actions"><button class="pri" onclick="closeSheet()">好的</button></div>`;
  }
  $('sheet').innerHTML=html;
}
function manualDevice(pid){
  openSheet(`<h3>手动填 IRK</h3><label class="f">设备类型</label><select id="mt"><option value="watch">手表</option><option value="phone">手机</option><option value="other">其他</option></select>
  <label class="f">名字</label><input type="text" id="mn" maxlength="20"><label class="f">IRK（32 位十六进制，或 Mac 钥匙串里的 base64）</label><input type="text" id="mk" autocomplete="off">
  <div class="hint">字节顺序不用管，第一次检测到时会自动纠正。</div>
  <div class="actions"><button class="pri" onclick="saveManual(${pid})">保存</button><button onclick="closeSheet()">取消</button></div>`);
}
async function saveManual(pid){const j=await api('device',{id:0,person:pid,type:$('mt').value,name:$('mn').value.trim(),irk:$('mk').value.trim()});if(j.ok){closeSheet();load()}}
function editDevice(id){
  const d=S.devices.find(x=>x.id===id);
  const opts=S.people.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('');
  openSheet(`<h3>编辑设备</h3><label class="f">名字</label><input type="text" id="dn" value="${esc(d.name)}" maxlength="20">
  <label class="f">属于</label><select id="dp">${opts}</select>
  <label class="f">类型</label><select id="dt"><option value="watch">手表</option><option value="phone">手机</option><option value="other">其他</option></select>
  <label class="f">固定 IP（可选，给 TR3000 做 Wi-Fi 检测）</label><input type="text" id="di" value="${esc(d.ip)}" placeholder="例如 192.168.31.150">
  <div class="actions"><button class="pri" onclick="saveDevice(${id})">保存</button><button class="danger" onclick="delDevice(${id})">删除</button><button onclick="closeSheet()">取消</button></div>`);
  $('dp').value=d.person;$('dt').value=d.type;
}
async function saveDevice(id){const j=await api('device',{id,name:$('dn').value.trim(),person:+$('dp').value,type:$('dt').value,ip:$('di').value.trim()});if(j.ok){closeSheet();load()}}
async function delDevice(id){if(!confirm('删除这台设备？'))return;await api('device/del',{id});closeSheet();load()}
async function setXiaoai(on){await api('xiaoai',{on});load()}
async function saveSettings(){
  const b={away:+$('s_away').value,rssi:+$('s_rssi').value,mh:$('s_mh').value.trim(),mp:+$('s_mp').value,mu:$('s_mu').value.trim(),pre:$('s_pre').value.trim(),lb:+$('s_lb').value,lp:+$('s_lp').value};
  if($('s_mw').value)b.mw=$('s_mw').value;
  if($('s_wp').value)b.wp=$('s_wp').value===' '?'':$('s_wp').value;
  const j=await api('settings',b);if(j.ok){$('s_mw').value='';$('s_wp').value='';settingsLoaded=false;load()}
}
async function act(a,msg){if(!confirm(msg))return;await api(a,{})}
function upload(){
  const f=$('fw').files[0];if(!f)return toast('先选择固件文件');
  const fd=new FormData();fd.append('firmware',f,f.name);
  const x=new XMLHttpRequest();x.open('POST','/api/update');
  x.upload.onprogress=e=>{$('upst').textContent='上传 '+Math.round(e.loaded/e.total*100)+'%'};
  x.onload=()=>{$('upst').textContent=x.status===200&&x.responseText.includes('true')?'升级成功，正在重启…':'升级失败：'+x.responseText};
  x.onerror=()=>{$('upst').textContent='上传出错'};x.send(fd);
}
load();timer=setInterval(load,2000);
</script></body></html>)rawliteral";
