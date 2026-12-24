"""Confere no binario final que nao ha as chaves que destravam a flash interna nem o endereco do controlador dela."""
import pathlib, re, struct, subprocess, sys
B = pathlib.Path(__file__).resolve().parent.parent / 'build'
image = (B / 'leitor.bin').read_bytes()
bad = [f'{v:#010x} em {i:#x}' for i in range(0, len(image) - 3) for v in struct.unpack_from('<I', image, i)
       if v in (0x45670123, 0xCDEF89AB) or 0x40022000 <= v < 0x40022400]
dis = subprocess.run([str(pathlib.Path.home() / '.platformio/packages/toolchain-gccarmnoneeabi/bin/arm-none-eabi-objdump'), '-d', str(B / 'leitor.elf')],
                     capture_output=True, text=True, check=True).stdout
# Constantes montadas por movw/movt (inclusive as metades das chaves)
for l in dis.splitlines():
    m = re.search(r'\bmov[wt]\S*\s+\w+, #(\d+)', l)
    if m and int(m[1]) in (0x4567, 0xCDEF, 0x89AB, 0x4002): bad.append(l.strip())
near = sorted({int(x, 16) for x in re.findall(r'\.word\s+0x(4002[0-9a-f]{4})', dis)})
print('constantes 0x4002xxxx:', *map(hex, near)); print('ERRO', *bad, sep='\n  ') if bad else print('ok: nada que destrave, apague ou grave a flash interna')
sys.exit(bool(bad))
