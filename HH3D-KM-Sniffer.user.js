// ==UserScript==
// @name         HH3D KM Sniffer - chẩn đoán Khoáng Mạch
// @namespace    hh3d-tool
// @version      1.0.0
// @description  Chỉ GHI LẠI cách trang Khoáng Mạch gửi lệnh (tên trường, nguồn của nonce) để chẩn đoán. Không tự động hóa gì cả.
// @include      *://hoathinh3d.*/khoang-mach*
// @run-at       document-start
// @grant        unsafeWindow
// ==/UserScript==

(function () {
    'use strict';
    const W = unsafeWindow;
    const LOG = [];
    const MAX_LOG = 60;
    const URL_RE = /hh3d-ajax\.php|admin-ajax\.php|wp-json/;
    let seq = 0;

    // ---- Nguồn của các giá trị nonce/token (chỉ lưu NHÃN, không ghi giá trị) ----
    function candidates() {
        const map = new Map(); // giá trị -> nhãn
        try {
            for (const sc of document.scripts) {
                if (sc.src) continue;
                const t = sc.textContent || '';
                const re = /(?<![A-Za-z0-9_$])["']?([A-Za-z0-9_$]*(?:nonce|security|token)[A-Za-z0-9_$]*)["']?\s*[:=]\s*["']([A-Za-z0-9_-]{6,80})["']/gi;
                let m;
                while ((m = re.exec(t))) if (!map.has(m[2])) map.set(m[2], 'trang:' + m[1]);
            }
            const d = W.hh3dData;
            if (d) {
                if (d.restNonce) map.set(d.restNonce, 'hh3dData.restNonce');
                if (d.securityToken) map.set(d.securityToken, 'hh3dData.securityToken');
                if (d.attackToken) map.set(d.attackToken, 'hh3dData.attackToken');
            }
            document.querySelectorAll('[data-nonce],[data-security],[data-token]').forEach(el => {
                for (const a of ['data-nonce', 'data-security', 'data-token']) {
                    const v = el.getAttribute(a);
                    if (v && !map.has(v)) map.set(v, `DOM:${a}`);
                }
            });
            for (const k of Object.keys(W)) {
                if (!/nonce|token|security/i.test(k)) continue;
                const v = W[k];
                if (typeof v === 'string' && v.length >= 6) { if (!map.has(v)) map.set(v, 'window.' + k); }
                else if (v && typeof v === 'object') {
                    for (const k2 of Object.keys(v).slice(0, 30)) {
                        const v2 = v[k2];
                        if (typeof v2 === 'string' && v2.length >= 6 && /nonce|token|security/i.test(k2) && !map.has(v2)) map.set(v2, `window.${k}.${k2}`);
                    }
                }
            }
        } catch (e) { }
        return map;
    }

    function actKey(v) {
        try { const act = W.hh3dData && W.hh3dData.act; if (act) for (const k of Object.keys(act)) if (act[k] === v) return k; } catch (e) { }
        return '';
    }

    function parseBody(body) {
        const f = {};
        try {
            if (body == null) return f;
            if (typeof body === 'string') {
                try { const j = JSON.parse(body); if (j && typeof j === 'object') { Object.keys(j).forEach(k => f[k] = typeof j[k] === 'object' ? JSON.stringify(j[k]) : String(j[k])); return f; } } catch (e) { }
                new URLSearchParams(body).forEach((v, k) => { f[k] = v; });
            } else if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
                body.forEach((v, k) => { f[k] = v; });
            } else if (typeof FormData !== 'undefined' && body instanceof FormData) {
                body.forEach((v, k) => { f[k] = typeof v === 'string' ? v : '[file]'; });
            }
        } catch (e) { }
        return f;
    }

    function describe(fields, headerNonce) {
        const c = candidates();
        const parts = Object.entries(fields).map(([k, v]) => {
            v = String(v);
            if (k === 'action') { const ak = actKey(v); return `action=${v}${ak ? ` (act.${ak})` : ''}`; }
            if (c.has(v)) return `${k}=<${c.get(v)}>`;
            if (/security|nonce|token/i.test(k)) return `${k}=<không khớp nguồn nào, ${v.length} ký tự>`;
            return `${k}=${v.length > 12 ? `<${v.length} ký tự>` : v}`;
        });
        if (headerNonce) parts.push(`header X-WP-Nonce=<${c.get(headerNonce) || 'không khớp nguồn nào'}>`);
        return parts.join(', ');
    }

    function summarize(text) {
        try {
            const j = JSON.parse(text);
            const msg = j && (j.message || (j.data && (j.data.message || (typeof j.data === 'string' ? j.data : ''))) || '');
            return `success=${j && j.success} ${msg ? 'message="' + String(msg).replace(/\s+/g, ' ').slice(0, 110) + '"' : ''}${j && j.data && typeof j.data === 'object' ? ' dữ liệu: ' + Object.keys(j.data).slice(0, 8).join('/') : ''}`;
        } catch (e) { return 'không phải JSON: ' + String(text).slice(0, 60).replace(/\s+/g, ' '); }
    }

    function add(line) {
        LOG.push(line);
        if (LOG.length > MAX_LOG) LOG.shift();
        render();
    }

    function record(method, url, body, headerNonce, getResult) {
        if (!URL_RE.test(String(url))) return;
        const n = ++seq;
        const path = String(url).replace(/^https?:\/\/[^/]+/, '').slice(0, 70);
        const fields = parseBody(body);
        const head = `#${n} ${new Date().toLocaleTimeString('vi-VN')} ${method} ${path} | ${describe(fields, headerNonce) || '(không có body)'}`;
        const idx = LOG.length;
        add(head);
        Promise.resolve().then(getResult).then(r => {
            const at = LOG.indexOf(head);
            if (at >= 0) LOG[at] = head + ` → HTTP ${r.status} ${summarize(r.text)}`;
            render();
        }).catch(() => { });
    }

    // ---- Móc fetch ----
    const origFetch = W.fetch;
    if (typeof origFetch === 'function') {
        W.fetch = function (input, init) {
            const p = origFetch.apply(this, arguments);
            try {
                const url = typeof input === 'string' ? input : (input && input.url) || '';
                const method = (init && init.method) || (input && input.method) || 'GET';
                let hn = '';
                const h = init && init.headers;
                if (h) hn = (typeof h.get === 'function' ? h.get('X-WP-Nonce') : (h['X-WP-Nonce'] || h['x-wp-nonce'])) || '';
                record(method, url, init && init.body, hn, () => p.then(res => res.clone().text().then(text => ({ status: res.status, text }))));
            } catch (e) { }
            return p;
        };
    }

    // ---- Móc XMLHttpRequest (jQuery.ajax dùng cái này) ----
    try {
        const XO = W.XMLHttpRequest.prototype;
        const open = XO.open, send = XO.send, setH = XO.setRequestHeader;
        XO.open = function (method, url) { this.__km = { method, url, hn: '' }; return open.apply(this, arguments); };
        XO.setRequestHeader = function (k, v) { try { if (this.__km && /^x-wp-nonce$/i.test(k)) this.__km.hn = v; } catch (e) { } return setH.apply(this, arguments); };
        XO.send = function (body) {
            try {
                const m = this.__km;
                if (m) {
                    const xhr = this;
                    record(m.method, m.url, body, m.hn, () => new Promise(res => xhr.addEventListener('loadend', () => res({ status: xhr.status, text: xhr.responseType === '' || xhr.responseType === 'text' ? xhr.responseText : '' }))));
                }
            } catch (e) { }
            return send.apply(this, arguments);
        };
    } catch (e) { }

    // ---- Giao diện nhỏ: nút 🔬 + bảng nhật ký ----
    let panel, pre;
    function render() { if (pre) pre.textContent = buildText(); }
    function buildText() {
        const c = candidates();
        const head = [
            `=== HH3D KM Sniffer — ${new Date().toLocaleString('vi-VN')} ===`,
            `Trang: ${location.pathname}`,
            `hh3dData: ${W.hh3dData ? Object.keys(W.hh3dData).join('/') : 'không có'}`,
            `Nguồn nonce/token trong trang: ${[...new Set(c.values())].join(', ') || 'không thấy'}`,
            `--- ${LOG.length} yêu cầu đã ghi ---`
        ];
        return head.concat(LOG).join('\n');
    }
    async function copyText(text) {
        try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; } } catch (e) { }
        try {
            const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;top:-1000px';
            document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
        } catch (e) { return false; }
    }
    function buildUI() {
        if (document.getElementById('hh3d-km-sniffer')) return;
        const root = document.createElement('div');
        root.id = 'hh3d-km-sniffer';
        root.style.cssText = 'position:fixed;left:8px;bottom:90px;z-index:2147483647;font:12px/1.4 sans-serif;';
        const btn = document.createElement('button');
        btn.textContent = '🔬 KM';
        btn.style.cssText = 'padding:8px 12px;border-radius:999px;border:1px solid #6366f1;background:#1e1b4b;color:#fff;font-size:14px;';
        panel = document.createElement('div');
        panel.style.cssText = 'display:none;margin-top:6px;width:min(94vw,460px);max-height:60vh;overflow:auto;background:#111827;color:#e5e7eb;border:1px solid #374151;border-radius:10px;padding:8px;';
        pre = document.createElement('pre');
        pre.style.cssText = 'white-space:pre-wrap;word-break:break-word;margin:0 0 8px;font-size:11px;';
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:8px;';
        const mk = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.style.cssText = 'flex:1;padding:8px;border-radius:8px;border:1px solid #4b5563;background:#374151;color:#fff;'; b.addEventListener('click', fn); return b; };
        row.appendChild(mk('📋 Sao chép', async () => { const ok = await copyText(buildText()); alert(ok ? 'Đã sao chép. Dán vào chat để gửi.' : 'Không sao chép được, hãy chọn và copy thủ công.'); }));
        row.appendChild(mk('🧹 Xóa', () => { LOG.length = 0; render(); }));
        panel.appendChild(pre); panel.appendChild(row);
        root.appendChild(btn); root.appendChild(panel);
        btn.addEventListener('click', () => { panel.style.display = panel.style.display === 'none' ? 'block' : 'none'; render(); });
        (document.body || document.documentElement).appendChild(root);
        render();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildUI); else buildUI();
})();
