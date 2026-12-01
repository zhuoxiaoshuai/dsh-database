/** Pure target rules shared by browser and Host; native validation remains at each boundary. */
export function kafkaTarget(input) {
 const brokers=Array.isArray(input.brokers)?input.brokers:String(input.brokers||'').split(/[\s,]+/).filter(Boolean)
 const normalized=[...new Set(brokers.map(value=>{const text=String(value).trim().toLowerCase();const split=text.lastIndexOf(':');return split<0?text:text.slice(0,split)+':'+Number(text.slice(split+1))}))].sort()
 const mechanism=input.saslMechanism??'none'
 return ['kafka',...normalized,String(input.tls===true),mechanism,mechanism==='none'?'':String(input.username||'').trim()]
}
export function authenticationRequired(input) {
 if(input.dialect==='kafka'){const required=(input.saslMechanism??'none')!=='none';return {username:required,password:required}}
 const required=['mysql','oracle','oceanbase-oracle'].includes(input.dialect)
 return {username:required,password:required}
}
