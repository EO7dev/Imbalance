import { UserManager, WebStorageStateStore, InMemoryWebStorage } from 'oidc-client-ts';
const authority=import.meta.env.VITE_OIDC_AUTHORITY as string|undefined;
const clientId=import.meta.env.VITE_OIDC_CLIENT_ID as string|undefined;
const audience=import.meta.env.VITE_OIDC_AUDIENCE as string|undefined;
const resource=import.meta.env.VITE_OIDC_RESOURCE as string|undefined;
export function authManager():UserManager|null{
 if(!authority||!clientId||authority.endsWith('.invalid/'))return null;
 let url:URL;try{url=new URL(authority)}catch{return null}if(url.protocol!=='https:'||url.username||url.password)return null;
 return new UserManager({authority,client_id:clientId,redirect_uri:`${location.origin}/auth/callback`,response_type:'code',scope:'openid profile',automaticSilentRenew:false,monitorSession:false,loadUserInfo:false,userStore:new WebStorageStateStore({store:new InMemoryWebStorage()}),stateStore:new WebStorageStateStore({store:sessionStorage}),...(audience?{extraQueryParams:{audience}}:{}),...(resource?{resource}:{})});
}
