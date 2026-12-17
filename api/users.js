// Sampling Desk – create a login (user ID + password) or reset a password, from the Users page.
// Runs on Vercel (server side). Needs, in Vercel → Settings → Environment Variables:
//   SUPABASE_SERVICE_ROLE_KEY   (Supabase → Project Settings → API keys → service_role / secret key)
// That key can do anything in the database, so it must ONLY live in Vercel, never in config.js or GitHub.
// Only a signed-in Sampling Desk admin can call this.

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://kvfzdacnodujzzirqook.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_-fKvS990opwSk3TUEImcqg_A_CY-bc4';
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const DOMAIN = process.env.LOGIN_DOMAIN || 'gopiknitts.org';
const ROLES = ['admin', 'editor', 'viewer', 'catalog'];

async function roleOf(token) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/sampling_role`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: '{}'
  });
  if (!r.ok) return null;
  return await r.json();
}
const admin = (path, opts = {}) => fetch(`${SUPABASE_URL}${path}`, {
  ...opts,
  // new-style secret keys (sb_secret_…) go only in apikey; old service_role keys (JWT) also as Bearer
  headers: { apikey: SERVICE, ...(/^eyJ/.test(SERVICE) ? { Authorization: `Bearer ${SERVICE}` } : {}), 'Content-Type': 'application/json', ...(opts.headers || {}) }
});
const toEmail = (id) => { id = String(id || '').trim().toLowerCase(); return id.includes('@') ? id : `${id}@${DOMAIN}`; };

async function findUser(email) {
  for (let page = 1; page <= 20; page++) {
    const r = await admin(`/auth/v1/admin/users?page=${page}&per_page=200`);
    if (!r.ok) throw new Error('Could not read the login list: ' + (await r.text()));
    const j = await r.json(), list = j.users || [];
    const u = list.find((x) => (x.email || '').toLowerCase() === email);
    if (u) return u;
    if (list.length < 200) return null;
  }
  return null;
}

module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
    if (!SERVICE) return res.status(500).json({ error: 'Not set up yet: add SUPABASE_SERVICE_ROLE_KEY in Vercel → Settings → Environment Variables, then redeploy.' });
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return res.status(401).json({ error: 'Please sign in again.' });
    if ((await roleOf(token)) !== 'admin') return res.status(403).json({ error: 'Only admins can manage logins.' });

    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const action = b.action, id = String(b.id || '').trim(), password = String(b.password || '');
    if (!/^[A-Za-z0-9._@-]{3,60}$/.test(id)) return res.status(400).json({ error: 'User ID: 3 to 60 letters, numbers, dot, dash or underscore.' });
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    const email = toEmail(id);

    if (action === 'create') {
      const role = ROLES.includes(b.role) ? b.role : 'viewer';
      let u = await findUser(email);
      if (u) {
        const r = await admin(`/auth/v1/admin/users/${u.id}`, { method: 'PUT', body: JSON.stringify({ password, email_confirm: true }) });
        if (!r.ok) return res.status(400).json({ error: 'Could not set the password: ' + (await r.text()) });
      } else {
        const r = await admin('/auth/v1/admin/users', { method: 'POST', body: JSON.stringify({ email, password, email_confirm: true }) });
        if (!r.ok) return res.status(400).json({ error: 'Could not create the login: ' + (await r.text()) });
      }
      const r2 = await admin('/rest/v1/sampling_users?on_conflict=email', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ email, role })
      });
      if (!r2.ok) return res.status(400).json({ error: 'Login made, but could not add to the user list: ' + (await r2.text()) });
      return res.status(200).json({ ok: true, email });
    }

    if (action === 'password') {
      const u = await findUser(email);
      if (!u) return res.status(404).json({ error: 'No login found for ' + id });
      const r = await admin(`/auth/v1/admin/users/${u.id}`, { method: 'PUT', body: JSON.stringify({ password }) });
      if (!r.ok) return res.status(400).json({ error: 'Could not change the password: ' + (await r.text()) });
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: 'Unknown action' });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
};
