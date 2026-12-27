import {z} from 'zod';
import {Id} from './base.js';
import {AgentLimits,ToolId} from './m02.js';
import {M05Digest,M05Timestamp} from './m05.js';
import {M06Candidate} from './m06.js';
import {M03TaskSummary} from './m03-runtime.js';
export const M08ContractRevision=1;
const Rev=z.number().int().min(0).max(64);
const Text=(n:number)=>z.string().min(1).max(n).refine(s=>s===s.trim()&&/^[ -~]+$/.test(s)&&new TextEncoder().encode(s).length<=n);
export const M08Terms=z.strictObject({
 title:Text(100),responsibilities:Text(1000),limitations:Text(1000),
 capabilities:z.array(ToolId).max(7).refine(a=>new Set(a).size===a.length),
 limits:AgentLimits,intervalSeconds:z.number().int().min(60).max(604800).nullable(),
 computePayer:z.literal('creator'),price:z.strictObject({currency:z.literal('USD'),monthlyMinor:z.number().int().min(0).max(10000000),settlement:z.literal('manual')}),
});
export const M08ListingCommand=z.discriminatedUnion('kind',[
 z.strictObject({kind:z.literal('draft'),expectedRevision:Rev,evaluationId:Id,terms:M08Terms}),
 z.strictObject({kind:z.literal('withdraw'),expectedRevision:Rev.min(1)}),
]);
export const M08Listing=z.strictObject({revision:Rev.min(1),agentId:Id,evaluationId:Id,candidate:M06Candidate,bindingDigest:M05Digest,terms:M08Terms,status:z.enum(['draft','withdrawn']),certification:z.literal('unverified'),hiringAvailable:z.literal(false),createdAt:M05Timestamp});
export const M08Listings=z.strictObject({items:z.array(M08Listing).max(64)}).refine(v=>v.items.every((l,i)=>l.revision===v.items.length-i&&l.agentId===v.items[0]?.agentId));
export const M08HireIntent=z.strictObject({expectedRevision:Rev.min(1),bindingDigest:M05Digest,certificateId:Id,consentCode:z.string().regex(/^[0-9a-f]{64}$/)});
export const M08Readiness=z.union([z.strictObject({productionReady:z.literal(false),certification:z.literal('blocked'),sandbox:z.literal('blocked'),provider:z.literal('blocked'),pilot:z.literal('blocked'),reason:z.literal('independent_live_verification_required')}),
 z.strictObject({productionReady:z.literal(false),certification:z.literal('verified'),sandbox:z.literal('verified'),provider:z.literal('verified'),pilot:z.literal('pending'),reason:z.literal('pilot_required')})]);
const Natural=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const M08Export=z.strictObject({organizationId:Id,employmentId:Id,status:z.enum(['active','suspended','terminated']),revision:z.number().int().positive(),scope:z.literal('employment_metadata_only'),tasks:z.array(M03TaskSummary).max(100),truncated:z.boolean(),costs:z.strictObject({settledMicros:Natural,outstandingReservedMicros:Natural,uncertainRuns:Natural,unconfirmedCleanup:Natural}),createdAt:M05Timestamp});

export const P05Review=z.strictObject({inviteId:Id,agentId:Id,certificateId:Id,bindingDigest:M05Digest,
 expectedRevision:Rev.min(1),terms:M08Terms,termsDigest:M05Digest,expiresAt:M05Timestamp});
export const P05Invitation=z.strictObject({inviteId:Id});
export const P05Accepted=z.strictObject({employmentId:Id});
