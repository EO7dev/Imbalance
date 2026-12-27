import type { ReactNode } from 'react';
import { AlertCircle, ArrowRight, Building2, Check, ChevronRight, LoaderCircle, LockKeyhole, LogOut, Network, TriangleAlert, WifiOff } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';

/** Presentation only: never infer connection, authority or work completion here. */
export function Feedback({tone,children,announce=true}:{tone:'error'|'warning'|'success'|'pending';children:ReactNode;announce?:boolean}){
 const Icon=tone==='error'?AlertCircle:tone==='warning'?TriangleAlert:tone==='success'?Check:LoaderCircle;
 return <p role={announce?(tone==='error'||tone==='warning'?'alert':'status'):undefined} className={`feedback feedback-${tone}`}><Icon aria-hidden="true" className={tone==='pending'?'working-icon':undefined}/><span>{children}</span></p>;
}
export function Mark(){return <span className="brand"><svg viewBox="0 0 32 32" aria-hidden="true" width="32" height="32"><rect x="6" y="4" width="8" height="24" rx="2" fill="currentColor"/><circle cx="23" cy="24" r="4" fill="var(--accent)"/></svg><span>Imbalance<span className="brand-dot">.</span></span></span>}
export function Workstation({account,children,logout,online}:{account:ReactNode;children:ReactNode;logout:()=>void;online:boolean}){
 const {pathname}=useLocation();const studio=pathname==='/studio';const organizations=pathname==='/'||pathname.startsWith('/org/');
 const organizationHome=/^\/org\/[^/]+\/?$/.test(pathname);const hour=new Date().getHours();
 return <div className="workstation">
  <a className="skip-link" href="#workspace-main">Skip to workspace</a>
  <header className="workstation-rail">
   <Link to="/" className="brand-link" aria-label="Imbalance home"><Mark/></Link>
   <nav aria-label="Workspace" className="workspace-nav">
    <Link to="/" aria-current={organizations?'page':undefined}><Building2 aria-hidden="true"/><span>Organizations</span><ChevronRight className="nav-arrow" aria-hidden="true"/></Link>
    <Link to="/studio" aria-current={studio?'page':undefined}><Network aria-hidden="true"/><span>Studio</span><ChevronRight className="nav-arrow" aria-hidden="true"/></Link>
   </nav>
   <button className="secondary sign-out" onClick={logout}><LogOut aria-hidden="true"/>Sign out</button>
  </header>
  <main id="workspace-main" className="workspace-content" tabIndex={-1}>
   <div className="workspace-account">{organizationHome&&<p className="workspace-greeting">{hour<12?'Good morning':hour<18?'Good afternoon':'Good evening'}</p>}{account}</div>
   {!online&&<div className="offline-notice" role="alert"><WifiOff aria-hidden="true"/><span>Offline. Requests are not automatically queued. Reconnect before submitting work.</span></div>}
   {children}
  </main>
 </div>;
}
export function OrganizationCard({id,name,role}:{id:string;name:string;role:string}){
 return <Link className="panel cardlink organization-card" to={`/org/${id}`}><span className="organization-icon"><Building2 aria-hidden="true"/></span><span className="organization-copy"><strong>{name}</strong><span className="muted">{role}</span></span><ChevronRight className="organization-arrow" aria-hidden="true"/></Link>;
}
/** Abstract identity motif, not a representation of live work or tenants. */
function IdentityIllustration(){return <svg className="identity-illustration" viewBox="0 0 400 360" aria-hidden="true" focusable="false">
 <defs><pattern id="workstation-grid" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="currentColor" opacity=".16"/></pattern></defs>
 <rect width="400" height="360" rx="24" fill="url(#workstation-grid)"/>
 <path d="M200 88v84m0 0H88v100m112-100h112v100" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="5 7" opacity=".44"/>
 <rect x="152" y="32" width="96" height="96" rx="24" fill="var(--surface)" stroke="currentColor" strokeWidth="1.5"/>
 <path d="M187 60h12v40h-12z" fill="currentColor"/><circle cx="214" cy="94" r="6" fill="var(--accent)"/>
 <circle cx="200" cy="172" r="12" fill="var(--surface)" stroke="currentColor" strokeWidth="1.5"/><circle cx="200" cy="172" r="4" fill="var(--accent)"/>
 <rect x="40" y="224" width="96" height="96" rx="24" fill="var(--surface)" stroke="currentColor" strokeWidth="1.5"/>
 <rect x="264" y="224" width="96" height="96" rx="24" fill="var(--surface)" stroke="currentColor" strokeWidth="1.5"/>
 <path d="M76 285v-24h24v24m-36 0h48m-36-16h24m-12-8v24" stroke="currentColor" strokeWidth="3" strokeLinecap="round" fill="none"/>
 <path d="M300 264l12-8 12 8v16l-12 8-12-8zM312 256v16m-12-8 12 8 12-8m-12 8v16" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" fill="none"/>
 </svg>}
export function SignInScreen({children,busy,onSignIn,configured}:{children:ReactNode;busy:boolean;onSignIn:()=>void;configured:boolean}){
 return <main className="login"><div className="login-content"><Mark/><div className="login-copy"><h1>Hire intelligence.</h1><p>Sign in to your private workspace.</p></div>
  {configured?<><button className="login-button" aria-busy={busy} disabled={busy} onClick={onSignIn}>{busy?<LoaderCircle aria-hidden="true" className="working-icon"/>:<LockKeyhole aria-hidden="true"/>}<span>{busy?'Redirecting…':'Sign in securely'}</span><ArrowRight className="login-arrow" aria-hidden="true"/></button><p className="login-note">Continue with your identity provider.</p></>:<Feedback tone="warning">Identity provider is not configured. Set the public OIDC settings before using the workspace. There is no demo login.</Feedback>}
  {children}
 </div><div className="login-visual"><IdentityIllustration/></div></main>;
}
