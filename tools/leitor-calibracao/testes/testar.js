// Executa build/leitor.bin no simulador. Uso: node testes/testar.js
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { Chip } = require('./chip.js');
const B = path.join(__dirname, '..', 'build'), OUT = path.join(B, 'telas'); fs.mkdirSync(OUT, { recursive: true });
const image = fs.readFileSync(path.join(B, 'leitor.bin'));
let seed = 7; const rnd = () => (seed = Math.imul(seed, 1103515245) + 12345 | 0) >>> 16 & 255;
function flash(extra) {
  const f = new Uint8Array(1 << 20).fill(255), fill = (a, n) => { for (let i = 0; i < n; i++) f[a + i] = rnd(); };
  fill(0, 0x1000); f.set(image, 0x1000); fill(0xc0000, 0x12000); fill(0xff000, 0xbf); fill(0xff800, 0xbf); // o V58 usa so 0xBF bytes de cada pagina
  if (extra) fill(0xd3000, 100); return f;
}
// Disco de 16 MiB com setores de 4096. bits 12: 4080 clusters; 16: 4088, como o f_mkfs do FatFs faz; mentira: FAT de 12 bits com 4088 clusters.
const geo = o => { const bits = o.bits || 12, fat = bits === 16 ? 3 : 2, res = bits === 12 && !o.mentira ? 10 : bits === 12 ? 2 : 1; return { bits, fat, res, root: res + fat, data: res + fat + 4 }; };
function disk(o = {}) {
  const g = geo(o), n = new Uint8Array(1 << 24).fill(255), v = new DataView(n.buffer), w = (a, s) => n.set(Buffer.from(s, 'latin1'), a), P = 4096;
  n.fill(0, 0, P * g.data); n.set([0xeb, 0x3c, 0x90]); w(3, 'MSDOS5.0'); v.setUint16(11, P, true); n[13] = 1; v.setUint16(14, g.res, true); n[16] = 1; v.setUint16(17, 512, true); v.setUint16(19, 4096, true); n[21] = 0xf8; v.setUint16(22, g.fat, true); n[38] = 0x29; w(43, 'DISK       ' + (o.rotulo || 'FAT     ')); v.setUint16(510, 0xaa55, true);
  const F = P * g.res, set = (c, x) => { if (g.bits === 16) { v.setUint16(F + c * 2, x >= 0xff7 ? x | 0xf000 : x, true); return; } const a = F + (c * 3 >> 1), y = v.getUint16(a, true); v.setUint16(a, c & 1 ? y & 15 | x << 4 : y & 0xf000 | x, true); };
  set(0, 0xff8); set(1, 0xfff); const R = P * g.root, at = c => (c - 2 + g.data) * P; w(R, 'DISK       '); n[R + 11] = 8;
  const ent = (i, name, a, c, size) => { const e = R + i * 32; w(e, name); n[e + 11] = a; v.setUint16(e + 26, c, true); v.setUint32(e + 28, size, true); };
  ent(1, 'FIRMWARE   ', 0x10, 2, 0); set(2, 0xfff); n.fill(0, at(2), at(3)); w(at(2), '.          '); n[at(2) + 11] = 16; n[at(2) + 26] = 2; w(at(2) + 32, '..         '); n[at(2) + 43] = 16;
  ent(2, 'FOTO    BMP', 0x20, 3, 5000); set(3, 4); set(4, 0xfff); for (let i = 0; i < 5000; i++) n[at(3) + i] = i * 7;
  if (o.full) for (let c = 5; c < 4096 - g.data + 2 - o.full; c++) set(c, 0xfff);
  n.geo = g; return n;
}
function files(n) { // leitor FAT proprio, independente do FatFs
  const g = n.geo, v = new DataView(n.buffer), out = {}, F = 4096 * g.res, used = new Set();
  const nx = c => { if (g.bits === 16) { const x = v.getUint16(F + c * 2, true); return x >= 0xfff8 ? 0xfff : x; } const y = v.getUint16(F + (c * 3 >> 1), true); return c & 1 ? y >> 4 : y & 0xfff; };
  const chain = c => { const p = []; while (c >= 2 && (g.bits === 16 ? c !== 0xfff || !p.length : c < 0xff8)) { if (used.has(c)) throw Error('cluster cruzado ' + c); used.add(c); p.push(n.subarray((c - 2 + g.data) * 4096, (c - 1 + g.data) * 4096)); c = nx(c); } return Buffer.concat(p); };
  const dir = (d, pre) => { for (let i = 0; i < d.length && d[i]; i += 32) { if (d[i] === 0xe5 || d[i] === 0x2e || d[i + 11] & 8) continue; const b = Buffer.from(d.subarray(i, i + 32)), s = b.toString('latin1', 0, 8).trim(), e = b.toString('latin1', 8, 11).trim(), nm = pre + s + (e ? '.' + e : ''), c = b.readUInt16LE(26); if (b[11] & 16) { out[nm + '/'] = 1; dir(chain(c), nm + '/'); } else { const x = chain(c); if (x.length < b.readUInt32LE(28)) throw Error('cadeia curta ' + nm); out[nm] = x.subarray(0, b.readUInt32LE(28)); } } };
  dir(n.subarray(4096 * g.root, 4096 * g.data), ''); return out;
}
let total = 0, bad = 0; const ok = (c, m) => { total++; if (!c) { bad++; console.log('  FALHOU: ' + m); } };
const KEY = { F1: 0, F2: 1, F3: 10, R: 9, L: 6, P: 12 };
const press = (c, k, after = 3e6) => { c.keys = 1 << KEY[k]; c.run(6e5); c.keys = 0; c.run(after); };
const yellow = (c, row) => c.fb.subarray(row * 16 * 320, (row + 1) * 16 * 320).includes(0xfee0);
const until = (c, row, max) => { for (let i = 0; i < max && !yellow(c, row) && !c.off; i++) c.run(1e6); c.run(3e5); return yellow(c, row); };
const boot = (f, n, o) => { const c = new Chip(f, n, o); ok(until(c, 11, 300), 'menu nao apareceu'); ok(c.ms > 500, 'relogio parado'); c.keys = 0; c.run(1e6); ok(yellow(c, 11), 'a tecla de ligar nao conta'); return c; };
const save = c => { press(c, 'F1', 2e6); return until(c, 13, 400); };
const shot = (c, n) => fs.writeFileSync(path.join(OUT, n + '.png'), c.png());
const green = c => c.fb.subarray(3 * 16 * 320, 4 * 16 * 320).includes(0x2ec5 & 0xffff) || [...c.fb.subarray(3 * 16 * 320, 4 * 16 * 320)].some(p => (p >> 5 & 63) > 50 && (p >> 11) < 10 && (p & 31) < 10);
const red = c => [...c.fb.subarray(3 * 16 * 320, 6 * 16 * 320)].some(p => (p >> 11) > 28 && (p >> 5 & 63) < 14);
const R = [['PAGFF000.BIN', 0xff000, 0x800], ['PAGFF800.BIN', 0xff800, 0x800], ['BOOTVET.BIN', 0, 0x1000], ['BOOTCOD.BIN', 0xc0000, 0x12000]];
function checkCopy(c, f, dir) {
  const d = files(c.nor); for (const [nm, a, s] of R) ok(d[dir + nm] && Buffer.compare(d[dir + nm], Buffer.from(f.subarray(a, a + s))) === 0, dir + nm);
  const o = d[dir + 'OPTION.BIN']; ok(o && o.length === 48 && o.every((x, i) => x === c.info(0x1ffff800 + i)), 'OPTION.BIN');
  const t = String(d[dir + 'LEIAME.TXT']); for (const [nm, a, s] of R) ok(t.includes(nm) && t.includes(zlib.crc32(f.subarray(a, a + s)).toString(16).toUpperCase().padStart(8, '0')), 'CRC no LEIAME ' + nm);
  ok(!d[dir + 'COPIA.TMP'], 'sobrou temporario'); ok(d['FOTO.BMP'] && d['FOTO.BMP'].every((x, i) => x === (i * 7 & 255)) && d['FIRMWARE/'], 'arquivos do usuario'); return d;
}
function corte(list) {
  for (const cut of list) {
    const f = flash(), f0 = f.slice(), n = disk(), c = boot(f, n, { cutAt: cut }); save(c); ok(c.cut, 'corte ' + cut + ' nao ocorreu'); ok(!green(c), 'sucesso com corte');
    const e = boot(f, n); save(e); let d, why = '';
    try { d = files(n); } catch (x) { why = x.message; }
    const dirs = d ? Object.keys(d).filter(k => /^CALIB\d\d\/$/.test(k)).sort() : [], last = dirs.at(-1);
    const good = !!last && R.every(([nm, a, s]) => d[last + nm] && Buffer.compare(d[last + nm], Buffer.from(f.subarray(a, a + s))) === 0);
    const foto = d && d['FOTO.BMP'] && d['FOTO.BMP'].length === 5000;
    console.log(`  corte na gravacao ${cut}: nova copia ${good ? 'ok em ' + last : 'recusada'}; arquivos antigos ${foto ? 'ok' : 'PERDIDOS'} ${why}`);
    ok(green(e) ? good : red(e), 'falso sucesso apos corte ' + cut); ok(Buffer.compare(Buffer.from(f), Buffer.from(f0)) === 0, 'flash interna');
  }
}
const T = {
  normal() {
    const f = flash(), f0 = f.slice(), n = disk(), c = boot(f, n); shot(c, '1-menu'); ok(save(c), 'fim'); shot(c, '2-salvo'); ok(green(c), 'tela verde'); let d = checkCopy(c, f, 'CALIB01/'); ok(!d['CALIB01/EXTRA0D2.BIN'], 'extra vazia');
    for (const k of Object.keys(d)) if (k.startsWith('CALIB01/') && k.length > 8) { fs.mkdirSync(path.join(B, 'teste-copia'), { recursive: true }); fs.writeFileSync(path.join(B, 'teste-copia', k.slice(8)), d[k]); }
    press(c, 'L'); save(c); d = checkCopy(c, f, 'CALIB02/'); checkCopy(c, f, 'CALIB01/'); press(c, 'L'); ok(!c.off, 'desligou sozinho');
    c.keys = 1 << 12; c.run(2e7); ok(c.off, 'POWER desliga'); ok(Buffer.compare(Buffer.from(f), Buffer.from(f0)) === 0, 'flash interna intacta');
  },
  qr() { const f = flash(); for (let i = 0; i < 700; i++) f[0xff900 + i] = rnd(); const c = boot(f, disk()); const w = c.norWrites; fs.writeFileSync(path.join(B, 'teste-qr-paginas.bin'), c.f.subarray(0xff000)); press(c, 'F2', 4e7); for (let i = 0; i < 5; i++) { shot(c, 'qr' + (i + 1)); fs.writeFileSync(path.join(B, 'teste-qr' + (i + 1) + '.raw'), Buffer.from(c.fb.buffer)); press(c, 'R', 4e7); } press(c, 'F1'); shot(c, 'qr-menu'); ok(c.norWrites === w, 'QR nao grava no disco'); },
  fat16() { const f = flash(), n = disk({ bits: 16 }), c = boot(f, n); save(c); ok(green(c), 'verde'); checkCopy(c, f, 'CALIB01/'); },
  tipoerrado() { for (const o of [{ mentira: 1, rotulo: 'FAT12   ' }, { bits: 16, rotulo: 'FAT12   ' }, { rotulo: 'FAT16   ' }]) { const c = boot(flash(), disk(o)); save(c); ok(red(c) && c.norWrites === 0, 'recusa ' + JSON.stringify(o)); } },
  qrvazio() { const f = flash(); f.fill(255, 0xff000); const c = boot(f, disk()); press(c, 'F2', 2e6); shot(c, 'qr-vazio'); ok(yellow(c, 13), 'aviso de paginas vazias'); press(c, 'L'); save(c); ok(green(c), 'salva mesmo vazia'); },
  extra() { const f = flash(true), c = boot(f, disk()); save(c); ok(green(c), 'verde'); const d = checkCopy(c, f, 'CALIB01/'); ok(d['CALIB01/EXTRA0D2.BIN'] && Buffer.compare(d['CALIB01/EXTRA0D2.BIN'], Buffer.from(f.subarray(0xd2000, 0xff000))) === 0, 'extra salva'); },
  cheio() { const n = disk({ full: 10 }), a = n.slice(), c = boot(flash(), n); save(c); shot(c, '3-cheio'); ok(red(c), 'vermelho'); ok(Buffer.compare(Buffer.from(a.buffer), Buffer.from(n.buffer)) === 0, 'disco nao mudou'); },
  defeito() { const c = boot(flash(), disk(), { norBad: () => true }); save(c); shot(c, '4-defeito'); ok(red(c) && !green(c), 'avisa defeito'); press(c, 'L'); press(c, 'F2', 4e7); shot(c, '4-defeito-qr'); ok(c.fb[120 * 320 + 12] === 0xffff, 'QR segue disponivel'); },
  semformato() { const n = new Uint8Array(1 << 24).fill(255), c = boot(flash(), n); save(c); ok(red(c), 'avisa'); ok(c.norWrites === 0, 'nao formata'); },
  outrochip() { const c = boot(flash(), disk(), { norId: 0x16 }); save(c); ok(red(c) && c.norWrites === 0, 'recusa outro chip'); },
  bateria() { const c = boot(flash(), disk(), { adc: 2700 }); save(c); ok(red(c) && c.norWrites === 0, 'recusa bateria baixa'); const e = boot(flash(), disk(), { adc: 2700, usb: 1 }); save(e); ok(green(e), 'com USB grava'); },
  ram96() { const f = flash(), c = boot(f, disk(), { ram: 0x18000, eopb0: 255 }); save(c); ok(green(c), 'com 96 KiB'); checkCopy(c, f, 'CALIB01/'); press(c, 'L'); press(c, 'F3'); ok(!c.reset, 'sem passagem com 96 KiB'); },
  usb() { const c = boot(flash(), disk()); press(c, 'F3', 1e7); ok(c.reset && c.rd32(0x20037fd0) === 0xa8c30052 && c.rd32(0x20037fd4) === 0x760380de, 'passagem ao bootloader'); },
  // Sem energia no meio da gravacao: o disco (so uma FAT) pode se perder, como em qualquer gravacao. O exigido aqui e:
  // memoria interna intacta, menu e QR funcionando depois, e nunca anunciar sucesso sem a copia estar certa.
  corte1() { corte([1, 2, 3]); }, corte2() { corte([4, 5, 6]); }, corte3() { corte([8, 12, 18]); }, corte4() { corte([25, 40, 60]); }, corte5() { corte([90, 120, 200]); }, corte6() { corte([280, 340, 380]); },
};
const only = process.argv.slice(2); const t0 = Date.now();
for (const [k, fn] of Object.entries(T)) if (!only.length || only.includes(k)) { const b = bad, t = Date.now(); try { fn(); } catch (e) { bad++; total++; console.log('  ERRO: ' + e.message); } console.log((bad === b ? 'ok     ' : 'FALHOU ') + k + '  ' + ((Date.now() - t) / 1000).toFixed(1) + ' s'); }
console.log(total + ' verificacoes, ' + bad + ' falhas, ' + ((Date.now() - t0) / 1000).toFixed(0) + ' s'); process.exit(bad ? 1 : 0);
