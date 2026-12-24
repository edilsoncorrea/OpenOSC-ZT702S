// Simulador minimo do AT32F403A para o leitor: nucleo Thumb-2 (Cortex-M3, inteiro), tela, teclas, ADC e a flash SPI.
// Instrucao desconhecida, acesso fora do mapa e QUALQUER escrita na flash interna ou no seu controlador param com erro.
'use strict';
const zlib = require('zlib');
const u = x => x >>> 0, hx = x => '0x' + u(x).toString(16).padStart(8, '0');
class Chip {
  constructor(flash, nor, o = {}) {
    this.f = flash; this.fv = new DataView(flash.buffer, flash.byteOffset, flash.length); this.nor = nor;
    this.ramSize = o.ram || 0x38000; this.ram = new Uint8Array(this.ramSize); this.rv = new DataView(this.ram.buffer);
    this.eopb0 = o.eopb0 || 0; this.adc = o.adc ?? 3400; this.usb = o.usb || 0; this.norBad = o.norBad; this.cutAt = o.cutAt; this.norId = o.norId ?? 0x17;
    this.reg = new Map(); this.fb = new Uint16Array(320 * 240); this.keys = 1 << 12; this.off = false; this.reset = false;
    this.sel = false; this.spi = []; this.wel = false; this.norWrites = 0; this.erases = 0; this.n = 0; this.ms = 0;
    this.r = new Int32Array(16); this.N = this.Z = this.C = this.V = 0; this.it = 0; this.primask = 0;
    this.r[13] = this.rd32(0x08001000); this.pc = this.rd32(0x08001004) & ~1; this.next = 3000; this.bp = 0;
    this.win = [0, 0, 0, 0]; this.args = [];
  }
  die(m) { throw new Error(m + ' pc=' + hx(this.pc)); }
  // ---- memoria ----
  io(a) {
    const k = [[5,0],[15,0],[9,1],[12,2],[13,2],[2,3],[6,3],[0,4],[1,4],[4,4],[5,4],[6,4],[2,4]];
    const base = a & ~0x3ff, off = a & 0x3ff;
    if (base >= 0x40010800 && base <= 0x40011800 && off === 8) {
      const port = (base - 0x40010800) >> 10; let v = 0;
      k.forEach(([pin, p], i) => { if (p === port && ((this.keys >> i & 1) === (i === 12 ? 1 : 0))) v |= 1 << pin; });
      if (port === 4 && this.usb) v |= 8;
      return v;
    }
    const v = this.reg.get(a) || 0;
    if (a === 0x40021000) return v | (v & 1 ? 2 : 0) | (v & 0x10000 ? 0x20000 : 0) | (v & 0x1000000 ? 0x2000000 : 0);
    if (a === 0x40021004) return (v & ~0xc) | (v & 3) << 2;
    if (a === 0x40003808) return 1;                    // SPI2: recebido, livre
    if (a === 0x4000380c) return this.miso;
    if (a === 0x40012400) return 2;
    if (a === 0x40012408) return v & ~0xc;
    if (a === 0x4001244c) return this.adc;
    if (a === 0xe0042000) return 0x70050344;
    if (a === 0xe000ed0c) return 0xfa050000;
    if ((a >= 0x40000000 && a < 0x40030000) || (a >= 0xa0000000 && a < 0xa0001000) || (a >= 0xe000e000 && a < 0xe000f000)) return v;
    this.die('leitura fora do mapa ' + hx(a));
  }
  rd(a, s) {
    a = u(a);
    if (a >= 0x20000000 && a + s <= 0x20000000 + this.ramSize) { const o = a - 0x20000000; return s === 4 ? this.rv.getUint32(o, true) : s === 2 ? this.rv.getUint16(o, true) : this.ram[o]; }
    if (a >= 0x08000000 && a + s <= 0x08100000) { const o = a - 0x08000000; return s === 4 ? this.fv.getUint32(o, true) : s === 2 ? this.fv.getUint16(o, true) : this.f[o]; }
    if (a >= 0x1ffff7e0 && a + s <= 0x1ffff830) { let v = 0; for (let i = s - 1; i >= 0; i--) v = v << 8 | this.info(a + i); return u(v); }
    if (a & (s - 1)) this.die('registro desalinhado ' + hx(a));
    const w = this.io(u(a & ~3)); return s === 4 ? u(w) : s === 2 ? (w >>> ((a & 2) * 8)) & 0xffff : (w >>> ((a & 3) * 8)) & 255;
  }
  info(a) { return a === 0x1ffff810 ? this.eopb0 : a === 0x1ffff811 ? 255 - this.eopb0 : (a * 37 ^ a >> 3) & 255; }
  rd32(a) { return this.rd(a, 4); }
  wr(a, v, s) {
    a = u(a);
    if (a >= 0x20000000 && a + s <= 0x20000000 + this.ramSize) { const o = a - 0x20000000; if (s === 4) this.rv.setUint32(o, u(v), true); else if (s === 2) this.rv.setUint16(o, v & 0xffff, true); else this.ram[o] = v; return; }
    if (a < 0x20000000) this.die('ESCRITA NA MEMORIA INTERNA ' + hx(a));
    if (a >= 0x40022000 && a < 0x40022400) this.die('ESCRITA NO CONTROLADOR DA FLASH ' + hx(a));
    if (a === 0x6001fffe) { this.cmd = v & 255; this.args = []; if (this.cmd === 0x2c) { this.px = this.win[0]; this.py = this.win[2]; } return; }
    if (a === 0x60020000) {
      if (this.cmd === 0x2c) {
        if (this.px > 319 || this.py > 239) this.die('pixel fora da tela');
        this.fb[this.py * 320 + this.px] = v;
        if (++this.px > this.win[1]) { this.px = this.win[0]; if (++this.py > this.win[3]) this.py = this.win[2]; }
      } else { this.args.push(v & 255); const g = this.args; if (g.length === 4) { const q = [g[0] << 8 | g[1], g[2] << 8 | g[3]]; if (this.cmd === 0x2a) [this.win[0], this.win[1]] = q; if (this.cmd === 0x2b) [this.win[2], this.win[3]] = q; } }
      return;
    }
    const known = (a >= 0x40000000 && a < 0x40022000) || (a >= 0xa0000000 && a < 0xa0001000) || (a >= 0xe000e000 && a < 0xe000f000);
    if (!known) this.die('escrita fora do mapa ' + hx(a));
    if (a === 0x40010c10 && v & 0x1000) this.csHigh();
    if (a === 0x40010c14 && v & 0x1000) { this.sel = true; this.spi = []; }
    if (a === 0x40011014 && v & 0x4000) this.off = true;
    if (a === 0x4000380c) this.miso = this.spiByte(v & 255);
    if (a === 0xe000ed0c && (v & 0xffff0004) >>> 0 === 0x05fa0004) this.reset = true;
    if (a === 0xe000e100 || a === 0xe000e104) this.die('interrupcao inesperada ligada');
    if (s === 4) this.reg.set(a, v); else { const w = u(a & ~3), sh = (a & 3) * 8, m = (s === 2 ? 0xffff : 255) << sh; this.reg.set(w, (this.reg.get(w) || 0) & ~m | v << sh & m); }
  }
  spiByte(b) {
    if (!this.sel) this.die('SPI sem chip select');
    const s = this.spi; s.push(b); const c = s[0], n = s.length, a = s[1] << 16 | s[2] << 8 | s[3];
    if (c === 0x03 && n > 4) return this.nor[a + n - 5 & 0xffffff];
    if (c === 0x90 && n > 4) return n === 5 ? 0x85 : this.norId;
    if (c === 0x05 && n > 1) return this.wel ? 2 : 0;
    return 0xff;
  }
  csHigh() {
    if (!this.sel) return; this.sel = false; const s = this.spi, a = s[1] << 16 | s[2] << 8 | s[3];
    if (s[0] === 6) this.wel = true;
    else if (s[0] === 0x20 || s[0] === 2) {
      if (!this.wel) this.die('gravacao no disco sem permissao'); this.wel = false;
      if (this.cutAt !== undefined && this.norWrites >= this.cutAt) { this.off = true; this.cut = true; return; }
      this.norWrites++;
      if (s[0] === 0x20) { this.erases++; this.nor.fill(255, a & ~4095, (a & ~4095) + 4096); }
      else for (let i = 4; i < s.length; i++) this.nor[(a & ~255) | (a + i - 4 & 255)] &= this.norBad && this.norBad(a) ? s[i] & 0xfe : s[i];
    }
  }
  // ---- nucleo ----
  nz(x) { this.N = x < 0 ? 1 : 0; this.Z = x === 0 ? 1 : 0; }
  add(a, b, c, s) { const t = u(a) + u(b) + c, r = t | 0; if (s) { this.nz(r); this.C = t > 0xffffffff ? 1 : 0; this.V = (~(a ^ b) & (a ^ r)) >>> 31; } return r; }
  sh(t, v, n, reg) { // devolve valor; this.sc = carry
    this.sc = this.C;
    if (reg) { if (n === 0) return v; } else if (n === 0) { if (t === 0) return v; if (t === 3) { this.sc = v & 1; return this.C << 31 | v >>> 1; } n = 32; }
    if (t === 0) { this.sc = n <= 32 ? (n === 32 ? v & 1 : v >>> 32 - n & 1) : 0; return n < 32 ? v << n : 0; }
    if (t === 1) { this.sc = n <= 32 ? v >>> n - 1 & 1 : 0; return n < 32 ? v >>> n | 0 : 0; }
    if (t === 2) { if (n > 31) { this.sc = v >>> 31; return v >> 31; } this.sc = v >>> n - 1 & 1; return v >> n; }
    n &= 31; const r = n ? v >>> n | v << 32 - n : v; this.sc = r >>> 31; return r | 0;
  }
  cond(c) {
    const { N, Z, C, V } = this; let r;
    switch (c >> 1) { case 0: r = Z; break; case 1: r = C; break; case 2: r = N; break; case 3: r = V; break; case 4: r = C && !Z; break; case 5: r = N === V; break; case 6: r = !Z && N === V; break; default: return true; }
    return c & 1 ? !r : !!r;
  }
  branch(a) { // interworking
    if (u(a) >= 0xfffffff0) { const s = u(this.r[13]); const g = i => this.rd32(s + i * 4) | 0; for (let i = 0; i < 4; i++) this.r[i] = g(i); this.r[12] = g(4); this.r[14] = g(5); this.pc = u(g(6)); const x = g(7); this.N = x >>> 31; this.Z = x >>> 30 & 1; this.C = x >>> 29 & 1; this.V = x >>> 28 & 1; this.r[13] = s + 32 + (x >>> 9 & 1) * 4; return; }
    if (!(a & 1)) this.die('salto para modo ARM ' + hx(a)); this.pc = u(a & ~1);
  }
  irq(n) {
    let s = u(this.r[13]) - 32; const pad = s & 4 ? 1 : 0; s -= pad * 4; const p = [this.r[0], this.r[1], this.r[2], this.r[3], this.r[12], this.r[14], this.pc, (this.N << 31 | this.Z << 30 | this.C << 29 | this.V << 28 | pad << 9 | 1 << 24)];
    p.forEach((v, i) => this.wr(s + i * 4, v, 4)); this.r[13] = s; this.r[14] = 0xfffffff9 | 0; this.branch(this.rd32(0x08001000 + n * 4));
  }
  run(max) { const end = this.n + max; while (this.n < end && !this.off && !this.reset) this.step(); }
  step() {
    if (++this.n >= this.next && !this.it) { this.next = this.n + 3000; if (!this.primask && (this.reg.get(0xe000e010) & 3) === 3 && !this.inIrq) { this.ms++; this.irq(15); } }
    const r = this.r, pc = this.pc, h = this.rd(pc, 2); this.pc = pc + 2;
    let inIt = this.it !== 0;
    if (inIt) { const c = this.it >> 4; this.it = this.it & 7 ? (this.it & 0xe0) | (this.it << 1 & 0x1f) : 0; if (!this.cond(c)) { if (h >= 0xe800) this.pc += 2; return; } }
    if (h >= 0xe800) { this.pc = pc + 4; return this.wide(h, this.rd(pc + 2, 2), pc); }
    const S = !inIt, d = h & 7, n = h >> 3 & 7, m = h >> 6 & 7, i5 = h >> 6 & 31, D = h >> 8 & 7, i8 = h & 255; let v;
    switch (h >> 11) {
      case 0: case 1: case 2: v = this.sh(h >> 11, r[n], i5); r[d] = v; if (S) { this.nz(v); this.C = this.sc; } return;
      case 3: v = h & 0x400 ? m : r[m]; r[d] = h & 0x200 ? this.add(r[n], ~v, 1, S) : this.add(r[n], v, 0, S); return;
      case 4: r[D] = i8; if (S) this.nz(i8); return;
      case 5: this.add(r[D], ~i8, 1, true); return;
      case 6: r[D] = this.add(r[D], i8, 0, S); return;
      case 7: r[D] = this.add(r[D], ~i8, 1, S); return;
      case 8: {
        if (h & 0x400) {
          const dd = d | h >> 4 & 8, mm = h >> 3 & 15, b = mm === 15 ? pc + 4 : r[mm];
          switch (h >> 8 & 3) {
            case 0: v = (dd === 15 ? pc + 4 : r[dd]) + b | 0; if (dd === 15) this.pc = u(v & ~1); else r[dd] = v; return;
            case 1: this.add(r[dd], ~b, 1, true); return;
            case 2: if (dd === 15) this.pc = u(b & ~1); else r[dd] = b; return;
            default: if (h & 0x80) r[14] = pc + 3; this.branch(b); return;
          }
        }
        const a = r[d], b = r[n]; const L = x => { r[d] = x; if (S) this.nz(x); };
        switch (h >> 6 & 15) {
          case 0: L(a & b); return; case 1: L(a ^ b); return;
          case 2: case 3: case 4: case 7: v = this.sh([0, 0, 0, 1, 2, 0, 0, 3][h >> 6 & 15], a, b & 255, true); r[d] = v; if (S) { this.nz(v); this.C = this.sc; } return;
          case 5: r[d] = this.add(a, b, this.C, S); return; case 6: r[d] = this.add(a, ~b, this.C, S); return;
          case 8: this.nz(a & b); return; case 9: r[d] = this.add(~b, 0, 1, S); return;
          case 10: this.add(a, ~b, 1, true); return; case 11: this.add(a, b, 0, true); return;
          case 12: L(a | b); return; case 13: L(Math.imul(a, b)); return; case 14: L(a & ~b); return; default: L(~b); return;
        }
      }
      case 9: r[D] = this.rd32((pc + 4 & ~3) + i8 * 4); return;
      case 10: case 11: { const a = r[n] + r[m]; switch (h >> 9 & 7) { case 0: this.wr(a, r[d], 4); return; case 1: this.wr(a, r[d], 2); return; case 2: this.wr(a, r[d], 1); return; case 3: r[d] = this.rd(a, 1) << 24 >> 24; return; case 4: r[d] = this.rd32(a); return; case 5: r[d] = this.rd(a, 2); return; case 6: r[d] = this.rd(a, 1); return; default: r[d] = this.rd(a, 2) << 16 >> 16; return; } }
      case 12: this.wr(r[n] + i5 * 4, r[d], 4); return; case 13: r[d] = this.rd32(r[n] + i5 * 4); return;
      case 14: this.wr(r[n] + i5, r[d], 1); return; case 15: r[d] = this.rd(r[n] + i5, 1); return;
      case 16: this.wr(r[n] + i5 * 2, r[d], 2); return; case 17: r[d] = this.rd(r[n] + i5 * 2, 2); return;
      case 18: this.wr(r[13] + i8 * 4, r[D], 4); return; case 19: r[D] = this.rd32(r[13] + i8 * 4); return;
      case 20: r[D] = (pc + 4 & ~3) + i8 * 4; return; case 21: r[D] = r[13] + i8 * 4; return;
      case 22: case 23: return this.misc(h, pc);
      case 24: { let a = r[D]; for (let i = 0; i < 8; i++) if (h >> i & 1) { this.wr(a, r[i], 4); a += 4; } r[D] = a; return; }
      case 25: { let a = r[D]; const w = !(h >> D & 1); for (let i = 0; i < 8; i++) if (h >> i & 1) { r[i] = this.rd32(a); a += 4; } if (w) r[D] = a; return; }
      case 26: case 27: { const c = h >> 8 & 15; if (c >= 14) this.die('trap/svc ' + hx(h)); if (this.cond(c)) this.pc = pc + 4 + (h << 24 >> 23); return; }
      case 28: this.pc = pc + 4 + (h << 21 >> 20); return;
    }
    this.die('instrucao ' + hx(h));
  }
  misc(h, pc) {
    const r = this.r;
    if ((h & 0xff00) === 0xb000) { r[13] += (h & 0x80 ? -1 : 1) * (h & 127) * 4; return; }
    if ((h & 0xf500) === 0xb100) { const z = r[h & 7] === 0; if (z !== !!(h & 0x800)) this.pc = pc + 4 + ((h >> 3 & 31) << 1 | (h >> 9 & 1) << 6); return; }
    if ((h & 0xff00) === 0xb200) { const b = r[h >> 3 & 7]; r[h & 7] = [b << 16 >> 16, b << 24 >> 24, b & 0xffff, b & 255][h >> 6 & 3]; return; }
    if ((h & 0xfe00) === 0xb400) { let a = r[13], c = 0; const l = h & 255 | (h & 0x100) << 6; for (let i = 0; i < 15; i++) c += l >> i & 1; a -= c * 4; r[13] = a; for (let i = 0; i < 15; i++) if (l >> i & 1) { this.wr(a, r[i], 4); a += 4; } return; }
    if ((h & 0xfe00) === 0xbc00) { let a = r[13]; for (let i = 0; i < 8; i++) if (h >> i & 1) { r[i] = this.rd32(a); a += 4; } let t; if (h & 0x100) { t = this.rd32(a); a += 4; } r[13] = a; if (t !== undefined) this.branch(t); return; }
    if ((h & 0xffef) === 0xb662) { this.primask = h >> 4 & 1; return; }
    if ((h & 0xff00) === 0xbf00) { if (h & 15) this.it = h & 255; return; }
    if ((h & 0xff00) === 0xba00) { const b = r[h >> 3 & 7]; if ((h >> 6 & 3) === 0) { r[h & 7] = (b << 24) | (b << 8 & 0xff0000) | (b >>> 8 & 0xff00) | b >>> 24; return; } }
    this.die('instrucao ' + hx(h));
  }
  dp(op, a, b, s, n, d, c) { // c = carry do operando
    let v;
    switch (op) {
      case 0: v = a & b; break; case 1: v = a & ~b; break; case 2: v = n === 15 ? b : a | b; break; case 3: v = n === 15 ? ~b : a | ~b; break; case 4: v = a ^ b; break;
      case 8: v = this.add(a, b, 0, s); if (d !== 15) this.r[d] = v; return; case 10: v = this.add(a, b, this.C, s); this.r[d] = v; return;
      case 11: v = this.add(a, ~b, this.C, s); this.r[d] = v; return; case 13: v = this.add(a, ~b, 1, s); if (d !== 15) this.r[d] = v; return;
      case 14: v = this.add(~a, b, 1, s); this.r[d] = v; return;
      default: this.die('dp ' + op);
    }
    if (d !== 15) this.r[d] = v; else if (!s) this.die('dp pc'); if (s) { this.nz(v); this.C = c; }
  }
  wide(a, b, pc) {
    const r = this.r, n = a & 15, d = b >> 8 & 15, t = b >> 12, m = b & 15, bad = () => this.die('instrucao ' + hx(a << 16 | b));
    if ((a & 0xfe40) === 0xe800) { // LDM/STM
      const L = a & 0x10, W = a & 0x20, db = (a & 0x180) === 0x100; let c = 0; for (let i = 0; i < 16; i++) c += b >> i & 1;
      let p = db ? r[n] - c * 4 : r[n]; const e = db ? p : p + c * 4; let j;
      for (let i = 0; i < 16; i++) if (b >> i & 1) { if (L) { const v = this.rd32(p); if (i === 15) j = v; else r[i] = v; } else this.wr(p, r[i], 4); p += 4; }
      if (W) r[n] = e; if (j !== undefined) this.branch(j); return;
    }
    if ((a & 0xfe40) === 0xe840) {
      if ((a & 0xfff0) === 0xe8d0 && (b & 0xffe0) === 0xf000) { const p = (n === 15 ? pc + 4 : r[n]); const v = b & 16 ? this.rd(p + r[m] * 2, 2) : this.rd(p + r[m], 1); this.pc = pc + 4 + v * 2; return; }
      if (!(a & 0x120)) bad(); const off = (b & 255) * 4 * (a & 0x80 ? 1 : -1), base = n === 15 ? pc + 4 & ~3 : r[n], p = a & 0x100 ? base + off : base;
      if (a & 0x10) { const x = this.rd32(p), y = this.rd32(p + 4); if (a & 0x20) r[n] = base + off; r[t] = x; r[d] = y; } else { this.wr(p, r[t], 4); this.wr(p + 4, r[d], 4); if (a & 0x20) r[n] = base + off; } return;
    }
    if ((a & 0xfe00) === 0xea00) { const v = this.sh(b >> 4 & 3, r[m], (b >> 10 & 0x1c) | b >> 6 & 3); return this.dp(a >> 5 & 15, n === 15 ? 0 : r[n], v, a & 16, n, d, this.sc); }
    if ((a & 0xf800) === 0xf000 && !(b & 0x8000)) {
      const i12 = (a & 0x400) << 1 | b >> 4 & 0x700 | b & 255;
      if (!(a & 0x200)) {
        let v, c = this.C; const x = i12 & 255; if (i12 >> 10 === 0) v = [x, x << 16 | x, x << 24 | x << 8, x * 0x01010101 | 0][i12 >> 8 & 3]; else { const k = i12 >> 7, q = 0x80 | i12 & 127; v = (q >>> k | q << 32 - k) | 0; c = v >>> 31; }
        return this.dp(a >> 5 & 15, n === 15 ? 0 : r[n], v, a & 16, n, d, c);
      }
      const op = a >> 4 & 31, lsb = (b >> 10 & 0x1c) | b >> 6 & 3, w = b & 31;
      switch (op) {
        case 0: r[d] = (n === 15 ? pc + 4 & ~3 : r[n]) + i12; return; case 10: r[d] = (n === 15 ? pc + 4 & ~3 : r[n]) - i12; return;
        case 4: r[d] = n << 12 | i12; return; case 12: r[d] = r[d] & 0xffff | (n << 12 | i12) << 16; return;
        case 20: r[d] = r[n] << 31 - w - lsb >> 31 - w; return; case 28: r[d] = r[n] << 31 - w - lsb >>> 31 - w; return;
        case 22: { const k = (w - lsb === 31 ? -1 : (1 << w - lsb + 1) - 1) << lsb; r[d] = r[d] & ~k | (n === 15 ? 0 : r[n] << lsb & k); return; }
        case 24: case 16: { if (lsb) bad(); const v = r[n]; r[d] = op === 24 ? Math.min(Math.max(v, 0), 2 ** w - 1) : Math.min(Math.max(v, -(2 ** w)), 2 ** w - 1); return; }
      }
      bad();
    }
    if ((a & 0xf800) === 0xf000) {
      const s = a >> 10 & 1, j1 = b >> 13 & 1, j2 = b >> 11 & 1;
      if (b & 0x1000) { const o = (s ? -(1 << 24) : 0) + ((j1 ^ s ^ 1) << 23 | (j2 ^ s ^ 1) << 22 | (a & 0x3ff) << 12 | (b & 0x7ff) << 1); if (b & 0x4000) r[14] = pc + 5; this.pc = pc + 4 + o; return; }
      if (b & 0x4000) bad(); const c = a >> 6 & 15;
      if (c < 14) { if (this.cond(c)) this.pc = pc + 4 + ((s ? -(1 << 20) : 0) + (j2 << 19 | j1 << 18 | (a & 63) << 12 | (b & 0x7ff) << 1)); return; }
      if ((a & 0xfff0) === 0xf380 && (b & 255) === 8) { r[13] = r[n]; return; }
      if (a === 0xf3bf) return; bad();
    }
    if ((a & 0xfe00) === 0xf800) {
      const sz = a >> 5 & 3, L = a & 16, sg = a & 0x100; if (sz === 3) bad(); let p, wb;
      if (n === 15) p = (pc + 4 & ~3) + (a & 0x80 ? 1 : -1) * (b & 0xfff);
      else if (a & 0x80) p = r[n] + (b & 0xfff); else if (!(b & 0x800)) { if (b & 0x7c0) bad(); p = r[n] + (r[m] << (b >> 4 & 3)); }
      else { const o = (b & 0x200 ? 1 : -1) * (b & 255); p = b & 0x400 ? r[n] + o : r[n]; if (b & 0x100) wb = r[n] + o; }
      if (L) { let v = this.rd(p, 1 << sz); if (sg) v = sz ? v << 16 >> 16 : v << 24 >> 24; if (wb !== undefined) r[n] = wb; if (t === 15) { if (sz === 2) this.branch(v); } else r[t] = v; }
      else { this.wr(p, r[t], 1 << sz); if (wb !== undefined) r[n] = wb; } return;
    }
    if ((a & 0xff80) === 0xfa00 && (b & 0xf0f0) === 0xf000) { const v = this.sh(a >> 5 & 3, r[n], r[m] & 255, true); r[d] = v; if (a & 16) { this.nz(v); this.C = this.sc; } return; }
    if ((a & 0xff80) === 0xfa00 && (b & 0xf0c0) === 0xf080 && n === 15) { const q = (b >> 4 & 3) * 8, v = q ? r[m] >>> q | r[m] << 32 - q : r[m]; const k = a >> 4 & 7; r[d] = k === 0 ? v << 16 >> 16 : k === 1 ? v & 0xffff : k === 4 ? v << 24 >> 24 : k === 5 ? v & 255 : bad(); return; }
    if ((a & 0xfff0) === 0xfab0 && (b & 0xf0f0) === 0xf080) { r[d] = Math.clz32(r[m]); return; }
    if ((a & 0xfff0) === 0xfb00) { const v = Math.imul(r[n], r[m]); r[d] = b & 0xf0 ? r[t] - v : t === 15 ? v : r[t] + v; return; }
    if ((a & 0xffd0) === 0xfb90) { const x = a & 0x20 ? u(r[n]) : r[n], y = a & 0x20 ? u(r[m]) : r[m]; r[d] = y ? Math.trunc(x / y) : 0; return; }
    if ((a & 0xff90) === 0xfb80) { const op = a >> 5 & 3, U = op & 1 || 0; let p = U ? BigInt(u(r[n])) * BigInt(u(r[m])) : BigInt(r[n]) * BigInt(r[m]); if (op & 2) p += BigInt(u(r[d])) << 32n | BigInt(u(r[t])); p = BigInt.asUintN(64, p); r[t] = Number(p & 0xffffffffn) | 0; r[d] = Number(p >> 32n) | 0; return; }
    bad();
  }
  png() {
    const raw = Buffer.alloc(240 * 961); for (let y = 0; y < 240; y++) for (let x = 0; x < 320; x++) { const c = this.fb[y * 320 + x], o = y * 961 + 1 + x * 3; raw[o] = c >> 8 & 0xf8; raw[o + 1] = c >> 3 & 0xfc; raw[o + 2] = c << 3 & 0xf8; }
    const ch = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), l = Buffer.alloc(4), c = Buffer.alloc(4); l.writeUInt32BE(d.length); c.writeUInt32BE(zlib.crc32(b)); return Buffer.concat([l, b, c]); };
    const ih = Buffer.alloc(13); ih.writeUInt32BE(320, 0); ih.writeUInt32BE(240, 4); ih[8] = 8; ih[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ch('IHDR', ih), ch('IDAT', zlib.deflateSync(raw)), ch('IEND', Buffer.alloc(0))]);
  }
}
module.exports = { Chip };
