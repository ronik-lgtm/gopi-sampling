/* Gopi Knitts – Fabric stock (finished rolls / taka), by design no., from the GK and GKPL "TOTAL STOCK" PDFs.
   Each upload is a full snapshot for one factory: it replaces that factory's stock. A design missing from the
   newest upload = 0 rolls there (sold / delivered).
   Design numbers: GK = XXXX or 11XXXX (same design), GKPL = 11XXX. 11XXXX is shown as XXXX.
   SAME_DESIGNS joins designs that are one fabric (2307 / 112307 = 11581).
   Tables: run fabric.sql once in Supabase → SQL Editor. */
(function(){
'use strict';
const G=()=>window.GK;
const esc=s=>G().esc(s);
const FC=Object.assign({SAME_DESIGNS:{'2307':'11581'},FACTORIES:{GK:'Gopi Knitts',GKPL:'Gopi Knitting Pvt Ltd'}},(window.APP_CONFIG||{}).FABRIC_STOCK||{});
const FACS=['GK','GKPL'];
const TB={u:'fabric_stock_uploads',l:'fabric_stock_lines',c:'fabric_stock_categories',dc:'fabric_stock_design_cats',a:'fabric_stock_aliases',t:'fabric_stock_design_tags'};
const ST={uploads:[],lines:[],cats:[],dcats:[],aliases:[],loaded:false,missing:false,tab:'designs',q:'',cat:'',grade:'fresh',fac:'',sort:'rolls',sel:new Set(),tier:'',dOwn:'',noMark:false,tags:[],noTags:false,mv:'',own:''};
const OWNERS=FC.OWNERS||['Ronik','Shyam','Mehulbhai','Tusharbhai','Sunilbhai','Gaurav','Bunty','SALE'];
const MOVES={running:'Running',dead:'Dead stock'};
// automatic stock bands per category: [A from, B from] rolls; below B = C. Change here or in config.js FABRIC_STOCK.TIERS
const TIERS=FC.TIERS||{BUBBLES:[40,24]};
const LSK='gk-fabric-demo-v1';
const uid=()=>crypto.randomUUID?crypto.randomUUID():'x'+Math.random().toString(36).slice(2)+Date.now();
const isAdmin=()=>G().S.role==='admin';
const canEdit=()=>G().canEdit();
const fmt=n=>(+n||0).toLocaleString('en-IN',{maximumFractionDigits:2});
const QK=q=>String(q??'').toUpperCase().replace(/×+/g,' ').replace(/\s+/g,' ').trim();
const GRADES={fresh:'Fresh',gr:'GR',second:'Second'};

/* ---------------- design numbers ---------------- */
function normNo(d){
  d=String(d??'').toUpperCase().trim().replace(/\s+/g,' ');
  const m=d.replace(/ /g,'').match(/^0*(\d+)([A-Z]?)$/);
  if(m){let n=m[1];if(n.length===6&&n.startsWith('11'))n=n.slice(2);d=n+m[2]}
  return FC.SAME_DESIGNS[d]||d;
}
// old short numbers (1–3 digits) are a separate series per product: D.NO-4 JARI ≠ SOFT NET D.NO-04
const FAMILIES=FC.FAMILIES||[[/\bJARI?\b/,'JARI'],[/SOFT\s*NET/,'SOFTNET']];
const famOf=s=>{const f=FAMILIES.find(([re])=>re.test(s));return f?f[1]:null};
// design no. read from the PDF's quality text, or null (then the row is kept by its name)
function autoNo(q){
  const s=QK(q);let m;
  if((m=s.match(/\bD\s*[.\-]?\s*NO\s*[.*:\-]*\s*(\d{1,6})/)||s.match(/^D-(\d{2,6})(?!\d)/))){
    const n=m[1].replace(/^0+(?=\d)/,''),fam=n.length<=3?famOf(s):null;return fam?`${n} (${fam})`:normNo(n)}
  if((m=s.match(/^GK\s*-?\s*(\d{3,5})(?![\d"])/)))return 'GK'+m[1];
  if((m=s.match(/^(\d{2,6})([A-Z](?![A-Z]))?(?![\d."'″])/)))return normNo(m[1]+(m[2]||''));
  return null;
}
let AL=new Map();
const designOf=q=>{const k=QK(q);if(AL.has(k)){const a=AL.get(k);return a?normNo(a):null}return autoNo(q)};
// "×××" (or "xxxx") as the category = second rolls; GKPL writes a date in front of it ("15/12/2026 ××××")
const isX=raw=>{const r=String(raw||'');return (/×/.test(r)&&!QK(r))||/×{2,}/.test(r)||/(^|[^A-Z])X{3,}([^A-Z]|$)/i.test(r)};
const catKey=raw=>isX(raw)?'SECOND':QK(raw);
function gradeOf(cat,q){
  const c=QK(cat),s=QK(q);
  if(isX(cat)||c==='SECOND'||/SECOND/.test(s))return 'second';
  if(c==='GR'||/(^|[\s\-(])GR($|[\s\-)])/.test(s))return 'gr';
  return 'fresh';
}
const pannaOf=l=>{const p=String(l.panna||'').trim();if(p&&!/^\?+$/.test(p))return /^\d+(\.\d+)?$/.test(p)?p+'"':p;const s=QK(l.quality);let m=s.match(/(\d{2,3}(?:\.\d+)?)\s*"/);if(m)return m[1]+'"';
  m=s.match(/^\d{3,6}[A-Z]?\s+(\d{2,3})(?=\s|$)/);return m?m[1]+'"':''};
// stock by width (panna) of one design, for the chosen grade / factory; widest first, unknown width last
function widthsOf(d,grade,fac){
  const out=[];d.w.forEach((v,w)=>{const n=fac?sumG(v.f[fac],grade):sumG(v.g,grade);if(Math.abs(n)>1e-9)out.push({w,n,facs:FACS.filter(f=>sumG(v.f[f],grade))})});
  return out.sort((a,b)=>(!a.w)-(!b.w)||parseFloat(b.w)-parseFloat(a.w));
}
// chadti exactly as written in the stock PDF ("?" stays "?", blank stays blank); several values joined with " / "
const chadtiOfLines=(L,fac)=>[...new Set(L.filter(l=>!fac||l.factory===fac).map(l=>String(l.chadti||'').trim()).filter(Boolean))].join(' / ');
const chadtiTxt=(d,fac)=>{const c=chadtiOfLines(d.lines,fac);return c?'Chadti '+c:''};
const multiW=W=>W.filter(x=>x.w).length>1;
function widthLabel(d,grade,fac){ // "Width 94\"" or "2 widths: 105\" (71) · 94\" (59)"
  const W=widthsOf(d,grade,fac);if(!W.length)return '';
  if(!multiW(W))return W[0].w?`Width ${W[0].w}`:'';
  return `${W.filter(x=>x.w).length} widths: `+W.map(x=>`${x.w||'width n/a'} (${fmt(x.n)})`).join(' · ');
}

/* ---------------- PDF reading ---------------- */
let PDFJS=null;
async function loadPdfJs(){
  if(PDFJS)return PDFJS;
  const base=FC.PDFJS_URL||'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
  try{PDFJS=await import(base+'pdf.min.mjs');PDFJS.GlobalWorkerOptions.workerSrc=base+'pdf.worker.min.mjs'}
  catch(e){PDFJS=null;throw new Error('The PDF reader did not load. Check the internet and try again.')}
  return PDFJS;
}
async function pdfItems(buf){
  const lib=await loadPdfJs();
  const doc=await lib.getDocument({data:new Uint8Array(buf)}).promise,out=[];
  for(let p=1;p<=doc.numPages;p++){
    const pg=await doc.getPage(p),tc=await pg.getTextContent();
    tc.items.forEach(it=>{if(it.str&&it.str.trim())out.push({p,x:it.transform[4],y:it.transform[5],s:it.str.trim()})});
  }
  return out;
}
const COLS=[['category',/^CATEGORY/],['status',/^STATUS/],['machine',/^MACHINE/],['quality',/^QUALITY/],['panna',/^PANNA/],['chadti',/^CHADTI/],['rolls',/(CL|TAKA|SUM)/]];
// text items (page, x, y, text) → stock lines. Columns are found from the header row (CATEGORY … QUALITY …).
function parseItems(items,fileName){
  const pages=[...new Set(items.map(i=>i.p))].sort((a,b)=>a-b),rows=[];
  pages.forEach(p=>{
    const its=items.filter(i=>i.p===p).sort((a,b)=>b.y-a.y||a.x-b.x);
    const ys=[...new Set(its.map(i=>Math.round(i.y)))].sort((a,b)=>b-a),gaps=[];
    for(let i=1;i<ys.length;i++){const g=ys[i-1]-ys[i];if(g>2)gaps.push(g)}
    gaps.sort((a,b)=>a-b);const tol=Math.max(2.5,(gaps[Math.floor(gaps.length/2)]||12)*.4);
    let cur=null;
    its.forEach(i=>{if(cur&&Math.abs(cur.y-i.y)<=tol){cur.items.push(i)}else{cur={y:i.y,items:[i]};rows.push(cur)}});
  });
  let cols=null,cat='',pdfTotal=null;const lines=[],catTotals={},skipped=[];
  rows.forEach(r=>{
    const txt=r.items.map(i=>i.s.toUpperCase());
    if(txt.some(t=>t.startsWith('CATEGORY'))&&txt.some(t=>t.startsWith('QUALITY'))){
      cols=[];r.items.forEach(i=>{const c=COLS.find(([,re])=>re.test(i.s.toUpperCase()));if(c&&!cols.some(x=>x.k===c[0]))cols.push({k:c[0],x:i.x})});return}
    if(!cols)return;
    const cell={};
    r.items.slice().sort((a,b)=>a.x-b.x).forEach(i=>{
      let best=null,bd=1e9;cols.forEach(c=>{const d=Math.abs(i.x-c.x);if(d<bd){bd=d;best=c.k}});
      cell[best]=(cell[best]?cell[best]+' ':'')+i.s});
    const rc=(cell.category||'').trim();
    if(/\bTOTAL$/i.test(rc)){const n=Number(String(cell.rolls||'').replace(/,/g,''));catTotals[QK(rc.replace(/\s*TOTAL$/i,''))]=isFinite(n)?n:null;return}
    if(rc)cat=rc;
    const q=(cell.quality||'').replace(/×+/g,' ').replace(/\s+/g,' ').trim();
    const rolls=cell.rolls==null?null:Number(String(cell.rolls).replace(/,/g,''));
    if(!q&&!rc&&!cell.machine&&!cell.status&&rolls!=null&&isFinite(rolls)){pdfTotal=rolls;return}
    if(rolls==null||!isFinite(rolls)){if(q||rc)skipped.push(Object.values(cell).join(' '));return}
    lines.push({category:cat.replace(/\s+/g,' ').trim(),quality:q||cat,panna:(cell.panna||'').trim()||null,chadti:(cell.chadti||'').trim()||null,
      machine:(cell.machine||'').trim()||null,status:(cell.status||'').trim()||null,rolls});
  });
  if(!cols)throw new Error('Could not find the CATEGORY / QUALITY header in this PDF. Is it the TOTAL STOCK report?');
  const fn=String(fileName||'');
  const factory=/GKPL/i.test(fn)?'GKPL':/GK/i.test(fn)?'GK':(cols.some(c=>c.k==='panna')?'GKPL':'GK');
  const dm=fn.match(/(\d{1,2})[-_.](\d{1,2})[-_.](\d{4})/);
  const date=dm?`${dm[3]}-${dm[2].padStart(2,'0')}-${dm[1].padStart(2,'0')}`:G().today();
  const sum=lines.reduce((a,l)=>a+l.rolls,0);
  const catSum={};lines.forEach(l=>{const k=QK(l.category);catSum[k]=(catSum[k]||0)+l.rolls});
  const catBad=Object.entries(catTotals).filter(([k,v])=>v!=null&&Math.abs((catSum[k]||0)-v)>.001).map(([k,v])=>`${k}: PDF ${v}, read ${catSum[k]||0}`);
  return {factory,date,lines,pdfTotal,sum,catBad,skipped};
}
window.FabricParse={parseItems,autoNo,normNo,gradeOf};

/* ---------------- data ---------------- */
function lsLoad(){try{const j=JSON.parse(localStorage.getItem(LSK));if(j&&j.uploads)return j}catch(e){}return {uploads:[],lines:[],cats:[],dcats:[],aliases:[],tags:[]}}
function lsSave(){try{localStorage.setItem(LSK,JSON.stringify({uploads:ST.uploads,lines:ST.lines,cats:ST.cats,dcats:ST.dcats,aliases:ST.aliases,tags:ST.tags}))}catch(e){G().toast('Browser storage full — demo changes may not persist',true)}}
const byDate=(a,b)=>(b.report_date||'').localeCompare(a.report_date||'')||(b.created_at||'').localeCompare(a.created_at||'');
const upsOf=f=>ST.uploads.filter(u=>u.factory===f).sort(byDate);
const latest=f=>upsOf(f)[0]||null;
const previous=f=>upsOf(f)[1]||null;
async function selectAll(q){ // pages past Supabase's 1000-row limit
  const out=[];for(let from=0;;from+=1000){const {data,error}=await q().range(from,from+999);if(error)throw error;out.push(...data);if(data.length<1000)break}return out;
}
const db={
  async load(){
    if(G().DEMO){Object.assign(ST,lsLoad());ST.tags=ST.tags||[]}
    else{
      const sb=G().sb;
      const [u,c,dc,a]=await Promise.all([sb.from(TB.u).select('*'),sb.from(TB.c).select('*'),sb.from(TB.dc).select('*'),sb.from(TB.a).select('*')]);
      if(u.error||c.error||dc.error||a.error){ST.missing=true;ST.loaded=true;return}
      ST.missing=false;ST.uploads=u.data;ST.cats=c.data;ST.dcats=dc.data;ST.aliases=a.data;
      const tg=await sb.from(TB.t).select('*');ST.noTags=!!tg.error;ST.tags=tg.error?[]:tg.data;
      const ids=FACS.flatMap(f=>upsOf(f).slice(0,2).map(x=>x.id));
      ST.lines=ids.length?await selectAll(()=>sb.from(TB.l).select('*').in('upload_id',ids).order('id')):[];
    }
    AL=new Map(ST.aliases.map(a=>[a.quality,a.design_no||'']));
    ST.loaded=true;
  },
  async insert(t,rows){
    if(!rows.length)return [];
    if(G().DEMO){const out=rows.map(r=>({id:uid(),created_at:new Date().toISOString(),...r}));ST[{[TB.u]:'uploads',[TB.l]:'lines',[TB.c]:'cats',[TB.dc]:'dcats',[TB.a]:'aliases',[TB.t]:'tags'}[t]].push(...out);lsSave();return out}
    const out=[];for(let i=0;i<rows.length;i+=500){const {data,error}=await G().sb.from(t).insert(rows.slice(i,i+500)).select();if(error)throw new Error(error.message);out.push(...data)}
    return out;
  },
  async upsert(t,row,on){
    if(G().DEMO){const L=ST[{[TB.dc]:'dcats',[TB.a]:'aliases',[TB.t]:'tags'}[t]];(Array.isArray(row)?row:[row]).forEach(r=>{const i=L.findIndex(x=>x[on]===r[on]);if(i>=0)L[i]={...L[i],...r};else L.push(r)});lsSave();return}
    const {error}=await G().sb.from(t).upsert(row,{onConflict:on});if(error)throw new Error(error.message);
  },
  async update(t,id,patch){
    if(G().DEMO){const L=ST[{[TB.c]:'cats',[TB.u]:'uploads'}[t]],x=L.find(y=>y.id===id);Object.assign(x,patch);lsSave();return}
    const {error}=await G().sb.from(t).update(patch).eq('id',id);if(error)throw new Error(error.code==='23505'?'That name is already used':error.message);
  },
  async del(t,col,val){
    if(G().DEMO){
      const k={[TB.u]:'uploads',[TB.l]:'lines',[TB.c]:'cats',[TB.dc]:'dcats',[TB.a]:'aliases',[TB.t]:'tags'}[t];ST[k]=ST[k].filter(x=>x[col]!==val);
      if(t===TB.u)ST.lines=ST.lines.filter(x=>x.upload_id!==val);lsSave();return}
    const {error}=await G().sb.from(t).delete().eq(col,val);if(error)throw new Error(error.message);
  }
};
async function reload(){ST.loaded=false;if(!G().DEMO)await db.load();else{AL=new Map(ST.aliases.map(a=>[a.quality,a.design_no||'']));ST.loaded=true}}

/* ---------------- categories ---------------- */
const catById=id=>ST.cats.find(c=>c.id===id);
function catOfRaw(raw){const k=catKey(raw);return ST.cats.find(c=>(c.pdf_names||[]).includes(k))||null}
const catName=c=>c?c.name:'—';
// save a hand-set category (design no. or 'Q:' row key), update the page at once, and check the database really has it
async function saveDcat(k,v){
  if(v)await db.upsert(TB.dc,{design_no:k,category_id:v},'design_no');else await db.del(TB.dc,'design_no',k);
  if(!G().DEMO){const i=ST.dcats.findIndex(x=>x.design_no===k);if(v){if(i>=0)ST.dcats[i]={design_no:k,category_id:v};else ST.dcats.push({design_no:k,category_id:v})}else if(i>=0)ST.dcats.splice(i,1);
    const r=await G().sb.from(TB.dc).select('category_id').eq('design_no',k).maybeSingle();
    if(r.error)throw new Error('Could not check the save: '+r.error.message);
    if((r.data?r.data.category_id:'')!==(v||''))throw new Error('The database did not keep this change. Sign out and in again, then retry.')}
}
const dcatOf=no=>{const r=ST.dcats.find(x=>x.design_no===no);return r?catById(r.category_id):null};
const sortCats=()=>ST.cats.slice().sort((a,b)=>(a.sort??999)-(b.sort??999)||a.name.localeCompare(b.name));

/* ---------------- running / dead + owner (for clearance) ---------------- */
const tagOf=no=>ST.tags.find(t=>t.design_no===no)||{};
async function setTag(no,patch){
  const cur=tagOf(no),row={design_no:no,movement:cur.movement||null,owner:cur.owner||null,...patch};
  if(cur.remarks!=null||'remarks' in patch)row.remarks=('remarks' in patch?patch.remarks:cur.remarks)||null;
  if(!row.movement&&!row.owner&&!row.remarks){await db.del(TB.t,'design_no',no);if(!G().DEMO){const i=ST.tags.findIndex(t=>t.design_no===no);if(i>=0)ST.tags.splice(i,1)}return}
  row.updated_at=new Date().toISOString();row.updated_by=(G().S.user&&G().S.user.email)||null;
  if(row.movement==='dead'&&cur.movement!=='dead'&&!ST.noMark){row.marked_at=row.updated_at;row.rolls_at_mark=rollsNow(no)}
  try{
    try{await db.upsert(TB.t,row,'design_no')}
    catch(e){if(!/rolls_at_mark|marked_at/i.test(e.message||''))throw e;ST.noMark=true;delete row.marked_at;delete row.rolls_at_mark;await db.upsert(TB.t,row,'design_no')}
  }catch(e){if(/remarks/i.test(e.message||''))throw new Error('Remarks need a one-time database update: run fabric_tags_remarks.sql in Supabase.');throw e}
  if(!G().DEMO){const i=ST.tags.findIndex(t=>t.design_no===no);if(i>=0)ST.tags[i]={...ST.tags[i],...row};else ST.tags.push(row);
    const r=await G().sb.from(TB.t).select('movement,owner').eq('design_no',no).maybeSingle();
    if(r.error)throw new Error('Could not check the save: '+r.error.message);
    if(!r.data||(r.data.movement||null)!==(row.movement||null)||(r.data.owner||null)!==(row.owner||null))throw new Error('The database did not keep this change. Sign out and in again, then retry.')}
}
// rows without a design no. are tagged by factory + PDF quality text + panna (stays the same across uploads)
const okey=o=>`Q:${o.factory}|${QK(o.quality)}|${pannaOf(o)||''}`;
function tagPass(key){const t=tagOf(key),m=t.movement||'',o=t.owner||'';
  if(ST.mv&&(ST.mv==='none'?m:m!==ST.mv))return false;if(ST.own&&(ST.own==='__none'?o:o!==ST.own))return false;return true}
function tagCtl(no,lbl){
  if(ST.noTags)return '';const t=tagOf(no);
  if(!isAdmin())return (t.movement?`<span class="pill" style="--c:${t.movement==='dead'?'#C0392B':'#1E8449'}">${MOVES[t.movement]}</span> `:'')+(t.owner?`<span class="pill" style="--c:#5B4B8A">${esc(t.owner)}</span>`:'')+(t.movement==='dead'&&t.remarks?` <span class="sm" style="color:#991B1B">Remark: ${esc(t.remarks)}</span>`:'');
  const pills=`<span class="fs-pills">${t.movement?`<span class="fs-p ${t.movement}">${MOVES[t.movement]}</span>`:''}${t.owner?`<span class="fs-p set">${esc(t.owner)}</span>`:''}</span>`;
  return pills+`<select data-fstag="movement" data-no="${esc(no)}" data-lbl="${esc(lbl||no)}" class="fs-tag ${t.movement||'unset'}" aria-label="Running or dead stock"><option value="">Running / Dead?</option>${Object.entries(MOVES).map(([k,v])=>`<option value="${k}" ${t.movement===k?'selected':''}>${v}</option>`).join('')}</select>
   <select data-fstag="owner" data-no="${esc(no)}" data-lbl="${esc(lbl||no)}" class="fs-tag ${t.owner?'set':'unset'}" aria-label="Owner"><option value="">Owner?</option>${OWNERS.map(o=>`<option ${t.owner===o?'selected':''}>${esc(o)}</option>`).join('')}${t.owner&&!OWNERS.includes(t.owner)?`<option selected>${esc(t.owner)}</option>`:''}</select>
   ${t.movement==='dead'?`<input data-fstag="remarks" data-no="${esc(no)}" data-lbl="${esc(lbl||no)}" class="fs-rem" value="${esc(t.remarks||'')}" placeholder="Remark: how to clear this stock…" aria-label="Remark for clearing">`:''}`;
}
const tagTxt=no=>{const t=tagOf(no);return [t.movement?MOVES[t.movement]:'',t.owner?'Owner: '+t.owner:'',t.movement==='dead'&&t.remarks?'Remark: '+t.remarks:''].filter(Boolean).join('  ·  ')};

/* ---------------- stock ---------------- */
const zero=()=>({fresh:0,gr:0,second:0});
const sumG=(o,g)=>g==='all'||g==='allc'?o.fresh+o.gr+o.second:g==='fg'?o.fresh+o.gr:o[g]||0;
function snapshot(which){ // which: 'latest' | 'previous'
  const ups=FACS.map(f=>which==='latest'?latest(f):previous(f)).filter(Boolean),ids=new Set(ups.map(u=>u.id));
  const dmap=new Map(),others=[];
  ST.lines.filter(l=>ids.has(l.upload_id)).forEach(l=>{
    const no=designOf(l.quality),gr=gradeOf(l.category,l.quality),fac=l.factory,L={...l,grade:gr,rawCat:catOfRaw(l.category)};
    if(!no){others.push(L);return}
    let d=dmap.get(no);if(!d){d={no,g:zero(),f:{GK:zero(),GKPL:zero()},lines:[],pannas:new Set(),w:new Map()};dmap.set(no,d)}
    d.g[gr]+=l.rolls;d.f[fac][gr]+=l.rolls;d.lines.push(L);const p=pannaOf(l);if(p)d.pannas.add(p);
    if(!d.w.has(p))d.w.set(p,{g:zero(),f:{GK:zero(),GKPL:zero()}});const wv=d.w.get(p);wv.g[gr]+=l.rolls;wv.f[fac][gr]+=l.rolls;
  });
  // a design's category is only what you set: the category written in the stock PDF is ignored
  dmap.forEach(d=>{d.cat=dcatOf(d.no)});
  // rows without a design no.: the category you set for that row, else the PDF's (existing categories only)
  others.forEach(o=>{o.cat=dcatOf(okey(o))||o.rawCat});
  return {ups,designs:dmap,others};
}
// Before 17 Dec 2026 (2 pm) a design without a category set by hand took the PDF's category.
// Keep those as they were by saving them once as hand-set; designs that first appear in later uploads start with no category.
const FREEZE_BEFORE=FC.CATEGORY_FREEZE||'2026-12-17T14:00:00+05:30';let FROZE=false;
async function freezeOldCats(){
  if(FROZE||!isAdmin()||ST.missing)return;FROZE=true;
  const cut=new Date(FREEZE_BEFORE).getTime(),old=new Set(ST.uploads.filter(u=>u.created_at&&new Date(u.created_at).getTime()<cut).map(u=>u.id));
  if(!old.size)return;
  const has=new Set(ST.dcats.map(x=>x.design_no)),w=new Map();
  ST.lines.forEach(l=>{if(!old.has(l.upload_id))return;const no=designOf(l.quality);if(!no||has.has(no))return;const c=catOfRaw(l.category);if(!c)return;
    const gr=gradeOf(l.category,l.quality);if(!w.has(no))w.set(no,new Map());const m=w.get(no);m.set(c.id,(m.get(c.id)||0)+(gr==='fresh'?1000:1)*Math.max(0,l.rolls))});
  const rows=[];w.forEach((m,no)=>{let best=null,bv=-1;m.forEach((v,k)=>{if(v>bv){bv=v;best=k}});if(best)rows.push({design_no:no,category_id:best})});
  if(!rows.length)return;
  try{for(let i=0;i<rows.length;i+=200)await db.upsert(TB.dc,rows.slice(i,i+200),'design_no');await reload();invalidate();G().toast(`Kept the categories of ${rows.length} designs as they were`)}catch(e){console.warn('category freeze',e)}
}
let SNAP=null;const snap=()=>SNAP||(SNAP=snapshot('latest'));
const invalidate=()=>{SNAP=null};

/* ---------------- photos (design library is the one master) ---------------- */
function libOf(no){
  const L=(G().S.designs||[]).filter(d=>normNo(d.design_no)===no||String(d.design_no).trim().toUpperCase()===no);
  return L.find(d=>d.swatch_url||d.swatch2_url)||L[0]||null;
}
const photoOf=no=>{const d=libOf(no);return d?(d.swatch_url||d.swatch2_url||d.front_url||null):null};
async function setPhoto(no,file){
  const g=G();g.busy(true,'Uploading photo…');
  try{
    const url=await g.api.upload(file,1600,.82),d=libOf(no);
    if(d)await g.api.save('des',{id:d.id,swatch_url:url});else await g.api.save('des',{design_no:no,swatch_url:url});
    if(g.fillLists)g.fillLists();g.toast(`Photo saved for ${no}`);
  }finally{g.busy(false)}
}

/* ---------------- bulk photos: files named by design no. (2389.jpg) ---------------- */
function noFromFile(name){
  let b=String(name).replace(/\.[a-z0-9]+$/i,'').trim();
  b=b.replace(/\s*\(\d+\)$/,'').replace(/\s*copy(\s*\d+)?$/i,'').replace(/^(D\.?\s*NO\.?|DESIGN)\s*[-:.]?\s*/i,'').trim();
  return b?normNo(b):null;
}
let BULK=[];
function bulkPhotosModal(files){
  const g=G(),inStock=snap().designs,seen={};
  BULK=files.filter(f=>/^image\//.test(f.type)||/\.(jpe?g|png|webp)$/i.test(f.name)).map(f=>({f,no:noFromFile(f.name)}));
  BULK.forEach(b=>{if(b.no)seen[b.no]=(seen[b.no]||0)+1});
  const skipped=files.length-BULK.length,rows=BULK.map((b,i)=>{
    const has=b.no&&photoOf(b.no),stock=b.no&&inStock[b.no],dup=b.no&&seen[b.no]>1;
    const st=!b.no?'<span class="fs-pill bad">No design no. in name</span>':dup?'<span class="fs-pill bad">Same design twice: last one wins</span>':has?'<span class="fs-pill">Has a photo</span>':stock?'<span class="fs-pill ok">New photo</span>':'<span class="fs-pill">Not in stock: goes to design library</span>';
    return `<tr><td>${esc(b.f.name)}</td><td><b>${esc(b.no||'–')}</b></td><td>${st}</td></tr>`}).join('');
  const nHas=BULK.filter(b=>b.no&&photoOf(b.no)).length;
  g.modal('Bulk photo upload',`<p class="sm mut" style="margin:0">Each photo is saved to the design named in the file name (2389.jpg → design 2389). JPG or PNG; iPhone HEIC photos must be exported as JPG first.</p>
   ${skipped?`<div class="fs-warn">${skipped} file(s) are not photos and were left out.</div>`:''}
   ${nHas?`<label class="sm" style="display:flex;gap:8px;align-items:center;margin:10px 0 0"><input type="checkbox" id="fs-brep"> Replace the existing photo for ${nHas} design(s) that already have one</label>`:''}
   <div style="max-height:52vh;overflow:auto;margin-top:10px"><table class="fs-tbl" style="width:100%"><thead><tr><th>File</th><th>Design</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`,
   {submit:'Upload photos',onSubmit:async()=>{
     const rep=!!(document.getElementById('fs-brep')||{}).checked,last={};
     BULK.forEach(b=>{if(b.no)last[b.no]=b});
     const todo=Object.values(last).filter(b=>rep||!photoOf(b.no));
     if(!todo.length)throw new Error('Nothing to upload: every design here already has a photo. Tick “Replace” to overwrite.');
     let ok=0;const bad=[];
     try{
       for(let i=0;i<todo.length;i++){const b=todo[i];g.busy(true,`Uploading photo ${i+1} of ${todo.length} (${b.no})…`);
         try{const url=await g.api.upload(b.f,1600,.82),d=libOf(b.no);
           if(d)await g.api.save('des',{id:d.id,swatch_url:url});else await g.api.save('des',{design_no:b.no,swatch_url:url});ok++}
         catch(e){bad.push(b.f.name)}}
     }finally{g.busy(false)}
     if(g.fillLists)g.fillLists();rerender();
     g.toast(`${ok} photo(s) saved`+(bad.length?`. Failed: ${bad.slice(0,4).join(', ')}${bad.length>4?'…':''}`:''),!!bad.length);
   }});
}

/* ---------------- styles ---------------- */
function injectCss(){
  if(document.getElementById('fabric-css'))return;
  const st=document.createElement('style');st.id='fabric-css';st.textContent=`
.fs-top{display:flex;gap:10px;flex-wrap:wrap;margin-top:8px}
.fs-kpi{background:#fff;border:1px solid var(--line);border-radius:10px;padding:10px 14px;min-width:120px}
.fs-kpi .l{font-size:11px;color:var(--mut);text-transform:uppercase;letter-spacing:.05em}
.fs-kpi .v{font-size:20px;font-weight:700;margin-top:2px;font-variant-numeric:tabular-nums}
.fs-kpi .s{font-size:12px;color:var(--mut)}
.fs-bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px}
.fs-row{display:grid;grid-template-columns:26px 48px minmax(0,1fr) auto;gap:10px;align-items:center;padding:9px 12px;border-top:1px solid #F0F0F1;cursor:pointer}
.fs-row:first-child{border-top:0}.fs-row:hover{background:#FAFAFA}
.fs-row input[type=checkbox]{width:18px;height:18px;margin:0;accent-color:var(--brand)}
.fs-th{width:48px;height:48px;border-radius:6px;background:#F1F1F2 center/cover no-repeat;display:flex;align-items:center;justify-content:center;font-size:9px;color:#9A9AA0;text-align:center;overflow:hidden}
.fs-th img{width:100%;height:100%;object-fit:cover}
.fs-n{text-align:right;font-variant-numeric:tabular-nums}
.fs-n b{font-size:17px}.fs-n .sm{white-space:nowrap}
.fs-sub{font-size:12px;color:var(--mut);margin-top:2px}
.fs-sub .pill{margin-right:4px}
.fs-w{display:inline-block;margin-right:10px;white-space:nowrap}.fs-w b{color:var(--ink);font-weight:600}.fs-w i{font-style:normal;font-size:10.5px;color:#9A9AA0;margin-left:3px}
.fs-sel{position:sticky;bottom:10px;margin-top:14px;background:var(--ink,#1f1f1f);color:#fff;border-radius:12px;padding:10px 14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;box-shadow:0 6px 20px rgba(0,0,0,.18);z-index:5}
.fs-sel .btn{background:#fff;color:var(--ink,#1f1f1f);border-color:#fff}
.fs-sel .btn.ghost{background:transparent;color:#fff;border-color:rgba(255,255,255,.4)}
.fs-ph{width:100%;max-height:300px;object-fit:contain;border-radius:8px;background:#F6F6F7;display:block}
.fs-noph{height:140px;border-radius:8px;background:#F6F6F7;display:flex;align-items:center;justify-content:center;color:var(--mut);font-size:13px}
.fs-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1px;background:var(--line);border:1px solid var(--line);border-radius:8px;overflow:hidden;margin-top:8px}
.fs-grid div{background:#fff;padding:7px 9px;font-size:13px;font-variant-numeric:tabular-nums}
.fs-grid .h{background:#FAFAFA;font-size:11px;color:var(--mut)}
.fs-tbl{border-collapse:collapse;font-size:13px}.fs-tbl th{text-align:left;font-weight:600;color:var(--mut,#64748b);padding:6px 8px;border-bottom:1px solid var(--line,#e5e7eb)}.fs-tbl td{padding:6px 8px;border-bottom:1px solid var(--line,#e5e7eb);word-break:break-all}
.fs-pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;background:var(--surface-2,#f1f5f9);white-space:nowrap}.fs-pill.ok{background:#DCFCE7;color:#166534}.fs-pill.bad{background:#FEE2E2;color:#991B1B}
.fs-rem{flex:1 1 240px;min-width:200px;height:28px!important;min-height:0!important;padding:2px 8px!important;font-size:12px!important;border-radius:8px!important;border-color:#FCA5A5!important}
.fs-sc tr.on td{background:var(--surface-2,#F2F4F7)}.fs-sc tbody tr:hover td{background:var(--hover,#F7F8FA)}.fs-scroll{overflow-x:auto}
.fs-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.fs-head h1{margin:0}
.fs-sum{display:flex;align-items:baseline;gap:6px 16px;flex-wrap:wrap;margin-top:10px;padding:12px 14px;border:1px solid var(--line);border-radius:12px;background:var(--card,#fff)}
.fs-big{font-size:24px;font-weight:700;font-variant-numeric:tabular-nums}
.fs-tabs{display:flex!important;flex-wrap:nowrap!important;overflow-x:auto;margin-top:12px;scrollbar-width:none;width:max-content;max-width:100%}.fs-tabs::-webkit-scrollbar{display:none}.fs-tabs .chip{white-space:nowrap;flex:none}
.fs-srch{display:flex;gap:8px;margin-top:12px}.fs-srch input{flex:1;min-width:0}
.fs-badge{display:inline-block;min-width:18px;padding:0 5px;border-radius:9px;background:#A20013;color:#fff;font-size:11px;line-height:18px;text-align:center}
.fs-act{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.fs-achip{border:1px solid var(--line);background:var(--surface-2,#F2F4F7);color:inherit;border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer}.fs-achip.ghost{background:none}
.fs-fpanel{margin-top:8px;padding:12px;border:1px solid var(--line);border-radius:12px;background:var(--card,#fff)}
.fs-tagw{min-width:300px}.fs-mob{display:none}.fs-mobi{display:none}
.fs-pills{display:none;gap:5px}.fs-sm{display:none}.fs-p{font-size:11px;padding:2px 8px;border-radius:999px;background:var(--surface-2,#F2F4F7)}
.fs-p.dead{background:#FEE2E2;color:#991B1B}.fs-p.running{background:#DCFCE7;color:#166534}.fs-p.set{background:#EDE9FE;color:#4C1D95}.fs-p.unset{color:var(--mut)}
@media(max-width:760px){
 .fs-lg{display:none!important}.fs-sm{display:inline}.fs-head .btn{padding:8px 12px;min-height:0}.fs-head h1{font-size:22px}
 .fs-row .fs-tags select,.fs-row .fs-tags input{display:none}.fs-row .fs-pills{display:flex}
 .fs-fpanel .fs-bar select{flex:1 1 45%}
 .fs-sc{min-width:760px}.fs-sc td:first-child{white-space:nowrap}
 table.fs-cards,.fs-cards tbody{display:block;width:100%}.fs-cards thead,.fs-cards tr:has(th){display:none!important}
 .fs-cards tr{display:grid!important;grid-template-columns:1fr auto;gap:6px 12px;padding:12px;border-bottom:1px solid var(--line)}
 .fs-cards td{display:block;padding:0!important;border:0!important;background:none!important}
 .fs-cards td.c-hide{display:none}.fs-cards td.c-main{grid-column:1;min-width:0;word-break:normal}.fs-cards td.c-big{grid-column:2;grid-row:1;text-align:right;font-size:17px}
 .fs-cards td.c-full{grid-column:1/-1}.fs-cards .fs-mob{display:block}.fs-cards .fs-mobi{display:flex;flex:1 1 100%}.fs-cards .fs-mobi select{max-width:none!important;flex:1}.fs-tagw{min-width:0}
 .fs-cards .fs-tags select{flex:1 1 40%}.fs-cards .fs-rem{flex:1 1 100%}
 .fs-cards~*,.scroll:has(.fs-cards){overflow:visible}
 .fs-tierbar .chips{flex-wrap:nowrap;overflow-x:auto;max-width:100%;scrollbar-width:none}
}
.fs-tier{display:inline-block;min-width:18px;text-align:center;font-weight:700;font-size:11px;border-radius:5px;padding:0 4px;color:#fff;background:#64748b}.fs-tier.tA{background:#1E8449}.fs-tier.tB{background:#B26A00}.fs-tier.tC{background:#C0392B}
.fs-tags{display:flex;gap:6px;flex-wrap:wrap;margin-top:5px}
.fs-tag{width:auto!important;min-height:0!important;height:28px;padding:2px 24px 2px 8px!important;font-size:12px!important;border-radius:8px!important}
.fs-tag.unset{color:var(--mut,#6b7280)}.fs-tag.dead{background-color:#FEE2E2!important;color:#991B1B!important;border-color:#FCA5A5!important}
.fs-tag.running{background-color:#DCFCE7!important;color:#166534!important;border-color:#86EFAC!important}.fs-tag.set{background-color:#EDE9FE!important;color:#4C1D95!important;border-color:#C4B5FD!important}
.fs-warn{background:var(--warnbg);border:1px solid #F3D9A8;border-radius:8px;padding:10px 12px;font-size:13px;margin-top:10px}
.fs-ok{background:var(--okbg);border:1px solid #CDE8D5;border-radius:8px;padding:10px 12px;font-size:13px;margin-top:10px}
.fs-up{border:1px solid var(--line);border-radius:10px;padding:12px;margin-top:10px}
.fs-up .grid{margin-top:8px}
.fs-up-rm{float:right}
@media(max-width:640px){.fs-row{grid-template-columns:24px 42px minmax(0,1fr) auto;gap:8px;padding:8px 10px}.fs-th{width:42px;height:42px}.fs-grid{grid-template-columns:repeat(4,minmax(0,1fr))}}
`;document.head.appendChild(st);
}

/* ---------------- views ---------------- */
const setupPanel=()=>`<div class="row"><h1>Fabric stock</h1></div><div class="panel"><h2>One-time setup</h2><p>Run <b>fabric.sql</b> once in Supabase → SQL Editor, then refresh this page.</p></div>`;
const chip=(on,act,label)=>`<button class="chip ${on?'on':''}" data-fs="${act}">${label}</button>`;
function view(){
  if(ST.missing)return setupPanel();
  const s=snap(),admin=isAdmin();
  const dl=[...s.designs.values()],tot={GK:0,GKPL:0};
  dl.forEach(d=>FACS.forEach(f=>tot[f]+=sumG(d.f[f],'all')));s.others.forEach(o=>tot[o.factory]+=o.rolls);
  const asOn=FACS.map(f=>{const u=latest(f);return `<div class="fs-kpi"><div class="l">${f}</div><div class="v">${fmt(tot[f])}</div><div class="s">${u?`rolls · as on ${G().fd(u.report_date)}`:'no upload yet'}</div></div>`}).join('');
  const fresh=dl.filter(d=>d.g.fresh>0).length;
  const dates=[...new Set(FACS.map(f=>latest(f)&&G().fd(latest(f).report_date)).filter(Boolean))].join(' / ');
  const head=`<div class="fs-head"><h1>Fabric stock</h1><span class="sp"></span>${ST.uploads.length&&!ST.missing?`<button class="btn" data-fs="pagepdf" title="Download PDF of this page"><span class="fs-lg">Download </span>PDF</button>`:''}${canEdit()&&G().S.role!=='catalog'?`<button class="btn" data-fs="bulkph" title="Bulk photo upload"><span class="fs-lg">Bulk photos</span><span class="fs-sm">Photos</span></button>`:''}${admin?`<button class="btn pri" data-fs="upload" title="Upload stock PDF">Upload<span class="fs-lg"> stock PDF</span></button>`:''}</div>
  ${ST.uploads.length?`<div class="fs-sum"><div><span class="fs-big">${fmt(tot.GK+tot.GKPL)}</span> rolls</div><div class="sm mut">GK <b>${fmt(tot.GK)}</b> · GKPL <b>${fmt(tot.GKPL)}</b> · ${fresh} designs in fresh stock${dates?' · as on '+dates:''}</div></div>`:''}
  <div class="chips fs-tabs">${chip(ST.tab==='designs','tab:designs','Designs')}${ST.noTags?'':chip(ST.tab==='dead','tab:dead','Dead stock')}${chip(ST.tab==='cats','tab:cats','Categories')}${chip(ST.tab==='others','tab:others',`No design no. · ${s.others.length}`)}${chip(ST.tab==='changes','tab:changes','Changes')}${chip(ST.tab==='uploads','tab:uploads','Uploads')}</div>`;
  if(!ST.uploads.length)return head+`<div class="panel"><div class="empty">No stock yet.${admin?' Tap <b>Upload stock PDF</b> and choose the GK and GKPL “TOTAL STOCK” PDFs (you can pick both at once).':' Ronik will upload the stock PDFs.'}</div></div>`;
  const body=ST.tab==='dead'?vDead():ST.tab==='cats'?vCats():ST.tab==='others'?vOthers():ST.tab==='changes'?vChanges():ST.tab==='uploads'?vUploads():vDesigns();
  return head+body+selBar();
}
function filtered(){
  const s=snap(),q=QK(ST.q);
  return [...s.designs.values()].filter(d=>{
    const n=ST.fac?sumG(d.f[ST.fac],ST.grade):sumG(d.g,ST.grade);
    if(Math.abs(n)<1e-9)return false;
    if(ST.cat==='__none'?d.cat:ST.cat&&(!d.cat||d.cat.id!==ST.cat))return false;
    if(ST.tier&&tierOf(d)!==ST.tier)return false;
    if(ST.mv){const m=tagOf(d.no).movement||'';if(ST.mv==='none'?m:m!==ST.mv)return false}
    if(ST.own){const o=tagOf(d.no).owner||'';if(ST.own==='__none'?o:o!==ST.own)return false}
    if(q&&!(QK(tagOf(d.no).remarks||'').includes(q)||QK(d.no).includes(q)||QK(catName(d.cat)).includes(q)||d.lines.some(l=>QK(l.quality).includes(q))))return false;
    return true}).sort(ST.sort==='no'?(a,b)=>a.no.localeCompare(b.no,undefined,{numeric:true}):(a,b)=>tot(b)-tot(a)||a.no.localeCompare(b.no,undefined,{numeric:true}));
}
const tot=d=>ST.fac?sumG(d.f[ST.fac],ST.grade):sumG(d.g,ST.grade);
const tierCut=c=>c?TIERS[QK(c.name)]||null:null;
// band follows the roll count shown on screen (Fresh / All grades, factory chips)
const tierOf=d=>{const c=tierCut(d.cat);if(!c)return null;const n=tot(d);return n>=c[0]?'A':n>=c[1]?'B':'C'};
const catLbl=d=>catName(d.cat)+(tierOf(d)?' '+tierOf(d):'');
function tierBar(){
  const c=ST.cat&&catById(ST.cat),cut=tierCut(c);if(!cut)return '';
  const t=ST.tier;ST.tier='';const base=filtered();ST.tier=t;
  const n=k=>base.filter(d=>tierOf(d)===k).length,r=k=>fmt(base.filter(d=>tierOf(d)===k).reduce((a,d)=>a+tot(d),0));
  return `<div class="fs-bar fs-tierbar" style="margin-top:10px"><div class="chips">${chip(!ST.tier,'tier:',`All · ${base.length}`)}
   ${chip(ST.tier==='A','tier:A',`A <span class="fs-lg">· ${cut[0]}+ rolls </span>· ${n('A')}`)}
   ${chip(ST.tier==='B','tier:B',`B <span class="fs-lg">· ${cut[1]}–${cut[0]-1} </span>· ${n('B')}`)}
   ${chip(ST.tier==='C','tier:C',`C <span class="fs-lg">· under ${cut[1]} </span>· ${n('C')}`)}</div><span class="sm mut fs-lg">${esc(c.name)} bands by rolls: A ${r('A')} · B ${r('B')} · C ${r('C')} rolls</span><div style="display:none"></div></div>`;
}
function vDesigns(){
  const cats=sortCats().filter(c=>[...snap().designs.values()].some(d=>d.cat&&d.cat.id===c.id));
  const c=ST.cat&&catById(ST.cat),act=[];
  if(c)act.push(['cat',c.name]);if(ST.grade==='all')act.push(['grade','All grades']);if(ST.fac)act.push(['fac',ST.fac+' only']);
  if(ST.mv)act.push(['mv',ST.mv==='none'?'Not marked':MOVES[ST.mv]]);if(ST.own)act.push(['own',ST.own==='__none'?'No owner':ST.own]);if(ST.sort==='no')act.push(['sort','By design no.']);
  return `<div class="fs-srch"><input id="fsq" type="search" placeholder="Search design no., category, quality, remark…" value="${esc(ST.q)}" aria-label="Search">
   <button class="btn ${ST.fopen?'pri':''}" data-fs="filters" aria-expanded="${!!ST.fopen}">Filters${act.length?` <span class="fs-badge">${act.length}</span>`:''}</button></div>
  ${act.length&&!ST.fopen?`<div class="fs-act">${act.map(([k,l])=>`<button class="fs-achip" data-fs="clr:${k}" title="Remove">${esc(l)} ✕</button>`).join('')}${act.length>1?'<button class="fs-achip ghost" data-fs="clr:all">Clear all</button>':''}</div>`:''}
  <div class="fs-fpanel" ${ST.fopen?'':'hidden'}><div class="fs-bar" style="margin-top:0">
   <div class="chips">${chip(ST.grade==='fresh','grade:fresh','Fresh')}${chip(ST.grade==='all','grade:all','All grades')}</div>
   <div class="chips">${chip(!ST.fac,'fac:','Both factories')}${chip(ST.fac==='GK','fac:GK','GK')}${chip(ST.fac==='GKPL','fac:GKPL','GKPL')}</div>
   <select id="fscat" aria-label="Category" style="width:auto"><option value="">All categories</option>${cats.map(c=>`<option value="${c.id}" ${ST.cat===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}<option value="__none" ${ST.cat==='__none'?'selected':''}>No category</option></select>
   ${ST.noTags?'':tagFilters()}
   <select id="fssort" aria-label="Sort" style="width:auto"><option value="rolls" ${ST.sort==='rolls'?'selected':''}>Most rolls first</option><option value="no" ${ST.sort==='no'?'selected':''}>Design no.</option></select></div>
   <div style="margin-top:10px;display:flex;gap:8px"><span class="sp"></span>${act.length?'<button class="btn ghost" data-fs="clr:all">Clear all</button>':''}<button class="btn pri" data-fs="filters">Done</button></div></div>
  <div id="fslst">${designsBody()}</div>`;
}
function designsBody(){
  const rows=filtered(),n=rows.reduce((a,d)=>a+tot(d),0);
  const oth=ST.cat&&!ST.tier?snap().others.filter(o=>o.cat&&o.cat.id===ST.cat&&(!ST.fac||o.factory===ST.fac)&&(ST.grade==='all'||o.grade==='fresh')&&tagPass(okey(o))):[];
  const othH=oth.length?`<h2 style="margin-top:18px">Also in ${esc(catName(catById(ST.cat)))} (no design no.)</h2>${othersTable(oth)}`:'';
  if(!rows.length)return tierBar()+`<div class="panel"><div class="empty">No designs match.</div></div>`+othH;
  const allOn=rows.every(d=>ST.sel.has(d.no));
  return tierBar()+`<div class="row" style="margin-top:10px"><span class="sm mut">${rows.length} design${rows.length>1?'s':''} · <b style="color:var(--ink)">${fmt(n)}</b> rolls ${ST.grade==='fresh'?'(fresh)':'(all grades)'}</span><span class="sp"></span><button class="btn ghost" data-fs="selall:${allOn?0:1}">${allOn?'Unselect all shown':'Select all shown'}</button></div>
  <div class="list" style="margin-top:8px">${rows.map(rowHTML).join('')}</div>
  ${othH}`;
}
function rowHTML(d){
  const ph=photoOf(d.no),sel=ST.sel.has(d.no),f=ST.fac?d.f[ST.fac]:d.g,W=widthsOf(d,ST.grade,ST.fac);
  const split=FACS.filter(x=>!ST.fac||x===ST.fac).map(x=>{const v=sumG(d.f[x],ST.grade);return v?`${x} ${fmt(v)}`:''}).filter(Boolean).join(' · ');
  const extra=ST.grade==='fresh'?[(f.gr?`<span class="pill" style="--c:#B26A00">GR ${fmt(f.gr)}</span>`:''),(f.second?`<span class="pill" style="--c:#C0392B">2nd ${fmt(f.second)}</span>`:'')].join(' '):
    [f.fresh&&(f.gr||f.second)?`Fresh ${fmt(f.fresh)}`:'',f.gr?`GR ${fmt(f.gr)}`:'',f.second?`2nd ${fmt(f.second)}`:''].filter(Boolean).join(' · ');
  return `<div class="fs-row" data-fs="open:${esc(d.no)}"><input type="checkbox" data-fsel="${esc(d.no)}" ${sel?'checked':''} aria-label="Select ${esc(d.no)}">
   <div class="fs-th">${ph?`<img src="${esc(ph)}" alt="" loading="lazy">`:'no<br>photo'}</div>
   <div style="min-width:0"><span class="dno">${esc(d.no)}</span> <span class="sm mut">${esc(catName(d.cat))}${tierOf(d)?` <span class="fs-tier t${tierOf(d)}">${tierOf(d)}</span>`:''}${!multiW(W)&&W[0]&&W[0].w?' · '+esc(W[0].w):''}${chadtiTxt(d,ST.fac)?' · '+esc(chadtiTxt(d,ST.fac)):''}</span>
    ${multiW(W)?`<div class="fs-sub"><span class="pill" style="--c:#2D6A9F">${W.filter(x=>x.w).length} widths</span>${W.map(x=>`<span class="fs-w"><b>${esc(x.w||'n/a')}</b> ${fmt(x.n)}${ST.fac?'':`<i>${x.facs.join('+')}</i>`}</span>`).join('')}</div>`:''}
    ${extra?`<div class="fs-sub">${extra}</div>`:''}${ST.noTags?'':`<div class="fs-tags">${tagCtl(d.no)}</div>`}</div>
   <div class="fs-n"><b>${fmt(tot(d))}</b><div class="sm mut">${split||'&nbsp;'}</div></div></div>`;
}
function ocatSel(o){const k=okey(o),own=dcatOf(k);
  return `<select class="fs-tag ${own?'set':'unset'}" data-ocat="${esc(k)}" aria-label="Category" style="max-width:170px"><option value="">${own?'From PDF':'From PDF: '+esc(catName(o.rawCat))}</option>${sortCats().map(c=>`<option value="${c.id}" ${own&&own.id===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}</select>`}
function othersTable(L){
  return `<div class="scroll" style="margin-top:8px;background:#fff"><table class="t fs-cards"><tr><th>Quality (as in PDF)</th><th>Category</th><th>Factory</th><th>Panna</th><th>Chadti</th><th class="n">Rolls</th>${ST.noTags?'':'<th>Running / dead · owner</th>'}${isAdmin()?'<th></th>':''}</tr>
  ${L.map(o=>`<tr><td class="c-main"><b class="fs-mobb">${esc(o.quality)}</b>${o.grade!=='fresh'?` <span class="pill" style="--c:#B26A00">${GRADES[o.grade]}</span>`:''}<div class="fs-mob sm mut">${[catName(o.cat),o.factory,pannaOf(o),o.chadti?'Chadti '+o.chadti:''].filter(Boolean).map(esc).join(' · ')}</div></td><td class="sm c-hide">${isAdmin()?ocatSel(o):esc(catName(o.cat))}</td><td class="sm c-hide">${o.factory}</td><td class="sm c-hide">${esc(pannaOf(o)||'—')}</td><td class="sm c-hide">${esc(o.chadti||'')}</td><td class="n c-big"><b>${fmt(o.rolls)}</b><div class="fs-mob sm mut">rolls</div></td>${ST.noTags?'':`<td class="c-full"><div class="fs-tags fs-tagw" style="margin:0">${isAdmin()?`<span class="fs-mobi">${ocatSel(o)}</span>`:''}${tagCtl(okey(o),o.quality)}</div></td>`}
   ${isAdmin()?`<td class="c-full"><button class="btn" data-fs="alias:${esc(QK(o.quality))}">Link to design</button></td>`:''}</tr>`).join('')}</table></div>`;
}
function tagFilters(){return `<select id="fsmv" aria-label="Running or dead" style="width:auto"><option value="">Running + dead</option>${Object.entries(MOVES).map(([k,v])=>`<option value="${k}" ${ST.mv===k?'selected':''}>${v}</option>`).join('')}<option value="none" ${ST.mv==='none'?'selected':''}>Not marked</option></select>
   <select id="fsown" aria-label="Owner" style="width:auto"><option value="">All owners</option>${OWNERS.map(o=>`<option ${ST.own===o?'selected':''}>${esc(o)}</option>`).join('')}<option value="__none" ${ST.own==='__none'?'selected':''}>No owner</option></select>`}
function vOthers(){
  const L=snap().others.filter(o=>tagPass(okey(o))).sort((a,b)=>catName(a.cat).localeCompare(catName(b.cat))||b.rolls-a.rolls);
  const n=L.reduce((a,o)=>a+o.rolls,0);
  return `<p class="sm mut" style="margin:12px 0 0">Rows where the PDF has no design number (e.g. GAWAN 42", MIX SECOND). They count in the totals. ${isAdmin()?'If a row is really a design, tap <b>Link to design</b> — it is remembered for every future upload.':''}</p>
  ${ST.noTags?'':`<div class="fs-bar">${tagFilters()}</div>`}
  <p class="sm" style="margin:6px 0 0"><b>${L.length}</b> rows · <b>${fmt(n)}</b> rolls</p>${L.length?othersTable(L):''}`;
}
function catRows(){
  const s=snap(),R=new Map();
  const get=c=>{const k=c?c.id:'';if(!R.has(k))R.set(k,{c,d:0,GK:0,GKPL:0,fresh:0});return R.get(k)};
  s.designs.forEach(d=>{const r=get(d.cat);r.d++;FACS.forEach(f=>r[f]+=sumG(d.f[f],'all'));r.fresh+=d.g.fresh});
  s.others.forEach(o=>{const r=get(o.cat);r[o.factory]+=o.rolls;if(o.grade==='fresh')r.fresh+=o.rolls});
  sortCats().forEach(c=>get(c));
  return [...R.values()].sort((a,b)=>(b.GK+b.GKPL)-(a.GK+a.GKPL));
}
function vCats(){
  const rows=catRows();
  return `<p class="sm mut" style="margin:12px 0 0">Categories are made automatically from the PDFs. A design sits in one category (the one with most of its fresh rolls, unless you set it). GR / Second rolls of a design count with the design.</p>
  ${isAdmin()?`<div class="row" style="margin-top:10px"><button class="btn" data-fs="newcat">+ New category</button></div>`:''}
  <div class="scroll" style="margin-top:10px;background:#fff"><table class="t"><tr><th>Category</th><th class="n">Designs</th><th class="n">GK</th><th class="n">GKPL</th><th class="n">Total</th><th class="n">Fresh</th>${isAdmin()?'<th></th>':''}</tr>
  ${rows.map(r=>`<tr><td>${r.c?`<a href="#fabric" data-fs="gocat:${r.c.id}"><b>${esc(r.c.name)}</b></a>${(r.c.pdf_names||[]).length>1||((r.c.pdf_names||[])[0]&&r.c.pdf_names[0]!==QK(r.c.name))?`<div class="sm mut">PDF: ${esc(r.c.pdf_names.join(', '))}</div>`:''}`:'<span class="mut">No category</span>'}</td>
   <td class="n">${r.d||'—'}</td><td class="n">${fmt(r.GK)}</td><td class="n">${fmt(r.GKPL)}</td><td class="n"><b>${fmt(r.GK+r.GKPL)}</b></td><td class="n">${fmt(r.fresh)}</td>
   ${isAdmin()?`<td>${r.c?`<button class="btn" data-fs="editcat:${r.c.id}">Edit</button>`:''}</td>`:''}</tr>`).join('')}</table></div>`;
}
function changeSets(){
  const now=snap(),was=snapshot('previous');
  const pairs=FACS.map(f=>({f,a:previous(f),b:latest(f)})).filter(x=>x.a&&x.b);
  if(!pairs.length)return null;
  const facs=pairs.map(x=>x.f),keys=new Set([...now.designs.keys(),...was.designs.keys()]),R=[];
  keys.forEach(k=>{const A=was.designs.get(k),B=now.designs.get(k);
    const a=facs.reduce((s,f)=>s+(A?sumG(A.f[f],'all'):0),0),b=facs.reduce((s,f)=>s+(B?sumG(B.f[f],'all'):0),0);
    if(Math.abs(a-b)>1e-9)R.push({no:k,a,b,cat:(B||A).cat})});
  const out=R.filter(r=>r.a>0&&r.b<=0),down=R.filter(r=>r.b>0&&r.b<r.a),neu=R.filter(r=>r.a<=0&&r.b>0),up=R.filter(r=>r.a>0&&r.b>r.a);
  [out,down,neu,up].forEach(L=>L.sort((x,y)=>Math.abs(y.b-y.a)-Math.abs(x.b-x.a)));
  return {pairs,R,out,down,neu,up};
}
function vChanges(){
  const C=changeSets();
  if(!C)return `<div class="panel"><div class="empty">Changes show after the second upload of a factory.</div></div>`;
  const {pairs,R,out,down,neu,up}=C;
  const sec=(t,L,c)=>L.length?`<h2 style="margin-top:18px">${t} · ${L.length}</h2><div class="scroll" style="margin-top:8px;background:#fff"><table class="t"><tr><th>Design</th><th>Category</th><th class="n">Before</th><th class="n">Now</th><th class="n">Change</th></tr>
   ${L.sort((x,y)=>Math.abs(y.b-y.a)-Math.abs(x.b-x.a)).map(r=>`<tr><td><a href="#fabric" data-fs="open:${esc(r.no)}"><span class="dno">${esc(r.no)}</span></a></td><td class="sm">${esc(catName(r.cat))}</td><td class="n">${fmt(r.a)}</td><td class="n"><b>${fmt(r.b)}</b></td><td class="n" style="color:${c}">${r.b>r.a?'+':''}${fmt(r.b-r.a)}</td></tr>`).join('')}</table></div>`:'';
  return `<p class="sm mut" style="margin:12px 0 0">All grades, ${pairs.map(x=>`${x.f}: ${G().fd(x.a.report_date)} → ${G().fd(x.b.report_date)}`).join(' · ')}</p>
  ${sec('Sold out / delivered (now 0)',out,'#C0392B')}${sec('Reduced',down,'#C0392B')}${sec('New in stock',neu,'#1E8449')}${sec('Increased',up,'#1E8449')}${R.length?'':'<div class="panel"><div class="empty">No change between the last two uploads.</div></div>'}`;
}
/* ---------------- dead stock analysis ---------------- */
function rollsNow(key){const s=snap();
  if(String(key).startsWith('Q:'))return s.others.filter(o=>okey(o)===key).reduce((a,o)=>a+o.rolls,0);
  const d=s.designs.get(key);return d?sumG(d.g,'all'):0}
function itemInfo(key){const s=snap();
  if(String(key).startsWith('Q:')){const o=s.others.find(x=>okey(x)===key);
    if(o)return {lbl:o.quality,sub:[o.factory,pannaOf(o),o.chadti?'Chadti '+o.chadti:''].filter(Boolean).join(' · '),cat:o.cat};
    const [f,q,pn]=key.slice(2).split('|');return {lbl:q,sub:[f,pn].filter(Boolean).join(' · '),cat:null}}
  const d=s.designs.get(key);return {lbl:key,sub:d?[widthLabel(d,'all'),chadtiTxt(d)].filter(Boolean).join(' · '):'',cat:d?d.cat:null,no:key}}
const daysSince=t=>t?Math.max(0,Math.floor((Date.now()-new Date(t))/864e5)):null;
const ownPass=x=>!ST.dOwn||(ST.dOwn==='__none'?!x.owner:x.owner===ST.dOwn);
function deadItems(){
  return ST.tags.filter(t=>t.movement==='dead').map(t=>{const now=rollsNow(t.design_no),inf=itemInfo(t.design_no),was=t.rolls_at_mark!=null?+t.rolls_at_mark:now;
    return {key:t.design_no,t,now,was,cleared:Math.max(0,was-now),owner:t.owner||'',days:daysSince(t.marked_at||t.updated_at),...inf}})
   .filter(x=>!ST.cat||(x.cat&&x.cat.id===ST.cat));
}
let BACKFILL=false;
async function backfillMarks(){ // lots marked dead before this feature: start counting from the stock on the day it is recorded
  if(BACKFILL||ST.noMark||!isAdmin())return;BACKFILL=true;
  const L=ST.tags.filter(t=>t.movement==='dead'&&t.rolls_at_mark==null);if(!L.length)return;
  try{for(const t of L){const row={design_no:t.design_no,rolls_at_mark:rollsNow(t.design_no),marked_at:t.marked_at||t.updated_at||new Date().toISOString()};
    await db.upsert(TB.t,row,'design_no');if(!G().DEMO)Object.assign(t,row)}}
  catch(e){if(/rolls_at_mark|marked_at/i.test(e.message||''))ST.noMark=true}
}
function vDead(){
  setTimeout(backfillMarks,0);
  const s=snap(),inCat=x=>!ST.cat||(x&&x.id===ST.cat);
  const B={running:0,none:0,deadO:0,deadN:0};
  const add=(key,r)=>{const t=tagOf(key);if(t.movement==='running')B.running+=r;else if(t.movement==='dead')B[t.owner?'deadO':'deadN']+=r;else B.none+=r};
  s.designs.forEach(d=>{if(inCat(d.cat))add(d.no,sumG(d.g,'all'))});
  s.others.forEach(o=>{if(inCat(o.cat))add(okey(o),o.rolls)});
  const T=B.running+B.none+B.deadO+B.deadN||1,pc=v=>Math.round(v/T*100);
  const seg=[['running','Running','#3FA34D'],['none','Not marked','#CBD2DC'],['deadO','Dead: owner assigned','#E8A33D'],['deadN','Dead: no owner','#B3261E']];
  const bar=`<div style="display:flex;height:14px;border-radius:8px;overflow:hidden;gap:2px;margin:12px 0 10px">${seg.filter(([k])=>B[k]>0).map(([k,,c])=>`<div title="${fmt(B[k])} rolls" style="flex:${B[k]};background:${c}"></div>`).join('')}</div>
   <div class="sm" style="display:flex;flex-wrap:wrap;gap:6px 18px">${seg.map(([k,l,c])=>`<span><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${c};margin-right:6px"></span>${l} <b>${fmt(B[k])}</b> <span class="mut">rolls · ${pc(B[k])}%</span></span>`).join('')}</div>`;
  const all=deadItems(),own=new Map();
  all.forEach(x=>{const k=x.owner||'';if(!own.has(k))own.set(k,[]);own.get(k).push(x)});
  const rows=[...own.entries()].map(([o,L])=>{const open=L.filter(x=>x.now>0),now=L.reduce((a,x)=>a+x.now,0),was=L.reduce((a,x)=>a+x.was,0),cl=L.reduce((a,x)=>a+x.cleared,0);
    return {o,open:open.length,done:L.length-open.length,now,was,cl,p:was?Math.round(cl/was*100):0,noPlan:open.filter(x=>!(x.t.remarks||'').trim()).length,
      top:open.slice().sort((a,b)=>b.now-a.now).slice(0,3)}}).sort((a,b)=>(!a.o)-(!b.o)||b.now-a.now);
  const tot=rows.reduce((a,r)=>({now:a.now+r.now,was:a.was+r.was,cl:a.cl+r.cl,open:a.open+r.open,noPlan:a.noPlan+r.noPlan}),{now:0,was:0,cl:0,open:0,noPlan:0});
  const sc=rows.length?`<div class="fs-scroll"><table class="fs-tbl fs-sc" style="width:100%"><thead><tr><th>Owner</th><th class="n">Open lots</th><th class="n">Rolls to clear now</th><th class="n">Rolls when marked</th><th class="n">Cleared</th><th>Progress</th><th class="n">No plan yet</th><th>Biggest lots</th></tr></thead><tbody>
   ${rows.map(r=>`<tr data-fs="downer:${esc(r.o||'__none')}" class="${ST.dOwn===(r.o||'__none')?'on':''}" style="cursor:pointer"><td><b>${r.o?esc(r.o):'<span style="color:#B3261E">No owner</span>'}</b></td>
    <td class="n">${r.open}${r.done?` <span class="sm mut">+${r.done} done</span>`:''}</td><td class="n"><b>${fmt(r.now)}</b></td><td class="n">${fmt(r.was)}</td><td class="n">${fmt(r.cl)}</td>
    <td><div style="display:flex;align-items:center;gap:8px"><div style="width:90px;height:6px;border-radius:4px;background:#DDE1E7;overflow:hidden"><div style="width:${r.p}%;height:100%;background:#3FA34D"></div></div><span class="sm">${r.p}%</span></div></td>
    <td class="n">${r.noPlan?`<span style="color:#B3261E">${r.noPlan}</span>`:'—'}</td>
    <td class="sm">${r.top.map(x=>`${esc(x.lbl)} <span class="mut">${fmt(x.now)} rolls${x.t.remarks?' · '+esc(x.t.remarks.slice(0,40)):''}</span>`).join('<br>')||'—'}</td></tr>`).join('')}
   <tr><td><b>Total</b></td><td class="n"><b>${tot.open}</b></td><td class="n"><b>${fmt(tot.now)}</b></td><td class="n">${fmt(tot.was)}</td><td class="n">${fmt(tot.cl)}</td><td class="sm">${tot.was?Math.round(tot.cl/tot.was*100):0}%</td><td class="n">${tot.noPlan||'—'}</td><td></td></tr></tbody></table></div>
   <p class="sm mut" style="margin:8px 0 0">Click an owner to see only their lots. Cleared = rolls when marked dead − rolls in the latest stock PDFs (all grades, both factories). <b>No plan yet</b> = open lots with no remark.</p>`
   :'<div class="empty">Nothing is marked as dead stock yet. Mark designs on the Designs tab.</div>';
  const list=all.filter(ownPass).sort((a,b)=>b.now-a.now);
  const lots=list.length?`<div class="fs-scroll"><table class="fs-tbl fs-cards" style="width:100%"><thead><tr><th>Lot</th><th>Category</th><th class="n">When marked</th><th class="n">Now</th><th class="n">Days</th><th>Owner · remark</th></tr></thead><tbody>
   ${list.map(x=>`<tr${x.now<=0?' style="opacity:.55"':''}><td class="c-main"><b>${x.no?`<a href="javascript:void 0" data-fs="open:${esc(x.no)}">${esc(x.lbl)}</a>`:esc(x.lbl)}</b>${x.sub?`<div class="sm mut">${esc(x.sub)}</div>`:''}<div class="fs-mob sm mut">${esc(catName(x.cat))} · marked ${fmt(x.was)} · ${x.days??0} days</div></td>
    <td class="sm c-hide">${esc(catName(x.cat))}</td><td class="n c-hide">${fmt(x.was)}</td><td class="n c-big"><b>${x.now<=0?'Cleared':fmt(x.now)}</b>${x.cleared&&x.now>0?`<div class="sm" style="color:#1E8449">−${fmt(x.cleared)}</div>`:''}<div class="fs-mob sm mut">rolls</div></td>
    <td class="n c-hide">${x.days??'—'}</td><td class="c-full"><div class="fs-tags fs-tagw" style="margin:0">${tagCtl(x.key,x.lbl)}</div></td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">No lots here.</div>';
  const c=ST.cat&&catById(ST.cat);
  return `<div class="fs-bar"><select id="fscat" aria-label="Category" style="width:auto"><option value="">All categories</option>${sortCats().map(x=>`<option value="${x.id}" ${ST.cat===x.id?'selected':''}>${esc(x.name)}</option>`).join('')}</select></div>
   <div class="panel"><h3 style="margin:0">Where the ${c?esc(c.name)+' ':''}stock sits</h3>${bar}<p class="sm mut" style="margin:8px 0 0">Rolls in the latest stock PDFs, all grades, both factories. Running and Dead are what you marked; everything else is Not marked.</p></div>
   <div class="panel" style="margin-top:14px"><h3 style="margin:0 0 10px">Owner scorecard</h3>${sc}</div>
   <div class="panel" style="margin-top:14px"><div class="row"><h3 style="margin:0">Dead lots${ST.dOwn?` · ${ST.dOwn==='__none'?'No owner':esc(ST.dOwn)}`:''}</h3><span class="sp"></span>${ST.dOwn?'<button class="btn ghost" data-fs="downer:">Show all owners</button>':''}</div>${lots}</div>`;
}
/* ---------------- dead stock PDF: pick owners, full list per owner ---------------- */
function deadPdfModal(){
  const g=G(),all=deadItems(),by=new Map();
  all.forEach(x=>{const k=x.owner||'__none';if(!by.has(k))by.set(k,[]);by.get(k).push(x)});
  if(!by.size)return g.toast('Nothing is marked as dead stock yet',true);
  const keys=[...by.keys()].sort((a,b)=>(a==='__none')-(b==='__none')||by.get(b).reduce((s,x)=>s+x.now,0)-by.get(a).reduce((s,x)=>s+x.now,0));
  const nm=k=>k==='__none'?'No owner':k,c=ST.cat&&catById(ST.cat);
  g.modal('Dead stock PDF',`<p class="sm mut" style="margin:0">${c?`Category: <b>${esc(c.name)}</b> (change it on the page). `:''}Each owner you tick gets their full list of dead lots.</p>
   <div><label>Owners</label><div class="row sm" style="gap:14px;margin-bottom:6px"><a href="javascript:void 0" id="dp-all">Select all</a><a href="javascript:void 0" id="dp-none">Clear</a></div>
   <div style="display:grid;gap:6px">${keys.map(k=>{const L=by.get(k),open=L.filter(x=>x.now>0);return `<label class="sm" style="display:flex;gap:10px;align-items:center;padding:8px 10px;border:1px solid var(--line,#e5e7eb);border-radius:10px;margin:0">
     <input type="checkbox" name="own" value="${esc(k)}" style="width:auto" ${!ST.dOwn||ST.dOwn===k?'checked':''}><b style="${k==='__none'?'color:#B3261E':''}">${esc(nm(k))}</b><span class="sp"></span><span class="mut">${open.length} open lots · ${fmt(open.reduce((s,x)=>s+x.now,0))} rolls</span></label>`}).join('')}</div></div>
   ${g.fld('title','Title on the PDF',`Dead stock clearance${c?' · '+c.name:''}`,'text','required')}
   <label class="sm" style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="photo" style="width:auto" checked> Photos of designs</label>
   <label class="sm" style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="done" style="width:auto"> Include lots already cleared (sold out)</label>
   <label class="sm" style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="page" style="width:auto" checked> Start each owner on a new page (easy to send each one their pages)</label>`,
   {submit:'Create PDF',onSubmit:async()=>{
     const f=document.getElementById('mform'),sel=[...f.querySelectorAll('[name=own]:checked')].map(i=>i.value);
     if(!sel.length)throw new Error('Tick at least one owner');
     const groups=sel.map(k=>({name:nm(k),L:by.get(k).filter(x=>f.done.checked||x.now>0).sort((a,b)=>b.now-a.now),all:by.get(k)}));
     let doc;try{doc=await deadPdf({title:f.title.value.trim()||'Dead stock',groups,photo:f.photo.checked,page:f.page.checked,cat:c})}finally{g.busy(false)}
     showPdf(doc,`${g.CFG.COMPANY||'Stock'} - ${f.title.value.trim()||'Dead stock'} - ${g.today()}`);return false; // keep the 'PDF ready' box open
   }});
  const box=document.getElementById('mform');
  document.getElementById('dp-all').onclick=()=>box.querySelectorAll('[name=own]').forEach(i=>i.checked=true);
  document.getElementById('dp-none').onclick=()=>box.querySelectorAll('[name=own]').forEach(i=>i.checked=false);
}
function lotDetail(x){const s=snap();
  if(x.no){const d=s.designs.get(x.no);return d?[widthLabel(d,'all'),chadtiTxt(d)].filter(Boolean).join('  ·  '):'Sold out'}
  const o=s.others.find(y=>okey(y)===x.key);return o?[o.factory,pannaOf(o)?'Panna '+pannaOf(o):'',o.chadti?'Chadti '+o.chadti:''].filter(Boolean).join('  ·  '):x.sub}
async function deadPdf(o){
  if(!window.jspdf)throw new Error('The PDF tool did not load. Check the internet and refresh the page.');
  const {jsPDF}=window.jspdf,doc=new jsPDF({unit:'mm',format:'a4',compress:true}),g=G();
  const W=210,H=297,M=12,BR=[162,0,19],INK=[31,31,31],GREY=[107,107,107],LINE=[226,226,229],PALE=[244,244,246],GREEN=[30,132,73],RED=[179,38,30],AMB=[178,106,0];
  const company=g.CFG.COMPANY||'',asOn=FACS.map(f=>latest(f)&&`${f} ${g.fd(latest(f).report_date)}`).filter(Boolean).join(', ');
  const imgs={};
  if(o.photo){const nos=[...new Set(o.groups.flatMap(gp=>gp.L.map(x=>x.no)).filter(Boolean))];
    for(let i=0;i<nos.length;i++){const u=photoOf(nos[i]);if(!u)continue;g.busy(true,`Preparing photos ${i+1} of ${nos.length}…`);try{imgs[nos[i]]=await loadImg(u)}catch(e){}}}
  g.busy(true,'Building PDF…');
  const thumb=(no,x,y,s)=>{const im=no&&imgs[no];if(!im){doc.setFillColor(...PALE);doc.rect(x,y,s,s,'F');return}
    let w=im.w,h=im.h;if(w>h)w=h;else h=w;const cv=document.createElement('canvas');cv.width=cv.height=Math.min(200,w);
    cv.getContext('2d').drawImage(im.el,(im.w-w)/2,(im.h-h)/2,w,h,0,0,cv.width,cv.height);doc.addImage(cv.toDataURL('image/jpeg',.82),'JPEG',x,y,s,s,undefined,'FAST')};
  const header=()=>{doc.setFont('helvetica','bold');doc.setFontSize(11);doc.setTextColor(...BR);doc.text(company,M,12);
    doc.setFont('helvetica','normal');doc.setFontSize(9);doc.setTextColor(...GREY);doc.text(o.title,W-M,12,{align:'right'});doc.setDrawColor(...LINE);doc.setLineWidth(.3);doc.line(M,15,W-M,15)};
  const sum=(L,k)=>L.reduce((a,x)=>a+x[k],0),pct=(c,w)=>w?Math.round(c/w*100):0;
  // ---- page 1: summary
  header();doc.setFont('helvetica','bold');doc.setFontSize(20);doc.setTextColor(...INK);doc.text(o.title,M,27);
  doc.setFont('helvetica','normal');doc.setFontSize(9.5);doc.setTextColor(...GREY);
  doc.text(`Stock as on ${asOn}  ·  rolls, all grades, both factories${o.cat?'  ·  '+o.cat.name:''}  ·  made ${g.fd(g.today())}`,M,33);
  const AL=o.groups.flatMap(gp=>gp.all),TN=sum(AL.filter(x=>x.now>0),'now'),TW=sum(AL,'was'),TC=sum(AL,'cleared');
  const tiles=[['Rolls to clear',fmt(TN)],['Open lots',String(AL.filter(x=>x.now>0).length)],['Cleared since marked',`${fmt(TC)} (${pct(TC,TW)}%)`],['Lots with no plan',String(AL.filter(x=>x.now>0&&!(x.t.remarks||'').trim()).length)]];
  const tw=(W-2*M-9)/4;tiles.forEach(([l,v],i)=>{const x=M+i*(tw+3);doc.setFillColor(...PALE);doc.roundedRect(x,39,tw,19,2,2,'F');
    doc.setFontSize(7.5);doc.setTextColor(...GREY);doc.text(l.toUpperCase(),x+3,45);doc.setFont('helvetica','bold');doc.setFontSize(14);doc.setTextColor(...(i===3&&v!=='0'?RED:INK));doc.text(v,x+3,53.5);doc.setFont('helvetica','normal')});
  // scorecard
  let y=68;doc.setFont('helvetica','bold');doc.setFontSize(11);doc.setTextColor(...INK);doc.text('Owner scorecard',M,y);y+=4;
  const SC=[['Owner',M+1,'l'],['Open lots',M+62,'r'],['To clear',M+86,'r'],['When marked',M+112,'r'],['Cleared',M+134,'r'],['Progress',M+140,'l'],['No plan',W-M-1,'r']];
  doc.setFillColor(...PALE);doc.rect(M,y,W-2*M,7,'F');doc.setFontSize(7.5);doc.setTextColor(...GREY);SC.forEach(([h,x,a])=>doc.text(h.toUpperCase(),x,y+4.8,{align:a==='r'?'right':'left'}));y+=8;
  o.groups.forEach(gp=>{const A=gp.all,op=A.filter(x=>x.now>0),n=sum(op,'now'),w=sum(A,'was'),c=sum(A,'cleared'),np=op.filter(x=>!(x.t.remarks||'').trim()).length;
    doc.setFontSize(9.5);doc.setFont('helvetica','bold');doc.setTextColor(...(gp.name==='No owner'?RED:INK));doc.text(gp.name,M+1,y+5);doc.setFont('helvetica','normal');doc.setTextColor(...INK);
    doc.text(String(op.length),M+62,y+5,{align:'right'});doc.setFont('helvetica','bold');doc.text(fmt(n),M+86,y+5,{align:'right'});doc.setFont('helvetica','normal');
    doc.text(fmt(w),M+112,y+5,{align:'right'});doc.text(fmt(c),M+134,y+5,{align:'right'});
    doc.setFillColor(...LINE);doc.roundedRect(M+140,y+2.6,26,2.6,1.3,1.3,'F');if(pct(c,w)){doc.setFillColor(...GREEN);doc.roundedRect(M+140,y+2.6,Math.max(2.6,26*pct(c,w)/100),2.6,1.3,1.3,'F')}
    doc.setFontSize(8.5);doc.setTextColor(...GREY);doc.text(pct(c,w)+'%',M+168,y+5);doc.setFontSize(9.5);doc.setTextColor(...(np?RED:GREY));doc.text(np?String(np):'-',W-M-1,y+5,{align:'right'});
    doc.setDrawColor(...LINE);doc.line(M,y+7.5,W-M,y+7.5);y+=7.5});
  doc.setFontSize(8);doc.setTextColor(...GREY);
  doc.text(doc.splitTextToSize('Cleared = rolls when the lot was marked dead minus rolls in the latest stock PDFs. No plan = open lots without a remark on how to clear them.',W-2*M),M,y+5);y+=12;
  // ---- per owner lists
  const PH=o.photo?16:0,cols={lot:M+(PH?PH+3:0)},RX={marked:W-M-71,now:W-M-57,days:W-M-46},REMX=W-M-43,REMW=43;
  const lotW=RX.marked-14-cols.lot;
  const colHead=()=>{doc.setFillColor(...PALE);doc.rect(M,y,W-2*M,7,'F');doc.setFont('helvetica','bold');doc.setFontSize(7.5);doc.setTextColor(...GREY);
    if(PH)doc.text('PHOTO',M+1,y+4.8);doc.text('LOT · DETAILS',cols.lot,y+4.8);doc.text('MARKED',RX.marked,y+4.8,{align:'right'});doc.text('NOW',RX.now,y+4.8,{align:'right'});doc.text('DAYS',RX.days,y+4.8,{align:'right'});doc.text('REMARK / PLAN',REMX,y+4.8);y+=8};
  const newPage=()=>{doc.addPage();header();y=21};
  o.groups.forEach((gp,gi)=>{
    if(o.page||y>H-60)newPage();else y+=4;
    const A=gp.all,op=A.filter(x=>x.now>0),n=sum(op,'now'),w=sum(A,'was'),c=sum(A,'cleared');
    doc.setFillColor(...(gp.name==='No owner'?RED:BR));doc.rect(M,y,2,12,'F');
    doc.setFont('helvetica','bold');doc.setFontSize(15);doc.setTextColor(...INK);doc.text(gp.name,M+5,y+6);
    doc.setFont('helvetica','normal');doc.setFontSize(9.5);doc.setTextColor(...GREY);doc.text(`${op.length} open lots  ·  ${fmt(n)} rolls to clear  ·  ${fmt(c)} cleared (${pct(c,w)}%)${A.length>op.length?`  ·  ${A.length-op.length} sold out`:''}`,M+5,y+11.5);y+=16;
    if(!gp.L.length){doc.setFontSize(9.5);doc.text('No open lots.',M,y+4);y+=8;return}
    colHead();
    gp.L.forEach(x=>{
      doc.setFontSize(8.8);const rem=doc.splitTextToSize((x.t.remarks||'').trim()||'— no plan yet —',REMW),det=doc.splitTextToSize([catName(x.cat),lotDetail(x)].filter(Boolean).join('  ·  '),lotW);
      const lines=Math.max(rem.length,det.length+1),rh=Math.max(PH?PH+2:8,lines*4.2+4);
      if(y+rh>H-14){newPage();colHead()}
      if(PH)thumb(x.no,M,y+1,PH);
      doc.setFont('helvetica','bold');doc.setFontSize(10);doc.setTextColor(...INK);doc.text(doc.splitTextToSize(x.lbl,lotW)[0],cols.lot,y+5);
      doc.setFont('helvetica','normal');doc.setFontSize(8.3);doc.setTextColor(...GREY);det.forEach((t,k)=>doc.text(t,cols.lot,y+9.3+k*4));
      doc.setFontSize(9.5);doc.setTextColor(...INK);doc.text(fmt(x.was),RX.marked,y+5,{align:'right'});
      doc.setFont('helvetica','bold');doc.setTextColor(...(x.now<=0?GREEN:INK));doc.text(x.now<=0?'Cleared':fmt(x.now),RX.now,y+5,{align:'right'});doc.setFont('helvetica','normal');
      if(x.cleared&&x.now>0){doc.setFontSize(8);doc.setTextColor(...GREEN);doc.text('-'+fmt(x.cleared),RX.now,y+9.3,{align:'right'})}
      doc.setFontSize(9.5);doc.setTextColor(...((x.days||0)>60?AMB:INK));doc.text(x.days==null?'-':String(x.days),RX.days,y+5,{align:'right'});
      doc.setFontSize(8.8);doc.setTextColor(...((x.t.remarks||'').trim()?INK:RED));rem.forEach((t,k)=>doc.text(t,REMX,y+5+k*4.2));
      doc.setDrawColor(...LINE);doc.line(M,y+rh,W-M,y+rh);y+=rh});
  });
  const pages=doc.getNumberOfPages();
  for(let p=1;p<=pages;p++){doc.setPage(p);doc.setFont('helvetica','normal');doc.setFontSize(8);doc.setTextColor(...GREY);
    doc.text([company,...((g.CFG.CATALOG||{}).CONTACT_LINES||[])].filter(Boolean).join('   ·   '),M,H-6);doc.text(`${p} / ${pages}`,W-M,H-6,{align:'right'})}
  return doc;
}

function vUploads(){
  const L=ST.uploads.slice().sort(byDate),cur=new Set(FACS.map(f=>latest(f)&&latest(f).id));
  return `<div class="scroll" style="margin-top:12px;background:#fff"><table class="t"><tr><th>Stock as on</th><th>Factory</th><th>File</th><th class="n">Rows</th><th class="n">Rolls</th><th>Uploaded</th>${isAdmin()?'<th></th>':''}</tr>
  ${L.map(u=>`<tr><td>${G().fd(u.report_date)} ${cur.has(u.id)?'<span class="pill" style="--c:#1E8449">current</span>':''}</td><td>${u.factory}</td><td class="sm">${esc(u.file_name||'')}</td><td class="n">${u.line_count??'—'}</td><td class="n"><b>${fmt(u.total_rolls)}</b></td><td class="sm">${G().fd(u.created_at)}<div class="mut">${esc(u.uploaded_by||'')}</div></td>
   ${isAdmin()?`<td><button class="btn ghost danger" data-fs="delup:${u.id}">Delete</button></td>`:''}</tr>`).join('')}</table></div>`;
}
function selBar(){
  if(!ST.sel.size)return '';
  return `<div class="fs-sel"><b>${ST.sel.size} selected</b><span class="sp"></span><button class="btn ghost" data-fs="selclear">Clear</button>${isAdmin()?'<button class="btn" data-fs="bulkcat">Set category</button>':''}<button class="btn" data-fs="pdf">Make stock PDF</button></div>`;
}

/* ---------------- design detail ---------------- */
function openDesign(no){
  const d=snap().designs.get(no),g=G();
  if(!d)return g.toast(`${no} has no stock now`,true);
  const ph=photoOf(no),lib=libOf(no),adm=isAdmin();
  const cell=(f,k)=>`<div>${fmt(f==='T'?d.g[k]:d.f[f][k])}</div>`;
  const own=dcatOf(no);
  g.modal(`Design ${no}`,`
   ${ph?`<img class="fs-ph" src="${esc(ph)}" alt="Design ${esc(no)}">`:`<div class="fs-noph">No photo yet</div>`}
   ${canEdit()?`<label class="btn" style="justify-self:start;cursor:pointer">${ph?'Replace photo':'Add photo'}<input type="file" accept="image/*" hidden data-fsphoto="${esc(no)}"></label>`:''}
   ${lib?`<p class="sm mut" style="margin:0">Photo is shared with the design library${lib.id&&!G().DEMO?` · <a href="#d-${lib.id}">open design ${esc(lib.design_no)}</a>`:''}.</p>`:''}
   <div><label>Stock (rolls)</label><div class="fs-grid"><div class="h"></div><div class="h">Fresh</div><div class="h">GR</div><div class="h">Second</div>
    ${FACS.map(f=>`<div class="h">${f}</div>${cell(f,'fresh')}${cell(f,'gr')}${cell(f,'second')}`).join('')}<div class="h"><b>Total</b></div>${['fresh','gr','second'].map(k=>`<div><b>${fmt(d.g[k])}</b></div>`).join('')}</div></div>
   ${(()=>{const W=widthsOf(d,'all');return multiW(W)?`<div><label>By width (all grades)</label><div class="fs-grid"><div class="h">Width</div><div class="h">GK</div><div class="h">GKPL</div><div class="h">Total</div>
    ${W.map(x=>{const v=d.w.get(x.w);return `<div><b>${esc(x.w||'not given')}</b></div><div>${fmt(sumG(v.f.GK,'all'))}</div><div>${fmt(sumG(v.f.GKPL,'all'))}</div><div><b>${fmt(x.n)}</b></div>`}).join('')}</div></div>`:''})()}
   ${ST.noTags?'':`<div><label>Running / dead · owner (for clearance)</label><div class="fs-tags">${tagCtl(no)||'<span class="sm mut">Not marked</span>'}</div></div>`}
   <div><label for="fs-dcat">Category</label>${adm?`<select id="fs-dcat" data-no="${esc(no)}"><option value="">No category</option>${sortCats().map(c=>`<option value="${c.id}" ${own&&own.id===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}<option value="__new">+ New category…</option></select>
    <div id="fs-dnew" hidden style="display:none;gap:8px;margin-top:8px"><input id="fs-dnewn" placeholder="New category name, e.g. BUBBLES PREMIUM" style="flex:1"><button type="button" class="btn pri" data-fs="dnewcat:${esc(no)}">Create &amp; set</button></div>`:`<div>${esc(catName(d.cat))}</div>`}</div>
   <div><label>Rows in the PDFs</label><div class="scroll" style="background:#fff"><table class="t"><tr><th>Factory</th><th>PDF category</th><th>Quality</th><th>Panna</th><th>Chadti</th><th class="n">Rolls</th>${adm?'<th></th>':''}</tr>
    ${d.lines.map(l=>`<tr><td class="sm">${l.factory}</td><td class="sm">${esc(l.category)}</td><td class="sm">${esc(l.quality)}${l.grade!=='fresh'?` <span class="pill" style="--c:#B26A00">${GRADES[l.grade]}</span>`:''}${l.machine?`<div class="mut">M/c ${esc(l.machine)}${l.status?' · '+esc(l.status):''}</div>`:''}</td><td class="sm">${esc(pannaOf(l)||'—')}</td><td class="sm">${esc(l.chadti||'')}</td><td class="n">${fmt(l.rolls)}</td>
     ${adm?`<td><button type="button" class="btn ghost" data-fs="alias:${esc(QK(l.quality))}">Change</button></td>`:''}</tr>`).join('')}</table></div></div>`,{});
}

/* ---------------- upload ---------------- */
let PEND=[];
async function readFiles(files){
  const g=G();PEND=[];
  try{
    for(const f of files){
      g.busy(true,`Reading ${f.name}…`);
      try{const P=parseItems(await pdfItems(await f.arrayBuffer()),f.name);P.file=f.name;P.id=uid();PEND.push(P)}
      catch(e){g.busy(false);g.toast(`${f.name}: ${e.message||e}`,true)}
    }
  }finally{g.busy(false)}
  if(PEND.length)uploadModal();
}
function previewHTML(P){
  const designs=new Set(),newCats=new Set();let named=0;
  P.lines.forEach(l=>{const no=designOf(l.quality);if(no)designs.add(no);else named++;if(!catOfRaw(l.category))newCats.add(isX(l.category)?'SECOND':l.category)});
  const ok=P.pdfTotal==null||Math.abs(P.pdfTotal-P.sum)<1e-6;
  const prev=latest(P.factory);
  return `<div class="fs-up" data-pid="${P.id}"><button type="button" class="btn ghost fs-up-rm" data-fs="rmpend:${P.id}" aria-label="Remove">×</button><b>${esc(P.file)}</b>
   <div class="grid"><div><label>Factory</label><select data-pf="factory">${FACS.map(f=>`<option ${P.factory===f?'selected':''}>${f}</option>`).join('')}</select></div>
   <div><label>Stock as on</label><input type="date" data-pf="date" value="${P.date}"></div></div>
   <p class="sm" style="margin:8px 0 0"><b>${P.lines.length}</b> rows · <b>${fmt(P.sum)}</b> rolls · <b>${designs.size}</b> design nos. · ${named} rows without design no.${newCats.size?` · new categories: ${esc([...newCats].join(', '))}`:''}</p>
   ${ok&&!P.catBad.length?`<div class="fs-ok">✓ Matches the PDF grand total${P.pdfTotal!=null?` (${fmt(P.pdfTotal)})`:''}.</div>`:`<div class="fs-warn"><b>Check:</b> ${!ok?`PDF total ${fmt(P.pdfTotal)} but read ${fmt(P.sum)}. `:''}${P.catBad.length?'Category totals differ: '+esc(P.catBad.join('; ')):''}</div>`}
   ${P.skipped.length?`<div class="fs-warn">${P.skipped.length} row(s) had no roll count and were left out: ${esc(P.skipped.slice(0,5).join(' | '))}</div>`:''}
   <p class="sm mut" data-pnote style="margin:6px 0 0">${prev?`Replaces ${P.factory} stock as on ${G().fd(prev.report_date)} (${fmt(prev.total_rolls)} rolls). Designs not in this PDF become 0 at ${P.factory}.`:`First ${P.factory} upload.`}</p></div>`;
}
function uploadModal(){
  const g=G();
  g.modal('Upload stock PDF',`<p class="sm mut" style="margin:0">Check each file, then save. Each PDF replaces that factory's stock.</p><div id="fs-pend">${PEND.map(previewHTML).join('')}</div>`,
   {submit:'Save stock',onOpen:f=>bindPend(f),onSubmit:async()=>{
     if(!PEND.length)throw new Error('No file to save');
     const facs=PEND.map(p=>p.factory);if(new Set(facs).size<facs.length)throw new Error('Two files are set to the same factory. Fix the factory or remove one.');
     g.busy(true,'Saving stock…');
     try{
       for(const P of PEND){
         // categories are not taken from the PDF any more (only set by hand)
         const [u]=await db.insert(TB.u,[{factory:P.factory,report_date:P.date,file_name:P.file,total_rolls:P.sum,pdf_total:P.pdfTotal,line_count:P.lines.length,uploaded_by:G().S.email}]);
         try{await db.insert(TB.l,P.lines.map(l=>({upload_id:u.id,factory:P.factory,...l})))}
         catch(e){await db.del(TB.u,'id',u.id).catch(()=>{});throw e}
       }
       const n=PEND.length;PEND=[];await reload();invalidate();g.toast(`Stock updated · ${n} file${n>1?'s':''}`);
     }finally{g.busy(false)}
   }});
}
function bindPend(f){
  f.querySelectorAll('[data-pf]').forEach(inp=>inp.onchange=()=>{const P=PEND.find(p=>p.id===inp.closest('[data-pid]').dataset.pid);if(!P)return;P[inp.dataset.pf]=inp.value;
    if(inp.dataset.pf==='factory'){const box=inp.closest('[data-pid]');box.outerHTML=previewHTML(P);bindPend(f)}});
}

/* ---------------- categories (admin) ---------------- */
function newCatModal(){
  const g=G();g.modal('New category',g.fld('cname','Name','','text','required placeholder="e.g. Curtain range"')+`<p class="sm mut" style="margin:0">Then open a design and choose this category, or merge a PDF category into it.</p>`,
   {submit:'Create',onSubmit:async v=>{const n=v.cname.trim();if(!n)throw new Error('Type a name');if(ST.cats.some(c=>QK(c.name)===QK(n)))throw new Error('That name is already used');
     await db.insert(TB.c,[{name:n,pdf_names:[]}]);await reload();invalidate();g.toast('Category created')}});
}
function editCatModal(id){
  const g=G(),c=catById(id);if(!c)return;
  const used=ST.dcats.filter(x=>x.category_id===id).length;
  g.modal(`Category · ${c.name}`,`${g.fld('cname','Name',c.name,'text','required')}
   <div><label for="f-merge">Merge into another category (optional)</label><select id="f-merge" name="merge"><option value="">— keep separate —</option>${sortCats().filter(x=>x.id!==id).map(x=>`<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>
   <p class="sm mut" style="margin:4px 0 0">Merging moves its PDF names${used?` and ${used} design${used>1?'s':''}`:''} into the other category, then removes this one.</p></div>
   <p class="sm mut" style="margin:0">PDF names: ${esc((c.pdf_names||[]).join(', ')||'none')}</p>
   ${!(c.pdf_names||[]).length&&!used?`<button type="button" class="btn ghost danger" data-fs="delcat:${id}" style="justify-self:start">Delete category</button>`:''}`,
   {submit:'Save',onSubmit:async v=>{
     const n=v.cname.trim();if(!n)throw new Error('Type a name');
     if(v.merge){const t=catById(v.merge);
       await db.update(TB.c,t.id,{pdf_names:[...new Set([...(t.pdf_names||[]),...(c.pdf_names||[])])]});
       for(const x of ST.dcats.filter(y=>y.category_id===id))await db.upsert(TB.dc,{design_no:x.design_no,category_id:t.id},'design_no');
       await db.del(TB.c,'id',id);g.toast(`Merged into ${t.name}`)}
     else if(n!==c.name){if(ST.cats.some(x=>x.id!==id&&QK(x.name)===QK(n)))throw new Error('That name is already used');await db.update(TB.c,id,{name:n});g.toast('Renamed')}
     await reload();invalidate()}});
}
function aliasModal(qk){
  const g=G(),auto=autoNo(qk),cur=AL.has(qk)?AL.get(qk):null;
  g.modal('Which design is this row?',`<p style="margin:0"><b>${esc(qk)}</b></p>
   <p class="sm mut" style="margin:0">${auto?`Read automatically as design <b>${esc(auto)}</b>.`:'No design number found automatically.'} Your choice is remembered for every future upload.</p>
   ${g.fld('dno','Design no. (leave empty = not a design)',cur!=null?cur:(auto||''),'text','autocomplete="off" placeholder="e.g. 2753"')}
   ${cur!=null?`<button type="button" class="btn ghost" data-fs="unalias:${esc(qk)}" style="justify-self:start">Go back to automatic</button>`:''}`,
   {submit:'Save',onSubmit:async v=>{const no=v.dno.trim();await db.upsert(TB.a,{quality:qk,design_no:no?normNo(no):''},'quality');await reload();invalidate();g.toast(no?`Linked to ${normNo(no)}`:'Kept as a named row')}});
}

/* ---------------- stock PDF ---------------- */
let PMV=null; // auto title per running/dead choice in the PDF box
const mvOk=(no,mv)=>{if(!mv)return true;const m=tagOf(no).movement||'';return mv==='none'?!m:m===mv};
function pdfModal(nos,defTitle,keepOrder){
  const g=G();
  // Bubbles (categories with A/B/C bands) from the page: pick band + running/dead here
  const bc=keepOrder&&ST.cat&&catById(ST.cat),band=!!(bc&&tierCut(bc))&&!ST.noTags;
  if(band&&ST.tier){const t=ST.tier;ST.tier='';nos=filtered().map(d=>d.no);ST.tier=t}
  const n=nos.length;if(!n)return g.toast('No designs to put in the PDF',true);
  const tierNo=no=>{const d=snap().designs.get(no);return d?tierOf(d):null};
  const cnt=(mv,b)=>nos.filter(no=>mvOk(no,mv)&&(!b||tierNo(no)===b)).length;
  PMV={titles:{},last:defTitle||'Ready stock',band};
  if(keepOrder){const m0=ST.mv,t0=ST.tier;(band?['','A','B','C']:['']).forEach(b=>['','running','dead','none'].forEach(m=>{ST.mv=m;ST.tier=b;PMV.titles[b+'|'+m]=viewTitle()}));ST.mv=m0;ST.tier=t0;
    if(band)PMV.last=defTitle=PMV.titles[(ST.tier||'')+'|'+(ST.mv||'')]}
  g.modal('Make stock PDF',`<p class="sm mut" style="margin:0">${n} design${n>1?'s':''} · stock as on ${FACS.map(f=>latest(f)?`${f} ${g.fd(latest(f).report_date)}`:'').filter(Boolean).join(', ')}</p>
   ${g.fld('title','Title on the PDF',defTitle||'Ready stock','text','required')}
   <div><label for="f-lay">Layout</label><select id="f-lay" name="lay"><option value="grid">6 per page (photo cards)</option><option value="one">1 per page (big photo)</option><option value="list">List with small photos</option></select></div>
   <div><label for="f-grd">Stock to show</label><select id="f-grd" name="grd"><option value="fresh">Fresh only</option><option value="fg" selected>Fresh + GR as one total (grades not mentioned)</option><option value="all">Fresh + GR + Second (shown separately)</option><option value="allc">Fresh + GR + Second as one total (grades not mentioned)</option></select></div>
   ${ST.fac?`<p class="sm" style="margin:0">Only <b>${ST.fac}</b> stock (the factory filter is on).</p>`:`<label class="sm" style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="split" style="width:auto"> Show GK / GKPL split</label>`}
   ${band?`<div class="row" style="gap:10px;align-items:flex-end"><div style="flex:1"><label for="f-pband">${esc(bc.name)} band</label><select id="f-pband" name="pband">${['','A','B','C'].map(b=>`<option value="${b}" ${ST.tier===b?'selected':''}>${b?esc(bc.name)+' '+b:'All bands'} · ${cnt('',b)}</option>`).join('')}</select></div>`:''}
   ${ST.noTags?'':`<div ${band?'style="flex:1"':''}><label for="f-pmv">Running / dead</label><select id="f-pmv" name="pmv">${[['','Running + dead (all)'],['running','Running only'],['dead','Dead stock only'],['none','Not marked only']].map(([k,l])=>`<option value="${k}" ${ST.mv===k?'selected':''}>${l}${band?'':` · ${cnt(k)}`}</option>`).join('')}</select></div>`}${band?`</div><p class="sm mut" id="f-pcnt" style="margin:0"></p>`:''}
   <p class="sm mut" style="margin:0">Designs with no photo get a blank box. Add photos from the design or the design library.</p>`,
   {submit:'Create PDF',onSubmit:async v=>{
     const s=snap(),items=nos.filter(no=>mvOk(no,v.pmv||'')&&(!v.pband||tierNo(no)===v.pband)).map(no=>s.designs.get(no)).filter(Boolean);
     if(!items.length)throw new Error('No designs are marked that way');if(!keepOrder)items.sort((a,b)=>a.no.localeCompare(b.no,undefined,{numeric:true}));
     const keep=items.filter(d=>sumG(ST.fac?d.f[ST.fac]:d.g,v.grd)>0);if(keep.length)items.splice(0,items.length,...keep);
     if(!items.length)throw new Error('None of the selected designs has stock now');
     g.busy(true,'Preparing photos…');let doc;
     try{doc=await buildPdf(items,{title:v.title.trim()||'Ready stock',lay:v.lay,grd:v.grd,split:!!v.split&&!ST.fac,fac:ST.fac,tags:false})}finally{g.busy(false)}
     showPdf(doc,`${FC.STOCK_PDF_NAME||(g.CFG.COMPANY||'Stock')} - ${v.title.trim()||'Ready stock'} - ${g.today()}`);return false}});
  if(band){PMV.cnt=()=>{const b=document.getElementById('f-pband').value,m=document.getElementById('f-pmv').value,k=cnt(m,b),el=document.getElementById('f-pcnt');
    if(el)el.innerHTML=k?`<b>${k}</b> design${k===1?'':'s'} in this PDF`:'<span style="color:#B3261E">No designs match: pick another band or running / dead</span>'};PMV.cnt()}
}
async function loadImg(url){
  const res=await fetch(url);if(!res.ok)throw new Error('photo');const blob=await res.blob();
  const dataUrl=await new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(r.result);r.onerror=no;r.readAsDataURL(blob)});
  return await new Promise((ok,no)=>{const im=new Image();im.onload=()=>ok({w:im.naturalWidth,h:im.naturalHeight,el:im});im.onerror=no;im.src=dataUrl});
}
async function buildPdf(items,o){
  if(!window.jspdf)throw new Error('The PDF tool did not load. Check the internet and refresh the page.');
  const {jsPDF}=window.jspdf,doc=new jsPDF({unit:'mm',format:'a4',compress:true}),g=G();
  const W=210,H=297,M=12,BR=[162,0,19],INK=[31,31,31],GREY=[107,107,107],LINE=[226,226,229],PALE=[244,244,246];
  const imgs={};
  for(let i=0;i<items.length;i++){const u=photoOf(items[i].no);if(!u)continue;g.busy(true,`Preparing photos ${i+1} of ${items.length}…`);try{imgs[items[i].no]=await loadImg(u)}catch(e){}}
  g.busy(true,'Building PDF…');
  const cover=(img,x,y,w,h)=>{ // centre-crop to fill the frame, ~200 dpi
    const ar=w/h;let sw=img.w,sh=img.h;if(sw/sh>ar)sw=sh*ar;else sh=sw/ar;
    const k=Math.min(1,(w*8)/sw),cv=document.createElement('canvas');cv.width=Math.max(1,Math.round(sw*k));cv.height=Math.max(1,Math.round(sh*k));
    cv.getContext('2d').drawImage(img.el,(img.w-sw)/2,(img.h-sh)/2,sw,sh,0,0,cv.width,cv.height);
    doc.addImage(cv.toDataURL('image/jpeg',.85),'JPEG',x,y,w,h,undefined,'FAST')};
  const blank=(x,y,w,h)=>{doc.setFillColor(...PALE);doc.rect(x,y,w,h,'F');doc.setFont('helvetica','normal');doc.setTextColor(...GREY);
    if(w<40){doc.setFontSize(6.5);doc.text(['No','photo'],x+w/2,y+h/2-1,{align:'center'})}else{doc.setFontSize(8);doc.text('Photo not available',x+w/2,y+h/2,{align:'center'})}};
  const photo=(no,x,y,w,h)=>imgs[no]?cover(imgs[no],x,y,w,h):blank(x,y,w,h);
  const asOn=FACS.map(f=>latest(f)).filter(Boolean).map(u=>u.report_date).sort().pop();
  const dateTxt=asOn?new Date(asOn+'T00:00:00').toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}):'';
  const company=g.CFG.COMPANY||'';
  const gg=d=>o.fac?d.f[o.fac]:d.g;
  const main=d=>sumG(gg(d),o.grd);
  const gradeTxt=d=>o.grd==='all'?[['Fresh',gg(d).fresh],['GR',gg(d).gr],['Second',gg(d).second]].filter(x=>x[1]).map(x=>`${x[0]} ${fmt(x[1])}`).join('  ·  '):'';
  const splitTxt=d=>o.split?FACS.map(f=>{const v=sumG(d.f[f],o.grd);return v?`${f} ${fmt(v)}`:''}).filter(Boolean).join('  ·  '):'';
  const widthTxt=d=>[widthLabel(d,o.grd,o.fac),chadtiTxt(d,o.fac)].filter(Boolean).join('  ·  ');
  const tagT=()=>''; // stock PDFs never show running / dead / owner
  const header=()=>{doc.setFont('helvetica','bold');doc.setFontSize(11);doc.setTextColor(...BR);doc.text(company,M,12);
    doc.setFont('helvetica','normal');doc.setFontSize(9);doc.setTextColor(...GREY);doc.text(`${o.title}  ·  Stock as on ${dateTxt}`,W-M,12,{align:'right'});
    doc.setDrawColor(...LINE);doc.setLineWidth(.3);doc.line(M,15,W-M,15)};
  const total=items.reduce((a,d)=>a+main(d),0);
  // first page title block
  const titleBlock=()=>{doc.setFont('helvetica','bold');doc.setFontSize(20);doc.setTextColor(...INK);doc.text(o.title,M,26);
    doc.setFont('helvetica','normal');doc.setFontSize(10);doc.setTextColor(...GREY);
    doc.text(`${items.length} design${items.length>1?'s':''}  ·  ${fmt(total)} rolls${o.grd==='fresh'?' (fresh)':''}${o.fac?'  ·  '+o.fac+' only':''}  ·  stock as on ${dateTxt}`,M,32);return 38};
  if(o.lay==='list'){
    header();let y=titleBlock();const rh=22,th=18;
    const cols=[M,M+th+4,M+th+40,W-M];
    const hdr=()=>{doc.setFillColor(...PALE);doc.rect(M,y,W-2*M,7,'F');doc.setFont('helvetica','bold');doc.setFontSize(8);doc.setTextColor(...GREY);
      doc.text('PHOTO',cols[0]+1,y+4.8);doc.text('DESIGN NO.',cols[1],y+4.8);doc.text('DETAILS',cols[2],y+4.8);doc.text('ROLLS',cols[3]-1,y+4.8,{align:'right'});y+=9};
    hdr();
    items.forEach(d=>{if(y+rh>H-14){doc.addPage();header();y=20;hdr()}
      photo(d.no,cols[0],y,th,th);
      doc.setFont('helvetica','bold');doc.setFontSize(13);doc.setTextColor(...INK);doc.text(String(d.no),cols[1],y+7);
      doc.setFont('helvetica','normal');doc.setFontSize(9);doc.setTextColor(...GREY);doc.text(doc.splitTextToSize(catLbl(d),34)[0],cols[1],y+12.5);
      const det=[widthTxt(d),gradeTxt(d),splitTxt(d),tagT(d)].filter(Boolean).slice(0,3);
      doc.setTextColor(...INK);det.forEach((t,k)=>doc.text(doc.splitTextToSize(t,cols[3]-cols[2]-24)[0],cols[2],y+7+k*5));
      doc.setFont('helvetica','bold');doc.setFontSize(15);doc.setTextColor(...BR);doc.text(fmt(main(d)),cols[3]-1,y+9,{align:'right'});
      doc.setDrawColor(...LINE);doc.line(M,y+rh-2,W-M,y+rh-2);y+=rh});
  }else if(o.lay==='one'){
    items.forEach((d,i)=>{if(i)doc.addPage();header();let y=i===0?titleBlock():22;
      const ph=H-y-70;photo(d.no,M,y,W-2*M,ph);y+=ph+10;
      doc.setFont('helvetica','bold');doc.setFontSize(8);doc.setTextColor(...BR);doc.text('DESIGN NO.',M,y,{charSpace:1.2});
      doc.setFontSize(30);doc.setTextColor(...INK);doc.text(String(d.no),M,y+12);
      doc.setFont('helvetica','normal');doc.setFontSize(10);doc.setTextColor(...GREY);doc.text([catLbl(d),widthTxt(d)].filter(Boolean).join('  ·  '),M,y+20);
      doc.setFont('helvetica','bold');doc.setFontSize(8);doc.setTextColor(...BR);doc.text('IN STOCK',W-M,y,{align:'right',charSpace:1.2});
      doc.setFontSize(30);doc.setTextColor(...INK);doc.text(`${fmt(main(d))}`,W-M-16,y+12,{align:'right'});doc.setFontSize(11);doc.setFont('helvetica','normal');doc.text('rolls',W-M,y+12,{align:'right'});
      doc.setFontSize(10);doc.setTextColor(...GREY);[gradeTxt(d),splitTxt(d),tagT(d)].filter(Boolean).forEach((t,k)=>doc.text(t,W-M,y+20+k*5.5,{align:'right'}))});
  }else{
    header();const top0=titleBlock(),gap=6,cw=(W-2*M-gap)/2,colsN=2,rowsN=3;
    let page=0;
    items.forEach((d,i)=>{
      const perFirst=rowsN*colsN;const k=i%perFirst;
      if(i&&k===0){doc.addPage();header();page++}
      const top=page===0?top0:20,ch=(H-14-top-(rowsN-1)*gap)/rowsN,ih=ch-22;
      const x=M+(k%colsN)*(cw+gap),y=top+Math.floor(k/colsN)*(ch+gap);
      photo(d.no,x,y,cw,ih);doc.setFillColor(...BR);doc.rect(x,y+ih,cw,1,'F');
      doc.setFont('helvetica','bold');doc.setFontSize(14);doc.setTextColor(...INK);doc.text(String(d.no),x,y+ih+8);
      doc.setFontSize(14);doc.setTextColor(...BR);doc.text(`${fmt(main(d))} rolls`,x+cw,y+ih+8,{align:'right'});
      doc.setFont('helvetica','normal');doc.setFontSize(8.5);doc.setTextColor(...GREY);
      doc.splitTextToSize([catLbl(d),widthTxt(d),gradeTxt(d),splitTxt(d),tagT(d)].filter(Boolean).join('  ·  '),cw).slice(0,2).forEach((t,j)=>doc.text(t,x,y+ih+13.5+j*5))});
  }
  const pages=doc.getNumberOfPages();
  for(let p=1;p<=pages;p++){doc.setPage(p);doc.setFont('helvetica','normal');doc.setFontSize(8);doc.setTextColor(...GREY);
    doc.text([company,...((g.CFG.CATALOG||{}).CONTACT_LINES||[])].filter(Boolean).join('   ·   '),M,H-6);doc.text(`${p} / ${pages}`,W-M,H-6,{align:'right'})}
  return doc;
}
/* ---------------- "Download PDF" for whatever tab is open ---------------- */
function viewTitle(){
  const c=ST.cat&&catById(ST.cat);
  const t=[c?c.name+(ST.tier?' '+ST.tier:''):'',ST.fac].filter(Boolean).join(' · ');
  return t?t+' stock':'Ready stock';
}
async function pagePdf(){
  const g=G(),asOn=FACS.map(f=>latest(f)&&`${f} ${g.fd(latest(f).report_date)}`).filter(Boolean).join(', ');
  const run=async(o,base)=>{g.busy(true,'Building PDF…');let doc;try{doc=await tablePdf({...o,sub:(o.sub?o.sub+'  ·  ':'')+'Stock as on '+asOn})}finally{g.busy(false)}showPdf(doc,`${g.CFG.COMPANY||'Stock'} - ${base} - ${g.today()}`)};
  try{
  if(ST.tab==='designs')return pdfModal(filtered().map(d=>d.no),viewTitle(),true);
  if(ST.tab==='cats'){const rows=catRows();
    return await run({title:'Stock by category',cols:[{h:'Category',w:3},{h:'Designs',w:1,a:'r'},{h:'GK',w:1,a:'r'},{h:'GKPL',w:1,a:'r'},{h:'Total',w:1,a:'r'},{h:'Fresh',w:1,a:'r'}],
      rows:rows.map(r=>({cells:[r.c?r.c.name:'No category',r.d||'-',fmt(r.GK),fmt(r.GKPL),{t:fmt(r.GK+r.GKPL),b:1},fmt(r.fresh)]})),
      foot:['Total',rows.reduce((a,r)=>a+r.d,0),fmt(rows.reduce((a,r)=>a+r.GK,0)),fmt(rows.reduce((a,r)=>a+r.GKPL,0)),fmt(rows.reduce((a,r)=>a+r.GK+r.GKPL,0)),fmt(rows.reduce((a,r)=>a+r.fresh,0))]},'Stock by category')}
  if(ST.tab==='others'){const L=snap().others.filter(o=>tagPass(okey(o))).sort((a,b)=>catName(a.cat).localeCompare(catName(b.cat))||b.rolls-a.rolls);
    return await run({title:'Stock without design no.',cols:[{h:'Quality (as in PDF)',w:4},{h:'Category',w:2},{h:'Grade',w:1},{h:'Factory',w:1},{h:'Panna',w:1},{h:'Chadti',w:1},{h:'Rolls',w:1,a:'r'}],
      rows:L.map(o=>({cells:[o.quality,catName(o.cat),GRADES[o.grade],o.factory,pannaOf(o)||'-',o.chadti||'',{t:fmt(o.rolls),b:1}]})),foot:['Total','','','','','',fmt(L.reduce((a,o)=>a+o.rolls,0))]},'Without design no')}
  if(ST.tab==='changes'){const C=changeSets();if(!C)return g.toast('No changes yet',true);
    const sec=(t,L)=>L.length?[{head:`${t} · ${L.length}`},...L.map(r=>({no:r.no,cells:[{t:r.no,b:1},catName(r.cat),fmt(r.a),{t:fmt(r.b),b:1},{t:(r.b>r.a?'+':'')+fmt(r.b-r.a),c:r.b>r.a?[30,132,73]:[192,57,43]}]}))]:[];
    return await run({title:'Stock changes',sub:C.pairs.map(x=>`${x.f}: ${g.fd(x.a.report_date)} to ${g.fd(x.b.report_date)}`).join('  ·  '),photo:true,
      cols:[{h:'Design',w:1.4},{h:'Category',w:2},{h:'Before',w:1,a:'r'},{h:'Now',w:1,a:'r'},{h:'Change',w:1,a:'r'}],
      rows:[...sec('Sold out / delivered (now 0)',C.out),...sec('Reduced',C.down),...sec('New in stock',C.neu),...sec('Increased',C.up)]},'Stock changes')}
  if(ST.tab==='dead')return deadPdfModal();
  if(ST.tab==='uploads'){const L=ST.uploads.slice().sort(byDate);
    return await run({title:'Stock uploads',cols:[{h:'Stock as on',w:1.3},{h:'Factory',w:1},{h:'File',w:3.5},{h:'Rows',w:.8,a:'r'},{h:'Rolls',w:1,a:'r'}],
      rows:L.map(u=>({cells:[g.fd(u.report_date),u.factory,u.file_name||'',u.line_count??'-',{t:fmt(u.total_rolls),b:1}]}))},'Stock uploads')}
  }catch(err){g.toast(err.message||String(err),true)}
}
// generic table PDF; rows: {cells:[text|{t,b,c}], no?: design (photo)} or {head:'section'}
async function tablePdf(o){
  if(!window.jspdf)throw new Error('The PDF tool did not load. Check the internet and refresh the page.');
  const {jsPDF}=window.jspdf,doc=new jsPDF({unit:'mm',format:'a4',compress:true}),g=G();
  const W=210,H=297,M=12,BR=[162,0,19],INK=[31,31,31],GREY=[107,107,107],LINE=[226,226,229],PALE=[244,244,246];
  const imgs={};
  if(o.photo){const nos=[...new Set(o.rows.filter(r=>r.no).map(r=>r.no))];
    for(let i=0;i<nos.length;i++){const u=photoOf(nos[i]);if(!u)continue;g.busy(true,`Preparing photos ${i+1} of ${nos.length}…`);try{imgs[nos[i]]=await loadImg(u)}catch(e){}}}
  g.busy(true,'Building PDF…');
  const PW=o.photo?14:0,x0=M+(PW?PW+3:0),avail=W-M-x0,sw=o.cols.reduce((a,c)=>a+c.w,0);
  let cx=x0;const X=o.cols.map(c=>{const w=avail*c.w/sw,r={x:cx,w,a:c.a};cx+=w;return r});
  const rh=o.photo?16:7.2,company=g.CFG.COMPANY||'';
  const thumb=(no,x,y,s)=>{const im=imgs[no];if(!im){doc.setFillColor(...PALE);doc.rect(x,y,s,s,'F');return}
    let w=im.w,h=im.h;if(w>h)w=h;else h=w;const cv=document.createElement('canvas');cv.width=cv.height=Math.min(160,w);
    cv.getContext('2d').drawImage(im.el,(im.w-w)/2,(im.h-h)/2,w,h,0,0,cv.width,cv.height);doc.addImage(cv.toDataURL('image/jpeg',.82),'JPEG',x,y,s,s,undefined,'FAST')};
  const cellTxt=(c,X1)=>{const v=c&&typeof c==='object'?c:{t:c};const t=doc.splitTextToSize(String(v.t??''),X1.w-2)[0]||'';
    doc.setFont('helvetica',v.b?'bold':'normal');doc.setTextColor(...(v.c||INK));return t};
  const header=()=>{doc.setFont('helvetica','bold');doc.setFontSize(11);doc.setTextColor(...BR);doc.text(company,M,12);
    doc.setFont('helvetica','normal');doc.setFontSize(9);doc.setTextColor(...GREY);doc.text(o.title,W-M,12,{align:'right'});doc.setDrawColor(...LINE);doc.setLineWidth(.3);doc.line(M,15,W-M,15)};
  const colHead=y=>{doc.setFillColor(...PALE);doc.rect(M,y,W-2*M,7,'F');doc.setFont('helvetica','bold');doc.setFontSize(8);doc.setTextColor(...GREY);
    if(PW)doc.text('PHOTO',M+1,y+4.8);X.forEach((c,i)=>doc.text(o.cols[i].h.toUpperCase(),c.a==='r'?c.x+c.w-1:c.x+1,y+4.8,{align:c.a==='r'?'right':'left'}));return y+8};
  header();doc.setFont('helvetica','bold');doc.setFontSize(18);doc.setTextColor(...INK);doc.text(o.title,M,25);
  doc.setFont('helvetica','normal');doc.setFontSize(9.5);doc.setTextColor(...GREY);doc.splitTextToSize(o.sub||'',W-2*M).slice(0,2).forEach((t,k)=>doc.text(t,M,31+k*4.5));
  let y=colHead(o.sub&&doc.splitTextToSize(o.sub,W-2*M).length>1?41:37);
  const need=h=>{if(y+h>H-14){doc.addPage();header();y=colHead(20)}};
  o.rows.forEach(r=>{
    if(r.head){need(10+rh);doc.setFont('helvetica','bold');doc.setFontSize(10);doc.setTextColor(...BR);doc.text(r.head,M,y+6);y+=9;return}
    need(rh);doc.setFontSize(o.photo?10:9);
    if(PW)r.no?thumb(r.no,M,y+1,PW):0;
    const ty=y+(o.photo?rh/2+1.3:4.9);
    r.cells.forEach((c,i)=>{const t=cellTxt(c,X[i]);doc.setFontSize(o.photo?10:9);doc.text(t,X[i].a==='r'?X[i].x+X[i].w-1:X[i].x+1,ty,{align:X[i].a==='r'?'right':'left'})});
    doc.setDrawColor(...LINE);doc.line(M,y+rh,W-M,y+rh);y+=rh;});
  if(o.foot){need(8);doc.setFillColor(...PALE);doc.rect(M,y+.5,W-2*M,7,'F');doc.setFont('helvetica','bold');doc.setFontSize(9);doc.setTextColor(...INK);
    o.foot.forEach((t,i)=>doc.text(String(t),X[i].a==='r'?X[i].x+X[i].w-1:X[i].x+1,y+5.3,{align:X[i].a==='r'?'right':'left'}))}
  const pages=doc.getNumberOfPages();
  for(let p=1;p<=pages;p++){doc.setPage(p);doc.setFont('helvetica','normal');doc.setFontSize(8);doc.setTextColor(...GREY);
    doc.text([company,...((g.CFG.CATALOG||{}).CONTACT_LINES||[])].filter(Boolean).join('   ·   '),M,H-6);doc.text(`${p} / ${pages}`,W-M,H-6,{align:'right'})}
  return doc;
}
let PDFOUT=null;
function showPdf(doc,base){
  const g=G(),name=base.replace(/[\\/:*?"<>|]+/g,'-')+'.pdf',blob=doc.output('blob');
  if(PDFOUT)URL.revokeObjectURL(PDFOUT.url);PDFOUT={name,url:URL.createObjectURL(blob),file:new File([blob],name,{type:'application/pdf'})};
  const share=!!(navigator.canShare&&navigator.canShare({files:[PDFOUT.file]}));
  g.modal('Stock PDF ready',`<p style="margin:0"><b>${esc(name)}</b></p><div class="stack" style="margin-top:6px">
   <a class="btn ok big" href="${PDFOUT.url}" target="_blank" rel="noopener">Open PDF</a><a class="btn big" href="${PDFOUT.url}" download="${esc(name)}">Download</a>
   ${share?'<button type="button" class="btn big" data-fs="share">Share (WhatsApp, mail…)</button>':''}</div>`,{});
}

/* ---------------- events ---------------- */
const onPage=()=>location.hash.slice(1)==='fabric';
function rerender(){invalidate();const app=document.getElementById('app');if(app&&onPage())app.innerHTML=view()}
function relist(){const b=document.getElementById('fslst');if(b){b.innerHTML=designsBody();const s=document.querySelector('.fs-sel');const html=selBar();if(s)s.outerHTML=html||'';else if(html)document.getElementById('app').insertAdjacentHTML('beforeend',html)}}
document.addEventListener('click',async e=>{
  if(!onPage())return;
  const cb=e.target.closest('[data-fsel]');
  if(cb){e.stopPropagation();const no=cb.dataset.fsel;cb.checked?ST.sel.add(no):ST.sel.delete(no);relist();return}
  if(e.target.closest('.fs-tags'))return;
  const b=e.target.closest('[data-fs]');if(!b)return;
  const v=b.dataset.fs,i=v.indexOf(':'),a=i<0?v:v.slice(0,i),x=i<0?'':v.slice(i+1);
  if(b.tagName==='A')e.preventDefault();
  const g=G();
  try{
    if(a==='tab'){ST.tab=x;return rerender()}
    if(a==='filters'){ST.fopen=!ST.fopen;return rerender()}
    if(a==='clr'){const D={cat:['cat',''],grade:['grade','fresh'],fac:['fac',''],mv:['mv',''],own:['own',''],sort:['sort','rolls']};
      (x==='all'?Object.values(D):[D[x]]).forEach(([k,v])=>ST[k]=v);ST.tier='';return rerender()}
    if(a==='grade'){ST.grade=x;return rerender()}
    if(a==='fac'){ST.fac=x;return rerender()}
    if(a==='tier'){ST.tier=x;return relist()}
    if(a==='downer'){ST.dOwn=ST.dOwn===x?'':x;return rerender()}
    if(a==='gocat'){ST.cat=x;ST.tier='';ST.tab='designs';ST.grade='all';return rerender()}
    if(a==='open'){g.closeModal();return openDesign(x)}
    if(a==='selall'){filtered().forEach(d=>x==='1'?ST.sel.add(d.no):ST.sel.delete(d.no));return relist()}
    if(a==='selclear'){ST.sel.clear();return rerender()}
    if(a==='pdf')return pdfModal([...ST.sel],'Ready stock');
    if(a==='bulkcat'){const nos=[...ST.sel];
      return g.modal(`Set category · ${nos.length} design${nos.length>1?'s':''}`,`<div><label for="f-bcat">Category</label><select id="f-bcat" name="cat"><option value="">— pick —</option>${sortCats().map(c=>`<option value="${c.id}">${esc(c.name)}</option>`).join('')}<option value="__none">No category (clear)</option></select></div>
        <p class="sm mut" style="margin:0">${nos.slice(0,30).map(esc).join(', ')}${nos.length>30?'…':''}</p>`,{submit:'Save',onSubmit:async v=>{
        if(!v.cat)throw new Error('Pick a category');g.busy(true,'Saving…');
        try{if(v.cat==='__none'){for(const no of nos)await db.del(TB.dc,'design_no',no)}else{for(let i=0;i<nos.length;i+=200)await db.upsert(TB.dc,nos.slice(i,i+200).map(no=>({design_no:no,category_id:v.cat})),'design_no')}
          await reload();invalidate();ST.sel.clear()}finally{g.busy(false)}g.toast('Category saved')}})}
    if(a==='pagepdf')return pagePdf();
    if(a==='share'){if(PDFOUT)try{await navigator.share({files:[PDFOUT.file],title:PDFOUT.name})}catch(err){}return}
    if(!isAdmin())return;
    if(a==='bulkph'){const inp=document.createElement('input');inp.type='file';inp.accept='image/*';inp.multiple=true;inp.onchange=()=>{if(inp.files.length)bulkPhotosModal([...inp.files])};inp.click();return}
    if(a==='upload'){const inp=document.createElement('input');inp.type='file';inp.accept='application/pdf,.pdf';inp.multiple=true;inp.onchange=()=>{if(inp.files.length)readFiles([...inp.files])};inp.click();return}
    if(a==='rmpend'){PEND=PEND.filter(p=>p.id!==x);const el=document.querySelector(`[data-pid="${x}"]`);if(el)el.remove();if(!PEND.length)g.closeModal();return}
    if(a==='newcat')return newCatModal();
    if(a==='dnewcat'){const n=(document.getElementById('fs-dnewn').value||'').trim();if(!n)return g.toast('Type a name for the category',true);
      if(ST.cats.some(c=>QK(c.name)===QK(n)))return g.toast('That category already exists: pick it from the list',true);
      const [c]=await db.insert(TB.c,[{name:n,pdf_names:[]}]);if(!G().DEMO)ST.cats.push(c);
      await db.upsert(TB.dc,{design_no:x,category_id:c.id},'design_no');await reload();invalidate();g.closeModal();rerender();g.toast(`Category ${n} created and set for ${x}`);return openDesign(x)}
    if(a==='editcat')return editCatModal(x);
    if(a==='delcat'){await db.del(TB.c,'id',x);g.closeModal();await reload();g.toast('Category deleted');return rerender()}
    if(a==='alias'){g.closeModal();return aliasModal(x)}
    if(a==='unalias'){await db.del(TB.a,'quality',x);g.closeModal();await reload();g.toast('Back to automatic');return rerender()}
    if(a==='delup'){const u=ST.uploads.find(y=>y.id===x);if(!u)return;
      g.modal('Delete upload?',`<p style="margin:0">Delete the ${u.factory} stock as on ${g.fd(u.report_date)}? ${latest(u.factory)&&latest(u.factory).id===x?'The previous upload becomes the current stock.':''}</p>`,
        {submit:'Delete',onSubmit:async()=>{await db.del(TB.u,'id',x);await reload();invalidate();g.toast('Upload deleted')}});return}
  }catch(err){g.toast(err.message||String(err),true)}
});
document.addEventListener('change',async e=>{
  if(!onPage())return;const t=e.target,g=G();
  try{
    if(t.id==='fscat'){ST.cat=t.value;ST.tier='';return rerender()}
    if(t.id==='fssort'){ST.sort=t.value;return rerender()}
    if(t.dataset&&t.dataset.ocat){const k=t.dataset.ocat,v=t.value;t.disabled=true;
      try{await saveDcat(k,v)}finally{t.disabled=false}
      invalidate();rerender();g.toast(v?`Category set: ${catName(catById(v))}`:'Category back to the PDF one');return}
    if(t.id==='fsmv'){ST.mv=t.value;return rerender()}
    if((t.id==='f-pmv'||t.id==='f-pband')&&PMV){const ti=document.querySelector('#mform [name=title]'),b=(document.getElementById('f-pband')||{}).value||'',m=(document.getElementById('f-pmv')||{}).value||'';
      const nt=PMV.titles[b+'|'+m];if(ti&&nt&&ti.value===PMV.last){ti.value=nt;PMV.last=nt}if(PMV.cnt)PMV.cnt();return}
    if(t.id==='fsown'){ST.own=t.value;return rerender()}
    if(t.dataset&&t.dataset.fstag){const no=t.dataset.no,k=t.dataset.fstag,val=(t.value||'').trim()||null;await setTag(no,{[k]:val});
      if(k==='remarks'){g.toast(`${t.dataset.lbl||no}: remark ${val?'saved':'cleared'}`);return}
      const box=t.closest('.fs-tags');if(box)box.innerHTML=tagCtl(no,t.dataset.lbl);
      g.toast(`${t.dataset.lbl||no}: ${val?(MOVES[val]||val):'cleared'}`);if(t.closest('#modal'))return;if(ST.tab==='dead')rerender();else relist();return}
    if(t.dataset&&t.dataset.fsphoto){const f=t.files[0];if(!f)return;const no=t.dataset.fsphoto;await setPhoto(no,f);g.closeModal();rerender();return openDesign(no)}
    if(t.id==='fs-dcat'&&t.value==='__new'){const b=document.getElementById('fs-dnew');b.hidden=false;b.style.display='flex';document.getElementById('fs-dnewn').focus();return}
    if(t.id==='fs-dcat'){const b=document.getElementById('fs-dnew');if(b){b.hidden=true;b.style.display='none'}const no=t.dataset.no;
      await saveDcat(no,t.value);invalidate();rerender();g.toast('Category saved')}
  }catch(err){g.toast(err.message||String(err),true)}
});
document.addEventListener('input',e=>{if(e.target.id==='fsq'&&onPage()){ST.q=e.target.value;relist()}});

async function route(h,app){
  injectCss();
  if(!ST.loaded){app.innerHTML='<p class="mut">Loading…</p>';try{await db.load()}catch(err){app.innerHTML=`<div class="panel">Could not load: ${esc(err.message||err)}</div>`;return}if(!onPage())return}
  await freezeOldCats();if(!onPage())return;
  invalidate();app.innerHTML=view();
}
window.Fabric={route,reload:async()=>{ST.loaded=false}};
})();
