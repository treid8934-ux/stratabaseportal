import { sb, q } from '../supabase.js';
import { esc, parseCSV, toast, showError, busy } from '../ui.js';

const COLUMNS = [
  'name', 'address', 'suburb', 'postcode', 'key_safe_location', 'key_safe_code',
  'strata_manager_name', 'strata_manager_phone', 'strata_manager_email',
  'emergency_info', 'site_rules', 'general_notes', 'history',
];
const EXAMPLES = [
  ['Harbour View', '12 Beach Rd', 'Brighton', '3186', 'Left of the bin room door, behind the downpipe', '4821',
   'Charlie', '0400 000 000', 'charlie@stratabase.com.au', 'Water shut-off in garage, bay 3. Power board in hallway cupboard.',
   'No parking in visitor bays. Quiet hours 9pm–7am.', 'Bins out Tuesday night. Committee chair: Jane, 0411 111 111.', 'Roof leak over unit 6 fixed March 2026.'],
  ['Elm Court', '4 Elm St', 'Hawthorn', '3122', 'Key safe on the meter box', '', '', '', '', '', '', '', ''],
];
const csvCell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const TEMPLATE = [COLUMNS, ...EXAMPLES].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

/** Download the CSV template (opens in Excel / Numbers / Google Sheets). */
export function downloadTemplate() {
  const blob = new Blob(['\uFEFF' + TEMPLATE], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'strata-base-properties-template.csv';
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/** Pick a CSV from the Properties page, then open the import screen with it loaded. */
export function pickImportFile(ctx) {
  const input = document.createElement('input');
  input.type = 'file'; input.accept = '.csv,text/csv';
  input.onchange = async () => {
    const f = input.files[0]; if (!f) return;
    try { sessionStorage.setItem('sbh-import', await f.text()); sessionStorage.setItem('sbh-import-name', f.name); } catch {}
    ctx.go('import');
  };
  input.click();
}

export async function renderImport(el, ctx) {
  el.innerHTML = `
    <div class="page-head"><div><a class="back" href="#/properties">← Properties</a><h1>Import properties</h1></div></div>
    <section class="card">
      <h2>1. Get your spreadsheet ready</h2>
      <p>Download the template, fill in one row per property in Excel, Numbers or Google Sheets, and save it as <b>CSV</b>. Only <b>name</b> and <b>address</b> are required. Leave any other column blank. Delete the two example rows before importing.</p>
      <button class="btn" id="dlTpl">⬇ Download template</button>
      <details class="cols"><summary>Column headings</summary><pre class="code-sample">${esc(COLUMNS.join(', '))}</pre></details>
    </section>
    <section class="card">
      <h2>2. Choose the file (or paste it)</h2>
      <input type="file" id="file" accept=".csv,text/csv">
      <textarea id="text" rows="6" placeholder="…or paste CSV here"></textarea>
      <label class="check"><input type="checkbox" id="skipDupes" checked> Skip rows whose address is already in the system</label>
      <div id="preview"></div>
      <div class="actions"><button class="btn primary" id="go" disabled>Import</button></div>
    </section>`;

  const text = el.querySelector('#text'), preview = el.querySelector('#preview'), goBtn = el.querySelector('#go');
  let rows = [];

  el.querySelector('#dlTpl').onclick = downloadTemplate;
  // A file chosen from the Properties page's Import menu.
  try {
    const pre = sessionStorage.getItem('sbh-import');
    if (pre) {
      text.value = pre;
      toast(`Loaded ${sessionStorage.getItem('sbh-import-name') || 'your file'}`);
      sessionStorage.removeItem('sbh-import'); sessionStorage.removeItem('sbh-import-name');
      setTimeout(check, 0);
    }
  } catch {}
  el.querySelector('#file').onchange = async (e) => { const f = e.target.files[0]; if (f) { text.value = await f.text(); check(); } };
  text.addEventListener('input', check);

  function check() {
    rows = parseCSV(text.value).filter((r) => r.name || r.address);
    const bad = rows.filter((r) => !r.name || !r.address).length;
    if (!rows.length) { preview.innerHTML = ''; goBtn.disabled = true; return; }
    preview.innerHTML = `<p><b>${rows.length}</b> propert${rows.length === 1 ? 'y' : 'ies'} found${bad ? ` · <span class="badge danger">${bad} missing a name or address — they'll be skipped</span>` : ''}.</p>
      <div class="table-wrap"><table class="tbl"><thead><tr><th>Name</th><th>Address</th><th>Suburb</th><th>Code?</th></tr></thead><tbody>
      ${rows.slice(0, 8).map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.address)}</td><td>${esc(r.suburb)}</td><td>${r.key_safe_code ? 'Yes' : '—'}</td></tr>`).join('')}
      </tbody></table></div>${rows.length > 8 ? `<p class="muted">…and ${rows.length - 8} more</p>` : ''}`;
    goBtn.disabled = false;
  }

  goBtn.onclick = async () => {
    busy(goBtn, true, 'Importing…');
    try {
      const existing = await q(sb.from('properties').select('address'));
      const seen = new Set(existing.map((p) => (p.address || '').toLowerCase().trim()));
      const skip = el.querySelector('#skipDupes').checked;
      let added = 0, skipped = 0;
      for (const r of rows) {
        if (!r.name || !r.address || (skip && seen.has(r.address.toLowerCase().trim()))) { skipped++; continue; }
        const v = {};
        for (const c of COLUMNS) if (c !== 'key_safe_code' && r[c]) v[c] = r[c];
        const p = await q(sb.from('properties').insert(v).select('id').single());
        if (r.key_safe_code) await q(sb.rpc('set_code', { p_property: p.id, p_code: r.key_safe_code }));
        seen.add(r.address.toLowerCase().trim());
        added++;
        goBtn.textContent = `Importing… ${added}`;
      }
      toast(`Imported ${added} propert${added === 1 ? 'y' : 'ies'}${skipped ? `, skipped ${skipped}` : ''}`);
      ctx.go('properties');
    } catch (err) { showError(err); busy(goBtn, false); }
  };
}
