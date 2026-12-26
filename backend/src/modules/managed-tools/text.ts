/** Bounded external content projection. Never HTML-render, evaluate or execute this
 * text. Known credential patterns are removed; not a proof that arbitrary text
 * contains no confidential material. */
export function redactExternalText(input:string,credential:string|null=null):{text:string;redacted:boolean}{
 let text=input.replace(/[\p{Cs}\p{Cf}\p{Cc}]/gu,char=>['\t','\n','\r'].includes(char)?char:'');
 if(credential)text=text.split(credential).join('[REDACTED]');
 text=text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,'[REDACTED PRIVATE KEY]')
  .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|ya29\.[A-Za-z0-9_.-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}|sk-[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|tvly-[A-Za-z0-9_-]{8,})\b/g,'[REDACTED]')
  .replace(/\b[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,'[REDACTED]')
  .replace(/\b(?:authorization\s*[:=]\s*(?:bearer|basic)\s+)[^\s"'<>;,]+/gi,'Authorization: [REDACTED]')
  .replace(/\b(?:api[_ -]?key|password|passwd|client[_ -]?secret|access[_ -]?token|refresh[_ -]?token|authorization|credentials?|secret|token)\s*["']?\s*[:=]\s*["']?[^\s"'<>;,]+/gi,'[REDACTED]');
 return {text,redacted:text!==input};
}
export function boundedText(text:string,bytes:number):{text:string;truncated:boolean}{
 let length=0,result='';
 for(const char of text){length+=Buffer.byteLength(char);if(length>bytes)return {text:result,truncated:true};result+=char;}
 return {text:result,truncated:false};
}
const entities:Readonly<Record<string,string>>=Object.freeze({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '});
function entitiesToText(input:string):string{
 return input.replace(/&(?:#(?:x[0-9a-fA-F]{1,6}|[0-9]{1,7})|amp|lt|gt|quot|apos|nbsp);/g,m=>{
  const name=m.slice(1,-1);
  if(!name.startsWith('#'))return entities[name]??m;
  const isHex=name[1]==='x';
  const code=Number.parseInt(name.slice(isHex?2:1),isHex?16:10);
  if(!Number.isInteger(code)||code<=0||code>0x10ffff||(code>=0xd800&&code<=0xdfff))return '\ufffd';
  return String.fromCodePoint(code);
 });
}
const ignored=new Set(['script','style','head','template','noscript','iframe','object','svg','canvas']);
/** Conservative plain-text projection, not a browser, accessibility tree, or
 * proof of visible DOM. It never fetches links, CSS, scripts or subresources. */
export function extractHtmlText(html:string):string{
 let i=0,result='';
 const lower=html.toLowerCase();
 while(i<html.length){
  if(html[i]!=='<'){
   const end=html.indexOf('<',i),stop=end<0?html.length:end;
   result+=' '+html.slice(i,stop);i=stop;continue;
  }
  if(html.startsWith('<!--',i)){
   const end=html.indexOf('-->',i+4);if(end<0)break;i=end+3;continue;
  }
  const tag=/^<\/?([a-z][a-z0-9-]*)/i.exec(html.slice(i,i+128));
  let end=i+1,quote='';
  for(;end<html.length;end++){
   const char=html[end];
   if(quote){if(char===quote)quote='';continue;}
   if(char==='"'||char==="'"){quote=char;continue;}
   if(char==='>')break;
  }
  if(end>=html.length)break;
  i=end+1;
  const name=tag?.[1]?.toLowerCase();
  if(name&&ignored.has(name)&&!tag?.[0].startsWith('</')){
   // Suppress raw script/style or inactive container text up to its closing
   // marker. If none exists, discard the remainder rather than infer content.
   // Container nesting can make this omit content; no DOM visibility claim.
   const close='</'+name;
   let at=lower.indexOf(close,i);
   while(at!==-1&&!/[\s>/]/.test(lower[at+close.length]??''))at=lower.indexOf(close,at+close.length);
   if(at<0)break;
   const finish=html.indexOf('>',at+close.length);if(finish<0)break;
   i=finish+1;
  }
 }
 return entitiesToText(result).replace(/\s+/g,' ').trim();
}
