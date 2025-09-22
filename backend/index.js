const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const fetch = require('node-fetch');
const Stripe = require('stripe');
const { Configuration, OpenAIApi } = require('openai');
const rateLimit = require('express-rate-limit');
const { check, validationResult } = require('express-validator');
const winston = require('winston');

require('dotenv').config();

const app = express();
app.use(cors());
app.use(bodyParser.json());

// Logger (winston) - logs to file combined.log
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ filename: 'combined.log' }),
    new winston.transports.Console()
  ],
});

// Basic rate limiter
const apiLimiter = rateLimit({ windowMs: 60 * 1000, max: 120 }); // 120 requests per minute
app.use(apiLimiter);


const pool = new Pool({
  connectionString: process.env.DATABASE_URL
});

const JWT_SECRET = process.env.JWT_SECRET || 'changeme';
const stripe = Stripe(process.env.STRIPE_SECRET_KEY || '');
const openai = new OpenAIApi(new Configuration({ apiKey: process.env.OPENAI_API_KEY }));

app.get('/', (req, res) => res.send({ status: 'ok' }));

function logError(err){
  try{ logger.error(err); }catch(e){ console.error('logger error', e); }
}


// Simple auth (register/login) - production: use proper validation
app.post('/auth/register', async (req, res) => {
  const { email, password, full_name } = req.body;
  if (!email || !password) return res.status(400).send({ error: 'missing' });
  const hash = await bcrypt.hash(password, 10);
  try {
    const result = await pool.query(
      'INSERT INTO users(email,password_hash,full_name) VALUES($1,$2,$3) RETURNING id,email,full_name',
      [email, hash, full_name]
    );
    const user = result.rows[0];
    const token = jwt.sign({ id: user.id, email: user.email }, JWT_SECRET);
    res.send({ user, token });
  } catch (err) {
    console.error(err);
    res.status(500).send({ error: 'db' });
  }
});

app.post('/auth/login', async (req, res) => {
  const { email, password } = req.body;
  const result = await pool.query('SELECT id,email,password_hash,full_name FROM users WHERE email=$1', [email]);
  if (result.rows.length === 0) return res.status(401).send({ error: 'invalid' });
  const user = result.rows[0];
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) return res.status(401).send({ error: 'invalid' });
  const token = jwt.sign({ id: user.id, email: user.email }, JWT_SECRET);
  res.send({ user: { id: user.id, email: user.email, full_name: user.full_name }, token });
});

// Current user info
app.get('/me', auth, async (req, res) => {
  try {
    const result = await pool.query('SELECT id, email, full_name, plan, leads_used, messages_sent FROM users WHERE id=$1',[req.user.id]);
    if(result.rows.length===0) return res.status(404).send({error:'nouser'});
    res.send({ user: result.rows[0] });
  } catch(err){
    console.error(err);
    logError(err);
    res.status(500).send({ error: 'me_error' });
  }
});


// Auth middleware
function auth(req,res,next){
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).send({ error: 'noauth' });
  const token = authHeader.split(' ')[1];
  try {
    const data = jwt.verify(token, JWT_SECRET);
    req.user = data;
    next();
  } catch(e){
    return res.status(401).send({ error: 'invalidtoken' });
  }
}

// Leads CRUD
app.post('/leads', auth, checkQuota, async (req,res) => {
  const { name, phone, email, source, interest } = req.body;
  const result = await pool.query(
    'INSERT INTO leads(user_id,name,phone,email,source,interest,accepted_consent) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',
    [req.user.id,name,phone,email,source,interest,req.body.accepted_consent]
  );
  // Increment user's leads_used counter
  await pool.query('UPDATE users SET leads_used = leads_used + 1 WHERE id=$1',[req.user.id]);
  res.send(result.rows[0]);
});

app.get('/leads', auth, async (req,res) => {
  const result = await pool.query('SELECT * FROM leads WHERE user_id=$1 ORDER BY created_at DESC', [req.user.id]);
  res.send(result.rows);
});

// Campaign create (simple)
app.post('/campaigns', auth, async (req,res) => {
  const { name, content } = req.body;
  const result = await pool.query(
    'INSERT INTO campaigns(user_id,name,content) VALUES($1,$2,$3) RETURNING *',
    [req.user.id,name,content]
  );
  res.send(result.rows[0]);
});


// Email templates endpoint - returns a few template options for a campaign
app.get('/email-templates', auth, async (req,res) => {
  const templates = [
    { id: 't1', subject: '¿Te interesa aumentar ventas?', body: 'Hola {{name}}, vi que buscás {{interest}}. ¿Querés que te muestre cómo conseguir más clientes en 10 minutos?' },
    { id: 't2', subject: 'Oferta para {{interest}}', body: 'Hola {{name}}, tenemos una oferta especial para {{interest}}. ¿Querés que te la cuente?' }
  ];
  res.send(templates);
});

// Prompt generator for image/video (returns prompts to feed to an image generator)
app.post('/generate-media-prompt', auth, async (req,res) => {
  try {
    const { product, style, length='short' } = req.body;
    const prompt = `Generá un prompt para crear un ${product} video promocional en estilo ${style}. Incluir CTA al final.`;
    const completion = await openai.createChatCompletion({
      model: "gpt-4o-mini",
      messages: [{role: "system", content: "Eres un generador creativo de prompts para imágenes y videos."}, {role:"user", content: prompt}],
      max_tokens: 200
    });
    const text = completion.data.choices?.[0]?.message?.content || 'Promotional media prompt';
    res.send({ prompt: text });
  } catch(err){
    console.error(err);
    res.status(500).send({ error: 'media_prompt_failed' });
  }
});

// Generate a personalized message using OpenAI
app.post('/generate-message/:leadId', auth, async (req,res) => {
  try {
    const leadId = req.params.leadId;
    const leadRes = await pool.query('SELECT * FROM leads WHERE id=$1 AND user_id=$2',[leadId, req.user.id]);
    if (leadRes.rows.length===0) return res.status(404).send({error:'notfound'});
    const lead = leadRes.rows[0];
    const prompt = `Eres un asistente de ventas. Generá un mensaje corto y persuasivo para contactar a este prospecto: Nombre: ${lead.name || 'Cliente'}, Interés: ${lead.interest || 'producto/servicio'}. Sé cordial y proponé una llamada de 10 minutos. Mantener máximo 2-3 líneas.`;

    const completion = await openai.createChatCompletion({
      model: "gpt-4o-mini",
      messages: [{role: "system", content: "Eres asistente de ventas"}, {role:"user", content: prompt}],
      max_tokens: 200
    });

    const text = completion.data.choices?.[0]?.message?.content || completion.data.choices?.[0]?.text || "Hola, te contacto...";
    res.send({ message: text });
  } catch(err){
    console.error(err);
    res.status(500).send({error:'openai'});
  }
});



// Quota middleware - checks user's plan and usage counters
async function checkQuota(req, res, next){
  try {
    const userId = req.user.id;
    const userRes = await pool.query('SELECT plan, leads_used, messages_sent FROM users WHERE id=$1',[userId]);
    if(userRes.rows.length===0) return res.status(404).send({error:'nouser'});
    const user = userRes.rows[0];
    // Simple quota rules (customize): free: 50 leads, 100 messages; pro: 10000 leads/messages
    const limits = { free: { leads:50, messages:100 }, pro: { leads:10000, messages:10000 } };
    const plan = user.plan || 'free';
    const usedLeads = user.leads_used || 0;
    const sentMessages = user.messages_sent || 0;
    const limit = limits[plan] || limits['free'];
    // If this route intends to send a message, check messages quota
    if(req.path.startsWith('/send')){
      if(sentMessages >= limit.messages) return res.status(403).send({ error: 'message_quota_exceeded' });
    }
    // If this route creates leads (POST /leads), check leads quota
    if(req.method === 'POST' && req.path === '/leads'){
      if(usedLeads >= limit.leads) return res.status(403).send({ error: 'leads_quota_exceeded' });
    }
    req.quota = { limit, usedLeads, sentMessages, plan };
    next();
  } catch(err){
    console.error('quota error', err);
    return res.status(500).send({ error: 'quota_check_failed' });
  }
}

// Apply checkQuota to relevant routes
// We'll wrap the route registrations after this point to use checkQuota where needed.

// Send message via WhatsApp Cloud API (simple)
async function sendWhatsAppMessage(phone, message, mediaUrl=null){
  const token = process.env.WHATSAPP_API_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if(!token || !phoneNumberId) throw new Error('WhatsApp not configured');
  const url = `https://graph.facebook.com/v17.0/${phoneNumberId}/messages`;
  const body = {
    messaging_product: "whatsapp",
    to: phone,
    type: mediaUrl ? "image" : "text",
  };
  if(mediaUrl){
    body.image = { link: mediaUrl, caption: message };
  } else {
    body.text = { body: message };
  }
  const resp = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await resp.json();
  return data;
}

// Endpoint to trigger sending a message (integrated with OpenAI)
app.post('/send/:leadId', auth, async (req,res) => {
  try {
    const leadId = req.params.leadId;
    const { useTemplate=false, mediaUrl=null } = req.body;
    const leadRes = await pool.query('SELECT * FROM leads WHERE id=$1 AND user_id=$2',[leadId, req.user.id]);
    if (leadRes.rows.length===0) return res.status(404).send({error:'notfound'});
    const lead = leadRes.rows[0];

    // Generate message via OpenAI
    const prompt = `Generá un mensaje corto de contacto para enviar por WhatsApp a un prospecto con este interés: ${lead.interest || 'producto'}.
    Sé cordial, personal, y proponé una llamada. Máximo 2 líneas.`;
    const completion = await openai.createChatCompletion({
      model: "gpt-4o-mini",
      messages: [{role: "system", content: "Eres asistente de ventas"}, {role:"user", content: prompt}],
      max_tokens: 200
    });
    const message = completion.data.choices?.[0]?.message?.content || 'Hola, te contacto...';

    // Send via WhatsApp
    const sendResult = await sendWhatsAppMessage(lead.phone, message, mediaUrl);
    // Update lead status
    await pool.query('UPDATE leads SET status=$1 WHERE id=$2', ['contacted', lead.id]);
    // Increment user's messages_sent counter
    await pool.query('UPDATE users SET messages_sent = messages_sent + 1 WHERE id=$1',[req.user.id]);

    res.send({ status: 'sent', sendResult });
  } catch(err){
    console.error(err);
    res.status(500).send({ error: 'send_failed', detail: err.message });
  }
});

// Stripe checkout create session (simple)
app.post('/create-checkout-session', auth, async (req,res) => {
  try {
    const { priceId, successUrl, cancelUrl, client_reference_id } = req.body;
    // For simplicity we will create a one-time Checkout session for a fixed price passed as cents in priceId (e.g. 20000)
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      mode: 'payment',
      line_items: [{ price_data: { currency: 'usd', product_data: { name: 'ProspectBot - One time access' }, unit_amount: parseInt(priceId) }, quantity: 1 }],
      success_url: successUrl || (process.env.APP_URL + '/success'),
      cancel_url: cancelUrl || (process.env.APP_URL + '/?cancel=1'),
      metadata: { client_reference_id: client_reference_id || req.user.id.toString() }
    });
    res.send({ url: session.url });
  } catch(err){
    console.error(err);
    logError(err);
    res.status(500).send({ error: 'stripe_error', detail: err.message });
  }
});

// Endpoint to trigger scraping worker (stub) - enqueues job in the DB
app.post('/scrape', auth, async (req,res) => {
  try {
    const { query, location } = req.body; // e.g. "ferreterías", "Córdoba"
    // Insert a job into a simple jobs table (jobs table not created here; for demo just return)
    // In production: push to queue (BullMQ / RabbitMQ) and have worker poll
    res.send({ status: 'enqueued', query, location, note: 'Worker should pick this up (see worker/puppeteer_scrape.js)' });
  } catch(err){
    console.error(err);
    res.status(500).send({ error: 'scrape_error' });
  }
});

const PORT = process.env.PORT || 4000;


// Stripe webhook endpoint - listen for successful payments and subscription events
app.post('/webhook/stripe', express.raw({type: 'application/json'}), async (req,res) => {
  const sig = req.headers['stripe-signature'];
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature error', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }
  // Log webhook
  try{
    await pool.query('INSERT INTO webhooks_log(event_type,payload) VALUES($1,$2)', [event.type, event]);
  }catch(e){ console.error('webhook insert error', e.message); }
  // Handle checkout.session.completed to activate one-time access
  if(event.type === 'checkout.session.completed'){
    const session = event.data.object;
    console.log('Checkout completed', session);
    const clientRef = session.metadata && session.metadata.client_reference_id;
    if(clientRef){
      try{
        // Set corresponding user to pro
        await pool.query("UPDATE users SET plan='pro' WHERE id=$1", [parseInt(clientRef)]);
        console.log('Activated pro for user', clientRef);
      }catch(e){ console.error('Error activating user plan', e.message); logError(e); }
    }
  }
  // Handle subscription events
  // Handle subscription events
  if(event.type === 'customer.subscription.created' || event.type === 'invoice.paid'){
    console.log('Subscription event', event.type);
    // TODO: map stripe customer to user and set plan = 'pro' in users table
  }
  res.json({received: true});
});


app.listen(PORT, () => console.log('Backend listening on', PORT));
