/* Port the ORIGINAL single-file app verbatim, with surgical patches:
   1. Postgres sync bridge (cloudPush/pullCloud) around load/save/saveNow
   2. NextAuth auto-login (window.__NA_USER__ injected per request)
   3. Discount toggle ₹ / % in the bill cart
   4. Owner-only link to the server-side Admin Dashboard
Every replacement asserts its expected occurrence count — a silent no-op fails the build. */
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "legacy", "DC_Ortho_Care_v4.1_original.html");
const OUT = path.join(__dirname, "..", "clinic-app.html");
let html = fs.readFileSync(SRC, "utf8");

function rep(oldStr, newStr, expect) {
  let n = 0;
  let idx = 0;
  while ((idx = html.indexOf(oldStr, idx)) !== -1) { n++; idx += oldStr.length; }
  if (n !== expect) {
    console.error(`PATCH FAIL: expected ${expect} occurrence(s), found ${n} for:\n${oldStr.slice(0, 120)}...`);
    process.exit(1);
  }
  html = html.split(oldStr).join(newStr);
}

/* ---- 1. cart: add disc mode fields (3 CART literals) ---- */
rep("disc:0,discReason:''", "disc:0,discMode:'rs',discPct:0,discReason:''", 3);

/* ---- 2. cartDisc helper ---- */
rep(
  "function drawCart(){",
  `function cartDisc(gross){
  if(CART.discMode==='pct'){return Math.min(R(gross*Math.min(100,Math.max(0,+CART.discPct||0))/100),gross);}
  return Math.min(R(CART.disc||0),gross);
}
function drawCart(){`,
  1
);

/* ---- 3. use it in drawCart + saveBill ---- */
rep(
  "const disc=Math.min(R(CART.disc||0),gross), net=R(gross-disc);",
  "const disc=cartDisc(gross), net=R(gross-disc);",
  1
);
rep(
  "const disc=Math.min(R(CART.disc||0),gross);",
  "const disc=cartDisc(gross);",
  1
);

/* ---- 4. discount row: ₹ / % toggle ---- */
rep(
  `'<div class="tot"><span>Discount</span><span><input type="number" min="0" value="'+(CART.disc||0)+'" oninput="CART.disc=+this.value;drawCart()" style="width:110px;text-align:right;padding:5px 8px"></span></div>'+`,
  `'<div class="tot"><span>Discount</span><span class="row" style="gap:6px;justify-content:flex-end">'+
     '<span class="pill'+(CART.discMode!=='pct'?' on':'')+'" onclick="CART.discMode=\\'rs\\';drawCart()">₹</span>'+
     '<span class="pill'+(CART.discMode==='pct'?' on':'')+'" onclick="CART.discMode=\\'pct\\';drawCart()">%</span>'+
     (CART.discMode==='pct'
       ?'<input type="number" min="0" max="100" value="'+(CART.discPct||0)+'" oninput="CART.discPct=+this.value;drawCart()" style="width:84px;text-align:right;padding:5px 8px"><span style="font-size:12px;color:var(--ink3)">%</span>'
       :'<input type="number" min="0" value="'+(CART.disc||0)+'" oninput="CART.disc=+this.value;drawCart()" style="width:110px;text-align:right;padding:5px 8px">')+
   '</span></div>'+
   (CART.discMode==='pct'&&(cartDisc(gross)>0)?'<div class="hint" style="text-align:right;margin-top:-4px">= '+money(cartDisc(gross))+' off</div>':'')+`,
  1
);

/* ---- 5. cloud bridge functions + boot changes ---- */
rep(
  "function saveNow(){clearTimeout(_saveT);try{localStorage.setItem(KEY,JSON.stringify(DB));}catch(e){}}",
  `function saveNow(){clearTimeout(_saveT);try{localStorage.setItem(KEY,JSON.stringify(DB));}catch(e){}cloudPush();}`,
  1
);
rep(
  `catch(e){toast('Could not save — browser storage full. Take a backup!','bad');}
},80);}`,
  `catch(e){toast('Could not save — browser storage full. Take a backup!','bad');}
  clearTimeout(window.__CLOUD_T);window.__CLOUD_T=setTimeout(cloudPush,900);
},80);}`,
  1
);
rep(
  "function boot(){\n  load();\n  if(DB.settings.pinLock!==false)lockScreen();",
  `function boot(){
  load();
  const na=window.__NA_USER__;
  if(na&&na.username){
    /* resolve the signed-in user only AFTER the central data is loaded, so
       staff records and their admin-granted permissions are available */
    pullCloud().then(function(){autoLogin(na);});
    return;
  }
  pullCloud();
  if(DB.settings.pinLock!==false)lockScreen();`,
  1
);
rep(
  "function boot2(){\n  const h=",
  "function boot2(){window.__IN__=true;\n  const h=",
  1
);
rep(
  "window.addEventListener('beforeunload',saveNow);",
  "window.addEventListener('beforeunload',function(){window.__BEACON__=true;saveNow();});\ndocument.addEventListener('visibilitychange',function(){if(document.visibilityState==='hidden'){window.__BEACON__=true;saveNow();}});",
  1
);
rep(
  "document.addEventListener('DOMContentLoaded',boot);",
  `/* ===== server sync bridge (PostgreSQL, versioned 3-way merge) ===== */
window.__CLOUD_READY__=false;window.__CLOUD_DIRTY__=false;
window.__BASE__=null;window.__CLEAN__=null;window.__SERVER_EMPTY__=false;window.__CONFLICTS__=0;
function cloudStatus(txt){const f=document.querySelector('#side .foot');if(f)f.innerHTML=txt;}
function adopt(doc,updated){
  DB=doc;migrate();
  try{localStorage.setItem(KEY,JSON.stringify(DB));}catch(e){}
  window.__BASE__=updated||null;
  window.__CLEAN__=JSON.stringify(DB);
}
/* three-way merge at array-item level: preserves both devices' work */
function merge3(cleanStr,local,server){
  const C=JSON.parse(cleanStr||'{}');
  const out=JSON.parse(JSON.stringify(server));
  ['patients','services','bills','expenses','vendors','stockItems','stockMoves','assets','staff','payruns','notes','log','doctors','visits'].forEach(function(k){
    const L=local[k]||[],S=server[k]||[],Cl=C[k]||[];
    const cMap={};Cl.forEach(function(x){cMap[x.id]=x;});
    const merged=[];
    S.forEach(function(si){
      const li=L.find(function(x){return x.id===si.id;});
      const ci=cMap[si.id];
      if(!li){
        if(!(ci&&JSON.stringify(si)===JSON.stringify(ci)))merged.push(si);
        return;
      }
      if(JSON.stringify(li)!==JSON.stringify(ci))merged.push(li);
      else merged.push(si);
    });
    L.forEach(function(li){
      if(!S.some(function(x){return x.id===li.id;}))merged.push(li);
    });
    out[k]=merged;
  });
  ['settings','counters'].forEach(function(k){
    const C2=C[k]||{},L2=local[k]||{},S2=server[k]||{};
    const m=Object.assign({},S2);
    Object.keys(L2).forEach(function(key){
      if(JSON.stringify(L2[key])!==JSON.stringify(C2[key]))m[key]=L2[key];
    });
    out[k]=m;
  });
  return out;
}
function onConflict(j){
  if(++window.__CONFLICTS__>3){adopt(j.doc,j.updatedAt);toast('Updated with the newest entries from another device','warn');return;}
  DB=merge3(window.__CLEAN__,DB,j.doc);
  window.__CLEAN__=JSON.stringify(DB);
  window.__BASE__=j.updatedAt;
}
async function doPull(mergeWithLocal){
  try{
    const r=await fetch('/api/state');if(!r.ok)return null;
    const j=await r.json();if(!j)return null;
    if(j.doc&&j.doc.settings){
      if(mergeWithLocal&&window.__CLEAN__!==null&&JSON.stringify(DB)!==window.__CLEAN__){
        DB=merge3(window.__CLEAN__,DB,j.doc);
      }else{DB=j.doc;}
      migrate();
      try{localStorage.setItem(KEY,JSON.stringify(DB));}catch(e){}
      window.__BASE__=j.updatedAt||null;
      window.__CLEAN__=JSON.stringify(DB);
    }else if(j){window.__SERVER_EMPTY__=true;}
    return j;
  }catch(e){return null;}
}
async function cloudPush(){
  if(!window.__CLOUD_READY__){window.__CLOUD_DIRTY__=true;return;}
  if(window.__BASE__===null&&!window.__SERVER_EMPTY__){window.__CLOUD_DIRTY__=true;await doPull(true);}
  if(JSON.stringify(DB)===window.__CLEAN__){window.__CLOUD_DIRTY__=false;return;} /* nothing new */
  try{
    let tries=0;
    while(tries<3){
      tries++;
      const beacon=window.__BEACON__&&!!navigator.sendBeacon;window.__BEACON__=false;
      const body=JSON.stringify({doc:DB,base:window.__BASE__});
      if(beacon){navigator.sendBeacon('/api/state',new Blob([body],{type:'application/json'}));window.__CLOUD_DIRTY__=false;return;}
      const r=await fetch('/api/state',{method:'PUT',headers:{'content-type':'application/json'},body:body,keepalive:true});
      if(r.status===409){
        const j=await r.json();
        if(++window.__CONFLICTS__>3){adopt(j.doc,j.updatedAt);toast('Updated with the newest entries from another device','warn');window.__CLOUD_DIRTY__=false;return;}
        DB=merge3(window.__CLEAN__,DB,j.doc);
        window.__CLEAN__=JSON.stringify(DB);
        window.__BASE__=j.updatedAt;
        continue; /* retry with the merged document */
      }
      if(!r.ok)throw 0;
      const j=await r.json();
      window.__CLOUD_FAILS=0;window.__CLOUD_DIRTY__=false;window.__CONFLICTS__=0;
      if(j&&j.updatedAt)window.__BASE__=j.updatedAt;
      window.__CLEAN__=JSON.stringify(DB);
      cloudStatus('Saved to server · '+new Date().toTimeString().slice(0,5)+'<br>Take a backup every Friday.');
      return;
    }
    if(window.__CONFLICTS__>3){toast('Another device is saving at the same moment — showing the newest version.','warn');}
  }catch(e){
    window.__CLOUD_FAILS=(window.__CLOUD_FAILS||0)+1;
    if(window.__CLOUD_FAILS===1)toast('Could not reach the server — your work is safe on this device and will sync automatically.','warn');
    cloudStatus('Offline — changes kept on this device,<br>will sync automatically.');
    window.__CLOUD_DIRTY__=true;
    setTimeout(function(){if(window.__CLOUD_DIRTY__&&window.__CLOUD_READY__)cloudPush();},5000);
  }finally{window.__BEACON__=false;}
}
async function pullCloud(){
  await doPull(false);
  window.__CLOUD_READY__=true;
  cloudStatus(window.__SERVER_EMPTY__?'Fresh start · central PostgreSQL':'Connected · central PostgreSQL<br>Take a backup every Friday.');
  if(window.__CLOUD_DIRTY__){window.__CLOUD_DIRTY__=false;cloudPush();}
  if(window.__IN__){try{nav();go(CUR);}catch(e){}}
}
async function cloudPullIfClean(){
  if(!window.__CLOUD_READY__)return;
  if(document.getElementById('mo')&&document.getElementById('mo').classList.contains('on'))return; /* never interrupt an open form */
  if(JSON.stringify(DB)!==window.__CLEAN__){cloudPush();return;} /* pending local work → push first */
  const j=await doPull(false);
  if(j&&j.updatedAt&&j.updatedAt!==window.__BASE__&&j.doc&&j.doc.settings){
    adopt(j.doc,j.updatedAt);
    if(window.__IN__){try{nav();go(CUR);}catch(e){}}
    toast('Updated with entries from another device','ok');
  }
}
setInterval(cloudPullIfClean,30000);
window.addEventListener('focus',cloudPullIfClean);
function autoLogin(na){
  const hit=allUsers().find(x=>String(x.user||'').trim().toUpperCase()===String(na.username).toUpperCase());
  if(hit){USER={id:hit.id,name:hit.name,role:hit.role,kind:hit.kind||'',perms:hit.perms};boot2();return;}
  if(DB.settings.pinLock!==false){lockScreen();return;}
  USER={id:'owner',name:DB.settings.ownerName||'Owner',role:'owner',perms:null};boot2();
}
window.__NA_USER__=__NA_USER_JSON__;
document.addEventListener('DOMContentLoaded',boot);`,
  1
);

/* ---- 6. owner-only Admin Dashboard link in the sidebar ---- */
rep(
  `+badge+'</div>';}).join('');`,
  `+badge+'</div>';}).join('')+(g[0]==='REVIEW'&&isOwner()?'<div class="navgrp">ADMIN</div><div class="navi" onclick="location.href=\\'/admin\\'"><span class="ic">📈</span>Admin Dashboard</div>':'');`,
  1
);

/* ---- 7. lock-screen footer text ---- */
rep(
  "Data is stored on this device only.</div>'",
  "Data is stored centrally · PostgreSQL.</div>'",
  1
);

/* ---- 8. sidebar footer text ---- */
rep(
  "Data stays in this browser.<br>Take a backup every Friday.",
  "Data stored centrally · PostgreSQL.<br>Take a backup every Friday.",
  1
);

/* ---- 9. sign out must also end the NextAuth session, not just reload ---- */
rep(
  "function signOut(){location.reload();}",
  `async function signOut(){
  try{
    const csrf=await fetch('/api/auth/csrf').then(r=>r.json());
    await fetch('/api/auth/signout',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({csrfToken:csrf.csrfToken,callbackUrl:'/login'})});
  }catch(e){}
  try{localStorage.removeItem(KEY);}catch(e){}
  location.href='/login';
}`,
  1
);

/* ---- 10. never display the default credentials on the hosted lock screen ---- */
rep(
  `      (dflt?'<div class="firsttime">First time on this device?<br>'+
        'Username <b>DCORTHO</b> &nbsp;·&nbsp; Password <b>DC@1234</b>'+
        '<button class="btn ghost sm" id="fillit" style="margin-top:9px">Fill it in for me</button></div>':'')+`,
  `      '<div class="firsttime">Sign in with your clinic account.<br>If you forgot it, ask the admin.</div>'+`,
  1
);
rep(
  `  if(dflt)$('#fillit').onclick=()=>{$('#uin').value='DCORTHO';$('#pin').value='DC@1234';$('#pinerr').textContent='';$('#signin').focus();};`,
  ``,
  1
);

/* ---- 11. Purchase entry: create a brand-new item inline ---- */
rep(
  `    '<div class="f"><label>Item</label><select id="pu_i">'+opt(DB.stockItems,'','id','name')+'</select></div>'+`,
  `    '<div class="f"><label>Item</label><select id="pu_i" onchange="puNewItem()">'+opt(DB.stockItems,'','id','name')+'<option value="__new">＋ New item — type the name below</option></select></div>'+
    '<div class="f" id="pu_ni_f" style="display:none"><label>New item name</label><input type="text" id="pu_ni" placeholder="e.g. Tab Paracetamol 500mg"></div>'+
    '<div class="f" id="pu_nu_f" style="display:none"><label>Unit (strip / bottle / no)</label><input type="text" id="pu_nu" value="no"></div>'+`,
  1
);
rep(
  `  $('#pu_ok').onclick=()=>{
    const itemId=$('#pu_i').value,q=R($('#pu_q').value),a=R($('#pu_a').value),d=$('#pu_d').value;`,
  `  $('#pu_ok').onclick=()=>{
    let itemId=$('#pu_i').value;
    if(itemId==='__new'){
      const nm=String($('#pu_ni').value||'').trim();
      if(!nm){toast('Type the new item name first','warn');return;}
      const o={id:uid(),name:nm,cat:'Medicines',unit:String($('#pu_nu').value||'').trim()||'no',rate:0,min:2,opening:0};
      DB.stockItems.push(o);itemId=o.id;
    }
    const q=R($('#pu_q').value),a=R($('#pu_a').value),d=$('#pu_d').value;`,
  1
);
rep(
  "function purchaseForm(){",
  `function puNewItem(){
  const nw=$('#pu_i').value==='__new';
  $('#pu_ni_f').style.display=nw?'':'none';
  $('#pu_nu_f').style.display=nw?'':'none';
  if(nw)setTimeout(function(){var e=$('#pu_ni');if(e)e.focus();},50);
}
function purchaseForm(){`,
  1
);

/* ---- 12. rx: show live stock, block out-of-stock medicines, cap quantities ---- */
rep(
  `    '<td style="width:17%;font-size:11.5px"><label style="margin:0;font-weight:600"><input type="checkbox" style="width:auto"'+(m.dispense?' checked':'')+' onchange="rxSet('+i+',\\'dispense\\',this.checked)"> Give from clinic</label></td>'+`,
  `    '<td style="width:17%;font-size:11.5px"><label style="margin:0;font-weight:600"><input type="checkbox" style="width:auto"'+(m.dispense?' checked':'')+' onchange="rxSet('+i+',\\'dispense\\',this.checked)"> Give from clinic</label>'+
    (function(){const it=DB.stockItems.find(function(x){return x.id===m.itemId;})||DB.stockItems.find(function(x){return x.name&&x.name.toLowerCase()===String(m.name||'').toLowerCase();});
      if(!it)return '';const q=stockQty(it.id);
      return '<div style="margin-top:2px;font-weight:700;font-size:11px;color:'+(q>0?'var(--ok)':'var(--bad)')+'">'+(q>0?(q+' '+esc(it.unit||'pcs')+' in stock'):'not in stock (0)')+'</div>';})()+'</td>'+`,
  1
);
rep(
  `function rxSet(i,k,val){const v=visitById(CV);v.meds[i][k]=val;
  if(k==='name'){const it=DB.stockItems.find(x=>x.name.toLowerCase()===String(val).toLowerCase());v.meds[i].itemId=it?it.id:'';}
  save();}`,
  `function rxSet(i,k,val){const v=visitById(CV);v.meds[i][k]=val;
  if(k==='name'){
    const it=DB.stockItems.find(x=>x.name.toLowerCase()===String(val).toLowerCase());
    if(it){
      const q=stockQty(it.id);
      if(q<=0){toast(it.name+' — not in stock ('+q+' '+(it.unit||'pcs')+' in clinic). Buy it first, or write it as an outside medicine.','bad');
        v.meds[i].name='';v.meds[i].itemId='';save();drawRx();return;}
      toast(it.name+': '+q+' '+(it.unit||'pcs')+' in stock','ok');
    }
    v.meds[i].itemId=it?it.id:'';
  }
  if(k==='qty'&&v.meds[i].dispense&&v.meds[i].itemId){
    const it2=DB.stockItems.find(x=>x.id===v.meds[i].itemId);
    if(it2){const q2=stockQty(it2.id);
      if((+val||0)>q2){v.meds[i].qty=q2;save();drawRx();
        toast('Only '+q2+' '+(it2.unit||'pcs')+' of '+it2.name+' in stock — quantity capped','warn');return;}}}
  if(k==='dispense'&&val&&v.meds[i].itemId){
    const it3=DB.stockItems.find(x=>x.id===v.meds[i].itemId);
    if(it3){const q3=stockQty(it3.id);
      if(q3<=0){v.meds[i].dispense=false;save();drawRx();
        toast(it3.name+' — not in stock ('+q3+' in clinic). "Give from clinic" unticked.','bad');return;}
      if((v.meds[i].qty||0)>q3){v.meds[i].qty=q3;save();drawRx();
        toast('Only '+q3+' '+(it3.unit||'pcs')+' in stock — quantity capped','warn');return;}}}
  save();}`,
  1
);

/* ---- 13. saveBill: never issue more dispensed stock than exists ---- */
rep(
  `  CART.lines.forEach(l=>{if(l.medItemId){const it=DB.stockItems.find(i=>i.id===l.medItemId);
    if(it)DB.stockMoves.push({id:uid(),date:CART.date,itemId:it.id,type:'out',qty:l.qty,rate:it.rate||0,
      ref:'Bill '+docs[0].no,note:'dispensed',auto:true,billId:docs[0].id});}});`,
  `  CART.lines.forEach(l=>{if(l.medItemId){const it=DB.stockItems.find(i=>i.id===l.medItemId);
    if(it){const have=stockQty(it.id),q=Math.min(l.qty,Math.max(0,have));
      if(q<l.qty)toast('Only '+Math.max(0,have)+' of '+it.name+' in stock — issued '+q+' to this bill','warn');
      if(q>0)DB.stockMoves.push({id:uid(),date:CART.date,itemId:it.id,type:'out',qty:q,rate:it.rate||0,
        ref:'Bill '+docs[0].no,note:'dispensed',auto:true,billId:docs[0].id});}}});`,
  1
);

/* ---- 16. all user-facing storage texts tell the truth (central PostgreSQL) ---- */
rep(
  "const APP_VERSION='4.1';",
  "const APP_VERSION='6.0';",
  1
);
rep(
  `'<div class="card pad"><h3>Backup — read this once</h3>'+`,
  `'<div class="card pad"><h3>Backup &amp; safety</h3>'+`,
  1
);
rep(
  `'<div class="alert w"><span>⚠</span><div>Right now everything lives inside <b>this browser on this computer</b>. Clear the browser data and it is gone. Until we host it properly on a server, take a backup every Friday and keep the file in Google Drive.</div></div>'+`,
  `'<div class="alert i"><span>●</span><div><b>Your data is saved automatically to the clinic\\'s central database</b> (PostgreSQL hosted on Railway) after every entry — every device that signs in sees the same books. This browser only keeps a temporary working copy, so clearing it is safe. Even so, download a backup every Friday and keep the file in Google Drive — belt and braces.</div></div>'+`,
  1
);
rep(
  `'<div class="hint" style="margin-top:8px">Data is written automatically after every entry. You are running <b>version '+APP_VERSION+'</b> — the sign-in screen shows this too, so you can always tell which file you opened.</div>'+`,
  `'<div class="hint" style="margin-top:8px">Everything is saved automatically to the central database after every entry — every signed-in device shares these books. You are running <b>version '+APP_VERSION+'</b>.</div>'+`,
  1
);
rep(
  `confirmBox('Erase everything?','Every patient, bill, expense and setting will be deleted from this browser. Take a backup first.',`,
  `confirmBox('Erase everything?','Every patient, bill, expense and setting will be deleted from the <b>central database</b> — for every device, not just this one. This cannot be recovered. Take a backup first.',`,
  1
);
rep(
  `$('#pinerr').textContent=userOk?'That password is wrong':'No such username on this device';`,
  `$('#pinerr').textContent=userOk?'That password is wrong':'No such username — ask the clinic admin';`,
  1
);
rep(
  "function recipeForm(sid){",
  `function delMove(id){
  if(!isOwner()){toast('Only the owner can remove entries','bad');return;}
  const m=DB.stockMoves.find(x=>x.id===id);if(!m)return;
  const it=DB.stockItems.find(i=>i.id===m.itemId)||{};
  confirmBox('Remove this stock entry?',
    '<b>'+esc(it.name||'Item')+'</b> · '+(m.type==='in'?'IN':'OUT')+' '+m.qty+' on '+dmy(m.date)+(m.ref?' — '+esc(m.ref):'')+
    '<br><br>Removing an <b>IN</b> entry reduces stock (a purchase taken back). Removing an <b>OUT</b> entry puts stock back. The removal is recorded in Staff Activity.'+
    (m.billId?'<br><br><b>Tip:</b> this entry was created by a bill — cancelling the bill (Bills &amp; Dues → ✕) is the cleaner way; bill and stock then stay in step.':''),
    ()=>{DB.stockMoves=DB.stockMoves.filter(x=>x.id!==id);
      logAct('delete','stock','Removed stock entry: '+(m.type==='in'?'IN':'OUT')+' '+m.qty+' × '+(it.name||'?')+(m.ref?' — '+m.ref:''),R((m.qty||0)*(m.rate||0)),m.id);
      save();refresh();toast('Stock entry removed','warn');},'Remove',true);
}
function delPay(billId,i){
  if(!isOwner()){toast('Only the owner can remove entries','bad');return;}
  const b=DB.bills.find(x=>x.id===billId);if(!b||!b.payments||!b.payments[i])return;
  const p=b.payments[i];
  confirmBox('Remove this payment?',
    esc(b.pname)+' · bill '+esc(b.no)+'<br>'+esc(p.mode)+' <b>'+money(p.amt)+'</b> on '+dmy(p.d)+
    '<br><br>The bill goes back to <b>due</b> by that amount. The removal is recorded in Staff Activity.',
    ()=>{b.payments.splice(i,1);
      logAct('delete','payment','Removed payment '+money(p.amt)+' ('+p.mode+') from '+b.no+' — '+b.pname,p.amt,b.id);
      save();closeModal();refresh();toast('Payment removed','warn');},'Remove',true);
}
function recipeForm(sid){`,
  1
);
rep(
  `    '<div class="alert i" style="margin-bottom:14px"><span>●</span><div><b>'+esc(b.pname)+'</b> · bill '+money(b.net)+' · already paid '+money(billPaid(b))+'<br><b>Balance '+money(due)+'</b></div></div>'+`,
  `    '<div class="alert i" style="margin-bottom:14px"><span>●</span><div><b>'+esc(b.pname)+'</b> · bill '+money(b.net)+' · already paid '+money(billPaid(b))+'<br><b>Balance '+money(due)+'</b></div></div>'+
    ((b.payments&&b.payments.length)?'<div class="f" style="margin-bottom:12px"><label>Payments already on this bill</label>'+
      b.payments.map((p,i)=>'<div class="tot"><span>'+esc(p.mode)+' · '+dmy(p.d)+(p.ref?' · <span style="font-size:11.5px;color:var(--ink3)">'+esc(p.ref)+'</span>':'')+'</span><span><b>'+money(p.amt)+'</b> '+(isOwner()?'<span style="cursor:pointer;color:var(--bad)" onclick="delPay(\\''+b.id+'\\','+i+')">✕</span>':'')+'</span></div>').join('')+'</div>':'')+`,
  1
);
rep(
  `   '<div class="tabs">'+[['stock','Stock &amp; movement'],['recipe','What each service consumes']]`,
  `   '<div class="tabs">'+[['stock','Stock &amp; movement'],['pl','Pharmacy &amp; stock P&amp;L'],['recipe','What each service consumes']]`,
  1
);
rep(
  `       m.qty,(m.auto?'<span class="chip info">auto</span> ':'')+esc(m.ref||m.note||'')];}),'No movement yet')+'</div></div>';
  }else{`,
  `       m.qty,(m.auto?'<span class="chip info">auto</span> ':'')+esc(m.ref||m.note||'')+(isOwner()?' <button class="btn sm ghost" onclick="delMove(\\''+m.id+'\\')">✕</button>':'')];}),'No movement yet')+'</div></div>';
  }else if(t==='pl'){
    const plp=VIEWS.stock.plp||'month';
    const fyr=fyRange(DB.settings.fy);
    const rng=plp==='month'?[today().slice(0,8)+'01',today()]:(plp==='fy'?[fyr[0],fyr[1]]:['2000-01-01',today()]);
    const inR=d=>d>=rng[0]&&d<=rng[1];
    const mv=DB.stockMoves.filter(m=>inR(m.date));
    const inQ={},inC={},soldQ={},soldC={},outQ={},outC={};
    mv.forEach(m=>{
      if(m.type==='in'){inQ[m.itemId]=(inQ[m.itemId]||0)+m.qty;inC[m.itemId]=(inC[m.itemId]||0)+m.qty*(m.rate||0);}
      else if(m.type==='out'){
        if(m.billId){soldQ[m.itemId]=(soldQ[m.itemId]||0)+m.qty;soldC[m.itemId]=(soldC[m.itemId]||0)+m.qty*(m.rate||0);}
        else{outQ[m.itemId]=(outQ[m.itemId]||0)+m.qty;outC[m.itemId]=(outC[m.itemId]||0)+m.qty*(m.rate||0);}}});
    const rev={};
    billsIn(rng[0],rng[1]).forEach(b=>{
      (b.lines||[]).forEach(l=>{
        if(l.medItemId){rev[l.medItemId]=(rev[l.medItemId]||0)+(l.amt||0);return;}
        const s=svcById(l.sid);
        if(s&&s.cat==='Goods & Appliances'){
          const rc=(s.consumes||[]).filter(c=>c.itemId);
          if(rc.length===1){rev[rc[0].itemId]=(rev[rc[0].itemId]||0)+(l.amt||0);}
          else if(rc.length>1){rc.forEach(c=>{rev[c.itemId]=(rev[c.itemId]||0)+(l.amt||0)/rc.length;});}
        }
      });
    });
    const rows=items.map(i=>{
      const sq=stockQty(i.id),r=R(rev[i.id]||0),c=R(soldC[i.id]||0);
      return {i:i,sq:sq,pq:inQ[i.id]||0,pc:R(inC[i.id]||0),s2:soldQ[i.id]||0,c:c,r:r,pl:R(r-c),oq:outQ[i.id]||0,oc:R(outC[i.id]||0)};});
    const tPc=R(sum(rows,r=>r.pc)),tSc=R(sum(rows,r=>r.c)),tR=R(sum(rows,r=>r.r)),tOc=R(sum(rows,r=>r.oc)),tPl=R(tR-tSc);
    const tPq=R(sum(rows,r=>r.pq)),tSq=R(sum(rows,r=>r.s2)),tOq=R(sum(rows,r=>r.oq));
    body='<div class="filterbar">'+
      [['month','This month'],['fy','This FY'],['all','All time']].map(x=>'<span class="pill'+(plp===x[0]?' on':'')+'" onclick="VIEWS.stock.plp=\\''+x[0]+'\\';refresh()">'+x[1]+'</span>').join('')+'</div>'+
     '<div class="grid g4" style="margin-bottom:14px">'+
      '<div class="kpi"><div class="l">Purchases (period)</div><div class="v">'+money0(tPc)+'</div><div class="d">'+tPq+' units purchased</div></div>'+
      '<div class="kpi"><div class="l">Sales — pharmacy &amp; goods</div><div class="v">'+money0(tR)+'</div><div class="d">charged on bills in period</div></div>'+
      '<div class="kpi"><div class="l">Cost of sales</div><div class="v">'+money0(tSc)+'</div><div class="d">'+tSq+' units issued to bills</div></div>'+
      '<div class="kpi acc"><div class="l">Stock P&amp;L</div><div class="v" style="color:'+(tPl>=0?'var(--ok)':'var(--bad)')+'">'+money0(tPl)+'</div><div class="d">sales − cost of sales</div></div>'+
     '</div>'+
     '<div class="grid g2" style="margin-bottom:14px">'+
      '<div class="kpi"><div class="l">Wastage / other issues</div><div class="v">'+money0(tOc)+'</div><div class="d">'+tOq+' units · never sold</div></div>'+
      '<div class="kpi"><div class="l">Closing stock value</div><div class="v">'+money0(val)+'</div><div class="d">at last purchase rate</div></div>'+
     '</div>'+
     '<div class="card pad"><h3>Item-wise — '+esc(rng[0])+' to '+esc(rng[1])+'</h3>'+
     '<div class="tw"><table><thead><tr><th>Item</th><th class="num">Purchased</th><th class="num">Cost ₹</th><th class="num">Sold / given</th><th class="num">Sales ₹</th><th class="num">Cost of sales ₹</th><th class="num">P&amp;L ₹</th><th class="num">Other out</th><th class="num">In stock</th></tr></thead><tbody>'+
     rows.map(r=>'<tr><td><b>'+esc(r.i.name)+'</b><div class="hint">'+esc(r.i.cat||'')+'</div></td>'+
       '<td class="num">'+r.pq+'</td><td class="num">'+money0(r.pc)+'</td>'+
       '<td class="num">'+r.s2+'</td><td class="num">'+money0(r.r)+'</td><td class="num">'+money0(r.c)+'</td>'+
       '<td class="num"><b style="color:'+((r.r||r.c)?(r.pl>=0?'var(--ok)':'var(--bad)'):'var(--ink3)')+'">'+((r.r||r.c)?money0(r.pl):'—')+'</b></td>'+
       '<td class="num">'+(r.oq?(r.oq+' <span class="chip warn">waste</span>'):'—')+'</td>'+
       '<td class="num"><b'+(r.sq<0?' style="color:var(--bad)"':'')+'>'+r.sq+'</b> '+esc(r.i.unit||'')+'</td></tr>').join('')+
     '<tr><td><b>Total</b></td><td class="num">'+tPq+'</td><td class="num"><b>'+money0(tPc)+'</b></td><td class="num">'+tSq+'</td>'+
       '<td class="num"><b>'+money0(tR)+'</b></td><td class="num"><b>'+money0(tSc)+'</b></td><td class="num"><b style="color:'+(tPl>=0?'var(--ok)':'var(--bad)')+'">'+money0(tPl)+'</b></td>'+
       '<td class="num">'+tOq+'</td><td></td></tr>'+
     '</tbody></table></div>'+
     '<div class="hint" style="margin-top:8px">Sales = dispensed medicines and rate-card goods charged on bills in the period. Consumables used inside procedures (PRP kits, plasters, syringes) show <b>cost only</b> — their income is part of the procedure price, so their P&amp;L column stays “—”. Dispensed medicines are billed at cost + 20% unless the front desk edits the rate.</div></div>';
  }else{`,
  1
);

/* ---- 17. in-app logins sync to NextAuth gate accounts ---- */
rep(
  "function autoLogin(na){",
  `function syncGateUser(o){
  try{
    if(!o||!o.login||!o.user||!o.pass)return;
    fetch('/api/sync-user',{method:'POST',headers:{'content-type':'application/json'},keepalive:true,
      body:JSON.stringify({username:o.user,password:o.pass,name:o.name,role:o.role,active:o.active!==false})}).catch(function(){});
  }catch(e){}
}
function autoLogin(na){`,
  1
);
rep(
  `    if(d)Object.assign(d,o);else{o.id=uid();DB.doctors.push(o);}
    logAct(d?'edit':'create','doctor',(d?'Updated ':'Added ')+(o.kind==='physio'?'physiotherapist ':'doctor ')+o.name,0,d?d.id:o.id);`,
  `    if(d)Object.assign(d,o);else{o.id=uid();DB.doctors.push(o);}
    syncGateUser({name:o.name,user:o.user,pass:o.pass,login:o.login,active:o.active,role:o.kind==='physio'?'PHYSIO':'DOCTOR'});
    logAct(d?'edit':'create','doctor',(d?'Updated ':'Added ')+(o.kind==='physio'?'physiotherapist ':'doctor ')+o.name,0,d?d.id:o.id);`,
  1
);
rep(
  `    if(s){Object.assign(s,o);logAct('edit','staff','Updated staff '+o.name,0,s.id);}
    else{o.id=uid();DB.staff.push(o);logAct('create','staff','Added staff '+o.name,0,o.id);}
    save();closeModal();refresh();`,
  `    if(s){Object.assign(s,o);logAct('edit','staff','Updated staff '+o.name,0,s.id);}
    else{o.id=uid();DB.staff.push(o);logAct('create','staff','Added staff '+o.name,0,o.id);}
    syncGateUser({name:o.name,user:o.user,pass:o.pass,login:o.login,active:o.active,role:'STAFF'});
    save();closeModal();refresh();`,
  1
);

/* ---- 18. Staff & Salary: show doctors & physiotherapists too ---- */
rep(
  `  '</div>'+
  (run?'<div class="card pad"><h3>Salary for '+mName(m)+'</h3>'+`,
  `   '</div>'+
  '<div class="card pad"><h3>Doctors &amp; physiotherapists</h3>'+
    '<div class="hint" style="margin-bottom:8px">Managed in <b>Doctors &amp; Physios</b> — listed here so the whole team is on one page. Their earnings appear in Reports for CA, and their procedures in the Admin Dashboard.</div>'+
    '<div class="tw"><table><thead><tr><th>Name</th><th>Role</th><th>Speciality</th><th>Can sign in</th><th>Status</th></tr></thead><tbody>'+
    DB.doctors.map(function(dc){return '<tr><td><b>'+esc(dc.name)+'</b><div class="hint">'+esc(dc.qual||'')+'</div></td>'+
      '<td>'+(dc.isOwner?'<span class="chip gold">Owner</span>':(dc.kind==='physio'?'Physiotherapist':'Doctor'))+'</td>'+
      '<td>'+esc(dc.spec||'')+'</td>'+
      '<td>'+(dc.login?'<span class="chip ok">'+esc(dc.user||'—')+'</span>':'<span class="chip">no login</span>')+'</td>'+
      '<td>'+(dc.active!==false?'<span class="chip ok">Active</span>':'<span class="chip">Inactive</span>')+'</td></tr>';}).join('')+
    '</tbody></table></div></div>'+
  (run?'<div class="card pad"><h3>Salary for '+mName(m)+'</h3>'+`,
  1
);

/* ---- 19. physio merge, salary & work type, payroll opt-out, days worked ---- */
/* 19a. docForm: salary + work type + payroll fields */
rep(
  `    '<div class="f"><label>Status</label><select id="dc_a"><option value="1"'+(!d||d.active!==false?' selected':'')+'>Active</option><option value="0"'+(d&&d.active===false?' selected':'')+'>Inactive</option></select></div>'+
    '</div>'+`,
  `    '<div class="f"><label>Status</label><select id="dc_a"><option value="1"'+(!d||d.active!==false?' selected':'')+'>Active</option><option value="0"'+(d&&d.active===false?' selected':'')+'>Inactive</option></select></div>'+
    '<div class="f"><label>Monthly salary ₹ (blank = not salaried)</label><input type="number" id="dc_sal" value="'+(d&&d.salary?d.salary:'')+'"></div>'+
    '<div class="f"><label>Work type</label><select id="dc_wt"><option value="Full-time"'+(d&&d.workType==='Full-time'?' selected':'')+'>Full-time</option><option value="Part-time"'+(d&&d.workType==='Part-time'?' selected':'')+'>Part-time</option><option value="Selected days"'+(d&&d.workType==='Selected days'?' selected':'')+'>Selected days</option></select></div>'+
    '<div class="f"><label><input type="checkbox" id="dc_pr" style="width:auto;margin-right:7px"'+(d&&d.payroll===false?'':' checked')+'> Include in salary payroll</label></div>'+
    '</div>'+`,
  1
);
rep(
  `    const o={name:$('#dc_n').value.trim(),qual:$('#dc_q').value.trim(),regNo:$('#dc_r').value.trim(),
      phone:$('#dc_p').value.trim(),spec:$('#dc_sp').value.trim(),active:$('#dc_a').value==='1',
      kind:$('#dc_k')?$('#dc_k').value:K,
      login:$('#dc_lg').value==='1',user:$('#dc_u').value.trim().toUpperCase(),pass:$('#dc_pw').value.trim(),perms:perms};`,
  `    const o={name:$('#dc_n').value.trim(),qual:$('#dc_q').value.trim(),regNo:$('#dc_r').value.trim(),
      phone:$('#dc_p').value.trim(),spec:$('#dc_sp').value.trim(),active:$('#dc_a').value==='1',
      salary:R($('#dc_sal').value),workType:$('#dc_wt').value,payroll:$('#dc_pr').checked,
      kind:$('#dc_k')?$('#dc_k').value:K,
      login:$('#dc_lg').value==='1',user:$('#dc_u').value.trim().toUpperCase(),pass:$('#dc_pw').value.trim(),perms:perms};`,
  1
);
/* 19b. staffForm: work type + payroll fields */
rep(
  `   '<div class="f"><label>Monthly salary ₹</label><input type="number" id="st_s" value="'+(s?s.salary:'')+'"></div>'+`,
  `   '<div class="f"><label>Monthly salary ₹</label><input type="number" id="st_s" value="'+(s?s.salary:'')+'"></div>'+
   '<div class="f"><label>Work type</label><select id="st_wt"><option value="Full-time"'+(s&&s.workType==='Full-time'?' selected':'')+'>Full-time</option><option value="Part-time"'+(s&&s.workType==='Part-time'?' selected':'')+'>Part-time</option><option value="Selected days"'+(s&&s.workType==='Selected days'?' selected':'')+'>Selected days</option></select></div>'+
   '<div class="f"><label><input type="checkbox" id="st_pr" style="width:auto;margin-right:7px"'+(s&&s.payroll===false?'':' checked')+'> Include in salary payroll</label></div>'+`,
  1
);
rep(
  `    const o={name:$('#st_n').value.trim(),role:$('#st_r').value.trim(),
      salary:R($('#st_s').value),phone:$('#st_p').value.trim(),joined:$('#st_j').value,
      active:$('#st_a').value==='1',bank:$('#st_b').value.trim(),`,
  `    const o={name:$('#st_n').value.trim(),role:$('#st_r').value.trim(),
      salary:R($('#st_s').value),workType:$('#st_wt').value,payroll:$('#st_pr').checked,phone:$('#st_p').value.trim(),joined:$('#st_j').value,
      active:$('#st_a').value==='1',bank:$('#st_b').value.trim(),`,
  1
);
/* 19c. staffForm: a physiotherapist is merged into Doctors & Physios */
rep(
  `    if(s){Object.assign(s,o);logAct('edit','staff','Updated staff '+o.name,0,s.id);}
    else{o.id=uid();DB.staff.push(o);logAct('create','staff','Added staff '+o.name,0,o.id);}
    syncGateUser({name:o.name,user:o.user,pass:o.pass,login:o.login,active:o.active,role:'STAFF'});
    save();closeModal();refresh();`,
  `    if(o.role==='Physiotherapist'){
      let doc=s?DB.doctors.find(x=>x.id===s.id):null;
      if(!doc&&o.user)doc=DB.doctors.find(x=>x.login&&x.user===o.user);
      const dd={name:o.name,phone:o.phone,active:o.active,salary:o.salary,workType:o.workType,payroll:o.payroll,
        kind:'physio',login:o.login,user:o.user,pass:o.pass,spec:'Physiotherapy',
        perms:Object.assign({},o.perms,{consult:true})};
      if(doc)Object.assign(doc,dd);else{dd.id=s?s.id:uid();DB.doctors.push(dd);}
      if(s)DB.staff=DB.staff.filter(x=>x.id!==s.id);
      syncGateUser({name:dd.name,user:dd.user,pass:dd.pass,login:dd.login,active:dd.active,role:'PHYSIO'});
      logAct(s?'edit':'create','doctor',(s?'Updated ':'Added ')+'physiotherapist '+o.name,0,doc?doc.id:dd.id);
      save();closeModal();refresh();toast('Saved in Doctors & Physios','ok');return;
    }
    if(s){Object.assign(s,o);logAct('edit','staff','Updated staff '+o.name,0,s.id);}
    else{o.id=uid();DB.staff.push(o);logAct('create','staff','Added staff '+o.name,0,o.id);}
    syncGateUser({name:o.name,user:o.user,pass:o.pass,login:o.login,active:o.active,role:'STAFF'});
    save();closeModal();refresh();`,
  1
);
/* 19d. staff table: show work type & payroll opt-out */
rep(
  `      return '<tr><td><b>'+esc(s.name)+'</b><div class="hint">'+esc(s.phone||'')+'</div></td><td>'+esc(s.role||'')+'</td>'+
      '<td class="num">'+money0(s.salary)+'</td>'+`,
  `      return '<tr><td><b>'+esc(s.name)+'</b><div class="hint">'+esc(s.phone||'')+'</div></td><td>'+esc(s.role||'')+(s.workType?'<div class="hint">'+esc(s.workType)+'</div>':'')+'</td>'+
      '<td class="num">'+money0(s.salary)+(s.payroll===false?' <span class="chip warn">not on payroll</span>':'')+'</td>'+`,
  1
);
/* 19e. payroll: doctors included, opt-out respected, days worked */
rep(
  "function genPayrun(m){",
  `function payPerson(id){return DB.staff.find(x=>x.id===id)||DB.doctors.find(x=>x.id===id)||{};}
function payDays(m,i,v){const run=DB.payruns.find(p=>p.month===m);run.rows[i].days=R(v);save();}
function genPayrun(m){`,
  1
);
rep(
  `  const rows=DB.staff.filter(s=>s.active!==false).map(s=>{
    const old=run&&run.rows.find(r=>r.staffId===s.id);`,
  `  const people=DB.staff.filter(s=>s.active!==false&&s.payroll!==false)
    .concat(DB.doctors.filter(dc=>dc.active!==false&&!dc.isOwner&&dc.payroll!==false&&(dc.salary||0)>0));
  const rows=people.map(s=>{
    const old=run&&run.rows.find(r=>r.staffId===s.id);`,
  1
);
rep(
  `,s=DB.staff.find(x=>x.id===r.staffId);`,
  `,s=payPerson(r.staffId);`,
  2
);
rep(
  `{if(r.paid)return;const s=DB.staff.find(x=>x.id===r.staffId);`,
  `{if(r.paid)return;const s=payPerson(r.staffId);`,
  1
);
rep(
  `run.rows.forEach(r=>{const s=DB.staff.find(x=>x.id===r.staffId)||{};`,
  `run.rows.forEach(r=>{const s=payPerson(r.staffId);`,
  1
);
rep(
  `    '<div class="tw"><table><thead><tr><th>Staff</th><th class="num">Salary</th><th class="num">Extra / bonus</th><th class="num">Advance</th><th class="num">Other deduction</th><th class="num">Prof. tax</th><th class="num">Net pay</th><th>Paid?</th><th></th></tr></thead><tbody>'+
    run.rows.map((r,i)=>{const s=DB.staff.find(x=>x.id===r.staffId)||{};
      return '<tr><td><b>'+esc(s.name||'?')+'</b><div class="hint">'+esc(s.role||'')+'</div></td>'+`,
  `    '<div class="tw"><table><thead><tr><th>Staff</th><th class="num">Days worked</th><th class="num">Salary</th><th class="num">Extra / bonus</th><th class="num">Advance</th><th class="num">Other deduction</th><th class="num">Prof. tax</th><th class="num">Net pay</th><th>Paid?</th><th></th></tr></thead><tbody>'+
    run.rows.map((r,i)=>{const s=payPerson(r.staffId);
      return '<tr><td><b>'+esc(s.name||'?')+'</b><div class="hint">'+esc(s.role||'')+(s.workType?' · '+esc(s.workType):'')+'</div></td>'+
      '<td class="num"><input type="number" min="0" max="31" value="'+(r.days!=null?r.days:'')+'" placeholder="—" style="width:60px;text-align:right;padding:4px 7px" onchange="payDays(\\''+m+'\\','+i+',this.value)"></td>'+`,
  1
);
rep(
  `    '<tr><td colspan="6" class="num"><b>TOTAL</b></td><td class="num"><b>'+money(sum(run.rows,r=>r.net))+'</b></td><td colspan="2"></td></tr>'+`,
  `    '<tr><td colspan="7" class="num"><b>TOTAL</b></td><td class="num"><b>'+money(sum(run.rows,r=>r.net))+'</b></td><td colspan="2"></td></tr>'+`,
  1
);

/* ---- 20. expense attachments (images / PDFs, max 5 MB, preview + download) ---- */
rep(
  `   '</div>'+
   '<div id="ex_warn"></div>',`,
  `   '</div>'+
   '<div class="f" style="grid-column:1/-1"><label>Attachments — bill photo / PDF (max 5 MB each)</label>'+
     '<div id="ex_attlist" class="hint" style="margin-bottom:4px"></div>'+
     '<div class="row"><button class="btn ghost sm" type="button" onclick="document.getElementById(\\'ex_f\\').click()">📎 Attach image / PDF</button>'+
     '<input type="file" id="ex_f" multiple accept="image/*,application/pdf" style="display:none" onchange="expAddFiles(this)"></div>'+
   '</div>'+
   '<div id="ex_warn"></div>',`,
  1
);
rep(
  `  if(e&&e.capex){$('#ex_h').value='__capex';}
  $('#ex_h').onchange=sync;$('#ex_a').oninput=sync;$('#ex_m').onchange=sync;sync();`,
  `  if(e&&e.capex){$('#ex_h').value='__capex';}
  $('#ex_h').onchange=sync;$('#ex_a').oninput=sync;$('#ex_m').onchange=sync;sync();
  window.__EXID__=e?e.id:null;window.__EXFILES__=[];expRenderAtts();`,
  1
);
rep(
  `          inService:o.date,vendor:o.vendor,expId:o.id});}}
    save();closeModal();refresh();toast('Saved','ok');
  };`,
  `          inService:o.date,vendor:o.vendor,expId:o.id});}}
    save();
    expUploadPending(e?e.id:o.id);
    closeModal();refresh();toast('Saved','ok');
  };`,
  1
);
rep(
  `    DB.expenses=DB.expenses.filter(x=>x.id!==id);save();closeModal();refresh();toast('Deleted','warn');},'Delete',true);};`,
  `    DB.expenses=DB.expenses.filter(x=>x.id!==id);
    fetch('/api/attachments?expenseId='+id,{method:'DELETE'}).catch(function(){});
    save();closeModal();refresh();toast('Deleted','warn');},'Delete',true);};`,
  1
);
rep(
  `       '<td>'+(isOwner()?'<button class="btn sm ghost" onclick="expForm(\\''+e.id+'\\')">Edit</button>':`,
  `       '<td><button class="btn sm ghost" onclick="expAttsModal(\\''+e.id+'\\')">📎</button> '+(isOwner()?'<button class="btn sm ghost" onclick="expForm(\\''+e.id+'\\')">Edit</button>':`,
  1
);
rep(
  "function expForm(id,presetHead){",
  `function expAttRow(a,expId){
  const prev=/^image\\//.test(a.mime);
  return '<div class="tot"><span>📎 <a href="/api/attachments/'+a.id+'" target="_blank" style="text-decoration:underline">'+esc(a.filename)+'</a> '+
    '<span class="chip">'+(a.size/1048576).toFixed(2)+' MB</span></span>'+
    '<span class="row" style="gap:6px">'+
    '<button class="btn sm ghost" onclick="expPreview(\\''+a.id+'\\')">'+(prev?'🖼 Preview':'👁 Open')+'</button>'+
    '<a class="btn sm ghost" href="/api/attachments/'+a.id+'?download=1">⤓</a>'+
    (isOwner()?'<button class="btn sm danger" onclick="expDelAtt(\\''+a.id+'\\',\\''+(expId||'')+'\\')">✕</button>':'')+
    '</span></div>';
}
function expRenderAtts(){
  const el=document.getElementById('ex_attlist');if(!el)return;
  const pend=window.__EXFILES__||[];
  const pendHtml=pend.map(function(f,i){
    return '<div class="tot"><span>📎 '+esc(f.name)+' ('+(f.size/1048576).toFixed(2)+' MB)</span>'+
      '<span><span style="cursor:pointer;color:var(--bad)" onclick="expDelPend('+i+')">✕</span></span></div>';
  }).join('');
  const id=window.__EXID__;
  if(!id){el.innerHTML=pendHtml||'<span class="hint">No files attached yet. Attach the bill photo or PDF.</span>';return;}
  el.innerHTML=pendHtml+'<span class="hint">Loading saved files…</span>';
  fetch('/api/attachments?expenseId='+id).then(function(r){return r.ok?r.json():[];}).then(function(list){
    const el2=document.getElementById('ex_attlist');if(!el2)return;
    const p2=(window.__EXFILES__||[]).map(function(f,i){
      return '<div class="tot"><span>📎 '+esc(f.name)+' ('+(f.size/1048576).toFixed(2)+' MB)</span>'+
        '<span><span style="cursor:pointer;color:var(--bad)" onclick="expDelPend('+i+')">✕</span></span></div>';
    }).join('');
    el2.innerHTML=p2+(list.length?list.map(function(a){return expAttRow(a,id);}).join('')
      :'<span class="hint">No saved files for this expense yet.</span>');
  }).catch(function(){});
}
function expAddFiles(inp){
  window.__EXFILES__=window.__EXFILES__||[];
  for(const f of inp.files){
    if(f.size>5*1048576){toast(f.name+' is over 5 MB — skipped','bad');continue;}
    if(!/^image\\//.test(f.type)&&f.type!=='application/pdf'){toast(f.name+' — only images and PDFs can be attached','warn');continue;}
    window.__EXFILES__.push({name:f.name,mime:f.type||'application/octet-stream',size:f.size,file:f});
  }
  inp.value='';
  expRenderAtts();
}
function expDelPend(i){window.__EXFILES__=(window.__EXFILES__||[]).filter(function(x,n){return n!==i;});expRenderAtts();}
function expDelAtt(attId,expId){
  confirmBox('Delete this attachment?','The file will be removed from the server.',function(){
    fetch('/api/attachments?id='+attId,{method:'DELETE'}).then(function(){
      if(expId){expForm(expId);}else{closeModal();}
      toast('Attachment deleted','warn');});
  },'Delete',true);
}
function expUploadPending(expId){
  const pend=window.__EXFILES__||[];
  pend.forEach(function(f){
    if(!f.file)return;
    f.file.arrayBuffer().then(function(ab){
      return fetch('/api/attachments',{method:'POST',
        headers:{'content-type':f.mime,'x-expense-id':expId,'x-filename':encodeURIComponent(f.name)},body:ab});
    }).then(function(r){
      if(r.ok)toast('Attached '+f.name,'ok');
      else toast(f.name+' could not be attached','bad');
    }).catch(function(){toast(f.name+' will need to be attached again (offline)','warn');});
  });
  window.__EXFILES__=[];
}
function expAttsModal(expId){
  modal('Attachments','<div id="attm"><div class="hint">Loading…</div></div>',
    '<button class="btn ghost" onclick="closeModal()">Close</button>',{nofocus:1});
  fetch('/api/attachments?expenseId='+expId).then(function(r){return r.ok?r.json():[];}).then(function(list){
    const el=document.getElementById('attm');if(!el)return;
    el.innerHTML=list.length?list.map(function(a){
      return '<div class="card pad" style="margin-bottom:10px"><b>'+esc(a.filename)+'</b> <span class="chip">'+(a.size/1048576).toFixed(2)+' MB</span>'+
        '<div id="attp_'+a.id+'"></div>'+
        '<div class="row" style="margin-top:6px"><button class="btn sm ghost" onclick="expPreview(\\''+a.id+'\\')">Preview here</button>'+
        '<a class="btn sm ghost" href="/api/attachments/'+a.id+'?download=1">⤓ Download</a>'+
        (isOwner()?'<button class="btn sm danger" onclick="expDelAttFromModal(\\''+a.id+'\\',\\''+expId+'\\')">Delete</button>':'')+
        '</div></div>';
    }).join(''):'<div class="empty">No attachments on this expense.<br><br>Open <b>Edit</b> on the expense and use 📎 Attach to add a bill photo or PDF.</div>';
    list.filter(a=>/^image\\//.test(a.mime)).forEach(function(a){
      fetch('/api/attachments/'+a.id).then(function(r){return r.ok?r.blob():null;}).then(function(bl){
        const holder=document.getElementById('attp_'+a.id);
        if(holder&&bl){const img=document.createElement('img');
          img.style.cssText='max-width:100%;max-height:320px;border:1px solid var(--line);border-radius:8px;margin-top:6px';
          img.src=URL.createObjectURL(bl);holder.appendChild(img);}
      }).catch(function(){});
    });
  }).catch(function(){});
}
function expPreview(id){
  modal('Preview','<div id="prevbox"><div class="hint">Loading…</div></div>',
    '<a class="btn ghost" href="/api/attachments/'+id+'?download=1" target="_blank">⤓ Download</a>'+
    '<button class="btn gold" onclick="closeModal()">Done</button>',{wide:1,nofocus:1});
  fetch('/api/attachments/'+id).then(function(r){
    if(!r.ok){document.getElementById('prevbox').innerHTML='<div class="alert e">Could not load the file.</div>';return null;}
    const mime=r.headers.get('content-type')||'';
    const el=document.getElementById('prevbox');
    if(/^image\\//.test(mime)){return r.blob().then(function(bl){
      const img=document.createElement('img');img.src=URL.createObjectURL(bl);
      img.style.cssText='max-width:100%';el.innerHTML='';el.appendChild(img);});}
    if(mime==='application/pdf'){return r.blob().then(function(bl){
      el.innerHTML='<iframe src="'+URL.createObjectURL(bl)+'" style="width:100%;height:70vh;border:1px solid var(--line);border-radius:8px"></iframe>';});}
    el.innerHTML='<div class="alert i"><span>●</span><div>This file type cannot be previewed here — use the Download button.</div></div>';
    return null;
  }).catch(function(){});
}
function expDelAttFromModal(attId,expId){
  confirmBox('Delete this attachment?','The file will be removed from the server.',function(){
    fetch('/api/attachments?id='+attId,{method:'DELETE'}).then(function(){expAttsModal(expId);});
  },'Delete',true);
}
function expForm(id,presetHead){`,
  1
);
/* ---- 21. patients register: SL number + registration date ---- */
rep(
  `    (list.length?'<div class="tw"><table><thead><tr><th>ID</th><th>Name</th><th>Age/Sex</th><th>Phone</th><th>Place</th><th class="num">Visits</th><th class="num">Billed</th><th class="num">Due</th><th></th></tr></thead><tbody>'+
      list.slice(0,400).map(p=>{const bs=liveBills().filter(b=>b.patientId===p.id);
        return '<tr><td><b>'+esc(p.pid)+'</b></td><td>'+esc(p.name)+'</td><td>'+(p.age||'')+' '+esc(p.sex||'').slice(0,1)+'</td>'+
        '<td>'+esc(p.phone||'')+'</td><td>'+esc(p.addr||'')+'</td><td class="num">'+bs.length+'</td>'+
        '<td class="num">'+money0(sum(bs,b=>b.net))+'</td><td class="num">'+(sum(bs,billDue)>0.5?'<b style="color:var(--bad)">'+money0(sum(bs,billDue))+'</b>':'—')+'</td>'+
        '<td><button class="btn sm ghost" onclick="patCard(\\''+p.id+'\\')">History</button></td></tr>';}).join('')+'</tbody></table></div>'`,
  `    (list.length?'<div class="tw"><table><thead><tr><th class="num">SL</th><th>ID</th><th>Name</th><th>Age/Sex</th><th>Phone</th><th>Place</th><th>Registered</th><th class="num">Visits</th><th class="num">Billed</th><th class="num">Due</th><th></th></tr></thead><tbody>'+
      list.slice(0,400).map((p,ix)=>{const bs=liveBills().filter(b=>b.patientId===p.id);
        return '<tr><td class="num">'+(ix+1)+'</td><td><b>'+esc(p.pid)+'</b></td><td>'+esc(p.name)+'</td><td>'+(p.age||'')+' '+esc(p.sex||'').slice(0,1)+'</td>'+
        '<td>'+esc(p.phone||'')+'</td><td>'+esc(p.addr||'')+'</td><td>'+(p.created?dmy(p.created):'—')+'</td><td class="num">'+bs.length+'</td>'+
        '<td class="num">'+money0(sum(bs,b=>b.net))+'</td><td class="num">'+(sum(bs,billDue)>0.5?'<b style="color:var(--bad)">'+money0(sum(bs,billDue))+'</b>':'—')+'</td>'+
        '<td><button class="btn sm ghost" onclick="patCard(\\''+p.id+'\\')">History</button></td></tr>';}).join('')+'</tbody></table></div>'`,
  1
);
rep(
  `    '<div class="hint" style="margin-bottom:10px">'+esc(p.sex||'')+' '+(p.age?p.age+' yrs':'')+' · '+esc(p.phone||'')+' · '+esc(p.addr||'')+
      (p.note?'<br>Note: '+esc(p.note):'')+'</div>'+`,
  `    '<div class="hint" style="margin-bottom:10px">'+esc(p.sex||'')+' '+(p.age?p.age+' yrs':'')+' · '+esc(p.phone||'')+' · '+esc(p.addr||'')+
      (p.created?' · Registered '+dmy(p.created):'')+
      (p.note?'<br>Note: '+esc(p.note):'')+'</div>'+`,
  1
);

/* ---- 22. explicit "Register new patients" permission ---- */
rep(
  `  ['patients','Patients','Add patients and see their history'],`,
  `  ['patients','Patients','Add patients and see their history'],
  ['registerPatient','Register new patients','Create new patient records (they get a clinic ID)'],`,
  1
);
rep(
  `function canRegister(){return isOwner()||(USER.role==='staff'&&can('queue'));}`,
  `function canRegister(){return isOwner()||!!(USER.perms&&USER.perms.registerPatient)||(USER.role==='staff'&&can('queue'));}`,
  1
);
rep(
  `const DEFAULT_PERMS={queue:true,consult:false,bill:true,bills:true,patients:true,register:true,
  expenses:true,stock:true,assets:false,staff:false,services:false,reports:false,settings:false};`,
  `const DEFAULT_PERMS={queue:true,consult:false,bill:true,bills:true,patients:true,register:true,registerPatient:true,
  expenses:true,stock:true,assets:false,staff:false,services:false,reports:false,settings:false};`,
  1
);
rep(
  `const DOCTOR_PERMS={queue:true,consult:true,bill:false,bills:false,patients:true,register:false,
  expenses:false,stock:false,assets:false,staff:false,services:false,reports:false,settings:false};`,
  `const DOCTOR_PERMS={queue:true,consult:true,bill:false,bills:false,patients:true,register:false,registerPatient:true,
  expenses:false,stock:false,assets:false,staff:false,services:false,reports:false,settings:false};`,
  1
);

rep(
  `const PHYSIO_PERMS={queue:true,consult:true,bill:false,bills:false,patients:true,register:false,
  expenses:false,stock:false,assets:false,staff:false,services:false,reports:false,settings:false};`,
  `const PHYSIO_PERMS={queue:true,consult:true,bill:false,bills:false,patients:true,register:false,registerPatient:true,
  expenses:false,stock:false,assets:false,staff:false,services:false,reports:false,settings:false};`,
  1
);

/* ---- 23. never discard device-stored entries: union-merge on boot ---- */
rep(
  "  try{const raw=localStorage.getItem(KEY);if(raw){DB=JSON.parse(raw);migrate();return;}}catch(e){console.warn(e);}",
  "  try{const raw=localStorage.getItem(KEY);if(raw){DB=JSON.parse(raw);migrate();window.__LOCAL_SNAPSHOT__=JSON.stringify(DB);return;}}catch(e){console.warn(e);}",
  1
);
rep(
  `      if(mergeWithLocal&&window.__CLEAN__!==null&&JSON.stringify(DB)!==window.__CLEAN__){
        DB=merge3(window.__CLEAN__,DB,j.doc);
      }else{DB=j.doc;}`,
  `      if(mergeWithLocal&&window.__CLEAN__!==null&&JSON.stringify(DB)!==window.__CLEAN__){
        DB=merge3(window.__CLEAN__,DB,j.doc);
      }else if(window.__LOCAL_SNAPSHOT__&&!window.__SERVER_EMPTY__){
        /* device held entries the server has never seen (trapped work) — keep them */
        try{
          const L=JSON.parse(window.__LOCAL_SNAPSHOT__);
          DB=merge3(window.__LOCAL_SNAPSHOT__,L,j.doc);
          if(JSON.stringify(DB)!==JSON.stringify(j.doc))window.__CLOUD_DIRTY__=true;
        }catch(e){DB=j.doc;}
      }else{DB=j.doc;}`,
  1
);

/* ---- 24. sync marker: rescue only never-seen local entries; never resurrect deletions ---- */
rep(
  "function cloudStatus(txt){",
  `function seenSave(doc){
  try{
    const m={};
    ['patients','services','bills','expenses','vendors','stockItems','stockMoves','assets','staff','payruns','log','doctors','visits'].forEach(function(k){
      m[k]=(doc[k]||[]).map(function(x){return x&&x.id;}).filter(Boolean);});
    localStorage.setItem('dcoc_seen',JSON.stringify(m));
  }catch(e){}
}
function cloudStatus(txt){`,
  1
);
rep(
  `function adopt(doc,updated){
  DB=doc;migrate();
  try{localStorage.setItem(KEY,JSON.stringify(DB));}catch(e){}
  window.__BASE__=updated||null;
  window.__CLEAN__=JSON.stringify(DB);
}`,
  `function adopt(doc,updated){
  DB=doc;migrate();
  try{localStorage.setItem(KEY,JSON.stringify(DB));}catch(e){}
  window.__BASE__=updated||null;
  window.__CLEAN__=JSON.stringify(DB);
  seenSave(doc);
}`,
  1
);
rep(
  `      window.__BASE__=j.updatedAt||null;
      window.__CLEAN__=JSON.stringify(DB);
    }else if(j){window.__SERVER_EMPTY__=true;}`,
  `      window.__BASE__=j.updatedAt||null;
      window.__CLEAN__=JSON.stringify(DB);
      seenSave(j.doc);
    }else if(j){window.__SERVER_EMPTY__=true;}`,
  1
);
rep(
  `      window.__CLEAN__=JSON.stringify(DB);
      cloudStatus('Saved to server · '+new Date().toTimeString().slice(0,5)+'<br>Take a backup every Friday.');`,
  `      window.__CLEAN__=JSON.stringify(DB);
      seenSave(DB);
      cloudStatus('Saved to server · '+new Date().toTimeString().slice(0,5)+'<br>Take a backup every Friday.');`,
  1
);
rep(
  `      }else if(window.__LOCAL_SNAPSHOT__&&!window.__SERVER_EMPTY__){
        /* device held entries the server has never seen (trapped work) — keep them */
        try{
          const L=JSON.parse(window.__LOCAL_SNAPSHOT__);
          DB=merge3(window.__LOCAL_SNAPSHOT__,L,j.doc);
          if(JSON.stringify(DB)!==JSON.stringify(j.doc))window.__CLOUD_DIRTY__=true;
        }catch(e){DB=j.doc;}
      }else{DB=j.doc;}`,
  `      }else if(window.__LOCAL_SNAPSHOT__&&!window.__SERVER_EMPTY__){
        /* rescue entries saved on this device that the server has NEVER seen;
           anything the server has since deleted stays deleted */
        try{
          const L=JSON.parse(window.__LOCAL_SNAPSHOT__);
          let seen=null;try{seen=JSON.parse(localStorage.getItem('dcoc_seen')||'null');}catch(e2){}
          const res=JSON.parse(JSON.stringify(j.doc));let rescued=0;
          ['patients','services','bills','expenses','vendors','stockItems','stockMoves','assets','staff','payruns','log','doctors','visits'].forEach(function(k){
            const seenIds={};(((seen&&seen[k])||[])).forEach(function(id){seenIds[id]=1;});
            (L[k]||[]).forEach(function(x){if(!x||!x.id)return;
              if(!seenIds[x.id]&&!(res[k]||[]).some(function(y){return y.id===x.id;})){
                res[k]=res[k]||[];res[k].push(x);rescued++;}});});
          if(L.counters){res.counters=res.counters||{};Object.keys(L.counters).forEach(function(key){
            res.counters[key]=Math.max(res.counters[key]||0,L.counters[key]||0);});}
          DB=res;
          if(rescued){window.__CLOUD_DIRTY__=true;toast('Recovered '+rescued+' entry/entries saved earlier on this device','ok');}
        }catch(e){DB=j.doc;}
      }else{DB=j.doc;}`,
  1
);

/* ---- 25. fix the recovery upload bug: CLEAN must reflect the SERVER doc, so
   rescued/merged local entries are seen as unsent and actually uploaded ---- */
rep(
  `      window.__BASE__=j.updatedAt||null;
      window.__CLEAN__=JSON.stringify(DB);
      seenSave(j.doc);`,
  `      window.__BASE__=j.updatedAt||null;
      window.__CLEAN__=JSON.stringify(j.doc);
      seenSave(j.doc);`,
  1
);

/* ---- 26. fix the real blocker: keepalive bodies are capped at 64KB in Chrome;
   the clinic document outgrew it, so every upload threw. Send normally. ---- */
rep(
  `      const r=await fetch('/api/state',{method:'PUT',headers:{'content-type':'application/json'},body:body,keepalive:true});`,
  `      const r=await fetch('/api/state',{method:'PUT',headers:{'content-type':'application/json'},body:body});`,
  1
);
rep(
  `      if(beacon){navigator.sendBeacon('/api/state',new Blob([body],{type:'application/json'}));window.__CLOUD_DIRTY__=false;return;}`,
  `      if(beacon&&body.length<60000){if(navigator.sendBeacon('/api/state',new Blob([body],{type:'application/json'}))){window.__CLOUD_DIRTY__=false;return;}}`,
  1
);

/* ---- 27. the front-desk searches must see what other devices just saved.
   The register/bill searches only looked at this device's copy, and while a
   modal is open the 30s poll is paused — so a patient added a minute ago on
   the other machine was "not found" and got registered again (SAMSON ×5,
   CHANDRAN ×5, UNNIKRISHNAN ×2 on the server). When a search comes up empty,
   fetch the server copy once for this query, refresh quietly (no re-render),
   and repaint. Only safe to adopt when there is no pending local work. ---- */
rep(
  `setInterval(cloudPullIfClean,30000);`,
  `function searchFresh(q,repaint){
  if(window.__SFQ===q)return;window.__SFQ=q;
  if(JSON.stringify(DB)!==window.__CLEAN__){repaint();return;} /* pending local work — cloudPush merges it */
  fetch('/api/state').then(function(r){return r.ok?r.json():null;}).then(function(j){
    if(j&&j.doc&&j.doc.settings&&j.updatedAt!==window.__BASE__&&JSON.stringify(DB)===window.__CLEAN__){
      adopt(j.doc,j.updatedAt);
    }
    repaint();
  }).catch(function(){repaint();});
}
setInterval(cloudPullIfClean,30000);`,
  1
);
rep(
  `  $('#nv_q').oninput=e=>{const q=e.target.value.trim().toLowerCase();
    if(q.length<2){$('#nv_res').innerHTML='';return;}
    const hits=DB.patients.filter(p=>(p.name+' '+p.phone+' '+p.pid).toLowerCase().indexOf(q)>=0).slice(0,7);
    $('#nv_res').innerHTML=hits.length?'<div style="border:1px solid var(--line);border-radius:10px;overflow:hidden">'+
      hits.map(p=>'<div class="navi" style="color:var(--ink);border-radius:0" onclick="qPick(\\''+p.id+'\\')"><b>'+esc(p.name)+'</b>&nbsp;<span style="color:var(--ink3)">'+
        esc(p.pid)+' · '+esc(p.phone||'')+'</span></div>').join('')+'</div>'
      :'<div class="hint">Not found — press <b>Brand new patient</b>.</div>';};`,
  `  const nvPaint=()=>{const q=($('#nv_q').value||'').trim().toLowerCase();
    if(q.length<2){$('#nv_res').innerHTML='';return;}
    const hits=DB.patients.filter(p=>(p.name+' '+p.phone+' '+p.pid).toLowerCase().indexOf(q)>=0).slice(0,7);
    $('#nv_res').innerHTML=hits.length?'<div style="border:1px solid var(--line);border-radius:10px;overflow:hidden">'+
      hits.map(p=>'<div class="navi" style="color:var(--ink);border-radius:0" onclick="qPick(\\''+p.id+'\\')"><b>'+esc(p.name)+'</b>&nbsp;<span style="color:var(--ink3)">'+
        esc(p.pid)+' · '+esc(p.phone||'')+'</span></div>').join('')+'</div>'
      :(window.__SFQ===q?'<div class="hint">Not found — press <b>Brand new patient</b>.</div>':'<div class="hint">Searching the clinic records…</div>');
    if(!hits.length){clearTimeout(window.__SFT);window.__SFT=setTimeout(function(){searchFresh(q,nvPaint);},450);}};
  $('#nv_q').oninput=nvPaint;`,
  1
);
rep(
  `    $('#psearch').oninput=e=>{
      const q=e.target.value.trim().toLowerCase();
      if(q.length<2){$('#presult').innerHTML='';return;}
      const hits=DB.patients.filter(p=>(p.name+' '+p.phone+' '+p.pid).toLowerCase().indexOf(q)>=0).slice(0,8);
      $('#presult').innerHTML=hits.length?'<div style="border:1px solid var(--line);border-radius:10px;margin-top:8px;overflow:hidden">'+
        hits.map(p=>'<div class="navi" style="color:var(--ink);border-radius:0" onclick="pickPatient(\\''+p.id+'\\')"><b>'+esc(p.name)+'</b>&nbsp;<span style="color:var(--ink3)">'+esc(p.pid)+' · '+esc(p.phone||'no phone')+' · '+esc(p.sex||'')+' '+(p.age||'')+'</span></div>').join('')+'</div>'
        :'<div class="hint" style="margin-top:8px">No match. <a onclick="newPatient()" style="cursor:pointer"><b>Add new patient</b></a></div>';
    };`,
  `    const psPaint=()=>{const q=($('#psearch').value||'').trim().toLowerCase();
      if(q.length<2){$('#presult').innerHTML='';return;}
      const hits=DB.patients.filter(p=>(p.name+' '+p.phone+' '+p.pid).toLowerCase().indexOf(q)>=0).slice(0,8);
      $('#presult').innerHTML=hits.length?'<div style="border:1px solid var(--line);border-radius:10px;margin-top:8px;overflow:hidden">'+
        hits.map(p=>'<div class="navi" style="color:var(--ink);border-radius:0" onclick="pickPatient(\\''+p.id+'\\')"><b>'+esc(p.name)+'</b>&nbsp;<span style="color:var(--ink3)">'+esc(p.pid)+' · '+esc(p.phone||'no phone')+' · '+esc(p.sex||'')+' '+(p.age||'')+'</span></div>').join('')+'</div>'
        :(window.__SFQ===q?'<div class="hint" style="margin-top:8px">No match. <a onclick="newPatient()" style="cursor:pointer"><b>Add new patient</b></a></div>':'<div class="hint" style="margin-top:8px">Searching the clinic records…</div>');
      if(!hits.length){clearTimeout(window.__SFT);window.__SFT=setTimeout(function(){searchFresh(q,psPaint);},450);}};
    $('#psearch').oninput=psPaint;`,
  1
);

/* ---- 28. last line of defence against duplicate patients: if the mobile
   number being saved already exists, stop and say which record it belongs to.
   The front desk can still force a second record (twins, one phone), but the
   accidental re-registrations end here. ---- */
rep(
  `  $('#np_ok').onclick=()=>{
    const n=$('#np_n').value.trim();if(!n){toast('Name is needed','warn');return;}
    const p={id:uid(),pid:nextPid(),name:n,phone:$('#np_p').value.trim(),age:$('#np_a').value,`,
  `  $('#np_ok').onclick=()=>{
    const n=$('#np_n').value.trim();if(!n){toast('Name is needed','warn');return;}
    const ph10=$('#np_p').value.trim().replace(/\\D/g,'').slice(-10);
    if(ph10.length===10){
      const dup=DB.patients.find(function(x){return String(x.phone||'').replace(/\\D/g,'').slice(-10)===ph10;});
      if(dup&&!confirm('This mobile number is already registered:\\n\\n  '+dup.name+' · '+dup.pid+'\\n\\nCancel — go back and search for this patient instead\\nOK — register a separate record anyway'))return;
    }
    const p={id:uid(),pid:nextPid(),name:n,phone:$('#np_p').value.trim(),age:$('#np_a').value,`,
  1
);

/* ---- 29. deletions must travel with the document. When records are merged
   or removed server-side, a device holding an older copy re-inserts them on
   its next save (merge3 treats them as local-only work). The document now
   carries deletedIds — every pull/merge/adopt filters those ids out and
   merge3 never resurrects them. ---- */
rep(
  `/* three-way merge at array-item level: preserves both devices' work */`,
  `function applyTomb(){
  if(!DB||!DB.deletedIds)return;
  var t=DB.deletedIds,did=false;
  ['patients','services','bills','expenses','vendors','stockItems','stockMoves','assets','staff','payruns','notes','log','doctors','visits'].forEach(function(k){
    if(DB[k]&&DB[k].some(function(x){return x&&x.id&&t[x.id];})){DB[k]=DB[k].filter(function(x){return !(x&&x.id&&t[x.id]);});did=true;}});
  return did;
}
/* three-way merge at array-item level: preserves both devices' work */`,
  1
);
rep(
  `    S.forEach(function(si){
      const li=L.find(function(x){return x.id===si.id;});`,
  `    S.forEach(function(si){
      if(T[si.id])return; /* deleted centrally — stays deleted */
      const li=L.find(function(x){return x.id===si.id;});`,
  1
);
rep(
  `    L.forEach(function(li){
      if(!S.some(function(x){return x.id===li.id;}))merged.push(li);
    });`,
  `    L.forEach(function(li){
      if(T[li.id])return; /* never resurrect a centrally-deleted record */
      if(!S.some(function(x){return x.id===li.id;}))merged.push(li);
    });`,
  1
);
rep(
  `function merge3(cleanStr,local,server){
  const C=JSON.parse(cleanStr||'{}');`,
  `function merge3(cleanStr,local,server){
  const T=(server&&server.deletedIds)||{};
  const C=JSON.parse(cleanStr||'{}');`,
  1
);
rep(
  `      migrate();
      try{localStorage.setItem(KEY,JSON.stringify(DB));}catch(e){}`,
  `      migrate();applyTomb();
      try{localStorage.setItem(KEY,JSON.stringify(DB));}catch(e){}`,
  1
);
rep(
  `function adopt(doc,updated){
  DB=doc;migrate();`,
  `function adopt(doc,updated){
  DB=doc;migrate();applyTomb();`,
  1
);
rep(
  `        DB=merge3(window.__CLEAN__,DB,j.doc);
        window.__CLEAN__=JSON.stringify(DB);`,
  `        DB=merge3(window.__CLEAN__,DB,j.doc);applyTomb();
        window.__CLEAN__=JSON.stringify(DB);`,
  1
);
rep(
  `            (L[k]||[]).forEach(function(x){if(!x||!x.id)return;`,
  `            (L[k]||[]).forEach(function(x){if(!x||!x.id)return;
              if(res.deletedIds&&res.deletedIds[x.id])return; /* centrally deleted — not rescueable */`,
  1
);

/* ---- 30. make the Accounts Dashboard impossible to miss: a gold button on
   the clinic's own Dashboard banner for the owner, and matching sidebar label. ---- */
rep(
  `  actions:(can('queue')?'<button class="btn gold" onclick="newVisit()">＋ Register patient</button>':'')+`,
  `  actions:(isOwner()?'<button class="btn gold" onclick="location.href=\\'/admin\\'">📊 Accounts &amp; Reports →</button>':'')+
          (can('queue')?'<button class="btn gold" onclick="newVisit()">＋ Register patient</button>':'')+`,
  1
);
rep(
  `<span class="ic">📈</span>Admin Dashboard</div>`,
  `<span class="ic">📈</span>Accounts Dashboard</div>`,
  1
);

/* ---- 31. physiotherapists see the whole queue board. The waiting column's
   "my own patients" filter applies to doctor-type logins, and physios were
   getting role 'doctor' — so a physio's board looked empty while patients
   waited, which read as broken. The filter stays for doctors only. ---- */
rep(
  `  const mine=USER.role==='doctor';`,
  `  const mine=USER.role==='doctor'&&USER.kind!=='physio';`,
  1
);

/* ---- 32. a bill typed straight into the New Bill tab must still carry the
   treating doctor and close the patient's queue card. Until now such a bill
   kept the visit open in the queue forever ("printed the bill but the
   patient is still in my queue") and silently attributed the consultant to
   whoever was logged in — 28 of Dr. Dhanil's consultations ended up under a
   physiotherapist's name in the accounts. ---- */
rep(
  `  const sp=splitTax(CART.lines,gross,disc);`,
  `  const sp=splitTax(CART.lines,gross,disc);
  /* the patient's open queue visit for this bill's date, if any */
  const openVisit=(DB.visits||[]).find(function(v){return v.patientId===CART.pid&&v.date===CART.date&&!v.billId&&v.status!=='cancelled'&&v.status!=='billed';});`,
  1
);
rep(
  `    doctorId:CART.doctorId||myDoctorId(),visitId:CART.visitId||'',by:USER.name};`,
  `    doctorId:CART.doctorId||(openVisit&&openVisit.doctorId)||myDoctorId(),visitId:CART.visitId||(openVisit&&openVisit.id)||'',by:USER.name};`,
  1
);
rep(
  `  /* close the visit */
  if(CART.visitId){const V=visitById(CART.visitId);
    if(V){V.status='billed';V.billId=docs[0].id;V.billNo=docs[0].no;}}`,
  `  /* close the visit — from the queue's Make-bill, or every open card of
     this patient for the bill's date when the bill was typed in directly */
  if(CART.visitId){const V=visitById(CART.visitId);
    if(V&&!V.billId){V.status='billed';V.billId=docs[0].id;V.billNo=docs[0].no;}}
  (DB.visits||[]).forEach(function(V){
    if(V.patientId===CART.pid&&V.date===CART.date&&!V.billId&&V.status!=='cancelled'&&V.status!=='billed'){
      V.status='billed';V.billId=docs[0].id;V.billNo=docs[0].no;}});`,
  1
);

/* ---- 33. kill the duplicate bill-number race at its source. Two computers
   billing from stale copies each assigned the same next number (0309 went to
   two patients), and the visit-linking also missed visits registered seconds
   earlier on the other machine. Before a bill is created the app now refreshes
   from the server once (counters + open visits are then current), and any
   collision that still slips through a concurrent save is re-numbered during
   the merge with a clear warning to reprint. ---- */
rep(
  `async function cloudPullIfClean(){`,
  `async function syncNow(){
  try{
    if(JSON.stringify(DB)!==window.__CLEAN__)return; /* own pending work — cloudPush owns merging it */
    const r=await fetch('/api/state');if(!r.ok)return;
    const j=await r.json();if(!j||!j.doc||!j.doc.settings||j.updatedAt===window.__BASE__)return;
    if(JSON.stringify(DB)!==window.__CLEAN__)return;
    adopt(j.doc,j.updatedAt);
  }catch(e){}
}
function renumberCollisions(){
  const seen={};
  (DB.bills||[]).forEach(function(b){
    if(b.cancelled)return;
    if(seen[b.no]){
      const old=b.no;b.no=nextNo(b.type);
      (DB.visits||[]).forEach(function(v){if(v.billId===b.id)v.billNo=b.no;});
      toast('Bill '+old+' was also made on another device — re-issued as '+b.no+'. Print it again.','warn');
    }
    seen[b.no]=1;
  });
}
async function cloudPullIfClean(){`,
  1
);
rep(
  `function saveBill(doPrint){
  if(!CART.lines.length){toast('Add at least one service','warn');return;}`,
  `async function saveBill(doPrint){
  await syncNow(); /* bill numbers and queue cards must see the newest entries */
  if(!CART.lines.length){toast('Add at least one service','warn');return;}`,
  1
);
rep(
  `        DB=merge3(window.__CLEAN__,DB,j.doc);applyTomb();
        window.__CLEAN__=JSON.stringify(DB);`,
  `        DB=merge3(window.__CLEAN__,DB,j.doc);applyTomb();
        try{renumberCollisions();}catch(e){}
        window.__CLEAN__=JSON.stringify(DB);`,
  1
);

/* ---- 34. the completed list at the end of the queue board kept being read as
   pending work ("already printed, why still showing?"). Label it plainly. ---- */
rep(
  `     (done.length?'<h4 style="margin-top:16px">Done today <span class="n">'+done.length+'</span></h4>'+`,
  `     (done.length?'<h4 style="margin-top:16px">✓ Finished today — billed &amp; printed <span class="n">'+done.length+'</span></h4>'+
       '<div class="hint" style="margin:2px 0 8px">These patients are complete. Nothing left to do — kept here as the record of the day.</div>'+`,
  1
);

/* ---- 35. make purchase pricing visible and hard to mistype.
   The movement table showed no rates at all ("no pricing in the movement even
   though prices were entered"), and the purchase form takes the TOTAL amount —
   four Nov-26 purchases had the per-unit price typed into it (₹8.10 instead of
   ₹810), leaving rates 100× too small everywhere. The movement list now shows
   rate and value, and the purchase form shows the computed rate per unit live,
   warning when it looks suspiciously low. ---- */
rep(
  `     tableOf(['Date','Item','In/Out','Qty','Reason'],moves.map(m=>{const i=DB.stockItems.find(x=>x.id===m.itemId)||{};
       return[dmy(m.date),esc(i.name||'?'),m.type==='in'?'<span class="chip ok">IN</span>':(m.type==='out'?'<span class="chip warn">OUT</span>':'<span class="chip">ADJ</span>'),
       m.qty,(m.auto?'<span class="chip info">auto</span> ':'')+esc(m.ref||m.note||'')+(isOwner()?' <button class="btn sm ghost" onclick="delMove(\\''+m.id+'\\')">✕</button>':'')];}),'No movement yet')`,
  `     tableOf(['Date','Item','In/Out','Qty','Rate','Value','Reason'],moves.map(m=>{const i=DB.stockItems.find(x=>x.id===m.itemId)||{};
       return[dmy(m.date),esc(i.name||'?'),m.type==='in'?'<span class="chip ok">IN</span>':(m.type==='out'?'<span class="chip warn">OUT</span>':'<span class="chip">ADJ</span>'),
       m.qty,money0(m.rate||0),money0(m.qty*(m.rate||0)),(m.auto?'<span class="chip info">auto</span> ':'')+esc(m.ref||m.note||'')+(isOwner()?' <button class="btn sm ghost" onclick="delMove(\\''+m.id+'\\')">✕</button>':'')];}),'No movement yet')`,
  1
);
rep(
  `    '<div class="f"><label>Total amount ₹</label><input type="number" id="pu_a" placeholder="what you actually paid"></div>'+`,
  `    '<div class="f"><label>Total amount ₹ (for the whole quantity)</label><input type="number" id="pu_a" placeholder="what you actually paid"></div>'+
    '<div class="f hint" style="grid-column:1/-1" id="pu_rate">Rate per unit: —</div>'+`,
  1
);
rep(
  `  $('#pu_ok').onclick=()=>{`,
  `  const puCalc=()=>{const q=+$('#pu_q').value||0,a=+$('#pu_a').value||0;
    $('#pu_rate').innerHTML=q>0?('Rate per unit: <b>₹'+(Math.round(a/q*100)/100)+'</b>'+(a/q<0.5?' <span style="color:var(--bad)">— very low. Check: this box wants the TOTAL paid, not the price of one.</span>':'')):'Rate per unit: —';};
  $('#pu_q').oninput=puCalc;$('#pu_a').oninput=puCalc;puCalc();
  $('#pu_ok').onclick=()=>{`,
  1
);

/* ---- 36. the stock P&L defaulted to "this month", so right after a month
   rolls over every earlier purchase showed 0 / ₹0 and looked like the prices
   were never entered. Default to the financial year instead. ---- */
rep(
  `    const plp=VIEWS.stock.plp||'month';`,
  `    const plp=VIEWS.stock.plp||'fy';`,
  1
);

fs.writeFileSync(OUT, html);
console.log("clinic-app.html written:", html.length, "bytes");
