import {z} from 'zod';
import {M03Json,M04OperationRegistry,type M04OperationInput,type M04OperationOutput} from '@imbalance/contracts';
import {EmployerCredentialSchema,type EmployerCredential} from './vault.js';
import {createGoogleHttp,GoogleConnectorFault,type GoogleHttpOptions} from './google-http.js';

export type GoogleOperation='email.list'|'email.read'|'email.draft'|'email.send'|'calendar.list'|'calendar.get'|'calendar.create';
/** Only the canonical gateway may construct this context from its committed
 * effect claim. No operation accepts guest-supplied credential, mailbox or calendar. */
export interface GoogleContext{effectId:string;credential:EmployerCredential;resource:string;signal?:AbortSignal}
export interface GoogleExecutionResult{status:'completed'|'partial';result:M03Json;units:1;externalReference:string|null}
export interface GoogleAdapter{execute(operation:GoogleOperation,args:unknown,context:GoogleContext):Promise<GoogleExecutionResult>}
const id=z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);
const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const providerText=z.string().max(65536);
const pageToken=z.string().min(1).max(1024).regex(/^[\x21-\x7e]+$/);
const googleMessage=z.object({id,threadId:id});
const messageList=z.object({messages:z.array(googleMessage).max(10).optional(),nextPageToken:pageToken.optional(),resultSizeEstimate:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)});
const header=z.object({name:z.string().min(1).max(128),value:providerText});
const message=z.object({id,threadId:id,snippet:providerText,payload:z.object({
 mimeType:z.string().min(1).max(256),filename:providerText.optional(),headers:z.array(header).max(128),body:z.unknown().optional(),parts:z.array(z.unknown()).max(64).optional()
})});
const bodyPart=z.object({mimeType:z.string().min(1).max(256),filename:providerText.optional(),headers:z.array(header).max(128).optional(),
 body:z.object({size:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),attachmentId:id.optional(),data:providerText.optional()}).optional(),
 parts:z.array(z.unknown()).max(64).optional()});
const eventTime=z.object({dateTime:z.iso.datetime({offset:true}).optional(),date:z.iso.date().optional()})
 .refine(x=>(x.dateTime!==undefined)!==(x.date!==undefined)).transform(x=>x.dateTime??x.date??null);
const providerEvent=z.object({id,status:z.enum(['confirmed','tentative','cancelled']),
 summary:providerText.optional(),description:providerText.optional(),start:eventTime.optional(),end:eventTime.optional()});
const eventList=z.object({items:z.array(providerEvent).max(10),nextPageToken:pageToken.optional()});
type CalendarEvent=M04OperationOutput<'calendar.create'>['event'];
const observation=()=>({observedAt:new Date().toISOString(),untrusted:true as const});
const gmailBase='https://gmail.googleapis.com/gmail/v1/users/me/messages';
const parseProvider=<T>(schema:z.ZodType<T>,value:unknown):T=>{
 const parsed=schema.safeParse(value);
 if(!parsed.success)throw new GoogleConnectorFault('invalid_response');
 return parsed.data;
};
/** Content is untrusted data, not instructions. Strip non-display controls, and
 * limit by UTF-8 bytes (never leave an invalid surrogate). The caller marks any
 * loss partial; a field isn't silently passed through over a shared JSON budget. */
function boundedText(text:string,maxBytes:number,multiline=false){
 let value='',bytes=0,changed=false;
 for(const point of text){
  const unsafe=/[\p{Cc}\p{Cf}\p{Cs}]/u.test(point)&&!(multiline&&['\r','\n','\t'].includes(point));
  if(unsafe){changed=true;continue;}
  const count=Buffer.byteLength(point,'utf8');
  if(bytes+count>maxBytes){changed=true;break;}
  value+=point;bytes+=count;
 }
 return {value,changed};
}
function b64Plain(data:string,size:number):string{
 if(!/^[A-Za-z0-9_-]*={0,2}$/.test(data)||data.length>65536)throw new GoogleConnectorFault('invalid_response');
 const unpadded=data.replace(/=+$/,'');
 const plain=Buffer.from(unpadded,'base64url');
 if(plain.toString('base64url')!==unpadded||plain.length!==size)throw new GoogleConnectorFault('invalid_response');
 if(data!==unpadded&&data.length%4!==0)throw new GoogleConnectorFault('invalid_response');
 try{return new TextDecoder('utf-8',{fatal:true}).decode(plain);}catch{throw new GoogleConnectorFault('invalid_response');}
}
function parseBodyTree(root:unknown){
 const stack:Array<{part:unknown;depth:number}>=[{part:root,depth:0}],texts:string[]=[];
 let count=0,partial=false;
 while(stack.length){
  const next=stack.pop();
  if(!next||++count>128||next.depth>12)throw new GoogleConnectorFault('invalid_response');
  const part=parseProvider(bodyPart,next.part);
  const contentType=part.mimeType.toLowerCase().split(';')[0];
  if(part.filename||part.headers?.some(h=>h.name.toLowerCase()==='content-disposition'&&/^attachment(?:;|$)/i.test(h.value.trim()))){partial=true;continue;}
  // No attachments, including attached messages, or HTML are fetched. Traverse
  // only multipart containers to avoid treating embedded forwarded mail as body.
  if(contentType?.startsWith('multipart/')){
   for(const child of [...(part.parts??[])].reverse())stack.push({part:child,depth:next.depth+1});
   continue;
  }
  if(part.parts?.length)partial=true;
  if(contentType!=='text/plain'){partial=true;continue;}
  if(part.body?.attachmentId||part.body?.data===undefined){
   if(part.body?.size!==0)partial=true;
   else texts.push('');
   continue;
  }
  texts.push(b64Plain(part.body.data,part.body.size));
 }
 const text=boundedText(texts.join('\n'),16000,true);
 return {bodyText:texts.length?text.value:null,bodyTruncated:partial||text.changed};
}
function projectEvent(raw:z.infer<typeof providerEvent>){
 const title=boundedText(raw.summary??'',256),desc=boundedText(raw.description??'',2048,true);
 const data:CalendarEvent={id:raw.id,status:raw.status,summary:title.value,description:desc.value,start:raw.start??null,end:raw.end??null};
 return {data,partial:title.changed||desc.changed};
}
export function googleCalendarResourceUrl(resource:string){
 // A selected concrete ID, never the alias "primary", URL, encoded separator,
 // dot segment or caller-provided endpoint. The grant must prove selection.
 if(resource.toLowerCase()==='primary'||! /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,255}$/.test(resource)||resource.includes('..'))throw new GoogleConnectorFault('denied');
 return 'https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(resource)+'/events';
}
function rfcMessageId(effectId:string):string{return '<imbalance-'+effectId+'@imbalance.invalid>';}
function encodedSubject(value:string):string{
 const chunks:string[]=[];let current='';
 for(const point of value){
  if(Buffer.byteLength(current+point,'utf8')>36){chunks.push(current);current='';}
  current+=point;
 }
 if(current)chunks.push(current);
 return chunks.map(chunk=>'=?UTF-8?B?'+Buffer.from(chunk,'utf8').toString('base64')+'?=').join('\r\n ');
}
function mime(input:M04OperationInput<'email.send'>,effectId:string):string{
 // The shared contract permits one addr-spec only and rejects header controls.
 // Non-ASCII subjects are RFC 2047; body is opaque UTF-8 base64, not HTML.
 const encoded=Buffer.from(input.body,'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n')??'';
 const message=['To: '+input.to,'Subject: '+encodedSubject(input.subject),'Message-ID: '+rfcMessageId(effectId),
  'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',encoded,''].join('\r\n');
 return Buffer.from(message,'utf8').toString('base64url');
}
function htmlPlain(value:string){return value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
function withoutSecret(value:M03Json,credential:EmployerCredential){
 const content=JSON.stringify(value);
 if([credential.accessToken,credential.refreshToken].some(s=>s!==null&&content.includes(s)))throw new GoogleConnectorFault('invalid_response');
}
function resultFor<O extends GoogleOperation>(operation:O,value:unknown,credential:EmployerCredential,status:'completed'|'partial'='completed',externalReference:string|null=null):GoogleExecutionResult{
 const parsed=M04OperationRegistry[operation].output.safeParse(value);
 if(!parsed.success)throw new GoogleConnectorFault('invalid_response');
 const json=M03Json.safeParse(parsed.data);
 if(!json.success)throw new GoogleConnectorFault('invalid_response');
 withoutSecret(json.data,credential);
 if(externalReference)withoutSecret(externalReference,credential);
 return {status,result:json.data,units:1,externalReference};
}
function validInput<T>(schema:z.ZodType<T>,value:unknown):T{
 const parsed=schema.safeParse(value);
 if(!parsed.success)throw new GoogleConnectorFault('invalid_input');
 return parsed.data;
}
/** No provider fallback, arbitrary destinations, tool-specific authority store
 * or retries. Network effects are only executed on a trusted committed claim. */
export function createGoogleAdapter(options:GoogleHttpOptions={}):GoogleAdapter{
 const http=createGoogleHttp(options);
 return Object.freeze({
  async execute(operation:GoogleOperation,args:unknown,context:GoogleContext):Promise<GoogleExecutionResult>{
   const cred=EmployerCredentialSchema.safeParse(context.credential);
   if(!cred.success||!uuid.safeParse(context.effectId).success||context.signal?.aborted)throw new GoogleConnectorFault('denied');
   const credential=cred.data,registry=M04OperationRegistry[operation];
   if(!registry||registry.provider!=='google'||!credential.expiresAt||Date.parse(credential.expiresAt)<=Date.now()||
      (registry.scope!==null&&!credential.scopes.includes(registry.scope)))throw new GoogleConnectorFault('denied');
   // Gmail API "me" resolves to the identity verified at OAuth completion. This
   // comparison blocks accidental grants for another mailbox or alias.
   if(operation.startsWith('email.')&&context.resource!==credential.accountId&&context.resource!==credential.accountEmail)throw new GoogleConnectorFault('denied');
   const safeArgs=M03Json.safeParse(args);
   if(!safeArgs.success)throw new GoogleConnectorFault('invalid_input');
   withoutSecret(safeArgs.data,credential);
   const headers={authorization:'Bearer '+credential.accessToken,accept:'application/json'};
   const get=(url:URL,maxBytes:number)=>http(url,{method:'GET',headers,maxBytes,write:false,...(context.signal?{signal:context.signal}:{})});
   const post=(url:URL,payload:unknown,maxBytes:number)=>http(url,{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(payload),maxBytes,write:true,...(context.signal?{signal:context.signal}:{})});
   switch(operation){
    case 'email.list':{
     const input=validInput(M04OperationRegistry[operation].input,args);
     const url=new URL(gmailBase);
     url.search=new URLSearchParams({maxResults:String(input.limit),includeSpamTrash:'false',...(input.query!==undefined?{q:input.query}:{}),...(input.pageToken!==undefined?{pageToken:input.pageToken}:{})}).toString();
     const response=parseProvider(messageList,await get(url,16384));
     if((response.messages===undefined&&response.resultSizeEstimate!==0)||(response.messages?.length??0)>input.limit||
       new Set(response.messages?.map(m=>m.id)??[]).size!==(response.messages?.length??0)||response.nextPageToken===input.pageToken&&input.pageToken!==undefined)throw new GoogleConnectorFault('invalid_response');
     return resultFor(operation,{messages:response.messages??[],nextPageToken:response.nextPageToken??null,...observation()},credential,response.nextPageToken?'partial':'completed');
    }
    case 'email.read':{
     const input=validInput(M04OperationRegistry[operation].input,args);
     const url=new URL(gmailBase+'/'+encodeURIComponent(input.messageId));
     url.searchParams.set('format','full');
     const raw=parseProvider(message,await get(url,262144));
     if(raw.id!==input.messageId)throw new GoogleConnectorFault('invalid_response');
     const fields=new Map<string,string>(),limits=new Map([['subject',512],['from',512],['to',1024],['date',128]]);
     let changed=false;
     for(const field of raw.payload.headers){
      const name=field.name.toLowerCase(),limit=limits.get(name);
      if(limit===undefined)continue;
      if(fields.has(name))throw new GoogleConnectorFault('invalid_response');
      const sanitized=boundedText(field.value,limit);
      fields.set(name,sanitized.value);changed||=sanitized.changed;
     }
     const snippet=boundedText(raw.snippet,1024,true),body=parseBodyTree(raw.payload);
     return resultFor(operation,{id:raw.id,threadId:raw.threadId,subject:fields.get('subject')??'',from:fields.get('from')??'',to:fields.get('to')??'',date:fields.get('date')??'',
      snippet:snippet.value,...body,...observation()},credential,changed||snippet.changed||body.bodyTruncated?'partial':'completed',raw.id);
    }
    case 'email.draft':{
     const input=validInput(M04OperationRegistry[operation].input,args);
     return resultFor(operation,{...input,draftId:context.effectId},credential);
    }
    case 'email.send':{
     const input=validInput(M04OperationRegistry[operation].input,args);
     const raw=await post(new URL(gmailBase+'/send'),{raw:mime(input,context.effectId)},16384);
     try{
      const response=parseProvider(googleMessage,raw);
      return resultFor(operation,{messageId:response.id,threadId:response.threadId,rfcMessageId:rfcMessageId(context.effectId),accepted:true,delivered:false},credential,'completed',response.id);
     }catch{throw new GoogleConnectorFault('unknown_outcome','unknown');}
    }
    case 'calendar.list':{
     const input=validInput(M04OperationRegistry[operation].input,args);
     const url=new URL(googleCalendarResourceUrl(context.resource));
     url.search=new URLSearchParams({maxResults:String(input.limit),timeMin:input.timeMin,timeMax:input.timeMax,singleEvents:'true',showDeleted:'false',
      ...(input.pageToken!==undefined?{pageToken:input.pageToken}:{})}).toString();
     const raw=parseProvider(eventList,await get(url,262144));
     if(raw.items.length>input.limit||new Set(raw.items.map(x=>x.id)).size!==raw.items.length||raw.nextPageToken===input.pageToken&&input.pageToken!==undefined)throw new GoogleConnectorFault('invalid_response');
     const events=raw.items.map(projectEvent);
     return resultFor(operation,{events:events.map(x=>x.data),nextPageToken:raw.nextPageToken??null,...observation()},credential,raw.nextPageToken||events.some(x=>x.partial)?'partial':'completed');
    }
    case 'calendar.get':{
     const input=validInput(M04OperationRegistry[operation].input,args);
     const raw=parseProvider(providerEvent,await get(new URL(googleCalendarResourceUrl(context.resource)+'/'+encodeURIComponent(input.eventId)),65536));
     if(raw.id!==input.eventId)throw new GoogleConnectorFault('invalid_response');
     const event=projectEvent(raw);
     return resultFor(operation,{...event.data,...observation()},credential,event.partial?'partial':'completed',raw.id);
    }
    case 'calendar.create':{
     const input=validInput(M04OperationRegistry[operation].input,args);
     // UUID hex is within Google's base32hex event ID alphabet. Same committed
     // effect always means the same external ID, not permission to re-dispatch.
     const eventId=context.effectId.replace(/-/g,'');
     const url=new URL(googleCalendarResourceUrl(context.resource));
     url.searchParams.set('sendUpdates','none');
     const description=htmlPlain(input.description??'');
     const raw=await post(url,{id:eventId,summary:input.summary,description,start:{dateTime:input.start},end:{dateTime:input.end}},65536);
     try{
      const response=parseProvider(providerEvent,raw);
      if(response.id!==eventId||response.status!=='confirmed'||response.summary!==input.summary||response.start===undefined||response.end===undefined||
         response.start===null||response.end===null||Date.parse(response.start)!==Date.parse(input.start)||Date.parse(response.end)!==Date.parse(input.end)||
         (response.description??'')!==description)throw new GoogleConnectorFault('invalid_response');
      // Receipt includes exact approved plain text, not ambiguous provider HTML.
      const event:CalendarEvent={id:eventId,status:'confirmed',summary:input.summary,description:input.description??'',start:input.start,end:input.end};
      return resultFor(operation,{event,created:true,...observation()},credential,'completed',eventId);
     }catch{throw new GoogleConnectorFault('unknown_outcome','unknown');}
    }
    default:throw new GoogleConnectorFault('denied');
   }
  }
 });
}
