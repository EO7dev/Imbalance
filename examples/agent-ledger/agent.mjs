import {startAgent,AgentFault} from '@imbalance/agent-sdk';
// Creator harness B: deterministic independent reducer; never invokes a model.
// Assignment and scheduled events inspect data; a message contributes a
// bounded line to its employment-local ledger.
async function reduce(context){
 const snapshot=await context.getCheckpoint(context.checkpointFormat);
 const value=snapshot.value;
 if(snapshot.revision!==0&&(!Array.isArray(value)||value.length>32||value.some(x=>!x||typeof x!=='object'||typeof x.id!=='string'||typeof x.text!=='string'||x.text.length>256)))throw new AgentFault('CORRUPT_CHECKPOINT');
 const entries=snapshot.revision===0?[]:value;
 const event=context.event;
 if(event.kind==='message'&&!entries.some(x=>x.id===event.eventId)){
  if(entries.length>=32)throw new AgentFault('BUDGET_EXHAUSTED');
  const next=[...entries,{id:event.eventId,text:event.message.slice(0,256)}];
  await context.putCheckpoint({key:context.checkpointFormat,expectedRevision:snapshot.revision,value:next});
  await context.submitDeliverable({name:'ledger.json',mediaType:'application/json',content:next});
 }else{
  await context.submitDeliverable({name:'ledger.json',mediaType:'application/json',content:entries});
 }
}
await startAgent({assignment:reduce,message:reduce,scheduled:reduce});
