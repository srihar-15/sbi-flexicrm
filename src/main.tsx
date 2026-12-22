import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {Session} from '@supabase/supabase-js';
import {supabase} from './supabase';
import {CrmApp} from './crm-app';
import './site.css';

function App(){
 const [session,setSession]=useState<Session|null>(null),[ready,setReady]=useState(false),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[register,setRegister]=useState(false);
 useEffect(()=>{let mounted=true;void supabase.auth.getSession().then(({data})=>{if(mounted){setSession(data.session);setReady(true);}});const {data:{subscription}}=supabase.auth.onAuthStateChange((_event,value)=>setSession(value));return()=>{mounted=false;subscription.unsubscribe();};},[]);
 async function login(e:React.FormEvent){e.preventDefault();setBusy(true);setMessage('');const identity=email.trim();const loginEmail=identity.includes('@')?identity:`${identity.toLowerCase()}@staff.sbi-crm.invalid`;const result=register?await supabase.auth.signUp({email:identity,password}):await supabase.auth.signInWithPassword({email:loginEmail,password});setBusy(false);if(result.error)setMessage('Unable to continue. Check your details or contact your manager.');else if(register&&!result.data.session)setMessage('Check your email to verify your account, then return here to sign in.');}
 if(!ready)return <main className="crm-loading"><h1>Loading CRM…</h1></main>;
 if(session)return <CrmApp key={session.user.id} viewer={{displayName:session.user.email||'Staff'}} onSignOut={()=>void supabase.auth.signOut()}/>;
 return <main className="crm-loading"><div className="brand-mark">S</div><h1>SBI CRM</h1><p>Sign in with your registered staff account.</p><form className="login-form" onSubmit={login}><label>{register?"Email":"Email or username"}<input type={register?"email":"text"} required autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)}/></label><label>Password<input type="password" required autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)}/></label><button className="primary-button" disabled={busy}>{busy?'Please wait…':register?'Create account':'Sign in'}</button><button type="button" onClick={()=>{setRegister(!register);setMessage('');}}>{register?'Already have an account? Sign in':'First time? Create an account'}</button>{message&&<p role="alert">{message}</p>}</form><p>Managers use their verified email. Telecallers may use their assigned username.</p></main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
