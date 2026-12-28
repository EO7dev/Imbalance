import {z} from 'zod';
import {Id,Name} from './base.js';
/** Additive organisation secretary contract; existing Employment DTO unchanged. */
export const SECRETARY_CONTRACT_REVISION=1;
export const SecretaryEmployment=z.strictObject({id:Id,agentName:Name,status:z.enum(['active','suspended']),revision:z.number().int().positive()});
export const SecretaryGrant=z.strictObject({id:Id,secretaryId:Id,sourceEmploymentId:Id,sourceEmployeeName:Name,revision:z.number().int().positive().max(2147483646),secretaryRevision:z.number().int().positive(),sourceRevision:z.number().int().positive(),enabled:z.boolean(),current:z.boolean()});
export const SecretaryState=z.strictObject({organizationId:Id,secretary:SecretaryEmployment.nullable(),grants:z.array(SecretaryGrant).max(128)}).refine(x=>new Set(x.grants.map(g=>g.sourceEmploymentId)).size===x.grants.length&&x.grants.every(g=>x.secretary!==null&&g.secretaryId===x.secretary.id&&(!g.current||g.enabled&&g.secretaryRevision===x.secretary.revision&&x.secretary.status==='active')));
export const SecretaryGrantInput=z.strictObject({secretaryId:Id,sourceEmploymentId:Id,secretaryRevision:z.number().int().positive(),sourceRevision:z.number().int().positive(),expectedRevision:z.number().int().min(0).max(2147483645),enabled:z.boolean()}).refine(x=>x.secretaryId!==x.sourceEmploymentId&&(!x.enabled||x.expectedRevision<2147483645));
export type SecretaryState=z.infer<typeof SecretaryState>;
export type SecretaryGrant=z.infer<typeof SecretaryGrant>;
