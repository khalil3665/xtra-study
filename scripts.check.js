
const $=s=>document.querySelector(s);
const MAXCHARS=120000, MAXCHUNKS=6, MODEL='claude-sonnet-5-5';
function letters(){return LANG==='ar'?['أ','ب','ج','د']:['A','B','C','D']}
let texts={},summary=null;

function h(t,p,...k){const e=document.createElement(t);for(const a in(p||{})){if(a==='class')e.className=p[a];else if(a.startsWith('on'))e.addEventListener(a.slice(2),p[a]);else e.setAttribute(a,p[a])}k.flat().forEach(c=>e.append(c instanceof Node?c:document.createTextNode(c??'')));return e}
function show(t){
 ['up','sum','exam','mentor'].forEach(i=>$('#'+i).classList.toggle('hide',i!==t));
 document.querySelectorAll('#nav button').forEach(b=>b.classList.toggle('on',b.dataset.t===t));
 /* a screen drawn in the other language is redrawn when it is opened, not left stale */
 try{
  if(t==='sum'&&summary&&SCREEN_LANG.sum!==LANG)renderSummary();
  if(t==='exam'&&lastExam&&lastExam.length&&SCREEN_LANG.exam!==LANG)renderExam(lastExam,lastExamSampled,lastExamAsked,examAnswers);
 }catch(_){}
 window.scrollTo({top:0,behavior:'smooth'});
}
$('#nav').addEventListener('click',e=>{const b=e.target.closest('button');if(b&&b.dataset.t)show(b.dataset.t)});
function setNavH(){const n=document.querySelector('#nav');if(n)document.documentElement.style.setProperty('--navh',n.offsetHeight+'px')}
setNavH();window.addEventListener('resize',setNavH);window.addEventListener('load',setNavH);
if(window.pdfjsLib)pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

/* ---------- المفتاح ---------- */
const savedKey=localStorage.getItem('xs_key')||'';
if(savedKey)$('#key').value=savedKey;
$('#key').addEventListener('input',e=>{const v=e.target.value.trim();if(v)localStorage.setItem('xs_key',v);else localStorage.removeItem('xs_key')});
$('#clearKey').addEventListener('click',e=>{e.preventDefault();localStorage.removeItem('xs_key');$('#key').value=''});

/* ---------- شريط التقدم والوقت ---------- */
const TX=(ar,en)=>typeof PT==='function'?PT(ar,en):ar;
function fmtDur(sec){const m=Math.floor(sec/60),x=Math.floor(sec%60);return (m?m+TX(' د ',' min '):'')+x+TX(' ث',' s')}
function progressBox(anchorId){
 const anchor=$('#'+anchorId),id=anchorId+'-prog';
 const old=document.getElementById(id);if(old){clearInterval(old._timer);old.remove()}
 const label=h('span',{class:'pg-label'}),pct=h('b',{class:'pg-pct'}),fill=h('i'),time=h('div',{class:'pg-time'});
 const bar=h('div',{class:'pg-bar',role:'progressbar','aria-valuemin':'0','aria-valuemax':'100'},fill);
 const box=h('div',{class:'pg',id},h('div',{class:'pg-head'},label,pct),bar,time);
 anchor.before(box);
 const t0=Date.now();let value=0,est=null,approx=false;
 const secs=()=>(Date.now()-t0)/1000;
 function paint(){
  if(est){value=Math.max(value,est())}
  const p=Math.floor(value*100),el=secs();
  fill.style.width=p+'%';pct.textContent=(approx?'≈ ':'')+p+'%';bar.setAttribute('aria-valuenow',p);
  let t=TX('الوقت: ','Elapsed: ')+fmtDur(el);
  if(value>0.08&&value<0.9&&el>2)t+=TX(' · المتبقي تقريبًا: ',' · about ')+fmtDur(Math.ceil(el*(1-value)/value))+TX('',' left');
  time.textContent=t;
 }
 box._timer=setInterval(paint,250);
 return{
  set(v,text){value=Math.max(value,Math.min(v,1));if(text)label.textContent=text;paint()},
  /* الخادم لا يرسل تقدمًا حقيقيًا: نقدّره داخل كل جزء ونقف عند 95% منه */
  step(i,n,text,expected){approx=true;label.textContent=text;const s0=secs();
   value=Math.max(value,i/n);est=()=>(i+0.95*(1-Math.exp(-(secs()-s0)/expected)))/n;paint()},
  done(text){clearInterval(box._timer);est=null;approx=false;value=1;paint();label.textContent=text;time.textContent=TX('استغرق: ','Took: ')+fmtDur(secs());box.classList.add('ok')},
  fail(){clearInterval(box._timer);box.remove()}
 };
}
function readBytes(f,onFrac){
 return new Promise((res,rej)=>{const r=new FileReader();
  r.onprogress=e=>{if(e.lengthComputable)onFrac(e.loaded/e.total)};
  r.onload=()=>{onFrac(1);res(r.result)};r.onerror=()=>rej(r.error);
  r.readAsArrayBuffer(f)});
}

/* ---------- قراءة الملفات ---------- */
const SUPPORTED=['pdf','docx','pptx','txt','md','csv','json','html','htm'];
async function readFile(f,onProg){
 const ext=(f.name.split('.').pop()||'').toLowerCase();
 if(!SUPPORTED.includes(ext))throw new Error('صيغة غير مدعومة، حوّلها لـ PDF أو TXT الأول');
 if(ext==='pdf'){
  if(!window.pdfjsLib)throw new Error('مكتبة قراءة PDF مش محمّلة، اتأكد من الإنترنت وجرّب تاني');
  const d=await pdfjsLib.getDocument({data:await readBytes(f,x=>onProg(x*.2))}).promise;
  let o='';
  for(let i=1;i<=d.numPages;i++){const c=await(await d.getPage(i)).getTextContent();o+=c.items.map(x=>x.str).join(' ')+'\n';onProg(.2+.8*i/d.numPages,TX('صفحة ','page ')+i+' / '+d.numPages)}
  return o}
 if(ext==='docx'){
  if(!window.mammoth)throw new Error('مكتبة قراءة Word مش محمّلة، اتأكد من الإنترنت وجرّب تاني');
  return(await mammoth.extractRawText({arrayBuffer:await readBytes(f,x=>onProg(x*.5))})).value}
 if(ext==='pptx'){
  if(!window.JSZip)throw new Error('مكتبة قراءة PowerPoint مش محمّلة، اتأكد من الإنترنت وجرّب تاني');
  const z=await JSZip.loadAsync(await readBytes(f,x=>onProg(x*.3)));
  const ns=Object.keys(z.files).filter(n=>/^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a,b)=>parseInt(a.match(/\d+/g)[0])-parseInt(b.match(/\d+/g)[0]));
  let o='';
  let k=0;
  for(const n of ns){const x=await z.files[n].async('string');o+=[...x.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(m=>m[1].replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&')).join(' ')+'\n';k++;onProg(.3+.7*k/ns.length,TX('شريحة ','slide ')+k+' / '+ns.length)}
  return o}
 let t=new TextDecoder().decode(await readBytes(f,x=>onProg(x*.95)));
 if(ext==='html'||ext==='htm')t=new DOMParser().parseFromString(t,'text/html').body.textContent;
 return t}

let reading=0,readQueue=Promise.resolve();
function addFiles(list){
 const files=Array.from(list); /* نسخة فورية: تفريغ الخانة يفرّغ القائمة الأصلية */
 if(!files.length)return;
 reading++;
 readQueue=readQueue.then(()=>readAll(files)).catch(()=>{}).then(()=>{reading--});
}
async function readAll(files){
 const errs=[],total=files.reduce((a,f)=>a+(f.size||1),0);
 const bar=progressBox('fmsg');let before=0;
 try{
 for(let i=0;i<files.length;i++){
  const f=files[i],w=(f.size||1)/total;
  const name=TX('جاري قراءة ','Reading ')+f.name+(files.length>1?' ('+(i+1)+' / '+files.length+')':'');
  bar.set(before,name);
  try{
   const t=(await readFile(f,(x,d)=>bar.set(before+w*x,name+(d?' — '+d:'')))).trim();
   if(!t)throw new Error('مفيش نص قابل للقراءة، لو الملف صورة ممسوحة لازم OCR الأول');
   texts[f.name]=t;
  }catch(e){errs.push(f.name+': '+(e.message||e))}
  before+=w;bar.set(before);
 }
 }catch(e){bar.fail();throw e}
 const ok=files.length-errs.length;
 if(ok)bar.done(TX('تمت قراءة الملفات: ','Files read: ')+ok+' / '+files.length);else bar.fail();
 renderFiles();
 if(errs.length)$('#fmsg').append(h('div',{class:'err'},'تعذّر: '+errs.join(' — ')));
}
function FILEICON(){const d=document.createElementNS('http://www.w3.org/2000/svg','svg');d.setAttribute('width','16');d.setAttribute('height','16');d.setAttribute('viewBox','0 0 24 24');d.setAttribute('fill','none');d.setAttribute('stroke','currentColor');d.setAttribute('stroke-width','1.8');d.setAttribute('stroke-linecap','round');d.setAttribute('stroke-linejoin','round');d.style.color='var(--brand)';d.style.flex='0 0 auto';d.innerHTML='<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>';return d}
function renderFiles(){
 const m=$('#fmsg');
 const names=Object.keys(texts);
 if(!names.length){m.replaceChildren();return}
 m.replaceChildren(h('div',{class:'files'},names.map(n=>h('div',{class:'file'},
   FILEICON(),h('span',{class:'nm'},n),
   h('span',{class:'sz'},texts[n].length.toLocaleString('ar-EG')+' حرف'),
   h('a',{href:'#',onclick:e=>{e.preventDefault();delete texts[n];renderFiles()}},'حذف')))));
}
$('#file').addEventListener('change',e=>{addFiles(e.target.files);e.target.value=''});
['dragenter','dragover'].forEach(ev=>$('#drop').addEventListener(ev,e=>{e.preventDefault();$('#drop').classList.add('over')}));
['dragleave','drop'].forEach(ev=>$('#drop').addEventListener(ev,e=>{e.preventDefault();$('#drop').classList.remove('over')}));
$('#drop').addEventListener('drop',e=>{if(e.dataTransfer&&e.dataTransfer.files)addFiles(e.dataTransfer.files)});

function material(){return (Object.values(texts).join('\n\n')+'\n\n'+$('#paste').value.trim()).trim()}
function busy(el,btn,txt){btn.disabled=true;el.replaceChildren(h('span',{class:'spin'}),txt)}

/* ---------- الـ API ---------- */
async function rawCall(prompt,maxTokens){
 const key=(localStorage.getItem('xs_key')||($('#key')?$('#key').value.trim():''));
 const payload={prompt:prompt+langDirective(),max_tokens:maxTokens||8000};
 const hdrs=key?{'content-type':'application/json','x-user-key':key}:{'content-type':'application/json'};
 let r=null;
 for(let attempt=0;attempt<3;attempt++){
  r=await fetch('/api/messages',{method:'POST',headers:hdrs,body:JSON.stringify(payload)}).catch(()=>{throw new Error(TX('مفيش اتصال بالسيرفر. اتأكد من الإنترنت وجرّب تاني','Cannot reach the server. Check your connection and try again'))});
  if(r.status===429||r.status>=500){await new Promise(s=>setTimeout(s,700*(attempt+1)));continue}
  break;
 }
 const d=await r.json().catch(()=>({}));
 if(!r.ok)throw new Error((d.error&&d.error.message)||('فشل الطلب ('+r.status+')'));
 if(d.stop_reason==='max_tokens')throw new Error('الرد اتقطع قبل ما يخلص. قلّل عدد الأسئلة أو المادة وجرّب تاني');
 return (d.content||[]).map(x=>x.text||'').join('');
}
function parseJSON(txt){
 const clean=txt.replace(/```json|```/g,'').trim();
 try{return JSON.parse(clean)}catch(e){}
 const a=clean.indexOf('{'),b=clean.lastIndexOf('}');
 if(a<0||b<=a)throw new Error('الرد مش JSON صالح. جرّب تاني');
 return JSON.parse(clean.slice(a,b+1));
}
async function ask(prompt,maxTokens){return polishDeep(parseJSON(await rawCall(prompt,maxTokens)))}

/* ---------- تقسيم المادة الطويلة ---------- */
function plan(t){
 const parts=[];
 for(let i=0;i<t.length;i+=MAXCHARS)parts.push(t.slice(i,i+MAXCHARS));
 if(parts.length<=MAXCHUNKS)return{parts,sampled:false};
 const step=t.length/MAXCHUNKS,sel=[];
 for(let i=0;i<MAXCHUNKS;i++){const s=Math.floor(i*step);sel.push(t.slice(s,s+MAXCHARS))}
 return{parts:sel,sampled:true};
}

/* ---------- الملخص ---------- */
$('#goSum').addEventListener('click',async()=>{
 if(reading){$('#smsg').textContent=TX('استنى لحد ما قراءة الملفات تخلص.','Wait until the files finish reading.');return}
 const t=material();
 if(t.length<30){$('#smsg').textContent='ارفع ملفًا أو الصق نصًا أولًا.';return}
 $('#goSum').disabled=true;$('#smsg').textContent='';
 const bar=progressBox('smsg');
 try{
  const style=$('#lvl').value==='simple'?'بأسلوب مبسط جدًا وجمل قصيرة وكأنك تشرح لطالب مبتدئ':'بشكل مفصل مع أمثلة توضيحية';
  summary=await summarize(t,style,(msg,i,n)=>bar.step(i,n,typeof i18nText==='function'?i18nText(msg):msg,20));
  bar.done(TX('اكتمل التلخيص','Summary ready'));
  renderSummary();try{localStorage.setItem('xs_sum',JSON.stringify(summary))}catch(_){} try{saveState()}catch(_){} $('#smsg').textContent='';show('sum');
 }catch(e){bar.fail();$('#smsg').replaceChildren(h('span',{class:'err'},'حدث خطأ: '+(e.message||e.code||'حاول مرة أخرى')))}
 $('#goSum').disabled=false});

async function summarize(t,style,onProgress){
 const {parts,sampled}=plan(t);
 const out={title:'',overview:'',sections:[],terms:[],tips:[]};
 const seenTerm=new Set(),seenTip=new Set();
 for(let i=0;i<parts.length;i++){
  onProgress('جاري التلخيص'+(parts.length>1?' — جزء '+(i+1)+' من '+parts.length:'')+'...',i,parts.length);
  const partNote=parts.length>1?' دي جزء '+(i+1)+' من '+parts.length+' من المنهج، فلخّص اللي فيها بس.':'';
  const r=await ask('أنت مدرس خبير. لخّص المادة الدراسية التالية '+style+'، وبنفس لغة المادة (العربية تفضيلًا إن كانت مختلطة).'+partNote+' أعد JSON فقط بدون أي نص آخر بالشكل: {"title":"","overview":"فقرة قصيرة","sections":[{"heading":"","points":["",""]}],"terms":[{"term":"","def":""}],"tips":["نصائح للمذاكرة"]}\n\nالمادة:\n'+parts[i],8000);
  if(!out.title&&r.title)out.title=r.title;
  if(r.overview)out.overview+=(out.overview?' ':'')+r.overview;
  (r.sections||[]).forEach(s=>{if(s&&(s.heading||(s.points||[]).length))out.sections.push(s)});
  (r.terms||[]).forEach(x=>{const k=((x&&x.term)||'').trim().toLowerCase();if(k&&!seenTerm.has(k)){seenTerm.add(k);out.terms.push(x)}});
  (r.tips||[]).forEach(x=>{const k=((x||'')+'').trim().toLowerCase();if(k&&!seenTip.has(k)){seenTip.add(k);out.tips.push(x)}});
 }
 if(sampled)out.tips.push('المنهج أطول من إنه يتلخص كله في طلب واحد، فالملخص ده مبني على '+MAXCHUNKS+' أجزاء موزعة على المنهج كله.');
 return out}

function summaryText(){
 const S=summary;if(!S)return '';
 return [S.title||'',S.overview||'',
  ...(S.sections||[]).map((x,i)=>(i+1)+'. '+(x.heading||'')+'\n'+(x.points||[]).map(p=>'- '+p).join('\n')),
  (S.terms||[]).length?'المصطلحات:\n'+(S.terms||[]).map(x=>(x.term||'')+': '+(x.def||'')).join('\n'):'',
  (S.tips||[]).length?'نصائح:\n'+(S.tips||[]).map(p=>'- '+p).join('\n'):''
 ].filter(Boolean).join('\n\n')}
function sourceBase(){
 try{const ks=Object.keys(texts);if(ks.length){const n=ks[0].replace(/\.[^.]+$/,'').trim();if(n)return n}}catch(_){}
 const t=(summary&&summary.title||'').trim();
 return t||'xtra-study';
}
function safeFileName(s){
 return String(s||'').replace(/[\\/:*?"<>|\u0000-\u001f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,60)||'xtra-study';
}
function summaryMarkdown(){
 const S=summary;if(!S)return '';
 const out=['# '+((S.title||'').trim()||PT('الملخص','Summary'))];
 if(S.overview)out.push(S.overview);
 (S.sections||[]).forEach((x,i)=>{
  out.push('## '+(i+1)+'. '+((x&&x.heading)||''));
  ((x&&x.points)||[]).forEach(p=>out.push('- '+p));
 });
 if((S.terms||[]).length){out.push('## '+PT('مصطلحات مهمة','Key terms'));
  (S.terms||[]).forEach(x=>out.push('- **'+((x&&x.term)||'')+'**: '+((x&&x.def)||'')));}
 if((S.tips||[]).length){out.push('## '+PT('نصائح للمذاكرة','Study tips'));
  (S.tips||[]).forEach(p=>out.push('- '+p));}
 out.push('---');out.push('XTRA STUDY');
 return out.join('\n\n')+'\n';
}
function legacyCopy(txt){
 try{
  const ta=document.createElement('textarea');
  ta.value=txt;ta.setAttribute('readonly','');
  /* iOS refuses execCommand copy from a field parked off-screen; it has to be on-screen and tiny */
  ta.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;border:0;padding:0;margin:0';
  document.body.appendChild(ta);
  try{ta.focus()}catch(_){}
  ta.select();try{ta.setSelectionRange(0,txt.length)}catch(_){}
  const ok=document.execCommand('copy');
  ta.remove();return !!ok;
 }catch(_){return false}
}
function copySummary(){
 const txt=summaryText();
 return new Promise(res=>{
  if(navigator.clipboard&&navigator.clipboard.writeText){
   navigator.clipboard.writeText(txt).then(()=>res(true)).catch(()=>res(legacyCopy(txt)));
  }else res(legacyCopy(txt));
 });
}
function isIOS(){try{return /iP(hone|ad|od)/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1)}catch(_){return false}}
/* Save a file. iOS Safari and the WebViews wrapped around it often ignore a blob download and
   open the file in a tab or do nothing at all, so there the share sheet is the route that really
   writes the file (Save to Files). Everything else downloads directly. */
async function saveBlob(blob,name){
 try{
  if(isIOS()&&typeof File==='function'&&navigator.canShare&&navigator.share){
   const file=new File([blob],name,{type:blob.type||'application/octet-stream'});
   if(navigator.canShare({files:[file]})){
    try{await navigator.share({files:[file],title:name});return true}
    catch(e){if(e&&e.name==='AbortError')return false}
   }
  }
 }catch(_){}
 try{
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);a.download=name;a.rel='noopener';
  document.body.appendChild(a);a.click();
  setTimeout(function(){try{URL.revokeObjectURL(a.href)}catch(_){}a.remove()},4000);
  return true;
 }catch(_){return false}
}
async function downloadSummary(){
 if(!summary)return false;
 const md=summaryMarkdown();
 const name=safeFileName(sourceBase())+(LANG==='ar'?' - ملخص.md':' - summary.md');
 const ok=await saveBlob(new Blob([md],{type:'text/markdown;charset=utf-8'}),name);
 if(ok)return true;
 try{
  const w=window.open('','_blank');
  if(w){w.document.write('<pre dir="auto" style="white-space:pre-wrap;font:14px system-ui;padding:16px"></pre>');w.document.querySelector('pre').textContent=md;return true}
 }catch(_){}
 return false;
}
/* which language each screen was last drawn in, so opening it can redraw it */
const SCREEN_LANG={sum:null,exam:null};
function renderSummary(){
 const S=summary,o=$('#sumOut');
 o.replaceChildren(h('div',{},
  h('div',{class:'card',style:'padding:0;overflow:hidden;border:0;box-shadow:none;background:none'},
   h('div',{class:'sumhead'},h('h2',{},S.title||'الملخص'),h('p',{},S.overview||'')),
   (S.sections||[]).map((s,i)=>h('div',{class:'sec'},
     h('h4',{},h('span',{class:'idx'},String(i+1)),s.heading||'جزء '+(i+1)),
     h('ul',{class:'pts'},(s.points||[]).map(p=>h('li',{},p))))),
   S.terms&&S.terms.length?h('div',{class:'card'},h('h3',{style:'margin-top:0'},'مصطلحات مهمة'),
     h('div',{class:'terms'},S.terms.map(x=>h('div',{class:'term'},h('b',{},x.term||''),x.def||'')))):'',
   S.tips&&S.tips.length?h('div',{class:'card'},h('h3',{style:'margin-top:0'},'نصائح للمذاكرة'),
     h('div',{class:'tips'},S.tips.map(p=>h('div',{class:'tip'},h('span',{class:'b'},'✦'),h('span',{},p))))):'',
   h('div',{class:'duo'},
    h('button',{class:'btn ghost',onclick:async e=>{const b=e.currentTarget;const ok=await copySummary();b.textContent=ok?PT('تم النسخ ✓','Copied ✓'):PT('النسخ غير متاح هنا، حدد النص وانسخه يدويًا','Copying is not available here, select the text and copy it');setTimeout(()=>{b.textContent=PT('نسخ الملخص','Copy summary')},1800)}},PT('نسخ الملخص','Copy summary')),
    h('button',{class:'btn ghost',onclick:async e=>{const b=e.currentTarget;const ok=await downloadSummary();if(!ok)return;b.textContent=PT('تم التنزيل ✓','Downloaded ✓');setTimeout(()=>{b.textContent=PT('تنزيل الملخص','Download summary')},1800)}},PT('تنزيل الملخص','Download summary'))),
   h('button',{class:'btn wide',onclick:()=>printKind('summary',false)},'طباعة الملخص'),
   h('button',{class:'btn ghost wide',onclick:()=>downloadKind('summary',false)},'حفظ نسخة للطباعة'),
   h('div',{class:'small',style:'margin:2px 0 6px'},PRINT_HINT),
   h('button',{class:'btn wide',onclick:()=>show('exam')},'اختبر نفسك الآن ←'))));
 SCREEN_LANG.sum=LANG;
}

/* ---------- الامتحان ---------- */
let score=0,done=0,total=0,essayTotal=0,essayScore=0,essayDone=0;
$('#goExam').addEventListener('click',async()=>{
 if(!(await ensureAccess()))return;
 if(reading){$('#emsg').textContent=TX('استنى لحد ما قراءة الملفات تخلص.','Wait until the files finish reading.');return}
 const t=material();
 if(t.length<30){$('#emsg').textContent='ارفع المادة أولًا.';return}
 const counts={tf:Math.max(0,+$('#ntf').value||0),mc:Math.max(0,+$('#nmc').value||0),es:Math.max(0,+$('#nes').value||0)};
 if(counts.tf+counts.mc+counts.es<1){$('#emsg').textContent='اختر عدد الأسئلة.';return}
 $('#goExam').disabled=true;$('#emsg').textContent='';
 const bar=progressBox('emsg');
 try{
  const {questions,sampled}=await buildExam(t,counts,$('#diff').value,(msg,i,n)=>bar.step(i,n,typeof i18nText==='function'?i18nText(msg):msg,20));
  bar.done(TX('الامتحان جاهز','Exam ready'));
  renderExam(questions,sampled,counts);$('#emsg').textContent='';
 }catch(e){bar.fail();$('#emsg').replaceChildren(h('span',{class:'err'},'حدث خطأ: '+(e.message||e.code||'حاول مرة أخرى')))}
 $('#goExam').disabled=false});

function normQ(q){
 if(!q||!q.q)return null;
 let t=String(q.type||'').trim().toLowerCase();
 if(['tf','truefalse','true_false','true/false','boolean'].includes(t))t='tf';
 else if(['mcq','mc','multiple_choice','multiplechoice','choice','multiple-choice'].includes(t))t='mcq';
 else if(['essay','short','long','open','text'].includes(t))t='essay';
 else return null;
 if(t==='mcq'){
  const opts=Array.isArray(q.options)?q.options.filter(o=>String(o||'').trim()):[];
  if(opts.length<2)return null;
  const ans=+q.answer;
  if(!(ans>=0&&ans<opts.length))return null;
  return {type:'mcq',q:q.q,options:opts,answer:ans,explanation:q.explanation||''};
 }
 if(t==='tf')return {type:'tf',q:q.q,answer:(q.answer===true||q.answer==='true'),explanation:q.explanation||''};
 return {type:'essay',q:q.q,answer:q.answer||'',explanation:q.explanation||''};
}
async function buildExam(t,counts,diff,onProgress){
 const {parts,sampled}=plan(t);
 const n=parts.length,all=[];
 for(let i=0;i<n;i++){
  const tf=Math.ceil(counts.tf/n),mc=Math.ceil(counts.mc/n),es=Math.ceil(counts.es/n);
  if(tf+mc+es<1)continue;
  onProgress('جاري إنشاء الامتحان'+(n>1?' — جزء '+(i+1)+' من '+n:'')+'...',i,n);
  const partNote=n>1?' دي جزء '+(i+1)+' من '+n+' من المنهج، فاسأل من اللي فيها بس.':'';
  const r=await ask('أنت مصمم امتحانات جامعية. ضع أسئلة من المادة التالية بمستوى '+diff+' وبنفس لغتها.'+partNote+' العدد المطلوب بالضبط: '+tf+' صح/خطأ، '+mc+' اختيار من متعدد (4 اختيارات)، '+es+' مقالي. أعد JSON فقط: {"questions":[{"type":"tf","q":"","answer":true,"explanation":""},{"type":"mcq","q":"","options":["","","",""],"answer":0,"explanation":""},{"type":"essay","q":"","answer":"إجابة نموذجية","explanation":""}]} حيث answer في mcq هو رقم الاختيار الصحيح بدءًا من 0.\n\nالمادة:\n'+parts[i],8000);
  (r.questions||[]).forEach(q=>{const nq=normQ(q);if(nq){nq.part=i;all.push(nq)}});
 }
 const take=(type,limit)=>{ /* سؤال من كل جزء بالدور */
  const g=[];all.filter(q=>q.type===type).forEach(q=>(g[q.part]=g[q.part]||[]).push(q));
  const lists=g.filter(Boolean),out=[];
  for(let k=0;out.length<limit&&lists.some(l=>k<l.length);k++)lists.forEach(l=>{if(k<l.length&&out.length<limit)out.push(l[k])});
  return out};
 const questions=[...take('tf',counts.tf),...take('mcq',counts.mc),...take('essay',counts.es)];
 if(!questions.length)throw new Error('مفيش أسئلة رجعت من المادة. جرّب تاني');
 return{questions,sampled}}

function TARGETICON(){const d=document.createElementNS('http://www.w3.org/2000/svg','svg');d.setAttribute('width','18');d.setAttribute('height','18');d.setAttribute('viewBox','0 0 24 24');d.setAttribute('fill','none');d.setAttribute('stroke','currentColor');d.setAttribute('stroke-width','1.9');d.setAttribute('stroke-linecap','round');d.style.color='var(--brand)';d.style.flex='0 0 auto';d.innerHTML='<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1" fill="currentColor"/>';return d}
function renderExam(qs,sampled,asked,restore){
 lastExam=qs;lastExamAsked=asked||null;lastExamSampled=!!sampled;
 examAnswers=restore?Object.assign({},restore):{};
 score=0;done=0;total=qs.filter(q=>q.type!=='essay').length;
 essayTotal=qs.filter(q=>q.type==='essay').length;essayScore=0;essayDone=0;
 const valObj=h('span',{class:'val',dir:'ltr'},''),valEssay=h('span',{class:'val'},''),fill=h('i');
 const sc=h('div',{class:'score'},TARGETICON(),valObj,valEssay,h('span',{class:'bar'},fill));
 const advice=h('div',{class:'tip hide'});
 const paint=()=>{
  const all=total+essayTotal;
  fill.style.width=(all?Math.round((done+essayDone)/all*100):0)+'%';
  valObj.style.display=total?'':'none';
  valObj.textContent=total?(score+' / '+total+(done===total?'  ·  '+Math.round(score/total*100)+'%':'')):'';
  if(total&&done===total){
   const pc=Math.round(score/total*100);
   advice.classList.remove('hide');
   advice.textContent=pc>=85?'مستواك قوي. جرّب امتحان بمستوى «صعب» أو روح للمرشدين لبطاقات مراجعة سريعة.':pc>=60?'كويس. ارجع لمصطلحات الملخص وجرّب «مرشد الحفظ» في النقاط اللي غلطت فيها.':'محتاج مراجعة. اقرأ الملخص تاني، واسأل «مرشد الأسئلة» يشرحلك النقط اللي غلطت فيها، وبعدين أعد الامتحان.';
  }
  if(essayTotal){
   valEssay.style.display='';
   valEssay.replaceChildren(document.createTextNode('مقالي '),h('span',{dir:'ltr',style:'display:inline-block'},essayScore+' / '+(essayTotal*10)));
  }else{valEssay.style.display='none';valEssay.replaceChildren()}
 };
 paint();
 const upd=ok=>{done++;if(ok)score++;paint()};
 const TL={tf:'صح / خطأ',mcq:'اختيار من متعدد',essay:'مقالي'};
 const cards=qs.map((q,i)=>{
  const c=h('div',{class:'qcard'},
   h('div',{class:'qhead'},h('span',{class:'qnum'},String(i+1)),h('span',{class:'qtext'},q.q),h('span',{class:'tag '+(q.type==='mcq'?'mcq':q.type)},TL[q.type]||'')));
  const exp=h('div',{class:'exp hide'},q.explanation||'');
  if(q.type==='essay'){
   const ta=h('textarea',{class:'ans',rows:4,placeholder:'اكتب إجابتك هنا...'});
   const ans=h('div',{class:'exp hide'},'الإجابة النموذجية: '+(q.answer||''));
   const fb=h('div',{class:'exp hide'});
   let graded=false;
   const rv=restore?restore[i]:null;
   if(rv&&typeof rv.text==='string')ta.value=rv.text;
   ta.addEventListener('input',function(){examAnswers[i]=Object.assign({},examAnswers[i]||{},{text:ta.value});queueSave()});
   const gb=h('button',{class:'btn',style:'margin-top:10px;margin-inline-end:8px',onclick:async()=>{
    const a=ta.value.trim();
    fb.classList.remove('hide');
    if(a.length<5){fb.textContent='اكتب إجابتك الأول.';return}
    gb.disabled=true;fb.textContent='جاري التصحيح...';
    try{
     const r=await ask('صحّح إجابة الطالب مقارنة بالإجابة النموذجية. أعد JSON فقط: {"score":0,"feedback":"ملاحظات قصيرة","missing":["نقاط ناقصة"]} حيث score من 0 إلى 10.\nالسؤال: '+q.q+'\nالإجابة النموذجية: '+(q.answer||'')+'\nإجابة الطالب: '+a,1500);
     const got=Math.max(0,Math.min(10,Math.round(+r.score||0)));
     if(!graded){essayScore+=got;essayDone++;graded=true}
     fb.textContent='الدرجة: '+got+' / 10 — '+(r.feedback||'')+((r.missing||[]).length?' | ناقص: '+r.missing.join('، '):'');
     paint();gb.textContent='أعد التصحيح';
     examAnswers[i]={text:a,graded:true,score:got,feedback:fb.textContent};saveState();
    }catch(e){fb.textContent='تعذّر التصحيح: '+(e.message||'حاول تاني')}
    gb.disabled=false;
   }},'صحّح إجابتي');
   if(rv&&rv.graded){graded=true;essayScore+=Math.max(0,Math.min(10,+rv.score||0));essayDone++;fb.classList.remove('hide');fb.textContent=rv.feedback||'';gb.textContent='أعد التصحيح'}
   c.append(ta,gb,h('button',{class:'btn ghost',style:'margin-top:10px',onclick:()=>ans.classList.remove('hide')},'اعرض الإجابة النموذجية'),fb,ans);
   return c}
  let opts,right;
  if(q.type==='tf'){opts=['صح','خطأ'];right=q.answer?0:1}
  else{
   if(q._opts&&q._opts.length===q.options.length&&q._right!=null){opts=q._opts.slice();right=q._right}
   else{
    const src=q.options.map((t,k)=>({t,ok:k===+q.answer}));
    for(let k=src.length-1;k>0;k--){const m=Math.floor(Math.random()*(k+1));[src[k],src[m]]=[src[m],src[k]]}
    opts=src.map(x=>x.t);right=src.findIndex(x=>x.ok);
    if(right<0)right=0;
    q._opts=opts;q._right=right;
   }
  }
  let locked=false;
  const bs=opts.map((o,j)=>h('button',{class:'opt',onclick:()=>{
    if(locked)return;locked=true;
    bs.forEach(b=>b.classList.add('locked'));
    if(bs[right]){bs[right].classList.add('ok');const mk=bs[right].querySelector('.mk');if(mk)mk.textContent='✓'}
    if(j!==right){bs[j].classList.add('bad');const mk=bs[j].querySelector('.mk');if(mk)mk.textContent='✕'}
    exp.classList.remove('hide');if(j!==right)exp.append(explainBtn(q,opts[right]));upd(j===right);examAnswers[i]={choice:j};saveState()}},
    h('span',{class:'lt'},letters()[j]||String(j+1)),h('span',{},o),h('span',{class:'mk'})));
  c.append(...bs,exp);
  if(restore&&restore[i]&&restore[i].choice!=null&&bs[restore[i].choice])bs[restore[i].choice].click();
  return c});
 const askedTotal=asked?(asked.tf+asked.mc+asked.es):qs.length;
 const short=askedTotal>qs.length?h('div',{class:'msg'},'رجعت '+qs.length+' سؤال من '+askedTotal+' اللي طلبتهم. جرّب «امتحان جديد» أو قلّل العدد شوية.'):'';
 const note=sampled?h('div',{class:'msg'},'المنهج طويل، فالأسئلة دي متوزعة على أجزاء من المنهج كله مش من أوله بس.'):'';
 $('#examOut').replaceChildren(sc,advice,short,note,...cards,h('button',{class:'btn ghost wide',onclick:()=>$('#goExam').click()},'امتحان جديد'),
  h('button',{class:'btn wide',onclick:()=>printKind('exam',false)},'طباعة الأسئلة'),
  h('button',{class:'btn wide',onclick:()=>printKind('exam',true)},'طباعة + مفتاح الإجابة'),
  h('button',{class:'btn ghost wide',onclick:()=>downloadKind('exam',false)},'حفظ نسخة للطباعة'),
  h('div',{class:'small',style:'margin:2px 0 6px'},PRINT_HINT));
 paint();saveState();
 SCREEN_LANG.exam=LANG;
}

/* ===== المرشدون ===== */
const GUIDES={
 up:'أهلًا! ارفع ملف المنهج أو الصق النص، واضغط «لخّص المحتوى». المنهج الطويل بيتقسم على أجزاء تلقائيًا.',
 sum:'اقرأ الملخص وركّز على المصطلحات. بعدها اختبر نفسك، أو روح للمرشدين لخطة مذاكرة وبطاقات مراجعة.',
 exam:'ابدأ بمستوى سهل أو متوسط. لو غلطت في سؤال اضغط «اشرحلي أكتر». حاول تحل المقالي بإيدك قبل ما تشوف الإجابة النموذجية.',
 mentor:'ابدأ بمرشد التنظيم لو الامتحان قريب، ومرشد المراجعة قبل الامتحان بيوم، ومرشد الأسئلة لأي نقطة مش مفهومة.'};
function showGuides(force){
 Object.keys(GUIDES).forEach(k=>{
  const sec=$('#'+k);if(!sec)return;
  const old=sec.querySelector('.guide');if(old)old.remove();
  if(!force&&localStorage.getItem('xs_g_'+k))return;
  const x=h('button',{class:'x','aria-label':'إغلاق',onclick:e=>{localStorage.setItem('xs_g_'+k,'1');e.currentTarget.parentNode.remove()}},'✕');
  sec.prepend(h('div',{class:'guide'},h('span',{},GUIDES[k]),x));
 });
}
const helpBtn=$('#help');
if(helpBtn)helpBtn.addEventListener('click',()=>{Object.keys(GUIDES).forEach(k=>localStorage.removeItem('xs_g_'+k));showGuides(true);window.scrollTo({top:0,behavior:'smooth'})});
showGuides(false);

function explainBtn(q,rightText){
 const out=h('div',{class:'exp',hidden:''});
 const b=h('button',{class:'btn ghost',style:'margin-top:8px',onclick:async()=>{
  b.disabled=true;out.hidden=false;out.textContent='جاري الشرح...';
  try{out.textContent=await rawCall('أنت مرشد دراسي. اشرح ببساطة وبنفس لغة السؤال ليه الإجابة الصحيحة هي "'+rightText+'" في السؤال: '+q.q+'\nمع تشبيه أو مثال قصير، وبدون مقدمات.',800)}
  catch(e){out.textContent='تعذّر الشرح: '+(e.message||'')}
  b.disabled=false;
 }},'اشرحلي أكتر');
 return h('div',{},b,out);
}

function MICON(k){
 const d=document.createElementNS('http://www.w3.org/2000/svg','svg');
 d.setAttribute('width','20');d.setAttribute('height','20');d.setAttribute('viewBox','0 0 24 24');
 d.setAttribute('fill','none');d.setAttribute('stroke','currentColor');d.setAttribute('stroke-width','1.8');
 d.setAttribute('stroke-linecap','round');d.setAttribute('stroke-linejoin','round');
 d.style.color='var(--c,var(--brand))';d.style.marginBottom='4px';
 const P={
  chat:'<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.8-.8L3 21l1.9-4.2A8.4 8.4 0 0 1 12 3.1a8.4 8.4 0 0 1 9 8.4z"/>',
  plan:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 11h18"/>',
  cards:'<rect x="3" y="7" width="13" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/>',
  mem:'<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5.9 1.2.9 2h5.4c0-.8.3-1.5.9-2A6 6 0 0 0 12 3z"/>',
  focus:'<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1" fill="currentColor"/>'
 };
 d.innerHTML=P[k]||P.chat;return d;
}
const MENTORS=[
 {id:'chat',ico:'chat',name:'مرشد الأسئلة',d:'اسأل أي سؤال في المادة'},
 {id:'plan',ico:'plan',name:'مرشد التنظيم',d:'خطة مذاكرة يومية'},
 {id:'cards',ico:'cards',name:'مرشد المراجعة',d:'بطاقات فلاش للحفظ'},
 {id:'mem',ico:'mem',name:'مرشد الحفظ',d:'حيل وتشبيهات تسهّل الحفظ'},
 {id:'focus',ico:'focus',name:'مرشد الامتحان',d:'أهم النقاط والأسئلة المتوقعة'}];
const mg=$('#mgrid');
if(mg)mg.replaceChildren(...MENTORS.map(m=>h('button',{class:'mbtn',onclick:()=>openMentor(m.id)},h('span',{class:'mi'},MICON(m.ico)),h('b',{},m.name),h('span',{class:'small'},m.d))));

function mentorMaterial(){
 const {parts}=plan(material());
 const used=parts.slice(0,2);
 const all=used.join('\n\n');
 return{text:all.slice(0,170000),truncated:parts.length>2||all.length>170000,total:parts.length};
}
const LN=' وبنفس لغة المادة.';

function runGen(title,prompt,render){
 const out=$('#mres');
 out.replaceChildren(h('div',{class:'card msg'},h('span',{class:'spin'}),'جاري التحضير...'));
 ask(prompt,6000).then(r=>out.replaceChildren(h('div',{class:'card'},h('h3',{},title),render(r))))
  .catch(e=>out.replaceChildren(h('div',{class:'card err'},'حدث خطأ: '+(e.message||'حاول مرة أخرى'))));
}

async function openMentor(id){
 if(!(await ensureAccess()))return;
 $('#mres').replaceChildren();$('#mui').replaceChildren();
 if(material().length<30){
  $('#mui').replaceChildren(h('div',{class:'card empty'},h('b',{},'محتاج مادة الأول'),'ارفع ملف أو الصق نص في الخطوة 1 عشان المرشد يشتغل عليها.'));
  return;
 }
 const M=mentorMaterial();
 const note=M.truncated?h('div',{class:'msg'},'المرشد شايف أول جزأين من المنهج ('+M.total+' أجزاء في الإجمالي).'):'';
 if(id==='chat')return chatUI(M,note);
 if(id==='plan'){
  const d=h('input',{type:'number',class:'num',value:'7',min:'1',max:'60'});
  const hr=h('input',{type:'number',class:'num',value:'2',min:'1',max:'12'});
  $('#mui').replaceChildren(h('div',{class:'card'},h('h3',{},'مرشد التنظيم'),note,h('div',{class:'row'},
   h('div',{},h('label',{class:'fld'},'عدد الأيام المتاحة'),d),
   h('div',{},h('label',{class:'fld'},'ساعات المذاكرة يوميًا'),hr),
   h('button',{class:'btn',onclick:()=>runGen('خطة المذاكرة',
    'ضع خطة مذاكرة لمدة '+(+d.value||7)+' يوم بمعدل '+(+hr.value||2)+' ساعة يوميًا للمادة التالية، وتنتهي بمراجعة وامتحان تجريبي،'+LN+' أعد JSON فقط: {"days":[{"day":1,"focus":"","tasks":["",""]}],"tips":[""]}\n\nالمادة:\n'+M.text,
    r=>h('div',{},(r.days||[]).map(x=>h('div',{class:'sec'},h('h4',{},'اليوم '+x.day+': '+(x.focus||'')),h('ul',{},(x.tasks||[]).map(t=>h('li',{},t))))),(r.tips||[]).map(t=>h('div',{class:'tip'},'✦ ',t))))},'أنشئ الخطة'))));
  return;
 }
 const G={
  cards:['مرشد المراجعة','اعمل 12 بطاقة مراجعة (سؤال قصير على الوجه وإجابة موجزة على الخلف) لأهم نقاط المادة التالية،'+LN+' أعد JSON فقط: {"cards":[{"front":"","back":""}]}',
   r=>h('div',{},h('div',{class:'msg'},'اضغط على البطاقة عشان تشوف الإجابة.'),(r.cards||[]).map(c=>{const b=h('button',{class:'fcard',onclick:()=>{b.lastChild.hidden=!b.lastChild.hidden}},h('b',{},c.front||''),h('span',{class:'back',hidden:''},c.back||''));return b}))],
  mem:['مرشد الحفظ','اختر أصعب 8 نقاط في المادة التالية على الحفظ، واعمل لكل نقطة حيلة حفظ (اختصار أو تشبيه أو قصة قصيرة) تسهّل تذكرها،'+LN+' أعد JSON فقط: {"items":[{"topic":"","trick":""}]}',
   r=>h('div',{},(r.items||[]).map(x=>h('div',{class:'sec'},h('h4',{},x.topic||''),h('div',{style:'font-size:14.5px;color:var(--ink2)'},x.trick||''))))],
  focus:['مرشد الامتحان','حدد أهم 8 نقاط في المادة التالية بتتكرر في الامتحانات، وفسّر ليه مهمة، واقترح 6 أسئلة متوقعة،'+LN+' أعد JSON فقط: {"points":[{"point":"","why":""}],"expected":[""]}',
   r=>h('div',{},(r.points||[]).map(x=>h('div',{class:'sec'},h('h4',{},x.point||''),h('div',{style:'font-size:14px;color:var(--ink2)'},x.why||''))),h('h3',{style:'margin-top:14px'},'أسئلة متوقعة'),h('ul',{},(r.expected||[]).map(q=>h('li',{},q))))]};
 const g=G[id];if(!g)return;
 $('#mui').replaceChildren(note);
 runGen(g[0],g[1]+'\n\nالمادة:\n'+M.text,g[2]);
}

function chatUI(M,note){
 const hist=[],log=h('div',{class:'chatlog'});
 const inp=h('input',{type:'text',placeholder:'اكتب سؤالك عن المادة...'});
 const send=h('button',{class:'btn'},'إرسال');
 const add=(w,t)=>{const m=h('div',{class:'bub '+w},t);log.append(m);log.scrollTop=log.scrollHeight;return m};
 add('bot','أنا مرشدك الدراسي. اسألني عن أي حاجة في المادة، أو قولي «اشرحلي ببساطة» لأي نقطة.');
 const go=async()=>{
  const q=inp.value.trim();if(!q)return;
  inp.value='';add('me',q);const w=add('bot','...');send.disabled=true;
  try{
   const a=await rawCall('أنت مرشد دراسي ودود وصبور. جاوب من المادة التالية فقط، ببساطة وبأمثلة، وبنفس لغة السؤال. لو الإجابة مش في المادة قول كده بصراحة.\n\nالمادة:\n'+M.text+'\n\nالمحادثة:\n'+hist.map(x=>x.r+': '+x.t).join('\n')+'\nالطالب: '+q,1500);
   w.textContent=a;hist.push({r:'الطالب',t:q},{r:'المرشد',t:a});if(hist.length>12)hist.splice(0,2);
  }catch(e){w.textContent='تعذّر الرد: '+(e.message||'')}
  send.disabled=false;
 };
 send.onclick=go;
 inp.addEventListener('keydown',e=>{if(e.key==='Enter')go()});
 $('#mui').replaceChildren(h('div',{class:'card'},h('h3',{},'مرشد الأسئلة'),note,log,h('div',{class:'chatrow'},inp,send)));
}

try{const saved=localStorage.getItem('xs_sum');if(saved){summary=JSON.parse(saved);renderSummary()}}catch(_){}

/* ---------- اشتراك Pi ---------- */
let PAY={paywall:false,paymentsReady:false,storeReady:false,sandbox:false,tiers:[]};
let ENT=null, PI_AUTH=null;
function subMsg(t){const el=$('#subMsg');if(el)el.textContent=t||''}
function fmtDate(d){try{const en=(function(){try{return localStorage.getItem('xs_lang')==='en'}catch(_){return false}})();const dt=new Date(d);return en?dt.toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric'}):arDate(dt)}catch(_){return ''}}
function renderTiers(){
 const row=$('#tierRow');if(!row)return;
 row.replaceChildren();
 const names={day:'يوم',week:'أسبوع',month:'شهر'};
 (PAY.tiers||[]).forEach(t=>{
  row.append(h('button',{class:'btn',style:'flex:1;min-width:120px',onclick:()=>subscribe(t.key)},(names[t.key]||t.key)+' · '+t.amount+' Pi'));
 });
}
function paintSub(){
 const el=$('#subStatus');if(!el)return;
 if(!PAY.paymentsReady){el.textContent='الاشتراك مش متاح دلوقتي. التطبيق شغّال عادي بالمجان.';return}
 if(ENT&&ENT.active){el.textContent='اشتراكك شغّال لحد '+fmtDate(ENT.expiresAt)+'.';return}
 if(ENT&&ENT.expiresAt){el.textContent='اشتراكك خلص في '+fmtDate(ENT.expiresAt)+'. جدّده من الباقات تحت.';return}
 el.textContent='اختار باقة عشان تفعّل الاشتراك. الدفع بيتم بـ Pi جوه متصفح Pi.';
}
function inPi(){return typeof window.Pi!=='undefined'&&!!window.Pi.createPayment}
async function ensurePi(){
 if(inPi())return true;
 await new Promise(res=>{const sc=document.createElement('script');sc.src='https://sdk.minepi.com/pi-sdk.js';sc.onload=()=>res();sc.onerror=()=>res();document.head.appendChild(sc)});
 if(!inPi())return false;
 try{await Pi.init({version:'2.0',sandbox:!!PAY.sandbox});return true}catch(_){return false}
}
async function ensureAuth(){
 if(PI_AUTH)return PI_AUTH;
 if(!(await ensurePi()))return null;
 try{
  let pending=null;
  PI_AUTH=await Pi.authenticate(['username','payments'],p=>{pending=p});
  if(pending&&pending.identifier&&pending.transaction&&pending.transaction.txid){
   try{await completeOnServer(pending.identifier,pending.transaction.txid);ENT=null}
   catch(e){subMsg(e.message)}
  }
  return PI_AUTH;
 }catch(_){return null}
}
async function postJson(url,body){
 const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 const d=await r.json().catch(()=>({}));
 if(!r.ok)throw new Error((d.error&&d.error.message)||('فشل الطلب ('+r.status+')'));
 return d;
}
function completeOnServer(paymentId,txid){
 return postJson('/api/pi/complete',{paymentId:paymentId,txid:txid,accessToken:PI_AUTH&&PI_AUTH.accessToken});
}
async function subscribe(tierKey){
 const t=(PAY.tiers||[]).find(x=>x.key===tierKey);
 if(!t){subMsg('الباقة دي مش متاحة.');return}
 if(!PAY.paymentsReady){subMsg('الدفع مش متاح دلوقتي.');return}
 const a=await ensureAuth();
 if(!a){subMsg('الدفع بيشتغل جوه متصفح Pi بس. افتح التطبيق من Pi Browser وجرّب تاني.');return}
 subMsg('بنفتح صفحة الدفع...');
 try{
  await new Promise((resolve,reject)=>{
   try{
    Pi.createPayment({amount:t.amount,memo:t.memo,metadata:{tier:t.key}},{
     onReadyForServerApproval:async(pid)=>{try{await postJson('/api/pi/approve',{paymentId:pid,accessToken:a.accessToken})}catch(e){reject(e)}},
     onReadyForServerCompletion:async(pid,txid)=>{try{const d=await completeOnServer(pid,txid);resolve(d)}catch(e){reject(e)}},
     onCancel:()=>reject(new Error('cancel')),
     onError:(e)=>reject(e)
    });
   }catch(e){reject(e)}
  });
  ENT=null;
  const me=await postJson('/api/pi/me',{accessToken:a.accessToken});
  ENT=me.entitlement||{active:false};
  paintSub();
  subMsg(ENT.active?'تم التفعيل. بالتوفيق في المذاكرة.':'الدفعة تمت، بس التفعيل محتاج لحظة. حدّث الصفحة.');
 }catch(e){
  subMsg(e&&e.message==='cancel'?'الدفعة اتلغت.':(e&&e.message)||'حصلت مشكلة في الدفع. جرّب تاني.');
 }
}
async function entitlement(){
 if(ENT)return ENT;
 if(!PAY.paymentsReady)return ENT={active:false};
 const a=await ensureAuth();
 if(!a)return ENT={active:false};
 try{const d=await postJson('/api/pi/me',{accessToken:a.accessToken});ENT=d.entitlement||{active:false}}catch(_){ENT={active:false}}
 return ENT;
}
/* البوابة: مكان واحد بس. لو PAYWALL_ENABLED مش متظبط، كل حاجة زي ما هي. */
async function ensureAccess(){
 if(!PAY.paywall)return true;
 /* ضيف من غير حساب: كل حاجة متاحة له، ومفيش بوابة اشتراك عليه */
 if(typeof window.__isGuest==='function'&&window.__isGuest())return true;
 const e=await entitlement();
 if(e&&e.active)return true;
 const card=$('#subCard');if(card)card.scrollIntoView({behavior:'smooth',block:'center'});
 subMsg('محتاج اشتراك نشط. اختار باقة تحت.');
 return false;
}
async function loadConfig(){
 try{const r=await fetch('/api/pi/config');if(r.ok)PAY=await r.json()}catch(_){}
 renderTiers();paintSub();
}
loadConfig();
/* ---------- اللغة: عربي / English ---------- */
const I18N_EN={
/* header + hero */
'من منهجك لملخص وامتحان في دقايق':'From your syllabus to a summary and an exam, in minutes',
'ارفع المحاضرات أو الكتاب، خد ملخص مرتب بالمصطلحات، وامتحن نفسك بأسئلة على مقاس المنهج.':'Upload your lectures or textbook, get a tidy summary with key terms, and test yourself with questions built from your material.',
'ملخص مبسط أو مفصل':'Simple or detailed summary',
'صح/خطأ · اختيار · مقالي':'True/false · MCQ · Essay',
'دليل الاستخدام':'How to use',
'XTRA STUDY — لخّص منهجك وامتحن نفسك':'XTRA STUDY — summarise your syllabus and test yourself',
/* nav */
'الرفع':'Upload','الملخص':'Summary','الامتحان':'Exam','المرشدون':'Mentors',
/* upload card */
'الخطوة ١':'Step 1','الخطوة ٣':'Step 3','الخطوة 4':'Step 4','الخطوة ٢':'Step 2',
'ارفع مادة المذاكرة':'Upload your study material',
'اضغط لرفع الملفات أو اسحبها هنا':'Tap to upload files, or drop them here',
'أو الصق نص المنهج هنا':'Or paste your material here',
'الصق المحتوى الدراسي...':'Paste your study content...',
/* settings card */
'الإعداد':'Settings','أسلوب التلخيص':'Summary style',
'التطبيق شغّال على طول من غير أي مفتاح. الخانة اللي تحت اختيارية بس لو حابب تستخدم مفتاحك الخاص بدل مفتاح التطبيق.':'The app works straight away with no key. The field below is optional, only if you want to use your own key instead of the app key.',
'إعدادات متقدمة (اختياري)':'Advanced settings (optional)',
'مفتاح Anthropic API خاص بك (اختياري، يتحفظ على جهازك فقط)':'Your own Anthropic API key (optional, stored only on your device)',
'مسح المفتاح المحفوظ':'Clear the saved key',
'مبسط جدًا (للمراجعة السريعة)':'Very simple (quick revision)',
'مفصّل مع أمثلة':'Detailed, with examples',
'لخّص المحتوى':'Summarise',
/* subscription card */
'الاشتراك':'Subscription','فعّل XTRA STUDY بـ Pi':'Activate XTRA STUDY with Pi',
'بنجهّز حالة الاشتراك...':'Checking your subscription...',
'الاشتراك مش متاح دلوقتي. التطبيق شغّال عادي بالمجان.':'Subscriptions are not available right now. The app works normally and free.',
'اختار باقة عشان تفعّل الاشتراك. الدفع بيتم بـ Pi جوه متصفح Pi.':'Pick a plan to activate. Payment is in Pi, inside the Pi Browser.',
'يوم':'Day','أسبوع':'Week','شهر':'Month',
'اشتراكك شغّال لحد ':'Your subscription runs until ',
'اشتراكك خلص في ':'Your subscription ended on ',
'. جدّده من الباقات تحت.':'. Renew from the plans below.',
'الدفع مش متاح دلوقتي.':'Payment is not available right now.',
'الدفع بيشتغل جوه متصفح Pi بس. افتح التطبيق من Pi Browser وجرّب تاني.':'Payment only works inside the Pi Browser. Open the app there and try again.',
'الباقة دي مش متاحة.':'That plan is not available.',
'بنفتح صفحة الدفع...':'Opening the payment sheet...',
'الدفعة اتلغت.':'Payment cancelled.',
'الدفعة تمت، بس التفعيل محتاج لحظة. حدّث الصفحة.':'Payment went through, activation needs a moment. Refresh the page.',
'تم التفعيل. بالتوفيق في المذاكرة.':'Activated. Good luck with your studying.',
'محتاج اشتراك نشط. اختار باقة تحت.':'You need an active subscription. Pick a plan below.',
/* summary + empty states */
'لسه مفيش ملخص':'No summary yet',
'ارفع ملف أو الصق نص في الخطوة الأولى، واضغط «لخّص المحتوى».':'Upload a file or paste text in step one, then tap "Summarise".',
'نسخ الملخص':'Copy summary','تم النسخ ✓':'Copied ✓',
'تنزيل الملخص':'Download summary','تم التنزيل ✓':'Downloaded ✓',
'النسخ غير متاح هنا، حدد النص وانسخه يدويًا':'Copy is not available here. Select the text and copy it manually.',
'طباعة الملخص':'Print summary','حفظ نسخة للطباعة':'Save a printable copy',
'اختبر نفسك الآن ←':'Test yourself now →',
'مصطلحات مهمة':'Key terms','نصائح للمذاكرة':'Study tips',
/* exam card */
'اعمل امتحان لنفسك':'Set yourself an exam',
'صح / خطأ':'True / false','اختيار من متعدد':'Multiple choice','مقالي':'Essay',
'الصعوبة':'Difficulty','سهل':'Easy','متوسط':'Medium','صعب':'Hard',
'أنشئ الامتحان':'Create the exam','امتحان جديد':'New exam',
'اختر عدد الأسئلة.':'Choose how many questions.',
'ارفع المادة أولًا.':'Upload your material first.',
'جاري إنشاء الامتحان...':'Creating the exam...',
'طباعة الأسئلة':'Print questions','طباعة + مفتاح الإجابة':'Print + answer key',
'اعرض الإجابة النموذجية':'Show the model answer','صحّح إجابتي':'Grade my answer',
'أعد التصحيح':'Grade again','اكتب إجابتك هنا...':'Write your answer here...',
'اكتب إجابتك الأول.':'Write your answer first.','جاري التصحيح...':'Grading...',
'الإجابة النموذجية: ':'Model answer: ','الدرجة: ':'Score: ',' | ناقص: ':' | Missing: ',
'اشرحلي أكتر':'Explain more',
'ابدأ بمستوى سهل أو متوسط. لو غلطت في سؤال اضغط «اشرحلي أكتر». حاول تحل المقالي بإيدك قبل ما تشوف الإجابة النموذجية.':'Start easy or medium. If you get one wrong, tap "Explain more". Try the essay with your own words before reading the model answer.',
'المنهج طويل، فالأسئلة دي متوزعة على أجزاء من المنهج كله مش من أوله بس.':'Your material is long, so these questions cover parts from across the whole syllabus, not only the start.',
/* mentors */
'مرشدو المذاكرة':'Study mentors',
'اختار المرشد اللي محتاجه، وكلهم بيشتغلوا على المادة اللي رفعتها.':'Pick the mentor you need. They all work on the material you uploaded.',
'مرشد الأسئلة':'Question mentor','اسأل أي سؤال في المادة':'Ask anything about the material',
'مرشد التنظيم':'Planning mentor','خطة مذاكرة يومية':'A daily study plan',
'مرشد المراجعة':'Revision mentor','بطاقات فلاش للحفظ':'Flash cards for memory',
'مرشد الحفظ':'Memory mentor','حيل وتشبيهات تسهّل الحفظ':'Tricks and analogies that make it stick',
'مرشد الامتحان':'Exam mentor','أهم النقاط والأسئلة المتوقعة':'Key points and expected questions',
'أنشئ الخطة':'Build the plan','أسئلة متوقعة':'Expected questions',
'ارفع ملف أو الصق نص في الخطوة 1 عشان المرشد يشتغل عليها.':'Upload a file or paste text in step 1 so the mentor has something to work on.',
'محتاج مادة الأول':'You need material first',
'ابدأ بمرشد التنظيم لو الامتحان قريب، ومرشد المراجعة قبل الامتحان بيوم، ومرشد الأسئلة لأي نقطة مش مفهومة.':'Start with the planning mentor if the exam is close, the revision mentor the day before, and the question mentor for anything unclear.',
'أنا مرشدك الدراسي. اسألني عن أي حاجة في المادة، أو قولي «اشرحلي ببساطة» لأي نقطة.':'I am your study mentor. Ask me anything about the material, or say "explain simply" for any point.',
'اكتب سؤالك عن المادة...':'Type your question about the material...','إرسال':'Send',
'اضغط على البطاقة عشان تشوف الإجابة.':'Tap a card to reveal the answer.',
'اقرأ الملخص وركّز على المصطلحات. بعدها اختبر نفسك، أو روح للمرشدين لخطة مذاكرة وبطاقات مراجعة.':'Read the summary and focus on the terms. Then test yourself, or go to the mentors for a study plan and revision cards.',
/* hints + print */
'زر الطباعة بيفتح معاينة الطباعة في المتصفح. لو مش شغال عندك، استخدم «حفظ نسخة للطباعة».':'The print button opens your browser print dialog. If that does not work, use "Save a printable copy".',
'الطباعة جوه متصفح Pi ممكن ما تفتحش. لو زر الطباعة عمل حاجة غريبة، استخدم «حفظ نسخة للطباعة» وافتح الملف في متصفح الجهاز واطبع منه.':'Printing inside the Pi Browser may not open. If the print button misbehaves, use "Save a printable copy", open the file in your phone browser and print from there.',
'مفيش حاجة جاهزة للطباعة لسه.':'There is nothing ready to print yet.',
'ملخص مذاكرة — XTRA STUDY':'Study summary — XTRA STUDY',
'امتحان — XTRA STUDY':'Exam — XTRA STUDY',
'امتحان XTRA STUDY':'XTRA STUDY exam',
'مفتاح الإجابة':'Answer key','الإجابات والشرح':'Answers and explanations',
'ملخص مذاكرة':'Study summary','عدد الأسئلة: ':'Questions: ',
'الاسم: ..............................   ·   اكتب إجابتك في المكان المخصص، واقرأ السؤال كامل قبل ما تجاوب.':'Name: ..............................   ·   Write your answer in the space provided, and read each question fully before answering.',
'لو مفيش طباعة، افتح الملف ده في متصفح الجهاز واطبع منه.':'If printing does not open, open this file in your phone browser and print from there.',
'طباعة':'Print',
/* footer */
'XTRA STUDY · مذاكرة أذكى، مش أطول':'XTRA STUDY · smarter studying, not longer',
'سياسة الخصوصية':'Privacy policy','شروط الاستخدام':'Terms of use',
/* messages */
'أهلًا! ارفع ملف المنهج أو الصق النص، واضغط «لخّص المحتوى». المنهج الطويل بيتقسم على أجزاء تلقائيًا.':'Welcome. Upload your material or paste the text, then tap "Summarise". Long material is split into parts automatically.',
'إغلاق':'Close',
'تعذّر: ':'Failed: ','تعذّر الرد: ':'Reply failed: ','تعذّر التصحيح: ':'Grading failed: ','تعذّر الشرح: ':'Explanation failed: ',
'الرد مش JSON صالح. جرّب تاني':'The reply was not valid JSON. Try again.',
'الرد اتقطع قبل ما يخلص. قلّل عدد الأسئلة أو المادة وجرّب تاني':'The reply was cut off. Ask for fewer questions or less material, then try again.',
'الخدمة مزدحمة دلوقتي (حد مجاني محدود). استنى نص دقيقة وجرّب تاني.':'The service is busy right now (free tier limit). Wait about half a minute and try again.',
'الطلبات كتير من نفس الجهاز. استنى شوية وجرّب تاني.':'Too many requests from this device. Wait a moment and try again.',
'المحتوى أطول من الحد المسموح. قسّمه وجرّب تاني.':'The content is longer than the limit. Split it and try again.',
'مفيش محتوى في الطلب.':'The request had no content.',
'المحتوى اترفض من الموديل. جرّب نص تاني أو قسّمه.':'The model refused this content. Try different text, or split it.',
'مفيش رد من الموديل. جرّب تاني.':'No reply from the model. Try again.',
'مش قادر أوصل لخدمة الذكاء الاصطناعي. جرّب تاني.':'Could not reach the AI service. Try again.',
'الخدمة بطيئة دلوقتي. جرّب تاني بعد شوية.':'The service is slow right now. Try again shortly.',
'الخدمة مشغولة دلوقتي. جرّب تاني بعد شوية.':'The service is busy right now. Try again shortly.',
'مفتاح الخدمة مش متظبط على السيرفر.':'The service key is not configured on the server.',
'مفتاح الخدمة مش مقبول على السيرفر.':'The service key was rejected by the server.',
'مفيش رد من الموديل. جرّب تاني':'No reply from the model. Try again',
'محتاج اشتراك نشط عشان تستخدم المذاكرة.':'You need an active subscription to use this.'
};

Object.assign(I18N_EN,{
'صح':'True','خطأ':'False',
'لو استخدمت مفتاحك، النص بيتبعت لـ Anthropic بدل Google.':'With your own key, your text goes to Anthropic instead of Google.',
'امتحان XTRA STUDY':'XTRA STUDY exam',
'مفتاح الإجابة':'Answer key',
'الإجابات والشرح':'Answers and explanations',
'امتحان جديد':'New exam',
'اعرض الإجابة النموذجية':'Show the model answer',
'صحّح إجابتي':'Mark my answer',
'مفيش حاجة جاهزة للطباعة لسه.':'Nothing is ready to print yet.',
'تعذّر التصحيح: ':'Could not mark it: ',
'حدث خطأ: ':'Something went wrong: ',
'الاسم: ':'Name: ',
'اكتب إجابتك في المكان المخصص، واقرأ السؤال كامل قبل ما تجاوب.':'Write your answer in the space provided, and read each question fully before answering.','جاري التلخيص...':'Summarising…','جاري التلخيص':'Summarising','جاري إنشاء الامتحان':'Building the exam','جاري التحضير...':'Getting ready…','جاري الشرح...':'Explaining…','جاري قراءة':'Reading','ارفع ملفًا أو الصق نصًا أولًا.':'Upload a file or paste some text first.','مفيش أسئلة رجعت من المادة. جرّب تاني':'No questions came back from the material. Try again','حاول مرة أخرى':'try again','حاول تاني':'try again','فشل الطلب (':'Request failed (','تعذّر الرد:':'No reply: ','تعذّر الشرح:':'Could not explain it: ','تعذّر:':'Could not: ','حصلت مشكلة في الدفع. جرّب تاني.':'Something went wrong with the payment. Try again.','صيغة غير مدعومة، حوّلها لـ PDF أو TXT الأول':'Unsupported format. Convert it to PDF or TXT first','مكتبة قراءة PDF مش محمّلة، اتأكد من الإنترنت وجرّب تاني':'The PDF reader library did not load. Check your connection and try again','مكتبة قراءة Word مش محمّلة، اتأكد من الإنترنت وجرّب تاني':'The Word reader library did not load. Check your connection and try again','مكتبة قراءة PowerPoint مش محمّلة، اتأكد من الإنترنت وجرّب تاني':'The PowerPoint reader library did not load. Check your connection and try again','مفيش نص قابل للقراءة، لو الملف صورة ممسوحة لازم OCR الأول':'No readable text. If the file is a scanned image it needs OCR first','ملخص المادة':'Study summary','مصطلحات مهمة':'Key terms','نصائح للمذاكرة':'Study tips','الإجابة النموذجية:':'Model answer: ','الدرجة:':'Score: ','ناقص:':'Missing: ','نقاط ناقصة':'Missing points','الطالب':'Student','اليوم':'Day','عدد الأسئلة:':'Number of questions:','عدد الأيام المتاحة':'Days available','ساعات المذاكرة يوميًا':'Study hours per day','الصعوبة':'Difficulty','مبسط جدًا (للمراجعة السريعة)':'Very simple (quick revision)','خطة المذاكرة':'Study plan','الإجابة:':'Answer: ','كويس. ارجع لمصطلحات الملخص وجرّب «مرشد الحفظ» في النقاط اللي غلطت فيها.':'Good. Go back to the summary key terms and try the memory mentor on the points you missed.','مستواك قوي. جرّب امتحان بمستوى «صعب» أو روح للمرشدين لبطاقات مراجعة سريعة.':'Strong level. Try an exam at "hard" level, or go to the mentors for quick revision cards.','محتاج مراجعة. اقرأ الملخص تاني، واسأل «مرشد الأسئلة» يشرحلك النقط اللي غلطت فيها، وبعدين أعد الامتحان.':'A review pass would help. Read the summary again, ask the question mentor to explain the points you missed, then retake the exam.'
});
function PT(ar,en){return LANG==='ar'?ar:en}
function trOpt(o){if(LANG==='ar')return o;return o==='صح'?'True':o==='خطأ'?'False':o}
document.addEventListener('DOMContentLoaded',function(){
 try{var _t=window.todayAr;if(typeof _t==='function'){window.todayAr=function(){if(LANG==='en'){var d=new Date();return d.getDate()+' '+d.toLocaleDateString('en-GB',{month:'long'})+' '+d.getFullYear()}return _t.apply(null,arguments)}}}catch(_){}
});
/* patterns for sentences with numbers inside */
const I18N_PATTERNS=[
 [/^صفحة (\d+) من (\d+)$/,'Page $1 of $2'],
 [/^رجعت (\d+) سؤال من (\d+) اللي طلبتهم\. جرّب «امتحان جديد» أو قلّل العدد شوية\.$/,'$1 of the $2 questions came back. Try "New exam" or ask for fewer.'],
 [/^المرشد شايف أول جزأين من المنهج \((\d+) أجزاء في الإجمالي\)\.$/,'The mentor sees the first two parts of your material ($1 parts in total).'],
 [/^المنهج أطول من إنه يتلخص كله في طلب واحد، فالملخص ده مبني على (\d+) أجزاء موزعة على المنهج كله\.$/,'The material is too long to summarise in one request, so this summary is built from $1 parts spread across the whole syllabus.'],
 [/^الأسئلة دي متوزعة على (\d+) أجزاء من المنهج كله مش من أوله بس\.$/,'These questions are spread across $1 parts of the whole syllabus, not just the start.'],
 [/^(\d+) يوم بمعدل /,'$1 days at '],
 [/^(يوم|أسبوع|شهر) · /,function(m,a){return ({'يوم':'Day','أسبوع':'Week','شهر':'Month'})[a]+' · '}],
 [/^اشتراكك شغّال لحد (.+)$/,'Your subscription is active until $1.'],
 [/^اشتراكك خلص في (.+)$/,'Your subscription ended on $1. Renew from the plans below.'],
 [/^اختار باقة عشان تفعّل الاشتراك\. الدفع بيتم بـ Pi جوه متصفح Pi\.$/,'Pick a plan to turn the subscription on. Payment happens in Pi inside the Pi Browser.'],
 [/^من (\d+) سؤال$/,'of $1 questions'],
 [/^حدث خطأ: (.+)$/,'Something went wrong: $1'],
 [/^تعذّر التصحيح: (.+)$/,'Could not mark it: $1'],
 [/^تعذّر الرد: (.+)$/,'No reply: $1'],
 [/^تعذّر الشرح: (.+)$/,'Could not explain it: $1'],
 [/^فشل الطلب \((.+)\)$/,'Request failed ($1)'],
 [/ · عدد الأسئلة: (\d+)$/,' · Questions: $1'],
 [/^الإجابة: (.+)$/,'Answer: $1'],
 [/^إجابة نموذجية: (.+)$/,'Model answer: $1'],
 [/^الاسم: (.+)$/,'Name: $1']
];

let LANG=(function(){
 try{
  const q=new URLSearchParams(location.search).get('lang');
  if(q==='en'||q==='ar'){localStorage.setItem('xs_lang',q);return q}
 }catch(_){}
 try{return localStorage.getItem('xs_lang')==='en'?'en':'ar'}catch(_){return 'ar'}
})();
const I18N_ORIG=new WeakMap();
let I18N_BUSY=false;

function i18nText(s){
 if(LANG==='ar')return s;
 const t=String(s);
 const core=t.trim();
 if(!core)return s;
 if(Object.prototype.hasOwnProperty.call(I18N_EN,core))return t.replace(core,I18N_EN[core]);
 for(const [re,rep] of I18N_PATTERNS){ if(re.test(core))return t.replace(core,core.replace(re,rep)); }
 return s;
}
function i18nNode(n){
 if(!n||n.nodeType!==3)return;
 if(!I18N_ORIG.has(n))I18N_ORIG.set(n,n.nodeValue);
 const base=I18N_ORIG.get(n);
 const next=LANG==='ar'?base:i18nText(base);
 if(n.nodeValue!==next)n.nodeValue=next;
}
function i18nAttrs(el){
 ['placeholder','title','aria-label','alt'].forEach(a=>{
  if(!el.hasAttribute||!el.hasAttribute(a))return;
  const key='data-i18n-orig-'+a;
  if(!el.hasAttribute(key))el.setAttribute(key,el.getAttribute(a));
  const base=el.getAttribute(key);
  const next=LANG==='ar'?base:i18nText(base);
  if(el.getAttribute(a)!==next)el.setAttribute(a,next);
 });
}
function i18nTree(root){
 const el=root.nodeType===1?root:document.body;
 if(el.nodeType===3){i18nNode(el);return}
 const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
 const nodes=[];while(w.nextNode())nodes.push(w.currentNode);
 nodes.forEach(i18nNode);
 if(el.querySelectorAll){el.querySelectorAll('[placeholder],[title],[aria-label],[alt]').forEach(i18nAttrs);i18nAttrs(el)}
}
function i18nHtmlString(html){
 if(LANG==='ar')return html;
 return html.replace(/>([^<>]+)</g,(m,txt)=>{
  const core=txt.trim();
  if(!core||!/[\u0600-\u06FF]/.test(core))return m;
  return '>'+txt.replace(core,i18nText(core))+'<';
 });
}
function autoDir(root){
 if(!root)return;
 const sel='.sumhead h2,.sumhead p,.sec h4,.pts li,.term,.tip,.qtext,.opt,.qhead span,#mres p,#mres li,#mres h1,#mres h2,#mres h3,#mres h4,#mres div,#mres b,#mres span';
 root.querySelectorAll(sel).forEach(function(el){
  if(el.closest('.idx,.qnum,.tag'))return;
  el.setAttribute('dir','auto');
 });
}
['sumOut','examOut','mres'].forEach(function(id){
 const el=document.getElementById(id);
 if(!el)return;
 new MutationObserver(function(){autoDir(el)}).observe(el,{childList:true,subtree:true});
 autoDir(el);
});
function syncLegalLinks(){
 const map=LANG==='en'?{privacy:'/privacy-en',terms:'/terms-en'}:{privacy:'/privacy',terms:'/terms'};
 document.querySelectorAll('a[data-doc]').forEach(function(a){
  const k=a.getAttribute('data-doc');
  if(map[k])a.setAttribute('href',map[k]);
 });
}
function applyLang(){
 document.documentElement.lang=LANG;
 document.documentElement.dir=LANG==='ar'?'rtl':'ltr';
 document.title=LANG==='ar'?'XTRA STUDY — لخّص منهجك وامتحن نفسك':'XTRA STUDY — summarise your syllabus and test yourself';
 i18nTree(document.body);syncLegalLinks();if(window.__syncHdr)window.__syncHdr();
 try{if(window.__syncAcct)window.__syncAcct()}catch(_){}

 const sw=document.getElementById('langSwitch');
 if(sw){
  const cur=LANG==='ar'?'ar':'en';
  const cc=sw.querySelector('.lcode'); if(cc)cc.textContent=cur==='ar'?'AR':'EN';
  const hl=sw.querySelector('.hl'); if(hl)hl.textContent=cur==='ar'?'العربية':'English';
  const t=cur==='ar'?'اللغة الحالية: العربية — اضغط للتبديل إلى English'
                  :'Current language: English — press to switch to العربية';
  sw.setAttribute('title',t); sw.setAttribute('aria-label',t);
  sw.setAttribute('data-i18n-orig-title',t); sw.setAttribute('data-i18n-orig-aria-label',t);
  sw.setAttribute('data-lang',cur);
 }
 try{localStorage.setItem('xs_lang',LANG)}catch(_){}
 // re-render language-dependent views
 try{if(typeof summary!=='undefined'&&summary&&document.querySelector('#sumOut')&&!document.querySelector('#sum').classList.contains('hide'))renderSummary()}catch(_){}
 try{if(typeof lastExam!=='undefined'&&lastExam&&lastExam.length&&document.querySelector('#examOut').children.length)renderExam(lastExam,lastExamSampled,lastExamAsked,examAnswers)}catch(_){}
 try{if(typeof paintSub==='function')paintSub()}catch(_){}
 try{if(typeof paintSavedBar==='function')paintSavedBar()}catch(_){}
}
function setLang(next){
 LANG=next==='en'?'en':'ar';
 applyLang();
 requestAnimationFrame(function(){var h=document.querySelector('.hero');if(h)h.scrollTop=0});
}
function langDirective(){
 return LANG==='en'
  ?'\n\nIMPORTANT: Write every piece of user-visible text in your answer in English, whatever the language of the material. Keep JSON keys exactly as specified.'
  :'\n\nمهم: اكتب كل النصوص اللي هتظهر للمستخدم بالعربية، مهما كانت لغة المادة. سيب مفاتيح JSON زي ما هي بالظبط.';
}
(function(){
 applyLang();
 new MutationObserver(muts=>{
  if(LANG==='ar'||I18N_BUSY)return;
  I18N_BUSY=true;
  try{
   muts.forEach(m=>{
    if(m.type==='characterData'){i18nNode(m.target);return}
    m.addedNodes.forEach(n=>{
     if(n.nodeType===3)i18nNode(n);
     else if(n.nodeType===1&&n.id!=='printRoot')i18nTree(n);
    });
   });
  }finally{I18N_BUSY=false}
 }).observe(document.body,{childList:true,subtree:true,characterData:true});
})();

/* ---------- الطباعة والتنسيق ---------- */
const PI_UA=/PiBrowser|Pi Browser/i.test(navigator.userAgent||'');
const PRINT_HINT=PI_UA
 ?'الطباعة جوه متصفح Pi ممكن ما تفتحش. لو زر الطباعة عمل حاجة غريبة، استخدم «حفظ نسخة للطباعة» وافتح الملف في متصفح الجهاز واطبع منه.'
 :'زر الطباعة بيفتح معاينة الطباعة في المتصفح. لو مش شغال عندك، استخدم «حفظ نسخة للطباعة».';
let lastExam=null,lastExamAsked=null,lastExamSampled=false,examAnswers={};

const AR_DIGITS='٠١٢٣٤٥٦٧٨٩', FA_DIGITS='۰۱۲۳۴۵۶۷۸۹';
function latinDigits(t){
 return String(t==null?'':t)
  .replace(/[٠-٩]/g,c=>String(AR_DIGITS.indexOf(c)))
  .replace(/[۰-۹]/g,c=>String(FA_DIGITS.indexOf(c)));
}
function arFix(t){
 let s=latinDigits(t);
 s=s.replace(/\u00a0/g,' ').replace(/[ \t]{2,}/g,' ');
 s=s.replace(/\s+([،؛؟!٪])/g,'$1');
 s=s.replace(/([،؛؟!٪])(?=[^\s،؛؟!٪])/g,'$1 ');
 s=s.replace(/([\u0600-\u06FF])[ ]?\?[ ]?/g,'$1؟ ');
 s=s.replace(/([\u0600-\u06FF])[ ]?,[ ]?/g,'$1، ');
 s=s.replace(/([\u0600-\u06FF])[ ]?;[ ]?/g,'$1؛ ');
 s=s.replace(/\.\.\./g,'…');
 s=s.replace(/[ ]+([.,:])(?=[ ]|$)/g,'$1');
 s=s.replace(/([،؛؟!])\1+/g,'$1');
 s=s.replace(/ +/g,' ').trim();
 return s;
}
function polishDeep(o){
 if(typeof o==='string')return arFix(o);
 if(Array.isArray(o))return o.map(polishDeep);
 if(o&&typeof o==='object'){const r={};for(const k in o)r[k]=polishDeep(o[k]);return r}
 return o;
}
function escHtml(t){return String(t==null?'':t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
const AR_MONTHS=['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
function arDate(d){const x=d||new Date();return x.getDate()+' '+AR_MONTHS[x.getMonth()]+' '+x.getFullYear()}
function todayAr(){return arDate(new Date())}

const PAGE_CSS=`#printRoot{display:none}
@page{size:A4;margin:0}
.pdoc,.pdoc *{box-sizing:border-box}
.pdoc{font-family:"Segoe UI","Noto Naskh Arabic","Traditional Arabic",Tahoma,Arial,sans-serif}
.pdoc .page{width:210mm;height:297mm;padding:18mm 16mm 20mm;background:#fff;color:#111;position:relative;overflow:hidden;page-break-after:always;break-after:page}
.pdoc .page:last-child{page-break-after:auto;break-after:auto}
.pdoc .pfoot{position:absolute;left:16mm;right:16mm;bottom:9mm;display:flex;justify-content:space-between;gap:8px;font-size:9pt;color:#555;border-top:.5pt solid #bbb;padding-top:2mm}
.pdoc h1{font-size:19pt;margin:0 0 2mm;line-height:1.4;font-weight:800}
.pdoc h2{font-size:12.5pt;margin:0 0 2mm;line-height:1.5;font-weight:700}
.pdoc h3{font-size:11pt;margin:0 0 1.5mm;font-weight:700}
.pdoc p{margin:0 0 2.5mm;font-size:11pt;line-height:1.85}
.pdoc ul,.pdoc ol{margin:0 0 3mm;padding-inline-start:6mm}
.pdoc li{font-size:11pt;line-height:1.85;margin-bottom:1.2mm}
.pdoc .blk{break-inside:avoid;page-break-inside:avoid}
.pdoc .blk+.blk{margin-top:2.5mm}
.pdoc .dochead{border-bottom:1.2pt solid #000;padding-bottom:3mm;margin-bottom:4mm}
.pdoc .meta{font-size:9.5pt;color:#444}
.pdoc .note{font-size:9.5pt;color:#333;border:.5pt solid #999;padding:2mm 3mm;margin-bottom:3mm}
.pdoc .q{border-bottom:.5pt dotted #999;padding-bottom:3mm}
.pdoc .qhead{display:flex;gap:2mm;align-items:flex-start;margin-bottom:2mm}
.pdoc .qn{font-weight:700;min-width:8mm}
.pdoc .qt{font-size:8.5pt;color:#444;border:.5pt solid #999;border-radius:2mm;padding:0 1.5mm;white-space:nowrap}
.pdoc .opts{display:grid;grid-template-columns:1fr 1fr;gap:1.5mm 6mm;margin:0 0 1mm}
.pdoc .opt{font-size:10.5pt;line-height:1.8}
.pdoc .line{height:9mm;border-bottom:.5pt solid #bbb}
.pdoc .keyitem{margin-bottom:2.5mm;font-size:10.5pt;line-height:1.75}
.pdoc .keyitem b{font-weight:700}
@media print{body>*{display:none!important}#printRoot{display:block!important}html,body{background:#fff!important;margin:0!important;padding:0!important}}
.ptools{padding:10px 14px;display:flex;gap:10px;align-items:center;font-family:Tahoma,Arial,sans-serif;font-size:13px;background:#f4f2ff;color:#222}
.ptools button{padding:8px 14px;border-radius:8px;border:1px solid #5b3df5;background:#5b3df5;color:#fff;font-size:13px;cursor:pointer}`;
(function(){const st=document.createElement('style');st.id='printPageStyles';st.textContent=PAGE_CSS;document.head.appendChild(st)})();

function printBlocks(kind,withKey){
 const blocks=[];
 if(kind==='summary'){
  const S=summary;
  if(!S)return null;
  blocks.push({newpage:true,html:'<div class="dochead"><h1>'+escHtml(S.title||'ملخص المادة')+'</h1><div class="meta">XTRA STUDY · ملخص مذاكرة · '+escHtml(todayAr())+'</div></div>'});
  if(S.overview)blocks.push({html:'<p>'+escHtml(S.overview)+'</p>'});
  (S.sections||[]).forEach((sec,i)=>{
   const pts=(sec.points||[]).filter(Boolean);
   if(!pts.length){blocks.push({html:'<h2>'+(i+1)+'. '+escHtml(sec.heading||'')+'</h2>'});return}
   blocks.push({html:'<h2>'+(i+1)+'. '+escHtml(sec.heading||'')+'</h2><ul><li>'+escHtml(pts[0])+'</li></ul>'});
   if(pts.length>1)blocks.push({html:'<ul>'+pts.slice(1).map(x=>'<li>'+escHtml(x)+'</li>').join('')+'</ul>'});
  });
  if((S.terms||[]).length){
   blocks.push({html:'<h2>مصطلحات مهمة</h2><ul><li><b>'+escHtml(S.terms[0].term||'')+'</b> — '+escHtml(S.terms[0].def||'')+'</li></ul>'});
   if(S.terms.length>1)blocks.push({html:'<ul>'+S.terms.slice(1).map(x=>'<li><b>'+escHtml(x.term||'')+'</b> — '+escHtml(x.def||'')+'</li>').join('')+'</ul>'});
  }
  if((S.tips||[]).length){
   blocks.push({html:'<h2>نصائح للمذاكرة</h2><ul><li>'+escHtml(S.tips[0])+'</li></ul>'});
   if(S.tips.length>1)blocks.push({html:'<ul>'+S.tips.slice(1).map(x=>'<li>'+escHtml(x)+'</li>').join('')+'</ul>'});
  }
  return {label:PT('ملخص مذاكرة — XTRA STUDY','Study summary — XTRA STUDY'),blocks:blocks};
 }

 const qs=lastExam;
 if(!qs||!qs.length)return null;
 const TL={tf:'صح / خطأ',mcq:'اختيار من متعدد',essay:'مقالي'};
 blocks.push({newpage:true,html:'<div class="dochead"><h1>'+PT('امتحان XTRA STUDY','XTRA STUDY exam')+'</h1><div class="meta">'+escHtml(todayAr())+PT(' · عدد الأسئلة: ',' · Questions: ')+qs.length+'</div><div class="note">'+PT('الاسم: ..............................   ·   اكتب إجابتك في المكان المخصص، واقرأ السؤال كامل قبل ما تجاوب.','Name: ..............................   ·   Write your answer in the space provided, and read each question fully before answering.')+'</div></div>'});
 qs.forEach((q,i)=>{
  let inner='<div class="q"><div class="qhead"><span class="qn">'+(i+1)+')</span><span>'+escHtml(q.q||'')+'</span><span class="qt">'+escHtml(TL[q.type]||'')+'</span></div>';
  if(q.type==='essay'){
   inner+='<div class="lines">'+'<div class="line"></div>'.repeat(7)+'</div>';
  }else{
   const opts=(q._opts||(q.type==='tf'?['صح','خطأ']:(q.options||[]))).map(trOpt);
   inner+='<div class="opts">'+opts.map((o,j)=>'<div class="opt">'+letters()[j]+') '+escHtml(o)+'</div>').join('')+'</div>';
  }
  inner+='</div>';
  blocks.push({html:inner});
 });
 if(withKey){
  const keyItems=qs.map((q,i)=>{
   let right='';
   if(q.type==='essay')right=PT('إجابة نموذجية: ','Model answer: ')+escHtml(q.answer||'');
   else if(q.type==='tf')right=PT('الإجابة: ','Answer: ')+escHtml(trOpt((q._opts||['صح','خطأ'])[q._right||0]||''));
   else right=PT('الإجابة: ','Answer: ')+escHtml((q._opts||q.options||[])[q._right||0]||'');
   const why=q.explanation?' — '+escHtml(q.explanation):'';
   return '<div class="keyitem"><b>'+(i+1)+')</b> '+right+why+'</div>';
  });
 blocks.push({newpage:true,html:'<div class="dochead"><h1>'+PT('مفتاح الإجابة','Answer key')+'</h1><div class="meta">XTRA STUDY · '+escHtml(todayAr())+'</div></div><h2>'+PT('الإجابات والشرح','Answers and explanations')+'</h2>'+keyItems.slice(0,1).join('')});
  if(keyItems.length>1)blocks.push({html:keyItems.slice(1).join('')});
 }
 return {label:PT('امتحان — XTRA STUDY','Exam — XTRA STUDY'),blocks:blocks};
}

function measureBlockHeights(htmls){
 const probe=document.createElement('div');
 probe.className='pdoc';
 probe.setAttribute('style','position:absolute;left:-9999px;top:0;width:210mm;padding:0 16mm;visibility:hidden;pointer-events:none');
 probe.innerHTML=htmls.map(x=>'<div class="blk">'+x+'</div>').join('');
 document.body.appendChild(probe);
 const hs=Array.from(probe.querySelectorAll(':scope > .blk')).map(el=>el.getBoundingClientRect().height+9);
 probe.remove();
 return hs;
}

function paginateBlocks(blocks){
 const LIMIT=940; // px of A4 content height minus the footer band
 const heights=measureBlockHeights(blocks.map(b=>b.html));
 const pages=[];let cur=[],used=0;
 blocks.forEach((b,i)=>{
  const h=heights[i]||60;
  if((b.newpage&&cur.length)||(used+h>LIMIT&&cur.length)){pages.push(cur);cur=[];used=0}
  cur.push(b.html);used+=h;
 });
 if(cur.length)pages.push(cur);
 return pages;
}

function buildDoc(kind,withKey){
 const built=printBlocks(kind,withKey);
 if(!built)return null;
 return {label:built.label,pages:paginateBlocks(built.blocks)};
}
function pagesHtml(doc){
 return doc.pages.map((pg,i)=>'<section class="page"><div class="pbody">'+pg.join('')+'</div><div class="pfoot"><span>'+escHtml(doc.label)+'</span><span>صفحة '+(i+1)+' من '+doc.pages.length+'</span></div></section>').join('');
}
function printKind(kind,withKey){
 const doc=buildDoc(kind,withKey);
 if(!doc){alert('مفيش حاجة جاهزة للطباعة لسه.');return}
 // Inside Pi Browser, and in any browser without a print dialog, hand over the
 // printable file instead of a button that does nothing.
 if(PI_UA||typeof window.print!=='function'){downloadKind(kind,withKey);return}
 const root=document.getElementById('printRoot');
 root.dir=LANG==='ar'?'rtl':'ltr';
 root.innerHTML=i18nHtmlString(pagesHtml(doc));
 let opened=true;
 try{window.print()}catch(e){opened=false}
 setTimeout(()=>{root.innerHTML=''},120000);
 if(!opened)downloadKind(kind,withKey);
}
function standaloneHtml(doc){
 const docDir=LANG==='ar'?'rtl':'ltr';
 return '<!DOCTYPE html><html lang="'+LANG+'" dir="'+docDir+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escHtml(doc.label)+'</title><style>'+PAGE_CSS+'</style><style>#printRoot{display:block}@media screen{#printRoot{padding:10px 0;background:#e9e7f2}#printRoot .page{margin:0 auto 12px;box-shadow:0 2px 8px rgba(0,0,0,.18)}}</style></head><body><div class="ptools"><button onclick="window.print()">'+PT('طباعة','Print')+'</button><span>'+PT('لو مفيش طباعة، افتح الملف ده في متصفح الجهاز واطبع منه.','If nothing prints, open this file in your device browser and print from there.')+'</span></div><div id="printRoot" class="pdoc" dir="'+docDir+'">'+i18nHtmlString(pagesHtml(doc))+'</div></body></html>';
}
function downloadKind(kind,withKey){
 const doc=buildDoc(kind,withKey);
 if(!doc){alert('مفيش حاجة جاهزة للطباعة لسه.');return}
 const html=standaloneHtml(doc);
 const name='xtra-study-'+(kind==='summary'?'summary':'exam')+(withKey?'-answers':'')+'.html';
 saveBlob(new Blob([html],{type:'text/html;charset=utf-8'}),name).then(ok=>{
  if(ok)return;
  try{const w=window.open('','_blank');if(w){w.document.write(html);w.document.close()}}catch(_){}
 });
}


;

/* ---------- interface structure pass: one job per screen ---------- */
(function(){
 function el(tag,cls,txt){var n=document.createElement(tag);if(cls)n.className=cls;if(txt!=null)n.textContent=txt;return n}
 function ready(){
  var hero=document.querySelector('.hero'); if(!hero)return;
  var help=document.getElementById('help'), lang=document.getElementById('langSwitch');
  var sub=document.getElementById('subCard');
  var lvl=document.getElementById('lvl');
  var setCard=lvl?lvl.closest('.card'):null;
  var goSum=document.getElementById('goSum'), smsg=document.getElementById('smsg');
  var up=document.getElementById('up');

  /* 1. header: one quiet row of small actions */
  var hrow=el('div','hrow');
  if(help)hrow.appendChild(help);
  if(lang)hrow.appendChild(lang);
  var subBtn=null,setBtn=null;
  if(setCard){setBtn=el('button','hbtn',(setCard.querySelector('.eyebrow')||{}).textContent||'الإعداد');setBtn.id='setChip';hrow.appendChild(setBtn)}
  if(sub){subBtn=el('button','hbtn',(sub.querySelector('.eyebrow')||{}).textContent||'الاشتراك');subBtn.id='subChip';hrow.appendChild(subBtn)}
  hero.appendChild(hrow);

  /* 2. the one action on the upload screen */
  if(goSum&&up){
   var bar=el('div','actionbar'); bar.id='actionBar';
   bar.appendChild(goSum);
   if(smsg)bar.appendChild(smsg);
   var firstCard=up.querySelector('.card');
   if(firstCard&&firstCard.nextSibling)up.insertBefore(bar,firstCard.nextSibling);
   else up.appendChild(bar);
  }

  /* 3. settings and subscription move into a sheet */
  var wrap=el('div','sheetwrap'); wrap.id='sheetWrap';
  var sheet=el('div','sheet');
  sheet.appendChild(el('div','grab'));
  var x=el('button','sheetx','✕'); x.setAttribute('aria-label','إغلاق'); x.id='sheetX';
  sheet.appendChild(x);
  var body=el('div','sheetBody');
  if(sub)body.appendChild(sub);
  if(setCard)body.appendChild(setCard);
  sheet.appendChild(body);
  wrap.appendChild(sheet);
  document.body.appendChild(wrap);

  function open(which){
   wrap.classList.add('open');
   document.documentElement.style.overflow='hidden';
   var target=which==='sub'?sub:setCard;
   if(target&&target.scrollIntoView)target.scrollIntoView({block:'start'});
   else sheet.scrollTop=0;
  }
  function close(){
   wrap.classList.remove('open');
   document.documentElement.style.overflow='';
  }
  if(subBtn)subBtn.addEventListener('click',function(){open('sub')});
  if(setBtn)setBtn.addEventListener('click',function(){open('set')});
  x.addEventListener('click',close);
  wrap.addEventListener('click',function(e){if(e.target===wrap)close()});
  document.addEventListener('keydown',function(e){if(e.key==='Escape')close()});

  /* 4. keep the i18n layer on the new labels */
  window.__syncHdr=function(){
   try{
    if(subBtn&&sub)subBtn.textContent=(sub.querySelector('.eyebrow')||{}).textContent||subBtn.textContent;
    if(setBtn&&setCard)setBtn.textContent=(setCard.querySelector('.eyebrow')||{}).textContent||setBtn.textContent;
   }catch(_){}
  };
  if(window.applyLang){try{applyLang()}catch(_){}}
  window.__syncHdr();
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ready);
 else ready();
})();

;

/* ---------- graphic accents: step icons and an upload illustration ---------- */
(function(){
 var ICO={
  up:'<path d="M12 16V4"/><path d="m7.5 8.5 4.5-4.5 4.5 4.5"/><path d="M4.5 15v3A1.5 1.5 0 0 0 6 19.5h12a1.5 1.5 0 0 0 1.5-1.5v-3"/>',
  sum:'<rect x="4.5" y="3.5" width="15" height="17" rx="2.5"/><path d="M8.5 8.5h7"/><path d="M8.5 12h7"/><path d="M8.5 15.5h4"/>',
  exam:'<rect x="4.5" y="3.5" width="15" height="17" rx="2.5"/><path d="m8.5 9 1.6 1.6 3-3"/><path d="M14.5 10h2"/><path d="m8.5 15 1.6 1.6 3-3"/><path d="M14.5 16h2"/>',
  mentor:'<path d="M20 12.5a7.5 7.5 0 0 1-7.5 7.5H8l-3.5 2v-4.2A7.5 7.5 0 0 1 12.5 5 7.5 7.5 0 0 1 20 12.5Z"/><path d="M9.5 12.5h.01M12.5 12.5h.01M15.5 12.5h.01"/>'
 };
 var ILL='<svg viewBox="0 0 48 48" aria-hidden="true">'+
  '<rect x="9" y="6" width="24" height="30" rx="4" fill="#f0eeff" stroke="#5b3df5" stroke-width="1.6"/>'+
  '<path d="M15 15h12M15 20h12M15 25h7" stroke="#5b3df5" stroke-width="1.6" stroke-linecap="round" opacity=".55"/>'+
  '<circle cx="34" cy="33" r="8" fill="#5b3df5"/>'+
  '<path d="M34 36.5v-7M30.8 32.6 34 29.4l3.2 3.2" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'+
  '<circle cx="38.5" cy="12.5" r="3" fill="#ffb020" opacity=".85"/>'+
  '</svg>';
 function go(){
  document.querySelectorAll('#nav button').forEach(function(b){
   var n=b.querySelector('.n'); if(!n)return;
   var k=b.getAttribute('data-t'); if(!ICO[k])return;
   n.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+ICO[k]+'</svg>';
   n.setAttribute('aria-hidden','true');
  });
  var ico=document.querySelector('.drop .ico');
  if(ico)ico.innerHTML=ILL;
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',go);else go();
})();

;

(function(){
 var EN="Processed by Google's Gemini API on its free tier; it may be used to improve their products and reviewed by people. Don't upload confidential material.";
 var AR="بتتعالج بـ Google Gemini API على الخطة المجانية، وممكن جوجل تستخدمها لتحسين خدماتها وناس تراجعها. لا ترفع مواد سرية.";
 function sync(){
  var n=document.getElementById('pnote');if(!n)return;
  n.textContent=(document.documentElement.lang==='en')?EN:AR;
 }
 var prev=window.__syncHdr;
 window.__syncHdr=function(){if(prev){try{prev()}catch(_){}}sync()};
 try{new MutationObserver(sync).observe(document.documentElement,{attributes:true,attributeFilter:['lang','dir']})}catch(_){}
 function hook(){try{if(window.applyLang&&!window.applyLang.__pn){var a=window.applyLang;var w=function(){var r=a.apply(this,arguments);sync();return r};w.__pn=1;window.applyLang=w}}catch(_){}sync()}
 setTimeout(hook,0);setTimeout(hook,60);setTimeout(hook,400);
 sync();
})();

;

(function(){
 /* 1. header buttons get an icon; the label stays for desktop and screen readers */
 var ICONS={
  help:'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.2a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.2 1-1.2 1.8v.4"/><path d="M12 17.2h.01"/></svg>',
  lang:'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.4 9.5h17.2M3.4 14.5h17.2"/><path d="M12 3.2c2.4 2.4 3.6 5.5 3.6 8.8s-1.2 6.4-3.6 8.8c-2.4-2.4-3.6-5.5-3.6-8.8S9.6 5.6 12 3.2z"/></svg>',
  sub:'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2.8" y="5.5" width="18.4" height="13" rx="3"/><path d="M2.8 10.2h18.4"/><path d="M6.6 14.8h3.2"/></svg>',
  account:'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c1.2-3.6 4-5.4 7.5-5.4s6.3 1.8 7.5 5.4"/></svg>',
  set:'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.1"/><path d="M19.4 14.2a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/></svg>'
 };
 /* the Arabic source for a label, so a header label seeded while the app is in English can still flip back */
 var REV=(function(){var m={};try{for(var k in I18N_EN){var v=I18N_EN[k];if(!Object.prototype.hasOwnProperty.call(m,v))m[v]=k}}catch(_){}return m})();
 function arLabel(t){return REV[t]||t}
 function decorate(){
  var map={'help':'help','langSwitch':'lang','subChip':'sub','setChip':'set','acctChip':'account'};
  var row=document.querySelector('.hrow');
  if(row){
   var bs=row.querySelectorAll('.hbtn');
   for(var i=0;i<bs.length;i++){
    var b=bs[i]; if(b.querySelector('.hi'))continue;
    var k=map[b.id]||b.dataset.kind||'help';
    var svg=ICONS[k]||ICONS.help;
    var label=b.textContent.trim();
    b.textContent='';
    var sp=document.createElement('span');sp.className='hi';sp.innerHTML=svg;
    var lp=document.createElement('span');lp.className='hl';lp.textContent=arLabel(label);
    b.appendChild(sp);b.appendChild(lp);
    try{i18nTree(b)}catch(_){}
    b.dataset.hi='1';
    b.setAttribute('aria-label',label);b.setAttribute('title',label);
    b.dataset.kind=k;
   }
  }
 }
 /* keep aria-label / title in step with the language */
 function syncAria(){
  var bs=document.querySelectorAll('.hrow .hbtn');
  for(var i=0;i<bs.length;i++){
   if(bs[i].id==='langSwitch')continue;
   var lp=bs[i].querySelector('.hl');if(!lp)continue;
   var t=lp.textContent.trim();
   bs[i].setAttribute('aria-label',t);bs[i].setAttribute('title',t);
  }
 }
 function relabel(){decorate();syncAria();}
 setTimeout(relabel,0);setTimeout(relabel,80);setTimeout(relabel,600);
 try{new MutationObserver(relabel).observe(document.body,{childList:true,subtree:true})}catch(_){}

 /* 2. one tip, once, remembered; everything stays under "How to use" */
 var KEY='xs_tip_v1';
 function killOthers(){
  var gs=document.querySelectorAll('.guide');
  for(var i=0;i<gs.length;i++){ if(!gs[i].closest('#up')) gs[i].remove(); }
 }
 function wire(upBanner){
  var x=upBanner.querySelector('.x');
  if(x)x.addEventListener('click',function(){try{localStorage.setItem(KEY,'1')}catch(_){}});
 }
 function withDesc(){
  var up=document.getElementById('up');
  var hero=document.querySelector('.hero p');
  if(!up||!hero||up.querySelector('.guide.desc'))return;
  var d=document.createElement('div');d.className='guide desc';
  d.textContent=hero.textContent;
  up.insertBefore(d,up.firstChild);
 }
 function install(){
  if(!window.showGuides||window.showGuides.__one)return;
  var orig=window.showGuides;
  var wrapped=function(force){
   if(force){
    orig.call(this,true);
    withDesc();
    return;
   }
   var seen=false;try{seen=!!localStorage.getItem(KEY)}catch(_){}
   var gs=document.querySelectorAll('.guide');
   if(seen){for(var i=0;i<gs.length;i++)gs[i].remove();return}
   orig.call(this,true);
   killOthers();
   var up=document.getElementById('up');
   var banner=up&&up.querySelector('.guide');
   if(banner)wire(banner);
  };
  wrapped.__one=1;
  window.showGuides=wrapped;
 }
 setTimeout(install,0);setTimeout(install,120);
 setTimeout(function(){install();try{window.showGuides&&window.showGuides(false)}catch(_){}},700);
})();

;

/* ---------- what the student keeps on this device ---------- */
var STATE_KEY='xs_state_v1',STATE_V=1,saveTimer=null,restoring=false;
function saveState(){
 if(restoring)return;
 try{
  if(lastExam&&lastExam.length){
   localStorage.setItem(STATE_KEY,JSON.stringify({v:STATE_V,ts:Date.now(),
    exam:{qs:lastExam,asked:lastExamAsked||null,sampled:!!lastExamSampled},
    answers:examAnswers||{}}));
  }else{
   localStorage.removeItem(STATE_KEY);
  }
 }catch(_){}
 paintSavedBar();
}
function queueSave(){clearTimeout(saveTimer);saveTimer=setTimeout(saveState,600)}
function loadState(){
 try{
  var raw=localStorage.getItem(STATE_KEY);if(!raw)return null;
  var s=JSON.parse(raw);
  if(!s||typeof s!=='object'||s.v!==STATE_V){localStorage.removeItem(STATE_KEY);return null}
  if(!s.exam||!Array.isArray(s.exam.qs)||!s.exam.qs.length){localStorage.removeItem(STATE_KEY);return null}
  s.answers=(s.answers&&typeof s.answers==='object')?s.answers:{};
  return s;
 }catch(_){try{localStorage.removeItem(STATE_KEY)}catch(__){}return null}
}
function hasWork(){
 try{return !!(localStorage.getItem('xs_sum')||localStorage.getItem(STATE_KEY))}catch(_){return false}
}
function savedStamp(){
 try{var s=JSON.parse(localStorage.getItem(STATE_KEY)||'null');return s&&s.ts?s.ts:0}catch(_){return 0}
}
function paintSavedBar(){
 var bar=document.getElementById('savedBar');if(!bar)return;
 if(!hasWork()){bar.classList.add('hide');return}
 bar.classList.remove('hide');
 var t=savedStamp(),when='';
 if(t){try{when=new Date(t).toLocaleTimeString(LANG==='ar'?'ar-EG':'en-GB',{hour:'2-digit',minute:'2-digit'})}catch(_){when=''}}
 var txt=document.getElementById('savedTxt'),wn=document.getElementById('savedWhen'),wb=document.getElementById('wipeBtn');
 if(txt)txt.textContent=PT('شغلك محفوظ على هذا الجهاز','Saved on this device');
 if(wn)wn.textContent=when?PT('آخر حفظ ','last saved ')+when:'';
 if(wb&&!wb.hasAttribute('data-armed'))wb.textContent=PT('مسح','Clear');
}
function wipeWork(){
 try{localStorage.removeItem(STATE_KEY);localStorage.removeItem('xs_sum')}catch(_){}
 summary=null;lastExam=null;lastExamAsked=null;lastExamSampled=false;examAnswers={};
 try{document.getElementById('sumOut').replaceChildren()}catch(_){}
 try{document.getElementById('examOut').replaceChildren()}catch(_){}
 paintSavedBar();show('up');
}
(function(){
 var wb=document.getElementById('wipeBtn'),armTimer=null;
 if(wb)wb.addEventListener('click',function(){
  if(!wb.hasAttribute('data-armed')){
   wb.setAttribute('data-armed','1');
   wb.textContent=PT('متأكد؟ امسح','Sure? Clear');
   clearTimeout(armTimer);
   armTimer=setTimeout(function(){wb.removeAttribute('data-armed');paintSavedBar()},5000);
   return;
  }
  wb.removeAttribute('data-armed');clearTimeout(armTimer);wipeWork();
 });
 /* bring back the last exam with the answers the student had already marked */
 var st=loadState();
 if(st&&st.exam){
  restoring=true;
  try{renderExam(st.exam.qs,!!st.exam.sampled,st.exam.asked,st.answers||{})}catch(_){}
  restoring=false;
 }
 try{if(summary)show('sum');else if(st&&st.exam)show('exam')}catch(_){}
 paintSavedBar();
})();

;

/* ---------- accounts: email sign-in, guest mode, sign out ---------- */
(function(){
 const ICO={
  user:'<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c1.2-3.6 4-5.4 7.5-5.4s6.3 1.8 7.5 5.4"/></svg>',
  out:'<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4h3.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H15"/><path d="M10 8l-4 4 4 4"/><path d="M6 12h9"/></svg>'
 };
 let AUTH=null, mode='in', busyAuth=false, LBL=[];
 const T=(a,b)=>typeof PT==='function'?PT(a,b):a;
 /* every fixed label on the account card is kept in both languages so a language switch repaints it */
 const lab=(el,a,b)=>{LBL.push([el,a,b]);el.textContent=(typeof LANG!=='undefined'&&LANG==='en')?b:a;return el};
 function relabel(){
  const en=(typeof LANG!=='undefined'&&LANG==='en');
  LBL.forEach(function(r){r[0].textContent=en?r[2]:r[1]});
  const n=document.getElementById('authNote');
  if(n&&n.dataset){const sp=n.querySelector('span'); if(sp&&n.dataset.ar)sp.textContent=en?n.dataset.en:n.dataset.ar}
 }

 function msg(text,err){
  const el=document.getElementById('authMsg'); if(!el)return;
  el.className='msg'+(err?' err':'');
  el.textContent=text||'';
 }
 function note(ar,en){
  const hero=document.querySelector('.hero'); if(!hero)return;
  const old=document.getElementById('authNote'); if(old)old.remove();
  const n=document.createElement('div'); n.id='authNote'; n.className='authnote';
  const sp=document.createElement('span'); sp.style.flex='1';
  sp.textContent=(typeof LANG!=='undefined'&&LANG==='en')?en:ar;
  n.dataset.ar=ar; n.dataset.en=en;
  const x=document.createElement('button'); x.className='x'; x.type='button'; x.textContent='✕';
  x.setAttribute('aria-label',T('إغلاق','Close')); x.onclick=()=>n.remove();
  n.appendChild(sp); n.appendChild(x); hero.appendChild(n);
  setTimeout(()=>{if(n.isConnected)n.remove()},12000);
 }

 function build(){
  if(document.getElementById('auth'))return;
  const sec=document.createElement('section'); sec.id='auth'; sec.className='hide';
  const card=document.createElement('div'); card.className='card';
  const eb=document.createElement('span'); eb.className='eyebrow'; lab(eb,'الحساب','Account');
  const h2=document.createElement('h2'); h2.id='authTitle';
  const p=document.createElement('p'); p.className='small'; p.id='authSub';
  const le=document.createElement('label'); le.className='fld'; le.setAttribute('for','authEmail'); lab(le,'الإيميل','Email');
  const ie=document.createElement('input'); ie.id='authEmail'; ie.type='email'; ie.autocomplete='email'; ie.inputMode='email'; ie.placeholder='name@example.com';
  const lp=document.createElement('label'); lp.className='fld'; lp.setAttribute('for','authPass'); lab(lp,'كلمة السر','Password');
  const ip=document.createElement('input'); ip.id='authPass'; ip.type='password'; ip.autocomplete='current-password';
  const ms=document.createElement('div'); ms.id='authMsg'; ms.className='msg';
  const duo=document.createElement('div'); duo.className='duo';
  const go=document.createElement('button'); go.className='btn'; go.id='authGo'; go.type='button';
  const sw=document.createElement('button'); sw.className='btn ghost'; sw.id='authSwap'; sw.type='button';
  duo.appendChild(go); duo.appendChild(sw);
  const or=document.createElement('div'); or.className='orline'; const ors=document.createElement('span'); lab(ors,'أو','or'); or.appendChild(ors);
  const guest=document.createElement('button'); guest.className='btn ghost wide'; guest.id='authGuest'; guest.type='button';
  lab(guest,'المتابعة كضيف من غير حساب','Continue as a guest, no account');
  const gp=document.createElement('p'); gp.className='small'; gp.id='authGuestNote';
  card.appendChild(eb);card.appendChild(h2);card.appendChild(p);card.appendChild(le);card.appendChild(ie);
  card.appendChild(lp);card.appendChild(ip);card.appendChild(ms);card.appendChild(duo);card.appendChild(or);
  const lg=document.createElement('p'); lg.className='small'; lg.id='authLegal'; lg.style.marginTop='10px';
  card.appendChild(guest);card.appendChild(gp);card.appendChild(lg);
  sec.appendChild(card);
  const up=document.getElementById('up'); if(up&&up.parentNode)up.parentNode.insertBefore(sec,up);
  else document.querySelector('.wrap').appendChild(sec);
  go.onclick=submit; sw.onclick=()=>setMode(mode==='in'?'up':'in'); guest.onclick=asGuest;
  ip.addEventListener('keydown',e=>{if(e.key==='Enter')submit()});
  paint();
 }

 function paint(){
  const go=document.getElementById('authGo'), sw=document.getElementById('authSwap');
  const h2=document.getElementById('authTitle'), p=document.getElementById('authSub'), gp=document.getElementById('authGuestNote');
  if(!go)return;
  const creating=mode==='up';
  h2.textContent=creating?T('اعمل حساب بإيميلك','Create an account with your email'):T('ادخل بحسابك','Sign in with your account');
  p.textContent=T('الحساب بيربط اشتراكك وشغلك بيك. مفيش رسالة تأكيد على الإيميل: كلمة السر بس.','An account ties your subscription and your work to you. No emailed code: just a password.');
  go.textContent=creating?T('إنشاء الحساب','Create account'):T('تسجيل الدخول','Sign in');
  sw.textContent=creating?T('عندي حساب بالفعل','I already have an account'):T('حساب جديد','New account');
  gp.textContent=T('الضيف بيستخدم كل حاجة عادي، وشغله بيتحفظ على الجهاز ده زي ما هو دلوقتي. يقدر يدخل بحساب في أي وقت.','A guest can use everything, and their work is saved on this device exactly as it is now. They can sign in later any time.');
  const ip=document.getElementById('authPass');
  if(ip)ip.autocomplete=creating?'new-password':'current-password';
  legalLine();
  msg('');
 }

 function legalLine(){
  const el=document.getElementById('authLegal'); if(!el)return;
  const en=(typeof LANG!=='undefined'&&LANG==='en');
  const a=document.createElement('a'); a.setAttribute('data-doc','privacy'); a.href=en?'/privacy-en':'/privacy'; a.textContent=en?'Privacy Policy':'سياسة الخصوصية';
  const b=document.createElement('a'); b.setAttribute('data-doc','terms'); b.href=en?'/terms-en':'/terms'; b.textContent=en?'Terms of Service':'شروط الاستخدام';
  el.replaceChildren(document.createTextNode(en?'By continuing you agree to our ':'بالمتابعة إنت موافق على '),a,document.createTextNode(en?' and ':' و'),b,document.createTextNode('.'));
 }
 function setMode(m){ mode=m; paint(); const e=document.getElementById('authEmail'); if(e)e.focus(); }

 function setScreen(on){
  const auth=document.getElementById('auth');
  if(auth)auth.classList.toggle('hide',!on);
  const nav=document.querySelector('nav.steps'); if(nav)nav.classList.toggle('hide',!!on);
  if(on){
   ['up','sum','exam','mentor'].forEach(i=>{const el=document.getElementById(i); if(el)el.classList.add('hide')});
   const sb=document.getElementById('savedBar'); if(sb)sb.classList.add('hide');
   window.scrollTo({top:0,behavior:'smooth'});
   const e=document.getElementById('authEmail'); if(e)setTimeout(()=>{try{e.focus()}catch(_){}},150);
  }
 }

 function reason(status){
  if(status===400)return T('اكتب إيميل صحيح وكلمة سر 8 حروف على الأقل.','Enter a valid email and a password of at least 8 characters.');
  if(status===401)return T('الإيميل أو كلمة السر مش صح.','Wrong email or password.');
  if(status===409)return T('الإيميل ده معمول له حساب بالفعل. سجّل الدخول.','That email already has an account. Sign in instead.');
  if(status===429)return T('محاولات كتير غلط. استنى عشر دقايق وجرّب تاني.','Too many wrong attempts. Wait ten minutes.');
  if(status===503)return T('تسجيل الدخول مش متظبط على السيرفر لسه.','Sign-in is not set up on the server yet.');
  return T('حصلت مشكلة. جرّب تاني.','Something went wrong. Try again.');
 }

 async function post(path,body){
  const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body||{})});
  let d={}; try{d=await r.json()}catch(_){}
  return {ok:r.ok,status:r.status,data:d};
 }

 async function submit(){
  if(busyAuth)return;
  const e=(document.getElementById('authEmail')||{}).value||'';
  const pw=(document.getElementById('authPass')||{}).value||'';
  if(!e.trim()||!pw){ msg(reason(400),true); return }
  busyAuth=true;
  const go=document.getElementById('authGo'); if(go)go.disabled=true;
  msg(T('لحظة...','One moment...'));
  try{
   const r=await post(mode==='up'?'/api/auth/signup':'/api/auth/login',{email:e,password:pw});
   if(!r.ok){ msg(reason(r.status),true); return }
   AUTH={email:(r.data&&r.data.email)||e.trim().toLowerCase()};
   try{localStorage.removeItem('xs_guest')}catch(_){}
   setScreen(false); syncChip(); show('up');
   const pw2=document.getElementById('authPass'); if(pw2)pw2.value='';
   msg('');
   note('أهلًا بيك. شغلك على الجهاز زي ما هو.','Welcome. Your work on this device stays as it is.');
  }catch(_){ msg(reason(0),true) }
  finally{ busyAuth=false; if(go)go.disabled=false }
 }

 function asGuest(){
  try{localStorage.setItem('xs_guest','1')}catch(_){}
  AUTH=null; setScreen(false); syncChip(); show('up');
  note('انت شغال كضيف. كل حاجة بتتحفظ على الجهاز ده، وتقدر تدخل بحساب من زرار «دخول» فوق.','You are working as a guest. Everything is saved on this device, and you can sign in from the “Sign in” button above.');
 }

 async function signOut(){
  const b=document.getElementById('acctChip'); if(b)b.disabled=true;
  try{ await post('/api/auth/logout') }catch(_){}
  AUTH=null;
  try{localStorage.setItem('xs_guest','1')}catch(_){}
  syncChip(); setScreen(false); show('up');
  note('اتسجلت خروج. شغلك على الجهاز زي ما هو، ومفيش حاجة اتمسحت.','You are signed out. Your work stays on this device, and nothing was deleted.');
  if(b)b.disabled=false;
 }

 function openAuth(){ mode='in'; paint(); setScreen(true); }

 function syncChip(){
  const row=document.querySelector('.hrow'); if(!row)return;
  let b=document.getElementById('acctChip');
  if(!b){ b=document.createElement('button'); b.type='button'; b.id='acctChip'; b.className='hbtn'; row.appendChild(b); }
  const signed=!!AUTH;
  b.classList.toggle('on',signed);
  b.innerHTML='<span class="hi">'+(signed?ICO.out:ICO.user)+'</span><span class="hl"></span>';
  b.querySelector('.hl').textContent=signed?T('خروج','Sign out'):T('دخول','Sign in');
  b.setAttribute('aria-label',signed?T('تسجيل الخروج','Sign out'):T('تسجيل الدخول','Sign in'));
  b.title=signed?(AUTH.email||''):T('تسجيل الدخول','Sign in');
  b.onclick=()=>{ signed?signOut():openAuth() };
 }

 async function boot(){
  build();
  let me=null;
  try{ const r=await fetch('/api/auth/me',{headers:{'accept':'application/json'}}); me=await r.json() }catch(_){ me=null }
  if(me&&me.signedIn){ AUTH={email:me.email}; setScreen(false) }
  else if(localStorage.getItem('xs_guest')==='1'){ AUTH=null; setScreen(false) }
  else { AUTH=null; setScreen(true) }
  syncChip();
 }

 window.__syncAcctChip=syncChip;
 window.__syncAcct=function(){try{relabel();paint();syncChip()}catch(_){}};
 window.__authState=()=>({signedIn:!!AUTH,email:AUTH&&AUTH.email,guest:localStorage.getItem('xs_guest')==='1'});
 window.__isGuest=function(){return !AUTH};
 boot();
})();
