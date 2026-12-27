/* global URL, location, history, BroadcastChannel */
(()=>{
 const url=new URL(location.href);
 history.replaceState(null,'',url.pathname);
 const q=url.searchParams,state=q.get('state');
 if(!state||!/^[-_a-zA-Z0-9]{43}$/.test(state)||q.getAll('state').length!==1)return;
 const channel=new BroadcastChannel('imbalance.google.'+state);
 channel.postMessage({returnedState:state,returnedRedirectUri:url.origin+url.pathname,
  code:q.has('error')||q.getAll('code').length!==1?null:q.get('code')});
 channel.close();
})();
