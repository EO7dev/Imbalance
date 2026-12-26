import {startAgent,AgentFault} from '@imbalance/agent-sdk';
// Creator harness A: checkpointed finite state counter. Synthetic fixture.
// Stable event IDs prevent replay from applying the same increment twice.
async function count(context){
 const before=await context.getCheckpoint(context.checkpointFormat);
 let previous=0;
 let last=null;
 if(before.revision!==0){
  const saved=before.value;
  if(!saved||typeof saved!=='object'||Array.isArray(saved)||!Number.isSafeInteger(saved.count)||typeof saved.last!=='string')throw new AgentFault('CORRUPT_CHECKPOINT');
  previous=saved.count;
  last=saved.last;
 }
 const value=last===context.event.eventId?previous:previous+1;
 if(!Number.isSafeInteger(value))throw new AgentFault('CORRUPT_CHECKPOINT');
 if(last!==context.event.eventId)await context.putCheckpoint({key:context.checkpointFormat,expectedRevision:before.revision,value:{count:value,last:context.event.eventId}});
 await context.reportProgress('Counter state loaded and applied.');
 await context.submitDeliverable({name:'counter.json',mediaType:'application/json',content:{count:value}});
}
await startAgent({assignment:count,message:count,scheduled:count});
