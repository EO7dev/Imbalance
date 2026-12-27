import type {M03TaskSummary} from '@imbalance/contracts';
/** The server's dashboard is ordered newest first. Select a bounded preview
 * without inventing task priority; reconciliation is the one deliberate
 * exception because an unknown effect must be inspected before replay. */
export function selectRecentWork(tasks:readonly M03TaskSummary[],states:readonly M03TaskSummary['state'][],prioritizeReconciliation:boolean):M03TaskSummary[]{
 const matching=tasks.filter(task=>states.includes(task.state));
 if(!prioritizeReconciliation)return matching.slice(0,3);
 return [...matching.filter(task=>task.state==='reconciliation_required'),...matching.filter(task=>task.state!=='reconciliation_required')].slice(0,3);
}
