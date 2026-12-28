import { z } from 'zod';
import {Id,Name} from './base.js';
export {Id,Name} from './base.js';
export const CreateName = z.strictObject({ name: Name });
export const IdParam = z.strictObject({ id: Id });
export const Empty = z.strictObject({});
// M01 contract revision 2. Consent codes are exact one-use, short-lived bearer
// capabilities for the named scope, not standalone authorization to read data.
export const M01ContractRevision = 2;
export const ConsentCode = z.string().regex(/^[0-9a-f]{64}$/);
export const OfferConsentInput = z.strictObject({ agentId: Id });
export const MemberConsentInput = z.strictObject({ organizationId: Id });
export const Consent = z.strictObject({ code: ConsentCode, expiresAt: z.iso.datetime({offset:true}) });
export const MemberInput = z.strictObject({ consentCode: ConsentCode });
export const InviteInput = z.strictObject({ consentCode: ConsentCode });
export const RevokeMemberInput = z.strictObject({ revision: z.number().int().positive().max(2147483646) });
export const EmploymentStatus = z.enum(['active','suspended','terminated']);
export const TransitionInput = z.strictObject({ status: EmploymentStatus, revision: z.number().int().positive().max(2147483646) });
export const ErrorCode = z.enum(['UNAUTHENTICATED','FORBIDDEN','NOT_FOUND','INVALID_INPUT','CONFLICT','STALE_REVISION','INVALID_TRANSITION','INVITE_UNAVAILABLE','PILOT_LIMIT','IDEMPOTENCY_CONFLICT','UNAVAILABLE','INTERNAL']);
export const ApiError = z.strictObject({ error: z.strictObject({ code: ErrorCode, message: z.string(), requestId: z.string() }) });
export const User = z.strictObject({ id: Id });
export const Organization = z.strictObject({ id: Id, name: Name, role: z.enum(['owner','member']) });
export const Agent = z.strictObject({ id: Id, name: Name });
export const Invite = z.strictObject({ id: Id, agentId: Id, agentName: Name, organizationId: Id, status: z.enum(['pending','accepted','revoked']), expiresAt: z.iso.datetime({offset:true}) });
export const Employment = z.strictObject({ id: Id, agentId: Id, agentName: Name, organizationId: Id, status: EmploymentStatus, revision: z.number().int().positive(), deploymentId: Id });
export const Member = z.strictObject({ userId: Id, status: z.enum(['active','revoked']), revision: z.number().int().positive() });
export type Organization = z.infer<typeof Organization>;
export type Agent = z.infer<typeof Agent>;
export type Invite = z.infer<typeof Invite>;
export type Employment = z.infer<typeof Employment>;
export type Member = z.infer<typeof Member>;
export type ErrorCode = z.infer<typeof ErrorCode>;

export * from './m02.js';
export * from './m03-protocol.js';
export * from './m03-artifact.js';
export * from './m03-runtime.js';
export * from './m03-deployment.js';

export * from './m04.js';

export * from './m05.js';

export * from "./m06.js";

export * from "./m07.js";
export * from './m08.js';

export * from './secretary.js';
