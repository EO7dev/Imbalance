export type EmploymentStatus = 'active' | 'suspended' | 'terminated';
export function canTransition(from: EmploymentStatus, to: EmploymentStatus): boolean {
  return (from === 'active' && (to === 'suspended' || to === 'terminated')) ||
    (from === 'suspended' && (to === 'active' || to === 'terminated'));
}
export function occupiesPilotSlot(status: EmploymentStatus): boolean { return status !== 'terminated'; }
export function mayUseDeployment(_status: EmploymentStatus): false { return false; }
export function checkRevision(current: number, expected: number): boolean {
  return Number.isSafeInteger(current) && current > 0 && Number.isSafeInteger(expected) && current === expected;
}
