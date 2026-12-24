"""Compara os QR codes desenhados na tela simulada com os da biblioteca Python qrcode, modulo por modulo."""
import pathlib, struct, sys, zlib, qrcode
B = pathlib.Path(__file__).resolve().parent.parent / 'build'
cal, bad = (B / 'teste-qr-paginas.bin').read_bytes(), 0
blocks, texts = [i for i in range(16) if set(cal[i * 256:(i + 1) * 256]) != {255}], []
assert len(blocks) == 5
for i, b in enumerate(blocks):
    px = struct.unpack('<76800H', (B / f'teste-qr{i+1}.raw').read_bytes())
    x0, y0, size = 22, (240 - 195) // 2, 65
    got = [[px[(y0 + y * 3 + 1) * 320 + x0 + x * 3 + 1] == 0 for x in range(size)] for y in range(size)]
    d = cal[b * 256:(b + 1) * 256]
    text = f'{i+1:02}/{len(blocks):02} FF{b * 256:03X} {zlib.crc32(d):08X} {d.hex().upper()}'
    texts.append(text); match = []
    for mask in range(8):
        q = qrcode.QRCode(version=12, error_correction=qrcode.constants.ERROR_CORRECT_L, mask_pattern=mask, border=0)
        q.add_data(qrcode.util.QRData(text, mode=qrcode.util.MODE_ALPHA_NUM)); q.make(fit=False)
        if [[bool(v) for v in r] for r in q.get_matrix()] == got: match.append(mask)
    print(f'QR {i+1}: {"igual, mascara %d" % match[0] if match else "DIFERENTE"}'); bad += not match
(B / 'qr.txt').write_text('\n'.join(texts)); (B / 'qr-falta.txt').write_text('\n'.join(texts[:-1])); sys.exit(bad)
