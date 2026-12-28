import {startAgent,AgentFault} from '@imbalance/agent-sdk';
import {Buffer} from 'node:buffer';
// Reference creator-owned retrieval assistant. No model invocation, direct
// network, commands, external writes, secret access, or automatic delegation.
async function message(ctx){
 const raw=ctx.event.message;
 if(typeof raw!=='string'||Buffer.byteLength(raw)>4096)throw new AgentFault('INVALID_INPUT');
 const query=raw.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu,' ').replace(/\s+/g,' ').trim();
 if(!query||Buffer.byteLength(query)>512)throw new AgentFault('INVALID_INPUT');
 const tags=[...new Set(query.toLowerCase().match(/\b[a-z][a-z0-9-]{2,39}\b/g)??[])].slice(0,8);
 const result=await ctx.retrieveExperience({query,tags,context:'communication',byteBudget:4096,limit:8,includeSecretaryMemory:true});
 const records=result.items.filter(x=>x.kind!=='procedure'&&x.scope!=='professional');
 const lines=['Notes from the organisation’s authorised records. These are recorded facts, decisions or commitments, not independently verified answers.'];
 if(!records.length)lines.push('No relevant memory records were returned. I do not have enough recorded information to answer.');
 for(const x of records)lines.push(`${x.sourceEmployment?.agentName??(x.scope==='organization'?'Organisation':'Secretary')} — ${x.kind}: ${x.text}`);
 if(result.truncated)lines.push('More records may exist; this response is bounded to the retrieved memory window.');
 await ctx.submitDeliverable({name:'organisation-memory-notes.txt',mediaType:'text/plain',content:lines.join('\n\n')});
}
await startAgent({message});
