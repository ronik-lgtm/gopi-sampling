// Sampling Desk – looks at a zoomed-out swatch photo, reads the sticker on it
// (design no., GSM, width) and suggests a crop that leaves the sticker out.
// Runs on Vercel (server side). Uses the same ANTHROPIC_API_KEY as read-card.js.
// Only signed-in Sampling Desk admins and editors can call it.

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://kvfzdacnodujzzirqook.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_-fKvS990opwSk3TUEImcqg_A_CY-bc4';
const MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';

const PROMPT = `This photo shows a knitted fabric swatch (about A4 size) from Gopi Knitts, a warp knitting mill, photographed from a little distance for a sales catalogue.
There may be a sticker, label, tag, paper slip or handwriting on or next to the fabric showing the design number, GSM, width or other details.

Do three things:
1. Read the sticker / label, if there is one. Transcribe exactly; do not guess.
2. Give the bounding box of EVERY sticker, label, tag, paper, handwriting or printed text you can see.
3. Suggest the best crop for a customer-facing catalogue: as large as possible, showing only the fabric, and leaving out every sticker/label/text, hands, feet, shoes and the floor or background outside the fabric edges. A small amount of background at an edge is acceptable if it keeps much more fabric.

All boxes use fractions of the full image (0 to 1): x and y are the top-left corner, w and h are width and height.

Return ONLY a JSON object, no other text, in exactly this shape:
{"found": true|false, "design_no": string|null, "gsm": number|null, "width": number|null, "width_unit": "inch"|"cm"|null, "other_text": string|null,
 "labels": [{"x": number, "y": number, "w": number, "h": number}],
 "keep": {"x": number, "y": number, "w": number, "h": number}}
"found" is true if any sticker/label/text is visible. If there is nothing to remove, "labels" is [] and "keep" covers the fabric.`;

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const str = (v) => (v === null || v === undefined ? null : String(v).trim() || null);
const c01 = (v) => Math.min(1, Math.max(0, Number(v) || 0));
const box = (b) => {
  if (!b || typeof b !== 'object') return null;
  const x = c01(b.x), y = c01(b.y), w = Math.min(1 - x, c01(b.w)), h = Math.min(1 - y, c01(b.h));
  return w > 0.01 && h > 0.01 ? { x, y, w, h } : null;
};

async function roleOf(token) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/sampling_role`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: '{}'
  });
  if (!r.ok) return null;
  return await r.json();
}

module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
    if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'The AI key is not set up yet (ANTHROPIC_API_KEY in Vercel).' });

    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return res.status(401).json({ error: 'Please sign in again.' });
    const role = await roleOf(token);
    if (!['admin','editor','catalog'].includes(role)) return res.status(403).json({ error: 'Only admins and editors can use auto-crop.' });

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const data = String(body.image || '').replace(/^data:image\/\w+;base64,/, '');
    if (!data || data.length > 4000000) return res.status(400).json({ error: 'No photo received, or the photo is too large.' });

    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL, max_tokens: 800,
        messages: [{ role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
          { type: 'text', text: PROMPT }
        ] }]
      })
    });
    const out = await r.json();
    if (!r.ok) {
      const msg = (out && out.error && out.error.message) || 'AI service error';
      const hint = /credit|balance|billing/i.test(msg) ? ' Add credit at console.anthropic.com → Billing.' : '';
      return res.status(502).json({ error: msg + hint });
    }
    const text = (out.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    const a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b < a) return res.status(502).json({ error: 'The AI did not return a crop.' });
    const j = JSON.parse(text.slice(a, b + 1));
    return res.status(200).json({
      found: !!j.found,
      design_no: str(j.design_no), gsm: num(j.gsm), width: num(j.width),
      width_unit: /cm/i.test(String(j.width_unit || '')) ? 'cm' : (j.width_unit ? 'inch' : null),
      other_text: str(j.other_text),
      labels: (Array.isArray(j.labels) ? j.labels : []).map(box).filter(Boolean).slice(0, 10),
      keep: box(j.keep)
    });
  } catch (e) {
    return res.status(500).json({ error: 'Auto-crop failed: ' + (e && e.message ? e.message : String(e)) });
  }
};
module.exports.config = { maxDuration: 60 };
