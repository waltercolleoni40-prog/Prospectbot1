import axios from 'axios';
import { useState, useEffect } from 'react';

export default function Home(){
  const [token, setToken] = useState('');
  const [leads, setLeads] = useState([]);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  async function register(){
    const r = await axios.post(process.env.NEXT_PUBLIC_BACKEND + '/auth/register',{email,password,full_name:'Cliente'});
    setToken(r.data.token);
    localStorage.setItem('pb_token', r.data.token);
  }

  async function login(){
    const r = await axios.post(process.env.NEXT_PUBLIC_BACKEND + '/auth/login',{email,password});
    setToken(r.data.token);
    localStorage.setItem('pb_token', r.data.token);
  }

  useEffect(()=>{
    const t = localStorage.getItem('pb_token');
    if(t) setToken(t);
  },[]);

  async function loadLeads(){
    const r = await axios.get(process.env.NEXT_PUBLIC_BACKEND + '/leads', { headers: { Authorization: 'Bearer ' + token }});
    setLeads(r.data);
  }

  return (
    <div style={{padding:20}}>
      <h1>ProspectBot - MVP</h1>
      {!token && (
        <div>
          <input placeholder="email" value={email} onChange={e=>setEmail(e.target.value)} />
          <input placeholder="password" value={password} onChange={e=>setPassword(e.target.value)} />
          <button onClick={register}>Register</button>
          <button onClick={login}>Login</button>
        </div>
      )}
      {token && (
        <div>
          <button onClick={loadLeads}>Load my leads</button>
          <ul>
            {leads.map(l=>(
              <li key={l.id}>{l.name} - {l.phone} - {l.interest}</li>
            ))}
          </ul>
        </div>
      )}
      <p style={{marginTop:20}}>Backend: {process.env.NEXT_PUBLIC_BACKEND}</p>
    </div>
  );
}
