import axios from 'axios';
import { useState } from 'react';

export default function Sales(){
  const [agree,setAgree] = useState(false);
  async function buyOnce(){
    if(!agree){ alert('Debes aceptar los términos para comprar.'); return; }
    try{
      const token = localStorage.getItem('pb_token') || '';
      let clientRef = null;
      try{ const me = await axios.get(process.env.NEXT_PUBLIC_BACKEND + '/me', { headers: { Authorization: 'Bearer ' + token }}); clientRef = me.data.user.id; }catch(e){}
      const r = await axios.post(process.env.NEXT_PUBLIC_BACKEND + '/create-checkout-session', { priceId: '20000', client_reference_id: clientRef }, { headers: { Authorization: 'Bearer ' + token }});
      window.location = r.data.url;
    }catch(e){ alert('Error: ' + e.message); }
  }
  async function subscribe(){
    if(!agree){ alert('Debes aceptar los términos para suscribirte.'); return; }
    try{
      const token = localStorage.getItem('pb_token') || '';
      let clientRef = null;
      try{ const me = await axios.get(process.env.NEXT_PUBLIC_BACKEND + '/me', { headers: { Authorization: 'Bearer ' + token }}); clientRef = me.data.user.id; }catch(e){}
      const r = await axios.post(process.env.NEXT_PUBLIC_BACKEND + '/create-checkout-session', { priceId: '4900', client_reference_id: clientRef }, { headers: { Authorization: 'Bearer ' + token }});
      window.location = r.data.url;
    }catch(e){ alert('Error: ' + e.message); }
  }
  return (
    <div style={{fontFamily:'Arial, sans-serif', padding:40}}>
      <h1>ProspectBot — Oferta</h1>
      <p>Automatizá la prospección y contactá leads por WhatsApp y Email con campañas personalizadas.</p>
      <h2>Planes</h2>
      <div style={{display:'flex', gap:20}}>
        <div style={{border:'1px solid #ddd', padding:20, borderRadius:8}}>
          <h3>Pago único - Lite</h3>
          <p>USD 200 — acceso limitado</p>
          <button onClick={buyOnce}>Comprar ahora (USD 200)</button>
        </div>
        <div style={{border:'1px solid #ddd', padding:20, borderRadius:8}}>
          <h3>Suscripción - Pro</h3>
          <p>USD 49 / mes — campañas y leads avanzados</p>
          <button onClick={subscribe}>Suscribirme (USD 49)</button>
        </div>
      </div>
      <h3>FAQ</h3>
      <p><strong>¿Cómo se activa mi plan?</strong> — Tras completar el pago, Stripe enviará un webhook y tu cuenta será marcada como PRO automáticamente.</p>
      <p><strong>¿Qué necesito?</strong> — Conectar WhatsApp Cloud API y OpenAI (opcional) para mensajes automáticos.</p>
      <label><input type="checkbox" checked={agree} onChange={e=>setAgree(e.target.checked)} /> Acepto los <a href="/terms">Términos</a> y la <a href="/privacy">Política de Privacidad</a>.</label>
    </div>
  );
}
