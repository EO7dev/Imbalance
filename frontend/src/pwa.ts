import {useEffect, useState} from 'react';

export type PwaInstallation = 'checking' | 'unsupported' | 'registered' | 'failed';
export type PwaStatus = {
  // This is the browser's connectivity signal, not proof of API availability.
  online: boolean;
  installation: PwaInstallation;
  externalDelivery: 'disabled';
};

let registration: Promise<Exclude<PwaInstallation,'checking'>> | undefined;

function supportsRegistration(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' ||
      !window.isSecureContext || !('serviceWorker' in navigator)) return false;
  const {protocol, hostname} = window.location;
  return protocol === 'https:' || (protocol === 'http:' &&
    (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'));
}

export function registerWorkspaceShell(): Promise<Exclude<PwaInstallation,'checking'>> {
  if (!supportsRegistration()) return Promise.resolve('unsupported');
  registration ??= navigator.serviceWorker.register('/service-worker.js', {
    scope: '/',
    updateViaCache: 'none',
  }).then(result => {
    // Registration is not proof of control, installation, or delivery.
    return result.scope === new URL('/',window.location.origin).href ? 'registered' : 'failed';
  }).catch(() => 'failed');
  return registration;
}

export function usePwaStatus(): PwaStatus {
  const [online,setOnline]=useState(() => typeof navigator !== 'undefined' && navigator.onLine);
  const [installation,setInstallation]=useState<PwaInstallation>('checking');
  useEffect(() => {
    let active=true;
    const sync=()=>setOnline(navigator.onLine);
    window.addEventListener('online',sync);
    window.addEventListener('offline',sync);
    sync();
    void registerWorkspaceShell().then(result=>{if(active)setInstallation(result)});
    return () => {
      active=false;
      window.removeEventListener('online',sync);
      window.removeEventListener('offline',sync);
    };
  },[]);
  return {online,installation,externalDelivery:'disabled'};
}
