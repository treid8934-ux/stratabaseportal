// Edit or delete a trade visit (travel / on-site time). Admins only.
import { sb, q } from './supabase.js';
import { esc, modal, toast, showError, busy, confirmBox, fmtDur } from './ui.js';

const pad = (n) => String(n).padStart(2, '0');
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

export function openVisitEdit(visit, onSaved) {
  const base = new Date(visit.en_route_at || visit.on_site_at || visit.created_at);
  const m = modal({ title: 'Edit visit', body: `<form id="vf">
    <p class="muted">${esc(visit.properties?.name || '')}${visit.trades?.business_name ? ` · ${esc(visit.trades.business_name)}` : ''}${visit.work_orders?.title ? ` · ${esc(visit.work_orders.title)}` : ''}</p>
    <label class="field"><span>Date</span><input type="date" name="date" value="${localDate(base)}" required></label>
    <div class="grid3">
      <label class="field"><span>Left</span><input type="time" name="left" value="${localTime(visit.en_route_at)}"></label>
      <label class="field"><span>Arrived</span><input type="time" name="arrived" value="${localTime(visit.on_site_at)}"></label>
      <label class="field"><span>Finished</span><input type="time" name="finished" value="${localTime(visit.done_at)}"></label>
    </div>
    <label class="field"><span>Hourly rate (AUD)</span><input type="number" name="rate" step="0.01" min="0" value="${visit.hourly_rate ?? ''}"></label>
    <p class="hint" id="vsum"></p>
    <div class="actions"><button type="button" class="btn danger ghost" id="vdel">Delete visit</button><button class="btn primary">Save</button></div>
  </form>` });
  const f = m.el.querySelector('#vf');
  const at = (t) => (t ? new Date(`${f.date.value}T${t}:00`) : null);
  const summary = () => {
    const l = at(f.left.value), a = at(f.arrived.value), d = at(f.finished.value);
    const parts = [];
    if (l && a) parts.push(`travel ${fmtDur(a - l)}`);
    if (a && d) parts.push(`on site ${fmtDur(d - a)}`);
    m.el.querySelector('#vsum').textContent = parts.length ? parts.join(' · ') : '';
  };
  f.addEventListener('input', summary); summary();

  f.onsubmit = async (e) => {
    e.preventDefault();
    const l = at(f.left.value), a = at(f.arrived.value), d = at(f.finished.value);
    if (!l && !a) { toast('Enter at least a Left or Arrived time.', 'error'); return; }
    if (l && a && a < l) { toast('Arrived can’t be before Left.', 'error'); return; }
    if (a && d && d < a) { toast('Finished can’t be before Arrived.', 'error'); return; }
    const b = f.querySelector('.primary'); busy(b, true);
    try {
      await q(sb.from('jobs').update({
        en_route_at: l?.toISOString() || null, on_site_at: a?.toISOString() || null, done_at: d?.toISOString() || null,
        hourly_rate: f.rate.value === '' ? null : Number(f.rate.value),
      }).eq('id', visit.id));
      m.close(); toast('Visit updated'); onSaved?.();
    } catch (err) { busy(b, false); showError(err); }
  };
  m.el.querySelector('#vdel').onclick = async () => {
    if (!(await confirmBox('Delete this visit? Its time is removed from the job and the time log.', { yes: 'Delete', danger: true }))) return;
    try { await q(sb.from('jobs').delete().eq('id', visit.id)); m.close(); toast('Visit deleted'); onSaved?.(); }
    catch (err) { showError(err); }
  };
}
