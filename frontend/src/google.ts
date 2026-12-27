import {z} from 'zod';
import {M04Connection} from '@imbalance/contracts';
import type {Api} from './api';

export async function connectGoogle(api:Api,path:string,revision:number,key:string,signal:AbortSignal){
 const popup=window.open('about:blank','_blank','popup,width=500,height=680');
 if(!popup)throw Error('Google authorization window unavailable');
 popup.opener=null;
 const bounded=AbortSignal.any([signal,AbortSignal.timeout(295000)]);
 let channel:BroadcastChannel|undefined;
 try{
  const begin=await api(path+'/begin',z.strictObject({authorizationUrl:z.string().max(8192)}),{method:'POST',body:{revision},key,signal:bounded});
  const target=new URL(begin.authorizationUrl),state=target.searchParams.get('state');
  const redirect=location.origin+'/google-callback.html';
  if(target.origin!=='https://accounts.google.com'||target.pathname!=='/o/oauth2/v2/auth'||target.username||target.password||
   !state||!/^[-_a-zA-Z0-9]{43}$/.test(state)||target.searchParams.get('redirect_uri')!==redirect||
   target.searchParams.get('code_challenge_method')!=='S256'||target.searchParams.get('response_type')!=='code')throw Error('Unexpected authorization route');
  bounded.throwIfAborted();
  const receiver=new BroadcastChannel('imbalance.google.'+state);channel=receiver;
  const callback=await new Promise<unknown>((resolve,reject)=>{
   receiver.onmessage=event=>{if(event.origin===location.origin)resolve(event.data);};
   bounded.addEventListener('abort',()=>reject(Error('Authorization expired')),{once:true});
   popup.location.replace(target.href);
  });
  const body=z.strictObject({returnedState:z.literal(state),returnedRedirectUri:z.literal(redirect),code:z.string().min(16).max(8192)}).parse(callback);
  return await api(path+'/finish',M04Connection,{method:'POST',body:{revision,...body},key:crypto.randomUUID(),signal:bounded});
 }finally{channel?.close();popup.close();}
}
