import type {M03TaskSummary} from '@imbalance/contracts';
/** The server's dashboard is ordered newest first. Select a bounded preview
 * without inventing task priority; reconciliation is the one deliberate
 * exception because an unknown effect must be inspected before replay. */
function orderedWork(tasks:readonly M03TaskSummary[],states:readonly M03TaskSummary['state'][],prioritizeReconciliation:boolean):M03TaskSummary[]{
 const matching=tasks.filter(task=>states.includes(task.state));
 if(!prioritizeReconciliation)return matching;
 return [...matching.filter(task=>task.state==='reconciliation_required'),...matching.filter(task=>task.state!=='reconciliation_required')];
}
export function selectRecentWork(tasks:readonly M03TaskSummary[],states:readonly M03TaskSummary['state'][],prioritizeReconciliation:boolean):M03TaskSummary[]{return orderedWork(tasks,states,prioritizeReconciliation).slice(0,3);}

export type WorkGroup='incomplete'|'pending'|'submitted';
export const workGroups:ReadonlyArray<{id:WorkGroup;label:string;states:ReadonlyArray<M03TaskSummary['state']>}>= [
 {id:'incomplete',label:'Incomplete',states:['reconciliation_required','failed','cancelled']},
 {id:'pending',label:'Pending',states:['running','queued']},
 {id:'submitted',label:'Completed execution',states:['submitted']}
];
export function workGroupRecords(tasks:readonly M03TaskSummary[],group:WorkGroup):M03TaskSummary[]{
 const states=workGroups.find(g=>g.id===group)?.states;if(!states)return [];
 return orderedWork(tasks,states,group==='incomplete');
}
