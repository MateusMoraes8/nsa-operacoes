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
const sameStockUnit=(a,b)=>a===b||(isPack(a)&&packKind(a)===packKind(b))||(isEach(a)&&isEach(b));
const stockBase=(s,k)=>s.products[k]?.stockKey||k;
const packSize=(s,k)=>s.products[k]?.unitsPerPack||1;
const asBase=(s,k,q)=>round(q*packSize(s,k));
const fromBase=(s,k,q)=>round(q/packSize(s,k));
const onHand=(s,k)=>fromBase(s,k,s.products[stockBase(s,k)]?.qty||0);
function holdsFor(o){return o.stage==='reserved'?o.lines:o.stage==='open'?o.holds||[]:[];}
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
 if(o.stage==='shipped')return 'Expedida';
 if(csPending(o))return 'Revisar itens @';
 if(o.stage==='reserved')return 'Em separação';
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
  const target=stockKeys?.[i]||l.key,p=s.products[target];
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
