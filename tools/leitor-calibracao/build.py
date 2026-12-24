#!/usr/bin/env python3
"""Compila o leitor de calibracao e gera o .ZTK.

Uso: python build.py            (usa o GCC ARM do PlatformIO, ou o da variavel ARM_GCC_BIN)
Saida: build/leitor.elf, build/leitor.bin e
  para-instalar/1-leitor/ZOYI-702S-FW-V90.ZTK      o leitor
  para-instalar/2-voltar-V58/ZOYI-702S-FW-V90.ZTK  o firmware original V58, so renomeado (se houver uma copia no PC:
  na variavel V58_ZTK ou no repositorio que contem este submodulo; ele nao faz parte deste projeto)
"""
import hashlib, os, pathlib, shutil, struct, subprocess, sys

HERE = pathlib.Path(__file__).resolve().parent
OSC = HERE.parent.parent
DRV = OSC / 'boards/zt702s/drivers'
BUILD, OUT = HERE / 'build', HERE / 'para-instalar'
sys.path.insert(0, str(OSC / 'scripts'))
sys.dont_write_bytecode = True
import bin_to_ztk as ztk

VERSAO = '1.1'
KEY, BASE, PAGE, LIMIT = b'ZX79AEDK', 0x08001000, 4096, 60 * 1024
V58 = pathlib.Path(os.environ.get('V58_ZTK') or OSC.parent.parent / 'firmware/zoyi-702s/ZOYI-702S-FW-V58.ZTK')
V58_SHA = '293e1f12aa46f8113e61fa47f2ee6f8b3ec49336b94fdcf84389542609d526b3'
NAME = 'ZOYI-702S-FW-V90.ZTK'
GCC_DIR = os.environ.get('ARM_GCC_BIN') or pathlib.Path.home() / '.platformio/packages/toolchain-gccarmnoneeabi/bin'
ARCH = ['-mcpu=cortex-m3', '-mthumb']        # subconjunto do Cortex-M4 do aparelho; sem ponto flutuante


def tool(name):
    return shutil.which('arm-none-eabi-' + name, path=str(GCC_DIR)) or sys.exit(f'arm-none-eabi-{name} nao encontrado')


def qr_sources():
    """O qrcodegen (MIT) vem dentro do LVGL e inclui cabecalhos dele: aqui recebe substitutos minimos."""
    d = BUILD / 'lv/a/b'
    d.mkdir(parents=True, exist_ok=True)
    for name in ('qrcodegen.c', 'qrcodegen.h'):
        shutil.copyfile(OSC / 'vendor/lvgl/src/libs/qrcode' / name, d / name)
    stub = ('#pragma once\n#define LV_USE_QRCODE 1\n#define LV_LIMITS_INCLUDE <limits.h>\n#define LV_STDBOOL_INCLUDE <stdbool.h>\n'
            '#define LV_STDDEF_INCLUDE <stddef.h>\n#define LV_STDINT_INCLUDE <stdint.h>\n'
            '#define LV_ASSERT(x) do { if (!(x)) __builtin_trap(); } while (0)\n')
    (BUILD / 'lvgl.h').write_text(stub)
    (BUILD / 'lv/lvgl_public.h').write_text(stub)
    return d


def main():
    BUILD.mkdir(exist_ok=True)
    qr = qr_sources()
    sources = [HERE / 'src' / n for n in ('startup.c', 'main.c', 'disco.c')] + [DRV / n for n in ('board.c', 'lcd.c', 'sflash.c')]
    vendor = [qr / 'qrcodegen.c', OSC / 'vendor/fatfs/ff.c']
    inc = [f'-I{p}' for p in (HERE / 'src', DRV, OSC / 'vendor/fatfs', qr)]
    objs = []
    for src in sources + vendor:
        obj = BUILD / (src.stem + '.o')
        warn = ['-w'] if src in vendor else ['-Wall', '-Wextra', '-Werror']
        subprocess.run([tool('gcc'), *ARCH, '-Os', '-g', '-std=gnu11', '-ffunction-sections', '-fdata-sections', f'-DVERSAO="{VERSAO}"',
                        f'-ffile-prefix-map={OSC}=.', *warn, *inc, '-c', str(src), '-o', str(obj)], check=True)
        objs.append(str(obj))
    elf, binary = BUILD / 'leitor.elf', BUILD / 'leitor.bin'
    subprocess.run([tool('gcc'), *ARCH, '-nostartfiles', '--specs=nano.specs', '-Wl,--gc-sections', '-Wl,--fatal-warnings', '-T', str(HERE / 'link.ld'),
                    f'-Wl,-Map={BUILD / "leitor.map"}', *objs, '-o', str(elf)], check=True)
    subprocess.run([tool('size'), str(elf)], check=True)
    subprocess.run([tool('objcopy'), '-O', 'binary', str(elf), str(binary)], check=True)
    image = binary.read_bytes()
    sp, reset = struct.unpack_from('<II', image)
    if sp != 0x20037F00 or not reset & 1 or image[5] != 0x11: sys.exit(f'vetores inesperados: {sp:#x} {reset:#x}')
    image += b'\xff' * (-len(image) % PAGE)
    while True:
        packed = ztk.ZtkContainer.pack(image, ztk.ModelProfile('702S', KEY))
        size, checksum, key = struct.unpack_from('<II8s', packed)
        if checksum & 0xFFFF: break
        image += b'\xff' * PAGE
    if len(image) > LIMIT: sys.exit(f'imagem com {len(image)} bytes: o checksum deixaria de cobrir tudo')
    if ztk.ZtkCipher(key).decrypt_ecb(packed[16:]) != image or size != len(image): sys.exit('o .ZTK nao abre de volta')
    ready = [('1-leitor', packed)]
    if V58.exists(): ready.append(('2-voltar-V58', V58.read_bytes()))
    else: print(f'aviso: {V58} nao existe; a pasta 2-voltar-V58 nao foi criada')
    for folder, data in ready:
        if folder.startswith('2') and hashlib.sha256(data).hexdigest() != V58_SHA: sys.exit('o V58 nao tem o SHA-256 esperado')
        (OUT / folder).mkdir(parents=True, exist_ok=True)
        (OUT / folder / NAME).write_bytes(data)
        print(f'{folder}/{NAME}  {len(data)} bytes  sha256 {hashlib.sha256(data).hexdigest()}')
    print(f'imagem {len(image)} bytes, reset {reset:#010x}, checksum {checksum:#06x}')


if __name__ == '__main__':
    main()
