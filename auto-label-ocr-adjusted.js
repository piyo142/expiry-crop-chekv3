/* 自動シール検出・2領域OCR試作。既存のapp.jsの後で読み込む。 */
(()=>{'use strict';
const $=id=>document.getElementById(id);
const panel=document.createElement('section');panel.innerHTML=`<h2>⑤ シール自動読み取り（試験版）</h2><p>箱のシールを撮影後、ボタンを押してください。自動検出できない場合は従来の指で範囲選択を使ってください。</p><button type="button" id="autoRead">シールを自動検出して読み取る</button><p id="autoStatus" role="status" aria-live="polite"></p><label>検出したシール（確認用）</label><canvas id="autoPreview" style="width:100%;max-height:340px;object-fit:contain"></canvas><label>原材料コード候補</label><input id="autoCode" inputmode="numeric" placeholder="読み取れない場合は手入力"><button type="button" id="autoApply">コードから原材料候補を検索</button><p id="autoMatch"></p>`;
document.querySelector('main')?.append(panel);
const status=s=>$('autoStatus').textContent=s;
const trimZero=v=>String(v||'').replace(/\D/g,'').replace(/^0+(?=\d)/,'');
function rotateRight(c){const out=document.createElement('canvas');out.width=c.height;out.height=c.width;const x=out.getContext('2d');x.translate(out.width,0);x.rotate(Math.PI/2);x.drawImage(c,0,0);return out;}
function enlarge(c,f=2){const out=document.createElement('canvas');out.width=c.width*f;out.height=c.height*f;const x=out.getContext('2d');x.fillStyle='white';x.fillRect(0,0,out.width,out.height);x.drawImage(c,0,0,out.width,out.height);return out;}
function rectangle(img){ // 背景より明るい、まとまった長方形を推定。透視補正は未実装。
 const c=document.createElement('canvas'),max=600,scale=Math.min(1,max/Math.max(img.naturalWidth,img.naturalHeight));c.width=Math.round(img.naturalWidth*scale);c.height=Math.round(img.naturalHeight*scale);
 const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0,c.width,c.height);const {data}=ctx.getImageData(0,0,c.width,c.height),w=c.width,h=c.height,mask=new Uint8Array(w*h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){let i=(y*w+x)*4,r=data[i],g=data[i+1],b=data[i+2];if(Math.min(r,g,b)>150&&Math.max(r,g,b)-Math.min(r,g,b)<65)mask[y*w+x]=1}
 const seen=new Uint8Array(w*h);let best=null;
 for(let i=0;i<mask.length;i++){if(!mask[i]||seen[i])continue;let queue=[i],head=0,minx=i%w,maxx=minx,miny=Math.floor(i/w),maxy=miny;seen[i]=1;
 while(head<queue.length){const v=queue[head++],x=v%w,y=Math.floor(v/w);minx=Math.min(minx,x);maxx=Math.max(maxx,x);miny=Math.min(miny,y);maxy=Math.max(maxy,y);for(const n of [v-1,v+1,v-w,v+w]){if(n<0||n>=mask.length||seen[n]||!mask[n])continue;const nx=n%w;if(Math.abs(nx-x)>1)continue;seen[n]=1;queue.push(n)}}
 const bw=maxx-minx+1,bh=maxy-miny+1,area=bw*bh,fill=queue.length/area;if(area>w*h*.025&&area<w*h*.85&&fill>.55&&bw>40&&bh>25){const score=queue.length*fill;if(!best||score>best.score)best={x:minx,y:miny,w:bw,h:bh,score}}}
 if(!best)return null;return {x:best.x/scale,y:best.y/scale,w:best.w/scale,h:best.h/scale};}
function crop(img,rect){const c=document.createElement('canvas');c.width=Math.min(2400,Math.round(rect.w));c.height=Math.min(2400,Math.round(rect.h));c.getContext('2d').drawImage(img,rect.x,rect.y,rect.w,rect.h,0,0,c.width,c.height);return c}
function roi(img,r){return crop(img,{x:img.width*r[0],y:img.height*r[1],w:img.width*r[2],h:img.height*r[3]})}
function parseDate(s){const dates=[];for(const m of s.normalize('NFKC').matchAll(/(20\d{2}|\d{2})\s*[\/\.\-年]\s*(\d{1,2})\s*[\/\.\-月]\s*(\d{1,2})/g)){let y=+m[1];if(y<100)y+=2000;const mo=+m[2],d=+m[3],t=new Date(Date.UTC(y,mo-1,d));if(t.getUTCFullYear()===y&&t.getUTCMonth()===mo-1&&t.getUTCDate()===d)dates.push(`${y}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`)}return [...new Set(dates)]}
async function recognize(worker,canvas){const result=await worker.recognize(canvas);return result.data.text||''}
$('autoRead').addEventListener('click',async()=>{const img=$('photo');if(!img?.complete||!img.naturalWidth){status('先に写真を撮影してください。');return}const button=$('autoRead');button.disabled=true;let worker;
try{status('シールの輪郭を探索中…');const box=rectangle(img);if(!box)throw Error('シールの長方形を検出できません。手動範囲選択に切り替えてください。');const original=crop(img,box);const label=original.height>original.width?rotateRight(original):original;const preview=$('autoPreview');preview.width=label.width;preview.height=label.height;preview.getContext('2d').drawImage(label,0,0);status('コードと使用期限をOCR中…');
if(!window.Tesseract)throw Error('Tesseract.jsが読み込まれていません');worker=await Tesseract.createWorker('eng',1,{workerPath:'./vendor/worker.min.js',corePath:'./vendor',langPath:'./vendor/lang',gzip:true});
// 比率は仮設定。現物シールの画像で調整が必要。
const codeText=await recognize(worker,enlarge(roi(label,[.68,.02,.30,.23])));
// 使用期限の大きな数字は、回転後のシール左寄り・中央から下までにある想定。
// まず狭い範囲、失敗時は広い範囲を再試行する。
const dateRegions=[[.09,.28,.58,.57],[.04,.18,.78,.72]];let dateText='',dates=[];
for(const region of dateRegions){const text=await recognize(worker,enlarge(roi(label,region)));dateText+=(dateText?'\n---再試行---\n':'')+text;const found=parseDate(text);if(found.length===1){dates=found;break}}
const codes=(codeText.match(/\d[\d\s-]{3,12}\d/g)||[]).map(trimZero);$('autoCode').value=codes[0]||'';if(dates.length===1){$('date').value=dates[0];$('date').dispatchEvent(new Event('input',{bubbles:true}))}else $('date').value='';
status(`コードOCR: ${codeText.trim()||'なし'}\n日付OCR: ${dateText.trim()||'なし'}\n${dates.length===1?'日付候補を入力しました。必ず写真と照合してください。':'日付を確定できません。手入力してください。'}`);
}catch(e){status('自動検出エラー: '+e.message+' 従来の手動選択を使ってください。')}finally{if(worker)await worker.terminate().catch(()=>{});button.disabled=false}});
$('autoApply').addEventListener('click',async()=>{const code=trimZero($('autoCode').value);$('autoCode').value=code;if(!code){$('autoMatch').textContent='コードを入力してください';return}try{const r=await fetch('./master.csv');if(!r.ok)throw Error('マスタ取得失敗');const csv=(await r.text()).replace(/^\uFEFF/,'');const lines=csv.split(/\r?\n/);const matches=[];for(const line of lines.slice(1)){const m=line.match(/^"?([^",]+)"?,/);if(m&&trimZero(m[1])===code)matches.push(line)}$('autoMatch').textContent=matches.length?`マスタ一致候補: ${matches.slice(0,3).join(' / ')}。原材料検索欄で選択してください。`:'完全一致なし。コードを確認してください。';if(matches.length){$('query').value=code;$('query').dispatchEvent(new Event('input',{bubbles:true}))}}catch(e){$('autoMatch').textContent=e.message}});
})();
