function parseXML(raw){
 if(raw.length>5e6||/<!DOCTYPE|<!ENTITY/i.test(raw))throw Error('Arquivo incompatível. Use um XML de NF-e de até 5 MB.');
 const doc=new DOMParser().parseFromString(raw,'application/xml');
 const pick=(p,t)=>Array.from(p?.children||[]).find(x=>x.localName===t);
 const val=(p,t)=>pick(p,t)?.textContent.trim()||'';
 const root=doc.documentElement, inf=pick(root.localName==='NFe'?root:pick(root,'NFe'),'infNFe');
 const id=inf?.getAttribute('Id')?.replace(/^NFe/,'')||'';
 const emit=pick(inf,'emit'), supplier=val(emit,'xNome');
 const issuer=val(emit,'CNPJ')||val(emit,'CPF'), number=val(pick(inf,'ide'),'nNF');
 if(!/^\d{44}$/.test(id)||!/^\d{11}(\d{3})?$/.test(issuer)||!supplier||!number)throw Error('Não encontrei uma NF-e válida para leitura neste XML.');
 const lines=Array.from(inf.children).filter(e=>e.localName==='det').map(d=>{
 const p=pick(d,'prod'),code=val(p,'cProd'),name=val(p,'xProd'),unit=val(p,'uCom').toUpperCase(),q=val(p,'qCom'),c=val(p,'vUnCom'),v=val(p,'vProd'),qty=Number(q),cost=Number(c);
 if(!code||!name||!unit||!q||!c||!Number.isFinite(qty)||qty<=0||!Number.isFinite(cost)||cost<0)throw Error('A nota tem item sem código, unidade, quantidade ou custo válido.');
 const total=v!==''&&Number.isFinite(Number(v))?Number(v):qty*cost;
 const taxUnit=val(p,'uTrib').toUpperCase(),taxQty=Number(val(p,'qTrib'));
 return {key:key(issuer,code),code,name,unit,qty,cost,total,taxUnit,taxQty,ean:val(p,'cEAN'),eanTrib:val(p,'cEANTrib')};
 });
 if(!lines.length)throw Error('A NF-e não tem itens para importar.');
 return {id,number,supplier,stage:'pending',lines};
}
const $=s=>document.getElementById(s);
const e=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const money=n=>n==null?'Não recebido':new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(n);
const quant=n=>Number(n).toLocaleString('pt-BR',{maximumFractionDigits:6});
const pill=(s,c='')=>'<span class="pill '+c+'">'+e(s)+'</span>';
let state={products:{},notes:[],orders:[],members:{},csReleases:{},csDrafts:{}}, view='Início', identity=null, revision=null,busy=false,csRaw='';
const names={gestao:'Gestão',compras:'Compras',almoxarifado:'Almoxarifado',expedicao:'Expedição',operacoes:'Estoque, Almoxarifado e Expedição',revogado:'Revogado'};
const can=(...roles)=>identity?.role==='gestao'||roles.includes(identity?.role)||(identity?.role==='operacoes'&&roles.some(r=>r==='almoxarifado'||r==='expedicao'));
const tabs=['Início','Pedidos C&S','Compras','Almoxarifado','Estoque','Expedição'];
// Quem trabalha no galpão (Regis, Tiago) vê só as abas da operação; Pedidos C&S e Compras ficam com Gestão e Compras.
const FLOOR_TABS=['Início','Almoxarifado','Estoque','Expedição'];
const tabsFor=role=>['operacoes','expedicao','almoxarifado'].includes(role)?FLOOR_TABS:tabs;
let csPreview=null,csRef='',csDay=csToday(),csFingerprint='',cadLookup=null;
const cadFallback='Consulta automática indisponível para este documento. Você pode preencher o nome e o endereço manualmente.';
function cadFields(){return document.querySelector('#csSave');}
function cadPaint(){
 const f=cadFields(); if(!f||cadLookup?.record!==csPreview)return; const d=cadLookup.data;
 if(d){for(const name of ['client','registeredAddress']){const input=f.elements.namedItem(name);if(input&&!input.value&&!input.dataset.edited)input.value=d[name];}}
 const note=$('cadLookupNote'),btn=$('cadRetry');if(note)note.textContent=cadLookup.message;if(btn)btn.hidden=!cadLookup.failed;
}
async function cadStart(record){
 const valid=cnpjDigits(record.doc); const cur={record,data:null,failed:false,message:valid?'Consultando razão social e endereço na BrasilAPI…':cadFallback};cadLookup=cur;cadPaint();
 if(!valid)return;
 try{const data=await cnpjFetch(record.doc);cur.data=data;cur.message=data.registeredAddress?'Cadastro consultado na BrasilAPI. Confirme os dados antes de importar.':'A BrasilAPI retornou a razão social, mas não o endereço cadastral.';}
 catch(err){cur.message=err.message;cur.failed=true;}
 if(cadLookup===cur&&csPreview===record)cadPaint();
}
function tell(s,bad=false){const el=$('message');el.hidden=!s;el.textContent=s;el.classList.toggle('bad',bad);}
function setView(v){view=v;render();}
const API=String(window.NSA_API||'').replace(/\/+$/,'');
const TOKEN_KEY='nsa-acesso';
let token='';
function readToken(){try{return localStorage.getItem(TOKEN_KEY)||'';}catch{return token;}}
function saveToken(t){token=t;try{if(t)localStorage.setItem(TOKEN_KEY,t);else localStorage.removeItem(TOKEN_KEY);}catch{}}
function tokenFrom(text){const m=/(?:^|[^a-f0-9])([a-f0-9]{64})(?![a-f0-9])/i.exec(' '+String(text||'').trim());return m?m[1].toLowerCase():'';}
async function api(path,opts={}){
 const headers={'x-nsa-token':token};if(opts.body)headers['Content-Type']='application/json';
 const res=await fetch(API+path,{cache:'no-store',...opts,headers});
 let out={};try{out=await res.json();}catch{out={error:'Resposta inválida do servidor.'};}
 if(res.status===401)showLogin(out.error);
 return {res,out};
}
function showLogin(msg){
 identity=null;$('app').hidden=true;$('login').hidden=false;$('identity').textContent='';
 $('loginMsg').textContent=msg||'';$('loginMsg').hidden=!msg;
}
async function refresh(){
 try{const {res,out}=await api('/state');
 if(!res.ok){if(res.status!==401){$('login').hidden=true;$('app').hidden=false;tell(out.error||'Não foi possível carregar os dados.',true);}return;}
 accept(out);render();}catch{$('login').hidden=true;$('app').hidden=false;tell('Não foi possível carregar o ambiente compartilhado. Confira a internet e clique em Atualizar dados.',true);$('identity').innerHTML='<button type="button" class="ghost small" id="refresh">Atualizar dados</button>';}
}
function accept(out){
 const drafts=revision===out.version?state.csDrafts||{}:{};state=out.state;state.csDrafts=drafts;identity=out.identity;revision=out.version;
 $('login').hidden=true;$('app').hidden=false;
 $('identity').innerHTML='<span>Olá, <strong>'+e(identity.name)+'</strong><small>'+e(names[identity.role])+'</small></span><button type="button" class="ghost small" id="refresh">Atualizar dados</button>';
}
async function perform(action,data,msg,after){
 if(busy||!identity)return false;
 busy=true;document.body.setAttribute('aria-busy','true');
 try{const {res,out}=await api('/action',{method:'POST',body:JSON.stringify({action,data,version:revision})});
 if(!res.ok){if(out.state){accept(out);render();}if(res.status!==401)tell(out.error,true);return false;}
 accept(out);if(after)after();render();tell(msg);return true;
 }catch{tell('Não foi possível confirmar a operação. Atualize os dados antes de repetir.',true);return false;}
 finally{busy=false;document.body.removeAttribute('aria-busy');}
}
function takeHashToken(){
 const fromHash=tokenFrom(location.hash);
 if(fromHash){saveToken(fromHash);history.replaceState(null,'',location.pathname+location.search);}
 return fromHash;
}
let installEvent=null;
const standalone=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
function installCard(){
 let hidden=false;try{hidden=localStorage.getItem('nsa-install-ok')==='1';}catch{}
 if(standalone()||hidden||innerWidth>900)return '';
 const ios=/iphone|ipad|ipod/i.test(navigator.userAgent);
 return '<section class="panel install"><h2>Instale o NSA no celular</h2>'+(installEvent?'<p>Fica um ícone na tela inicial e abre como aplicativo.</p><div class="actions"><button type="button" id="installApp">Instalar app</button><button type="button" class="ghost" id="installHide">Agora não</button></div>':ios?'<p>No iPhone: toque em <strong>Compartilhar</strong> (quadrado com seta) → <strong>Adicionar à Tela de Início</strong>. Ao abrir o ícone pela primeira vez, cole o seu link de acesso uma vez.</p><div class="actions"><button type="button" class="ghost" id="installHide">Entendi</button></div>':'<p>No Android (Chrome): toque nos <strong>três pontinhos</strong> → <strong>Instalar app</strong> ou <strong>Adicionar à tela inicial</strong>.</p><div class="actions"><button type="button" class="ghost" id="installHide">Entendi</button></div>')+'</section>';
}
function boot(){
 if('serviceWorker' in navigator&&location.protocol==='https:')navigator.serviceWorker.register('sw.js').catch(()=>{});
 addEventListener('beforeinstallprompt',ev=>{ev.preventDefault();installEvent=ev;if(view==='Início'&&identity)render();});
 if(!takeHashToken())token=readToken();
 window.addEventListener('hashchange',()=>{if(takeHashToken()&&API)void refresh();});
 if(!API){showLogin('Sistema ainda não configurado: falta o endereço do servidor em config.js.');return;}
 if(!token){showLogin('');return;}
 void refresh();
}
const table=(headers,rows)=>'<div class="table-wrap"><table><thead><tr>'+headers.map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>';
function nfAttribution(n){
 const fmt=value=>e(new Date(value).toLocaleString('pt-BR',{timeZone:CS_ZONE}));
 return (n.enteredBy?'<p class="sub">Lançada por <strong>'+e(n.enteredBy)+'</strong> em '+fmt(n.enteredAt)+'.</p>':'')+
 (n.confirmedBy?'<p class="sub">Conferida por <strong>'+e(n.confirmedBy)+'</strong> em '+fmt(n.confirmedAt)+'.</p>':'');
}
function nfStockSelect(l,preferred){
 const ok=preferred===l.key||(state.products[preferred]&&stockLinkable(preferred)&&physical(state.products[preferred])&&sameStockUnit(state.products[preferred].unit,l.unit));
 return picker({name:'stockKeys',kind:'nf',value:ok?preferred:l.key,lineKey:l.key,lineUnit:l.unit,aria:'Dar entrada em, para '+l.name});
}
function nfPackFields(l,p){
 const kind=packKind(l.unit),evidence=packEvidence(l),suggestion=evidence.factor,registered=p?.unitsPerPack||0,value=suggestion||(!evidence.label&&registered)||(p?.closedPack&&!p.stockKey?1:'')||'';
 return '<div data-pack-row><label>Unidades por '+kind+'<input aria-label="Unidades por '+kind+': '+e(l.name)+'" name="factors" type="number" min="1" max="100000" step="1" value="'+e(value)+'"></label>'+
 '<small data-pack-source>' +e(evidence.label||(registered?'Cadastro já vinculado a '+quant(registered)+' unidades.':p?.closedPack?'Cadastro marcado como vendido fechado.':'Confira quantas unidades vêm na embalagem.'))+'</small><small>Use <strong>1</strong> se o '+kind+' é separado e entregue sempre fechado.</small>'+
 '<label>Cadastro em unidade'+picker({name:'unitKeys',kind:'units',value:'',aria:'Cadastro em unidades para '+l.name})+'</label><label class="tick" data-existing-pack'+(p?.qty>0&&!p.stockKey?'':' hidden')+'><input type="checkbox" data-fd-existing-confirm> As embalagens em estoque têm a mesma quantidade de unidades</label></div>';
}

// Gestão: corrigir em qual cadastro uma linha da nota deu entrada (quando o Regis escolheu o produto errado).
let noteFixOpen='';
function noteFixCell(n,l,i){
 const fx=(l.fixes||[]).map(f=>'<br><small class="fixed">Corrigido por '+e(f.by)+' em '+e(fmtDate(f.at))+': '+quant(f.units)+' saiu de '+e(state.products[f.from]?.name||f.from)+' e entrou em '+e(state.products[f.to]?.name||f.to)+'</small>').join('');
 if(identity?.role!=='gestao'||!(l.received>0))return fx;
 const k=n.id+'|'+i,cur=state.products[l.stockUnitKey||state.products[l.stockKey]?.stockKey||l.stockKey];
 if(noteFixOpen!==k)return fx+'<br><small>Entrou em: '+e(cur?.name||'—')+'</small> <button type="button" class="ghost small" data-fix-open="'+e(k)+'">Corrigir produto</button>';
 return fx+'<form class="note-fix" data-id="'+e(n.id)+'" data-line="'+i+'"><small>Entrou em <strong>'+e(cur?.name||'—')+'</strong>. Escolha o produto certo: o saldo dessa linha ('+quant(l.receivedUnits??l.received)+' '+e(cur?.unit||'')+') muda de cadastro e as próximas notas desse item já entram nele.</small><label>Produto certo'+picker({name:'key',kind:'base',required:true,aria:'Produto certo para '+l.name})+'</label><div class="actions"><button>Corrigir</button><button type="button" class="ghost" data-fix-open="">Cancelar</button></div></form>';
}
function noteCard(n,check=false){
 const pending=n.stage==='pending',diff=!pending&&n.lines.some(l=>l.received!==l.qty),editable=check&&pending;
 const pack=n.lines.some(l=>isPack(l.unit)),cols=['Item','Unidade','Qtd. na nota','Valor unitário','Total do item'];
 if(editable||!pending)cols.push('Qtd. física');
 if(editable)cols.push('Dar entrada em');
 if(pack)cols.push(editable||!pending?'Conversão para unidades':'Embalagem (sugestão)');
 const rows=n.lines.map((l,i)=>{
  const preferred=state.nfStockMappings?.[l.key]||l.key;
  return '<tr data-nf-line data-factor="'+packEvidence(l).factor+'" data-evidence="'+e(packEvidence(l).label)+'"><td>'+e(l.name)+'<br><small>'+e(l.code)+'</small>'+(editable?nfSuggest(l):'')+(!pending?noteFixCell(n,l,i):'')+'</td><td>'+e(l.unit)+'</td><td>'+quant(l.qty)+'</td><td>'+money(l.cost)+'</td><td>'+money(l.total??l.qty*l.cost)+'</td>'+
  (editable?'<td><input required aria-label="Quantidade física: '+e(l.name)+'" type="number" step="any" min="0" max="'+l.qty+'" value="'+l.qty+'" name="counts"></td><td>'+nfStockSelect(l,preferred)+'</td>':!pending?'<td>'+quant(l.received)+'</td>':'')+
  (pack&&!editable&&pending?'<td>'+(isPack(l.unit)?e(packSuggestion(l)):'—')+'</td>':'')+(pack&&(editable||!pending)?'<td>'+(editable?(isPack(l.unit)?nfPackFields(l,state.products[preferred]):'<input type="hidden" name="factors" value=""><input type="hidden" name="unitKeys" value="">'+pill('Sem conversão')):l.unitsPerPack?quant(l.receivedUnits)+' UN · '+quant(l.unitsPerPack)+' por '+packKind(l.unit):l.closedPack?'Vendido fechado':'—')+'</td>':'')+'</tr>';
 });
 return '<article class="card"><div class="linehead"><div><h3>NF-e '+e(n.number)+'</h3><div class="sub">'+e(n.supplier)+'</div></div>'+pill(pending?'Aguardando conferência':diff?'Conferida com divergência':'Conferida',pending||diff?'warn':'good')+'</div><p class="mono sub">Chave: '+e(n.id)+'</p>'+nfAttribution(n)+(editable?'<form class="check" data-id="'+e(n.id)+'">':'')+table(cols,rows)+(editable?'<div class="actions"><button>Confirmar quantidade física</button><button type="button" class="ghost" data-note-discard="'+e(n.id)+'">Cancelar pré-entrada</button></div><p class="sub">Somente a quantidade conferida entra no saldo. '+(pack?'Confirme quantas unidades vêm em cada embalagem (fardo, caixa, pacote, display, saco ou bandeja), ou 1 se ela é entregue sempre fechada. A embalagem e a unidade usam o mesmo saldo.':'Diferenças ficam registradas na nota.')+'</p></form>':'')+'</article>';
}
function nfIntake(){
 return '<section class="panel"><h2>Pré-entrada de NF-e</h2><p class="sub">Quando a mercadoria chegar, importe o XML da nota e depois confira as quantidades físicas. A pré-entrada não libera estoque.</p><form id="import" class="actions"><label>XML da nota fiscal<input required type="file" id="xml" accept=".xml,text/xml,application/xml"></label><button>Registrar pré-entrada</button></form></section>';
}
// Em Compras o histórico de notas fica recolhido (a conferência é no Almoxarifado); abre só se a pessoa quiser.
let buyNotesOpen=false;
function purchases(){const n=state.notes.length;return quoteSection()+csReleasedView()+'<details class="panel buy-notes" id="buyNotes"'+(buyNotesOpen?' open':'')+'><summary><strong>Ver notas de entrada ('+n+')</strong> <small class="sub">histórico de compras recebidas: fornecedor, quantidades e custo</small></summary>'+(state.notes.map(n=>noteCard(n)).join('')||'<p class="sub">Nenhuma nota de entrada registrada.</p>')+'</details>';}
function shortages(){
 const need=new Map();
 for(const o of state.orders){if(o.stage!=='open')continue;
  for(const l of asStockLines(state,orderLines(o))){if(!physical(state.products[l.key]))continue;need.set(l.key,round((need.get(l.key)||0)+Math.max(0,l.qty-heldBase(state,o,l.key))));}}
 const out=new Map();for(const [k,q] of need){const miss=round(q-availableBase(state,k));if(miss>0)out.set(k,miss);}return out;
}
function stock(){
 return '<section class="panel"><h2>Estoque por produto</h2><p class="sub">O saldo disponível desconta as quantidades reservadas. Fardos e caixas vinculados ao item em unidade mostram o mesmo saldo. O custo é o último valor recebido.</p>'+
 filterBar('stock','Nome, marca, código ou fornecedor',[],[['saldo','Só com saldo'],['reservado','Só com reserva'],['falta','Só em falta para pedidos']])+'<div id="stockTable">'+stockTableHTML()+'</div></section>';
}
const KIND_NAME={fardo:'Fardo',caixa:'Caixa',pacote:'Pacote',display:'Display',saco:'Saco',bandeja:'Bandeja'};
function packSuggestion(l){const ev=packEvidence(l),kind=KIND_NAME[packKind(l.unit)]||l.unit;return ev.factor?'1 '+kind.toLowerCase()+' = '+ev.factor+' UN (confirmar na conferência)':ev.label||'Confirmar na conferência';}
// Forma de entrega: "Fardo FD (30 UN)", "Unidade (UN)", "KG".
function presLabel(p){
 if(!p)return '';
 if(isPack(p.unit))return (KIND_NAME[packKind(p.unit)]||p.unit)+' '+p.unit+(p.unitsPerPack?' ('+quant(p.unitsPerPack)+' UN)':p.closedPack?' (fechado)':'');
 if(isEach(p.unit))return 'Unidade ('+p.unit+')';
 if(/^(KG|G|GR|L|LT|ML)$/i.test(p.unit))return 'Peso/volume ('+p.unit+')';
 return p.unit;
}
// Apresentações que usam o mesmo saldo: a unidade-base e as embalagens vinculadas a ela.
function family(k){const base=stockBase(state,k);return Object.keys(state.products).filter(x=>x===base||state.products[x].stockKey===base);}
// Ex.: 35 UN de um item que tem fardo de 30 -> "≈ 1 FD + 5 UN"; 2 FD -> "= 60 UN".
function convHint(k,q){
 const p=state.products[k];if(!p)return '';
 if(p.stockKey)return '= '+quant(asBase(state,k,q))+' UN';
 if(!p.sharedPackStock)return '';
 const packs=family(k).filter(x=>x!==k&&state.products[x].unitsPerPack).map(x=>state.products[x]).sort((a,b)=>b.unitsPerPack-a.unitsPerPack);
 if(!packs.length||q<packs[0].unitsPerPack)return '';
 const f=packs[0].unitsPerPack,full=Math.floor(round(q/f)),rest=round(q-full*f);
 return '= '+quant(full)+' '+packs[0].unit+(rest?' + '+quant(rest)+' UN':'');
}
function stockOptions(selected=''){
 const items=Object.entries(state.products).filter(([,p])=>physical(p)),done=new Set(),out=[];
 const opt=(k,p,text)=>'<option value="'+e(k)+'" data-unit="'+e(p.unit)+'"'+(k===selected?' selected':'')+'>'+e(text)+'</option>';
 for(const [k] of items){
  const base=stockBase(state,k);if(done.has(base))continue;done.add(base);
  const fam=family(k).filter(x=>physical(state.products[x]));
  if(fam.length<2){const p=state.products[k];out.push(opt(k,p,p.name+' — '+presLabel(p)+' · '+p.code));continue;}
  const bp=state.products[base];
  out.push('<optgroup label="'+e(bp.name+' (mesmo saldo)')+'">'+fam.sort((a,b)=>(state.products[b].unitsPerPack||0)-(state.products[a].unitsPerPack||0)).map(x=>{const p=state.products[x];return opt(x,p,p.name+' — '+presLabel(p));}).join('')+'</optgroup>');
 }
 return out.join('');
}
function qtyField(name,quantity,unit,required=false){
 return '<label><span data-unit-label>Quantidade'+(unit?' ('+e(unit)+')':'')+'</span><input type="number" step="0.000001" min="0.000001" max="10000000" '+(required?'required ':'')+'name="'+name+'" value="'+e(quantity)+'"></label>';
}
function orderLine(line={},editing=false){
 return '<div class="orderline grid"><label>Produto'+picker({name:'products',kind:'order',value:line.key||'',qtyName:'qty',required:true})+'</label>'+qtyField('qty',line.qty,state.products[line.key]?.unit,true)+(editing?'<div class="actions"><button type="button" class="ghost" data-remove-line>Remover item</button></div>':'')+'</div>';
}
const STATUSES=['Apta para separar','Em separação','Separado com falta','Reserva parcial','Aguardando estoque','Revisar itens @','Pronto para entrega'];
const tone=s=>['Aguardando estoque','Revisar itens @','Reserva parcial','Separado com falta'].includes(s)?'warn':s==='Apta para separar'||s==='Pronto para entrega'?'good':'';
const orderSearch=o=>norm([o.id,o.destination,o.cs?.ref,o.cs?.client,o.cs?.doc,o.cs?.notes,...orderLines(o).map(l=>state.products[l.key]?.name+' '+state.products[l.key]?.code)].join(' '));
function deliveriesBox(o){
 if(!o.deliveries?.length)return '';
 return '<details class="deliveries"><summary>Entregas já feitas ('+o.deliveries.length+')</summary>'+o.deliveries.map(d=>'<p><strong>'+e(fmtDate(d.at))+'</strong>'+(d.by?' · '+e(d.by):'')+(d.partial?' · parcial':'')+': '+d.lines.map(l=>quant(l.qty)+' '+e(state.products[l.key]?.unit||'')+' '+e(state.products[l.key]?.name||l.key)).join('; ')+'</p>').join('')+'</details>';
}
function partialForm(o,st){
 if(!can('expedicao')||isTerminal(o)||csPending(o)||!o.lines.length)return '';
 const room=new Map();
 const rows=o.lines.map((l,i)=>{const p=state.products[l.key],b=stockBase(state,l.key);if(!room.has(b))room.set(b,round(availableBase(state,b)+heldBase(state,o,b)));
  const can=Math.max(0,Math.min(l.qty,p.unitsPerPack||state.products[b]?.sharedPackStock?Math.floor(fromBase(state,l.key,room.get(b))):fromBase(state,l.key,room.get(b))));room.set(b,round(room.get(b)-asBase(state,l.key,can)));
  return '<tr><td>'+e(p.name)+'<br><small>'+e(presLabel(p))+'</small></td><td>'+quant(l.qty)+' '+e(p.unit)+'</td><td><input type="number" name="partialQty" min="0" max="'+l.qty+'" step="any" value="'+can+'" aria-label="Entregar agora: '+e(p.name)+'"></td></tr>';});
 return '<details class="partial"><summary>Entrega parcial</summary><form class="partialShip" data-id="'+e(o.id)+'"><p class="sub">Informe só o que sai agora. O saldo baixa dessa quantidade e o restante continua no pedido para a próxima entrega.</p>'+table(['Produto','Falta entregar','Entregar agora'],rows)+'<div class="actions"><button type="button" class="ghost" data-print-partial="'+e(o.id)+'">Imprimir romaneio desta entrega</button><button>Confirmar entrega parcial e baixar saldo</button></div></form></details>';
}
function partialLines(id){
 const f=document.querySelector('form.partialShip[data-id="'+CSS.escape(id)+'"]'),o=state.orders.find(x=>x.id===id);
 const q=[...f.querySelectorAll('[name=partialQty]')].map(x=>Number(x.value));
 return {o,qtys:q,lines:o.lines.map((l,i)=>({key:l.key,qty:q[i]})).filter(l=>l.qty>0)};
}
function dispatch(){
 if(pickId){const po=state.orders.find(o=>o.id===pickId);if(po&&po.stage==='picking')return pickView(po);pickId=null;}
 const list=state.orders.filter(o=>o.stage!=='cancelled');
 return (can('compras')?'<details class="panel"><summary><strong>Nova ordem de separação manual</strong></summary><form id="order"><label>Destino ou referência<input name="destination" required maxlength="120" placeholder="Ex.: Escola municipal"></label><div id="lines">'+orderLine()+'</div><div class="actions"><button type="button" id="addline" class="ghost">Adicionar item</button><button type="button" id="remline" class="ghost">Remover último item</button><button>Criar ordem</button></div></form></details>':'')+
 '<div class="linehead"><h2>Ordens de separação</h2><div class="actions">'+(list.length?'<button type="button" class="ghost" id="printVisible">Imprimir romaneios da lista</button>':'')+(identity?.role==='gestao'&&list.some(o=>o.stage==='shipped')?'<button type="button" id="closeShipped">Baixar entregues da lista</button>':'')+'</div></div>'+
 (list.length?filterBar('orders','OS, cliente, referência ou produto',STATUSES):'<p class="sub">Nenhuma ordem de separação.</p>')+
 list.map(o=>{
 const st=status(state,o);
 const gaps=new Map(asStockLines(state,orderLines(o)).map(l=>[l.key,round(l.qty-availableBase(state,l.key)-heldBase(state,o,l.key))]));
 return '<article class="card" data-f="orders" data-id="'+e(o.id)+'" data-st="'+e(st)+'" data-s="'+e(orderSearch(o))+'"><div class="linehead"><div><h3>'+e(o.id)+(o.cs?.ref?' <small class="sub">· '+e(o.cs.ref)+'</small>':'')+'</h3><p class="sub">'+e(o.destination)+'</p></div>'+pill(st,tone(st))+'</div>'+
 (o.cs?'<details><summary>Dados originais do TXT</summary>'+csDetails(o.cs,true)+'</details>':'')+(csPending(o)?'<p class="notice">Aguardando a Gestão revisar os itens @. Eles não entram na separação.</p>':'')+table(['Produto','Quantidade','Situação'],orderLines(o).map(l=>{const p=state.products[l.key],h=held(o,l.key),base=stockBase(state,l.key),shared=state.products[base]?.sharedPackStock,missing=gaps.get(base)||0,miss=round(l.qty-available(state,l.key)-h);const detail=missing>0&&shared?'Faltam '+quant(missing)+' UN no saldo compartilhado':miss>0?'Faltam '+quant(miss):'Disponível';const hint=convHint(l.key,l.qty);return '<tr><td>'+e(p.name)+'<br><small>Entregar em: '+e(presLabel(p))+'</small></td><td>'+quant(l.qty)+' '+e(p.unit)+(hint?'<br><small>'+e(hint)+'</small>':'')+'</td><td>'+e(o.stage==='reserved'?'Reservado':o.stage==='shipped'?'Entregue':h?'Reservado: '+quant(h)+' de '+quant(l.qty)+(missing>0?' · '+detail:''):detail)+'</td></tr>';}))+
 pickSummary(o)+deliveriesBox(o)+(identity?.role==='gestao'&&o.stage!=='picking'?partialForm(o,st):'')+'<div class="actions">'+(canPick()&&['open','reserved','picking'].includes(o.stage)&&!csPending(o)&&o.lines.length?'<button data-pick-open="'+e(o.id)+'">'+(o.stage==='picking'?'Continuar separação':'Separar por checkout')+'</button>':'')+(can('expedicao')&&o.stage==='reserved'?'<button type="button" class="ghost" data-ship="'+e(o.id)+'">Confirmar expedição (modo antigo)</button>':'')+'<button type="button" class="ghost" data-print="'+e(o.id)+'">Imprimir romaneio</button>'+(identity?.role==='gestao'&&o.stage==='shipped'?'<button type="button" class="close-order" data-close-order="'+e(o.id)+'">Baixar pedido</button>':'')+'</div></article>';}).join('');
}
function csDetails(x,inOrder=false){
 const info='<p class="sub"><strong>Data no C&S:</strong> '+e(x.date)+' · <strong>CNPJ/CPF:</strong> '+e(x.doc||'A confirmar')+(x.ref?' · <strong>Referência:</strong> '+e(x.ref):'')+'</p>'+
 (x.client?'<p><strong>Cliente:</strong> '+e(x.client)+'</p>':inOrder?'<p class="sub">Nome do cliente não informado.</p>':'')+
 (x.address?'<p><strong>Entrega:</strong> '+e(x.address)+'</p>':inOrder?'<p class="sub">Endereço não informado.</p>':'')+(x.registeredAddress?'<p><strong>Endereço cadastral:</strong> '+e(x.registeredAddress)+(x.cadSource?' <small>· '+e(x.cadSource)+'</small>':'')+'</p>':'')+(x.notes?'<p><strong>Observações do TXT:</strong> '+e(x.notes)+'</p>':'');
 return info+x.alerts.map(x=>'<p class="notice">'+e(x)+' Valor do TXT preservado.</p>').join('')+
 table(['Código C&S','Descrição original','Unidade','Quantidade','Valor unitário (R$)','Valor da linha (R$)'],x.items.map(i=>'<tr><td>'+e(i.code)+'</td><td>'+e(i.name)+(placeholder(i)?' '+pill('Item @','warn'):'')+'</td><td>'+e(i.unit)+'</td><td>'+e(i.q)+'</td><td>'+e(i.p)+'</td><td>'+e(i.total)+'</td></tr>'))+
 '<p class="sub"><strong>'+x.items.length+' itens · Soma dos valores do TXT: '+money(Number(x.total.replace(',','.')))+'</strong></p>';
}
function csOrdersView(){
 return (can('compras')?'<section class="panel"><h2>Importar pedido do C&S</h2><p class="sub">O TXT é lido no navegador. Somente o CNPJ numérico validado é enviado à BrasilAPI para preencher a razão social e o endereço cadastral. Nenhum item ou valor é enviado. Itens com @ no início do código ou da descrição ficam pendentes de revisão da Gestão.</p><form id="csImport" class="actions"><label>TXT do C&S<input id="csFile" type="file" accept=".txt,text/plain" required></label><button>Ler e revisar TXT</button></form></section>':'')+
 (csPreview?'<section class="panel"><h2>Revisão antes de importar</h2>'+csDetails(csPreview)+csLinkedPreview(csPreview)+(csPreview.items.some(placeholder)&&!csPreview.items.filter(placeholder).every(i=>csMapped(state,i))?'<p class="notice">Itens com @ foram lidos. Depois de importar, a Gestão precisa revisar esses itens antes da separação.</p>':'')+'<form id="csSave"><div class="grid"><label>Referência do pedido<input maxlength="64" name="ref" required value="'+e(csRef)+'"></label>'+(!csPreview.doc?'<label>CNPJ ou CPF do cliente<input name="manualDoc" required maxlength="32" placeholder="Confira no C&S"></label>':'')+'<label>Razão social<input name="client" maxlength="150" placeholder="Preencha se necessário" value="'+e(cadLookup?.record===csPreview?cadLookup.data?.client:'')+'"></label><label>Endereço cadastral<input name="registeredAddress" maxlength="320" placeholder="Preencha se necessário" value="'+e(cadLookup?.record===csPreview?cadLookup.data?.registeredAddress:'')+'"></label><label>Endereço de entrega<input name="address" maxlength="220" placeholder="Confirme o local de entrega"></label></div><p class="sub" id="cadLookupNote" role="status">'+e(cadLookup?.record===csPreview?cadLookup.message:'Os exemplos usam dados fictícios e não consultam a BrasilAPI.')+'</p><button type="button" class="ghost" id="cadRetry"'+(cadLookup?.record===csPreview&&cadLookup?.failed?'':' hidden')+'>Tentar consulta novamente</button><p class="sub">Confirme a referência do pedido e o endereço de entrega antes de importar.</p>'+(csPreview.alerts.length?'<label style="display:block"><input type="checkbox" required name="review"> Revisei as diferenças e confirmo a importação dos valores originais.</label>':'')+'<div class="actions"><button>Importar e criar ordem</button><button id="csDiscard" type="button" class="ghost">Descartar prévia</button></div></form></section>':'')+
 csImportedList()+csMappingsPanel();
}
function csLinkedPreview(x){
 const hits=x.items.map(i=>[i,csMapped(state,i)]).filter(([,h])=>h);
 if(!hits.length)return '';
 return '<div class="notice release-receipt"><strong>'+hits.length+' item(ns) já entram vinculados ao estoque pelo de-para:</strong><ul>'+hits.map(([i,h])=>{const p=state.products[h.key];return '<li>'+e(i.code+' '+i.name)+' → <strong>'+e(p.name)+'</strong> · '+quant(h.qty)+' '+e(p.unit)+' ('+e(presLabel(p))+')</li>';}).join('')+'</ul></div>';
}
function csMappingsPanel(){
 if(identity?.role!=='gestao')return '';
 const list=Object.entries(state.csMappings||{});
 return '<section class="panel"><h2>De-para C&S → estoque</h2><p class="sub">Quando a Gestão edita um pedido e marca "Usar este produto sempre…", o vínculo fica salvo aqui. Os próximos pedidos com o mesmo código e unidade do C&S já entram com o produto certo, na proporção usada (ex.: 90 pacotes = 6 fardos).</p>'+
 (list.length?filterBar('maps','Código ou produto')+table(['Código C&S','Descrição no C&S','Entra como','Proporção','Salvo por',''],list.map(([k,m])=>{const p=state.products[m.key];const [code,unit]=k.split(':');return '<tr data-f="maps" data-s="'+e(norm(k+' '+m.name+' '+(p?.name||'')))+'"><td>'+e(code)+' <small>'+e(unit)+'</small></td><td>'+e(m.name)+'</td><td>'+(p?e(p.name)+'<br><small>'+e(presLabel(p))+'</small>':pill('Produto removido','danger'))+'</td><td>'+quant(m.den)+' '+e(unit)+' = '+quant(m.num)+' '+e(p?.unit||'')+'</td><td>'+e(m.by||'')+'<br><small>'+e(fmtDate(m.at))+'</small></td><td><button type="button" class="ghost small" data-unmap="'+e(k)+'">Remover</button></td></tr>';})):'<p class="sub">Nenhum vínculo salvo ainda.</p>')+'</section>';
}
let selectedOrder='',historyBefore=null,historyNext=null,historyRows=[],historyOpen=false;
const mutable=o=>!isTerminal(o);
const orderLabel=o=>o.id+(o.cs?.ref?' · '+o.cs.ref:'')+' · '+o.destination;
function changeCard(o){
 const fields=(name,label,value,max)=>'<label>'+label+'<input name="'+name+'" maxlength="'+max+'" value="'+e(value)+'"></label>';
 const rows=o.cs?csPlan(o).map((l,i)=>{
  const item=o.cs.items[i],key=l.key??(placeholder(item)?'':item.sku),checked=l.removed?' checked':'';
  return '<div class="editor-row"><p><strong>'+e(item.name)+'</strong> · '+e(item.code)+' · Original: '+quant(item.qty)+' '+e(item.unit)+(placeholder(item)?' '+pill('Item @','warn'):'')+(key&&key!==item.sku&&!l.removed?' '+pill('Substituído','good'):'')+'</p><div class="grid"><label>Produto a entregar'+picker({name:'link',kind:'link',value:key||'',qtyName:'lineQty',originalUnit:item.unit})+'</label>'+qtyField('lineQty',l.qty??item.qty,state.products[key]?.unit||item.unit)+'</div><label class="tick"><input type="checkbox" name="remove" value="'+i+'"'+checked+'> Remover do pedido</label><label class="tick"><input type="checkbox" name="remember" value="'+i+'"'+(state.csMappings?.[csMapKey(item)]||placeholder(item)?' checked':'')+'> Usar este produto sempre que o C&S mandar o código '+e(String(item.code).replace(/^@/,''))+' ('+e(item.unit)+')</label></div>';
 }).join(''):'<div id="editLines">'+o.lines.map(l=>orderLine(l,true)).join('')+'</div><div class="actions"><button type="button" id="editAdd" class="ghost">Adicionar item</button></div>';
 return '<article class="card"><h3>'+e(orderLabel(o))+'</h3><div class="actions"><a class="sub" href="#edit-heading">Editar pedido</a><a class="sub" href="#cancel-heading">Cancelar pedido</a></div>'+
 '<h4 id="edit-heading">Editar pedido</h4><form id="editOrder" data-id="'+e(o.id)+'" data-cs="'+(o.cs?'yes':'no')+'">'+(o.cs?
 '<p class="sub">Em cada linha, você pode trocar o produto, digitar a quantidade na unidade nova ou marcar Remover do pedido. A troca vale para compras, reserva e expedição. Os dados e valores do TXT original não mudam.</p><div class="grid">'+fields('client','Cliente',o.cs.client,150)+fields('registeredAddress','Endereço cadastral',o.cs.registeredAddress,320)+fields('address','Endereço de entrega',o.cs.address,220)+'</div><details><summary>Conferir TXT original</summary>'+csDetails(o.cs,true)+'</details>':fields('destination','Destino',o.destination,120))+
 rows+(o.stage==='reserved'||o.holds?.length?'<p class="notice">Se você mudar os itens ou quantidades, a reserva será liberada para uma nova separação. Confira o que já foi separado fisicamente.</p>':'')+
 '<label>Motivo da edição<input name="reason" maxlength="160" required></label><div class="actions"><button>Salvar edição</button></div></form>'+
 '<h4 id="cancel-heading">Cancelar pedido</h4><form id="cancelOrder" data-id="'+e(o.id)+'"><p class="sub">O pedido sai da fila, libera qualquer reserva e fica no histórico. O saldo físico não muda.</p><label>Motivo do cancelamento<input name="reason" maxlength="160" required></label><div class="actions"><button>Confirmar cancelamento</button></div></form></article>';
}
function catalogueForm(){
 return '<details><summary>Cadastrar produto para troca</summary><p class="sub">Se o produto ainda não existe, cadastre aqui antes de editar o pedido. Ele começa com saldo zero; na conferência da NF-e, vincule o item recebido a este cadastro, na mesma unidade.</p><form id="catalogueProduct" class="grid"><label>Descrição do novo produto<input required name="name" maxlength="160"></label><label>Unidade<input required name="unit" maxlength="16" placeholder="Ex.: KG, PCT, UN"></label><label>Código (opcional)<input name="code" maxlength="40"></label><div class="actions"><button>Cadastrar produto</button></div></form></details>';
}
function orderHistoryEntry(o){
 return '<details><summary>'+e(orderLabel(o))+' · '+e(o.stage==='cancelled'?'Cancelado':'Expedido'+(o.closedBy?' · baixado por '+o.closedBy+' em '+fmtDate(o.closedAt):''))+'</summary>'+
 (o.cancelReason?'<p><strong>Motivo:</strong> '+e(o.cancelReason)+'</p>':'')+(o.cs?csDetails(o.cs,true):'')+
 (o.lines?.length?table(['Produto operacional','Quantidade'],o.lines.map(l=>'<tr><td>'+e(state.products[l.key]?.name||l.key)+'</td><td>'+quant(l.qty)+' '+e(state.products[l.key]?.unit||'')+'</td></tr>')):'')+'</details>';
}
function manageOrders(){
 if(identity?.role!=='gestao')return '';
 const active=state.orders.filter(mutable),current=active.find(o=>o.id===selectedOrder);
 return '<section id="orderManagement" class="panel"><h2>Gerenciar pedidos</h2><p class="sub">Só a Gestão pode editar ou cancelar. Após 30 dias da criação, os pedidos expedidos ou cancelados saem das listas e vão para o arquivo. Em aberto ou em separação, continuam visíveis.</p>'+
 (active.length?'<label>Selecione para editar ou cancelar<select id="manageSelect"><option value="">Selecione um pedido</option>'+active.map(o=>'<option value="'+e(o.id)+'"'+(o===current?' selected':'')+'>'+e(orderLabel(o))+'</option>').join('')+'</select></label>':'<p class="sub">Nenhum pedido em aberto ou em separação.</p>')+(active.length?catalogueForm():'')+(current?changeCard(current):'')+
 '<div class="actions"><button type="button" class="ghost" id="showHistory">'+(historyOpen?'Fechar histórico':'Ver cancelados e arquivo')+'</button></div>'+
 (historyOpen?'<div id="orderHistory"><h3>Cancelados recentes</h3>'+(state.orders.filter(o=>o.stage==='cancelled').map(orderHistoryEntry).join('')||'<p class="sub">Nenhum.</p>')+'<h3>Arquivo de 30 dias</h3>'+(historyRows.map(orderHistoryEntry).join('')||'<p class="sub">Nenhum nesta página.</p>')+
 '<div class="actions">'+(historyBefore?'<button type="button" class="ghost" id="firstHistory">Primeira página</button>':'')+(historyNext?'<button type="button" class="ghost" id="moreHistory">Pedidos mais antigos</button>':'')+'</div></div>':'')+'</section>';
}
async function loadHistory(before=null){
 try{const {res,out}=await api('/order-history'+(before?'?before='+encodeURIComponent(before):''));
 if(!res.ok)throw Error(out.error);historyOpen=true;historyBefore=before;historyRows=out.orders;historyNext=out.next;
 const latest=await api('/state');if(latest.res.ok)accept(latest.out);render();$('showHistory')?.focus();
 }catch(err){tell(err.message,true);}
}
function csImportedList(){
 const all=state.orders.filter(o=>o.cs&&o.stage!=='cancelled');
 return '<section class="panel"><h2>Pedidos importados</h2>'+(all.length?filterBar('imported','Referência, cliente, CNPJ ou OS')+table(['Referência','Cliente','Data de importação','Ordem','Status','Ações'],all.map(o=>{const st=status(state,o);return '<tr data-f="imported" data-s="'+e(norm([o.cs.ref,o.cs.client,o.cs.doc,o.id].join(' ')))+'"><td>'+e(o.cs.ref)+'</td><td>'+e(o.cs.client||o.cs.doc)+'</td><td>'+e(o.cs.day.split('-').reverse().join('/'))+'</td><td>'+e(o.id)+'</td><td>'+pill(st,tone(st))+'</td><td>'+(identity?.role==='gestao'&&mutable(o)?'<button type="button" class="ghost" data-manage="'+e(o.id)+'">Editar ou cancelar</button>':'')+'</td></tr>';})):'<p class="sub">Nenhum pedido ativo ou expedido recentemente.</p>')+'</section>';
}
function csDayField(){return '<label>Dia da importação em Goiás<input type="date" data-cs-day value="'+e(csDay)+'"></label>'}
function csCountView(){
 const list=csNeeds(state,csDay),snap=state.csReleases?.[csDay];csFingerprint=list.fingerprint;
 const unchanged=snap?.fingerprint===list.fingerprint;
 const validCount=list.rows.filter(r=>{const v=state.csDrafts?.[csDay]?.[r.key];return v!=null&&v!==''&&Number.isFinite(Number(v))&&Number(v)>=0&&Number(v)<=1e9;}).length;
 const status=snap?(unchanged?pill('Liberada para Compras · versão '+snap.rev,'good'):pill('Nova conferência necessária','warn')):pill('Ainda não liberada','warn');
 const receipt=snap?'<section id="csReceipt" class="notice '+(unchanged?'release-receipt':'')+'" tabindex="-1"><h3>'+(unchanged?'Lista liberada para Compras':'Última lista liberada (desatualizada)')+'</h3><p>Versão '+snap.rev+' · '+e(new Date(snap.releasedAt).toLocaleString('pt-BR',{timeZone:CS_ZONE}))+' · '+snap.orderCount+' pedido(s). '+snap.rows.filter(r=>r.buy>0).length+' item(ns) para comprar · '+snap.rows.filter(r=>r.newlyReserved>0).length+' produto(s) com nova reserva.</p><button type="button" class="ghost" data-open-cs="Compras">Ver lista em Compras</button></section>':'';
 if(!can('almoxarifado'))return '<section class="panel"><h2>Contagem para compras</h2><p>Somente o Almoxarifado e a Gestão podem liberar a lista.</p></section>';
 const empty='<p class="sub">Nenhum item físico para contar nessa data. Importe um pedido ou peça à Gestão para revisar os itens @.</p>'+(tabsFor(identity?.role).includes('Pedidos C&S')?'<div class="actions"><button type="button" data-open-cs="Pedidos C&S">Abrir Pedidos C&S</button></div>':'');
 return '<section class="panel"><h2 tabindex="-1" id="csCountHeading">Contagem para compras</h2><p class="sub">Informe a quantidade física de cada item, inclusive <strong>0</strong> se não houver saldo. Ao liberar a lista, o saldo conferido que também existe no sistema é reservado para os pedidos mais antigos do dia. O restante vai para Compras. Fardos e caixas vinculados aparecem na contagem em unidades; conte a mercadoria uma vez só. Se a contagem divergir do saldo do sistema, confira notas, expedições e ajustes. Itens @ aguardam a Gestão.</p><div class="actions">'+csDayField()+pill(list.count+' pedido(s) em aberto')+status+'</div>'+
 (list.rows.length?'<form id="csCount" novalidate>'+table(['Item','Solicitado','Reservado para outros dias','Saldo no sistema','Qtd. física contada','Falta comprar'],list.rows.map((r,i)=>{
 const current=state.csDrafts?.[csDay]?.[r.key]??'';
 const buy=current===''?'A conferir':quant(round(Math.max(0,r.demand-Math.max(0,Number(current)-r.reserved))));
 return '<tr><td>'+e(r.name)+'<br><small>'+e(r.code)+' · '+e(r.unit)+'</small></td><td>'+quant(r.demand)+' '+e(r.unit)+'</td><td>'+quant(r.reserved)+'</td><td>'+quant(state.products[r.key].qty)+'</td><td><input type="number" min="0" max="1000000000" step="0.000001" required placeholder="A contar" name="count" aria-label="Contagem '+e(r.name+' '+r.unit)+'" aria-describedby="csCountError'+i+'" data-key="'+e(r.key)+'" value="'+e(current)+'"><small class="count-error" id="csCountError'+i+'" hidden></small></td><td data-short data-demand="'+r.demand+'" data-reserved="'+r.reserved+'">'+buy+'</td></tr>';
 }))+'<div class="actions"><button>Liberar para Compras</button><span id="csCountProgress" class="sub">'+validCount+' de '+list.rows.length+' itens contados</span></div><div id="csReleaseError" class="message bad" role="alert" hidden></div></form>':empty)+receipt+'</section>';
}
function csMarkCount(field,show){
 const note=field.parentElement.querySelector('.count-error'),bad=show&&!field.validity.valid;
 if(bad) field.setAttribute('aria-invalid','true');else field.removeAttribute('aria-invalid');
 if(note){note.hidden=!bad;note.textContent=bad?(field.value===''?'Informe a contagem ou digite 0.':'Informe uma quantidade válida, maior ou igual a 0.'):'';}
 return !field.validity.valid;
}
async function csSubmitCount(f){
 const fields=Array.from(f.querySelectorAll('input[name=count]')),missing=fields.filter(x=>csMarkCount(x,true));
 const box=$('csReleaseError');
 if(missing.length){box.hidden=false;box.textContent='A lista ainda não foi liberada. Preencha ou corrija '+missing.length+' contagem(ns), incluindo 0 para item sem estoque.';missing[0].focus();return;}
 if(await perform('release',{day:csDay,counts:fields.map(x=>Number(x.value)),fingerprint:csFingerprint},'Lista liberada para Compras. Saldo elegível reservado, sem baixa física.'))$('csReceipt')?.focus();
}
function csReleasedView(){
 const snap=state.csReleases?.[csDay], pending=csNeeds(state,csDay),current=snap&&snap.fingerprint===pending.fingerprint,toBuy=snap?snap.rows.filter(r=>r.buy>0):[];
 return '<section class="panel"><h2>Lista diária de compras</h2><p class="sub">Somente a lista liberada pelo Almoxarifado aparece aqui.</p><div class="actions">'+csDayField()+
 (snap?pill('Liberada · versão '+snap.rev,'good'):pill('Aguardando conferência','warn'))+(toBuy.length?'<button type="button" class="ghost" id="printBuy">Imprimir lista de compras</button>':'')+'</div>'+
 (snap?(!current?'<p class="notice">Os pedidos ou as reservas mudaram depois desta liberação (por exemplo, um pedido entrou em separação). A lista abaixo é a da liberação: use para acompanhar o que foi comprado. Para uma lista atualizada, peça nova conferência ao Almoxarifado.</p>':'')+
 '<p class="sub">Liberada em '+e(new Date(snap.releasedAt).toLocaleString('pt-BR',{timeZone:CS_ZONE}))+' · '+snap.orderCount+' pedido(s).</p>'+
 (toBuy.length?buyTable(toBuy):'<p class="sub">A conferência não apontou itens para comprar.</p>'):'<p class="sub">Nenhuma lista liberada para este dia.</p>')+'</section>';
}

// Gestão marca na lista o que já foi comprado. O estoque continua entrando só pela nota (Almoxarifado).
function buyTable(all){
 const snap=state.csReleases?.[csDay],book=state.csBought?.[csDay]||{},G=identity?.role==='gestao',B=G||identity?.role==='compras';
 const arrived=nfArrivals(snap?.releasedAt),full=r=>{const a=arrived.get(r.key);return a&&a.qty>=r.buy-1e-6;};
 const rows=all.filter(r=>!full(r)),gone=all.filter(full);
 const nowQty=k=>quant(state.products[k]?.qty||0)+' '+e(state.products[k]?.unit||'');
 const goneBox=gone.length?'<details class="buy-gone"><summary>Ver itens que já chegaram ('+gone.length+')</summary>'+table(['Item','Comprar','Chegou'],gone.map(r=>{const a=arrived.get(r.key);return '<tr><td>'+e(r.name)+'</td><td>'+quant(r.buy)+' '+e(r.unit)+'</td><td>'+quant(a.qty)+' '+e(r.unit)+' · '+arrivalSrc(a)+'</td></tr>';}))+'</details>':'';
 if(!rows.length)return '<p class="notice release-receipt">✔ Todos os '+all.length+' itens desta lista já chegaram (nota fiscal ou estoque). Nada pendente de compra.</p>'+goneBox;
 const head=['Item','Solicitado','Contado','Reservado','Comprar','Em estoque agora','Compra'];
 const bought=rows.filter(r=>book[r.key]).length;
 return '<div class="actions buy-sum"><strong>Faltam chegar '+rows.length+' de '+all.length+' item(ns)</strong>'+(bought?'<small>('+bought+' já comprado(s), aguardando a nota)</small>':'')+(B&&bought<rows.length?'<button type="button" class="ghost" data-buy-all="1">Marcar todos como comprados</button>':'')+'</div>'+
 table(head,rows.map(r=>{const b=book[r.key],a=arrived.get(r.key);
  const part=a?'<br><small>Chegou '+quant(a.qty)+' '+arrivalSrc(a)+' · faltam '+quant(round(r.buy-a.qty))+'</small>':'';
  const cell=(b?'<span class="pill good">✔ Comprado</span><br><small>'+e(b.by)+' · '+e(fmtDate(b.at))+' · aguardando a nota</small>'+(B?' <button type="button" class="ghost small" data-buy="'+e(r.key)+'" data-on="0">Desfazer</button>':'')
   :(B?'<button type="button" class="small" data-buy="'+e(r.key)+'" data-on="1">Comprei</button>':'<small>Aguardando</small>'))+part+(G&&/^Mateus Moraes\b/.test(identity?.name||'')?stockInCell(r,a):'');
  return '<tr'+(b?' class="bought"':'')+'><td>'+e(r.name)+'<br><small>'+e(r.code)+' · '+e(r.unit)+'</small></td><td>'+quant(r.demand)+'</td><td>'+quant(r.counted)+'</td><td>'+quant(r.reserved)+'</td><td><strong>'+quant(r.buy)+' '+e(r.unit)+'</strong></td><td>'+nowQty(r.key)+'</td><td>'+cell+'</td></tr>';}))+
 '<p class="sub">O item sai desta lista sozinho quando a nota de compra é conferida no Almoxarifado. Use <strong>"Comprei"</strong> para marcar o que já foi comprado e ainda não chegou.</p>'+goneBox;
}

function arrivalSrc(a){const parts=[];if(a.notes?.length)parts.push('pela NF '+e(a.notes.join(', ')));if(a.stockIn)parts.push('do estoque (entrada sem nota: '+a.stockIn.entries.map(x=>quant(x.qty)+' por '+e(x.by)).join(', ')+')');return parts.join(' + ');}
let stockInOpen='';
function stockInCell(r,a){
 const left=Math.max(0,round(r.buy-(a?.qty||0)));
 if(stockInOpen!==r.key)return '<br><button type="button" class="ghost small" data-stockin-open="'+e(r.key)+'">Já está no estoque (dar entrada)</button>';
 return '<form class="stock-in" data-key="'+e(r.key)+'"><small>Dá entrada <strong>sem nota</strong> (mercadoria que já estava no galpão). O saldo do produto aumenta e o item sai da lista.</small><label>Quantidade que você tem ('+e(r.unit)+')<input name="qty" type="number" min="0" step="any" inputmode="decimal" required value="'+String(left).replace(',','.')+'"></label><div class="actions"><button>Dar entrada</button><button type="button" class="ghost" data-stockin-open="">Cancelar</button></div></form>';
}
// Notas conferidas depois da liberação da lista: quanto chegou de cada produto (já no cadastro em unidades).
function nfArrivals(since){
 const out=new Map();if(!since)return out;
 for(const [k,v] of Object.entries(state.csStockIns?.[csDay]||{}))out.set(k,{qty:v.qty,notes:[],stockIn:v});
 const baseOf=k=>{let x=k;for(let i=0;i<10&&state.products[x]?.mergedInto;i++)x=state.products[x].mergedInto;const p=state.products[x];if(p?.stockKey){x=p.stockKey;for(let i=0;i<10&&state.products[x]?.mergedInto;i++)x=state.products[x].mergedInto;}return x;};
 for(const n of state.notes){
  if(n.stage!=='confirmed'||!n.confirmedAt||n.confirmedAt<since)continue;
  for(const l of n.lines){
   if(!(l.received>0)||!l.stockKey)continue;
   const base=baseOf(l.stockUnitKey||l.stockKey),units=l.receivedUnits??l.received;
   const a=out.get(base)||{qty:0,notes:[]};a.qty=round(a.qty+units);if(!a.notes.includes(n.number))a.notes.push(n.number);out.set(base,a);
  }
 }
 return out;
}
function stockAdjustment(){
 if(identity?.role!=='gestao'||!Object.keys(state.products).length)return '';
 return '<section class="panel"><h2>Ajustar saldo físico</h2><p class="sub">Use para cadastrar o saldo inicial ou corrigir uma contagem. O ajuste não pode consumir saldo reservado e fica registrado no histórico.</p><form id="stockAdjust" class="grid"><label>Produto'+picker({name:'key',kind:'adjust',value:'',required:true})+'</label><label>Saldo físico total<input type="number" name="qty" min="0" required step="0.000001"></label><label>Motivo<input name="reason" maxlength="160" required placeholder="Ex.: Contagem de abertura"></label><div class="actions"><button>Registrar ajuste</button></div></form></section>';
}
let newLink=null,linksList=null;
const fmtDate=v=>v?new Date(v).toLocaleString('pt-BR',{timeZone:CS_ZONE,day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'—';
function linksTable(){
 if(!linksList.length)return '<p class="sub">Nenhum link criado.</p>';
 return table(['Pessoa','Setor','Criado em','Último acesso','Situação',''],linksList.map(l=>'<tr><td>'+e(l.name)+(l.created_by?'<br><small>criado por '+e(l.created_by)+'</small>':'')+'</td><td>'+e(names[l.role]||l.role)+'</td><td>'+e(fmtDate(l.created_at))+'</td><td>'+e(fmtDate(l.last_seen_at))+'</td><td>'+(l.revoked_at?pill('Desativado','danger'):pill('Ativo','good'))+'</td><td>'+(l.revoked_at?'':'<button type="button" class="ghost small" data-revoke="'+e(l.id)+'" data-name="'+e(l.name)+'">Desativar</button>')+'</td></tr>'));
}
function team(){
 return '<section class="panel"><h2>Equipe e links de acesso</h2><p class="sub">Cada pessoa recebe um link pessoal, já com o setor dela. Quem abre o link entra direto, sem senha. Por isso mande só para a própria pessoa. Se alguém sair da equipe ou trocar de celular, desative o link e gere outro.</p>'+
 '<form class="grid" id="linkForm"><label>Nome da pessoa<input name="name" required maxlength="60" placeholder="Ex.: João"></label><label>Setor<select name="role">'+['compras','almoxarifado','expedicao','operacoes','gestao'].map(r=>'<option value="'+r+'">'+e(names[r])+'</option>').join('')+'</select></label><div class="actions"><button>Gerar link de acesso</button></div></form>'+
 (newLink?'<div class="notice release-receipt" id="newLinkBox" tabindex="-1"><h3>Link de '+e(newLink.name)+' · '+e(names[newLink.role])+'</h3><p>Envie agora para a pessoa. Por segurança, este link só aparece uma vez. Se perder, gere outro.</p><input readonly id="newLinkUrl" class="wide" value="'+e(newLink.url)+'" aria-label="Link de acesso"><div class="actions"><button type="button" id="copyLink">Copiar link</button><a class="button" target="_blank" rel="noopener" href="'+e('https://wa.me/?text='+encodeURIComponent('Olá, '+newLink.name+'! Este é o seu acesso ao NSA Operações. Não repasse para ninguém: '+newLink.url))+'">Enviar por WhatsApp</a><button type="button" class="ghost" id="closeLink">Já enviei</button></div></div>':'')+
 '<h3>Links criados</h3><div id="linksList">'+(linksList?linksTable():'<p class="sub">Carregando…</p>')+'</div>'+
 '<div class="actions"><button type="button" id="audit" class="ghost">Ver histórico de alterações</button></div><div id="auditList"></div></section>'+backupPanel();
}
async function loadLinks(){
 try{const {res,out}=await api('/links');if(!res.ok)throw Error(out.error);linksList=out.links;const box=$('linksList');if(box)box.innerHTML=linksTable();}catch(err){tell(err.message,true);}
}
async function createLink(name,role){
 if(busy)return;busy=true;
 try{const {res,out}=await api('/links',{method:'POST',body:JSON.stringify({name,role})});if(!res.ok)throw Error(out.error);
  linksList=out.links;newLink={...out.created,url:location.origin+location.pathname+'#acesso='+out.token};render();tell('Link criado para '+out.created.name+'.');$('newLinkBox')?.focus();
 }catch(err){tell(err.message,true);}finally{busy=false;}
}
async function revokeLink(id){
 try{const {res,out}=await api('/links',{method:'POST',body:JSON.stringify({revoke:id})});if(!res.ok)throw Error(out.error);linksList=out.links;const box=$('linksList');if(box)box.innerHTML=linksTable();tell('Link desativado. A pessoa não consegue mais entrar com ele.');}catch(err){tell(err.message,true);}
}
function backupPanel(){
 if(identity?.role!=='gestao')return '';
 return '<section class="panel" aria-labelledby="backupTitle"><h2 id="backupTitle">Backup dos dados</h2><p class="sub">Baixe uma cópia dos registros salvos: pedidos, notas, estoque, listas de compras, links de acesso (sem os códigos) e histórico. O arquivo contém dados da empresa e de clientes. Guarde-o em local restrito. Recomendado: uma vez por semana.</p><div class="actions"><button type="button" id="backupBtn">Baixar backup em JSON</button></div></section>';
}
async function downloadBackup(){
 try{const {res,out}=await api('/backup');if(!res.ok)throw Error(out.error);
  const blob=new Blob([JSON.stringify(out,null,2)+'\n'],{type:'application/json'}),a=document.createElement('a');
  a.href=URL.createObjectURL(blob);a.download='NSA-Operacoes-backup-'+out.exportedAt.replace(/[:.]/g,'-')+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000);tell('Backup baixado.');
 }catch(err){tell(err.message,true);}
}
async function audit(){
 try{const {res,out:data}=await api('/audit');if(!res.ok)throw Error(data.error);
 const labels={importCS:'Pedido C&S',importNF:'Pré-entrada',confirmNote:'Conferência de NF-e',release:'Lista liberada',reserve:'Reserva',ship:'Expedição',createOrder:'Ordem manual',cancelCS:'Pedido cancelado',cancelOrder:'Pedido cancelado',editOrder:'Pedido editado',archiveOrders:'Pedidos arquivados',createProduct:'Produto cadastrado',adjust:'Ajuste de saldo',member:'Acesso por setor',linkCreate:'Link de acesso criado',linkRevoke:'Link de acesso desativado',migration:'Migração do sistema anterior',dataFix:'Correção de embalagens na migração',shipPartial:'Entrega parcial',closeOrder:'Pedido baixado',quoteOpen:'Cotação iniciada',quoteUpdate:'Cotação alterada',quoteLine:'Item da cotação',quoteLineDel:'Item da cotação apagado',quoteMove:'Ordem da cotação alterada',unitConv:'Conversão de unidade',quoteClose:'Cotação encerrada',quoteSend:'Cotação enviada para licitação',catalogImport:'Carga do catálogo de produtos',unmap:'De-para C&S removido',pickStart:'Separação iniciada (checkout)',pickAdd:'Item bipado',pickDel:'Leitura apagada',pickFinish:'Separação finalizada',pickRelease:'Liberado com faltas',barcodeLink:'Código de barras vinculado',barcodeUnlink:'Código de barras removido',productFlag:'Produto sem código de barras',productMerge:'Cadastros unificados',csBuy:'Compra marcada na lista',noteFix:'Entrada de nota corrigida',csStockIn:'Entrada sem nota (lista de compras)',pickCancel:'Separação cancelada',noteDiscard:'Pré-entrada cancelada',quoteDiscard:'Cotação cancelada'};
 $('auditList').innerHTML='<h3>Últimas alterações</h3>'+table(['Data/Hora (Goiás)','Responsável','Movimentação','Referência'],data.events.map(a=>{
 const info=a.entry||{};const ref=a.action.startsWith('link')?(info.name||'')+(info.role?' · '+(names[info.role]||info.role):''):a.action==='closeOrder'?(info.ids||[]).join(', '):a.action==='shipPartial'?info.id+' · '+(info.lines||[]).length+' item(ns)'+(info.stage==='shipped'?' · concluído':' · restante em aberto'):a.action==='unmap'?info.mapKey+' · '+(info.name||''):a.action==='dataFix'?(info.fixes||[]).join(' | '):a.action==='migration'?info.orders+' pedidos, '+info.notes+' notas, '+info.products+' produtos':(info.id&&info.reason?info.id+' · '+info.reason:info.number?'NF-e '+info.number+' · '+info.id:info.id)||info.day||info.email||(info.count?info.count+' pedido(s)':'')||[info.key,info.delta,info.reason].filter(x=>x!==undefined).join(' · ');
 return '<tr><td>'+e(new Date(a.created_at).toLocaleString('pt-BR',{timeZone:CS_ZONE}))+'</td><td>'+e(a.actor)+'</td><td>'+e(labels[a.action]||a.action)+'</td><td>'+e(ref)+'</td></tr>';}));
 }catch(err){tell(err.message,true);}
}
const norm=s=>String(s??'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase();
const filters={};
const readFilter=g=>filters[g]||={q:'',st:'',flags:[]};
function filterBar(g,ph,sts=[],flags=[]){
 return '<div class="filters" role="search"><label class="grow">Buscar<input type="search" data-filter="'+g+'" placeholder="'+e(ph)+'" autocomplete="off"></label>'+
 (sts.length?'<label>Situação<select data-filter-st="'+g+'"><option value="">Todas</option>'+sts.map(s=>'<option>'+e(s)+'</option>').join('')+'</select></label>':'')+
 flags.map(([v,t])=>'<label class="tick"><input type="checkbox" data-filter-flag="'+g+'" value="'+v+'"> '+e(t)+'</label>').join('')+
 '<span class="sub count" data-filter-count="'+g+'" aria-live="polite"></span></div>';
}
function applyFilters(){
 for(const input of document.querySelectorAll('[data-filter]')){
  if(input.dataset.filter==='stock')continue;
  const g=input.dataset.filter,f=readFilter(g),words=norm(f.q).split(/\s+/).filter(Boolean);
  const items=[...document.querySelectorAll('[data-f="'+g+'"]')];let shown=0;
  for(const el of items){const ok=words.every(w=>(el.dataset.s||'').includes(w))&&(!f.st||el.dataset.st===f.st)&&f.flags.every(x=>(el.dataset.flags||'').split(' ').includes(x));el.hidden=!ok;if(ok)shown++;}
  const c=document.querySelector('[data-filter-count="'+g+'"]');if(c)c.textContent=words.length||f.st||f.flags.length?shown+' de '+items.length:items.length+' no total';
 }
}
function restoreFilters(){
 for(const i of document.querySelectorAll('[data-filter]'))i.value=readFilter(i.dataset.filter).q;
 for(const i of document.querySelectorAll('[data-filter-st]'))i.value=readFilter(i.dataset.filterSt).st;
 for(const i of document.querySelectorAll('[data-filter-flag]'))i.checked=readFilter(i.dataset.filterFlag).flags.includes(i.value);
 if($('stockTable'))$('stockTable').innerHTML=stockTableHTML();
 applyFilters();
}
function filterChanged(el){
 const g=el.dataset?.filter||el.dataset?.filterSt||el.dataset?.filterFlag;if(!g)return false;const f=readFilter(g);
 if(el.dataset.filter!==undefined)f.q=el.value;else if(el.dataset.filterSt!==undefined)f.st=el.value;
 else f.flags=[...document.querySelectorAll('[data-filter-flag="'+g+'"]:checked')].map(x=>x.value);
 if(g==='stock'){const t=$('stockTable');if(t)t.innerHTML=stockTableHTML();return true;}
 applyFilters();return true;
}
function home(){
 const today=csToday(),isG=identity.role==='gestao';
 const pendingNotes=state.notes.filter(n=>n.stage==='pending').length;
 const need=csNeeds(state,today),snap=state.csReleases?.[today],current=snap&&snap.fingerprint===need.fingerprint;
 const active=state.orders.filter(o=>!isTerminal(o)),st=new Map(active.map(o=>[o,status(state,o)]));
 const count=(...s)=>active.filter(o=>s.includes(st.get(o))).length;
 const tasks=[],add=(show,n,title,text,go,tn='')=>{if(show&&n)tasks.push({n,title,text,go,tn});};
 add(can('almoxarifado'),pendingNotes,'NF-e para conferir','Confira as quantidades físicas para liberar o saldo.','Almoxarifado','warn');
 add(can('almoxarifado'),need.rows.length&&!current?need.rows.length:0,'Itens para contar hoje',snap?'Os pedidos mudaram depois da última liberação. Conte de novo e libere a nova versão.':'Conte o estoque e libere a lista de compras do dia.','Almoxarifado','warn');
 add(can('compras'),current?snap.rows.filter(r=>r.buy>0).length:0,'Itens para comprar hoje','Lista liberada pelo Almoxarifado.','Compras');
 add(canPick(),count('Apta para separar'),'Ordens aptas para separar','Há saldo para todas as linhas. Toque em Separar por checkout.','Expedição','good');
 add(canPick(),count('Em separação'),'Em separação','Continue bipando os itens e finalize a separação.','Expedição');
 add(isG,count('Separado com falta'),'Separados com falta','Libere com as faltas (se o cliente aceitar) ou peça para completar.','Expedição','warn');
 add(isG,count('Revisar itens @'),'Pedidos com itens @','Defina o produto real de cada item @ para liberar a separação.','Pedidos C&S','warn');
 add(true,count('Aguardando estoque','Reserva parcial'),'Aguardando estoque','Ordens que ainda dependem de compra ou recebimento.','Expedição');
 const oq=canQuote()&&openQuote();if(oq){const t=quoteTotals(oq);add(true,t.below+t.loss,'Itens da cotação '+oq.id+' abaixo de 20%',t.loss?t.loss+' com prejuízo. Revise preço de venda ou fornecedor.':'Margem abaixo da meta. Revise preço de venda ou fornecedor.','Compras','warn');}
 const short=shortages();
 return installCard()+'<section class="panel home"><h2>Hoje, '+e(new Date().toLocaleDateString('pt-BR',{timeZone:CS_ZONE,weekday:'long',day:'numeric',month:'long'}))+'</h2><p class="sub">O que precisa da sua atenção agora.</p>'+
 (tasks.length?'<div class="tasks">'+tasks.map(t=>'<button type="button" class="task '+t.tn+'" data-open-cs="'+e(t.go)+'"><b>'+t.n+'</b><span><strong>'+e(t.title)+'</strong><small>'+e(t.text)+'</small></span><i aria-hidden="true">›</i></button>').join('')+'</div>':'<p class="notice release-receipt">Tudo em dia. Nenhuma pendência para o seu setor agora.</p>')+'</section>'+
 (short.size?'<section class="panel"><h2>Faltas para pedidos em aberto</h2><p class="sub">Quanto falta no estoque disponível para atender todas as ordens que ainda não foram separadas.</p>'+table(['Produto','Unidade','Falta'],[...short].map(([k,q])=>{const p=state.products[k]||{};return '<tr><td>'+e(p.name||k)+'<br><small>'+e(p.code||'')+'</small></td><td>'+e(p.unit||'')+'</td><td><strong>'+quant(q)+'</strong></td></tr>';}))+'</section>':'')+
 '<section class="panel home-orders"><div class="linehead"><h2>Pedidos ativos</h2><button type="button" class="ghost" data-open-cs="Expedição">Abrir Expedição</button></div>'+(active.length?table(['Ordem','Cliente','Referência','Situação'],active.map(o=>{const s=st.get(o);return '<tr><td>'+e(o.id)+'</td><td>'+e(o.destination)+'</td><td>'+e(o.cs?.ref||'—')+'</td><td>'+pill(s,tone(s))+'</td></tr>';})):'<p class="sub">Nenhum pedido ativo.</p>')+'</section>';
}
function romaneio(o,lines=o.picked?sumLines(o.picked.items):orderLines(o),title='Romaneio de separação e entrega'){
 const cs=o.cs,info=[['Cliente',cs?.client||o.destination],['CNPJ/CPF',cs?.doc],['Referência',cs?.ref],['Data do pedido',cs?.date],['Endereço de entrega',cs?.address],['Endereço cadastral',cs?.registeredAddress],['Observações',cs?.notes]].filter(([,v])=>v);
 return '<article class="romaneio"><header><div><strong>NSA Operações</strong><span>'+e(title)+'</span></div><div class="r-id">'+e(o.id)+'</div></header><dl>'+info.map(([k,v])=>'<div><dt>'+e(k)+'</dt><dd>'+e(v)+'</dd></div>').join('')+'</dl>'+
 (csPending(o)?'<p class="r-warn">Atenção: há itens @ ainda sem produto definido pela Gestão. Eles não aparecem abaixo.</p>':'')+
 '<table><thead><tr><th>#</th><th>Código</th><th>Produto</th><th class="num">Qtd.</th><th>Entregar em</th><th>Equivale a</th><th>Separado</th><th>Conferido</th></tr></thead><tbody>'+lines.map((l,i)=>{const p=state.products[l.key]||{};return '<tr><td>'+(i+1)+'</td><td>'+e(p.code||'')+'</td><td>'+e(p.name||l.key)+'</td><td class="num"><strong>'+quant(l.qty)+' '+e(p.unit||'')+'</strong></td><td>'+e(presLabel(p))+'</td><td>'+e(convHint(l.key,l.qty).replace(/^= /,''))+'</td><td class="box"></td><td class="box"></td></tr>';}).join('')+'</tbody></table>'+
 '<p class="r-meta">'+lines.length+' item(ns) · Situação: '+e(status(state,o))+' · Impresso em '+e(new Date().toLocaleString('pt-BR',{timeZone:CS_ZONE}))+(identity?' por '+e(identity.name):'')+'</p>'+
 '<div class="sign"><div>Separado por</div><div>Conferido por</div><div>Recebido por (nome, documento e data)</div></div></article>';
}
function buyListDoc(snap){
 const arr=nfArrivals(snap.releasedAt),rows=snap.rows.filter(r=>r.buy>0&&!((arr.get(r.key)?.qty||0)>=r.buy-1e-6));
 return '<article class="romaneio"><header><div><strong>NSA Operações</strong><span>Lista de compras · '+e(csDay.split('-').reverse().join('/'))+'</span></div><div class="r-id">v'+snap.rev+'</div></header>'+
 '<table><thead><tr><th>#</th><th>Código</th><th>Item</th><th>Un.</th><th class="num">Solicitado</th><th class="num">Contado</th><th class="num">Comprar</th><th>Comprado</th></tr></thead><tbody>'+rows.map((r,i)=>'<tr><td>'+(i+1)+'</td><td>'+e(r.code)+'</td><td>'+e(r.name)+'</td><td>'+e(r.unit)+'</td><td class="num">'+quant(r.demand)+'</td><td class="num">'+quant(r.counted)+'</td><td class="num"><strong>'+quant(r.buy)+'</strong></td><td class="box"></td></tr>').join('')+'</tbody></table>'+
 '<p class="r-meta">Liberada em '+e(new Date(snap.releasedAt).toLocaleString('pt-BR',{timeZone:CS_ZONE}))+' · '+snap.orderCount+' pedido(s) · Impresso em '+e(new Date().toLocaleString('pt-BR',{timeZone:CS_ZONE}))+'</p></article>';
}
// No computador a janela de impressão abre direto. No celular o romaneio também aparece na tela,
// com "Imprimir / Salvar PDF" e "Fechar" (o celular avisa "terminou de imprimir" antes da hora e a folha saía em branco).
const touchDevice=()=>{try{return matchMedia('(pointer:coarse)').matches;}catch{return false;}};
function printClose(){document.body.classList.remove('printing');const a=$('print');a.innerHTML='';a.setAttribute('aria-hidden','true');}
function printDoc(html){
 const area=$('print');
 area.innerHTML='<div class="print-bar"><button type="button" id="printNow">Imprimir / Salvar PDF</button><button type="button" class="ghost" id="printClose">Fechar</button><small>No celular: toque em Imprimir e escolha a impressora, ou "Salvar como PDF" para enviar pelo WhatsApp.</small></div>'+html;
 area.setAttribute('aria-hidden','false');document.body.classList.add('printing');
 const done=()=>{window.removeEventListener('afterprint',done);if(!touchDevice())setTimeout(printClose,300);};
 window.addEventListener('afterprint',done);window.print();
}
// --- Busca de produtos (substitui as listas de escolha longas) ---
const pickerCache=new Map();
function quoteItemList(){
 const seen=new Set(),out=[];
 for(const [n,u] of [...(typeof QUOTE_ITEMS!=='undefined'?QUOTE_ITEMS:[]),...(state.quoteExtra||[])]){const k=n+'|'+u;if(!seen.has(k)){seen.add(k);out.push([n,u]);}}
 return out;
}
const quoteKey=(n,u)=>'g:'+u+'|'+n;
const quoteKeyParse=k=>{if(k.startsWith('new:'))return {name:k.slice(4),unit:''};const i=k.indexOf('|');return {name:k.slice(i+1),unit:k.slice(2,i)};};
function pickerLabel(k){if(k.startsWith('g:')){const {name,unit}=quoteKeyParse(k);return name+' · '+unit;}if(k.startsWith('new:'))return k.slice(4)+' (item novo)';const p=state.products[k];return p?p.name+' — '+presLabel(p)+' · '+p.code:'';}
function pickerItems(kind,lineKey,lineUnit){
 const ck=kind+'|'+(lineKey||'')+'|'+revision;if(pickerCache.has(ck))return pickerCache.get(ck);
 const P=Object.entries(state.products),fixed=[];let list;
 if(kind==='nf'){fixed.push({k:lineKey,label:'Código da NF-e (cadastro automático)'});list=P.filter(([k,p])=>k!==lineKey&&stockLinkable(k)&&physical(p)&&sameStockUnit(p.unit,lineUnit));}
 else if(kind==='units'){fixed.push({k:'',label:'Criar unidade ou manter vínculo existente'});list=P.filter(([,p])=>physical(p)&&isEach(p.unit)&&!p.stockKey);}
 else if(kind==='adjust')list=P.filter(([,p])=>physical(p)&&!p.stockKey);
 else if(kind==='base')list=P.filter(([,p])=>physical(p)&&!p.stockKey);
 else if(kind==='nobarcode')list=P.filter(([,p])=>physical(p)&&p.noBarcode);
 else if(kind==='flag')list=P.filter(([,p])=>physical(p)&&!p.noBarcode);
 else if(kind==='quote'){const out={fixed,items:quoteItemList().map(([n,u])=>({k:quoteKey(n,u),label:n+' · '+u,s:norm(n+' '+u)})).sort((a,b)=>a.label.localeCompare(b.label,'pt-BR'))};pickerCache.set(ck,out);return out;}
 else{if(kind==='link')fixed.push({k:'',label:'Pendente de identificação'});list=P.filter(([,p])=>physical(p));}
 const items=list.map(([k,p])=>({k,label:pickerLabel(k),s:norm(p.name+' '+p.code+' '+p.supplier+' '+p.unit+' '+presLabel(p))})).sort((a,b)=>a.label.localeCompare(b.label,'pt-BR'));
 const out={fixed,items};pickerCache.set(ck,out);return out;
}
function picker({name,kind,value='',qtyName='',originalUnit='',required=false,lineKey='',lineUnit='',aria=''}){
 const label=kind==='nf'&&value===lineKey?'Código da NF-e (cadastro automático)':value?pickerLabel(value):kind==='link'?'Pendente de identificação':kind==='units'?'Criar unidade ou manter vínculo existente':'';
 return '<div class="picker" data-kind="'+kind+'" data-line-key="'+e(lineKey)+'" data-line-unit="'+e(lineUnit)+'" data-qty-name="'+e(qtyName)+'" data-original-unit="'+e(originalUnit)+'"'+(required?' data-required':'')+'><input type="hidden" name="'+e(name)+'" value="'+e(value)+'"><input type="search" class="picker-q" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="false" aria-autocomplete="list"'+(aria?' aria-label="'+e(aria)+'"':'')+' placeholder="'+(kind==='quote'?'Digite o item, ex.: arroz 5kg':'Digite nome, marca ou código')+'" value="'+e(label)+'" data-label="'+e(label)+'"><ul class="picker-list" role="listbox" hidden></ul></div>';
}
function pickerShow(q){
 const box=q.closest('.picker'),ul=box.querySelector('.picker-list'),{fixed,items}=pickerItems(box.dataset.kind,box.dataset.lineKey,box.dataset.lineUnit);
 const typed=q.value===q.dataset.label?'':q.value,words=norm(typed).split(/\s+/).filter(Boolean);
 const hits=words.length?items.filter(i=>words.every(w=>i.s.includes(w))):items,shown=hits.slice(0,40);
 const li=(i,cls='')=>'<li role="option" class="'+cls+'" data-k="'+e(i.k)+'">'+e(i.label)+'</li>';
 const extra=box.dataset.kind==='quote'&&typed.trim()&&!hits.some(i=>norm(quoteKeyParse(i.k).name)===norm(typed))?'<li role="option" class="fixed" data-k="'+e('new:'+typed.trim().replace(/\s+/g,' ').toUpperCase())+'">+ Usar "'+e(typed.trim().toUpperCase())+'" como item novo (sem marca)</li>':'';
 ul.innerHTML=fixed.map(i=>li(i,'fixed')).join('')+shown.map(i=>li(i)).join('')+(hits.length>shown.length?'<li class="more" aria-disabled="true">Mais '+(hits.length-shown.length)+' produto(s): continue digitando para refinar</li>':'')+(!hits.length&&words.length&&!extra?'<li class="more" aria-disabled="true">Nenhum produto encontrado</li>':'')+extra;
 ul.hidden=false;q.setAttribute('aria-expanded','true');
 ul.querySelector('li[data-k]')?.classList.add('active');
}
function pickerClose(box,restore=true){const ul=box.querySelector('.picker-list'),q=box.querySelector('.picker-q');ul.hidden=true;q.setAttribute('aria-expanded','false');if(restore)q.value=q.dataset.label;}
function pickerSet(box,k){
 const q=box.querySelector('.picker-q'),h=box.querySelector('input[type=hidden]'),fixed=pickerItems(box.dataset.kind,box.dataset.lineKey,box.dataset.lineUnit).fixed.find(i=>i.k===k);
 h.value=k;q.dataset.label=q.value=fixed?fixed.label:pickerLabel(k);pickerClose(box,false);pickerPicked(box,k);
}
function pickerPicked(box,k){
 if(box.closest('#pickLink')){const p=state.products[k],fb=$('pickFactorBox');if(fb){const need=p&&isPack(p.unit)&&!p.stockKey&&!p.closedPack;fb.hidden=!need;fb.querySelector('input').required=need;}return;}
 if(box.dataset.kind==='quote'){const u=box.closest('form')?.querySelector('[name=qunit]');if(u){u.value=quoteKeyParse(k).unit;if(!u.value){u.focus();tell('Item novo: informe a unidade (UN, KG, PT, CX…). Escreva o nome sem marca.');}}return;}
 if(box.dataset.kind==='nf'){
  const row=box.closest('[data-nf-line]'),input=row?.querySelector('[data-pack-row] input[name=factors]');
  if(input){
   const factor=Number(row.dataset.factor),existing=state.products[k]?.unitsPerPack;
   input.value=factor||(!row.dataset.evidence&&existing)||(state.products[k]?.closedPack&&!existing?1:'')||'';
   const u=row.querySelector('.picker[data-kind="units"]');if(u){u.querySelector('input[type=hidden]').value='';const uq=u.querySelector('.picker-q');uq.value=uq.dataset.label='Criar unidade ou manter vínculo existente';}
   row.querySelector('[data-fd-existing-confirm]').checked=false;row.querySelector('[data-existing-pack]').hidden=!(state.products[k]?.qty>0&&!existing);
   row.querySelector('[data-pack-source]').textContent=row.dataset.evidence||(existing?'Cadastro já vinculado a '+quant(existing)+' unidades.':'Confira quantas unidades vêm na embalagem.');
  }
 }
 if(box.dataset.qtyName){
  const row=box.closest('.editor-row,.orderline'),input=row?.querySelector('[name="'+box.dataset.qtyName+'"]'),unit=state.products[k]?.unit||box.dataset.originalUnit||'';
  if(input){row.querySelector('[data-unit-label]').textContent='Quantidade'+(unit?' ('+unit+')':'');input.value='';input.placeholder=unit?'Informe em '+unit:'Informe a quantidade';}
  const removed=row?.querySelector('[name=remove]');if(removed)removed.checked=false;
 }
}
// --- Estoque: mostra os produtos com movimento; a busca procura em todos ---
const STOCK_MAX=200;
function stockRows(){
 const f=readFilter('stock'),words=norm(f.q).split(/\s+/).filter(Boolean),short=shortages(),all=Object.entries(state.products).filter(([,p])=>physical(p));
 const rows=[];let total=0;
 for(const [k,p] of all){
  const base=stockBase(state,k),miss=short.get(base)?fromBase(state,k,short.get(base)):0,res=reserved(state,k),have=onHand(state,k);
  const flags={saldo:have>0,reservado:res>0,falta:miss>0};
  if(words.length){const s=norm(p.name+' '+p.code+' '+p.supplier+' '+p.unit);if(!words.every(w=>s.includes(w)))continue;}
  else if(!f.flags.length&&!(flags.saldo||flags.reservado||flags.falta))continue;
  if(!f.flags.every(x=>flags[x]))continue;
  total++;if(rows.length<STOCK_MAX)rows.push([k,p,res,miss]);
 }
 rows.sort((a,b)=>a[1].name.localeCompare(b[1].name,'pt-BR'));
 return {rows,total,all:all.length,words:words.length,flags:f.flags.length};
}
function stockTableHTML(){
 const r=stockRows();
 const note=r.total>STOCK_MAX?'Mostrando '+STOCK_MAX+' de '+r.total+' produtos. Continue digitando para refinar.':r.words||r.flags?r.total+' produto(s) encontrado(s) de '+r.all+'.':'Mostrando '+r.total+' produto(s) com saldo, reserva ou falta. Use a busca para ver qualquer um dos '+r.all+' produtos.';
 return '<p class="sub" id="stockNote" aria-live="polite">'+e(note)+'</p>'+(r.rows.length?table(['Produto','Unidade','Físico','Reservado','Disponível','Falta p/ pedidos','Último custo'],r.rows.map(([k,p,res,miss])=>'<tr><td>'+e(p.name)+'<br><small>'+e(p.supplier)+' · '+e(p.code)+(p.stockKey?' · mesmo saldo, '+quant(p.unitsPerPack)+' UN/embalagem':'')+'</small></td><td>'+e(p.unit)+(p.stockKey?' equiv.':'')+'</td><td>'+quant(onHand(state,k))+'</td><td>'+quant(res)+'</td><td><strong>'+quant(available(state,k))+'</strong></td><td>'+(miss>0?'<span class="pill warn">'+quant(miss)+'</span>':'—')+'</td><td>'+money(p.stockKey&&state.products[p.stockKey]?.cost!=null?state.products[p.stockKey].cost*p.unitsPerPack:p.cost)+'</td></tr>')):'');
}
// --- Cotação de compras (aba Compras; só Gestão e Compras) ---
let quoteCat='',quoteHist=null,quoteView=null,quoteMail=null,quoteQueue=Promise.resolve();
const canQuote=()=>['gestao','compras'].includes(identity?.role);
const pct=v=>v==null?'—':(v*100).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})+'%';
const brl=v=>v==null?'—':money(v);
const openQuote=()=>(state.quotes||[]).find(q=>q.status==='open');
function marginPill(c){return c.margin==null?'<span class="sub">—</span>':'<span class="pill '+(c.status==='ok'?'good':c.status==='abaixo'?'warn':'danger')+'">'+pct(c.margin)+(c.status==='abaixo'?' · abaixo de 20%':c.status==='prejuizo'?' · prejuízo':'')+'</span>';}
function quoteSummary(q){
 const t=quoteTotals(q);
 return '<div class="qsum"><div><b>'+t.items+'</b><span>itens</span></div><div><b>'+t.priced+'</b><span>com preço</span></div><div><b>'+brl(t.buy)+'</b><span>total compra</span></div><div><b>'+brl(t.sale)+'</b><span>total venda</span></div><div class="'+(t.margin==null?'':t.margin<0?'bad':t.margin<MARGIN_GOAL?'mid':'okk')+'"><b>'+pct(t.margin)+'</b><span>margem total</span></div><div class="'+(t.below?'mid':'')+'"><b>'+t.below+'</b><span>abaixo de 20%</span></div><div class="'+(t.loss?'bad':'')+'"><b>'+t.loss+'</b><span>com prejuízo</span></div></div>';
}
function quoteRows(q,cat,readOnly){
 const sup=cat.suppliers.map((n,i)=>[n,i]).filter(([n])=>n);
 const lines=q.lines.filter(l=>l.cat===cat.name);
 const head=(readOnly?[]:['Ordem']).concat(['Produto','Un.','Qtd.',...sup.map(([n])=>e(n)),'Vencedor','Preço de venda','Margem','Marca','V.T. Compra','V.T. Venda']).concat(readOnly?[]:['']);
 const rows=lines.map((l,k)=>{
  const c=quoteCalc(l,cat),ro=readOnly?' disabled':'',inp=(f,v,extra='')=>'<input type="number" inputmode="decimal" min="0" step="any" data-q="'+f+'" value="'+(v==null?'':e(v))+'"'+extra+ro+'>';
  const move=readOnly?'':'<td class="qmove"><span class="qgrip" draggable="true" title="Arraste para mudar a ordem" aria-hidden="true">⠿</span><button type="button" class="ghost small" data-qup="'+l.lid+'" aria-label="Subir item"'+(k?'':' disabled')+'>▲</button><button type="button" class="ghost small" data-qdown="'+l.lid+'" aria-label="Descer item"'+(k<lines.length-1?'':' disabled')+'>▼</button></td>';
  return '<tr data-lid="'+l.lid+'">'+move+'<td class="qprod">'+e(l.name)+'<br><small>'+e(l.code)+'</small></td><td>'+e(l.unit)+'</td><td>'+inp('qty',l.qty,' aria-label="Quantidade"')+'</td>'+
  sup.map(([n,i])=>'<td class="qprice'+(c.minIdx.includes(i)?' qmin':'')+(c.idx===i?' qwin':'')+'">'+inp('p'+i,l.prices?.[i],' aria-label="Preço '+e(n)+'"')+'</td>').join('')+
  '<td class="qwinner">'+(c.buy==null?'<span class="sub">sem preço</span>':'<strong>'+e(c.supplier)+'</strong><br>'+brl(c.buy)+(c.tie?'<br><span class="pill warn">empate</span>':'')+(c.overridden?'<br><span class="pill">escolhido · '+e(l.reason)+'</span>':''))+
  (readOnly||!sup.length?'':'<br><select data-q="choice" aria-label="Fornecedor escolhido"><option value="">Menor preço (automático)</option>'+sup.map(([n,i])=>'<option value="'+i+'"'+(l.choice===i?' selected':'')+'>'+e(n)+'</option>').join('')+'</select>'+(l.choice!=null?'<input data-q="reason" maxlength="160" placeholder="Motivo da escolha" value="'+e(l.reason)+'">':''))+'</td>'+
  '<td>'+inp('sale',l.sale,' aria-label="Preço de venda"')+'</td><td>'+marginPill(c)+'</td><td><input data-q="brand" maxlength="60" placeholder="Marca" value="'+e(l.brand)+'"'+ro+'></td><td>'+brl(c.vtBuy)+'</td><td>'+brl(c.vtSale)+'</td>'+
  (readOnly?'':'<td><button type="button" class="ghost small" data-qdel="'+l.lid+'" aria-label="Apagar item">✕</button></td>')+'</tr>';
 });
 return table(head,rows.length?rows:['<tr><td colspan="'+head.length+'" class="sub">Nenhum item nesta categoria.</td></tr>']);
}
function quoteSection(){
 if(!canQuote())return '';
 const q=openQuote();
 if(!q)return '<section class="panel" id="quotePanel"><h2>Cotação de compras</h2><p class="sub">Nenhuma cotação aberta. Inicie uma nova quando quiser (a cada dia, a cada 3 dias…). As categorias e os fornecedores da última cotação são reaproveitados.</p><form id="quoteOpen" class="grid"><label>Nome da cotação<input name="title" maxlength="80" placeholder="Ex.: Cotação 2026-50"></label><label class="tick"><input type="checkbox" name="carry" checked> Trazer os itens que ficaram sem preço na última cotação</label><div class="actions"><button>Iniciar nova cotação</button></div></form>'+quoteHistoryBox()+'</section>';
 if(!q.categories.some(c=>c.name===quoteCat))quoteCat=q.categories[0].name;
 const cat=q.categories.find(c=>c.name===quoteCat);
 return '<section class="panel" id="quotePanel"><div class="linehead"><div><h2>Cotação '+e(q.id)+'</h2><p class="sub">Aberta em '+e(fmtDate(q.openedAt))+' por '+e(q.openedBy)+(q.sent?.length?' · enviada para licitação '+q.sent.length+'x (última em '+e(fmtDate(q.sent.at(-1).at))+')':'')+'</p></div><div class="actions"><button type="button" id="quoteSend">Enviar para licitação</button><button type="button" class="ghost" id="quoteCsv">Baixar planilha</button><button type="button" class="ghost" id="quotePrint">Imprimir planilha</button><button type="button" class="ghost" id="quoteClose">Encerrar cotação</button><button type="button" class="ghost" id="quoteDiscard">Cancelar cotação</button></div></div>'+
 '<label class="qtitle">Nome<input id="quoteTitle" maxlength="80" value="'+e(q.title)+'"></label>'+quoteSummary(q)+(quoteMail?quoteMailBox():'')+
 '<p class="sub">Margem = (preço de venda − preço de compra) ÷ preço de venda. Meta: 20% ou mais. Preço vazio ou 0 não entra na disputa. O menor preço fica em verde.</p>'+
 '<div class="qtabs" role="tablist">'+q.categories.map(c=>{const n=q.lines.filter(l=>l.cat===c.name).length;return '<button type="button" role="tab" data-qcat="'+e(c.name)+'" aria-selected="'+(c.name===quoteCat)+'">'+e(c.name)+' <small>('+n+')</small></button>';}).join('')+'</div>'+
 '<details class="qsup"><summary>Fornecedores de '+e(cat.name)+' ('+cat.suppliers.filter(Boolean).length+' de 10) e categorias</summary><form id="quoteCats"><div class="grid">'+cat.suppliers.map((n,i)=>'<label>Fornecedor '+(i+1)+'<input name="s'+i+'" maxlength="40" value="'+e(n)+'"></label>').join('')+'</div><div class="grid">'+q.categories.map((c,i)=>'<label>Categoria '+(i+1)+'<input name="c'+i+'" maxlength="40" value="'+e(c.name)+'"></label>').join('')+'<label>Nova categoria<input name="cnew" maxlength="40" placeholder="Opcional"></label></div><div class="actions"><button>Salvar fornecedores e categorias</button></div></form></details>'+
 '<div class="table-wrap qtable">'+quoteRows(q,cat,false).replace(/^<div class="table-wrap">|<\/div>$/g,'')+'</div>'+
 '<form id="quoteAdd" class="qadd"><label>Adicionar item em '+e(cat.name)+' <small>(sem marca: a marca vai no campo Marca)</small>'+picker({name:'qkey',kind:'quote',value:'',required:true,aria:'Item sem marca'})+'</label><label>Unidade<input name="qunit" maxlength="12" placeholder="UN, KG, PT…" autocapitalize="characters"></label><label>Quantidade<input name="qty" type="number" min="0" step="any" inputmode="decimal"></label><div class="actions"><button>Adicionar item</button></div></form>'+
 quoteHistoryBox()+'</section>';
}
function quoteMailBox(){
 const m=quoteMail;
 return '<div class="notice" id="quoteMailBox">'+(m.failed?'<h3>O e-mail automático não saiu desta vez</h3><p>Tente <strong>Enviar para licitação</strong> de novo em alguns instantes. Se continuar, avise o Claude; enquanto isso, dá para enviar pelo seu e-mail (só texto, sem a tabela):</p>':'<h3>Envio automático ainda não configurado</h3><p>Enquanto o e-mail do servidor não é configurado, você pode enviar pelo seu e-mail: o texto já está pronto.</p>')+'<div class="actions"><a class="button" href="'+e('mailto:'+m.to+'?subject='+encodeURIComponent(m.subject)+'&body='+encodeURIComponent(m.text.slice(0,1800)))+'">Abrir no meu e-mail</a><button type="button" class="ghost" id="quoteMailCopy">Copiar texto</button><button type="button" class="ghost" id="quoteMailClose">Fechar</button></div><textarea id="quoteMailText" readonly rows="6">'+e(m.text)+'</textarea></div>';
}
function quoteHistoryBox(){
 return '<details class="qhist" id="quoteHist"'+(quoteHist?' open':'')+'><summary>Cotações anteriores</summary>'+(quoteHist?(quoteHist.length?table(['Cotação','Nome','Aberta','Encerrada','Itens',''],quoteHist.map(h=>'<tr><td>'+e(h.id)+'</td><td>'+e(h.title)+'</td><td>'+e(fmtDate(h.openedAt))+'</td><td>'+e(fmtDate(h.closed_at))+'<br><small>'+e(h.closedBy||'')+'</small></td><td>'+h.lines+'</td><td><button type="button" class="ghost small" data-qview="'+e(h.id)+'">Ver</button></td></tr>')):'<p class="sub">Nenhuma cotação encerrada ainda.</p>'):'<p class="sub">Carregando…</p>')+
 (quoteView?'<div class="card"><div class="linehead"><h3>'+e(quoteView.id)+' · '+e(quoteView.title)+' <small class="sub">(encerrada)</small></h3><div class="actions"><button type="button" class="ghost small" data-qsend="'+e(quoteView.id)+'">Enviar para licitação</button><button type="button" class="ghost small" data-qcsv="old">Baixar planilha</button><button type="button" class="ghost small" data-qprint="old">Imprimir planilha</button><button type="button" class="ghost small" id="quoteViewClose">Fechar</button></div></div>'+quoteSummary(quoteView)+quoteView.categories.filter(c=>quoteView.lines.some(l=>l.cat===c.name)).map(c=>'<h4>'+e(c.name)+'</h4>'+quoteRows(quoteView,c,true)).join('')+'</div>':'')+'</details>';
}
async function loadQuoteHist(){try{const {res,out}=await api('/quote-history');if(!res.ok)throw Error(out.error);quoteHist=out.quotes;render();}catch(err){tell(err.message,true);}}
function quoteRowData(tr){
 const q=openQuote(),l=q.lines.find(x=>x.lid===Number(tr.dataset.lid)),cat=q.categories.find(c=>c.name===l.cat);
 const val=f=>{const el=tr.querySelector('[data-q="'+f+'"]');if(!el)return undefined;return el.value===''?null:Number(String(el.value).replace(',','.'));};
 const prices=cat.suppliers.map((n,i)=>{const v=val('p'+i);return v===undefined?(l.prices?.[i]??null):v;});
 const ch=tr.querySelector('[data-q="choice"]');
 return {lid:l.lid,cat:l.cat,key:l.key||'',name:l.name,unit:l.unit,qty:val('qty'),prices,sale:val('sale'),brand:tr.querySelector('[data-q="brand"]')?.value||'',choice:ch&&ch.value!==''?Number(ch.value):null,reason:tr.querySelector('[data-q="reason"]')?.value||''};
}
function quoteSave(action,data,msg=''){
 // Salva em fila (uma alteração por vez) e devolve o foco ao mesmo campo depois de redesenhar.
 quoteQueue=quoteQueue.then(async()=>{
  const a=document.activeElement,tr=a?.closest?.('tr[data-lid]'),focus=tr&&a.dataset.q?{lid:tr.dataset.lid,f:a.dataset.q}:null;
  while(busy)await new Promise(r=>setTimeout(r,80));
  const ok=await perform(action,data,msg);
  if(!msg&&ok)tell('');
  if(focus){const el=document.querySelector('tr[data-lid="'+focus.lid+'"] [data-q="'+focus.f+'"]');if(el){el.focus();if(el.select&&el.type!=='select-one')try{el.select();}catch{}}}
  return ok;
 });
 return quoteQueue;
}
// Planilha da cotação para imprimir (ou salvar em PDF): todas as categorias, na ordem escolhida.
function quoteDoc(q){
 const t=quoteTotals(q),num=v=>v==null?'':Number(v).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
 const cats=q.categories.filter(c=>q.lines.some(l=>l.cat===c.name)).map(cat=>{
  const sup=cat.suppliers.map((n,i)=>[n,i]).filter(([n])=>n),lines=q.lines.filter(l=>l.cat===cat.name);
  return '<h3 class="q-cat">'+e(cat.name)+' <small>('+lines.length+' itens)</small></h3><table><thead><tr><th>#</th><th>Produto</th><th>Un.</th><th class="num">Qtd.</th>'+sup.map(([n])=>'<th class="num">'+e(n)+'</th>').join('')+'<th>Vencedor</th><th>Marca</th><th class="num">Venda</th><th class="num">Margem</th><th class="num">V.T. Compra</th><th class="num">V.T. Venda</th></tr></thead><tbody>'+
  lines.map((l,k)=>{const c=quoteCalc(l,cat);return '<tr><td>'+(k+1)+'</td><td>'+e(l.name)+'</td><td>'+e(l.unit)+'</td><td class="num">'+quant(c.qty)+'</td>'+sup.map(([,i])=>'<td class="num">'+(c.idx===i?'<strong>'+num(c.prices[i])+'</strong>':num(c.prices[i]))+'</td>').join('')+'<td>'+(c.buy==null?'sem preço':e(c.supplier)+(c.overridden?' *':''))+'</td><td>'+e(l.brand)+'</td><td class="num">'+num(c.sale)+'</td><td class="num">'+(c.margin==null?'':pct(c.margin))+'</td><td class="num">'+num(c.vtBuy)+'</td><td class="num">'+num(c.vtSale)+'</td></tr>';}).join('')+'</tbody></table>';
 }).join('');
 return '<article class="romaneio qprint"><header><div><strong>NSA Operações</strong><span>Cotação de preços · '+e(q.title)+'</span></div><div class="r-id">'+e(q.id)+'</div></header>'+
 '<p class="r-meta">'+t.items+' itens · '+t.priced+' com preço · Total compra '+brl(t.buy)+' · Total venda '+brl(t.sale)+' · Margem total '+pct(t.margin)+' · Em negrito: preço vencedor. * fornecedor escolhido (não é o menor preço).</p>'+
 (cats||'<p>Nenhum item.</p>')+'<p class="r-meta">Aberta em '+e(fmtDate(q.openedAt))+' por '+e(q.openedBy||'')+(q.closedAt?' · encerrada em '+e(fmtDate(q.closedAt)):'')+' · Impresso em '+e(new Date().toLocaleString('pt-BR',{timeZone:CS_ZONE}))+'</p></article>';
}
// Reordenar itens da cotação (setas ▲▼ no celular; arrastar no computador). Só muda a ordem dentro da categoria.
function quoteMove(lid,dir){
 const q=openQuote();if(!q)return;const l=q.lines.find(x=>x.lid===lid);if(!l)return;
 const same=q.lines.filter(x=>x.cat===l.cat),i=same.indexOf(l);
 const before=dir<0?same[i-1]?.lid:(same[i+2]?.lid??null);
 if(dir<0&&before==null||dir>0&&i>=same.length-1)return;
 void quoteSave('quoteMove',{id:q.id,lid,before}).then(()=>document.querySelector('tr[data-lid="'+lid+'"] [data-q'+(dir<0?'up':'down')+']:not(:disabled)')?.focus());
}
let quoteDrag=null;
document.addEventListener('dragstart',ev=>{const g=ev.target.closest?.('.qgrip');if(!g)return;const tr=g.closest('tr[data-lid]');quoteDrag=Number(tr.dataset.lid);tr.classList.add('qdragging');try{ev.dataTransfer.effectAllowed='move';ev.dataTransfer.setData('text/plain',String(quoteDrag));ev.dataTransfer.setDragImage(tr,20,20);}catch{}});
document.addEventListener('dragover',ev=>{if(quoteDrag==null)return;const tr=ev.target.closest?.('.qtable tr[data-lid]');if(!tr)return;ev.preventDefault();document.querySelectorAll('.qdrop-above,.qdrop-below').forEach(x=>x.classList.remove('qdrop-above','qdrop-below'));const r=tr.getBoundingClientRect();tr.classList.add(ev.clientY<r.top+r.height/2?'qdrop-above':'qdrop-below');});
document.addEventListener('drop',ev=>{if(quoteDrag==null)return;const tr=ev.target.closest?.('.qtable tr[data-lid]');if(!tr)return;ev.preventDefault();
 const q=openQuote(),lid=quoteDrag,target=Number(tr.dataset.lid),below=tr.classList.contains('qdrop-below');quoteDrag=null;
 document.querySelectorAll('.qdrop-above,.qdrop-below,.qdragging').forEach(x=>x.classList.remove('qdrop-above','qdrop-below','qdragging'));
 if(!q||target===lid)return;const l=q.lines.find(x=>x.lid===lid);if(!l)return;
 const same=q.lines.filter(x=>x.cat===l.cat&&x.lid!==lid),j=same.findIndex(x=>x.lid===target);if(j<0)return;
 const before=below?(same[j+1]?.lid??null):target;void quoteSave('quoteMove',{id:q.id,lid,before});});
document.addEventListener('dragend',()=>{quoteDrag=null;document.querySelectorAll('.qdrop-above,.qdrop-below,.qdragging').forEach(x=>x.classList.remove('qdrop-above','qdrop-below','qdragging'));});
function quoteCsv(q){
 const n=v=>v==null?'':String(Math.round(v*1e6)/1e6).replace('.',','),cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"',out=[];
 for(const cat of q.categories){
  const lines=q.lines.filter(l=>l.cat===cat.name);if(!lines.length)continue;
  const sup=cat.suppliers.map((s,i)=>[s,i]).filter(([s])=>s);
  out.push([cell('COTAÇÃO DE PREÇOS — '+cat.name+' · '+q.id+' · '+q.title)].join(';'));
  out.push(['Código','Descrição do Item','Unidade','Quantidade',...sup.map(([s])=>s),'Preço para Licitação','Fornecedor','Marca','Preço Comprado','V.T. Compra','Preço de Venda','V.T. Venda','Margem'].map(cell).join(';'));
  for(const l of lines){const c=quoteCalc(l,cat);out.push([cell(l.code),cell(l.name),cell(l.unit),n(c.qty),...sup.map(([,i])=>n(c.prices[i])),n(c.buy),cell(c.supplier),cell(l.brand),n(c.buy),n(c.vtBuy),n(c.sale),n(c.vtSale),c.margin==null?'':n(Math.round(c.margin*10000)/100)+'%'].join(';'));}
  out.push('');
 }
 const blob=new Blob(['﻿'+out.join('\r\n')],{type:'text/csv;charset=utf-8'}),a=document.createElement('a');
 a.href=URL.createObjectURL(blob);a.download='Cotacao-'+q.id+'.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
async function quoteSend(id){
 if(busy)return;busy=true;
 try{const {res,out}=await api('/quote-send',{method:'POST',body:JSON.stringify({id})});
  if(res.status===501&&out.notConfigured){quoteMail={...out.mail,failed:!!out.failed};render();$('quoteMailBox')?.scrollIntoView({block:'center'});return;}
  if(!res.ok)throw Error(out.error);
  tell(out.count+' item(ns) enviados para '+out.to+'.');await refresh();
 }catch(err){tell(err.message,true);}finally{busy=false;}
}
function render(){
 pickerCache.clear();
 if(!identity)return;
 const active=state.orders.filter(o=>!isTerminal(o));
 $('metrics').innerHTML=[[state.notes.filter(x=>x.stage==='pending').length,'Notas a conferir','Almoxarifado'],[active.filter(o=>status(state,o)==='Apta para separar').length,'Ordens aptas','Expedição'],[active.length,'Pedidos ativos','Expedição']].map(([n,t,v])=>'<button type="button" class="metric" data-open-cs="'+v+'"><b>'+n+'</b><span>'+t+'</span></button>').join('');
 const all=can()?tabs.concat('Equipe'):tabsFor(identity.role);if(!all.includes(view))view='Início';
 $('nav').innerHTML=all.map(t=>'<button type="button" data-view="'+t+'" aria-current="'+(view===t)+'">'+t+'</button>').join('');
 $('view').innerHTML=view==='Início'?home():view==='Estoque'?mergePanel()+stock()+stockAdjustment()+barcodePanel():view==='Compras'?purchases():view==='Pedidos C&S'?csOrdersView():view==='Almoxarifado'?(can('almoxarifado')?nfIntake():'')+csCountView()+'<section class="panel"><h2>Conferência de recebimento</h2><p class="sub">Compare a nota com a contagem física, inclusive se chegou menos que o faturado.</p></section>'+(state.notes.map(n=>noteCard(n,can('almoxarifado'))).join('')||'<p class="sub">Nenhuma nota para conferir. Importe o XML da nota acima quando a mercadoria chegar.</p>'):view==='Estoque'?stock()+stockAdjustment():view==='Equipe'&&can()?team():dispatch();
 if(!['Início','Expedição','Equipe'].includes(view)&&identity?.role==='gestao'){
  $('view').insertAdjacentHTML('afterbegin','<p class="actions"><a href="#orderManagement">Editar ou cancelar pedidos</a></p>');
  $('view').insertAdjacentHTML('beforeend',manageOrders());
 }
 restoreFilters();
 if(view==='Equipe'&&linksList===null)void loadLinks();
}
function beginCSImport(raw,filename){
 if(raw.length>220000||raw.split(/\r\n|\r|\n/).length>500)throw Error('TXT acima do limite de importação (até 500 linhas).');csPreview=csParse(raw);csRaw=raw;csRef=filename.replace(/\.txt$/i,'');render();tell('Confira os dados antes de criar a ordem.');void cadStart(csPreview);
}


// ===== Mesmo produto com dois cadastros (nota do fornecedor × pedido C&S) =====
const STOPW=new Set(['DE','DA','DO','DOS','DAS','COM','PARA','TIPO','UN','UND','CX','FD','PCT','PT']);
function sizeOf(n){const m=[...String(n).toUpperCase().replace(/(\d),(\d)/g,'$1.$2').matchAll(/(\d+(?:\.\d+)?)\s*(ML|LTS|LT|L|KG|GR|G)(?![A-Z])/g)].pop();if(!m)return '';let v=Number(m[1]),u=m[2];if(u==='LT'||u==='LTS')u='L';if(u==='GR')u='G';if(u==='L'){v*=1000;u='ML';}if(u==='KG'){v*=1000;u='G';}return round(v)+u;}
function nameTokens(n){return norm(n).toUpperCase().replace(/\d+(?:[.,]\d+)?\s*(ML|LTS|LT|L|KG|GR|G)\b/g,' ').split(/[^A-Z]+/).filter(t=>t.length>=3&&!STOPW.has(t));}
function nameScore(a,b){
 const ta=nameTokens(a),tb=nameTokens(b);if(!ta.length||!tb.length)return 0;
 const used=new Set();let m=0;
 for(const t of ta){const i=tb.findIndex((u,j)=>!used.has(j)&&(u===t||(Math.min(u.length,t.length)>=4&&(u.startsWith(t)||t.startsWith(u)))));if(i>=0){used.add(i);m++;}}
 return m/Math.max(ta.length,tb.length);
}
// Parecem o mesmo produto: nome parecido e a MESMA medida (500ML, 2L, 5KG…). Só sugere; quem confirma é a pessoa.
function sameProduct(a,b){const sa=sizeOf(a),sb=sizeOf(b);if(sa&&sb&&sa!==sb)return 0;const sc=nameScore(a,b);return sa&&sb?(sc>=0.6?sc:0):(sc>=0.8?sc:0);}
function openOrderBases(){const m=new Map();for(const o of state.orders){if(isTerminal(o))continue;for(const l of o.lines){const p=state.products[l.key];if(!physical(p))continue;const b=p.stockKey||l.key;if(!m.has(b))m.set(b,o.id);}}return m;}
function nfSuggest(l){
 if(state.nfStockMappings?.[l.key])return '';
 const cur=state.products[l.key];if(cur?.stockKey)return '';
 let best=null;for(const [k,os] of openOrderBases()){const p=state.products[k];if(!p||p.stockKey||k===l.key)continue;const sc=sameProduct(l.name,p.name);if(sc&&(!best||sc>best.sc))best={k,os,sc,p};}
 if(!best)return '';
 const same=sameStockUnit(best.p.unit,l.unit),pack=!same&&isPack(l.unit)&&isEach(best.p.unit);if(!same&&!pack)return '';
 return '<div class="nf-suggest"><small>💡 Parece ser <strong>'+e(best.p.name)+'</strong> ('+e(best.p.unit)+', usado no pedido '+e(best.os)+'). Se for o mesmo produto (mesma marca e medida), toque para dar entrada nele:</small> <button type="button" class="ghost small" data-nf-suggest="'+e(best.k)+'" data-field="'+(pack?'unitKeys':'stockKeys')+'">Usar este cadastro</button></div>';
}
function mergeSuggestions(){
 const out=[];
 for(const [k,os] of openOrderBases()){
  const p=state.products[k];if(!p||p.stockKey||p.qty>0)continue;
  let best=null;
  for(const [k2,q] of Object.entries(state.products)){if(k2===k||!physical(q)||q.stockKey||!(q.qty>0)||!sameStockUnit(q.unit,p.unit))continue;const sc=sameProduct(q.name,p.name);if(sc&&(!best||sc>best.sc))best={k:k2,q,sc};}
  if(best)out.push({into:k,p,os,from:best.k,q:best.q});
 }
 return out;
}
function mergePanel(){
 if(identity?.role!=='gestao')return '';
 const sug=mergeSuggestions();
 return '<section class="panel" id="mergePanel"><h2>Mesmo produto com dois cadastros</h2><p class="sub">Quando a nota do fornecedor entra com outro nome, o estoque fica num cadastro e o pedido no outro. Unifique só se for <strong>o mesmo produto, da mesma marca e medida</strong>. Nada é apagado: o cadastro da nota fica guardado como "unificado", e as próximas notas desse fornecedor já entram direto no cadastro escolhido.</p>'+
 (sug.length?'<h3>Sugestões (pedidos em aberto sem saldo)</h3>'+table(['O pedido usa','A nota deu entrada em',''],sug.map(x=>'<tr><td>'+e(x.p.name)+'<br><small>'+e(x.p.unit)+' · saldo '+quant(x.p.qty)+' · '+e(x.os)+'</small></td><td>'+e(x.q.name)+'<br><small>'+e(x.q.unit)+' · saldo '+quant(x.q.qty)+'</small></td><td><button type="button" data-merge="'+e(x.from+'|'+x.into)+'">Unificar</button></td></tr>')):'<p class="sub">Nenhuma sugestão agora.</p>')+
 '<details><summary>Unificar outros cadastros manualmente</summary><form id="mergeForm" class="actions"><label>Cadastro que entrou pela nota (vai ser unificado)'+picker({name:'from',kind:'base',required:true,aria:'Cadastro da nota'})+'</label><label>Cadastro que fica (o dos pedidos)'+picker({name:'into',kind:'base',required:true,aria:'Cadastro que fica'})+'</label><button>Unificar</button></form></details></section>';
}
function mergeAsk(from,into){
 const a=state.products[from],b=state.products[into];if(!a||!b)return;
 if(!confirm('Unificar?\n\n'+a.name+' ('+a.unit+', saldo '+quant(a.qty)+')\n→ passa para →\n'+b.name+' ('+b.unit+', saldo '+quant(b.qty)+')\n\nConfirme que é o MESMO produto, da mesma marca e medida. O saldo vai para o segundo cadastro.'))return;
 void perform('productMerge',{from,into},'Cadastros unificados. O saldo e os próximos recebimentos vão para '+b.name+'.');
}
// ===== Separação por checkout =====
let pickId=null,pickLine=null,pickPending=null;
const canPick=()=>identity?.role==='gestao'||identity?.role==='operacoes';
function pickDoneUI(o){return pickDone(state,o);}
function pickSummary(o){
 if(o.stage==='picking'){const d=pickDoneUI(o),ok=o.lines.filter((l,i)=>d[i]>=l.qty-1e-6).length;return '<p class="pick-sum">Checkout: <strong>'+ok+' de '+o.lines.length+'</strong> item(ns) completo(s) · '+o.pick.items.length+' leitura(s)'+(o.pick.waiting?' · <strong>aguardando a Gestão liberar com faltas</strong>':'')+'</p>';}
 if(o.picked){const rows=o.picked.items.map(it=>{const p=state.products[it.key]||{},l=o.lines[it.line],lp=state.products[l?.key]||{};return '<tr><td>'+e(lp.name||'')+'</td><td>'+e(p.name||it.key)+(it.code?'<br><small>Cód. '+e(it.code)+'</small>':'<br><small>Item sem código</small>')+'</td><td>'+quant(it.qty)+' '+e(p.unit||'')+'</td></tr>';});
  return '<details class="deliveries"><summary>Separado por checkout ('+o.picked.items.length+' leitura(s)'+(o.picked.missing?.length?', com faltas liberadas por '+e(o.picked.releasedBy):'')+')</summary>'+table(['Pedido','Separado','Qtd.'],rows)+(o.picked.missing?.length?'<p class="notice">Faltou: '+o.picked.missing.map(m=>quant(m.qty)+' '+e(state.products[m.key]?.unit||'')+' '+e(state.products[m.key]?.name||m.key)).join('; ')+'</p>':'')+'</details>';}
 return '';
}
function codeLookup(raw){
 const c=barcodeNorm(raw),B=state.barcodes||{};
 for(const k of [c,c.length===13&&c[0]==='0'?c.slice(1):'',c.length===12?'0'+c:''])if(k&&B[k])return {code:k,key:B[k].key};
 return {code:c,key:''};
}
function pickView(o){
 const d=pickDoneUI(o);
 if(pickLine!=null&&!o.lines[pickLine])pickLine=null;
 const lines=o.lines.map((l,i)=>{const p=state.products[l.key]||{},pct=Math.min(100,Math.round(d[i]/l.qty*100)),full=d[i]>=l.qty-1e-6;
  const items=o.pick.items.filter(it=>it.line===i).map(it=>{const q=state.products[it.key]||{},eq=pickEquiv(state,l.key,it.key,it.qty);return '<li><span><strong>'+quant(it.qty)+' '+e(q.unit||'')+'</strong> '+e(q.name||it.key)+(eq!==it.qty?' <small>(= '+quant(eq)+' '+e(p.unit)+')</small>':'')+'<br><small>'+(it.code?'Cód. '+e(it.code):'Item sem código')+' · '+e(it.by)+'</small></span><button type="button" class="ghost small danger" data-pick-del="'+e(it.id)+'" aria-label="Apagar '+e(q.name||'')+'">✕</button></li>';}).join('');
  return '<article class="pick-line'+(pickLine===i?' sel':'')+(full?' full':'')+'" data-pick-line="'+i+'"><button type="button" class="pick-head" data-pick-sel="'+i+'"><span><strong>'+e(p.name||l.key)+'</strong><small>Pedido: '+quant(l.qty)+' '+e(p.unit||'')+' · '+e(presLabel(p))+'</small></span><b>'+quant(d[i])+' / '+quant(l.qty)+'</b></button><div class="bar"><i style="width:'+pct+'%"></i></div>'+(items?'<ul class="pick-items">'+items+'</ul>':'')+'</article>';}).join('');
 const sel=pickLine!=null?o.lines[pickLine]:null,sp=sel&&state.products[sel.key],left=sel?Math.max(0,round(sel.qty-d[pickLine])):0;
 const hasNoCode=Object.values(state.products).some(p=>p.noBarcode&&physical(p));
 let pend='';
 if(pickPending&&typeof pickPending==='object'&&sel){
  if(pickPending.key){const q=state.products[pickPending.key],one=pickEquiv(state,sel.key,pickPending.key,1);
   pend='<form id="pickQty" class="pick-pend"><p><strong>'+e(q.name)+'</strong> · '+e(presLabel(q))+(pickPending.code?'<br><small>Cód. '+e(pickPending.code)+'</small>':'')+'</p>'+(one==null?(identity?.role==='gestao'?'<p class="notice">O sistema não sabe converter <strong>'+e(q.unit)+'</strong> em <strong>'+e(sp.unit)+'</strong>. Ensine uma vez e ele guarda para as próximas:</p><label>1 '+e(q.unit)+' deste produto vale quantos '+e(sp.unit)+' do pedido?<input name="conv" type="number" min="0" step="any" inputmode="decimal" required></label>':'<p class="notice">Unidade diferente do item do pedido ('+e(sp.unit)+'). Chame a Gestão para ensinar a conversão uma vez.</p>'):'<label>Quantidade separada ('+e(q.unit)+')<input name="qty" type="number" min="0" step="any" inputmode="decimal" required value="'+(one>0?quant(Math.max(1,Math.floor(left/one)||1)).replace(',','.'):'')+'"></label>'+(one!==1?'<p class="sub">Cada 1 '+e(q.unit)+' = '+quant(one)+' '+e(sp.unit)+' do pedido. Faltam '+quant(left)+' '+e(sp.unit)+'.</p>':'<p class="sub">Faltam '+quant(left)+' '+e(sp.unit)+'.</p>'))+'<div class="actions">'+(one==null?(identity?.role==='gestao'?'<button>Salvar conversão</button>':''):'<button>Adicionar</button>')+'<button type="button" class="ghost" id="pickCancel">Cancelar</button></div></form>';}
  else{pend='<form id="pickLink" class="pick-pend"><p><strong>Código novo: '+e(pickPending.code)+'</strong><br><small>Diga uma vez de qual produto é este código. O sistema guarda e a Gestão confere na lista de códigos.</small></p><label>Produto deste código'+picker({name:'key',kind:'order',required:true,aria:'Produto do código'})+'</label><label id="pickFactorBox" hidden>Quantas unidades vêm nesta embalagem? (1 = vendida fechada)<input name="factor" type="number" min="1" step="1" inputmode="numeric"></label><div class="actions"><button>Vincular código</button><button type="button" class="ghost" id="pickCancel">Cancelar</button></div></form>';}
 }else if(pickPending==='nocode'&&sel){pend='<form id="pickNoCode" class="pick-pend"><p><strong>Item sem código de barras</strong><br><small>Só aparecem produtos marcados pela Gestão (hortifrúti, carnes…).</small></p><label>Produto'+picker({name:'key',kind:'nobarcode',required:true,aria:'Produto sem código'})+'</label><label>Quantidade / peso<input name="qty" type="number" min="0" step="any" inputmode="decimal" required></label><div class="actions"><button>Adicionar</button><button type="button" class="ghost" id="pickCancel">Cancelar</button></div></form>';}
 const complete=o.lines.every((l,i)=>d[i]>=l.qty-1e-6);
 return '<section class="panel pick"><div class="linehead"><div><h2>Separação '+e(o.id)+(o.cs?.ref?' <small class="sub">· '+e(o.cs.ref)+'</small>':'')+'</h2><p class="sub">'+e(o.destination)+'</p></div><button type="button" class="ghost" id="pickBack">Voltar para a lista</button></div>'+
 (o.pick.waiting?'<p class="notice">Separação enviada com faltas. Aguardando a Gestão liberar. Se chegar mercadoria, continue bipando.</p>':'')+
 '<p class="sub">'+(sel?'Separando: <strong>'+e(sp.name)+'</strong>. Bipe o produto que vai entregar (pode ser outra marca).':'Toque no item do pedido que vai separar.')+'</p>'+
 (sel?'<div class="pick-actions"><button type="button" id="pickCam" class="big">📷 Bipar produto</button><form id="pickType" class="pick-type"><input name="code" inputmode="numeric" autocomplete="off" placeholder="ou digite os números do código" aria-label="Digitar código de barras"><button class="ghost">OK</button></form>'+(hasNoCode?'<button type="button" class="ghost" id="pickNoCodeBtn">Item sem código (hortifrúti, carnes)</button>':'')+'</div>':'')+pend+
 '<div class="pick-lines">'+lines+'</div>'+
 '<div class="actions pick-foot"><button type="button" class="ghost" id="pickAbort">Cancelar separação</button><button type="button" id="pickFinish"'+(complete?'':' class="ghost"')+'>Finalizar separação</button>'+(identity?.role==='gestao'&&!complete?'<button type="button" class="danger" id="pickRelease">Liberar com faltas (Gestão)</button>':'')+'</div>'+
 '<p class="sub">Completo: o pedido vai para <strong>Pronto para entrega</strong> e o estoque baixa do que foi bipado. Com falta: só a Gestão libera.</p></section>';
}
async function pickScanned(raw){
 const o=state.orders.find(x=>x.id===pickId);if(!o)return;
 const {code,key}=codeLookup(raw);
 if(!barcodeOK(code)){tell('Código inválido: '+code+'. Confira os números e tente de novo.',true);return;}
 if(pickLine==null&&key){const d=pickDoneUI(o),i=o.lines.findIndex((l,n)=>pickEquiv(state,l.key,key,1)!=null&&d[n]<l.qty-1e-6&&l.key===key);if(i>=0)pickLine=i;}
 if(pickLine==null){tell('Toque primeiro no item do pedido que está separando.',true);return;}
 pickPending={code,key};render();
 const q=document.querySelector('#pickQty [name=qty]');if(q){q.focus();q.select();}
 tell(key?'Produto encontrado. Confira a quantidade e toque em Adicionar.':'Código novo. Escolha de qual produto ele é.');
}
// Leitor de código de barras pela câmera: BarcodeDetector (Android/Chrome) ou ZXing (iPhone).
let scanStop=null;
function loadZXing(){return window.ZXing?Promise.resolve():new Promise((ok,bad)=>{const sc=document.createElement('script');sc.src='vendor/zxing.min.js';sc.onload=ok;sc.onerror=()=>bad(Error('Não carregou o leitor.'));document.head.appendChild(sc);});}
async function scanOpen(onCode){
 const box=document.createElement('div');box.className='scan';box.innerHTML='<div class="scan-in"><video playsinline muted></video><div class="scan-aim"></div><p>Aponte para o código de barras</p><button type="button" class="ghost" id="scanClose">Fechar câmera</button></div>';
 document.body.appendChild(box);const video=box.querySelector('video');let stream=null,done=false,timer=null,reader=null;
 const stop=()=>{done=true;clearTimeout(timer);try{reader?.reset();}catch{}stream?.getTracks().forEach(t=>t.stop());box.remove();scanStop=null;};
 scanStop=stop;box.querySelector('#scanClose').onclick=stop;
 const hit=c=>{if(done||!c)return;try{navigator.vibrate?.(80);}catch{}stop();onCode(String(c));};
 try{
  const formats=['ean_13','ean_8','upc_a','upc_e','code_128','itf','code_39'];
  const native=window.BarcodeDetector&&(await BarcodeDetector.getSupportedFormats().catch(()=>[])).includes('ean_13');
  if(native){
   stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});video.srcObject=stream;await video.play();
   const det=new BarcodeDetector({formats});
   const loop=async()=>{if(done)return;try{const r=await det.detect(video);if(r[0])return hit(r[0].rawValue);}catch{}timer=setTimeout(loop,150);};loop();
  }else{
   await loadZXing();if(done)return;
   const hints=new Map();hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS,[ZXing.BarcodeFormat.EAN_13,ZXing.BarcodeFormat.EAN_8,ZXing.BarcodeFormat.UPC_A,ZXing.BarcodeFormat.UPC_E,ZXing.BarcodeFormat.CODE_128,ZXing.BarcodeFormat.ITF,ZXing.BarcodeFormat.CODE_39]);
   reader=new ZXing.BrowserMultiFormatReader(hints);
   await reader.decodeFromConstraints({video:{facingMode:{ideal:'environment'}},audio:false},video,res=>{if(res)hit(res.getText());});
  }
 }catch(err){stop();tell(err?.name==='NotAllowedError'?'A câmera foi bloqueada. Libere a câmera para este site nas configurações do navegador, ou digite os números do código.':'Não consegui abrir a câmera. Digite os números do código de barras.',true);}
}
function barcodePanel(){
 if(identity?.role!=='gestao')return '';
 const B=Object.entries(state.barcodes||{}).sort((a,b)=>String(b[1].at).localeCompare(String(a[1].at)));
 const flagged=Object.entries(state.products).filter(([,p])=>p.noBarcode&&physical(p));
 return '<section class="panel" id="barcodes"><h2>Códigos de barras vinculados</h2><p class="sub">Vêm das notas (XML) ou foram ligados pelo Regis na separação. Confira os bipados: se algum estiver no produto errado, remova e ele será perguntado de novo na próxima leitura.</p>'+
 (B.length?filterBar('barcodes','Código ou produto',[]) +table(['Código','Produto','Origem','Quando',''],B.map(([c,b])=>{const p=state.products[b.key]||{};return '<tr data-f="barcodes" data-s="'+e(norm(c+' '+(p.name||'')))+'"><td>'+e(c)+'</td><td>'+e(p.name||b.key)+'<br><small>'+e(presLabel(p))+(b.factor?' · informado '+b.factor+' por embalagem':'')+'</small></td><td>'+(b.src==='nf'?'Nota '+e(b.note||''):'Bipado por '+e(b.by||''))+'</td><td>'+e(fmtDate(b.at))+'</td><td><button type="button" class="ghost small danger" data-unlink="'+e(c)+'">Remover</button></td></tr>';})):'<p class="sub">Nenhum código ainda. Eles aparecem quando entram notas com código de barras ou quando o Regis bipa um produto novo.</p>')+
 '<h3>Produtos sem código de barras</h3><p class="sub">Só estes podem ser separados sem bipar (hortifrúti, carnes no KG). Todo o resto precisa ser bipado.</p><form id="flagForm" class="actions"><label>Produto'+picker({name:'key',kind:'flag',required:true,aria:'Produto sem código'})+'</label><button>Marcar como sem código</button></form>'+
 (flagged.length?'<ul class="flags">'+flagged.map(([k,p])=>'<li>'+e(p.name)+' <small>'+e(p.unit)+'</small> <button type="button" class="ghost small" data-unflag="'+e(k)+'">Desmarcar</button></li>').join('')+'</ul>':'<p class="sub">Nenhum produto marcado ainda.</p>')+'</section>';
}
if(typeof document!=='undefined'){
 document.addEventListener('click',ev=>{
 const b=ev.target.closest('button');if(!b)return;
 if(b.dataset.pickOpen){const id=b.dataset.pickOpen,o=state.orders.find(x=>x.id===id);pickLine=null;pickPending=null;
  if(o?.stage==='picking'){pickId=id;render();scrollTo(0,0);}
  else void perform('pickStart',{id},'Separação iniciada. Toque no item e bipe o produto.',()=>{pickId=id;scrollTo(0,0);});return;}
 if(b.id==='pickBack'){pickId=null;pickLine=null;pickPending=null;render();return;}
 if(b.dataset.pickSel!=null){const i=Number(b.dataset.pickSel);pickLine=pickLine===i?null:i;pickPending=null;render();return;}
 if(b.id==='pickCancel'){pickPending=null;render();return;}
 if(b.id==='pickCam'){void scanOpen(c=>void pickScanned(c));return;}
 if(b.id==='pickNoCodeBtn'){pickPending='nocode';render();document.querySelector('#pickNoCode .picker-q')?.focus();return;}
 if(b.dataset.pickDel){if(confirm('Apagar esta leitura?'))void perform('pickDel',{id:pickId,item:b.dataset.pickDel},'Leitura apagada. Bipe o produto certo.');return;}
 if(b.id==='printNow'){window.print();return;}
 if(b.id==='printClose'){printClose();return;}
 if(b.dataset.stockinOpen!=null){stockInOpen=b.dataset.stockinOpen;render();return;}
 if(b.dataset.fixOpen!=null){noteFixOpen=b.dataset.fixOpen;render();return;}
 if(b.dataset.buy){void perform('csBuy',{day:csDay,keys:[b.dataset.buy],bought:b.dataset.on==='1'},b.dataset.on==='1'?'Marcado como comprado.':'Marcação desfeita.');return;}
 if(b.dataset.buyAll){const snap=state.csReleases?.[csDay],book=state.csBought?.[csDay]||{},arr=nfArrivals(snap?.releasedAt),keys=(snap?.rows||[]).filter(r=>r.buy>0&&!book[r.key]&&!((arr.get(r.key)?.qty||0)>=r.buy-1e-6)).map(r=>r.key);if(keys.length&&confirm('Marcar os '+keys.length+' itens restantes como comprados?'))void perform('csBuy',{day:csDay,keys,bought:true},'Itens marcados como comprados.');return;}
 if(b.dataset.noteDiscard){const n=state.notes.find(x=>x.id===b.dataset.noteDiscard);if(n&&confirm('Cancelar a pré-entrada da NF-e '+n.number+'? Ela sai da lista e o estoque não muda. Você pode importar o XML de novo depois.'))void perform('noteDiscard',{id:n.id},'Pré-entrada cancelada.');return;}
 if(b.dataset.nfSuggest){const tr=b.closest('[data-nf-line]'),box=tr?.querySelector('.picker[data-name="'+b.dataset.field+'"]')||tr?.querySelector(b.dataset.field==='unitKeys'?'[data-kind="units"]':'[data-kind="nf"]');if(box){pickerSet(box,b.dataset.nfSuggest);b.closest('.nf-suggest').innerHTML='✔ Vai entrar em <strong>'+e(state.products[b.dataset.nfSuggest]?.name||'')+'</strong>.';}return;}
 if(b.dataset.merge){const [from,into]=b.dataset.merge.split('|');mergeAsk(from,into);return;}
 if(b.id==='pickAbort'){const o=state.orders.find(x=>x.id===pickId);if(o&&confirm('Cancelar a separação de '+o.id+'? As leituras feitas são descartadas, o estoque não muda e o pedido volta para aguardar separação.'))void perform('pickCancel',{id:o.id},'Separação cancelada. O pedido voltou para aguardar separação.',()=>{pickId=null;pickLine=null;pickPending=null;});return;}
 if(b.id==='pickFinish'){const o=state.orders.find(x=>x.id===pickId);if(!o)return;const complete=pickComplete(state,o);
  if(confirm(complete?'Finalizar a separação de '+o.id+'? O pedido vai para Pronto para entrega e o estoque baixa do que foi bipado.':'Ainda faltam itens. Enviar para a Gestão decidir (liberar com faltas)?'))void perform('pickFinish',{id:o.id},complete?'Separação finalizada. Pedido pronto para entrega.':'Enviado para a Gestão. O pedido só sai quando a Gestão liberar com faltas.',()=>{if(complete){pickId=null;pickLine=null;}});return;}
 if(b.id==='pickRelease'){const o=state.orders.find(x=>x.id===pickId);if(o&&confirm('Liberar '+o.id+' COM FALTAS? Sai só o que foi bipado e o estoque baixa disso. Use quando o cliente aceitar receber menos.'))void perform('pickRelease',{id:o.id},'Pedido liberado com faltas. Pronto para entrega.',()=>{pickId=null;pickLine=null;});return;}
 if(b.dataset.unlink){if(confirm('Remover o código '+b.dataset.unlink+'? Na próxima leitura ele será perguntado de novo.'))void perform('barcodeUnlink',{code:b.dataset.unlink},'Código removido.');return;}
 if(b.dataset.unflag){void perform('productFlag',{key:b.dataset.unflag,noBarcode:false},'Produto desmarcado: agora precisa ser bipado.');return;}
 if(b.dataset.print){const o=state.orders.find(x=>x.id===b.dataset.print);if(o)printDoc(romaneio(o));}
 if(b.id==='printVisible'){const ids=[...document.querySelectorAll('[data-f="orders"]:not([hidden])')].map(x=>x.dataset.id),list=state.orders.filter(o=>ids.includes(o.id));if(list.length)printDoc(list.map(o=>romaneio(o)).join(''));else tell('Nenhuma ordem na lista para imprimir.',true);}
 if(b.dataset.printPartial){const {o,lines}=partialLines(b.dataset.printPartial);if(lines.length)printDoc(romaneio(o,lines,'Romaneio de entrega parcial'));else tell('Informe ao menos uma quantidade para imprimir.',true);}
 if(b.dataset.unmap&&confirm('Remover este vínculo? Os próximos pedidos com esse código voltam a precisar de revisão.'))void perform('unmap',{mapKey:b.dataset.unmap},'Vínculo removido.');
 if(b.id==='installApp'&&installEvent){installEvent.prompt();installEvent.userChoice.finally(()=>{installEvent=null;render();});}
 if(b.id==='installHide'){try{localStorage.setItem('nsa-install-ok','1');}catch{}render();}
 if(b.dataset.closeOrder&&confirm('Baixar o pedido '+b.dataset.closeOrder+'? Ele sai da Expedição e fica guardado no arquivo da Gestão.'))void perform('closeOrder',{ids:[b.dataset.closeOrder]},'Pedido '+b.dataset.closeOrder+' baixado. Consulte em Gestão → Ver cancelados e arquivo.');
 if(b.id==='closeShipped'){const ids=[...document.querySelectorAll('[data-f="orders"][data-st="Pronto para entrega"]:not([hidden])')].map(x=>x.dataset.id);if(!ids.length)tell('Nenhum pedido entregue na lista.',true);else if(confirm('Baixar '+ids.length+' pedido(s) entregue(s): '+ids.join(', ')+'? Eles saem da Expedição e ficam no arquivo.'))void perform('closeOrder',{ids},ids.length+' pedido(s) baixado(s). Consulte em Gestão → Ver cancelados e arquivo.');}
 if(b.dataset.qcat){quoteCat=b.dataset.qcat;render();document.querySelector('[data-qcat][aria-selected=true]')?.focus();}
 if(b.id==='quoteSend'&&openQuote())void quoteSend(openQuote().id);
 if(b.dataset.qsend)void quoteSend(b.dataset.qsend);
 if(b.id==='quoteCsv'&&openQuote())quoteCsv(openQuote());
 if(b.dataset.qcsv&&quoteView)quoteCsv(quoteView);
 if(b.id==='quotePrint'&&openQuote())printDoc(quoteDoc(openQuote()));
 if(b.dataset.qprint&&quoteView)printDoc(quoteDoc(quoteView));
 if(b.dataset.qup)quoteMove(Number(b.dataset.qup),-1);
 if(b.dataset.qdown)quoteMove(Number(b.dataset.qdown),1);
 if(b.id==='quoteDiscard'&&openQuote()&&confirm('Cancelar a cotação '+openQuote().id+'? Os itens e preços digitados nela são descartados e ela NÃO vai para o histórico. Use para recomeçar do zero.'))void quoteSave('quoteDiscard',{id:openQuote().id},'Cotação cancelada. Você pode abrir uma nova quando quiser.');
 if(b.id==='quoteClose'&&openQuote()&&confirm('Encerrar a cotação '+openQuote().id+'? Ela fica guardada em "Cotações anteriores" e não poderá mais ser editada.'))void quoteSave('quoteClose',{id:openQuote().id},'Cotação encerrada. Ela está em "Cotações anteriores".').then(()=>{quoteHist=null;});
 if(b.dataset.qdel&&openQuote()&&confirm('Apagar este item da cotação?'))void quoteSave('quoteLineDel',{id:openQuote().id,lid:Number(b.dataset.qdel)},'Item apagado.');
 if(b.dataset.qview)void (async()=>{try{const {res,out}=await api('/quote-get?id='+encodeURIComponent(b.dataset.qview));if(!res.ok)throw Error(out.error);quoteView=out.quote;render();}catch(err){tell(err.message,true);}})();
 if(b.id==='quoteViewClose'){quoteView=null;render();}
 if(b.id==='quoteMailClose'){quoteMail=null;render();}
 if(b.id==='quoteMailCopy'){const t=$('quoteMailText');navigator.clipboard?.writeText(t.value).then(()=>tell('Texto copiado. Cole no e-mail para '+quoteMail.to+'.'),()=>{t.select();tell('Selecione e copie o texto.',true);});}
 if(b.id==='printBuy'){const snap=state.csReleases?.[csDay];if(snap)printDoc(buyListDoc(snap));}
 if(b.id==='backupBtn')void downloadBackup();
 if(b.id==='copyLink'){const url=$('newLinkUrl').value;navigator.clipboard?.writeText(url).then(()=>tell('Link copiado. Agora cole na conversa com a pessoa.'),()=>{$('newLinkUrl').select();tell('Não consegui copiar automaticamente. O link está selecionado: copie manualmente.',true);})??($('newLinkUrl').select(),tell('O link está selecionado: copie manualmente.',true));}
 if(b.id==='closeLink'){newLink=null;render();}
 if(b.dataset.revoke&&confirm('Desativar o link de '+b.dataset.name+'? A pessoa perde o acesso na hora.'))void revokeLink(b.dataset.revoke);
 if(b.id==='logout'&&confirm('Sair deste aparelho? Para entrar de novo você vai precisar do seu link de acesso.')){saveToken('');showLogin('Você saiu. Para entrar de novo, abra o seu link de acesso.');}
 if(b.dataset.view||b.dataset.openCs){tell('');setView(b.dataset.view||b.dataset.openCs);$('nav').querySelector('[aria-current=true]').focus();}
 if(b.id==='refresh'&&!busy)void refresh();
 if(b.id==='audit')void audit();
 if(b.id==='cadRetry'&&csPreview)void cadStart(csPreview);
 if(b.id==='csDiscard'){csPreview=null;cadLookup=null;render();tell('Prévia descartada. Nenhum pedido foi criado.');}
 if(b.dataset.manage){selectedOrder=b.dataset.manage;render();$('manageSelect')?.focus();}
 if(b.id==='showHistory'){if(historyOpen){historyOpen=false;render();$('showHistory')?.focus();}else void loadHistory();}
 if(b.id==='firstHistory')void loadHistory();
 if(b.id==='moreHistory')void loadHistory(historyNext);
 if(b.id==='editAdd')$('editLines').insertAdjacentHTML('beforeend',orderLine({},true));
 if(b.hasAttribute('data-remove-line')&&$('editLines').children.length>1)b.closest('.orderline').remove();
 if(b.id==='addline')$('lines').insertAdjacentHTML('beforeend',orderLine());
 if(b.id==='remline'&&$('lines').children.length>1)$('lines').lastElementChild.remove();
 if(b.dataset.reserve)void perform('reserve',{id:b.dataset.reserve},'Mercadoria reservada. A ordem está em separação.');
 if(b.dataset.ship&&confirm('Confirmar expedição e baixar estas quantidades do saldo?'))void perform('ship',{id:b.dataset.ship},'Expedição registrada. O estoque foi atualizado.');
 });
 document.addEventListener('toggle',ev=>{if(ev.target.id==='quoteHist'&&ev.target.open&&quoteHist===null)void loadQuoteHist();},true);
 document.addEventListener('change',ev=>{
  if(ev.target.classList?.contains('picker-q'))return;
  const qf=ev.target.closest?.('#quotePanel tr[data-lid]');
  if(qf&&ev.target.dataset.q&&openQuote()){const line=quoteRowData(qf);if(line.choice!=null&&ev.target.dataset.q!=='choice'||line.choice==null||line.reason||quoteCalc(line,openQuote().categories.find(c=>c.name===line.cat)).minIdx.includes(line.choice)||ev.target.dataset.q==='reason'){void quoteSave('quoteLine',{id:openQuote().id,line});}else{const l=openQuote().lines.find(x=>x.lid===line.lid);l.choice=line.choice;render();document.querySelector('tr[data-lid="'+line.lid+'"] [data-q="reason"]')?.focus();tell('Informe o motivo de escolher esse fornecedor.',true);}return;}
  if(ev.target.id==='quoteTitle'&&openQuote()){void quoteSave('quoteUpdate',{id:openQuote().id,title:ev.target.value},'Nome salvo.');return;}
  if(filterChanged(ev.target))return;
  const selection=ev.target;
  if(selection.matches('form.check select[name=stockKeys]')){
   const row=selection.closest('[data-nf-line]'),input=row.querySelector('[data-pack-row] input[name=factors]');
   if(input){
    const factor=Number(row.dataset.factor),existing=state.products[selection.value]?.unitsPerPack;
    input.value=factor||(!row.dataset.evidence&&existing)||(state.products[selection.value]?.closedPack&&!existing?1:'')||'';row.querySelector('[name=unitKeys]').value='';row.querySelector('[data-fd-existing-confirm]').checked=false;row.querySelector('[data-existing-pack]').hidden=!(state.products[selection.value]?.qty>0&&!existing);
    row.querySelector('[data-pack-source]').textContent=row.dataset.evidence||(existing?'Cadastro já vinculado a '+quant(existing)+' unidades.':'Confira quantas unidades vêm na embalagem.');
   }
  }
  if(selection.matches('select[data-qty-name]')){
   const row=selection.closest('.editor-row,.orderline'),input=row.querySelector('[name="'+selection.dataset.qtyName+'"]'),unit=selection.selectedOptions[0]?.dataset.unit||selection.dataset.originalUnit||'';
   row.querySelector('[data-unit-label]').textContent='Quantidade'+(unit?' ('+unit+')':'');
   input.value='';input.placeholder=unit?'Informe em '+unit:'Informe a quantidade';
   const removed=row.querySelector('[name=remove]');if(removed)removed.checked=false;
  }
  if(ev.target.id==='manageSelect'){selectedOrder=ev.target.value;render();$('manageSelect')?.focus();}if(ev.target.matches('[data-cs-day]')&&ev.target.value){csDay=ev.target.value;render();tell('');}});
 document.addEventListener('input',ev=>{const field=ev.target;if(field.classList?.contains('picker-q')){pickerShow(field);return;}if(filterChanged(field))return;if(field.matches('#csSave input[name=client], #csSave input[name=registeredAddress]'))field.dataset.edited='yes';if(!field.matches('#csCount input[name=count]'))return;
  state.csDrafts??={};state.csDrafts[csDay]??={};state.csDrafts[csDay][field.dataset.key]=field.value;
  if(field.hasAttribute('aria-invalid'))csMarkCount(field,true);
  const fields=Array.from(field.form.querySelectorAll('input[name=count]'));
  const valid=fields.filter(x=>x.validity.valid).length;
  $('csCountProgress').textContent=valid+' de '+fields.length+' itens contados';
  if(valid===fields.length)$('csReleaseError').hidden=true;
  const td=field.closest('tr').querySelector('[data-short]');
  td.textContent=field.value===''||!field.validity.valid?'A conferir':quant(round(Math.max(0,Number(td.dataset.demand)-Math.max(0,Number(field.value)-Number(td.dataset.reserved)))));

 });
 document.addEventListener('focusin',ev=>{const q=ev.target;if(q.classList?.contains('picker-q')){pickerShow(q);q.select();}});
 document.addEventListener('focusout',ev=>{const q=ev.target;if(q.classList?.contains('picker-q'))setTimeout(()=>{if(document.activeElement!==q)pickerClose(q.closest('.picker'));},150);});
 document.addEventListener('mousedown',ev=>{const li=ev.target.closest?.('.picker-list li[data-k]');if(li){ev.preventDefault();pickerSet(li.closest('.picker'),li.dataset.k);}});
 document.addEventListener('keydown',ev=>{
  const q=ev.target;if(!q.classList?.contains('picker-q'))return;const box=q.closest('.picker'),ul=box.querySelector('.picker-list');
  if(ev.key==='Escape'){pickerClose(box);return;}
  if(ev.key==='ArrowDown'||ev.key==='ArrowUp'){ev.preventDefault();if(ul.hidden)pickerShow(q);const opts=[...ul.querySelectorAll('li[data-k]')];if(!opts.length)return;let i=opts.findIndex(o=>o.classList.contains('active'));opts[i]?.classList.remove('active');i=ev.key==='ArrowDown'?Math.min(opts.length-1,i+1):Math.max(0,i-1);opts[i].classList.add('active');opts[i].scrollIntoView({block:'nearest'});}
  if(ev.key==='Enter'){ev.preventDefault();const a=ul.hidden?null:ul.querySelector('li.active[data-k]');if(a)pickerSet(box,a.dataset.k);}
 });
 document.addEventListener('toggle',ev=>{if(ev.target.id==='buyNotes')buyNotesOpen=ev.target.open;},true);
 document.addEventListener('submit',async ev=>{
 ev.preventDefault();const f=ev.target, d=new FormData(f);
 const missingPick=[...f.querySelectorAll('.picker[data-required]')].find(p=>!p.querySelector('input[type=hidden]').value);
 if(missingPick){tell('Escolha o produto: digite parte do nome ou da marca e toque no item da lista.',true);missingPick.querySelector('.picker-q').focus();return;}
 if(f.id==='pickType'){const c=String(d.get('code')||'').trim();if(c)await pickScanned(c);return;}
 if(f.id==='pickQty'&&pickPending?.key&&d.get('conv')!=null){const o=state.orders.find(x=>x.id===pickId),lk=o?.lines[pickLine]?.key,fv=Number(String(d.get('conv')).replace(',','.')),a=state.products[pickPending.key],b=state.products[lk];
  if(lk&&fv>0&&confirm('Guardar a conversão?\n\n1 '+a.unit+' de '+a.name+'\n= '+quant(fv)+' '+b.unit+' de '+b.name))await perform('unitConv',{from:pickPending.key,to:lk,factor:fv},'Conversão guardada. Agora confira a quantidade.');return;}
 if(f.id==='pickQty'&&pickPending?.key){const q=Number(String(d.get('qty')).replace(',','.'));await perform('pickAdd',{id:pickId,line:pickLine,code:pickPending.code,qty:q},'Adicionado.',()=>{pickPending=null;});return;}
 if(f.id==='pickNoCode'){const q=Number(String(d.get('qty')).replace(',','.'));await perform('pickAdd',{id:pickId,line:pickLine,key:d.get('key'),qty:q},'Adicionado.',()=>{pickPending=null;});return;}
 if(f.id==='pickLink'&&pickPending?.code){const key=d.get('key'),fv=d.get('factor'),code=pickPending.code;const box=$('pickFactorBox');
  if(box&&!box.hidden&&!fv){tell('Informe quantas unidades vêm nesta embalagem (1 se é vendida fechada).',true);return;}
  if(await perform('barcodeLink',{code,key,...(box&&!box.hidden?{factor:Number(fv)}:{})},'Código vinculado.'))await pickScanned(code);return;}
 if(f.classList.contains('stock-in')){const key=f.dataset.key,p=state.products[key],q=Number(String(d.get('qty')).replace(',','.'));if(p&&q>0&&confirm('Dar entrada SEM NOTA de '+quant(q)+' '+p.unit+' em:\n'+p.name+'?\n\nUse só para mercadoria que já está no galpão. Fica registrado com o seu nome.'))await perform('csStockIn',{day:csDay,key,qty:q},'Entrada registrada. O saldo de '+p.name+' aumentou.',()=>{stockInOpen='';});return;}
 if(f.classList.contains('note-fix')){const n=state.notes.find(x=>x.id===f.dataset.id),l=n?.lines[Number(f.dataset.line)],to=state.products[d.get('key')];if(n&&l&&to&&confirm('Corrigir a NF '+n.number+'?\n\n'+l.name+'\n→ passa a ser: '+to.name+'\n\nO saldo dessa linha muda de cadastro.'))await perform('noteFix',{id:n.id,line:Number(f.dataset.line),key:d.get('key')},'Entrada corrigida. O saldo foi para '+to.name+'.',()=>{noteFixOpen='';});return;}
 if(f.id==='mergeForm'){mergeAsk(d.get('from'),d.get('into'));return;}
 if(f.id==='flagForm'){await perform('productFlag',{key:d.get('key'),noBarcode:true},'Produto marcado como sem código de barras.');return;}
 if(f.id==='csImport'){try{const file=$('csFile').files[0];if(!file||file.size>2e6)throw Error('Selecione um TXT de até 2 MB.');beginCSImport(csDecode(await file.arrayBuffer()),file.name);}catch(err){csPreview=null;render();tell(err.message,true);}}
 if(f.id==='csSave'&&csPreview){const client=d.get('client').trim(),registeredAddress=d.get('registeredAddress').trim(),auto=cadLookup?.record===csPreview?cadLookup.data:null;
 await perform('importCS',{raw:csRaw,ref:d.get('ref'),manualDoc:d.get('manualDoc'),client,registeredAddress,address:d.get('address'),review:!!d.get('review'),enriched:!!(auto&&auto.client===client&&auto.registeredAddress===registeredAddress)},'Pedido importado e ordem criada.',()=>{csPreview=null;csRaw='';cadLookup=null;});}
 if(f.id==='csCount')void csSubmitCount(f);
 if(f.id==='import'){try{const file=$('xml').files[0];if(!file||file.size>5e6)throw Error('Selecione um XML de até 5 MB.');const note=parseXML(await file.text());await perform('importNF',{note},'Pré-entrada registrada. Os itens aguardam a conferência do Almoxarifado.');}catch(err){tell(err.message,true);}}
 if(f.classList.contains('check'))await perform('confirmNote',{id:f.dataset.id,counts:d.getAll('counts').map(Number),stockKeys:d.getAll('stockKeys'),factors:d.getAll('factors').map(Number),unitKeys:d.getAll('unitKeys'),existingPacks:[...f.querySelectorAll('[data-nf-line]')].map(row=>!!row.querySelector('[data-fd-existing-confirm]')?.checked)},'Conferência registrada. O estoque compartilhado foi atualizado.');
 if(f.id==='order')await perform('createOrder',{destination:d.get('destination'),lines:d.getAll('products').map((key,i)=>({key,qty:Number(d.getAll('qty')[i])}))},'Ordem cadastrada.');
 if(f.id==='cancelOrder'&&confirm('Cancelar o pedido '+f.dataset.id+' e liberar qualquer reserva?'))await perform('cancelOrder',{id:f.dataset.id,reason:d.get('reason')},'Pedido cancelado. O saldo físico não mudou.',()=>{selectedOrder='';});
 if(f.id==='catalogueProduct')await perform('createProduct',{name:d.get('name'),unit:d.get('unit'),code:d.get('code')},'Produto cadastrado com saldo zero. Agora selecione-o na linha do pedido.');
 if(f.id==='editOrder'){
  const payload={id:f.dataset.id,reason:d.get('reason')};
  if(f.dataset.cs==='yes'){
   const removed=new Set(d.getAll('remove')),remember=new Set(d.getAll('remember')),quantities=d.getAll('lineQty');
   const plan=d.getAll('link').map((key,i)=>({key,qty:Number(quantities[i]),removed:removed.has(String(i)),remember:remember.has(String(i))}));
   const missing=plan.findIndex(l=>!l.removed&&!(l.qty>0));
   if(missing!==-1){tell('Informe a quantidade da linha '+(missing+1)+' na unidade selecionada.',true);f.querySelectorAll('[name=lineQty]')[missing].focus();return;}
   Object.assign(payload,{client:d.get('client'),address:d.get('address'),registeredAddress:d.get('registeredAddress'),plan});
  }else Object.assign(payload,{destination:d.get('destination'),lines:d.getAll('products').map((key,i)=>({key,qty:Number(d.getAll('qty')[i])}))});
  await perform('editOrder',payload,'Pedido atualizado. Confira a nova situação da reserva.');
 }
 if(f.classList.contains('partialShip')){const {o,qtys,lines}=partialLines(f.dataset.id);if(!lines.length){tell('Informe ao menos um item para entregar agora.',true);return;}if(qtys.some(v=>!Number.isFinite(v)||v<0)){tell('Confira as quantidades.',true);return;}
  if(confirm('Confirmar a entrega parcial de '+o.id+' e baixar estas quantidades do saldo?'))await perform('shipPartial',{id:o.id,qtys},'Entrega parcial registrada. O restante continua no pedido.');}
 if(f.id==='quoteOpen')await perform('quoteOpen',{title:d.get('title'),carry:!!d.get('carry')},'Cotação iniciada.',()=>{quoteHist=null;quoteView=null;quoteMail=null;});
 if(f.id==='quoteCats'&&openQuote()){const q=openQuote(),cats=q.categories.map((c,i)=>({name:(d.get('c'+i)||'').trim()||c.name,suppliers:c.name===quoteCat?Array.from({length:10},(_,j)=>(d.get('s'+j)||'').trim()):c.suppliers}));const nw=(d.get('cnew')||'').trim();if(nw)cats.push({name:nw,suppliers:[]});const idx=q.categories.findIndex(c=>c.name===quoteCat);
  if(await quoteSave('quoteUpdate',{id:q.id,categories:cats},'Fornecedores e categorias salvos.'))quoteCat=(cats[idx]?.name||quoteCat).toUpperCase(),render();}
 if(f.id==='quoteAdd'&&openQuote()){const qty=d.get('qty')===''?null:Number(String(d.get('qty')).replace(',','.'));await quoteSave('quoteLine',{id:openQuote().id,line:{cat:quoteCat,key:'',name:quoteKeyParse(d.get('qkey')).name,unit:(d.get('qunit')||'').trim().toUpperCase(),qty,prices:[],sale:null,brand:''}},'Item adicionado. Preencha os preços dos fornecedores.');}
 if(f.id==='linkForm')await createLink(d.get('name'),d.get('role'));
 if(f.id==='loginForm'){const t=tokenFrom(d.get('code'));if(!t){$('loginMsg').hidden=false;$('loginMsg').textContent='Não reconheci o código. Cole o link completo que você recebeu.';return;}saveToken(t);void refresh();}
 if(f.id==='stockAdjust'&&confirm('Registrar esta contagem como saldo físico total?'))await perform('adjust',{key:d.get('key'),qty:Number(d.get('qty')),reason:d.get('reason')},'Ajuste de saldo registrado.');

 });
 boot();
}
