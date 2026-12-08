/* Gopi Knitts – Sample stock, Mill tracker (by design no.) and Sent to office.
   Stock per design = opening (Excel upload) + received from mill − sent to office.
   Tables: sampling_stock_moves (opening / office), sampling_mill_lots (run stock.sql once). */
(function(){
'use strict';
const G=()=>window.GK;
const esc=s=>G().esc(s);
const TB={m:'sampling_stock_moves',l:'sampling_mill_lots'};
const ST={moves:[],lots:[],loaded:false,missing:false,q:'',stab:'in',scat:'',mtab:'open'};
const LSK='gk-stock-demo-v1';
const uid=()=>crypto.randomUUID?crypto.randomUUID():'x'+Math.random().toString(36).slice(2)+Date.now();
const num=v=>{if(v===null||v===undefined||v==='')return null;if(typeof v==='number')return isFinite(v)?v:null;const t=String(v).replace(/[^0-9.\-]/g,'');if(!/\d/.test(t))return null;const n=Number(t);return isFinite(n)?n:null};
const r2=n=>Math.round((+n||0)*100)/100;
const f2=n=>n==null||n===''||isNaN(n)?'—':(+n).toLocaleString('en-IN',{maximumFractionDigits:2});
const key=v=>String(v??'').trim().toLowerCase();
const today=()=>G().today();
const addDays=(d,n)=>{const x=new Date(d+'T00:00:00');x.setDate(x.getDate()+n);return x.toISOString().slice(0,10)};
const daysBetween=(a,b)=>Math.round((new Date(b+'T00:00:00')-new Date(a+'T00:00:00'))/864e5);
const canEdit=()=>G().canEdit();

/* ---------------- data ---------------- */
function seed(){
  const t=today(),d=n=>addDays(t,-n);
  const M=(no,cat,m,kg,kind='opening',on=d(20),rem='')=>({id:uid(),kind,design_no:no,category:cat,mtr:m,kg,moved_on:on,remarks:rem,created_by:'demo@gopiknitts.org',created_at:on+'T10:00:00'});
  const moves=[M('3084','Bubbles',21.5,2.83),M('3085','Bubbles',47,6.14),M('11832','Bubbles',61,13.07),M('3088','Plain',21,7.18),M('3113','FURR',7,1.56),M('3120','Plain',17,7.48),
    M('3085',null,10,1.31,'office',d(3),'For Mumbai office')];
  const L=(no,mill,m,kg,sent,rec,rm,rk)=>({id:uid(),design_no:no,mill,mtr:m,kg,sent_on:d(sent),expected_on:d(sent-10),received_on:rec==null?null:d(rec),recv_mtr:rm??null,recv_kg:rk??null,remarks:'',recv_remarks:'',created_by:'demo@gopiknitts.org',created_at:d(sent)+'T10:00:00'});
  const lots=[L('3121','Mill A (Pandesara)',25,6.5,4),L('3119','Mill B (Sachin)',30,5.7,13),L('3118','Mill A (Pandesara)',40,10,18,6,38,9.6)];
  return {moves,lots};
}
function lsLoad(){try{const j=JSON.parse(localStorage.getItem(LSK));if(j&&j.moves)return j}catch(e){}return seed()}
function lsSave(){try{localStorage.setItem(LSK,JSON.stringify({moves:ST.moves,lots:ST.lots}))}catch(e){}}
const db={
  async load(){
    if(G().DEMO){Object.assign(ST,lsLoad());ST.loaded=true;return}
    const sb=G().sb;
    const [m,l]=await Promise.all([sb.from(TB.m).select('*').order('moved_on',{ascending:false}).order('created_at',{ascending:false}),sb.from(TB.l).select('*').order('sent_on',{ascending:false})]);
    if(m.error||l.error){ST.missing=true;ST.loaded=true;return}
    ST.missing=false;ST.moves=m.data;ST.lots=l.data;ST.loaded=true;
  },
  L:k=>k==='m'?ST.moves:ST.lots,
  async save(k,row){
    const L=db.L(k);
    if(G().DEMO){
      if(!row.id){row={...row,id:uid(),created_by:G().S.email,created_at:new Date().toISOString()};L.unshift(row)}
      else{const i=L.findIndex(x=>x.id===row.id);L[i]={...L[i],...row};row=L[i]}
      lsSave();return row;
    }
    const sb=G().sb;let res;
    if(row.id){const {id,...rest}=row;res=await sb.from(TB[k]).update(rest).eq('id',id).select().single()}
    else res=await sb.from(TB[k]).insert(row).select().single();
    if(res.error)throw new Error(res.error.message);
    const i=L.findIndex(x=>x.id===res.data.id);if(i>=0)L[i]=res.data;else L.unshift(res.data);
    return res.data;
  },
  async insertMany(k,rows){
    if(!rows.length)return [];
    const L=db.L(k);
    if(G().DEMO){const out=rows.map(r=>({...r,id:uid(),created_by:G().S.email,created_at:new Date().toISOString()}));L.unshift(...out);lsSave();return out}
    const res=await G().sb.from(TB[k]).insert(rows).select();
    if(res.error)throw new Error(res.error.message);
    L.unshift(...res.data);return res.data;
  },
  async remove(k,id){
    if(!G().DEMO){const {error}=await G().sb.from(TB[k]).delete().eq('id',id);if(error)throw new Error(error.message)}
    const L=db.L(k),i=L.findIndex(x=>x.id===id);if(i>=0)L.splice(i,1);if(G().DEMO)lsSave();
  },
  async clearOpening(){
    if(!G().DEMO){const {error}=await G().sb.from(TB.m).delete().eq('kind','opening');if(error)throw new Error(error.message)}
    ST.moves=ST.moves.filter(x=>x.kind!=='opening');if(G().DEMO)lsSave();
  }
};

/* ---------------- stock maths ---------------- */
function stockMap(){
  const m=new Map();
  const get=no=>{const k=key(no);if(!m.has(k))m.set(k,{no:String(no).trim(),cat:'',om:0,ok:0,mm:0,mk:0,fm:0,fk:0,rem:[]});return m.get(k)};
  ST.moves.forEach(x=>{const s=get(x.design_no);
    if(x.kind==='opening'){s.om+=+x.mtr||0;s.ok+=+x.kg||0;if(x.category&&x.category!=='-')s.cat=x.category;if(x.remarks)s.rem.push(x.remarks)}
    else if(x.kind==='office'){s.fm+=+x.mtr||0;s.fk+=+x.kg||0}});
  ST.lots.forEach(x=>{if(!x.received_on)return;const s=get(x.design_no);s.mm+=+x.recv_mtr||0;s.mk+=+x.recv_kg||0});
  m.forEach(s=>{s.mtr=r2(s.om+s.mm-s.fm);s.kg=r2(s.ok+s.mk-s.fk)});
  return m;
}
const byNo=(a,b)=>String(a.no??a.design_no).localeCompare(String(b.no??b.design_no),undefined,{numeric:true});
const designNos=()=>{const set=new Map();(G().S.designs||[]).forEach(d=>set.set(key(d.design_no),d.design_no));stockMap().forEach(s=>set.set(key(s.no),s.no));return [...set.values()].sort((a,b)=>String(a).localeCompare(String(b),undefined,{numeric:true}))};
const millNames=()=>[...new Set([...(G().CFG.MILLS||[]),...ST.lots.map(x=>x.mill).filter(Boolean)])];

/* ---------------- shared bits ---------------- */
function injectCss(){
  if(document.getElementById('stock-css'))return;
  const st=document.createElement('style');st.id='stock-css';st.textContent=`
.slines{display:grid;gap:8px;margin-top:4px}
.sline{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr) minmax(0,1fr);gap:8px;align-items:start}
.sline .sm{grid-column:1/-1;margin-top:-4px}
.slh{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr) minmax(0,1fr);gap:8px;font-size:12px;color:var(--mut);margin-top:12px}
.stot{display:flex;gap:18px;flex-wrap:wrap;margin-top:6px;color:var(--mut);font-size:14px}.stot b{color:var(--ink)}
.sbd{font-size:11.5px;color:var(--mut);white-space:nowrap}
.swarn{background:var(--warnbg);border:1px solid #F3D9A8;border-radius:8px;padding:10px 12px;font-size:13px;margin-top:10px}
table.t td .btn{padding:5px 10px;font-size:12.5px}
`;document.head.appendChild(st);
}
const setupPanel=()=>`<div class="panel"><h2>One-time setup</h2><p>Run <b>stock.sql</b> once in Supabase → SQL Editor, then refresh this page.</p></div>`;
const search=(ph)=>`<div style="margin-top:14px"><input id="stq" type="search" placeholder="${ph}" value="${esc(ST.q)}" aria-label="Search"></div>`;
function lineRows(n,withAvail){
  let h='';for(let i=0;i<n;i++)h+=lineRow(i,withAvail);return h;
}
function lineRow(i,withAvail){
  return `<div class="sline" data-i="${i}"><input name="dno_${i}" list="dl-sdes" placeholder="Design no." autocomplete="off" aria-label="Design no. ${i+1}"><input name="mtr_${i}" type="number" step="any" inputmode="decimal" placeholder="Mtr" aria-label="Metres ${i+1}"><input name="kg_${i}" type="number" step="any" inputmode="decimal" placeholder="Kg" aria-label="Kg ${i+1}" data-auto="1">${withAvail?'<div class="sm mut" data-av></div>':''}</div>`;
}
const dl=()=>`<datalist id="dl-sdes">${designNos().map(n=>`<option value="${esc(n)}">`).join('')}</datalist>`;
// collect filled lines from a modal form
function readLines(v){
  const out=[];for(let i=0;i<60;i++){if(!(('dno_'+i) in v))break;const no=String(v['dno_'+i]||'').trim(),m=num(v['mtr_'+i]),k=num(v['kg_'+i]);
    if(!no&&m==null&&k==null)continue;if(!no)throw new Error(`Line ${i+1}: enter the design no.`);if(m==null&&k==null)throw new Error(`Design ${no}: enter mtr or kg`);
    out.push({design_no:no,mtr:m,kg:k})}
  if(!out.length)throw new Error('Add at least one design');return out;
}
// lines UI: add-line button, availability + auto kg from the design's stock ratio
function bindLines(f,withAvail){
  const box=f.querySelector('.slines');
  f.querySelector('[data-addline]').onclick=()=>{const n=box.querySelectorAll('.sline').length;box.insertAdjacentHTML('beforeend',lineRow(n,withAvail));box.lastElementChild.querySelector('input').focus()};
  box.addEventListener('input',e=>{
    const row=e.target.closest('.sline');if(!row)return;const i=row.dataset.i,map=stockMap();
    const s=map.get(key(f.elements['dno_'+i].value)),kg=f.elements['kg_'+i];
    if(e.target.name==='kg_'+i)kg.dataset.auto='0';
    if(withAvail){const av=row.querySelector('[data-av]');av.textContent=s?`In stock: ${f2(s.mtr)} mtr · ${f2(s.kg)} kg`:(f.elements['dno_'+i].value.trim()?'Not in stock':'')}
    const m=num(f.elements['mtr_'+i].value);
    if(kg.dataset.auto==='1'&&s&&s.mtr>0&&s.kg>0&&m!=null)kg.value=r2(m*s.kg/s.mtr);
  });
}

/* ================= SAMPLE STOCK ================= */
function vStock(){
  if(ST.missing)return `<div class="row"><h1>Sample stock</h1></div>${setupPanel()}`;
  const all=[...stockMap().values()].sort(byNo);
  const cats=[...new Set(all.map(s=>s.cat).filter(Boolean))].sort();
  const inS=all.filter(s=>s.mtr>0.001||s.kg>0.001);
  const tot=inS.reduce((a,s)=>({m:a.m+s.mtr,k:a.k+s.kg}),{m:0,k:0});
  const op=ST.moves.filter(x=>x.kind==='opening');const opOn=op.length?op.map(x=>x.moved_on).sort().pop():null;
  return `<div class="row"><h1>Sample stock</h1><span class="sp"></span>${canEdit()?`<label class="btn" style="cursor:pointer">Upload opening stock<input type="file" id="stfile" accept=".xlsx,.xls,.csv" hidden></label>`:''}</div>
  <div class="stot"><span><b>${inS.length}</b> designs in stock</span><span><b>${f2(r2(tot.m))}</b> mtr</span><span><b>${f2(r2(tot.k))}</b> kg</span>${opOn?`<span class="sm">Opening stock as on ${G().fd(opOn)}</span>`:''}</div>
  <div class="row" style="margin-top:14px;gap:10px"><div class="chips"><button class="chip ${ST.stab==='in'?'on':''}" data-st="tab:in">In stock · ${inS.length}</button><button class="chip ${ST.stab==='all'?'on':''}" data-st="tab:all">All · ${all.length}</button></div>
  ${cats.length>1?`<div class="chips"><button class="chip ${!ST.scat?'on':''}" data-st="cat:">All categories</button>${cats.map(c=>`<button class="chip ${ST.scat===c?'on':''}" data-st="cat:${esc(c)}">${esc(c)}</button>`).join('')}</div>`:''}</div>
  ${search('Search design no., category, remarks…')}<div id="stlst">${stockBody()}</div>`;
}
function stockBody(){
  const q=key(ST.q);
  const rows=[...stockMap().values()].sort(byNo).filter(s=>(ST.stab==='all'||s.mtr>0.001||s.kg>0.001)&&(!ST.scat||s.cat===ST.scat)&&(!q||[s.no,s.cat,...s.rem].some(v=>key(v).includes(q))));
  if(!rows.length)return `<div class="panel"><div class="empty">${ST.moves.length||ST.lots.length?'Nothing matches.':'No stock yet. Tap <b>Upload opening stock</b> and choose your Excel (D.No · Category · MTR · Weight · Remarks).'}</div></div>`;
  return `<div class="scroll" style="margin-top:10px;background:#fff"><table class="t"><tr><th>D.No.</th><th>Category</th><th class="n">Mtr</th><th class="n">Kg</th><th class="n">Opening</th><th class="n">+ From mill</th><th class="n">− To office</th><th>Remarks</th></tr>
  ${rows.map(s=>`<tr><td><span class="dno">${esc(s.no)}</span></td><td>${esc(s.cat||'—')}</td><td class="n"><b>${s.om||s.mm||s.fm?f2(s.mtr):'—'}</b></td><td class="n"><b>${f2(s.kg)}</b></td>
   <td class="n sbd">${f2(r2(s.om))} m · ${f2(r2(s.ok))} kg</td><td class="n sbd">${s.mm||s.mk?`${f2(r2(s.mm))} m · ${f2(r2(s.mk))} kg`:'—'}</td><td class="n sbd">${s.fm||s.fk?`${f2(r2(s.fm))} m · ${f2(r2(s.fk))} kg`:'—'}</td><td class="sm">${esc(s.rem.join('; '))}</td></tr>`).join('')}</table></div>`;
}

/* ---- opening stock upload ---- */
function loadXLSX(){
  if(window.XLSX)return Promise.resolve();
  return new Promise((ok,no)=>{const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';s.onload=ok;s.onerror=()=>no(new Error('Could not load the Excel reader. Check your internet and try again.'));document.head.appendChild(s)});
}
async function parseStock(file){
  await loadXLSX();
  const wb=XLSX.read(await file.arrayBuffer(),{type:'array'});
  for(const name of wb.SheetNames){
    const A=XLSX.utils.sheet_to_json(wb.Sheets[name],{header:1,blankrows:false,defval:null});
    const hi=A.findIndex(r=>r&&r.some(c=>/^\s*(d\.?\s*no|design)/i.test(String(c??''))));
    if(hi<0)continue;
    const H=A[hi].map(c=>String(c??'').trim().toLowerCase());
    const col=re=>H.findIndex(h=>re.test(h));
    const c={no:col(/^(d\.?\s*no|design)/),cat:col(/categ/),mtr:col(/^(mtr|mtrs|meter|metre|mts)/),kg:col(/^(weight|wt|kg)/),rem:col(/remark/)};
    if(c.mtr<0&&c.kg<0)throw new Error('Found the D.No. column but no MTR or Weight column.');
    const lines=[];let skipped=0;
    for(const r of A.slice(hi+1)){
      const no=r[c.no]==null?'':String(r[c.no]).trim(),m=c.mtr>=0?num(r[c.mtr]):null,k=c.kg>=0?num(r[c.kg]):null;
      if(!no){if(m!=null||k!=null)skipped++;continue}
      if(/^total/i.test(no))continue;
      lines.push({no,cat:c.cat>=0&&r[c.cat]!=null?String(r[c.cat]).trim():'',m:m||0,k:k||0,rem:c.rem>=0&&r[c.rem]!=null?String(r[c.rem]).trim():''});
    }
    if(!lines.length)continue;
    const agg=new Map();
    lines.forEach(l=>{const kk=key(l.no);const a=agg.get(kk)||{design_no:l.no,category:'',mtr:0,kg:0,rem:[],pieces:0};
      a.mtr+=l.m;a.kg+=l.k;a.pieces++;if(l.cat&&l.cat!=='-')a.category=l.cat;if(l.rem)a.rem.push(l.rem);agg.set(kk,a)});
    return {sheet:name,rows:lines.length,skipped,designs:[...agg.values()].map(a=>({...a,mtr:r2(a.mtr),kg:r2(a.kg)})).sort(byNo)};
  }
  throw new Error('Could not find a header row with "D.No." in this file.');
}
async function uploadOpening(file){
  let P;try{G().busy(true,'Reading the Excel…');P=await parseStock(file)}catch(e){G().busy(false);return G().toast(e.message||String(e),true)}G().busy(false);
  const tm=r2(P.designs.reduce((a,x)=>a+x.mtr,0)),tk=r2(P.designs.reduce((a,x)=>a+x.kg,0)),had=ST.moves.some(x=>x.kind==='opening');
  const fld=G().fld;
  G().modal('Upload opening stock',`<p style="margin:0">Read <b>${P.rows}</b> rows from “${esc(P.sheet)}” → <b>${P.designs.length}</b> designs · <b>${f2(tm)}</b> mtr · <b>${f2(tk)}</b> kg.${P.designs.some(d=>d.pieces>1)?' Rows with the same D.No. are added together.':''}</p>
   ${P.skipped?`<div class="swarn">${P.skipped} row${P.skipped>1?'s have':' has'} MTR/Weight but no D.No. and will be skipped.</div>`:''}
   ${had?`<div class="swarn"><b>This replaces the current opening stock.</b> Mill receipts and office entries are kept.</div>`:''}
   ${fld('on','Stock as on',today(),'date','required')}
   <div class="scroll" style="max-height:38vh;margin-top:10px"><table class="t"><tr><th>D.No.</th><th>Category</th><th class="n">Mtr</th><th class="n">Kg</th></tr>
   ${P.designs.map(d=>`<tr><td>${esc(d.design_no)}${d.pieces>1?` <span class="sm mut">×${d.pieces}</span>`:''}</td><td>${esc(d.category||'—')}</td><td class="n">${f2(d.mtr)}</td><td class="n">${f2(d.kg)}</td></tr>`).join('')}</table></div>`,
   {submit:had?'Replace opening stock':'Upload opening stock',onSubmit:async v=>{
     G().busy(true,'Saving…');
     try{await db.clearOpening();
       await db.insertMany('m',P.designs.map(d=>({kind:'opening',design_no:d.design_no,category:d.category||null,mtr:d.mtr,kg:d.kg,moved_on:v.on||today(),remarks:d.rem.join('; ')||null})))}
     finally{G().busy(false)}
     G().toast(`Opening stock saved · ${P.designs.length} designs`)}});
}

/* ================= MILL TRACKER ================= */
function vMill(){
  if(ST.missing)return `<div class="row"><h1>Mill tracker</h1></div>${setupPanel()}`;
  const open=ST.lots.filter(x=>!x.received_on),done=ST.lots.filter(x=>x.received_on);
  return `<div class="row"><h1>Mill tracker</h1><span class="sp"></span>${canEdit()?'<button class="btn pri" data-st="mill:new">+ Send to mill</button>':''}</div>
  <p class="sm mut" style="margin:6px 0 0">Received metres and kg are added to Sample stock.</p>
  <div class="chips" style="margin-top:14px"><button class="chip ${ST.mtab==='open'?'on':''}" data-st="mtab:open">At mill · ${open.length}</button><button class="chip ${ST.mtab==='done'?'on':''}" data-st="mtab:done">Received · ${done.length}</button></div>
  ${search('Search design no., mill…')}<div id="stlst">${millBody()}</div>
  ${G().oldMill?G().oldMill():''}`;
}
function millBody(){
  const q=key(ST.q),t=today();
  const rows=ST.lots.filter(x=>(ST.mtab==='open'?!x.received_on:!!x.received_on)&&(!q||[x.design_no,x.mill,x.remarks,x.recv_remarks].some(v=>key(v).includes(q))))
    .sort((a,b)=>ST.mtab==='open'?String(a.expected_on||a.sent_on).localeCompare(String(b.expected_on||b.sent_on)):String(b.received_on).localeCompare(String(a.received_on)));
  if(!rows.length)return `<div class="panel"><div class="empty">${ST.mtab==='open'?'Nothing at the mill.':'Nothing received yet.'}</div></div>`;
  const E=canEdit();
  if(ST.mtab==='open')return `<div class="scroll" style="margin-top:10px;background:#fff"><table class="t"><tr><th>D.No.</th><th>Mill</th><th>Sent</th><th class="n">Mtr</th><th class="n">Kg</th><th>Expected back</th><th></th></tr>
   ${rows.map(x=>{const late=x.expected_on?daysBetween(x.expected_on,t):null;
    return `<tr><td><span class="dno">${esc(x.design_no)}</span></td><td>${esc(x.mill)}${x.remarks?`<div class="sm mut">${esc(x.remarks)}</div>`:''}</td><td class="sm">${G().fd(x.sent_on)}</td><td class="n">${f2(x.mtr)}</td><td class="n">${f2(x.kg)}</td>
    <td class="sm">${x.expected_on?G().fd(x.expected_on):'—'}${late!=null?`<div>${late>0?`<span class="pill" style="--c:#C0392B">${late} day${late>1?'s':''} late</span>`:`<span class="pill" style="--c:#555">due in ${-late} day${late<-1?'s':''}</span>`}</div>`:''}</td>
    <td class="n" style="white-space:nowrap">${E?`<button class="btn pri" data-st="mill:recv" data-id="${x.id}">Received</button> <button class="btn ghost" data-st="mill:edit" data-id="${x.id}">Edit</button>`:''}</td></tr>`}).join('')}</table></div>`;
  return `<div class="scroll" style="margin-top:10px;background:#fff"><table class="t"><tr><th>D.No.</th><th>Mill</th><th>Sent</th><th>Received</th><th class="n">Days</th><th class="n">Sent mtr · kg</th><th class="n">Received mtr · kg</th><th></th></tr>
   ${rows.map(x=>`<tr><td><span class="dno">${esc(x.design_no)}</span></td><td>${esc(x.mill)}${x.recv_remarks||x.remarks?`<div class="sm mut">${esc(x.recv_remarks||x.remarks)}</div>`:''}</td><td class="sm">${G().fd(x.sent_on)}</td><td class="sm">${G().fd(x.received_on)}</td><td class="n">${daysBetween(x.sent_on,x.received_on)}</td>
   <td class="n">${f2(x.mtr)} · ${f2(x.kg)}</td><td class="n"><b>${f2(x.recv_mtr)} · ${f2(x.recv_kg)}</b></td><td class="n">${E?`<button class="btn ghost" data-st="mill:edit" data-id="${x.id}">Edit</button>`:''}</td></tr>`).join('')}</table></div>`;
}
function millNewModal(){
  const fld=G().fld,ret=G().CFG.MILL_RETURN_DAYS||10;
  G().modal('Send to mill',`<datalist id="dl-smill">${millNames().map(m=>`<option value="${esc(m)}">`).join('')}</datalist>${dl()}
   ${fld('mill','Mill','','text','required list="dl-smill" autocomplete="off"')}
   <div class="grid">${fld('sent_on','Sent on',today(),'date','required')}${fld('expected_on','Expected back',addDays(today(),ret),'date')}</div>
   <div class="slh"><span>Design no.</span><span>Mtr</span><span>Kg</span></div><div class="slines">${lineRows(3,false)}</div>
   <button type="button" class="btn ghost" data-addline style="justify-self:start">+ Add line</button>
   ${fld('remarks','Remarks (optional)','','text','placeholder="e.g. Dyeing, shade card #12"')}`,
   {submit:'Save',onOpen:f=>{bindLines(f,false);f.elements.sent_on.addEventListener('change',()=>{if(f.elements.sent_on.value)f.elements.expected_on.value=addDays(f.elements.sent_on.value,ret)})},
    onSubmit:async v=>{
      const mill=String(v.mill||'').trim();if(!mill)throw new Error('Enter the mill');
      const L=readLines(v);
      await db.insertMany('l',L.map(l=>({design_no:l.design_no,mill,mtr:l.mtr,kg:l.kg,sent_on:v.sent_on||today(),expected_on:v.expected_on||null,remarks:v.remarks.trim()||null})));
      G().toast(`${L.length} design${L.length>1?'s':''} sent to ${mill}`)}});
}
function millRecvModal(x){
  const fld=G().fld;
  G().modal(`Received from mill · ${x.design_no}`,`<p class="sm mut" style="margin:0">Sent to ${esc(x.mill)} on ${G().fd(x.sent_on)}: ${f2(x.mtr)} mtr · ${f2(x.kg)} kg. What comes back is added to Sample stock.</p>
   ${fld('received_on','Received on',today(),'date','required')}
   <div class="grid">${fld('recv_mtr','Received mtr',x.mtr??'','number','step="any" inputmode="decimal"')}${fld('recv_kg','Received kg',x.kg??'','number','step="any" inputmode="decimal"')}</div>
   ${fld('recv_remarks','Remarks (optional)','','text','placeholder="e.g. Shade OK"')}`,
   {submit:'Mark received',onSubmit:async v=>{
     if(num(v.recv_mtr)==null&&num(v.recv_kg)==null)throw new Error('Enter received mtr or kg');
     await db.save('l',{id:x.id,received_on:v.received_on||today(),recv_mtr:num(v.recv_mtr),recv_kg:num(v.recv_kg),recv_remarks:v.recv_remarks.trim()||null});
     ST.mtab='open';G().toast(`${x.design_no} received · added to stock`)}});
}
function millEditModal(x){
  const fld=G().fld;
  G().modal(`Edit mill entry · ${x.design_no}`,`<datalist id="dl-smill">${millNames().map(m=>`<option value="${esc(m)}">`).join('')}</datalist>${dl()}
   <div class="grid">${fld('design_no','Design no.',x.design_no,'text','required list="dl-sdes"')}${fld('mill','Mill',x.mill,'text','required list="dl-smill"')}</div>
   <div class="grid">${fld('sent_on','Sent on',x.sent_on,'date','required')}${fld('expected_on','Expected back',x.expected_on||'','date')}</div>
   <div class="grid">${fld('mtr','Sent mtr',x.mtr??'','number','step="any"')}${fld('kg','Sent kg',x.kg??'','number','step="any"')}</div>
   ${fld('remarks','Remarks',x.remarks||'','text')}
   <p class="sm mut" style="margin:6px 0 0">Receipt (clear the date to put it back to “At mill”)</p>
   <div class="grid">${fld('received_on','Received on',x.received_on||'','date')}<div></div></div>
   <div class="grid">${fld('recv_mtr','Received mtr',x.recv_mtr??'','number','step="any"')}${fld('recv_kg','Received kg',x.recv_kg??'','number','step="any"')}</div>
   <button type="button" class="btn ghost danger" data-st="mill:del" data-id="${x.id}" style="justify-self:start">Delete this entry</button>`,
   {submit:'Save',onSubmit:async v=>{
     const no=String(v.design_no||'').trim(),mill=String(v.mill||'').trim();if(!no||!mill)throw new Error('Design no. and mill are needed');
     const rec=v.received_on||null;
     await db.save('l',{id:x.id,design_no:no,mill,sent_on:v.sent_on,expected_on:v.expected_on||null,mtr:num(v.mtr),kg:num(v.kg),remarks:v.remarks.trim()||null,received_on:rec,recv_mtr:rec?num(v.recv_mtr):null,recv_kg:rec?num(v.recv_kg):null});
     G().toast('Saved')}});
}

/* ================= SENT TO OFFICE ================= */
function vOffice(){
  if(ST.missing)return `<div class="row"><h1>Sent to office</h1></div>${setupPanel()}`;
  return `<div class="row"><h1>Sent to office</h1><span class="sp"></span>${canEdit()?'<button class="btn pri" data-st="off:new">+ Send to office</button>':''}</div>
  <p class="sm mut" style="margin:6px 0 0">Everything sent here is taken out of Sample stock.</p>
  ${search('Search design no., remarks…')}<div id="stlst">${officeBody()}</div>`;
}
function officeBody(){
  const q=key(ST.q);
  const rows=ST.moves.filter(x=>x.kind==='office'&&(!q||[x.design_no,x.remarks,x.created_by].some(v=>key(v).includes(q)))).sort((a,b)=>String(b.moved_on).localeCompare(String(a.moved_on))||String(b.created_at).localeCompare(String(a.created_at)));
  if(!rows.length)return `<div class="panel"><div class="empty">${q?'Nothing matches.':'Nothing sent to the office yet.'}</div></div>`;
  const E=canEdit();
  return `<div class="scroll" style="margin-top:10px;background:#fff"><table class="t"><tr><th>Date</th><th>D.No.</th><th class="n">Mtr</th><th class="n">Kg</th><th>Remarks</th><th></th></tr>
  ${rows.map(x=>`<tr><td class="sm">${G().fd(x.moved_on)}</td><td><span class="dno">${esc(x.design_no)}</span></td><td class="n">${f2(x.mtr)}</td><td class="n">${f2(x.kg)}</td><td class="sm">${esc(x.remarks||'')}${x.created_by?`<div class="mut">${esc(String(x.created_by).split('@')[0])}</div>`:''}</td>
   <td class="n">${E?`<button class="btn ghost" data-st="off:edit" data-id="${x.id}">Edit</button>`:''}</td></tr>`).join('')}</table></div>`;
}
// over-stock check: shown once inside the form, a second tap sends anyway
function overStock(L,except){
  const map=stockMap();return L.map(l=>{const s=map.get(key(l.design_no));let have=s?s.mtr:0;if(except&&key(except.design_no)===key(l.design_no))have+=(+except.mtr||0);
    return l.mtr!=null&&l.mtr>have+0.001?`${l.design_no}: sending ${f2(l.mtr)} mtr, only ${f2(r2(have))} in stock`:null}).filter(Boolean);
}
function officeNewModal(){
  const fld=G().fld;let warned='';
  G().modal('Send to office',`${dl()}${fld('moved_on','Date',today(),'date','required')}
   <div class="slh"><span>Design no.</span><span>Mtr</span><span>Kg</span></div><div class="slines">${lineRows(3,true)}</div>
   <button type="button" class="btn ghost" data-addline style="justify-self:start">+ Add line</button>
   ${fld('remarks','Remarks (optional)','','text','placeholder="e.g. For Mumbai office / customer name"')}<div id="stwarn"></div>`,
   {submit:'Save',onOpen:f=>bindLines(f,true),onSubmit:async(v,f)=>{
     const L=readLines(v),over=overStock(L),sig=over.join('|');
     if(over.length&&warned!==sig){warned=sig;f.querySelector('#stwarn').innerHTML=`<div class="swarn"><b>More than the stock:</b><br>${over.map(esc).join('<br>')}<br>Tap Save again to send anyway.</div>`;return false}
     await db.insertMany('m',L.map(l=>({kind:'office',design_no:l.design_no,mtr:l.mtr,kg:l.kg,moved_on:v.moved_on||today(),remarks:v.remarks.trim()||null})));
     G().toast(`${L.length} design${L.length>1?'s':''} sent to office · stock updated`)}});
}
function officeEditModal(x){
  const fld=G().fld;let warned='';
  G().modal(`Edit · ${x.design_no}`,`${dl()}<div class="grid">${fld('moved_on','Date',x.moved_on,'date','required')}${fld('design_no','Design no.',x.design_no,'text','required list="dl-sdes"')}</div>
   <div class="grid">${fld('mtr','Mtr',x.mtr??'','number','step="any"')}${fld('kg','Kg',x.kg??'','number','step="any"')}</div>
   ${fld('remarks','Remarks',x.remarks||'','text')}<div id="stwarn"></div>
   <button type="button" class="btn ghost danger" data-st="off:del" data-id="${x.id}" style="justify-self:start">Delete this entry</button>`,
   {submit:'Save',onSubmit:async(v,f)=>{
     const no=String(v.design_no||'').trim();if(!no)throw new Error('Enter the design no.');
     const L=[{design_no:no,mtr:num(v.mtr),kg:num(v.kg)}],over=overStock(L,x),sig=over.join('|');
     if(over.length&&warned!==sig){warned=sig;f.querySelector('#stwarn').innerHTML=`<div class="swarn">${over.map(esc).join('<br>')}. Tap Save again to keep it.</div>`;return false}
     await db.save('m',{id:x.id,design_no:no,mtr:num(v.mtr),kg:num(v.kg),moved_on:v.moved_on,remarks:v.remarks.trim()||null});G().toast('Saved')}});
}

/* ================= events + routing ================= */
function confirmDel(k,id,what){
  G().modal('Delete entry?',`<p style="margin:0">Delete this ${what}? Sample stock is recalculated.</p>`,{submit:'Delete',onSubmit:async()=>{await db.remove(k,id);G().toast('Deleted')}});
}
document.addEventListener('click',e=>{
  const t=e.target.closest('[data-st]');if(!t)return;
  const [a,b]=t.dataset.st.split(/:(.*)/s),id=t.dataset.id;
  if(a==='tab'){ST.stab=b;return rerender()}
  if(a==='cat'){ST.scat=b;return rerender()}
  if(a==='mtab'){ST.mtab=b;return rerender()}
  if(!canEdit())return;
  if(a==='mill'){const x=ST.lots.find(l=>l.id===id);
    if(b==='new')return millNewModal();if(b==='recv'&&x)return millRecvModal(x);if(b==='edit'&&x)return millEditModal(x);
    if(b==='del'&&x){G().closeModal();return confirmDel('l',id,'mill entry')}}
  if(a==='off'){const x=ST.moves.find(m=>m.id===id);
    if(b==='new')return officeNewModal();if(b==='edit'&&x)return officeEditModal(x);
    if(b==='del'&&x){G().closeModal();return confirmDel('m',id,'office entry')}}
});
document.addEventListener('input',e=>{
  if(e.target.id!=='stq')return;ST.q=e.target.value;const l=document.getElementById('stlst');if(!l)return;
  const h=location.hash.slice(1);l.innerHTML=h==='mill'?millBody():h==='office'?officeBody():stockBody();
});
document.addEventListener('change',e=>{
  if(e.target.id!=='stfile')return;const f=e.target.files[0];e.target.value='';if(f&&canEdit())uploadOpening(f);
});
let lastPage='';
function rerender(){const app=document.getElementById('app');if(app)route(location.hash.slice(1)||'stock',app)}
async function route(h,app){
  injectCss();
  if(h!==lastPage){ST.q='';lastPage=h}
  if(!ST.loaded){app.innerHTML='<p class="mut">Loading…</p>';try{await db.load()}catch(err){app.innerHTML=`<div class="panel">Could not load: ${esc(err.message||err)}</div>`;return}
    if(location.hash.slice(1)!==h)return}
  app.innerHTML=h==='mill'?vMill():h==='office'?vOffice():vStock();
}
window.Stock={route,reload:async()=>{ST.loaded=false}};
})();
