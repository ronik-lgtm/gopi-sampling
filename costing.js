/* Gopi Knitts – Fabric Costing module (lives inside Sampling Desk)
   Production : speed x 1440 / 100 / CPC x eff x days x panna / chadti
   Yarn split : tension x tar x denier per bar  ->  weight share
   Selling    : RMC + conversion per kg  (conversion = monthly target / production)
   Quote      : selling / (1 - discount)  so the full net is recovered after the discount
   Admin-only. Tables: costing_yarns, costing_yarn_rates, costing_sheets (run costing.sql once). */
(function(){
'use strict';

/* ================= ENGINE (pure maths, no UI) ================= */
const DEF={speed:2000,eff:85,days:26,machine:216,gauge:28,layout:'auto',target_mode:'month',discount:0};
const MACHINES=[216,294,324];
const BARS=['L1','L2','L3','L4'];
const N=v=>v===''||v==null||isNaN(Number(v))?null:Number(v);

function denierOf(name){
  const m=String(name||'').match(/^\s*(\d+(?:\.\d+)?)\s*(?:d\b|den|\/|\s|$)/i);
  return m?Number(m[1]):null;
}
// Threading as written on Gopi cards. Counts guides IN (threaded) and OUT (empty) in one repeat.
//  "6 in 1 out"                -> 6 in / 7          "Plain" / "Full"  -> all in
//  "(1 in 1 out x15) 30 out"   -> (1+1)x15 then 30 out = 15 in / 60   (x15 repeats everything before it in the bracket)
//  "2 in 2 out, 1 in 3 out"    -> 3 in / 8
function threadParse(t){
  let s=String(t||'').toLowerCase().replace(/[×*]/g,'x').replace(/\[|\{/g,'(').replace(/\]|\}/g,')').trim();
  if(!s)return null;
  if(/^(plain|plane|full|all\s*in)/.test(s))return {in:1,out:0};
  const tk=s.match(/\(|\)|x\s*\d+|\d+(?:\.\d+)?\s*(?:in|out)|\d+/g);if(!tk)return null;
  let i=0;
  const group=()=>{let a={in:0,out:0};
    while(i<tk.length){const w=tk[i];
      if(w==='('){i++;const g=group();if(tk[i]===')')i++;a.in+=g.in;a.out+=g.out}
      else if(w===')')break;
      else if(/^x/.test(w)){const k=+w.slice(1).trim();a={in:a.in*k,out:a.out*k};i++}
      else{const m=w.match(/^(\d+(?:\.\d+)?)\s*(in|out)$/);if(m)a[m[2]]+=+m[1];i++}}
    return a};
  const r=group();
  return r.in+r.out>0?r:null;
}
function threadFrac(t){const r=threadParse(t);return r&&r.in+r.out?r.in/(r.in+r.out):null}
const threadSay=t=>{const r=threadParse(t);return !r?'':r.out===0?'all guides in':`${r.in} in of every ${r.in+r.out} guides`};
function customWidths(s){return String(s||'').split(/[+,\s]+/).map(Number).filter(x=>x>0)}

function calc(raw){
  const i={...DEF,...raw};
  const speed=N(i.speed)??DEF.speed, eff=N(i.eff)??DEF.eff, days=N(i.days)??DEF.days;
  const machine=N(i.machine)??DEF.machine, gauge=N(i.gauge)??DEF.gauge;
  const cpc=N(i.cpc), gsm=N(i.gsm), onmc=N(i.onmc), roll=N(i.roll);
  const out={missing:[],checks:[],bars:[]};
  // chadti
  const chadtiCalc=roll&&gsm?39370/roll/gsm:null;
  out.chadtiCalc=chadtiCalc;
  out.chadtiGiven=N(i.chadti);
  out.chadti=out.chadtiGiven??chadtiCalc;
  if(!out.chadti)out.missing.push('Chadti (or roll width + GSM)');
  if(!cpc)out.missing.push('CPC');
  // panna
  if(i.layout==='custom'){
    const ws=customWidths(i.custom);
    if(!ws.length)out.missing.push('Custom panna widths (e.g. 130+70)');
    const ref=onmc||ws[0];
    out.pannaEq=ws.length&&ref?ws.reduce((a,b)=>a+b,0)/ref:null;
    out.pannaLabel=ws.join('" + ')+'"';
    out.usedWidth=ws.reduce((a,b)=>a+b,0);
  }else if(i.layout==='fixed'){
    out.pannaEq=N(i.panna);
    if(!out.pannaEq)out.missing.push('Number of panna');
    out.pannaLabel=out.pannaEq?`${out.pannaEq} panna (fixed)`:'';
    out.usedWidth=onmc&&out.pannaEq?onmc*out.pannaEq:null;
  }else{
    if(!onmc)out.missing.push('On-machine width');
    out.pannaEq=onmc?Math.floor(machine/onmc+1e-9):null;
    out.pannaLabel=onmc?`${machine}" ÷ ${onmc}" = ${out.pannaEq} panna`:'';
    out.usedWidth=onmc?onmc*out.pannaEq:null;
    if(onmc&&out.pannaEq<1)out.checks.push({lv:'warn',t:`${onmc}" does not fit on a ${machine}" machine.`});
  }
  out.metres=cpc?speed*1440/100/cpc*(eff/100)*days:null; // per panna per month
  out.production=out.metres&&out.pannaEq&&out.chadti?out.metres*out.pannaEq/out.chadti:null;
  // bars
  (i.bars||[]).forEach(b=>{
    const den=N(b.denier)??denierOf(b.yarn), tar=N(b.tar), ten=N(b.tension), rate=N(b.rate);
    const any=b.yarn||tar||ten;
    if(!any)return;
    const row={bar:b.bar,yarn:b.yarn||'',den,tar,ten,rate,threading:b.threading||'',frac:threadFrac(b.threading)};
    if(!den)out.missing.push(`${b.bar} denier`);
    if(!tar)out.missing.push(`${b.bar} tar`);
    if(!ten)out.missing.push(`${b.bar} tension`);
    if(rate==null)out.missing.push(`${b.bar} yarn rate`);
    row.factor=den&&tar&&ten?den*tar*ten:0;
    out.bars.push(row);
  });
  if(!out.bars.length)out.missing.push('At least one bar');
  const tot=out.bars.reduce((a,b)=>a+b.factor,0);
  out.bars.forEach(b=>{b.share=tot?b.factor/tot:0;b.cost=b.rate!=null?b.share*b.rate:null});
  out.rmc=tot&&out.bars.every(b=>b.cost!=null)?out.bars.reduce((a,b)=>a+b.cost,0):null;
  // conversion & price
  const tv=N(i.target);
  if(tv==null)out.missing.push('Target conversion');
  if(i.target_mode==='kg'){out.conv=tv;out.monthly=tv!=null&&out.production?tv*out.production:null}
  else{out.conv=tv!=null&&out.production?tv/out.production:null;out.monthly=tv}
  out.selling=out.rmc!=null&&out.conv!=null?out.rmc+out.conv:null;
  out.discount=N(i.discount)||0;
  out.quote=out.selling!=null?out.selling/(1-out.discount/100):null;
  checks(i,out,{onmc,roll,gsm,cpc,gauge,machine});
  out.ok=!out.missing.length&&out.selling!=null;
  return out;
}

function checks(i,o,{onmc,roll,gsm,cpc,gauge,machine}){
  const C=o.checks;
  // chadti vs GSM x roll width
  if(o.chadtiGiven&&o.chadtiCalc){
    const d=o.chadtiGiven/o.chadtiCalc-1;
    if(Math.abs(d)>0.03)C.push({lv:'warn',t:`Chadti ${o.chadtiGiven} differs ${(d*100).toFixed(1)}% from 39370 ÷ ${roll}" ÷ ${gsm} GSM = ${o.chadtiCalc.toFixed(2)}. Check roll width or GSM.`});
    else C.push({lv:'ok',t:`Chadti ${o.chadtiGiven} matches roll width × GSM (${o.chadtiCalc.toFixed(2)}).`});
  }
  // threading vs tar: implied section beams per panna should agree across bars
  let sections=null;
  if(onmc&&gauge){
    const needles=onmc*gauge;
    const imp=o.bars.filter(b=>b.frac&&b.tar).map(b=>({b,s:needles*b.frac/b.tar}));
    if(imp.length){
      const sorted=imp.map(x=>x.s).sort((a,b)=>a-b);
      const med=sorted[Math.floor((sorted.length-1)/2)];
      const ref=Math.abs(med-Math.round(med))<0.08?Math.round(med):Math.round(med*10)/10;
      sections=ref||null;
      const bad=imp.filter(x=>ref&&Math.abs(x.s/ref-1)>0.1);
      bad.forEach(x=>{const exp=Math.round(needles*x.b.frac/ref);
        C.push({lv:'warn',t:`${x.b.bar}: threading "${x.b.threading}" (read as ${threadSay(x.b.threading)}) implies ~${exp} tar at ${ref} section beams, but card says ${x.b.tar}. One of them is wrong.`})});
      if(!bad.length&&imp.length>1)C.push({lv:'ok',t:`Threading and tar agree: ${ref} section beams per panna at E${gauge}.`});
    }
  }
  // GSM implied by runner lengths (tension = mm per 480-course rack)
  if(sections&&onmc&&roll&&gsm&&cpc&&o.bars.length&&o.bars.every(b=>b.factor)){
    const wm=onmc*0.0254;
    const g=o.bars.reduce((a,b)=>a+(b.tar*sections/wm)*(b.ten/480000)*(cpc*100)*(b.den/9000),0);
    const est=g*onmc/roll, r=gsm/est;
    o.gsmEst=est;
    if(r<0.95||r>1.15)C.push({lv:'warn',t:`Runner lengths give ~${Math.round(g)} g/m² on machine, ≈${Math.round(est)} GSM at ${roll}" roll width (before length relaxation). Card says ${gsm}. Check tar, tension or threading.`});
    else C.push({lv:'ok',t:`GSM checks out: ~${Math.round(est)} g/m² at roll width, ${gsm} after relaxation.`});
  }
  // bars that carry almost nothing / missing threading
  o.bars.filter(b=>b.share>0&&b.share<0.03).forEach(b=>C.push({lv:'info',t:`${b.bar} is only ${(b.share*100).toFixed(1)}% of weight; its yarn rate barely moves RMC.`}));
  // width utilisation
  if(i.layout!=='custom'&&onmc&&o.usedWidth){
    if(o.usedWidth>machine+0.01)C.push({lv:'warn',t:`${o.pannaEq} × ${onmc}" = ${o.usedWidth}" is wider than the ${machine}" machine.`});
    const idle=machine-o.usedWidth;
    if(idle/machine>0.15&&o.rmc!=null&&i.target_mode!=='kg'&&N(i.target)){
      const alts=MACHINES.filter(w=>w!==machine).map(w=>{const p=Math.floor(w/onmc+1e-9);const prod=o.metres*p/o.chadti;return {w,p,s:o.rmc+N(i.target)/prod}}).filter(a=>a.p>o.pannaEq);
      C.push({lv:'info',t:`${Math.round(idle)}" of the ${machine}" machine is idle (${Math.round(idle/machine*100)}%).`+(alts.length?' '+alts.map(a=>`On ${a.w}": ${a.p} panna, selling ₹${a.s.toFixed(2)}.`).join(' '):'')});
    }else if(idle>=0&&idle<1&&i.layout==='auto')C.push({lv:'info',t:`${o.pannaEq} × ${onmc}" uses the full ${machine}" with no clearance. Confirm it actually runs ${o.pannaEq} across.`});
  }
}

/* ================= DATA ================= */
const CT={y:'costing_yarns',r:'costing_yarn_rates',c:'costing_sheets',f:'costing_folders'};
const CS={yarns:[],rates:[],sheets:[],folders:[],noFolders:false,curFolder:null,newFolder:null,missing:false,loaded:false,q:'',tab:'sheets',prefill:null};
const LSK='gk-costing-demo-v1';
const G=()=>window.GK;
const uid=()=>crypto.randomUUID?crypto.randomUUID():'id'+Date.now()+Math.random().toString(16).slice(2);

function demoSeed(){
  const y=(name,rate)=>({id:uid(),name,denier:denierOf(name),_rate:rate});
  const Y=[y('80/72 Roto FD',165),y('50/24 SD Polyester',142),y('150/144 Roto FD',155),y('150/144 Roto SD',129),y('75/72 SD Polyester',137),y('75/72 Roto',152),y('80D T800',230),y('150/48 Roto SD',130)];
  const d=new Date().toISOString().slice(0,10);
  const rates=Y.map(x=>({id:uid(),yarn_id:x.id,rate:x._rate,effective_on:d,created_at:new Date().toISOString()}));
  Y.forEach(x=>delete x._rate);
  const mk=(design_no,name,inputs)=>{const r=calc(inputs);return {id:uid(),design_no,name,customer:'',costed_on:d,inputs,result:slim(r),notes:'',created_at:new Date().toISOString()}};
  const S=[
    mk('2907','Jacquard 70m repeat',{cpc:20,gsm:148,onmc:70,roll:68,chadti:'',target:650000,bars:[
      {bar:'L1',yarn:'80/72 Roto FD',tar:420,tension:2400,threading:'6 in 1 out',rate:165},
      {bar:'L2',yarn:'50/24 SD Polyester',tar:420,tension:1150,threading:'6 in 1 out',rate:141},
      {bar:'L3',yarn:'150/144 Roto FD',tar:43,tension:3400,threading:'3 in 31 out',rate:155}]}),
    mk('3131','T800 stretch',{cpc:15,gsm:120,onmc:105,roll:97,chadti:3.38,layout:'fixed',panna:2,target:1000000,bars:[
      {bar:'L1',yarn:'80D T800',tar:588,tension:1600,threading:'Plain',rate:230},
      {bar:'L2',yarn:'80/72 Roto FD',tar:588,tension:2080,threading:'Plain',rate:165},
      {bar:'L3',yarn:'75/72 Roto',tar:22,tension:1600,threading:'',rate:152}]})
  ];
  const F=[{id:uid(),name:'Sportswear',created_at:new Date().toISOString()},{id:uid(),name:'Export quotes',created_at:new Date().toISOString()}];
  S[0].folder_ids=[F[0].id];S[1].folder_ids=[F[0].id,F[1].id];
  return {yarns:Y,rates,sheets:S,folders:F};
}
function lsLoad(){try{const j=JSON.parse(localStorage.getItem(LSK));if(j&&j.yarns)return {folders:[],...j}}catch(e){}return demoSeed()}
function lsSave(){try{localStorage.setItem(LSK,JSON.stringify({yarns:CS.yarns,rates:CS.rates,sheets:CS.sheets,folders:CS.folders}))}catch(e){}}
const slim=r=>({production:r.production,pannaEq:r.pannaEq,chadti:r.chadti,rmc:r.rmc,conv:r.conv,selling:r.selling,quote:r.quote,discount:r.discount,monthly:r.monthly,shares:r.bars.map(b=>({bar:b.bar,yarn:b.yarn,share:b.share,rate:b.rate,cost:b.cost}))});

const db={
  async load(){
    if(G().DEMO){Object.assign(CS,lsLoad());CS.loaded=true;return}
    const sb=G().sb;
    const [y,r,c]=await Promise.all([sb.from(CT.y).select('*').order('name'),sb.from(CT.r).select('*').order('effective_on',{ascending:false}),sb.from(CT.c).select('*').order('costed_on',{ascending:false}).order('created_at',{ascending:false})]);
    if(y.error||r.error||c.error){CS.missing=true;CS.loaded=true;return}
    CS.missing=false;CS.yarns=y.data;CS.rates=r.data;CS.sheets=c.data;
    // folders are optional: if costing_folders.sql has not been run, everything else keeps working
    const f=await sb.from(CT.f).select('*').order('name');
    CS.noFolders=!!f.error||(c.data.length>0&&!('folder_ids' in c.data[0]));
    CS.folders=f.error?[]:f.data;CS.loaded=true;
  },
  async save(k,row){
    const L={y:CS.yarns,r:CS.rates,c:CS.sheets,f:CS.folders}[k];
    if(G().DEMO){
      if(!row.id){row={...row,id:uid(),created_at:new Date().toISOString()};L.unshift(row)}
      else{const i=L.findIndex(x=>x.id===row.id);L[i]={...L[i],...row};row=L[i]}
      lsSave();return row;
    }
    const sb=G().sb;let res;
    if(row.id){const {id,...rest}=row;res=await sb.from(CT[k]).update(rest).eq('id',id).select().single()}
    else res=await sb.from(CT[k]).insert(row).select().single();
    if(res.error)throw new Error(res.error.code==='23505'?'That name already exists':res.error.message);
    const i=L.findIndex(x=>x.id===res.data.id);if(i>=0)L[i]=res.data;else L.unshift(res.data);
    return res.data;
  },
  async remove(k,id){
    if(!G().DEMO){const {error}=await G().sb.from(CT[k]).delete().eq('id',id);if(error)throw error}
    const L={y:CS.yarns,r:CS.rates,c:CS.sheets,f:CS.folders}[k],i=L.findIndex(x=>x.id===id);if(i>=0)L.splice(i,1);
    if(k==='y')CS.rates=CS.rates.filter(r=>r.yarn_id!==id);
    if(G().DEMO)lsSave();
  }
};
const yarnById=id=>CS.yarns.find(y=>y.id===id);
const yarnByName=n=>{const s=String(n||'').trim().toLowerCase();return s?CS.yarns.find(y=>y.name.toLowerCase()===s):null};
const ratesOf=id=>CS.rates.filter(r=>r.yarn_id===id).sort((a,b)=>(b.effective_on||'').localeCompare(a.effective_on||'')||(b.created_at||'').localeCompare(a.created_at||''));
const curRate=id=>ratesOf(id)[0]||null;
const rateNow=name=>{const y=yarnByName(name);const r=y&&curRate(y.id);return r?Number(r.rate):null};
const folderById=id=>CS.folders.find(f=>f.id===id);
const foldersOf=s=>(s.folder_ids||[]).map(folderById).filter(Boolean).sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
const sheetsIn=fid=>CS.sheets.filter(s=>(s.folder_ids||[]).includes(fid));
const keyNo=v=>String(v??'').trim().toLowerCase();
const otherFor=(no,except)=>CS.sheets.find(x=>x.id!==except&&keyNo(x.design_no)===keyNo(no));
const dupGroups=()=>{const m=new Map();CS.sheets.forEach(s=>{const k=keyNo(s.design_no);m.set(k,[...(m.get(k)||[]),s])});return [...m.values()].filter(g=>g.length>1)};
const sortedFolders=()=>CS.folders.slice().sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
async function setFolders(s,ids){
  ids=[...new Set(ids)];const old=(s.folder_ids||[]).filter(folderById);
  if(old.length===ids.length&&old.every(x=>ids.includes(x)))return;
  await db.save('c',{id:s.id,folder_ids:ids});
}
function staleBars(s){return (s.inputs.bars||[]).filter(b=>{const r=rateNow(b.yarn);return r!=null&&N(b.rate)!=null&&Math.abs(r-N(b.rate))>0.001})}

/* ================= FORMAT ================= */
const esc=v=>G().esc(v);
const rs0=n=>n==null||!isFinite(n)?'—':'₹'+Math.round(Number(n)).toLocaleString('en-IN');
const rs=n=>n==null||!isFinite(n)?'—':'₹'+Number(n).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
const kgs=n=>n==null||!isFinite(n)?'—':Math.round(n).toLocaleString('en-IN')+' kg';
const lakh=n=>n==null||!isFinite(n)?'—':'₹'+(n/1e5).toLocaleString('en-IN',{maximumFractionDigits:2})+' L';
const pct=n=>n==null?'—':(n*100).toFixed(1)+'%';
const fv=v=>v==null?'':String(v);

/* ================= STYLES ================= */
const css=`
.cgrid{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(320px,1fr);gap:16px;align-items:start;margin-top:12px}
.cgrid .panel{margin-top:0}
.cgrid>div{display:grid;gap:16px}
.cres{position:sticky;top:120px}
.cbars{width:100%;border-collapse:collapse}
.cbars th{font-size:11px;color:var(--mut);font-weight:500;text-transform:uppercase;letter-spacing:.05em;text-align:left;padding:4px 4px 6px}
.cbars td{padding:3px 4px;vertical-align:middle}
.cbars td:first-child{font-weight:600;color:var(--char);width:30px}
.cbars input{padding:7px 8px}
.cbars select{width:100%;min-width:150px;padding:7px 6px;font:inherit;font-size:14px;border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--ink)}
.ycell input{margin-top:4px}
.cbars .w-y{width:28%}.cbars .w-n{width:12.5%}.cbars .w-t{width:16%}
.big-price{font-size:30px;font-weight:700;letter-spacing:-.02em;color:var(--brand);font-variant-numeric:tabular-nums}
.rline{display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-top:1px solid #F0F0F1;font-variant-numeric:tabular-nums}
.rline:first-child{border-top:0}
.rline span{color:var(--mut)}.rline b{font-weight:600}
.chk{display:flex;gap:8px;align-items:flex-start;font-size:13px;padding:7px 10px;border-radius:8px;margin-top:6px}
.chk.warn{background:var(--warnbg);color:#6B4200}.chk.info{background:#F1F5FB;color:#1F3F6B}.chk.ok{background:var(--okbg);color:var(--ok)}
.chk i{font-style:normal;font-weight:700;flex:none}
.cphoto img{width:100%;max-height:420px;object-fit:contain;border-radius:8px;border:1px solid var(--line);background:#fff;cursor:zoom-in}
.seg{display:inline-flex;background:#EFEFF1;border-radius:10px;padding:3px;gap:2px;flex-wrap:wrap}
.seg label{margin:0;font-size:13px;padding:6px 12px;border-radius:8px;color:var(--mut);cursor:pointer;font-weight:500}
.seg input{display:none}
.seg label:has(input:checked){background:#fff;color:var(--ink);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.06)}
.miss{font-size:13px;color:var(--mut);padding:8px 10px;background:#FAFAFA;border-radius:8px}
.stale{--c:var(--warn)}
.cfolds{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px;margin-top:10px}
.cfold{display:flex;align-items:center;gap:11px;background:#fff;border:1px solid var(--line);border-radius:var(--r);padding:13px 14px;text-decoration:none;color:var(--ink);transition:border-color .15s,transform .15s;font:inherit;text-align:left;cursor:pointer;min-height:62px}
.cfold:hover{border-color:var(--brand);transform:translateY(-1px)}
.cfold svg{flex:none;color:var(--brand)}
.cfold>div{min-width:0}
.cfold b{display:block;font-weight:600;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfold.add{border-style:dashed;color:var(--mut);justify-content:center;background:transparent}
.cfold.add:hover{color:var(--brand)}
.fpills{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.fpills .pill{--c:var(--char)}
.cpick{max-height:52vh;overflow:auto;border:1px solid var(--line);border-radius:8px;margin-top:8px}
.cpick label{display:flex;gap:10px;align-items:center;padding:11px 12px;border-top:1px solid #F0F0F1;margin:0;cursor:pointer;font-weight:400;font-size:14px;color:var(--ink)}
.cpick label:first-child{border-top:0}
.cpick label[hidden]{display:none}
.cpick input{width:18px;height:18px;flex:none;accent-color:var(--brand)}
.cpick .sm{margin-left:auto;text-align:right}
@media(max-width:600px){.cfolds{grid-template-columns:1fr 1fr}.cfold{padding:11px}}
@media(max-width:900px){.cgrid{grid-template-columns:1fr}.cres{position:static}}
@media(max-width:600px){.cbars .w-t{display:none}.cbars td.thr{display:none}}`;
function injectCss(){if(document.getElementById('cost-css'))return;const s=document.createElement('style');s.id='cost-css';s.textContent=css;document.head.appendChild(s)}

/* ================= VIEWS ================= */
function header(tab){
  return `<div class="row"><h1>Costing</h1><span class="sp"></span><a class="btn pri" href="#cost-new">+ New costing</a></div>
  <div class="chips" style="margin-top:14px"><a class="chip ${tab==='sheets'?'on':''}" href="#costing" style="text-decoration:none">Costings · ${CS.sheets.length}</a><a class="chip ${tab==='rates'?'on':''}" href="#costing-rates" style="text-decoration:none">Yarn rates · ${CS.yarns.length}</a></div>`;
}
function setupPanel(){return `<div class="panel" style="background:var(--warnbg);border-color:#F3D9A8">The costing tables are not set up yet. Run <b>costing.sql</b> once in the Supabase SQL Editor, then refresh this page.</div>`}

const FOLD=`<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path opacity=".85" d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/></svg>`;
function foldersPanel(){
  if(CS.noFolders)return `<div class="panel sm" style="background:var(--warnbg);border-color:#F3D9A8">Folders are not set up yet. Run <b>costing_folders.sql</b> once in the Supabase SQL Editor, then refresh this page.</div>`;
  const fs=sortedFolders();
  return `<div class="row" style="margin-top:20px"><h2>Folders</h2></div>
  <div class="cfolds">${fs.map(f=>{const n=sheetsIn(f.id).length;return `<a class="cfold" href="#cost-f-${f.id}">${FOLD}<div><b>${esc(f.name)}</b><span class="sm mut">${n} costing${n===1?'':'s'}</span></div></a>`}).join('')}
  <button type="button" class="cfold add" data-cx="fnew">+ New folder</button></div>
  ${fs.length?'':'<p class="sm mut" style="margin:8px 0 0">Group costings your way: by customer, season or quality. One costing can sit in several folders.</p>'}`;
}
function vList(){
  if(CS.missing)return `<div class="row"><h1>Costing</h1></div>${setupPanel()}`;
  const dg=dupGroups();
  const dupBox=dg.length?`<div class="panel" style="background:var(--warnbg);border-color:#F3D9A8;margin-top:14px"><b>One costing per design.</b> ${dg.length===1?'This design has':'These designs have'} more than one costing. Tap to choose which to keep:
   <div class="row" style="gap:8px;margin-top:10px">${dg.map(g=>`<button class="btn" data-cx="dupfix" data-id="${esc(g[0].design_no)}">${esc(g[0].design_no)} · ${g.length} costings</button>`).join('')}</div></div>`:'';
  return header('sheets')+dupBox+foldersPanel()+`<div class="row" style="margin-top:22px"><h2>All costings</h2></div><div style="margin-top:10px"><input id="cq" type="search" placeholder="Search design no., quality, customer…" value="${esc(CS.q)}" aria-label="Search costings"></div><div id="clst">${listBody()}</div>`;
}
function vFolder(id){
  const f=folderById(id);if(!f)return '<p>Folder not found. <a href="#costing">Back</a></p>';
  const n=sheetsIn(id).length;
  return `<a href="#costing" class="sm mut">‹ Costing</a>
  <div class="row" style="margin-top:6px"><span style="color:var(--brand);display:flex">${FOLD}</span><h1>${esc(f.name)}</h1><span class="mut">${n} costing${n===1?'':'s'}</span></div>
  <div class="row" style="margin-top:14px"><button class="btn pri" data-cx="fadd" data-id="${f.id}">Add or remove costings</button><button class="btn" data-cx="fnewc" data-id="${f.id}">+ New costing here</button>${n?`<button class="btn" data-cx="frate" data-id="${f.id}">Rate list PDF</button>`:''}<button class="btn ghost" data-cx="fren" data-id="${f.id}">Rename</button><button class="btn ghost danger" data-cx="fdel" data-id="${f.id}">Delete folder</button></div>
  ${n?`<div style="margin-top:14px"><input id="cq" type="search" placeholder="Search in this folder…" value="${esc(CS.q)}" aria-label="Search costings"></div>`:''}<div id="clst">${listBody()}</div>`;
}
function listBody(){
  const q=CS.q.trim().toLowerCase(),fid=CS.curFolder;
  const base=fid?sheetsIn(fid):CS.sheets;
  const rows=base.filter(s=>!q||[s.design_no,s.name,s.customer,s.notes,...foldersOf(s).map(f=>f.name)].some(v=>String(v??'').toLowerCase().includes(q)));
  if(!rows.length)return `<div class="list"><div class="empty">${base.length?'No costings match.':fid?'This folder is empty. Tap <b>Add or remove costings</b> to put costings in it.':'No costings yet. Tap + New costing and enter a recipe card.'}</div></div>`;
  return `<div class="scroll" style="margin-top:12px;background:#fff"><table class="t"><thead><tr><th>Design</th><th>Quality / customer</th><th>Date</th><th class="n">Production</th><th class="n">RMC</th><th class="n">Conv/kg</th><th class="n">Selling</th><th class="n">Quote</th></tr></thead><tbody>
  ${rows.map(s=>{const r=s.result||{},st=staleBars(s).length;return `<tr style="cursor:pointer" data-cgo="${s.id}"><td><span class="dno">${esc(s.design_no)}</span></td><td>${esc(s.name||'')}${s.customer?`<div class="sm mut">${esc(s.customer)}</div>`:''}${st?'<div><span class="pill stale">Not at today&#39;s yarn rates</span></div>':''}${!fid&&foldersOf(s).length?`<div class="fpills">${foldersOf(s).map(f=>`<span class="pill">${esc(f.name)}</span>`).join('')}</div>`:''}</td><td class="sm">${G().fd(s.costed_on)}</td><td class="n">${kgs(r.production)}</td><td class="n">${rs0(r.rmc)}</td><td class="n">${rs(r.conv)}</td><td class="n"><b>${rs0(r.selling)}</b></td><td class="n">${r.discount?`${rs(r.quote)}<div class="sm mut">less ${r.discount}%</div>`:'—'}</td></tr>`}).join('')}
  </tbody></table></div>`;
}

function vRates(){
  if(CS.missing)return `<div class="row"><h1>Costing</h1></div>${setupPanel()}`;
  const ys=CS.yarns.slice().sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
  return header('rates')+`<div class="row" style="margin-top:14px"><p class="mut sm" style="margin:0">Rates are ₹/kg ex-GST. Updating a rate keeps the old one in history. Saving a new rate re-prices every costing that uses that yarn automatically.</p><span class="sp"></span><button class="btn" data-cx="addyarn">+ Add yarn</button></div>
  ${ys.length?`<div class="scroll" style="margin-top:12px;background:#fff"><table class="t"><thead><tr><th>Yarn</th><th class="n">Denier</th><th class="n">Current rate</th><th>Since</th><th class="n">Previous</th><th></th></tr></thead><tbody>
  ${ys.map(y=>{const rs_=ratesOf(y.id),c=rs_[0],p=rs_[1];const d=c&&p?Number(c.rate)-Number(p.rate):null;
    return `<tr><td><b>${esc(y.name)}</b></td><td class="n">${fv(y.denier)}</td><td class="n"><b>${c?rs(c.rate):'—'}</b></td><td class="sm">${c?G().fd(c.effective_on):'—'}</td><td class="n sm">${p?`${rs(p.rate)} <span style="color:${d>0?'var(--bad)':'var(--ok)'}">${d>0?'+':''}${d.toFixed(2)}</span>`:'—'}</td>
    <td style="white-space:nowrap;text-align:right"><button class="btn" data-cx="rate" data-id="${y.id}">Update rate</button> <button class="btn ghost" data-cx="hist" data-id="${y.id}">History</button> <button class="btn ghost" data-cx="edityarn" data-id="${y.id}">Edit</button></td></tr>`}).join('')}
  </tbody></table></div>`:'<div class="list"><div class="empty">No yarns yet. Add your yarn qualities with today\'s rates.</div></div>'}`;
}

function blankInputs(){return {design_no:'',name:'',customer:'',costed_on:G().today(),notes:'',inputs:{...DEF,cpc:'',gsm:'',onmc:'',roll:'',chadti:'',panna:'',custom:'',target:'',bars:BARS.map(b=>({bar:b,yarn:'',denier:'',tar:'',tension:'',threading:'',rate:''}))}}}
function padBars(bars){return BARS.map(b=>({bar:b,yarn:'',denier:'',tar:'',tension:'',threading:'',rate:'',...((bars||[]).find(x=>x.bar===b)||{})}))}

let FORM=null; // {id, sheet}
function vForm(mode,id){
  if(CS.missing)return `<div class="row"><h1>Costing</h1></div>${setupPanel()}`;
  let s;
  if(mode==='new')s=CS.prefill||blankInputs();
  else{
    const src=CS.sheets.find(x=>x.id===id);if(!src)return '<p>Costing not found. <a href="#costing">Back</a></p>';
    s=JSON.parse(JSON.stringify(src));
    if(mode!=='edit'){delete s.id;s.costed_on=G().today();}
    if(mode==='rep')s.inputs.bars.forEach(b=>{const r=rateNow(b.yarn);if(r!=null)b.rate=r});
  }
  CS.prefill=null;
  s.inputs={...DEF,...s.inputs,bars:padBars(s.inputs.bars)};
  FORM={id:(mode==='edit'||mode==='rep')?id:null,sheet:s};
  const I=s.inputs;
  const f=(name,lab,val,extra='',type='number')=>`<div><label for="cf-${name}">${lab}</label><input id="cf-${name}" name="${name}" type="${type}" ${type==='number'?'step="any" inputmode="decimal"':''} value="${esc(fv(val))}" ${extra}></div>`;
  const radio=(name,val,lab,cur)=>`<label><input type="radio" name="${name}" value="${val}" ${cur===val?'checked':''}>${lab}</label>`;
  const title=mode==='edit'?`Edit costing ${esc(s.design_no)}`:mode==='rep'?`Re-price ${esc(s.design_no)} at today's rates`:mode==='dup'?`Copy of ${esc(s.design_no)}`:'New costing';
  const back=FORM.id?'#cost-'+FORM.id:(mode==='new'&&CS.newFolder&&folderById(CS.newFolder))?'#cost-f-'+CS.newFolder:'#costing';
  const nf=mode==='new'&&CS.newFolder&&folderById(CS.newFolder);
  return `<a href="${back}" class="sm mut">‹ ${FORM.id?'Back to costing':nf?esc(nf.name):'Costing'}</a>
  <div class="row" style="margin-top:6px"><h1>${title}</h1></div>
  <form id="cform" class="cgrid" autocomplete="off" novalidate>
   <div>
    <div class="panel"><h2>Card</h2><div class="grid">
      ${f('design_no','Design no.',s.design_no,'list="dl-cdes" required','text')}
      ${f('costed_on','Date',s.costed_on,'','date')}
    </div><input type="hidden" name="name" value="${esc(s.name||'')}"><input type="hidden" name="customer" value="${esc(s.customer||'')}"><div id="cread" style="margin-top:12px"></div><div id="cphoto" class="cphoto"></div></div>

    <div class="panel"><h2>Construction</h2><div class="grid">
      ${f('cpc','CPC (courses)',I.cpc)}
      ${f('gsm','GSM',I.gsm)}
      ${f('onmc','On-machine width (")',I.onmc)}
      ${f('roll','Roll width (")',I.roll)}
      ${f('chadti','Chadti / quality (mtr per kg)',I.chadti,'placeholder="blank = calculate"')}
      ${f('gauge','Gauge (E)',I.gauge)}
    </div></div>

    <div class="panel"><h2>Bars</h2><p class="sm mut" style="margin:4px 0 8px">Tar = ends per section beam. Tension = runner length (mm / 480 courses). Leave unused bars blank.</p>
     <table class="cbars"><thead><tr><th></th><th class="w-y">Yarn</th><th class="w-n">Denier</th><th class="w-n">Tar</th><th class="w-n">Tension</th><th class="w-t">Threading</th><th class="w-n">Rate ₹</th></tr></thead><tbody>
     ${I.bars.map((b,k)=>`<tr><td>${b.bar}</td>
      <td class="ycell">${yarnCell(k,b)}</td>
      <td><input name="denier_${k}" type="number" step="any" inputmode="decimal" value="${esc(fv(b.denier))}" placeholder="auto" aria-label="${b.bar} denier"></td>
      <td><input name="tar_${k}" type="number" step="any" inputmode="decimal" value="${esc(fv(b.tar))}" aria-label="${b.bar} tar"></td>
      <td><input name="tension_${k}" type="number" step="any" inputmode="decimal" value="${esc(fv(b.tension))}" aria-label="${b.bar} tension"></td>
      <td class="thr"><input name="threading_${k}" list="dl-cthr" value="${esc(b.threading)}" aria-label="${b.bar} threading"></td>
      <td><input name="rate_${k}" type="number" step="any" inputmode="decimal" value="${esc(fv(b.rate))}" data-auto="${b.rate===''?1:0}" aria-label="${b.bar} rate"></td></tr>`).join('')}
     </tbody></table></div>

    <div class="panel"><h2>Machine</h2><div class="grid">
      ${f('speed','Speed (RPM)',I.speed)}
      ${f('eff','Efficiency %',I.eff)}
      ${f('days','Working days / month',I.days)}
      <div><label for="cf-machine">Machine width (")</label><input id="cf-machine" name="machine" type="number" step="any" list="dl-cmach" value="${esc(fv(I.machine))}"></div>
    </div>
    <label style="margin-top:14px">Panna</label>
    <div class="seg">${radio('layout','auto','Auto from width',I.layout)}${radio('layout','fixed','Fixed number',I.layout)}${radio('layout','custom','Mixed widths',I.layout)}</div>
    <div class="grid" style="margin-top:10px">
      <div data-show="fixed">${f('panna','Number of panna',I.panna)}</div>
      <div data-show="custom">${f('custom','Panna widths on machine (")',I.custom,'placeholder="e.g. 130+70"','text')}</div>
    </div></div>

    <div class="panel"><h2>Pricing</h2>
     <div class="seg">${radio('target_mode','month','Monthly conversion ₹',I.target_mode)}${radio('target_mode','kg','Conversion ₹ per kg',I.target_mode)}</div>
     <div class="grid" style="margin-top:10px">
      ${f('target',I.target_mode==='kg'?'Conversion ₹/kg':'Target conversion ₹ / month',I.target,'placeholder="e.g. 750000"')}
      <div><label for="cf-discount">Discount %</label><select id="cf-discount" name="discount">${[0,2,3,4,5].map(d=>`<option value="${d}" ${Number(I.discount)===d?'selected':''}>${d?'Less '+d+'%':'None'}</option>`).join('')}</select></div>
     </div>
     <div style="margin-top:12px"><label for="cf-notes">Notes</label><textarea id="cf-notes" name="notes">${esc(s.notes||'')}</textarea></div>
    </div>
   </div>
   <div><div class="panel cres"><div id="cres"></div><div class="row" style="margin-top:16px"><button type="button" class="btn pri" data-cx="save" id="csave">Save costing</button><a class="btn ghost" href="${back}">Cancel</a></div></div></div>
  </form>
  <datalist id="dl-cyarn">${CS.yarns.map(y=>`<option value="${esc(y.name)}">`).join('')}</datalist>
  <datalist id="dl-cthr">${['Plain','1 in 1 out','1 in 2 out','2 in 1 out','6 in 1 out','10 in 10 out'].map(v=>`<option value="${v}">`).join('')}</datalist>
  <datalist id="dl-cmach">${MACHINES.map(v=>`<option value="${v}">`).join('')}</datalist>
  <datalist id="dl-cdes">${G().S.designs.slice().sort((a,b)=>String(b.design_no).localeCompare(String(a.design_no),undefined,{numeric:true})).map(d=>`<option value="${esc(d.design_no)}">`).join('')}</datalist>`;
}

function readForm(){
  const f=document.getElementById('cform');if(!f)return null;
  const v=n=>f.elements[n]?f.elements[n].value:'';
  const rad=n=>{const x=f.querySelector(`input[name=${n}]:checked`);return x?x.value:''};
  const s=FORM.sheet;
  s.design_no=v('design_no').trim();s.name=v('name').trim();s.customer=v('customer').trim();s.costed_on=v('costed_on')||G().today();s.notes=v('notes');
  const I=s.inputs;
  ['cpc','gsm','onmc','roll','chadti','gauge','speed','eff','days','machine','panna','target'].forEach(k=>I[k]=v(k)===''?'':Number(v(k)));
  I.custom=v('custom');I.layout=rad('layout')||'auto';I.target_mode=rad('target_mode')||'month';I.discount=Number(v('discount'))||0;
  I.bars=BARS.map((b,k)=>({bar:b,yarn:v('yarn_'+k).trim(),denier:v('denier_'+k)===''?'':Number(v('denier_'+k)),tar:v('tar_'+k)===''?'':Number(v('tar_'+k)),tension:v('tension_'+k)===''?'':Number(v('tension_'+k)),threading:v('threading_'+k).trim(),rate:v('rate_'+k)===''?'':Number(v('rate_'+k))}));
  return s;
}

function chkHTML(c){const ic={warn:'!',info:'i',ok:'✓'}[c.lv];return `<div class="chk ${c.lv}"><i>${ic}</i><span>${esc(c.t)}</span></div>`}
function resHTML(r,I){
  const disc=r.discount;
  return `<h2>Result</h2>
  <div style="margin-top:10px"><div class="sm mut">Selling price (greige, ex-GST)</div><div class="big-price">${rs0(r.selling)}<small class="sm mut" style="font-weight:500"> /kg</small></div>
  ${disc?`<div class="sm">Quote <b>${rs(r.quote)}</b> less ${disc}% → nets ${rs0(r.selling)}</div>`:''}</div>
  <div style="margin-top:12px">
   <div class="rline"><span>Panna</span><b>${esc(r.pannaLabel||'—')}</b></div>
   <div class="rline"><span>Chadti used</span><b>${r.chadti?r.chadti.toFixed(3):'—'}${r.chadtiGiven?'':' <small class="mut">(calculated)</small>'}</b></div>
   <div class="rline"><span>Production / month</span><b>${kgs(r.production)}</b></div>
   <div class="rline"><span>RMC</span><b>${rs0(r.rmc)}</b></div>
   <div class="rline"><span>Conversion / kg</span><b>${rs(r.conv)}</b></div>
   <div class="rline"><span>Monthly conversion</span><b>${lakh(r.monthly)}</b></div>
  </div>
  ${r.bars.length?`<h3 style="margin-top:16px">Yarn split</h3><table class="t" style="margin-top:6px"><thead><tr><th>Bar</th><th>Yarn</th><th class="n">Share</th><th class="n">Rate</th><th class="n">₹/kg</th></tr></thead><tbody>
   ${r.bars.map(b=>`<tr><td>${b.bar}</td><td class="sm">${esc(b.yarn)}</td><td class="n">${pct(b.share)}</td><td class="n">${b.rate==null?'—':b.rate}</td><td class="n">${b.cost==null?'—':b.cost.toFixed(2)}</td></tr>`).join('')}
   </tbody></table>`:''}
  ${r.missing.length?`<div class="miss" style="margin-top:12px">Still needed: ${esc(r.missing.join(', '))}</div>`:''}
  ${r.checks.length?`<h3 style="margin-top:16px">Card checks</h3>${r.checks.map(chkHTML).join('')}`:''}
`;
}

function refreshForm(){
  const s=readForm();if(!s)return;
  const f=document.getElementById('cform');
  f.querySelectorAll('[data-show]').forEach(el=>el.hidden=el.dataset.show!==s.inputs.layout);
  const tl=f.querySelector('label[for=cf-target]');if(tl)tl.textContent=s.inputs.target_mode==='kg'?'Conversion ₹/kg':'Target conversion ₹ / month';
  const r=calc(s.inputs);FORM.res=r;
  document.getElementById('cres').innerHTML=resHTML(r,s.inputs);
  const sv=document.getElementById('csave');if(sv)sv.disabled=!r.ok;
  // recipe card photo from the design library
  const d=G().desByNo(s.design_no),ph=document.getElementById('cphoto');
  const key=d?d.id+(d.back_url||'')+(d.front_url||''):'';
  if(ph.dataset.k!==key){ph.dataset.k=key;
    ph.innerHTML=d&&(d.back_url||d.front_url)?`<div class="sm mut" style="margin:12px 0 6px">Recipe card from the design library (tap to zoom)</div><img src="${esc(d.back_url||d.front_url)}" alt="Card ${esc(d.design_no)}" data-zoom>`:(d?'<p class="sm mut" style="margin:10px 0 0">Design is in the library but has no card photo yet.</p>':'');
    const cr=document.getElementById('cread');
    if(cr)cr.innerHTML=!d?'':d.recipe?`<button type="button" class="btn pri" data-cx="cfill">Fill from saved recipe</button> <span class="sm mut">${d.recipe_checked?'Checked recipe':'AI-read, not checked yet'}</span>`:(d.back_url||d.front_url)?`<button type="button" class="btn pri" data-cx="cai">Read card with AI and fill</button> <span class="sm mut">about ₹2; also saves the recipe to the design</span>`:'';
    if(d&&!s.name&&d.name){f.elements.name.value=d.name;s.name=d.name}
    if(d&&!s.inputs.gsm&&d.gsm){f.elements.gsm.value=d.gsm}
  }
}
// yarn picker: record yarns, + add new to record, or one-time "other"
const NEWY='__new',OTHY='__other';
function yarnOpts(cur){
  const y=yarnByName(cur),sel=y?y.name:cur?OTHY:'';
  const ys=CS.yarns.slice().sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
  return `<option value="" ${sel===''?'selected':''}>— Pick yarn —</option>`+
    ys.map(x=>{const r=curRate(x.id);return `<option value="${esc(x.name)}" ${sel===x.name?'selected':''}>${esc(x.name)}${r?' · ₹'+fv(r.rate):''}</option>`}).join('')+
    `<option value="${NEWY}">+ Add new yarn to record…</option><option value="${OTHY}" ${sel===OTHY?'selected':''}>Other (one time)…</option>`;
}
function yarnCell(k,b){
  const other=!!b.yarn&&!yarnByName(b.yarn);
  return `<select name="ysel_${k}" aria-label="${b.bar} yarn">${yarnOpts(b.yarn)}</select><input name="yarn_${k}" value="${esc(b.yarn)}" placeholder="Type yarn (one time)" aria-label="${b.bar} yarn name" ${other?'':'hidden'}>`;
}
// keep the picker in step when yarn text is filled by code (AI recipe, saved costing)
// loose match for AI-read names: "80/72 Roto Ful dal" -> "80/72 Roto FD"
const ynorm=n=>String(n||'').toLowerCase().replace(/ful+\s*d[ua]l+|full\s*dull|\bfd\b/g,'fd').replace(/s[ae]mi\s*d[ua]l+|\bsd\b/g,'sd').replace(/brig?h?t|\bbr\b/g,'br').replace(/rot+o/g,'roto').replace(/polye?s?t?e?r?|poly/g,'').replace(/[^a-z0-9/]/g,'');
const yarnLoose=n=>{const y=yarnByName(n);if(y)return y;const t=ynorm(n);if(!t)return null;const m=CS.yarns.filter(x=>ynorm(x.name)===t);return m.length===1?m[0]:null};
function syncYarnSel(f,k){const sel=f.elements['ysel_'+k],inp=f.elements['yarn_'+k];if(!sel||!inp)return;
  const y=yarnLoose(inp.value);if(y)inp.value=y.name;sel.innerHTML=yarnOpts(inp.value);if(y)inp.value=y.name;inp.hidden=!(inp.value&&!y)}
function pickYarn(sel){
  const f=sel.form,k=sel.name.split('_')[1],inp=f.elements['yarn_'+k],den=f.elements['denier_'+k],rate=f.elements['rate_'+k],v=sel.value,prev=inp.value;
  if(v===NEWY){sel.innerHTML=yarnOpts(prev);return addYarnInline(f,k)}
  if(v===OTHY){if(yarnByName(prev))inp.value='';inp.hidden=false;rate.dataset.auto='1';inp.focus();onYarn(inp);return}
  inp.value=v;inp.hidden=true;den.value='';rate.dataset.auto='1';onYarn(inp);
}
function addYarnInline(f,k){
  const fld=G().fld;
  G().modal('Add new yarn to record',`${fld('name','Yarn quality (as written on cards)','','text','required placeholder="e.g. 80/72 Roto FD"')}
   ${fld('denier','Denier (blank = read from name)','','number','step="any"')}
   ${fld('rate','Current rate ₹/kg ex-GST','','number','step="any" required')}
   <p class="sm mut" style="margin:0">It is saved in Yarn rates and can be picked in every costing.</p>`,
   {submit:'Add yarn',onSubmit:async v=>{
     const name=v.name.trim();if(!name)throw new Error('Enter the yarn name');
     if(CS.yarns.some(x=>x.name.toLowerCase()===name.toLowerCase()))throw new Error('This yarn is already in the list. Pick it from the menu.');
     if(v.rate===''||isNaN(Number(v.rate)))throw new Error('Enter the rate');
     const saved=await db.save('y',{name,denier:v.denier===''?denierOf(name):Number(v.denier)});
     await db.save('r',{yarn_id:saved.id,rate:Number(v.rate),effective_on:G().today()});
     G().closeModal();
     BARS.forEach((_,j)=>{const s2=f.elements['ysel_'+j],i2=f.elements['yarn_'+j];if(s2&&j!==+k)s2.innerHTML=yarnOpts(i2.value)});
     const sel=f.elements['ysel_'+k];sel.innerHTML=yarnOpts(saved.name);sel.value=saved.name;pickYarn(sel);refreshForm();
     G().toast('Yarn added to record');return false}});
}
function onYarn(el){
  const k=el.name.split('_')[1],f=el.form,y=yarnByName(el.value);
  const den=f.elements['denier_'+k],rate=f.elements['rate_'+k];
  if(!den.value){const d=y&&y.denier?y.denier:denierOf(el.value);if(d)den.placeholder=String(d)}
  if(y&&y.denier&&!den.value)den.placeholder=String(y.denier);
  if(rate.dataset.auto==='1'||!rate.value){const r=y&&curRate(y.id);rate.value=r?r.rate:'';rate.dataset.auto='1'}
}
function fillFrom(rec){
  const f=document.getElementById('cform');if(!f||!rec)return;
  const set=(n,v)=>{if(v!=null&&v!==''&&f.elements[n])f.elements[n].value=v};
  set('cpc',rec.cpc);set('gsm',rec.gsm);set('onmc',rec.onmc);set('roll',rec.roll);set('chadti',rec.chadti);set('gauge',rec.gauge);
  if(rec.quality&&!f.elements.name.value)f.elements.name.value=rec.quality;
  const bars=(rec.bars||[]).filter(b=>b.yarn||b.tar||b.tension);
  BARS.forEach((_,k)=>{const b=bars[k]||{};['yarn','denier','tar','tension','threading'].forEach(x=>{const el=f.elements[x+'_'+k];if(el)el.value=b[x]??''});
    const rt=f.elements['rate_'+k];if(rt){rt.value='';rt.dataset.auto='1'}syncYarnSel(f,k);if(b.yarn)onYarn(f.elements['yarn_'+k])});
  refreshForm();
  const msg=[];if(bars.length>BARS.length)msg.push(`the card has ${bars.length} bars; only the first ${BARS.length} were filled`);
  const noRate=bars.slice(0,BARS.length).filter(b=>b.yarn&&!yarnByName(b.yarn)).map(b=>b.yarn);if(noRate.length)msg.push('no rate saved for: '+noRate.join(', '));
  if(!(bars.some(b=>b.tension)))msg.push('tension is missing on the card');
  G().toast(msg.length?'Filled. Check: '+msg.join('; '):'Filled from the card. Check the numbers, then save.',!!msg.length);
}
// a design can have only one costing: offer to replace the existing one
function clashModal(s,ex){
  const r=ex.result||{};
  G().modal(`Design ${s.design_no} already has a costing`,`<p style="margin:0">Only one costing per design is kept. The existing one is dated <b>${G().fd(ex.costed_on)}</b>${ex.name?` (${esc(ex.name)})`:''}, selling <b>${rs0(r.selling)}</b>.</p>
   <p style="margin:10px 0 0">Replace it with what you just entered? Its folders are kept.</p>
   <p class="sm" style="margin:10px 0 0"><a href="#cost-${ex.id}" onclick="GK.closeModal()">Open the existing costing instead</a></p>`,
   {submit:'Replace existing costing',onSubmit:async()=>{
     const ids=[...new Set([...(ex.folder_ids||[]),...(FORM.sheet.folder_ids||[]),...(CS.newFolder?[CS.newFolder]:[])])].filter(folderById);
     const row={id:ex.id,design_no:s.design_no,design_id:(G().desByNo(s.design_no)||{}).id||null,name:s.name,customer:s.customer,costed_on:s.costed_on,notes:s.notes,inputs:s.inputs,result:slim(calc(s.inputs)),updated_at:new Date().toISOString(),...(CS.noFolders?{}:{folder_ids:ids})};
     if(FORM.id&&FORM.id!==ex.id)await db.remove('c',FORM.id); // edited costing renamed onto an existing design
     const saved=await db.save('c',row);CS.newFolder=null;FORM=null;G().toast('Costing replaced');location.hash='cost-'+saved.id;return true}});
}
// clean-up for designs that already have more than one costing
function dupFixModal(no){
  const g=CS.sheets.filter(x=>keyNo(x.design_no)===keyNo(no)).sort((a,b)=>String(b.updated_at||b.created_at).localeCompare(String(a.updated_at||a.created_at)));
  if(g.length<2)return;
  G().modal(`Design ${g[0].design_no}: keep one costing`,`<p class="sm mut" style="margin:0">Choose the costing to keep. The others are deleted; their folders move to the one you keep.</p>
   <div class="cpick">${g.map((x,k)=>{const r=x.result||{},st=staleBars(x).length;return `<label><input type="radio" name="keep" value="${x.id}" ${k?'':'checked'}><span><b>${rs0(r.selling)}</b> selling${r.discount?` · quote ${rs(r.quote)}`:''}<br><span class="sm mut">${esc(x.name||'')}${x.customer?' · '+esc(x.customer):''} · RMC ${rs0(r.rmc)}${st?' · <span style="color:#9A6700">old yarn rates</span>':''}</span></span><span class="sm mut">${G().fd(x.costed_on)}<br><a href="#cost-${x.id}" onclick="GK.closeModal()">open</a></span></label>`}).join('')}</div>`,
   {submit:'Keep selected, delete the others',onSubmit:async v=>{
     const keep=g.find(x=>x.id===v.keep);if(!keep)throw new Error('Choose one to keep');
     if(!CS.noFolders)await setFolders(keep,[...(keep.folder_ids||[]),...g.flatMap(x=>x.folder_ids||[])].filter(folderById));
     for(const x of g)if(x.id!==keep.id)await db.remove('c',x.id);
     G().toast(`Kept 1 costing for ${keep.design_no}, deleted ${g.length-1}`);return true}});
}
async function saveForm(btn){
  const s=readForm(),r=calc(s.inputs);
  if(!r.ok)return G().toast('Fill the missing fields first',true);
  if(!s.design_no)return G().toast('Enter the design number',true);
  btn.disabled=true;
  try{
    // fill denier from yarn name where left blank, so saved data is complete
    s.inputs.bars=s.inputs.bars.filter(b=>b.yarn||b.tar||b.tension).map(b=>({...b,denier:b.denier===''?(yarnByName(b.yarn)?.denier??denierOf(b.yarn)):b.denier}));
    const d=G().desByNo(s.design_no);
    const ex=otherFor(s.design_no,FORM.id);
    if(ex){btn.disabled=false;return clashModal(s,ex)}
    const row={design_no:s.design_no,design_id:d?d.id:null,name:s.name,customer:s.customer,costed_on:s.costed_on,notes:s.notes,inputs:s.inputs,result:slim(calc(s.inputs)),updated_at:new Date().toISOString()};
    if(FORM.id)row.id=FORM.id;
    else if(!CS.noFolders){const ids=(FORM.sheet.folder_ids||[]).filter(folderById);if(CS.newFolder&&folderById(CS.newFolder))ids.push(CS.newFolder);row.folder_ids=[...new Set(ids)]}
    const saved=await db.save('c',row);CS.newFolder=null;
    G().toast('Costing saved');location.hash='cost-'+saved.id;
  }catch(e){G().toast(e.message||String(e),true);btn.disabled=false}
}

function vSheet(id){
  const s=CS.sheets.find(x=>x.id===id);if(!s)return '<p>Costing not found. <a href="#costing">Back</a></p>';
  const r=calc(s.inputs),I={...DEF,...s.inputs},st=staleBars(s),d=G().desByNo(s.design_no);
  const tile=(lab,val,sub='')=>`<div class="kpi"><b>${val}</b><span>${lab}${sub}</span></div>`;
  return `<a href="#costing" class="sm mut">‹ Costing</a>
  <div class="row" style="margin-top:6px"><h1>Design ${esc(s.design_no)}</h1>${s.name?`<span class="mut">${esc(s.name)}</span>`:''}</div>
  <p class="mut sm" style="margin:6px 0 0">${G().fd(s.costed_on)}${s.customer?' · '+esc(s.customer):''}${s.created_by?' · by '+esc(s.created_by):''}</p>
  ${CS.noFolders?'':`<div class="fpills" style="margin-top:8px;align-items:center">${foldersOf(s).map(f=>`<a class="pill" href="#cost-f-${f.id}" style="text-decoration:none">${esc(f.name)}</a>`).join('')}<button class="btn ghost" data-cx="sfold" data-id="${s.id}" style="padding:3px 10px;font-size:12px">${foldersOf(s).length?'Change folders':'+ Add to folder'}</button></div>`}
  ${(s.inputs.reprice_log||[]).length?`<div class="sm mut" style="margin-top:8px">${s.inputs.reprice_log.slice(0,3).map(l=>`Auto re-priced ${G().fd(l.on)}: ${esc(l.yarn)} ${l.rate_from??'—'} → ${l.rate_to}, selling ${rs0(l.sell_from)} → <b>${rs0(l.sell_to)}</b>`).join('<br>')}</div>`:''}
  ${st.length?`<div class="chk warn" style="margin-top:12px"><i>!</i><span>This costing uses rates that differ from today's: ${st.map(b=>`${esc(b.yarn)} ${b.rate} → ${rateNow(b.yarn)}`).join(', ')}. <a href="#cost-rep-${s.id}">Re-price at today's rates</a></span></div>`:''}
  <div class="row" style="margin-top:14px"><a class="btn" href="#cost-edit-${s.id}">Edit</a><a class="btn" href="#cost-dup-${s.id}" title="Copy these inputs for a different design number">Copy for another design</a><a class="btn" href="#cost-rep-${s.id}">Re-price at today's rates</a><button class="btn pri" data-cx="pdf" data-id="${s.id}">Quote PDF</button><button class="btn ghost danger" data-cx="del" data-id="${s.id}">Delete</button></div>
  <div class="kpis">${tile('Selling ₹/kg',rs0(r.selling))}${r.discount?tile(`Quote (less ${r.discount}%)`,rs(r.quote)):''}${tile('RMC',rs0(r.rmc))}${tile('Conversion / kg',rs(r.conv))}${tile('Production / month',kgs(r.production))}${tile('Monthly conversion',lakh(r.monthly))}</div>
  <div class="cgrid">
   <div>
    <div class="panel"><h2>Yarn split</h2><div class="scroll" style="margin-top:10px"><table class="t"><thead><tr><th>Bar</th><th>Yarn</th><th class="n">Den</th><th class="n">Tar</th><th class="n">Tension</th><th>Threading</th><th class="n">Share</th><th class="n">Rate</th><th class="n">₹/kg</th></tr></thead><tbody>
     ${r.bars.map(b=>`<tr><td>${b.bar}</td><td>${esc(b.yarn)}</td><td class="n">${fv(b.den)}</td><td class="n">${fv(b.tar)}</td><td class="n">${fv(b.ten)}</td><td class="sm">${esc(b.threading)}</td><td class="n">${pct(b.share)}</td><td class="n">${fv(b.rate)}</td><td class="n">${b.cost==null?'—':b.cost.toFixed(2)}</td></tr>`).join('')}
     <tr><td colspan="8" style="text-align:right"><b>RMC</b></td><td class="n"><b>${r.rmc==null?'—':r.rmc.toFixed(2)}</b></td></tr></tbody></table></div></div>
    <div class="panel"><h2>Inputs</h2><div style="margin-top:8px">
     ${[['CPC',I.cpc],['GSM',I.gsm],['On-machine / roll width',`${fv(I.onmc)}" / ${fv(I.roll)}"`],['Chadti',r.chadti?r.chadti.toFixed(3)+(r.chadtiGiven?'':' (calculated)'):'—'],['Speed',I.speed+' RPM'],['Efficiency · days',`${I.eff}% · ${I.days} days`],['Machine',I.layout==='custom'?'Mixed: '+esc(I.custom):`${I.machine}"`],['Panna',esc(r.pannaLabel)],['Target',I.target_mode==='kg'?rs(I.target)+' / kg':lakh(I.target)+' / month'],['Discount',I.discount?'Less '+I.discount+'%':'None']].map(([a,b])=>`<div class="rline"><span>${a}</span><b>${b}</b></div>`).join('')}
    </div>${s.notes?`<p style="white-space:pre-wrap;margin:12px 0 0" class="sm">${esc(s.notes)}</p>`:''}</div>
   </div>
   <div>
    ${r.checks.length?`<div class="panel"><h2>Card checks</h2>${r.checks.map(chkHTML).join('')}</div>`:''}
    ${d&&(d.back_url||d.front_url)?`<div class="panel cphoto"><div class="row"><h2>Recipe card</h2><span class="sp"></span><a class="sm" href="#d-${d.id}">Open in design library</a></div><img style="margin-top:10px" src="${esc(d.back_url||d.front_url)}" alt="Card ${esc(d.design_no)}" data-zoom></div>`:''}
   </div>
  </div>`;
}

/* ================= QUOTE PDF ================= */
async function quotePdf(s,opt){
  const {jsPDF}=window.jspdf||{};if(!jsPDF)throw new Error('PDF library did not load. Check your internet and refresh.');
  const r=calc(s.inputs),I=s.inputs,CFG=G().CFG;
  const doc=new jsPDF({unit:'mm',format:'a4'});const W=210,M=18;
  const logo=document.getElementById('biglogo');
  if(logo&&logo.naturalWidth){const h=24,w=h*logo.naturalWidth/logo.naturalHeight;try{doc.addImage(logo.src,'PNG',M,14,w,h)}catch(e){}}
  doc.setFont('helvetica','bold');doc.setFontSize(18);doc.setTextColor(162,0,19);doc.text('PRICE QUOTATION',W-M,22,{align:'right'});
  doc.setFont('helvetica','normal');doc.setFontSize(10);doc.setTextColor(80);
  const today=new Date(),valid=new Date(today.getTime()+opt.days*864e5);
  const dd=d=>d.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'});
  doc.text(`Date: ${dd(today)}`,W-M,29,{align:'right'});doc.text(`Valid until: ${dd(valid)}`,W-M,34,{align:'right'});
  let y=50;
  doc.setDrawColor(230);doc.line(M,y-6,W-M,y-6);
  if(opt.customer){doc.setTextColor(110);doc.text('To',M,y);doc.setTextColor(20);doc.setFont('helvetica','bold');doc.setFontSize(12);doc.text(opt.customer,M,y+6);doc.setFont('helvetica','normal');doc.setFontSize(10);y+=18}
  // table
  const cols=[['Design no.',M],['Quality',M+30],['GSM',M+92],['Width',M+112],['Rate (Rs/kg)',W-M]];
  doc.setFillColor(246,246,247);doc.rect(M,y,W-2*M,9,'F');doc.setTextColor(90);doc.setFontSize(9);
  cols.forEach(([t,x],k)=>doc.text(t.toUpperCase(),k===4?x-2:x+2,y+6,k===4?{align:'right'}:{}));
  y+=9;doc.setTextColor(20);doc.setFontSize(11);
  const price=r.discount?r.quote:r.selling;
  const row=[String(s.design_no),s.name||'Warp knitted fabric',I.gsm?String(I.gsm):'—',I.roll?I.roll+'"':'—',price.toFixed(2)];
  const nameLines=doc.splitTextToSize(row[1],58);
  row.forEach((t,k)=>{const x=cols[k][1];if(k===1)doc.text(nameLines,x+2,y+7);else doc.text(t,k===4?x-2:x+2,y+7,k===4?{align:'right'}:{})});
  y+=Math.max(10,nameLines.length*5+5);doc.setDrawColor(230);doc.line(M,y,W-M,y);
  y+=10;doc.setFontSize(10);doc.setTextColor(60);
  const terms=[
    'Rate is for greige fabric per kg, ex-mill Surat.',
    'GST extra as applicable.',
    r.discount?`Rate is subject to ${r.discount}% discount as agreed.`:null,
    `Rate is linked to current yarn prices and valid until ${dd(valid)}.`,
    opt.note||null].filter(Boolean);
  doc.setFont('helvetica','bold');doc.text('Terms',M,y);doc.setFont('helvetica','normal');y+=6;
  terms.forEach(t=>{const L=doc.splitTextToSize('•  '+t,W-2*M);doc.text(L,M,y);y+=L.length*5+1});
  doc.setFontSize(9);doc.setTextColor(120);
  const foot=[CFG.COMPANY,...((CFG.CATALOG&&CFG.CATALOG.CONTACT_LINES)||[])].filter(Boolean).join('  ·  ');
  doc.line(M,280,W-M,280);doc.text(foot,W/2,286,{align:'center'});
  doc.save(`Quote-${s.design_no}-${today.toISOString().slice(0,10)}.pdf`);
}

/* ================= RATE LIST (per folder / collection) ================= */
// small JPEG thumbnail of a catalogue photo (square, centre-cropped)
async function thumbData(url,px=320){
  try{const b=await (await fetch(url)).blob();const u=URL.createObjectURL(b);
    const im=await new Promise((ok,no)=>{const i=new Image();i.onload=()=>ok(i);i.onerror=no;i.src=u});
    const s=Math.min(im.naturalWidth,im.naturalHeight),c=document.createElement('canvas');c.width=c.height=px;
    c.getContext('2d').drawImage(im,(im.naturalWidth-s)/2,(im.naturalHeight-s)/2,s,s,0,0,px,px);URL.revokeObjectURL(u);return c.toDataURL('image/jpeg',.85)}
  catch(e){return null}
}
// finished-fabric details from the catalogue section of the design library
function catInfo(no){
  const d=G().desByNo(no)||{},CFG=G().CFG,wu=(CFG.CATALOG&&CFG.CATALOG.WIDTH_UNIT)||'inch';
  const gsm=+d.gsm>0?+d.gsm:null,wIn=+d.width>0?(wu==='cm'?+d.width/2.54:+d.width):null;
  return {img:d.swatch_url||null,gsm,chadti:gsm&&wIn?39370/wIn/gsm:null};
}
function rateListModal(fo){
  const fld=G().fld,n=sheetsIn(fo.id).length;
  G().modal(`Rate list · ${fo.name}`,`<p class="sm mut" style="margin:0">${n} design${n===1?'':'s'} · selling price rounded to the rupee. Photo, GSM and chadti come from each design's catalogue details (blank if not filled).</p>
   ${fld('title','Title on the PDF',fo.name,'text','required')}
   ${fld('note','Extra line (optional)','','text','placeholder="e.g. Rates valid till 31 Dec"')}`,
   {submit:'Make PDF',onSubmit:async v=>{G().busy(true,'Making rate list…');try{await rateListPdf(fo,v.title.trim()||fo.name,v.note.trim())}finally{G().busy(false)}}});
}
async function rateListPdf(fo,title,note){
  const {jsPDF}=window.jspdf||{};if(!jsPDF)throw new Error('PDF library did not load. Check your internet and refresh.');
  const CFG=G().CFG,BR=[162,0,19],INK=[28,28,30],GREY=[120,120,124];
  const rows=sheetsIn(fo.id).slice().sort((a,b)=>String(a.design_no).localeCompare(String(b.design_no),undefined,{numeric:true}))
    .map(s=>({no:String(s.design_no),rate:(s.result||{}).selling,...catInfo(s.design_no)}));
  for(const r of rows)r.data=r.img?await thumbData(r.img):null;
  const doc=new jsPDF({unit:'mm',format:'a4'});const W=210,H=297,M=16;
  const head=first=>{
    const logo=document.getElementById('biglogo');
    if(first){
      if(logo&&logo.naturalWidth){const h=22,w=h*logo.naturalWidth/logo.naturalHeight;try{doc.addImage(logo.src,'PNG',M,12,w,h)}catch(e){}}
      doc.setFont('helvetica','bold');doc.setFontSize(8.5);doc.setTextColor(...BR);doc.text('RATE LIST',W-M,16,{align:'right',charSpace:1.4});
      doc.setFontSize(20);doc.setTextColor(...INK);doc.text(doc.splitTextToSize(title,120)[0],W-M,26,{align:'right'});
      doc.setFont('helvetica','normal');doc.setFontSize(9.5);doc.setTextColor(...GREY);
      doc.text(new Date().toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric'}),W-M,32,{align:'right'});
      doc.setFillColor(...BR);doc.rect(M,39,W-2*M,1.1,'F');
      doc.setFontSize(9);doc.text(['Rates in Rs per kg · greige fabric · ex-mill Surat · GST extra',note].filter(Boolean).join('   ·   '),M,46);
      return 52;
    }
    doc.setFont('helvetica','bold');doc.setFontSize(9);doc.setTextColor(...BR);doc.text(CFG.COMPANY||'',M,14);
    doc.setFont('helvetica','normal');doc.setTextColor(...GREY);doc.text(title,W-M,14,{align:'right'});doc.setDrawColor(225);doc.line(M,17,W-M,17);return 22;
  };
  const X={ph:M,no:M+30,gsm:M+82,ch:M+112,rate:W-M};
  const th=y=>{doc.setFillColor(246,246,247);doc.rect(M,y,W-2*M,8,'F');doc.setFont('helvetica','bold');doc.setFontSize(7.5);doc.setTextColor(...GREY);
    doc.text('PHOTO',X.ph+2,y+5.4,{charSpace:.6});doc.text('DESIGN NO.',X.no,y+5.4,{charSpace:.6});doc.text('GSM',X.gsm,y+5.4,{charSpace:.6});doc.text('CHADTI (MTR/KG)',X.ch,y+5.4,{charSpace:.6});doc.text('RATE (RS/KG)',X.rate-2,y+5.4,{align:'right',charSpace:.6});return y+8};
  let y=th(head(true));const RH=27;
  rows.forEach((r,i)=>{
    if(y+RH>H-20){doc.addPage();y=th(head(false))}
    if(i%2){doc.setFillColor(251,251,251);doc.rect(M,y,W-2*M,RH,'F')}
    if(r.data){try{doc.addImage(r.data,'JPEG',X.ph+2,y+2.5,22,22,undefined,'FAST')}catch(e){}}
    const cy=y+RH/2+2;
    doc.setFont('helvetica','bold');doc.setFontSize(14);doc.setTextColor(...INK);doc.text(r.no,X.no,cy);
    doc.setFont('helvetica','normal');doc.setFontSize(11);doc.setTextColor(60);
    doc.text(r.gsm?String(Math.round(r.gsm)):'',X.gsm,cy);doc.text(r.chadti?r.chadti.toFixed(2):'',X.ch,cy);
    doc.setFont('helvetica','bold');doc.setFontSize(14);doc.setTextColor(...BR);doc.text(r.rate!=null?Math.round(r.rate).toLocaleString('en-IN'):'—',X.rate-2,cy,{align:'right'});
    doc.setDrawColor(232);doc.line(M,y+RH,W-M,y+RH);y+=RH;
  });
  const foot=[CFG.COMPANY,...((CFG.CATALOG&&CFG.CATALOG.CONTACT_LINES)||[])].filter(Boolean).join('   ·   ');
  const N=doc.getNumberOfPages();
  for(let p=1;p<=N;p++){doc.setPage(p);doc.setFont('helvetica','normal');doc.setFontSize(8);doc.setTextColor(...GREY);doc.setDrawColor(225);doc.line(M,H-14,W-M,H-14);
    doc.text(foot,M,H-9);doc.text(`${p} / ${N}`,W-M,H-9,{align:'right'})}
  doc.save(`Rate-list-${title.replace(/[^\w\- ]+/g,'').trim().replace(/\s+/g,'-')}-${new Date().toISOString().slice(0,10)}.pdf`);
}

/* ================= ACTIONS ================= */
function yarnModal(y){
  const fld=G().fld;
  G().modal(y?'Edit yarn':'Add yarn',`${fld('name','Yarn quality (as written on cards)',y?y.name:'','text','required placeholder="e.g. 80/72 Roto FD"')}
   ${fld('denier','Denier (blank = read from name)',y?y.denier:'','number','step="any"')}
   ${y?'':fld('rate','Current rate ₹/kg ex-GST','','number','step="any" required')}
   ${y?`<button type="button" class="btn ghost danger" data-cx="delyarn" data-id="${y.id}" style="justify-self:start">Delete this yarn</button>`:''}`,
   {submit:y?'Save':'Add yarn',onSubmit:async v=>{
     const name=v.name.trim();if(!name)throw new Error('Enter the yarn name');
     const den=v.denier===''?denierOf(name):Number(v.denier);
     if(!y&&CS.yarns.some(x=>x.name.toLowerCase()===name.toLowerCase()))throw new Error('This yarn is already in the list');
     const saved=await db.save('y',{...(y?{id:y.id}:{}),name,denier:den});
     if(!y){if(v.rate===''||isNaN(Number(v.rate)))throw new Error('Enter the rate');await db.save('r',{yarn_id:saved.id,rate:Number(v.rate),effective_on:G().today()})}
     G().toast(y?'Saved':'Yarn added');
   }});
}
// re-price every saved costing whose bars use this yarn (exact yarn-master name), at its current rate
async function autoReprice(y){
  const today=G().today(),c=curRate(y.id);if(!c||(c.effective_on||'')>today)return null;
  const rate=Number(c.rate),out=[];
  for(const s of CS.sheets.slice()){
    let hit=false,was=null;
    const bars=(s.inputs.bars||[]).map(b=>{const yy=yarnByName(b.yarn);if(yy&&yy.id===y.id&&N(b.rate)!==rate){hit=true;was=N(b.rate);return {...b,rate}}return b});
    if(!hit)continue;
    const inputs={...s.inputs,bars},r=calc(inputs);if(!r.ok)continue;
    const old=s.result||{},res=slim(r);
    inputs.reprice_log=[{on:today,yarn:y.name,rate_from:was,rate_to:rate,sell_from:old.selling,sell_to:res.selling},...(s.inputs.reprice_log||[])].slice(0,10);
    await db.save('c',{id:s.id,inputs,result:res,updated_at:new Date().toISOString()});
    out.push({s,from:old.selling,to:res.selling});
  }
  return out;
}
function repriceSummary(y,c,L){
  const rows=L.slice().sort((a,b)=>Math.abs(b.to-b.from)-Math.abs(a.to-a.from));
  G().modal(`Rate saved · ${y.name}`,`<p style="margin:0">New rate <b>${rs(c.rate)}</b>. ${L.length?`<b>${L.length}</b> costing${L.length>1?'s':''} using this yarn ${L.length>1?'were':'was'} re-priced automatically:`:'No saved costing uses this yarn.'}</p>
   ${L.length?`<div class="scroll" style="max-height:50vh"><table class="t"><thead><tr><th>Design</th><th class="n">Selling before</th><th class="n">Now</th><th class="n">Change</th></tr></thead><tbody>
   ${rows.map(x=>{const d=Math.round(x.to)-Math.round(x.from);return `<tr><td><a href="#cost-${x.s.id}" onclick="GK.closeModal()">${esc(x.s.design_no)}</a></td><td class="n">${rs0(x.from)}</td><td class="n"><b>${rs0(x.to)}</b></td><td class="n" style="color:${d>0?'#B3261E':d<0?'#1E8449':'inherit'}">${d>0?'+':''}${d}</td></tr>`}).join('')}</tbody></table></div>
   <p class="sm mut" style="margin:0">Each costing keeps a note of this change. Rate lists and catalog PDFs made from now on use the new prices.</p>`:''}`,{});
}
function rateModal(y){
  const fld=G().fld,c=curRate(y.id);let okBig=null;
  G().modal(`Update rate · ${y.name}`,`<p class="sm mut" style="margin:0">Current: ${c?rs(c.rate)+' since '+G().fd(c.effective_on):'none'}</p>
   ${fld('rate','New rate ₹/kg ex-GST','','number','step="any" required')}${fld('effective_on','Effective from',G().today(),'date','required')}`,
   {submit:'Save rate',onSubmit:async v=>{if(v.rate===''||isNaN(Number(v.rate)))throw new Error('Enter the rate');
     const nr=Number(v.rate);
     // typo guard: a big jump changes many prices at once, so ask once more
     if(c&&Number(c.rate)>0&&Math.abs(nr-Number(c.rate))/Number(c.rate)>0.2&&okBig!==nr){okBig=nr;const p=Math.round((nr-Number(c.rate))/Number(c.rate)*100);
       throw new Error(`That is ${p>0?'+':''}${p}% vs ${rs(c.rate)}. All costings with this yarn will be re-priced. Tap Save rate again to confirm.`)}
     await db.save('r',{yarn_id:y.id,rate:nr,effective_on:v.effective_on||G().today()});
     const nc=curRate(y.id);
     if((nc.effective_on||'')>G().today()){G().toast(`Saved. Costings will move to this rate from ${G().fd(nc.effective_on)}: re-save the rate then, or use Re-price`);return}
     G().busy(true,'Re-pricing costings…');let L;try{L=await autoReprice(y)}finally{G().busy(false)}
     const app=document.getElementById('app'),h=location.hash.slice(1);if(app&&h==='costing-rates')app.innerHTML=vRates();
     repriceSummary(y,nc,L||[]);return false}});
}
function histModal(y){
  const L=ratesOf(y.id);
  G().modal(`Rate history · ${y.name}`,L.length?`<table class="t"><thead><tr><th>Effective</th><th class="n">Rate</th><th class="n">Change</th></tr></thead><tbody>${L.map((r,k)=>{const p=L[k+1];const d=p?Number(r.rate)-Number(p.rate):null;return `<tr><td>${G().fd(r.effective_on)}</td><td class="n">${rs(r.rate)}</td><td class="n">${d==null?'—':(d>0?'+':'')+d.toFixed(2)}</td></tr>`}).join('')}</tbody></table>`:'<p>No rates yet.</p>',{});
}
function pdfModal(s){
  const fld=G().fld;
  G().modal('Customer quote PDF',`<p class="sm mut" style="margin:0">Shows design, quality, GSM, width and the ${s.inputs.discount?'quote':'selling'} price only. RMC and conversion are not shown.</p>
   ${fld('customer','Customer',s.customer||'','text')}${fld('days','Valid for (days)',7,'number','min="1"')}${fld('note','Extra line (optional)','','text','placeholder="e.g. Minimum order 1,000 kg"')}`,
   {submit:'Download PDF',onSubmit:async v=>{await quotePdf(s,{customer:v.customer.trim(),days:Number(v.days)||7,note:v.note.trim()});return true}});
}

function folderNameOk(name,except){
  name=name.trim();if(!name)throw new Error('Enter a folder name');
  if(CS.folders.some(f=>f.id!==except&&f.name.toLowerCase()===name.toLowerCase()))throw new Error('A folder with this name already exists');
  return name;
}
function folderModal(f){
  G().modal(f?'Rename folder':'New folder',G().fld('fname','Folder name',f?f.name:'','text','required placeholder="e.g. Raj Textiles, Winter 2027, Lycra nets"'),
   {submit:f?'Save':'Create folder',onSubmit:async v=>{const name=folderNameOk(v.fname,f&&f.id);
     const saved=await db.save('f',{...(f?{id:f.id}:{}),name});CS.folders.sort((a,b)=>a.name.localeCompare(b.name));
     G().toast(f?'Renamed':'Folder created');if(!f){location.hash='cost-f-'+saved.id;}}});
}
function pickModal(f){
  const inF=new Set(sheetsIn(f.id).map(s=>s.id));
  const items=CS.sheets.map(s=>`<label data-t="${esc([s.design_no,s.name,s.customer].join(' ').toLowerCase())}"><input type="checkbox" name="s_${s.id}" ${inF.has(s.id)?'checked':''}><span><span class="dno">${esc(s.design_no)}</span> ${esc(s.name||'')}${s.customer?`<span class="sm mut"> · ${esc(s.customer)}</span>`:''}</span><span class="sm mut">${G().fd(s.costed_on)}</span></label>`).join('');
  G().modal(`Costings in “${f.name}”`,CS.sheets.length?`<p class="sm mut" style="margin:0">Tick the costings that belong in this folder. Unticking only takes it out of this folder; the costing is not deleted.</p>
   <input type="search" id="cfq" placeholder="Search design no., quality, customer…" style="margin-top:10px"><div class="cpick">${items}</div>`:'<p style="margin:0">No costings yet.</p>',
   {submit:'Save',onOpen:fm=>{const q=fm.querySelector('#cfq');if(q)q.addEventListener('input',()=>{const v=q.value.trim().toLowerCase();fm.querySelectorAll('.cpick label').forEach(l=>l.hidden=!!v&&!l.dataset.t.includes(v))})},
    onSubmit:async v=>{let n=0;
     for(const s of CS.sheets){const want=('s_'+s.id) in v,has=inF.has(s.id);if(want===has)continue;
       const ids=(s.folder_ids||[]).filter(x=>x!==f.id);if(want)ids.push(f.id);await setFolders(s,ids);n++}
     G().toast(n?`Folder updated (${n} change${n>1?'s':''})`:'No changes')}});
}
function sheetFoldersModal(s){
  const cur=new Set((s.folder_ids||[]));
  const fs=sortedFolders();
  G().modal(`Folders · design ${s.design_no}`,`${fs.length?`<div class="cpick" style="margin-top:0">${fs.map(f=>`<label><input type="checkbox" name="f_${f.id}" ${cur.has(f.id)?'checked':''}>${esc(f.name)}<span class="sm mut">${sheetsIn(f.id).length}</span></label>`).join('')}</div>`:''}
   ${G().fld('fname',fs.length?'Or make a new folder':'New folder','','text','placeholder="e.g. Raj Textiles"')}`,
   {submit:'Save',onSubmit:async v=>{
     const ids=fs.filter(f=>('f_'+f.id) in v).map(f=>f.id);
     if(v.fname&&v.fname.trim()){const name=folderNameOk(v.fname);const nf=await db.save('f',{name});ids.push(nf.id)}
     await setFolders(s,ids);G().toast('Folders saved')}});
}

function onClick(e){
  const go=e.target.closest('[data-cgo]');if(go){location.hash='cost-'+go.dataset.cgo;return}
  const t=e.target.closest('[data-cx]');if(!t)return;
  const a=t.dataset.cx,id=t.dataset.id;
  if(a==='save')return saveForm(t);
  if(a==='cfill'||a==='cai'){const f=document.getElementById('cform'),d=G().desByNo(f.elements.design_no.value);if(!d)return;
    if(a==='cfill')return fillFrom(d.recipe);
    (async()=>{try{G().busy(true,'Reading the card with AI…');const nd=await G().aiReadAndStore(d);G().busy(false);const ph=document.getElementById('cphoto');if(ph)ph.dataset.k='';fillFrom(nd.recipe)}catch(e){G().busy(false);G().toast(e.message||String(e),true)}})();return}
  if(a==='dupfix')return dupFixModal(id);
  if(a==='frate'){const fo=folderById(id);if(fo)rateListModal(fo);return}
  if(a==='fnew')return folderModal(null);
  if(a==='fren')return folderModal(folderById(id));
  if(a==='fadd')return pickModal(folderById(id));
  if(a==='fnewc'){CS.newFolder=id;location.hash='cost-new';return}
  if(a==='sfold'){const s=CS.sheets.find(x=>x.id===id);if(s)sheetFoldersModal(s);return}
  if(a==='fdel'){const f=folderById(id);if(!f)return;const n=sheetsIn(id).length;
    G().modal('Delete folder?',`<p style="margin:0">Delete the folder “${esc(f.name)}”?${n?` The ${n} costing${n>1?'s':''} inside ${n>1?'are':'is'} <b>not</b> deleted; ${n>1?'they stay':'it stays'} in All costings.`:''}</p>`,{submit:'Delete folder',onSubmit:async()=>{
      for(const s of sheetsIn(id))await setFolders(s,(s.folder_ids||[]).filter(x=>x!==id));
      await db.remove('f',id);G().toast('Folder deleted');location.hash='costing';return true}});return}
  if(a==='addyarn')return yarnModal(null);
  if(a==='edityarn')return yarnModal(yarnById(id));
  if(a==='rate')return rateModal(yarnById(id));
  if(a==='hist')return histModal(yarnById(id));
  if(a==='delyarn'){const y=yarnById(id);const used=CS.sheets.filter(s=>(s.inputs.bars||[]).some(b=>yarnByName(b.yarn)===y)).length;
    G().modal('Delete yarn?',`<p style="margin:0">${esc(y.name)} and its rate history will be deleted.${used?` ${used} saved costing${used>1?'s':''} keep their own rates.`:''}</p>`,{submit:'Delete',onSubmit:async()=>{await db.remove('y',id);G().toast('Deleted')}});return}
  if(a==='pdf'){const s=CS.sheets.find(x=>x.id===id);if(s)pdfModal(s);return}
  if(a==='del'){const s=CS.sheets.find(x=>x.id===id);if(!s)return;
    G().modal('Delete costing?',`<p style="margin:0">Delete the costing for design ${esc(s.design_no)} dated ${G().fd(s.costed_on)}?</p>`,{submit:'Delete',onSubmit:async()=>{await db.remove('c',id);G().toast('Deleted');location.hash='costing';return true}});return}
}
document.addEventListener('click',onClick);
document.addEventListener('input',e=>{
  if(e.target.id==='cq'){CS.q=e.target.value;const l=document.getElementById('clst');if(l)l.innerHTML=listBody();return}
  if(!e.target.closest||!e.target.closest('#cform'))return;
  if(/^rate_/.test(e.target.name))e.target.dataset.auto='0';
  if(/^yarn_/.test(e.target.name))onYarn(e.target);
  refreshForm();
});
document.addEventListener('change',e=>{const t=e.target;if(t.name&&/^ysel_/.test(t.name)&&t.closest('#cform'))pickYarn(t);if(t.closest&&t.closest('#cform')&&(t.tagName==='SELECT'||t.type==='radio'||t.type==='date'))refreshForm()});

/* ================= PUBLIC ================= */
window.Costing={
  calc,denierOf,threadFrac,
  // design no. (lower-case) -> selling Rs/kg rounded to the rupee, for catalogue rate lists
  async rates(){try{if(!CS.loaded)await db.load()}catch(e){return {}}if(CS.missing)return {};
    const m={};CS.sheets.forEach(s=>{const v=(s.result||{}).selling;if(v!=null&&isFinite(v))m[String(s.design_no).trim().toLowerCase()]=Math.round(v)});return m},
  async load(){injectCss();try{await db.load()}catch(e){CS.missing=true}},
  editing:()=>/^#cost-(new|edit|dup|rep)/.test(location.hash),
  route(h,app){
    injectCss();
    if(h!=='cost-new')CS.newFolder=null;
    const fold=h.startsWith('cost-f-')?h.slice(7):null;
    if(fold!==CS.curFolder){CS.curFolder=fold;CS.q=''}
    if(!CS.loaded){app.innerHTML='<p class="mut">Loading costing…</p>';this.load().then(()=>{if(location.hash.slice(1)===h)this.route(h,app)});return}
    if(h==='costing')app.innerHTML=vList();
    else if(h==='costing-rates')app.innerHTML=vRates();
    else if(h==='cost-new'){app.innerHTML=vForm('new');if(FORM)refreshForm()}
    else if(/^cost-(edit|dup|rep)-/.test(h)){const [,m,id]=h.match(/^cost-(edit|dup|rep)-(.+)$/);app.innerHTML=vForm(m,id);if(FORM&&document.getElementById('cform'))refreshForm()}
    else if(fold)app.innerHTML=CS.missing?vList():vFolder(fold);
    else if(h.startsWith('cost-'))app.innerHTML=vSheet(h.slice(5));
    else app.innerHTML=vList();
  }
};
})();
