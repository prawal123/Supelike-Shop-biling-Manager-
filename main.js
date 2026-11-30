import './style.css';
import JsBarcode from 'jsbarcode';
import { Capacitor } from '@capacitor/core';
import { Share } from '@capacitor/share';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const round2 = n => Math.round((Number(n) || 0) * 100) / 100;
const money = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const pad = n => String(n).padStart(2, '0');
// Local date (the old UTC version gave the wrong day before 5:30 AM in India)
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const native = Capacitor.isNativePlatform();
const SHOP = 'SUPELIKE STUDIOS';

/* ---------- database ---------- */
const DB_KEY = 'supelike_db_v2', OLD_KEY = 'supelike_db';
const blank = () => ({ products: [], sales: [], expenses: [], customers: [], payments: [], billSeq: 0 });
function normalize(d) {
  const o = Object.assign(blank(), d);
  for (const k of ['products', 'sales', 'expenses', 'customers', 'payments']) if (!Array.isArray(o[k])) o[k] = [];
  o.billSeq = Math.max(Number(o.billSeq) || 0, o.sales.length);
  return o;
}
function load() {
  for (const k of [DB_KEY, OLD_KEY]) {
    try { const d = JSON.parse(localStorage.getItem(k) || 'null'); if (d && typeof d === 'object') return normalize(d); } catch { /* try next */ }
  }
  return normalize({});
}
let db = load();
function save() {
  try { localStorage.setItem(DB_KEY, JSON.stringify(db)); return true; }
  catch { toast('Storage full! Export a backup and remove product photos.'); return false; }
}
const prod = id => db.products.find(p => String(p.id) === String(id));
const isLive = s => !s.voided;
const sum = a => a.reduce((n, x) => n + Number(x.total ?? x.amount ?? 0), 0);
function toast(m) { const t = $('#toast'); if (!t) return; t.textContent = m; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2400); }

/* ---------- state ---------- */
let tab = 'dashboard', editId = null, photo = '', filter = 'all', query = '';
let histKind = 'bills', histRange = 'all', histQuery = '';
let cart = [], scannerStream = null, scanLoop = null, scanBusy = false, lastCode = '', lastCodeAt = 0;

/* ---------- modal ---------- */
function openModal(html) {
  closeModal();
  const m = document.createElement('div');
  m.id = 'modal'; m.className = 'modal';
  m.innerHTML = `<div class="sheet">${html}</div>`;
  m.addEventListener('click', e => { if (e.target === m) closeModal(); });
  document.body.append(m);
  return m;
}
const closeModal = () => $('#modal')?.remove();

/* ---------- shell ---------- */
const NAV = [['dashboard', '⌂', 'Home'], ['sales', '▣', 'POS'], ['add', '＋', 'Add'], ['stock', '▦', 'Stock'], ['history', '◷', 'History']];
function shell() {
  $('#app').innerHTML = `<header><div class="logo">S</div><div class="brand"><b>supelike studios</b><small>SHOP MANAGER · POS</small></div><button id="backup" class="backup">Backup ▾</button><input id="restore" type="file" accept=".json,application/json" hidden></header><main id="view"></main><nav>${NAV.map(([k, i, l]) => `<button data-tab="${k}"><span>${i}</span>${l}</button>`).join('')}</nav><div id="toast" class="toast"></div>`;
  $$('[data-tab]').forEach(b => b.onclick = () => { tab = b.dataset.tab; if (tab === 'add') editId = null; render(); window.scrollTo(0, 0); });
  $('#backup').onclick = backupMenu;
  $('#restore').onchange = restoreFile;
  render();
}
function render() {
  if (tab !== 'sales') stopScanner();
  $$('[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  ({ dashboard, sales: pos, add: addView, stock: stockView, history: historyView }[tab] || dashboard)($('#view'));
}
const heading = (title, sub = '') => `<div class="heading"><small>SUPELIKE SHOP MANAGER</small><h1>${title}</h1><p>${sub}</p></div>`;

/* ---------- dashboard ---------- */
function dueGroups() {
  const map = new Map();
  for (const s of db.sales.filter(isLive)) {
    const due = round2(s.due);
    if (due <= 0.005) continue;
    const name = s.customer || 'Walk-in', phone = s.phone || '', key = phone + '|' + name.toLowerCase();
    const g = map.get(key) || { key, name, phone, due: 0, bills: [] };
    g.due = round2(g.due + due); g.bills.push(s); map.set(key, g);
  }
  return [...map.values()].sort((a, b) => b.due - a.due);
}
const totalDue = () => round2(dueGroups().reduce((n, g) => n + g.due, 0));

function dashboard(v) {
  const month = today().slice(0, 7), live = db.sales.filter(isLive);
  const ms = live.filter(s => s.date?.startsWith(month)), ts = live.filter(s => s.date === today());
  const expense = sum(db.expenses.filter(e => e.date?.startsWith(month)));
  const profit = ms.reduce((n, s) => n + Number(s.profit || 0), 0);
  const split = ['Cash', 'UPI', 'Card', 'Credit', 'Other'].map(m => [m, sum(ts.filter(s => (s.payment || 'Cash') === m))]).filter(x => x[1] > 0);
  const low = db.products.filter(p => Number(p.qty) <= Number(p.low ?? 3)).slice(0, 8);
  v.innerHTML = `${heading('Dashboard', 'Live business overview')}
  <section class="hero"><small>SALES THIS MONTH</small><h1>${money(sum(ms))}</h1><p>Estimated profit after expenses <b>${money(profit - expense)}</b></p></section>
  <div class="gridmetrics">
    <div class="metric"><small>Today's sales</small><b>${money(sum(ts))}</b></div>
    <div class="metric"><small>Today's bills</small><b>${ts.length}</b></div>
    <div class="metric"><small>Pending dues (udhar)</small><b class="${totalDue() ? 'warn' : ''}">${money(totalDue())}</b></div>
    <div class="metric"><small>Month expenses</small><b>${money(expense)}</b></div>
    <div class="metric"><small>Stock units</small><b>${db.products.reduce((n, p) => n + Number(p.qty || 0), 0)}</b></div>
    <div class="metric"><small>Products</small><b>${db.products.length}</b></div>
  </div>
  ${split.length ? `<h2>Today by payment</h2><div class="list">${split.map(([m, t]) => `<div class="row"><b>${m}</b><span>${money(t)}</span></div>`).join('')}</div>` : ''}
  <h2>Low stock</h2><div class="list">${low.map(p => `<div class="row"><b>${esc(p.name)} ${esc(p.size || '')}</b><span class="warn">${p.qty} left</span></div>`).join('') || '<div class="empty">No low-stock items.</div>'}</div>
  <button class="primary" id="startpos">Start billing</button>`;
  $('#startpos').onclick = () => { tab = 'sales'; render(); };
}

/* ---------- products ---------- */
const autoBarcode = id => '2' + String(id).padStart(12, '0');
const compress = file => new Promise((res, rej) => {
  const img = new Image(), url = URL.createObjectURL(file);
  img.onload = () => {
    const k = Math.min(1, 480 / Math.max(img.width, img.height)), c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.72));
  };
  img.onerror = () => rej(new Error('bad image')); img.src = url;
});

function addView(v) {
  const p = editId == null ? null : prod(editId);
  photo = p?.image || '';
  const id = p?.id ?? Math.max(0, ...db.products.map(x => Number(x.id) || 0)) + 1;
  v.innerHTML = `${heading(p ? 'Edit product' : 'Add product', 'Product details and barcode')}
  <section class="panel"><div class="photo-row"><div class="photo" id="photo">${photo ? `<img src="${photo}">` : '▦'}</div><label class="upload">Choose photo<input type="file" id="photoInput" accept="image/*" hidden></label></div>
  <form id="pf">
    <label>Product name *</label><input id="name" class="field" required maxlength="100" value="${esc(p?.name || '')}">
    <div class="two"><div><label>Product ID</label><input class="field" readonly value="${id}"></div><div><label>Size / variant</label><input id="size" class="field" value="${esc(p?.size || '')}"></div></div>
    <div class="two"><div><label>Stock quantity *</label><input id="qty" class="field" type="number" min="0" value="${p?.qty ?? 1}" required></div><div><label>Low-stock alert</label><input id="low" class="field" type="number" min="0" value="${p?.low ?? 3}"></div></div>
    <div class="two"><div><label>Cost price ₹ *</label><input id="cost" class="field" type="number" min="0" step=".01" value="${p?.cost ?? ''}" required></div><div><label>Selling price ₹ *</label><input id="price" class="field" type="number" min="0" step=".01" value="${p?.price ?? ''}" required></div></div>
    <label>Tax % (informational)</label><input id="tax" class="field" type="number" min="0" max="100" value="${p?.tax ?? 0}">
    <label>Barcode number</label><input id="barcode" class="field" value="${esc(p?.barcode || '')}" placeholder="Leave empty to auto-generate">
    <div class="barcode-box"><svg id="barcodePreview"></svg><button type="button" class="secondary" id="gen">Generate barcode</button><button type="button" class="secondary" id="printlabel">Print label</button></div>
    <button class="primary">${p ? 'Save changes' : 'Save product'}</button>
    ${p ? '<button type="button" class="danger" id="del">Delete product</button>' : ''}
  </form></section>`;

  $('#photoInput').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { photo = await compress(f); $('#photo').innerHTML = `<img src="${photo}">`; } catch { toast('Could not read that image'); }
  };
  const draw = () => { const val = $('#barcode').value.trim(); if (val) try { JsBarcode('#barcodePreview', val, { format: 'CODE128', displayValue: true, height: 50, margin: 5 }); } catch { /* invalid */ } };
  $('#barcode').oninput = draw; draw();
  $('#gen').onclick = () => { $('#barcode').value = p?.barcode || autoBarcode(id); draw(); toast('Barcode generated'); };
  $('#printlabel').onclick = () => printLabel($('#name').value || p?.name, $('#size').value, $('#barcode').value.trim() || autoBarcode(id));

  $('#pf').onsubmit = e => {
    e.preventDefault();
    const item = {
      id: Number(id), name: $('#name').value.trim(), qty: Number($('#qty').value), low: Number($('#low').value || 3),
      cost: Number($('#cost').value), price: Number($('#price').value), tax: Number($('#tax').value || 0),
      size: $('#size').value.trim(), image: photo, barcode: $('#barcode').value.trim() || autoBarcode(id)
    };
    if (!item.name || !(item.qty >= 0) || !(item.cost >= 0) || !(item.price >= 0)) return toast('Check product details');
    if (db.products.some(x => x.barcode && x.barcode === item.barcode && Number(x.id) !== item.id)) return toast('This barcode is already used by another product');
    if (p) Object.assign(p, item); else db.products.push(item);
    if (save()) { editId = null; tab = 'stock'; render(); toast('Product saved'); }
  };
  if (p) $('#del').onclick = () => {
    if (confirm('Delete this product? Sales history remains.')) { db.products = db.products.filter(x => Number(x.id) !== Number(id)); save(); editId = null; tab = 'stock'; render(); }
  };
}

function stockView(v) {
  const a = db.products
    .filter(p => (p.name + ' ' + p.id + ' ' + (p.size || '') + ' ' + (p.barcode || '')).toLowerCase().includes(query.toLowerCase()))
    .filter(p => filter === 'all' || (filter === 'in' && p.qty > p.low) || (filter === 'low' && p.qty > 0 && p.qty <= p.low) || (filter === 'out' && p.qty <= 0));
  v.innerHTML = `${heading('Stock', 'Search, edit and manage products')}
  <div class="summary"><small>INVENTORY COST</small><h2>${money(db.products.reduce((n, p) => n + Number(p.qty || 0) * Number(p.cost || 0), 0))}</h2><small>${db.products.length} products · ${db.products.reduce((n, p) => n + Number(p.qty || 0), 0)} units</small></div>
  <input class="field" id="search" placeholder="Search name, ID, barcode, size" value="${esc(query)}">
  <div class="chips">${[['all', 'All'], ['in', 'In stock'], ['low', 'Low'], ['out', 'Out']].map(([k, l]) => `<button class="chip ${filter === k ? 'chosen' : ''}" data-filter="${k}">${l}</button>`).join('')}</div>
  <div class="list">${a.map(p => `<article class="product-row"><div class="thumb">${p.image ? `<img src="${p.image}">` : '▦'}</div><div class="info"><small>#${p.id} · ${esc(p.size || '')}</small><b>${esc(p.name)}</b><small>${money(p.price)} · ${esc(p.barcode || 'No barcode')}</small></div><div class="qty">${p.qty}<small>${p.qty <= 0 ? 'OUT' : p.qty <= p.low ? 'LOW' : 'OK'}</small></div><button class="edit" data-edit="${p.id}">Edit</button></article>`).join('') || '<div class="empty">No products found.</div>'}</div>
  <button class="primary" id="new">＋ Add product</button>`;
  $('#search').oninput = e => { query = e.target.value; stockView(v); const s = $('#search'); s.focus(); s.setSelectionRange(query.length, query.length); };
  $$('[data-filter]').forEach(b => b.onclick = () => { filter = b.dataset.filter; stockView(v); });
  $$('[data-edit]').forEach(b => b.onclick = () => { editId = Number(b.dataset.edit); tab = 'add'; render(); window.scrollTo(0, 0); });
  $('#new').onclick = () => { editId = null; tab = 'add'; render(); };
}

/* ---------- POS ---------- */
function pos(v) {
  v.innerHTML = `${heading('Point of Sale', 'Scan products continuously and complete bills')}
  <section class="panel scanner-panel"><div class="scanner-head"><div><b>Camera scanner</b><small id="scannerStatus">Ready to start</small></div><button id="scanToggle" class="primary small">Start scanner</button></div>
    <video id="video" autoplay playsinline muted></video>
    <div class="scanner-controls"><button class="secondary" id="scanManual">Manual barcode / product search</button></div>
    <div id="manualArea" hidden><input class="field" id="manualCode" placeholder="Barcode, product name or ID"><button class="primary" id="manualAdd">Add to bill</button></div></section>
  <section class="panel"><h2>Cart <span id="cartCount"></span></h2><div id="cartList"></div>
    <div class="two"><div><label>Discount ₹</label><input class="field" id="discount" type="number" inputmode="decimal" min="0" step=".01" value="${esc(pos.discount || 0)}"></div><div><label>Customer name</label><input class="field" id="customer" list="custList" placeholder="Walk-in customer" value="${esc(pos.customer || '')}"><datalist id="custList">${db.customers.map(c => `<option value="${esc(c.name)}">`).join('')}</datalist></div></div>
    <label>Phone (optional)</label><input class="field" id="phone" inputmode="tel" placeholder="Customer phone" value="${esc(pos.phone || '')}">
    <label>Payment</label><select class="field" id="payment">${['Cash', 'UPI', 'Card', 'Credit', 'Other'].map(m => `<option ${pos.payment === m ? 'selected' : ''}>${m}</option>`).join('')}</select>
    <div id="creditBox" hidden><label>Amount received now ₹ (rest becomes udhar)</label><input class="field" id="received" type="number" inputmode="decimal" min="0" step=".01" value="${esc(pos.received || 0)}"></div>
    <div class="totals"><div><span>Subtotal</span><b id="subtotal"></b></div><div><span>Discount</span><b id="discShow"></b></div><div class="grand"><span>Total</span><b id="grand"></b></div><div id="dueRow" hidden><span>Due (udhar)</span><b id="dueShow" class="warn"></b></div></div>
    <button class="primary" id="complete">Complete bill & update stock</button><button class="secondary" id="clearCart">Clear cart</button></section>
  <section class="panel"><h2>Quick search</h2><input class="field" id="quickSearch" placeholder="Search product / barcode"><div id="searchResults"></div></section>`;

  $('#scanToggle').onclick = () => scannerStream ? stopScanner() : startScanner();
  $('#scanManual').onclick = () => { $('#manualArea').hidden = !$('#manualArea').hidden; $('#manualCode').focus(); };
  $('#manualAdd').onclick = () => addCode($('#manualCode').value);
  $('#manualCode').onkeydown = e => { if (e.key === 'Enter') addCode(e.target.value); };
  $('#clearCart').onclick = () => { if (!cart.length || confirm('Clear the whole cart?')) { cart = []; refreshCart(); } };
  ['discount', 'received', 'payment'].forEach(id => $('#' + id).oninput = refreshCart);
  $('#customer').onchange = e => { const c = db.customers.find(c => c.name === e.target.value); if (c && !$('#phone').value) $('#phone').value = c.phone || ''; refreshCart(); };
  $('#phone').oninput = refreshCart;
  $('#complete').onclick = completeBill;
  $('#quickSearch').oninput = searchProducts;
  $('#cartList').onclick = e => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    const x = cart.find(y => String(y.productId) === b.dataset.id), p = x && prod(x.productId); if (!x) return;
    if (b.dataset.act === 'minus') { if (x.qty > 1) x.qty--; else cart = cart.filter(y => y !== x); }
    else if (b.dataset.act === 'plus') { if (p && x.qty < p.qty) x.qty++; else toast('Stock limit reached'); }
    else cart = cart.filter(y => y !== x);
    refreshCart();
  };
  $('#searchResults').onclick = e => { const b = e.target.closest('[data-add]'); if (b) addProduct(Number(b.dataset.add)); };
  refreshCart();
}
pos.discount = 0; pos.customer = ''; pos.phone = ''; pos.payment = 'Cash'; pos.received = 0;

function searchProducts() {
  const q = $('#quickSearch').value.toLowerCase().trim();
  const r = q ? db.products.filter(p => (p.name + ' ' + p.id + ' ' + (p.size || '') + ' ' + (p.barcode || '')).toLowerCase().includes(q)).slice(0, 12) : [];
  $('#searchResults').innerHTML = r.map(p => `<div class="search-result"><span>${esc(p.name)} ${esc(p.size || '')} · ${p.qty} available · ${money(p.price)}</span><button data-add="${p.id}" ${p.qty <= 0 ? 'disabled' : ''}>Add</button></div>`).join('');
}
function addCode(code) {
  const c = String(code).trim(); if (!c) return;
  let p = db.products.find(p => String(p.barcode || '') === c) || db.products.find(p => String(p.id) === c);
  if (!p) {
    const m = db.products.filter(p => p.name.toLowerCase().includes(c.toLowerCase()));
    if (m.length === 1) p = m[0];
    else if (m.length > 1) { $('#quickSearch').value = c; searchProducts(); return toast('Several matches — pick from Quick search'); }
  }
  if (!p) return toast('Product not found');
  addProduct(p.id);
  const mc = $('#manualCode'); if (mc) mc.value = '';
}
function addProduct(id) {
  const p = prod(id); if (!p) return;
  if (p.qty <= 0) return toast('Out of stock');
  const line = cart.find(x => x.productId === p.id);
  if (line) { if (line.qty >= p.qty) return toast('Not enough stock'); line.qty++; }
  else cart.push({ productId: p.id, name: p.name, size: p.size, price: Number(p.price), cost: Number(p.cost), qty: 1 });
  refreshCart();
}
function cartTotals() {
  const subtotal = round2(cart.reduce((n, x) => n + x.qty * x.price, 0));
  const discount = round2(Math.min(subtotal, Math.max(0, Number($('#discount')?.value || 0))));
  const grand = round2(subtotal - discount), credit = $('#payment')?.value === 'Credit';
  const paid = credit ? round2(Math.min(grand, Math.max(0, Number($('#received')?.value || 0)))) : grand;
  return { subtotal, discount, grand, credit, paid, due: round2(grand - paid) };
}
function refreshCart() {
  if (!$('#cartList')) return;
  $('#cartList').innerHTML = cart.map(x => `<div class="cart-row"><div><b>${esc(x.name)} ${esc(x.size || '')}</b><small>${money(x.price)} each</small></div><div class="cartqty"><button data-act="minus" data-id="${x.productId}">−</button><b>${x.qty}</b><button data-act="plus" data-id="${x.productId}">+</button></div><b>${money(x.qty * x.price)}</b><button data-act="remove" data-id="${x.productId}" class="remove">×</button></div>`).join('') || '<div class="empty">Scan or add products to begin.</div>';
  const t = cartTotals();
  $('#creditBox').hidden = !t.credit; $('#dueRow').hidden = !t.credit;
  $('#cartCount').textContent = `(${cart.reduce((n, x) => n + x.qty, 0)} items)`;
  $('#subtotal').textContent = money(t.subtotal); $('#discShow').textContent = money(t.discount);
  $('#grand').textContent = money(t.grand); $('#dueShow').textContent = money(t.due);
  $('#complete').disabled = !cart.length;
  Object.assign(pos, { discount: $('#discount').value, customer: $('#customer').value, phone: $('#phone').value, payment: $('#payment').value, received: $('#received').value });
}

/* ---------- barcode scanner ---------- */
async function startScanner() {
  const video = $('#video'), status = $('#scannerStatus');
  try {
    if (!('BarcodeDetector' in window)) { status.textContent = 'Barcode detection not supported on this device. Use manual search.'; return toast('Use manual product search'); }
    scannerStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    video.srcObject = scannerStream; video.style.display = 'block'; await video.play();
    const detector = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'qr_code', 'upc_a', 'upc_e', 'itf'] });
    status.textContent = 'Scanner active — keep scanning';
    scanLoop = setInterval(async () => {
      if (scanBusy || !scannerStream) return;
      scanBusy = true;
      try {
        const codes = await detector.detect(video);
        if (codes.length) {
          const val = codes[0].rawValue, now = Date.now();
          // ignore the same barcode seen again within 2 seconds (prevents double-adding)
          if (val !== lastCode || now - lastCodeAt > 2000) { lastCode = val; addCode(val); navigator.vibrate?.(60); status.textContent = 'Scanned ' + val + ' · Ready for next scan'; }
          lastCodeAt = now;
        }
      } catch { /* frame not ready */ } finally { scanBusy = false; }
    }, 250);
    $('#scanToggle').textContent = 'Stop scanner';
  } catch (err) { stopScanner(); const s = $('#scannerStatus'); if (s) s.textContent = 'Camera unavailable: ' + (err.message || 'permission needed'); toast('Allow camera permission'); }
}
function stopScanner() {
  if (scanLoop) clearInterval(scanLoop); scanLoop = null;
  if (scannerStream) { scannerStream.getTracks().forEach(t => t.stop()); scannerStream = null; }
  const video = $('#video'); if (video) { video.srcObject = null; video.style.display = 'none'; }
  if ($('#scanToggle')) $('#scanToggle').textContent = 'Start scanner';
}

/* ---------- billing ---------- */
function completeBill() {
  if (!cart.length) return;
  for (const x of cart) { const p = prod(x.productId); if (!p || p.qty < x.qty) return toast('Stock changed — check cart'); }
  const t = cartTotals(), customer = $('#customer').value.trim(), phone = $('#phone').value.trim(), payment = $('#payment').value;
  if (t.credit && t.due > 0 && !customer) return toast('Enter customer name for credit (udhar) bills');
  const items = cart.map(x => ({ ...x, total: round2(x.qty * x.price), profit: round2(x.qty * (x.price - x.cost)) }));
  const billNo = 'INV-' + new Date().getFullYear() + '-' + String(++db.billSeq).padStart(5, '0');
  const record = {
    id: Date.now(), billNo, date: today(), items, productName: items.map(x => x.name).join(', '), qty: items.reduce((n, x) => n + x.qty, 0),
    subtotal: t.subtotal, discount: t.discount, total: t.grand, profit: round2(items.reduce((n, x) => n + x.profit, 0) - t.discount),
    customer: customer || 'Walk-in', phone, payment, paid: t.paid, due: t.due, unitCost: 0, finalized: true
  };
  items.forEach(x => { prod(x.productId).qty -= x.qty; });
  db.sales.push(record);
  if (customer && !db.customers.some(c => c.name === customer && c.phone === phone)) db.customers.push({ id: 'CUST-' + String(db.customers.length + 1).padStart(3, '0'), name: customer, phone });
  save();
  cart = []; Object.assign(pos, { discount: 0, customer: '', phone: '', payment: 'Cash', received: 0 });
  stopScanner(); tab = 'history'; histKind = 'bills'; render();
  showReceipt(record); toast('Bill completed. Stock and reports updated.');
}

function receiptItems(s) { return s.items || [{ name: s.productName, qty: s.qty, price: s.total / (s.qty || 1), total: s.total }]; }
function receiptText(s) {
  const L = [SHOP, 'Invoice ' + (s.billNo || s.id), s.date, '------------------------'];
  receiptItems(s).forEach(x => L.push(`${x.name} × ${x.qty} = ${money(x.total)}`));
  L.push('------------------------', 'Subtotal: ' + money(s.subtotal ?? s.total));
  if (s.discount) L.push('Discount: -' + money(s.discount));
  L.push('TOTAL: ' + money(s.total));
  if (round2(s.due) > 0) L.push('Paid: ' + money(s.paid || 0), 'Due: ' + money(s.due));
  L.push('Customer: ' + (s.customer || 'Walk-in'), 'Payment: ' + (s.payment || ''), 'Thank you!');
  return L.join('\n');
}
function showReceipt(s) {
  if (!s) return;
  const m = openModal(`<div class="receipt"><h2>${SHOP}</h2><p class="c">Invoice ${esc(s.billNo || s.id)}<br>${esc(s.date)}</p>${s.voided ? '<p class="c void-mark">VOIDED</p>' : ''}<hr>
    ${receiptItems(s).map(x => `<div class="rrow"><span>${esc(x.name)} × ${x.qty}</span><span>${money(x.total)}</span></div>`).join('')}<hr>
    <div class="rrow"><span>Subtotal</span><span>${money(s.subtotal ?? s.total)}</span></div>
    <div class="rrow"><span>Discount</span><span>${money(s.discount || 0)}</span></div>
    <div class="rrow big"><span>TOTAL</span><span>${money(s.total)}</span></div>
    ${round2(s.due) > 0 ? `<div class="rrow"><span>Paid</span><span>${money(s.paid || 0)}</span></div><div class="rrow"><span>Due (udhar)</span><span>${money(s.due)}</span></div>` : ''}
    <p>Customer: ${esc(s.customer || 'Walk-in')}${s.phone ? ' · ' + esc(s.phone) : ''}<br>Payment: ${esc(s.payment || '')}</p><p class="c">Thank you!</p></div>
    <div class="no-print"><button class="primary" id="rShare">Share receipt (WhatsApp etc.)</button>${native ? '' : '<button class="secondary" id="rPrint">Print / Save as PDF</button>'}<button class="secondary" id="rClose">Close</button></div>`);
  m.querySelector('#rShare').onclick = () => shareText('Invoice ' + (s.billNo || s.id), receiptText(s));
  const pr = m.querySelector('#rPrint'); if (pr) pr.onclick = () => window.print();
  m.querySelector('#rClose').onclick = closeModal;
}
async function shareText(title, text) {
  try {
    if (native || navigator.share) await Share.share({ title, text, dialogTitle: title });
    else { await navigator.clipboard.writeText(text); toast('Receipt copied to clipboard'); }
  } catch (e) { if (!/cancel/i.test(String(e?.message || e))) toast('Could not share'); }
}
function printLabel(name, size, code) {
  if (!code) return toast('Enter or generate a barcode first');
  const m = openModal(`<div class="receipt label"><h3>${esc(name || '')} ${esc(size || '')}</h3><svg id="labelBc"></svg></div><div class="no-print">${native ? '<p class="muted c">Printing labels needs a browser/PC. Use Backup to move data, or print from the web version.</p>' : '<button class="primary" id="lPrint">Print label</button>'}<button class="secondary" id="lClose">Close</button></div>`);
  try { JsBarcode(m.querySelector('#labelBc'), code, { format: 'CODE128', displayValue: true, height: 60 }); } catch { closeModal(); return toast('Invalid barcode value'); }
  const pb = m.querySelector('#lPrint'); if (pb) pb.onclick = () => window.print();
  m.querySelector('#lClose').onclick = closeModal;
}

/* ---------- history, dues, expenses ---------- */
function inRange(date) { return histRange === 'all' || (histRange === 'today' && date === today()) || (histRange === 'month' && String(date).startsWith(today().slice(0, 7))); }
function historyView(v) {
  const tools = histKind === 'bills'
    ? `<input class="field" id="hq" placeholder="Search bill no, customer, phone" value="${esc(histQuery)}"><div class="chips">${[['all', 'All time'], ['today', 'Today'], ['month', 'This month']].map(([k, l]) => `<button class="chip ${histRange === k ? 'chosen' : ''}" data-range="${k}">${l}</button>`).join('')}</div>`
    : histKind === 'expenses'
      ? `<section class="panel"><h2>Add expense</h2><div class="two"><div><label>Name</label><input class="field" id="exName" placeholder="Rent, tea, transport…"></div><div><label>Amount ₹</label><input class="field" id="exAmt" type="number" inputmode="decimal" min="0" step=".01"></div></div><button class="primary" id="exAdd">Add expense</button></section>` : '';
  v.innerHTML = `${heading('History', 'Bills, dues and expenses')}<div class="chips">${[['bills', 'Bills'], ['dues', 'Dues'], ['expenses', 'Expenses']].map(([k, l]) => `<button class="chip ${histKind === k ? 'chosen' : ''}" data-kind="${k}">${l}</button>`).join('')}</div>${tools}<div class="list" id="hist"></div>`;
  $$('[data-kind]').forEach(b => b.onclick = () => { histKind = b.dataset.kind; historyView(v); });
  $$('[data-range]').forEach(b => b.onclick = () => { histRange = b.dataset.range; historyView(v); });
  const hq = $('#hq'); if (hq) hq.oninput = e => { histQuery = e.target.value; fillHist(); };
  const ea = $('#exAdd'); if (ea) ea.onclick = () => {
    const name = $('#exName').value.trim(), amount = round2($('#exAmt').value);
    if (!name || !(amount > 0)) return toast('Enter expense name and amount');
    db.expenses.push({ id: Date.now(), name, amount, date: today() }); save(); historyView(v); toast('Expense added');
  };
  $('#hist').onclick = histClick;
  fillHist();
}
function fillHist() {
  const el = $('#hist'); if (!el) return;
  if (histKind === 'bills') {
    const q = histQuery.toLowerCase().trim();
    const rows = db.sales.filter(s => inRange(s.date) && (!q || [s.billNo, s.customer, s.phone, s.productName].join(' ').toLowerCase().includes(q))).sort((a, b) => Number(b.id) - Number(a.id));
    el.innerHTML = rows.map(s => `<article class="billrow ${s.voided ? 'is-void' : ''}"><div><b>${esc(s.billNo || 'Sale #' + s.id)} ${s.voided ? '<span class="badge bad">VOID</span>' : ''}${round2(s.due) > 0 && !s.voided ? '<span class="badge warnb">DUE ' + money(s.due) + '</span>' : ''}</b><small>${esc(s.date)} · ${esc(s.customer || 'Walk-in')} · ${esc(s.payment || '')}</small><small>${receiptItems(s).map(x => `${esc(x.name)} ×${x.qty}`).join(', ')}</small></div><div><b>${money(s.total)}</b><button class="secondary small" data-receipt="${s.id}">Receipt</button>${s.finalized && !s.voided ? `<button class="danger small" data-void="${s.id}">Void & restore</button>` : ''}</div></article>`).join('') || '<div class="empty">No bills found.</div>';
  } else if (histKind === 'dues') {
    const g = dueGroups();
    el.innerHTML = (g.length ? `<div class="row"><b>Total pending</b><span class="warn">${money(totalDue())}</span></div>` : '') + (g.map(x => `<div class="row"><div style="flex:1"><b>${esc(x.name)}</b><small class="muted">${esc(x.phone || 'No phone')} · ${x.bills.length} bill(s)</small></div><b class="warn">${money(x.due)}</b><button class="edit" data-pay="${esc(x.key)}">Receive</button></div>`).join('') || '<div class="empty">No pending dues 🎉</div>');
  } else {
    el.innerHTML = db.expenses.slice().reverse().map(e => `<div class="row"><div style="flex:1"><b>${esc(e.name)}</b><small class="muted">${esc(e.date || '')}</small></div><span>${money(e.amount)}</span><button class="remove" data-delexp="${e.id}">×</button></div>`).join('') || '<div class="empty">No expenses</div>';
  }
}
function histClick(e) {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.receipt) showReceipt(db.sales.find(s => String(s.id) === b.dataset.receipt));
  else if (b.dataset.void) voidBill(Number(b.dataset.void));
  else if (b.dataset.pay) payModal(b.dataset.pay);
  else if (b.dataset.delexp && confirm('Delete this expense?')) { db.expenses = db.expenses.filter(x => String(x.id) !== b.dataset.delexp); save(); fillHist(); }
}
function voidBill(id) {
  const s = db.sales.find(s => s.id === id); if (!s || s.voided) return;
  const warn = round2(s.paid) > 0 && round2(s.due) > 0 ? '\nNote: money already received on this credit bill must be refunded manually.' : '';
  if (!confirm('Void this bill and restore stock? This cannot be undone.' + warn)) return;
  if (s.items) s.items.forEach(x => { const p = prod(x.productId); if (p) p.qty += x.qty; });
  else { const p = prod(s.productId); if (p) p.qty += s.qty; }
  s.finalized = false; s.voided = true; s.voidedOn = today(); save(); historyView($('#view')); toast('Bill voided and stock restored');
}
function payModal(key) {
  const g = dueGroups().find(x => x.key === key); if (!g) return;
  const m = openModal(`<h3>Receive payment</h3><p><b>${esc(g.name)}</b> owes ${money(g.due)}</p><label>Amount received ₹</label><input id="payAmt" class="field" type="number" inputmode="decimal" min="0" step=".01" value="${g.due}"><button class="primary" id="payOk">Save payment</button><button class="secondary" id="payNo">Cancel</button>`);
  m.querySelector('#payNo').onclick = closeModal;
  m.querySelector('#payOk').onclick = () => {
    let amt = round2(m.querySelector('#payAmt').value);
    if (!(amt > 0)) return toast('Enter an amount');
    amt = Math.min(amt, g.due);
    let left = amt; const billNos = [];
    for (const s of g.bills.slice().sort((a, b) => a.id - b.id)) {   // oldest bill first
      if (left <= 0) break;
      const use = Math.min(left, round2(s.due));
      s.paid = round2((s.paid || 0) + use); s.due = round2(s.due - use); left = round2(left - use); billNos.push(s.billNo || s.id);
    }
    db.payments.push({ id: Date.now(), date: today(), customer: g.name, phone: g.phone, amount: amt, bills: billNos });
    save(); closeModal(); historyView($('#view')); toast('Payment of ' + money(amt) + ' saved');
  };
}

/* ---------- backup / restore ---------- */
function backupMenu() {
  if ($('.menu')) return $('.menu').remove();
  const m = document.createElement('div'); m.className = 'menu';
  m.innerHTML = '<button id="backupExport">Export backup JSON</button><button id="backupRestore">Restore backup</button>';
  document.querySelector('header').append(m);
  $('#backupExport').onclick = () => { m.remove(); exportBackup(); };
  $('#backupRestore').onclick = () => { m.remove(); $('#restore').click(); };
}
async function exportBackup() {
  const name = `supelike-shop-backup-${today()}.json`, json = JSON.stringify(db, null, 2);
  try {
    if (native) {
      const f = await Filesystem.writeFile({ path: name, data: json, directory: Directory.Cache, encoding: Encoding.UTF8 });
      await Share.share({ title: 'Shop backup', url: f.uri, dialogTitle: 'Save backup (Drive / WhatsApp / Files)' });
    } else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' })); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
  } catch (e) { if (!/cancel/i.test(String(e?.message || e))) toast('Backup failed'); }
}
function restoreFile(e) {
  const f = e.target.files[0]; if (!f) return;
  f.text().then(t => {
    const x = JSON.parse(t);
    if (!Array.isArray(x.products) || !Array.isArray(x.sales) || !Array.isArray(x.expenses)) throw Error('Invalid backup');
    if (confirm(`Restore this backup (${x.products.length} products, ${x.sales.length} bills)? Current data will be replaced.`)) { db = normalize(x); save(); cart = []; render(); toast('Restored'); }
  }).catch(() => toast('Backup file invalid'));
  e.target.value = '';
}

shell();
