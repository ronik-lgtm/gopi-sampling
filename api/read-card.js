// Product Desk – reads a recipe card photo with Claude and returns the recipe as JSON.
// Runs on Vercel (server side). The API key lives only in Vercel → Settings → Environment Variables:
//   ANTHROPIC_API_KEY   (required)
//   CLAUDE_MODEL        (optional, default below)
// Only signed-in Sampling Desk admins and editors can call it.

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://kvfzdacnodujzzirqook.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_-fKvS990opwSk3TUEImcqg_A_CY-bc4';
const MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';

const PROMPT = (expected) => `You are reading a handwritten recipe card from Gopi Knitts, a warp knitting mill in Surat, India.
The first image is the BACK of the card (technical recipe). If there is a second image, it is the FRONT (design number written large, and a fabric swatch).

Transcribe exactly what is written. Do not calculate, guess or fill in typical values. If something is not on the card, use null.

Vocabulary on these cards:
- L1, L2, L3… (or GB1, GB2…) are guide bars. Keep the label as written.
- Tar / Taar / ends = number of ends per section beam (a whole number).
- Tension / runner / run-in = runner length in mm per rack of 480 courses (a number like 1600 or 2400).
- Disc / chain / pattern = pattern notation such as 1-0/1-2, 2-3/1-0 or 00-77. Keep it exactly as written.
- Threading such as "1 in 1 out", "6 in 1 out", "Full", "Plain"/"Plane". Keep the wording.
- Yarn is written like "150/144 Roto FD", "50/24 SD", "80/72 Roto FD", "70 lycra". Keep the wording; denier = the first number.
- CPC = courses per cm. On these cards CPC is usually written as "Cross", "Corss", "Crs" or "Course" (e.g. "Corss = 21.00" means cpc 21). GSM may be written "GSM", "G.S.M" or "Gsm".
- Writers spell English the Gujarati way: "Jan"/"Yarn" = yarn, "Tharading"/"Thareding" = threading, "Beem"/"Bim" = beam/tar, "Pana"/"Panna" = width, "Tansan"/"Tension" = tension, "Ful dal"/"Full dull" = FD, "Sami dal" = SD, "Rol pana" = roll width, "On M/C" = on-machine width.
- When one line covers several bars (e.g. "L1+L2 = 6 in 1 out" or "L1+L2 = 420 tar"), copy that value to EACH of those bars.
- Threading: copy it character for character, keeping brackets, repeat multipliers and trailing parts. Example: "(1 in 1 out x15) 30 out" must stay exactly that, never shortened to "1 in 1 out".
- On mach / machine width = width on the machine in inches. Roll / finish width = finished roll width in inches.
- Chadti / quality = metres per kg. Gauge written as E28, 28G etc. Beam / beams = number of section beams.
- Notes may be in Gujarati, Hindi or English. Put the original in "notes" and an English translation in "notes_en".

Give your answer by calling the save_recipe tool (do not write the recipe as text), with fields in this shape:
{"design_no": string|null, "quality": string|null, "cpc": number|null, "gsm": number|null, "onmc": number|null, "roll": number|null, "chadti": number|null, "machine": string|null, "gauge": number|null,
 "bars": [{"bar": string, "yarn": string|null, "denier": number|null, "tar": number|null, "tension": number|null, "threading": string|null, "disc": string|null, "beams": number|null}],
 "notes": string|null, "notes_en": string|null, "doubts": [string]}

In "doubts", list every value you could not read with confidence, as short sentences naming the field (e.g. "L2 tension could be 1300 or 1800").
${expected ? `The design number expected for this card is "${expected}". If the card shows a different number, add a doubt saying so.` : ''}`;

const S_ = { type: ['string', 'null'] }, N_ = { type: ['number', 'null'] };
const TOOL = {
  name: 'save_recipe',
  description: 'Save the recipe read from the card.',
  input_schema: {
    type: 'object',
    properties: {
      design_no: S_, quality: S_, cpc: N_, gsm: N_, onmc: N_, roll: N_, chadti: N_, machine: S_, gauge: N_,
      bars: { type: 'array', items: { type: 'object', properties: {
        bar: { type: 'string' }, yarn: S_, denier: N_, tar: N_, tension: N_, threading: S_, disc: S_, beams: N_ }, required: ['bar'] } },
      notes: S_, notes_en: S_, doubts: { type: 'array', items: { type: 'string' } }
    },
    required: ['bars', 'doubts']
  }
};
// fallback only: repair the usual slips in hand-written JSON (inch marks inside strings, trailing commas)
function looseParse(t) {
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('no recipe in the answer');
  let s = t.slice(a, b + 1);
  try { return JSON.parse(s); } catch (e) {}
  s = s.replace(/(\d)"(?=[^,:}\]\n]*")/g, '$1 inch').replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(s);
}

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const str = (v) => (v === null || v === undefined ? null : String(v).trim() || null);

function clean(j) {
  const bars = Array.isArray(j.bars) ? j.bars.slice(0, 8) : [];
  return {
    design_no: str(j.design_no), quality: str(j.quality),
    cpc: num(j.cpc), gsm: num(j.gsm), onmc: num(j.onmc), roll: num(j.roll), chadti: num(j.chadti),
    machine: str(j.machine), gauge: num(j.gauge),
    bars: bars.map((b, i) => ({
      bar: str(b.bar) || 'L' + (i + 1), yarn: str(b.yarn), denier: num(b.denier), tar: num(b.tar),
      tension: num(b.tension), threading: str(b.threading), disc: str(b.disc), beams: num(b.beams)
    })).filter((b) => b.yarn || b.tar || b.tension || b.disc || b.threading),
    notes: str(j.notes), notes_en: str(j.notes_en),
    doubts: Array.isArray(j.doubts) ? j.doubts.map(String).slice(0, 20) : []
  };
}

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
    if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'The AI key is not set up yet. Add ANTHROPIC_API_KEY in Vercel → Settings → Environment Variables, then redeploy.' });

    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return res.status(401).json({ error: 'Please sign in again.' });
    const role = await roleOf(token);
    if (!['admin','editor','catalog'].includes(role)) return res.status(403).json({ error: 'Only admins and editors can read cards with AI.' });

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const ok = (u) => typeof u === 'string' && u.startsWith(SUPABASE_URL + '/storage/');
    const imgs = [body.back, body.front].filter(ok);
    if (!imgs.length) return res.status(400).json({ error: 'No card photo to read. Add the back photo of the card first.' });

    const content = imgs.map((url) => ({ type: 'image', source: { type: 'url', url } }));
    content.push({ type: 'text', text: PROMPT(str(body.design_no)) });

    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 4000, tools: [TOOL], tool_choice: { type: 'auto' }, messages: [{ role: 'user', content }] })
    });
    const out = await r.json();
    if (!r.ok) {
      const msg = (out && out.error && out.error.message) || 'AI service error';
      const hint = /credit|balance|billing/i.test(msg) ? ' Add credit at console.anthropic.com → Billing.' : '';
      return res.status(502).json({ error: 'The AI could not read the card: ' + msg + hint });
    }
    const used = (out.content || []).find((c) => c.type === 'tool_use' && c.name === 'save_recipe');
    let raw = used && used.input;
    if (!raw) {
      const text = (out.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
      try { raw = looseParse(text); } catch (e) { return res.status(502).json({ error: 'The AI did not return a readable recipe. Tap Read card again, or try a clearer photo.' }); }
    }
    if (out.stop_reason === 'max_tokens') return res.status(502).json({ error: 'The card has more than the AI could write in one go. Tap Read card again.' });
    const recipe = clean(raw);
    return res.status(200).json({ recipe, model: MODEL });
  } catch (e) {
    return res.status(500).json({ error: 'Card reading failed: ' + (e && e.message ? e.message : String(e)) });
  }
};
module.exports.config = { maxDuration: 60 };
