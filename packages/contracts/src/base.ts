import { z } from 'zod';
export const Id = z.uuid();
export const Name = z.string().trim().min(1).max(100).refine(s => !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s), 'Control characters are not allowed');
