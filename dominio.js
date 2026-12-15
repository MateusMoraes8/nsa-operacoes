const round=n=>Math.round(n*1e6)/1e6;
// Embalagens que podem ser abertas em unidades. "Vendido fechado" = 1 unidade por embalagem (sem conversão).
const PACK_KINDS=[
 ['fardo',/^(FD|FDS|FDO|FAR|FRD|FARD|FARDO|FARDOS)$/],
 ['caixa',/^(CX|CXS|CXA|CAX|CAIX|CAIXA|CAIXAS)$/],
 ['pacote',/^(PT|PCT|PCTS|PCTE|PAC|PACT|PACOT|PACOTE|PACOTES|PK)$/],
 ['display',/^(DP|DSP|DISP|DISPLAY|DISPLAYS)$/],
 ['saco',/^(SC|SCO|SCS|SACO|SACOS|SACA|SACAS)$/],
 ['bandeja',/^(BJ|BDJ|BAND|BANDEJA|BANDEJAS)$/]
];
function packKind(unit){
 const token=String(unit||'').trim().toUpperCase();
 for(const [kind,re] of PACK_KINDS)if(re.test(token))return kind;
 return '';
}
const isPack=unit=>!!packKind(unit);
// GR = garrafa, contada como unidade.
const isEach=unit=>/^(UN|UND|UNID|UNIDS|UNIDADE|UNIDADES|UND\d{1,2}|UN\d{1,2}|GR|GRF|GF|GARRAFA|GARRAFAS)$/i.test(String(unit||'').trim());
const unitNormS=u=>/^(KG\d{0,2}|KGS|KILO|KILOS|QUILO|QUILOS)$/i.test(String(u||'').trim())?'KG':/^(L|LT\d{0,2}|LTS|LITRO|LITROS)$/i.test(String(u||'').trim())?'L':'';
const sameStockUnit=(a,b)=>a===b||(unitNormS(a)!==''&&unitNormS(a)===unitNormS(b))||(isPack(a)&&packKind(a)===packKind(b))||(isEach(a)&&isEach(b));
const stockBase=(s,k)=>s.products[k]?.stockKey||k;
const packSize=(s,k)=>s.products[k]?.unitsPerPack||1;
const asBase=(s,k,q)=>round(q*packSize(s,k));
const fromBase=(s,k,q)=>round(q/packSize(s,k));
const onHand=(s,k)=>fromBase(s,k,s.products[stockBase(s,k)]?.qty||0);
function holdsFor(o){return o.stage==='reserved'?o.lines:o.stage==='picking'?o.pick?.holds||[]:o.stage==='open'?o.holds||[]:[];}
function held(o,k){return round(holdsFor(o).filter(l=>l.key===k).reduce((sum,l)=>sum+l.qty,0));}
function heldBase(s,o,k){return round(holdsFor(o).reduce((sum,l)=>sum+(stockBase(s,l.key)===k?asBase(s,l.key,l.qty):0),0));}
function reservedBase(s,k){return round(s.orders.reduce((sum,o)=>sum+heldBase(s,o,k),0));}
function reserved(s,k){return fromBase(s,k,reservedBase(s,stockBase(s,k)));}
function availableBase(s,k){return round((s.products[k]?.qty||0)-reservedBase(s,k));}
const available=(s,k)=>fromBase(s,k,availableBase(s,stockBase(s,k)));
const asStockLines=(s,lines)=>sumLines(lines.map(({key,qty})=>({key:stockBase(s,key),qty:asBase(s,key,qty)})));
// Lê na descrição quantas unidades vêm na embalagem: "30X1 KG", "12 × 500 mL", "C/12", "30UN".
function packFromName(name){
 const text=String(name||''),found=new Set();
 for(const re of [/(?:^|[\s(])([0-9]{1,5})\s*[x×]\s*[0-9]+(?:[,.][0-9]+)?\s*(?:KG|MG|ML|LT|G|L|UN|UND)(?=$|[\s),;/])/gi,/(?:^|[\s(])(?:C\/|COM\s+)\s*([0-9]{1,5})(?:\s*(?:UN|UND|UNID|UNIDADES))?(?=$|[\s),;/])/gi,/(?:^|[\s(])([0-9]{1,5})\s*(?:UN|UND|UNID|UNIDADES)(?=$|[\s),;/])/gi])
  for(const m of text.matchAll(re))found.add(Number(m[1]));
 const values=[...found].filter(n=>n>=2);
 return values.length===1&&found.size===1?values[0]:0;
}
function packEvidence(l){
 if(!isPack(l.unit))return {factor:0,label:''};
 const ratio=Math.round(l.taxQty/l.qty),kind=packKind(l.unit);
 const tax=isEach(l.taxUnit)&&ratio>=2&&ratio<=100000&&round(l.qty*ratio)===round(l.taxQty)?ratio:0;
 const desc=packFromName(l.name);
 if(tax&&desc&&tax!==desc)return {factor:0,label:'A unidade tributável e a descrição indicam embalagens diferentes. Confira a embalagem.'};
 if(tax)return {factor:tax,label:'Unidade tributável sugere '+tax+' por '+kind+'. Confira a embalagem.'};
 if(desc)return {factor:desc,label:'Descrição da nota sugere '+desc+' por '+kind+'. Confira a embalagem.'};
 return {factor:0,label:''};
}
function status(s,o){
 if(o.stage==='cancelled')return 'Cancelado';
 if(o.stage==='shipped')return 'Pronto para entrega';
 if(csPending(o))return 'Revisar itens @';
 if(o.stage==='reserved')return 'Em separação';
 if(o.stage==='picking')return o.pick?.waiting?'Separado com falta':'Em separação';
 const lines=orderLines(o),valid=lines.every(l=>physical(s.products[l.key])&&(!s.products[stockBase(s,l.key)].sharedPackStock||Number.isInteger(asBase(s,l.key,l.qty))));
 if(lines.length&&valid&&asStockLines(s,lines).every(l=>round(availableBase(s,l.key)+heldBase(s,o,l.key))>=l.qty))return 'Apta para separar';
 return o.holds?.length?'Reserva parcial':'Aguardando estoque';
}
function bindPack(s,k,factor,chosen,existingConfirmed=false){
 const item=s.products[k];
 if(!Number.isInteger(factor)||factor<2||factor>100000)throw Error('Informe quantas unidades inteiras vêm em cada fardo ou caixa.');
 if(item.stockKey){
  if(item.unitsPerPack!==factor||(chosen&&chosen!==item.stockKey))throw Error('A embalagem mudou. Use um cadastro separado para a nova embalagem; a conversão anterior foi mantida.');
  return item.stockKey;
 }
 const unitKey=chosen||'un:'+k;
 if(chosen&&(!Object.hasOwn(s.products,chosen)||!physical(s.products[chosen])||s.products[chosen].stockKey||!isEach(s.products[chosen].unit)))throw Error('Escolha um cadastro válido em unidades.');
 const units=s.products[unitKey];
 if(units&&(units.stockKey||!isEach(units.unit)))throw Error('O cadastro em unidade não é compatível.');
 if(units&&!Number.isInteger(units.qty))throw Error('Confira o saldo em unidades inteiras antes de vincular a embalagem.');
 if(item.qty>0&&!existingConfirmed)throw Error('Esse cadastro já tem saldo. Confirme que a quantidade de unidades por embalagem é a mesma no estoque.');
 if(units?.qty>0&&item.qty>0)throw Error('As duas apresentações já têm saldo. Confira e ajuste o saldo antes de vincular para não contar mercadoria duas vezes.');
 const previous=round(item.qty*factor);
 if(!Number.isInteger(previous))throw Error('O saldo atual da embalagem não equivale a unidades inteiras. Confira antes de vincular.');
 // Do not reinterpret an order already reserved against another counting unit if it has a fractional unit balance.
 if(s.orders.some(o=>holdsFor(o).some(l=>l.key===k&&!Number.isInteger(round(l.qty*factor)))))throw Error('Há uma reserva nessa embalagem que não fecha em unidades inteiras. Confira a reserva antes de vincular.');
 if(!units)s.products[unitKey]={name:item.name,code:item.code,unit:'UN',qty:0,cost:null,supplier:item.supplier};
 const base=s.products[unitKey];base.qty=round(base.qty+previous);base.sharedPackStock=true;if(base.cost==null&&item.cost!=null)base.cost=item.cost/factor;
 item.qty=0;item.stockKey=unitKey;item.unitsPerPack=factor;
 return unitKey;
}
function confirmNote(s,id,counts,stockKeys,factors=[],unitKeys=[],existingPacks=[]){
 const n=s.notes.find(x=>x.id===id);if(!n||n.stage==='confirmed')throw Error('Nota já conferida.');
 if(counts.length!==n.lines.length||counts.some((v,i)=>!Number.isFinite(v)||v<0||v>n.lines[i].qty))throw Error('Informe quantidades entre zero e o total da nota em todas as linhas.');
 n.lines.forEach((l,i)=>{
  let target=stockKeys?.[i]||l.key;while(s.products[target]?.mergedInto)target=s.products[target].mergedInto;
  const p=s.products[target];
  if(!physical(p)||!sameStockUnit(p.unit,l.unit))throw Error('Vínculo inválido: confira a unidade do item.');
  let base=target;
  const closed=isPack(l.unit)&&counts[i]>0&&(factors[i]===1||(!factors[i]&&p.closedPack&&!p.stockKey));
  if(closed){
   if(p.stockKey)throw Error(l.name+': este cadastro já abre em '+p.unitsPerPack+' unidades por embalagem. Informe esse número.');
   p.closedPack=true;l.closedPack=true;
  }else if(isPack(l.unit)&&counts[i]>0){
   const factor=factors[i]||(!packEvidence(l).label&&p.unitsPerPack);
   if(!factor)throw Error(l.name+': confirme quantas unidades vêm na embalagem (ou 1, se é vendida fechada).');
   base=bindPack(s,target,factor,unitKeys[i]||'',existingPacks[i]===true);
   l.unitsPerPack=factor;l.stockUnitKey=base;l.receivedUnits=asBase(s,target,counts[i]);
   if(!Number.isInteger(l.receivedUnits))throw Error(l.name+': a quantidade recebida não equivale a unidades inteiras.');
  }
  if(s.products[base].sharedPackStock&&!Number.isInteger(asBase(s,target,counts[i])))throw Error(l.name+': informe uma quantidade que corresponda a unidades inteiras.');
  if(counts[i]>0){const b=s.products[base];b.qty=round(b.qty+asBase(s,target,counts[i]));p.cost=l.cost;b.cost=l.cost/packSize(s,target);s.nfStockMappings??={};s.nfStockMappings[l.key]=target;}
  l.received=counts[i];l.stockKey=target;
 });
 n.stage='confirmed';n.confirmedAt=new Date().toISOString();
}
function reserve(s,id){const o=s.orders.find(x=>x.id===id);if(!o||status(s,o)!=='Apta para separar')throw Error('Estoque insuficiente, embalagem a revisar ou ordem já movimentada.');o.stage='reserved';delete o.holds;}
function ship(s,id){
 const o=s.orders.find(x=>x.id===id);if(!o||o.stage!=='reserved')throw Error('Separe a mercadoria antes de expedir.');
 const stockLines=asStockLines(s,o.lines);
 if(csPending(o)||!o.lines.length||o.lines.some(l=>!physical(s.products[l.key]))||stockLines.some(l=>s.products[l.key].qty<reservedBase(s,l.key)||(s.products[l.key].sharedPackStock&&!Number.isInteger(l.qty))))throw Error('Revise os itens e o saldo físico antes de expedir.');
 for(const l of stockLines)s.products[l.key].qty=round(s.products[l.key].qty-l.qty);
 const at=new Date().toISOString();
 o.delivered=sumLines([...(o.delivered||[]),...o.lines]);(o.deliveries??=[]).push({at,lines:o.lines.map(l=>({...l}))});
 o.stage='shipped';o.shippedAt=at;o.finishedDay=csToday();
}
function addNote(s,n){
 if(s.notes.some(x=>x.id===n.id))throw Error('Esta chave da NF-e já foi importada. O estoque não mudou.');
 const seen=new Map();
 for(const l of n.lines){
  const found=s.products[l.key];
  if(found&&!sameStockUnit(found.unit,l.unit)){
   if(found.stockKey&&isEach(l.unit))l.key=found.stockKey;
   else throw Error('Unidade divergente no código '+l.code+'. Revise o cadastro antes de importar.');
  }
  if(seen.has(l.key)&&!sameStockUnit(seen.get(l.key),l.unit))throw Error('A nota repete o mesmo código com unidades diferentes.');
  seen.set(l.key,l.unit);
 }
 for(const l of n.lines)if(!s.products[l.key])s.products[l.key]={name:l.name,code:l.code,unit:l.unit,qty:0,cost:null,supplier:n.supplier};
 s.notes.unshift(n);
}
const key=(issuer,code)=>issuer+':'+code;

// Entrega parcial: baixa só o que sai agora; o restante continua no pedido.
function subtractLines(lines,minus){
 const m=new Map((minus||[]).map(l=>[l.key,l.qty]));
 return lines.map(l=>{const q=round(l.qty-(m.get(l.key)||0));m.set(l.key,Math.max(0,round((m.get(l.key)||0)-l.qty)));return {key:l.key,qty:q};}).filter(l=>l.qty>0);
}
function shipPartial(s,id,qtys){
 const o=s.orders.find(x=>x.id===id);
 if(!o||isTerminal(o))throw Error('Ordem não encontrada ou já finalizada.');
 if(csPending(o))throw Error('A Gestão precisa revisar os itens @ antes da entrega.');
 if(!Array.isArray(qtys)||qtys.length!==o.lines.length)throw Error('Informe a quantidade de cada item.');
 const send=o.lines.map((l,i)=>{const q=qtys[i];if(typeof q!=='number'||!Number.isFinite(q)||q<0||round(q)>l.qty)throw Error((s.products[l.key]?.name||l.key)+': informe de 0 até '+l.qty+'.');return {key:l.key,qty:round(q)};}).filter(l=>l.qty>0);
 if(!send.length)throw Error('Informe ao menos um item para entregar agora.');
 if(send.some(l=>!physical(s.products[l.key])))throw Error('Revise os itens antes da entrega.');
 for(const l of asStockLines(s,send)){
  const p=s.products[l.key];
  if(p.sharedPackStock&&!Number.isInteger(l.qty))throw Error(p.name+': a entrega precisa fechar em unidades inteiras.');
  if(l.qty>round(availableBase(s,l.key)+heldBase(s,o,l.key))||l.qty>p.qty)throw Error(p.name+': saldo insuficiente para esta entrega.');
 }
 for(const l of asStockLines(s,send))s.products[l.key].qty=round(s.products[l.key].qty-l.qty);
 const at=new Date().toISOString();
 o.lines=subtractLines(o.lines,send);
 if(o.holds){o.holds=subtractLines(o.holds,send);if(!o.holds.length)delete o.holds;}
 o.delivered=sumLines([...(o.delivered||[]),...send]);(o.deliveries??=[]).push({at,lines:send,partial:true});
 if(!o.lines.length){o.stage='shipped';o.shippedAt=at;o.finishedDay=csToday();delete o.holds;}
 return send;
}

// ===== Separação por checkout (leitura de código de barras) =====
// Código de barras: só dígitos/letras; GTIN (8, 12, 13 ou 14 dígitos) precisa ter o dígito verificador certo.
function barcodeNorm(v){return String(v??'').replace(/\s+/g,'').toUpperCase();}
function gtinValid(c){
 if(!/^\d+$/.test(c)||![8,12,13,14].includes(c.length))return false;
 const d=c.split('').map(Number),check=d.pop();let sum=0;
 d.reverse().forEach((n,i)=>{sum+=n*(i%2?1:3);});
 return (10-sum%10)%10===check;
}
function barcodeOK(c){
 if(!/^[0-9A-Z.\-]{4,40}$/.test(c))return false;
 if(/^\d+$/.test(c)&&[8,12,13,14].includes(c.length))return gtinValid(c);
 return true;
}
// Quanto um item bipado (produto pk, quantidade q na unidade dele) vale na unidade da linha do pedido (lk).
// Embalagens e unidades se convertem pelas unidades por embalagem; KG, LT etc. só com a mesma unidade.
// Peso (kg) de 1 unidade/embalagem pelo nome: "FILE ... 1KG" = 1; "500G" = 0,5; fardo "10X1KG" = 10.
// Variações de unidade vindas das notas: KG9, KGS, KG1… = quilo; LT, LTS… = litro.
const isKg=u=>/^(KG\d{0,2}|KGS|KILO|KILOS|QUILO|QUILOS|QUILOGRAMA|QUILOGRAMAS)$/i.test(String(u||'').trim());
const isLitre=u=>/^(L|L\d|LT\d{0,2}|LTS|LITRO|LITROS)$/i.test(String(u||'').trim());
const unitNorm=u=>isKg(u)?'KG':isLitre(u)?'L':String(u||'').trim().toUpperCase();
function unitKg(s,k){
 const p=s.products[k];if(!p)return null;
 const n=String(p.name||'').toUpperCase().replace(/(\d),(\d)/g,'$1.$2'),w=(v,u)=>Number(v)*(u==='KG'?1:0.001);
 const multi=[...n.matchAll(/(\d+)\s*X\s*(\d+(?:\.\d+)?)\s*(KG|GR|G)(?![A-Z])/g)].pop();
 if(isPack(p.unit)){if(!multi)return null;const v=w(multi[2],multi[3]==='KG'?'KG':'G')*(packSize(s,k)>1?packSize(s,k):Number(multi[1]));return v>0?v:null;}
 if(!isEach(p.unit)||multi)return null;
 const all=[...n.matchAll(/(\d+(?:\.\d+)?)\s*(KG|GR|G)(?![A-Z])/g)];if(all.length!==1)return null;
 const v=w(all[0][1],all[0][2]==='KG'?'KG':'G');return v>0?v:null;
}
function pickEquiv(s,lk,pk,q){
 const lp=s.products[lk],pp=s.products[pk];if(!lp||!pp)return null;
 const counted=u=>isPack(u)||isEach(u);
 if(counted(lp.unit)&&counted(pp.unit))return round(q*packSize(s,pk)/packSize(s,lk));
 if(unitNorm(lp.unit)===unitNorm(pp.unit))return round(q); // KG = KGS = KG9
 // Conversão informada uma vez pela Gestão (unidades que o sistema não reconhece sozinho).
 const f=s.unitConv?.[pk+'>'+lk];if(f>0)return round(q*f);
 // Pedido em unidade (pacote de 1 kg) e produto entregue a granel em KG (ou o contrário).
 if(counted(lp.unit)&&isKg(pp.unit)){const kg=unitKg(s,lk);if(kg)return round(q/kg);}
 if(isKg(lp.unit)&&counted(pp.unit)){const kg=unitKg(s,pk);if(kg)return round(q*kg);}
 return null;
}
function pickDone(s,o){return o.lines.map((l,i)=>round((o.pick?.items||[]).filter(it=>it.line===i).reduce((v,it)=>v+(pickEquiv(s,l.key,it.key,it.qty)||0),0)));}
function pickComplete(s,o){const d=pickDone(s,o);return o.lines.every((l,i)=>d[i]>=round(l.qty-1e-6));}
// Reserva durante a separação: o que já foi bipado + o que ainda falta dos produtos pedidos pelo cliente.
function pickHolds(s,o){
 const d=pickDone(s,o);
 return sumLines([...(o.pick?.items||[]).map(it=>({key:it.key,qty:it.qty})),...o.lines.map((l,i)=>({key:l.key,qty:Math.max(0,round(l.qty-d[i]))})).filter(l=>l.qty>0)]);
}
function pickRefresh(s,o){o.pick.holds=pickHolds(s,o);}
function pickStart(s,id,by){
 const o=s.orders.find(x=>x.id===id);
 if(!o||!['open','reserved','picking'].includes(o.stage))throw Error('Este pedido não pode ser separado agora.');
 if(csPending(o))throw Error('A Gestão precisa revisar os itens @ antes da separação.');
 if(!o.lines.length)throw Error('O pedido não tem itens para separar.');
 if(o.stage!=='picking'){o.stage='picking';delete o.holds;o.pick={by,at:new Date().toISOString(),items:[]};pickRefresh(s,o);}
 return o;
}
function pickAdd(s,id,line,key,q,code,by){
 const o=s.orders.find(x=>x.id===id);
 if(!o||o.stage!=='picking')throw Error('Toque em "Separar por checkout" antes de bipar.');
 const l=o.lines[line];if(!Number.isInteger(line)||!l)throw Error('Escolha o item do pedido que está separando.');
 const p=s.products[key];if(!physical(p))throw Error('Produto não encontrado no estoque.');
 if(!(q>0))throw Error('Informe a quantidade separada.');
 const eq=pickEquiv(s,l.key,key,q);
 if(eq==null)throw Error(p.name+' ('+p.unit+') não pode substituir '+s.products[l.key].name+' ('+s.products[l.key].unit+'): unidades diferentes.');
 const done=pickDone(s,o)[line],left=round(l.qty-done);
 if(round(done+eq)>round(l.qty+1e-6))throw Error('Passou da quantidade pedida. Faltam só '+left+' '+s.products[l.key].unit+' neste item.');
 const base=stockBase(s,key),mine=round((o.pick.items||[]).filter(it=>stockBase(s,it.key)===base).reduce((v,it)=>v+asBase(s,it.key,it.qty),0)+asBase(s,key,q));
 const others=round(reservedBase(s,base)-heldBase(s,o,base)),free=round((s.products[base]?.qty||0)-others);
 if(s.products[base]?.sharedPackStock&&!Number.isInteger(asBase(s,key,q)))throw Error(p.name+': a quantidade precisa fechar em unidades inteiras.');
 if(mine>free)throw Error(p.name+': o saldo do sistema não cobre essa quantidade (disponível: '+Math.max(0,fromBase(s,key,round(free-mine+asBase(s,key,q))))+' '+p.unit+'). Peça à Gestão para conferir o saldo.');
 const item={id:crypto.randomUUID().slice(0,8),line,key,qty:round(q),code:code||'',by,at:new Date().toISOString()};
 o.pick.items.push(item);delete o.pick.waiting;pickRefresh(s,o);
 return item;
}
function pickDel(s,id,itemId){
 const o=s.orders.find(x=>x.id===id);if(!o||o.stage!=='picking')throw Error('Este pedido não está em separação.');
 const i=o.pick.items.findIndex(it=>it.id===itemId);if(i<0)throw Error('Item já apagado.');
 const [gone]=o.pick.items.splice(i,1);delete o.pick.waiting;pickRefresh(s,o);return gone;
}
// Baixa o estoque do que foi bipado e deixa o pedido "Pronto para entrega".
function pickShip(s,o,by,short){
 const items=o.pick.items;if(!items.length)throw Error('Nada foi separado ainda. Para não entregar nada, cancele o pedido.');
 const lines=sumLines(items.map(it=>({key:it.key,qty:it.qty})));
 for(const l of asStockLines(s,lines)){const p=s.products[l.key];if(p.qty<l.qty)throw Error(p.name+': o saldo do sistema ('+p.qty+') é menor do que o separado ('+l.qty+'). Peça à Gestão para conferir o saldo.');if(p.sharedPackStock&&!Number.isInteger(l.qty))throw Error(p.name+': a separação precisa fechar em unidades inteiras.');}
 for(const l of asStockLines(s,lines))s.products[l.key].qty=round(s.products[l.key].qty-l.qty);
 const at=new Date().toISOString(),done=pickDone(s,o);
 const missing=o.lines.map((l,i)=>({key:l.key,qty:round(l.qty-done[i])})).filter(l=>l.qty>0);
 o.delivered=sumLines([...(o.delivered||[]),...lines]);
 (o.deliveries??=[]).push({at,by,lines,checkout:true,...(short?{short:true,missing}:{})});
 o.picked={by:o.pick.by,startedAt:o.pick.at,items,finishedBy:by,finishedAt:at,...(short?{missing,releasedBy:by}:{})};
 delete o.pick;o.stage='shipped';o.shippedAt=at;o.finishedDay=csToday();
 return {lines,missing};
}
function pickFinish(s,id,by){
 const o=s.orders.find(x=>x.id===id);if(!o||o.stage!=='picking')throw Error('Este pedido não está em separação.');
 if(pickComplete(s,o))return {done:true,...pickShip(s,o,by,false)};
 o.pick.waiting=true;o.pick.waitingAt=new Date().toISOString();o.pick.waitingBy=by;
 return {done:false};
}
function pickRelease(s,id,by){
 const o=s.orders.find(x=>x.id===id);if(!o||o.stage!=='picking')throw Error('Este pedido não está em separação.');
 return {done:true,...pickShip(s,o,by,!pickComplete(s,o))};
}

// ===== Unificar cadastros (mesmo produto, mesma marca e medida) =====
// O cadastro "from" (ex.: criado pela nota do fornecedor) passa a valer como "into" (ex.: o da C&S, usado nos pedidos).
// Nada é apagado: "from" fica guardado como unificado (mergedInto) e some das listas; o saldo, os códigos de barras,
// as embalagens, os pedidos em aberto e a memória das notas passam para "into". Próximas notas entram direto em "into".
function mergeProducts(s,from,into,by){
 const pf=s.products[from],pi=s.products[into];
 if(!from||!into||from===into)throw Error('Escolha dois cadastros diferentes.');
 if(!physical(pf)||!physical(pi))throw Error('Cadastro não encontrado.');
 if(pf.stockKey||pi.stockKey)throw Error('Escolha o cadastro em unidades (não a caixa ou o fardo): a embalagem acompanha automaticamente.');
 if(!sameStockUnit(pf.unit,pi.unit))throw Error('Unidades diferentes ('+pf.unit+' e '+pi.unit+'): não dá para unificar.');
 const moved=round(pf.qty||0);
 pi.qty=round((pi.qty||0)+moved);pf.qty=0;
 if(pf.cost!=null)pi.cost=pf.cost;
 if(pf.sharedPackStock)pi.sharedPackStock=true;
 const packs=[];for(const [k,p] of Object.entries(s.products))if(p.stockKey===from){p.stockKey=into;packs.push(k);}
 for(const b of Object.values(s.barcodes||{}))if(b.key===from)b.key=into;
 for(const [k,v] of Object.entries(s.nfStockMappings||{}))if(v===from)s.nfStockMappings[k]=into;
 for(const m of Object.values(s.csMappings||{}))if(m.key===from)m.key=into;
 const swap=ls=>ls&&sumLines(ls.map(l=>l.key===from?{...l,key:into}:l));
 for(const o of s.orders){
  if(isTerminal(o))continue;
  if(o.lines.some(l=>l.key===from))o.lines=o.lines.map(l=>l.key===from?{...l,key:into}:l);
  if(o.holds)o.holds=swap(o.holds);
  if(o.pick){for(const it of o.pick.items)if(it.key===from)it.key=into;pickRefresh(s,o);}
 }
 for(const q of s.quotes||[])for(const l of q.lines||[])if(l.key===from)l.key=into;
 pf.mergedInto=into;pf.mergedBy=by;pf.mergedAt=new Date().toISOString();
 return {moved,packs};
}

// ===== Corrigir a entrada de uma nota (Gestão) =====
// O Regis deu entrada no cadastro errado: o saldo que entrou por esta linha da nota vai para o cadastro certo,
// e as próximas notas desse item já entram no cadastro certo. Nada é apagado; a correção fica registrada na nota.
function noteFix(s,id,line,key,by){
 const n=s.notes.find(x=>x.id===id);if(!n||n.stage!=='confirmed')throw Error('Escolha uma nota já conferida.');
 const l=n.lines[line];if(!Number.isInteger(line)||!l)throw Error('Item da nota não encontrado.');
 if(!(l.received>0))throw Error('Este item não deu entrada no estoque (quantidade física 0).');
 const follow=k=>{let x=k;for(let i=0;i<10&&s.products[x]?.mergedInto;i++)x=s.products[x].mergedInto;return x;};
 const target=follow(l.stockKey),box=s.products[target];
 const oldBase=follow(l.stockUnitKey||box?.stockKey||target),units=round(l.receivedUnits??l.received);
 let to=follow(key);const tp=s.products[to];
 if(!physical(tp))throw Error('Escolha o cadastro certo.');
 if(tp.stockKey)to=follow(tp.stockKey);
 const nb=s.products[to],ob=s.products[oldBase];
 if(to===oldBase)throw Error('Este item já está nesse cadastro.');
 const opened=!!(l.unitsPerPack&&l.stockUnitKey);
 if(opened?!isEach(nb.unit):!sameStockUnit(nb.unit,ob.unit))throw Error('Unidade diferente: a nota entrou em '+ob.unit+' e o cadastro escolhido é '+nb.unit+'.');
 if(!(ob.qty>=units-1e-9))throw Error('Parte desse saldo já saiu de '+ob.name+' (saldo '+ob.qty+'). Corrija com "Ajustar saldo".');
 if(nb.sharedPackStock&&!Number.isInteger(units))throw Error('A quantidade precisa ser em unidades inteiras.');
 ob.qty=round(ob.qty-units);nb.qty=round((nb.qty||0)+units);if(ob.cost!=null&&nb.cost==null)nb.cost=ob.cost;
 const fix={at:new Date().toISOString(),by,from:oldBase,to,units};
 if(opened&&box&&box.stockKey===oldBase&&target!==to){box.stockKey=to;nb.sharedPackStock=true;l.stockUnitKey=to;}
 else if(!opened){s.nfStockMappings??={};s.nfStockMappings[l.key]=to;l.stockKey=to;}
 for(const b of Object.values(s.barcodes||{}))if(b.src==='nf'&&b.note===n.number&&(b.key===oldBase||(!opened&&b.key===target)))b.key=to;
 (l.fixes??=[]).push(fix);
 return {number:n.number,item:l.name,units,fromName:ob.name,toName:nb.name};
}
