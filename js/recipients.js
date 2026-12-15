// Who at a trade a job can be sent to: the main contact on the trade's
// details, plus each active person under "People & logins".
import { esc } from './ui.js';

const digits = (s) => (s || '').replace(/[^\d+]/g, '');

/** [{ key, name, phone, email, main }] — key is 'main' or the person's member id. */
export function contactsFor(trade, members = []) {
  const list = [];
  let main = null;
  if (trade.contact_name || trade.phone || trade.email) {
    main = { key: 'main', name: trade.contact_name || trade.business_name, phone: trade.phone || '', email: (trade.email || '').toLowerCase(), main: true };
    list.push(main);
  }
  for (const m of members) {
    if (!m.active || m.trade_id !== trade.id) continue;
    // The main contact usually has a login too: show them once.
    if (main && m.email === main.email && (!m.phone || !main.phone || digits(m.phone) === digits(main.phone))) {
      main.phone = main.phone || m.phone || '';
      continue;
    }
    list.push({ key: m.id, name: m.full_name || m.email, phone: m.phone || '', email: m.email, main: false });
  }
  return list;
}

/** Tick boxes for choosing who gets it. keys = who starts ticked (null = everyone). */
export function recipientPicker(contacts, keys = null) {
  if (!contacts.length) return '<p class="hint">No contact details for this trade yet. Add them on the trade\'s page.</p>';
  return `<fieldset class="send-to"><legend>Send to</legend>
    ${contacts.map((c) => `<label class="check"><input type="checkbox" name="send_to" value="${esc(c.key)}" ${!keys || keys.includes(c.key) ? 'checked' : ''}>
      <span><b>${esc(c.name)}</b>${c.main ? ' <span class="badge muted">Main contact</span>' : ''}
      <span class="muted send-to-info">${esc([c.phone || 'no mobile', c.email || 'no email'].join(' · '))}</span></span></label>`).join('')}
  </fieldset>`;
}

export const pickedKeys = (root) => [...root.querySelectorAll('[name=send_to]:checked')].map((i) => i.value);

/** "Rob", "Rob and Monk", "Rob, Monk and Pete" */
export function firstNames(contacts) {
  const n = contacts.map((c) => c.name.split(' ')[0]).filter((x) => x && !x.includes('@'));
  if (!n.length) return 'there';
  return n.length === 1 ? n[0] : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}

export const smsLink = (phone, text) => `sms:${digits(phone)}?&body=${encodeURIComponent(text)}`;
