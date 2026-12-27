/** Live execution stays fail-closed until independent private evaluation and
 * provider isolation are verified. No environment variable can override this
 * release boundary; fixture tests call the isolated worker core directly. */
export function requireCertifiedLiveExecution():void{
 throw new Error('Live execution unavailable: independent release certification has not been verified');
}
