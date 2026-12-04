const CNPJ_SOURCE='BrasilAPI';
function cnpjDigits(value){
 const str=String(value??'').trim();if(!/^[\d.\/-]+$/.test(str))return '';
 const d=str.replace(/\D/g,'');
 if(!/^\d{14}$/.test(d)||/^(\d)\1+$/.test(d))return '';
 const dv=(size)=>{let sum=0,weight=2;for(let i=size-1;i>=0;i--){sum+=Number(d[i])*weight;weight=weight===9?2:weight+1;}const mod=sum%11;return mod<2?0:11-mod;};
 return dv(12)===Number(d[12])&&dv(13)===Number(d[13])?d:'';
}
const cnpjText=(value,len=240)=>typeof value==='string'?value.trim().slice(0,len):typeof value==='number'?String(value).slice(0,len):'';
function cnpjFields(data,expected){
 if(!data||cnpjDigits(data.cnpj)!==expected)throw Error('A resposta não confirmou o mesmo CNPJ.');
 const client=cnpjText(data.razao_social,150);if(!client)throw Error('A consulta não trouxe a razão social.');
 const road=cnpjText(data.logradouro), type=cnpjText(data.descricao_tipo_de_logradouro,50);
 const street=road&&(type&&!road.toLocaleUpperCase('pt-BR').startsWith(type.toLocaleUpperCase('pt-BR')+' ')?type+' '+road:road);
 const base=[street,cnpjText(data.numero,25)].filter(Boolean).join(', ');
 const city=[cnpjText(data.municipio,90),cnpjText(data.uf,2)].filter(Boolean).join('/');
 const cep=cnpjText(data.cep,10).replace(/\D/g,'');
 const registeredAddress=[base,cnpjText(data.complemento,100),cnpjText(data.bairro,90),city,/^\d{8}$/.test(cep)?'CEP '+cep.slice(0,5)+'-'+cep.slice(5):''].filter(Boolean).join(' · ').slice(0,320);
 return {client,registeredAddress,source:CNPJ_SOURCE,checkedAt:new Date().toISOString()};
}
const cnpjMemory=new Map();
async function cnpjFetch(doc,request=fetch){
 const cnpj=cnpjDigits(doc);if(!cnpj)return null;
 const previous=cnpjMemory.get(cnpj);if(previous&&Date.now()-previous.at<15*60e3)return previous.task;
 const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),7000);
 const task=(async()=>{
  try{
   const res=await request('https://brasilapi.com.br/api/cnpj/v1/'+cnpj,{
    method:'GET',mode:'cors',credentials:'omit',redirect:'error',
    referrerPolicy:'no-referrer',signal:controller.signal,headers:{Accept:'application/json'}
   });
   if(res.status===404)throw Error('CNPJ não encontrado na BrasilAPI.');
   if(res.status===429)throw Error('A BrasilAPI limitou as consultas. Tente mais tarde.');
   if(!res.ok)throw Error('A BrasilAPI está indisponível. Você pode preencher o cadastro manualmente.');
   return cnpjFields(await res.json(),cnpj);
  }catch(err){
   if(err.name==='AbortError')throw Error('A consulta demorou demais. Você pode preencher o cadastro manualmente.');
   if(err instanceof TypeError||err instanceof SyntaxError)throw Error('Não foi possível consultar a BrasilAPI. Você pode preencher manualmente.');
   throw err;
  }finally{clearTimeout(timeout);}
 })();
 cnpjMemory.set(cnpj,{task,at:Date.now()});
 if(cnpjMemory.size>100)cnpjMemory.delete(cnpjMemory.keys().next().value);
 try{return await task;}catch(err){if(cnpjMemory.get(cnpj)?.task===task)cnpjMemory.delete(cnpj);throw err;}
}
