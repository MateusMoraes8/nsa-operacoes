const CS_ZONE='America/Sao_Paulo';
const csToday=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:CS_ZONE,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const placeholder=item=>/^\s*@/.test(item.name||'')||/^\s*@/.test(item.code||'');
const physical=p=>p&&!p.mergedInto&&(p.supplier!=='Cadastro C&S'||!placeholder(p));
const stockLinkable=k=>k.startsWith('cs:')||k.startsWith('nsa:')||k.startsWith('un:');
const isTerminal=o=>o.stage==='shipped'||o.stage==='cancelled';
const orderDay=o=>o.createdDay||o.cs?.day||o.finishedDay||'';
function oldOrder(o,today=csToday()){
 if(o.stage==='shipped'&&o.closedAt)return true; // baixado pela Gestão: sai da tela e vai para o arquivo
 if(!isTerminal(o)||!orderDay(o))return false;
 const midnight=d=>Date.parse(d+'T00:00:00Z');
 return midnight(today)-midnight(orderDay(o))>=30*86400000;
}
function newOrderId(s){
 const last=s.lastOrderId??s.orders.reduce((n,o)=>Math.max(n,Number(o.id.split('-').pop())||0),0);
 s.lastOrderId=last+1;
 return 'OS-'+String(s.lastOrderId).padStart(3,'0');
}
function csPlan(o){
 return o.cs.items.map((i,n)=>o.csPlan?.[n]??{key:placeholder(i)?'':i.sku,qty:i.qty,removed:false});
}
const csPending=o=>!!o.cs&&csPlan(o).some(l=>!l.removed&&!l.key);
function sumLines(lines){
 const grouped=new Map();
 for(const {key,qty,removed} of lines){if(removed||!key)continue;grouped.set(key,round((grouped.get(key)||0)+qty));}
 return [...grouped].map(([key,qty])=>({key,qty}));
}
const orderLines=o=>o.cs&&!isTerminal(o)&&o.stage==='open'&&csPending(o)?sumLines(csPlan(o)):o.lines;
const csKey=(code,unit)=>'cs:'+code+':'+unit;
const csNumberText=n=>n.replace(/\./g,'');
const csDec=(str,line,label,max=6)=>{
 const n=String(str??'').trim();
 // C&S uses comma decimals; optional dots must form complete groups of 3.
 if(!new RegExp('^(?:\\d{1,9}|\\d{1,3}(?:\\.\\d{3}){1,2})(?:,\\d{1,'+max+'})?$').test(n))throw Error('Linha '+line+': '+label+' fora do padrão C&S.');
 return n;
};
const csScaled=(n,places=6)=>{const [whole,frac='']=csNumberText(n).split(',');return BigInt(whole)*10n**BigInt(places)+BigInt(frac.padEnd(places,'0'));};
const centsText=n=>{const str=n.toString().padStart(3,'0');return str.slice(0,-2)+','+str.slice(-2);};
function csDecode(buffer){
 let str;
 const bytes=new Uint8Array(buffer);
 if(bytes[0]===255&&bytes[1]===254)str=new TextDecoder('utf-16le').decode(buffer);
 else if(bytes[0]===254&&bytes[1]===255)str=new TextDecoder('utf-16be').decode(buffer);
 else{try{str=new TextDecoder('utf-8',{fatal:true}).decode(buffer);}catch{str=new TextDecoder('windows-1252').decode(buffer);}}
 if(/[\u0000\uFFFD]/.test(str))throw Error('Não consegui ler a codificação deste TXT.');
 return str;
}
// Validate the layout, not which client issued the order. Leave checksum/API lookup to enrichment.
function csDocument(value){
 const raw=String(value??'').trim().toUpperCase();
 const cpf=/^(?:\d{11}|\d{3}\.\d{3}\.\d{3}-\d{2})$/;
 const cnpj=/^(?:[A-Z0-9]{12}\d{2}|[A-Z0-9]{2}\.[A-Z0-9]{3}\.[A-Z0-9]{3}\/[A-Z0-9]{4}-\d{2})$/;
 const clean=raw.replace(/\s*([.\/-])\s*/g,'$1');
 return cpf.test(clean)||cnpj.test(clean)?clean:'';
}
const csDocKey=value=>csDocument(value).replace(/[.\/-]/g,'');
function csFieldCount(f,min,max=min){
 return f.length>=min&&f.slice(max).every(v=>v==='');
}
function csDate(value){
 const br=/^(\d{1,2})([/-])(\d{1,2})\2(\d{4})$/.exec(value);
 const iso=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
 if(!br&&!iso)throw Error('Linha 1: data do pedido não reconhecida. Confira o formato do TXT exportado pelo C&S.');
 const [d,m,y]=(br?[br[1],br[3],br[4]]:[iso[3],iso[2],iso[1]]).map(Number),dt=new Date(Date.UTC(y,m-1,d));
 if(dt.getUTCDate()!==d||dt.getUTCMonth()!==m-1||dt.getUTCFullYear()!==y)throw Error('Linha 1: data do pedido inválida.');
 return value;
}
function csParse(raw){
 const source=raw.replace(/^\uFEFF/,'').split(/\r\n|\r|\n/).map((line,i)=>({i:i+1,f:line.split('|').map(s=>s.trim())})).filter(x=>x.f.some(Boolean));
 if(source.length<2||source[0].f[0]!=='1')throw Error('Cabeçalho C&S não reconhecido; nenhum dado foi importado.');
 const {f:h}=source[0];
 // Both observed layouts keep the stable prefix; newer files append empty/zero fields.
 if(h.length<19||h.length>64)throw Error('Linha 1: quantidade de campos do cabeçalho não reconhecida. Confira o TXT exportado pelo C&S.');
 const hasExtra=v=>v!==''&&!/^0+(?:[,.]0+)?$/.test(v);
 if(h.slice(19).some(hasExtra))throw Error('Linha 1: o cabeçalho tem campos adicionais preenchidos que ainda não são reconhecidos. Nenhum pedido foi criado.');
 const date=csDate(h[2]),doc=csDocument(h[8]);
 if(h.slice(12,17).some(hasExtra)||hasExtra(h[18]))throw Error('Cabeçalho tem valores adicionais não mapeados; confira o layout antes da importação.');
 const detail=source.slice(1);
 if(detail.some(x=>!['2','3'].includes(x.f[0]))||detail.filter(x=>x.f[0]==='2').length>1||detail.some(x=>x.f[0]==='2'&&(x.f.slice(1).some(Boolean))))throw Error('Existe um bloco extra não reconhecido; nenhum dado foi importado.');
 let cents=0n, alerts=[];
 const items=detail.filter(x=>x.f[0]==='3').map(({i,f})=>{
  if(!csFieldCount(f,7,9)||!/^@?\d{1,30}$/.test(f[1])||!f[2]||f[2].length>12||!f[3]||(f[7]&&f[7]!==f[1])||(f[8]&&f[8]!=='N'))throw Error('Linha '+i+': item com estrutura diferente da amostra.');
  const q=csDec(f[4],i,'quantidade'),p=csDec(f[5],i,'preço unitário'),total=csDec(f[6],i,'valor da linha',2);
  const qty=Number(csNumberText(q).replace(',','.')), tc=csScaled(total,2);
  if(qty<=0||qty>1e7)throw Error('Linha '+i+': quantidade fora da faixa.');
  const calc=(csScaled(q)*csScaled(p)+5000000000n)/10000000000n;
  if(calc!==tc)alerts.push('Linha '+i+': quantidade × preço arredondado dá R$ '+centsText(calc)+', mas o arquivo informa R$ '+total+'.');
  cents+=tc;
  const unit=f[2].toUpperCase();return {code:f[1],unit,name:f[3],q,p,total,qty,sku:csKey(f[1],unit)};
 });
 if(!items.length)throw Error('Este TXT não tem itens.');
 return {date,doc,docOriginal:doc===h[8]?undefined:h[8],notes:h[11],items,total:centsText(cents),alerts,
  signature:JSON.stringify(source.map(({f},i)=>Array.from({length:i===0?20:f[0]==='2'?4:10},(_,j)=>f[j]??'')))};
}
function addCSOrder(s,record,ref,client,address,day=csToday(),enrichment={}){
 if(!ref||ref.length>64)throw Error('Informe uma referência de pedido de até 64 caracteres.');
 const code=csDocKey(record.doc);
 if(!code)throw Error('Confirme o CNPJ ou CPF do cliente antes de importar.');
 if(s.orders.some(o=>o.stage!=='cancelled'&&o.cs&&((o.cs.signature&&o.cs.signature===record.signature)||(csDocKey(o.cs.doc)===code&&o.cs.ref.toUpperCase()===ref.toUpperCase()))))throw Error('Este pedido já foi importado. Nenhuma ordem duplicada foi criada.');
 if(s.orders.some(o=>o.stage!=='cancelled'&&o.cs?.digest&&o.cs.digest===record.digest))throw Error('Este pedido já foi importado. Nenhuma ordem duplicada foi criada.');
 const auto=csAutoPlan(s,record.items);
 for(const [n,item] of record.items.entries())if(!auto?.[n]?.auto&&!placeholder(item)&&!Object.hasOwn(s.products,item.sku)){
  s.products[item.sku]={name:item.name,code:item.code,unit:item.unit,qty:0,cost:null,supplier:'Cadastro C&S'};
 }
 const id=newOrderId(s),cs={...record,ref,client,address,day,registeredAddress:enrichment.registeredAddress||'',cadSource:enrichment.source||'',cadCheckedAt:enrichment.checkedAt||''};
 if(cs.digest)delete cs.signature;
 const order={id,destination:client||'Cliente não identificado pelo nome',stage:'open',createdDay:day,cs};
 if(auto)order.csPlan=auto.map(({key,qty,removed})=>({key,qty,removed}));
 order.lines=sumLines(csPlan(order));s.orders.unshift(order);
 return auto?auto.filter(l=>l.auto).length:0;
}
// De-para C&S -> estoque: "código:unidade" do C&S (com ou sem @) aponta para um produto real e uma proporção.
const csMapKey=item=>String(item.code||'').replace(/^@/,'').trim()+':'+String(item.unit||'').trim().toUpperCase();
function csMapped(s,item){
 const m=s.csMappings?.[csMapKey(item)],p=m&&s.products[m.key];
 if(!p||!physical(p)||!(m.den>0)||!(m.num>0))return null;
 let key=m.key,qty=round(item.qty*m.num/m.den);
 if(p.stockKey&&!Number.isInteger(qty)){key=p.stockKey;qty=round(item.qty*m.num*p.unitsPerPack/m.den);}
 return qty>0&&s.products[key]?{key,qty}:null;
}
function csAutoPlan(s,items){
 let used=false;
 const plan=items.map(i=>{const hit=csMapped(s,i);if(!hit)return {key:placeholder(i)?'':i.sku,qty:i.qty,removed:false};used=true;return {...hit,removed:false,auto:true};});
 return used?plan:null;
}
function csNeeds(s,day){
 const open=s.orders.filter(o=>!isTerminal(o)&&o.cs?.day===day), m=new Map();
 for(const o of open)for(const l of asStockLines(s,orderLines(o))){
  const p=s.products[l.key];if(!physical(p))continue;
  const a=m.get(l.key)||{key:l.key,code:p.code,name:p.name,unit:p.unit,demand:0,reserved:round(reservedBase(s,l.key)-open.reduce((v,o)=>v+heldBase(s,o,l.key),0))};
  a.demand=round(a.demand+l.qty);m.set(l.key,a);
 }
 const rows=[...m.values()].sort((a,b)=>a.name.localeCompare(b.name,'pt-BR')||a.key.localeCompare(b.key));
 return {rows, count:open.length, fingerprint:JSON.stringify([open.map(o=>o.id).sort(),rows.map(r=>[r.key,r.demand,r.reserved])])};
}
function csRelease(s,day,counts,fingerprint){
 const list=csNeeds(s,day);
 if(fingerprint!==list.fingerprint||!list.rows.length)throw Error('A demanda mudou. Confira a lista atual antes de liberar.');
 if(counts.length!==list.rows.length||counts.some(v=>!Number.isFinite(v)||v<0||v>1e9))throw Error('Informe uma contagem física válida para cada item, inclusive zero.');
 if(list.rows.some((r,i)=>s.products[r.key].sharedPackStock&&!Number.isInteger(counts[i])))throw Error('Na contagem de embalagens vinculadas, informe o total em unidades inteiras.');
 if(list.rows.some((r,i)=>counts[i]<reservedBase(s,r.key)))throw Error('A contagem está abaixo do total reservado. Confira a separação e acerte a divergência antes de liberar.');
 const rows=list.rows.map((r,i)=>({...r,counted:counts[i],buy:round(Math.max(0,r.demand-Math.max(0,counts[i]-r.reserved)))}));
 s.csReleases??={}; const rev=(s.csReleases[day]?.rev||0)+1;
 const candidates=s.orders.filter(o=>o.stage==='open'&&o.cs?.day===day&&!csPending(o)).slice().reverse();
 for(const row of rows){
  const dayHeld=s.orders.filter(o=>!isTerminal(o)&&o.cs?.day===day).reduce((v,o)=>v+heldBase(s,o,row.key),0);
  let cap=round(Math.min(availableBase(s,row.key),Math.max(0,row.counted-row.reserved-dayHeld)));
  row.newlyReserved=0;
  for(const o of candidates){
   if(cap<=0)break;
   for(const l of orderLines(o)){
    if(stockBase(s,l.key)!==row.key||cap<=0)continue;
    const factor=packSize(s,l.key),needed=round(l.qty-held(o,l.key));
    const add=factor===1?(s.products[row.key].sharedPackStock?Math.floor(Math.min(cap,needed)):round(Math.min(cap,needed))):Math.floor(Math.min(cap/factor,needed));
    if(add<=0)continue;
    o.holds=sumLines([...(o.holds||[]),{key:l.key,qty:add}]);
    const amount=asBase(s,l.key,add);cap=round(cap-amount);row.newlyReserved=round(row.newlyReserved+amount);
   }
  }
 }
 s.csReleases[day]={rows,rev,fingerprint,releasedAt:new Date().toISOString(),orderCount:list.count};
}
function csExample(no=1){
 const items=no===1?[['0101','PCT','Arroz teste 5 kg','20','23,125','462,5'],['0202','UN','Óleo teste 900 ml','6','6,50','39']]:[['0101','PCT','Arroz teste 5 kg','8','23,125','185']];
 return ['1|1|03/12/2026||||2||00.000.000/0001-00||2|Pedido fictício '+no+'|0|0|0|0|0|N|0|','2|||',...items.map(i=>'3|'+i.join('|')+'|'+i[0]+'|N|')].join('\r\n');
}
