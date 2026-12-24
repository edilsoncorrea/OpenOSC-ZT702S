#!/usr/bin/env python3
"""Confere, no PC, a copia feita pelo leitor de calibracao.

  python conferir.py PASTA                 confere os arquivos de CALIBnn com os CRCs do LEIAME.TXT
  python conferir.py --qr textos.txt PASTA monta QRFF000.BIN e QRFF800.BIN em PASTA com o texto dos QR codes
                                           (um por linha) e compara com PAGFF000.BIN e PAGFF800.BIN, se existirem
"""
import argparse, pathlib, re, sys, zlib

ESPERADOS = {'PAGFF000.BIN', 'PAGFF800.BIN', 'BOOTVET.BIN', 'BOOTCOD.BIN', 'OPTION.BIN'}


def pasta(d):
    texto = (d / 'LEIAME.TXT').read_text(encoding='ascii')
    linhas = re.findall(r'^(\S+\.BIN) ([0-9A-F]{8}) ([0-9A-F]{8}) ([0-9A-F]{8}) (VAZIA)?', texto, re.M)
    erros = len(ESPERADOS - {l[0] for l in linhas})
    for nome, base, tamanho, crc, vazia in linhas:
        if vazia:
            continue
        f = d / nome
        dados = f.read_bytes() if f.exists() else b''
        ok = len(dados) == int(tamanho, 16) and zlib.crc32(dados) == int(crc, 16)
        if nome.startswith('BOOT') and len(set(dados)) < 2: ok = False      # tudo 00 ou FF nao e um dado valido
        print(f'{"OK  " if ok else "ERRO"} {nome:13} {len(dados):6} bytes, de 0x{base}')
        erros += not ok
    return erros


def qr(arquivo, d):
    paginas, vistos, total, erros = bytearray(b'\xff' * 4096), set(), 0, 0
    texto = arquivo.read_text(encoding='utf-8-sig')
    for n, t, endereco, crc, dados in re.findall(r'(\d\d)/(\d\d) (FF[0-9A-F]{3}) ([0-9A-F]{8}) ([0-9A-F]{512})(?![0-9A-F])', texto):
        dados, total = bytes.fromhex(dados), int(t)
        if zlib.crc32(dados) != int(crc, 16):
            print(f'ERRO QR {n}: CRC diferente, leia de novo')
            continue
        o = int(endereco, 16) - 0xFF000
        paginas[o:o + 256] = dados
        vistos.add(int(n))
    faltam = sorted(set(range(1, total + 1)) - vistos)
    if faltam or not total:
        print('ERRO faltam os QR codes', *faltam)
        return 1
    for i, nome in enumerate(('FF000', 'FF800')):
        dados, original = bytes(paginas[i * 2048:(i + 1) * 2048]), d / f'PAG{nome}.BIN'
        (d / f'QR{nome}.BIN').write_bytes(dados)
        print(f'OK   QR{nome}.BIN montado, CRC32 {zlib.crc32(dados):08X}: deve ser igual ao da tela do leitor')
        if original.exists() and original.read_bytes() != dados:
            print(f'ERRO diferente de {original.name}')
            erros += 1
    return erros


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('pasta', type=pathlib.Path)
    p.add_argument('--qr', type=pathlib.Path)
    a = p.parse_args()
    erros = qr(a.qr, a.pasta) if a.qr else pasta(a.pasta)
    print('COPIA CONFERIDA' if not erros else 'NAO CONFIE NESTA COPIA')
    sys.exit(bool(erros))


if __name__ == '__main__':
    main()
