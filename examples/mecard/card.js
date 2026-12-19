const params = new Map();
for (const [key, value] of new URLSearchParams(location.search)) {
  const normalized = key.toUpperCase();
  const cleaned = value.replace(/[\r\n]/g, '').trim();
  if (cleaned) params.set(normalized, [...(params.get(normalized) ?? []), cleaned]);
}
const first = (...keys) => keys.map(key => params.get(key)?.[0]).find(Boolean) ?? '';
const escapeValue = value => value.replace(/[\\;:,]/g, '\\$&');
const name = first('NAME', 'N') || 'Example Person';
const title = first('TITLE');
const notes = [...new Set([title, ...['NOTE', 'NOTES'].flatMap(key => params.get(key) ?? [])].filter(Boolean))];

// N uses family,given order; an explicit N can supply the comma-separated form.
const nameParts = name.includes(',') ? name.split(',').map(part => part.trim()) : (() => {
  const parts = name.split(/\s+/);
  return parts.length > 1 ? [parts.pop(), parts.join(' ')] : parts;
})();
const fields = ['N:' + nameParts.map(escapeValue).join(',')];
document.querySelector('h1').textContent = nameParts.length > 1 ? [...nameParts].reverse().join(' ') : name;
document.title = document.querySelector('h1').textContent + ' | MeCard';

for (const [selector, value] of [['.title', title], ['.notes', notes.filter(note => note !== title).join('\n')]]) {
  const element = document.querySelector(selector);
  element.textContent = value;
  element.hidden = !value;
}

const contacts = document.querySelector('.contacts');
for (const [key, aliases] of [
  ['TEL', ['TEL', 'PHONE']], ['EMAIL', ['EMAIL']], ['URL', ['URL', 'WEBSITE']],
  ['ADR', ['ADR', 'ADDRESS']], ['BDAY', ['BDAY', 'BIRTHDAY']], ['SOUND', ['SOUND']]
]) {
  const values = aliases.flatMap(alias => params.get(alias) ?? []);
  for (const value of values) {
    fields.push(key + ':' + escapeValue(value));
    if (key === 'SOUND') continue;
    const line = document.createElement('div');
    let href;
    if (key === 'TEL') href = 'tel:' + value.replace(/[\s().-]/g, '');
    if (key === 'EMAIL') href = 'mailto:' + encodeURIComponent(value).replace(/%40/g, '@');
    if (key === 'URL') {
      try {
        const url = new URL(value);
        if (['https:', 'http:'].includes(url.protocol)) href = url.href;
      } catch { /* Display non-URL values as text. */ }
    }
    const content = document.createElement(href ? 'a' : 'span');
    content.textContent = value;
    if (href) content.href = href;
    line.append(content);
    contacts.append(line);
  }
}
for (const note of notes) fields.push('NOTE:' + escapeValue(note));

const canvas = document.querySelector('canvas');
try {
  qrcode.stringToBytes = s => Array.from(new TextEncoder().encode(s));
  const qr = qrcode(0, 'M');
  qr.addData('MECARD:' + fields.join(';') + ';;');
  qr.make();
  const size = qr.getModuleCount();
  const scale = 12;
  canvas.width = canvas.height = (size + 8) * scale;
  const ctx = canvas.getContext('2d');
  const toggle = canvas.parentElement;
  function drawCode(tinted) {
    toggle.setAttribute('aria-pressed', String(tinted));
    ctx.fillStyle = tinted ? '#eaf2ff' : '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = tinted ? '#142d50' : '#000';
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (qr.isDark(y, x)) ctx.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
      }
    }
  }
  drawCode(false);
  toggle.addEventListener('click', () => drawCode(toggle.getAttribute('aria-pressed') !== 'true'));
} catch {
  canvas.closest('figure').textContent = 'Unable to encode contact details.';
}
