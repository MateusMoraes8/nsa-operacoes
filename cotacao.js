// NSA Operações · cotação de compras (mesmas contas da planilha "PLANILHA COTACAO P COMPRAS").
// Usado na tela e no servidor.
const QUOTE_MAX_SUPPLIERS=10;
const QUOTE_DEFAULT_CATS=['ALIMENTOS','CARNES','LIMPEZA','COPOS E PLASTICOS'];
const MARGIN_GOAL=0.20;
// Preço válido = número maior que zero. Vazio ou 0 ("não tem") não participam.
const quotePrice=v=>typeof v==='number'&&Number.isFinite(v)&&v>0?v:null;
// Uma linha da cotação:
//  vencedor = menor preço entre os fornecedores (como MIN da planilha, mas ignorando 0);
//  se a Gestão/Compras escolheu outro fornecedor (choice), vale o escolhido;
//  V.T. Compra = preço × quantidade; V.T. Venda = venda × quantidade;
//  Margem = (venda − compra) ÷ venda   (fórmula da planilha, sem nenhuma mudança).
function quoteCalc(line,cat){
 const sup=(cat?.suppliers||[]);
 const prices=sup.map((_,i)=>quotePrice(line.prices?.[i]));
 const valid=prices.map((p,i)=>[p,i]).filter(([p])=>p!=null);
 const min=valid.length?Math.min(...valid.map(([p])=>p)):null;
 const minIdx=valid.filter(([p])=>p===min).map(([,i])=>i);
 const chosen=Number.isInteger(line.choice)&&prices[line.choice]!=null?line.choice:null;
 const idx=chosen??(minIdx.length?minIdx[0]:null);
 const buy=idx==null?null:prices[idx];
 const qty=typeof line.qty==='number'&&line.qty>0?line.qty:null;
 const sale=quotePrice(line.sale);
 const vtBuy=buy!=null&&qty!=null?buy*qty:null;
 const vtSale=sale!=null&&qty!=null?sale*qty:null;
 const margin=buy!=null&&sale!=null?(sale-buy)/sale:null;
 return {prices,min,minIdx,tie:minIdx.length>1&&chosen==null,idx,buy,overridden:chosen!=null&&!minIdx.includes(chosen),supplier:idx==null?'':(sup[idx]||''),
  qty,sale,vtBuy,vtSale,margin,status:margin==null?'':margin<0?'prejuizo':margin<MARGIN_GOAL?'abaixo':'ok'};
}
function quoteTotals(q,catName=null){
 let buy=0,sale=0,both=0,items=0,priced=0,below=0,loss=0;const bySupplier={};
 for(const l of q.lines||[]){
  if(catName&&l.cat!==catName)continue;
  const c=quoteCalc(l,q.categories.find(x=>x.name===l.cat));items++;
  if(c.buy!=null)priced++;
  if(c.vtBuy!=null){buy+=c.vtBuy;const k=(l.cat+' · '+c.supplier);bySupplier[k]=(bySupplier[k]||0)+c.vtBuy;}
  if(c.vtBuy!=null&&c.vtSale!=null){sale+=c.vtSale;both+=c.vtBuy;}
  if(c.status==='abaixo')below++;if(c.status==='prejuizo')loss++;
 }
 // Margem total = (Σ V.T. Venda − Σ V.T. Compra) ÷ Σ V.T. Venda, só nas linhas com compra e venda.
 return {items,priced,buy,sale,margin:sale>0?(sale-both)/sale:null,below,loss,bySupplier};
}
// Itens que vão para a licitação: só os que têm vencedor (pelo menos um preço maior que zero).
function quoteForBid(q){
 const out=[];
 for(const l of q.lines||[]){
  const cat=q.categories.find(x=>x.name===l.cat),c=quoteCalc(l,cat);
  if(c.buy==null)continue;
  out.push({categoria:l.cat,codigo:l.code||'',item:l.name,unidade:l.unit||'',quantidade:c.qty,fornecedor:c.supplier,preco:c.buy,marca:l.brand||''});
 }
 return out;
}
