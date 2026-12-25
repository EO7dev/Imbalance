/** M02 public provider module boundary: no execution, no user-supplied endpoints. */
export {createOpenRouterGateway,ProviderFault} from './openrouter.js';
export type {ProviderGateway,ProviderFailureReason,ProviderRoute} from './openrouter.js';
export {createCredentialVault} from './vault.js';
export type {CredentialVault,CredentialBinding,EncryptedCredential} from './vault.js';
