// Leitor de calibracao do ZOYI ZT-702S / ANENG AOS02.
// Copia para o disco do aparelho (e mostra em QR codes) o que nao existe em nenhum arquivo da fabricante: o
// bootloader, as configuracoes e a calibracao. So LE a flash interna: nao ha aqui codigo que a apague ou grave.
// SPDX-License-Identifier: GPL-3.0-only
#include <string.h>
#include "ff.h"
#include "board.h"
#include "lcd.h"
#include "sflash.h"
#include "qrcodegen.h"

#define K(n) (1u << (n))
enum { F1 = 0, F2 = 1, F3 = 10, LEFT = 6, RIGHT = 9 };
/* No V58, 0x080FF000 tem a tabela da calibracao de linha de base (gravada em 0x0800A6E2, 7 x 11 valores) e 0x080FF800,
   as preferencias. A documentacao do OpenOSC descreve as duas ao contrario; por isso os QR codes trazem ambas. */
#define PAGES 0x080FF000u
#define PAGES_BYTES 4096u
#define QR_BLOCK 256u
#define UID ((const volatile uint32_t *)0x1FFFF7E8u)

typedef struct { const char *name; uint32_t base, bytes; int optional; const char *what; } region_t;
/* Mesmas faixas que o OpenOSC guarda em /openosc/BACKUP, mais os option bytes e as areas que deveriam estar vazias. */
static const region_t regions[] = {
    {"PAGFF000.BIN", 0x080FF000, 0x800,   0, "calibracao de linha de base"},
    {"PAGFF800.BIN", 0x080FF800, 0x800,   0, "preferencias"},
    {"BOOTVET.BIN",  0x08000000, 0x1000,  0, "bootloader, vetores"},
    {"BOOTCOD.BIN",  0x080C0000, 0x12000, 0, "bootloader, codigo"},
    {"OPTION.BIN",   0x1FFFF800, 0x30,    0, "option bytes (EOPB0 em +0x10)"},
    {"EXTRA081.BIN", 0x08081000, 0x3F000, 1, "area normalmente vazia"},
    {"EXTRA0D2.BIN", 0x080D2000, 0x2D000, 1, "area normalmente vazia"},
};
#define REGIONS (sizeof regions / sizeof regions[0])

static FATFS fs;
static BYTE buffer[4096];
static uint32_t crcs[REGIONS];
static uint8_t blank[REGIONS];

/* CRC-32 do zlib/zip. */
static uint32_t crc32(const uint8_t *p, uint32_t n) {
    uint32_t c = ~0u;
    for (uint32_t i = 0; i < n; i++) {
        c ^= p[i];
        for (int b = 0; b < 8; b++) c = c >> 1 ^ (0xEDB88320u & -(c & 1));
        if (!(i & 4095)) WDT_CMD = 0xAAAA;
    }
    return ~c;
}
static int is_blank(const uint8_t *p, uint32_t n) {
    for (uint32_t i = 0; i < n; i++) if (p[i] != 0xFF) return 0;
    return 1;
}

static void clear(void) { lcd_fill(0, 0, LCD_W, LCD_H, C_BLACK); }
static void line(int row, const char *s, uint16_t color) {
    lcd_fill(0, (uint16_t)(row * 16), LCD_W, 16, C_BLACK);
    lcd_text(1, row, s, color, C_BLACK);
}
static char *put(char *d, const char *s) { while (*s) *d++ = *s++; *d = 0; return d; }
static char *hex(char *d, uint32_t v, int n) { fmt_x(d, v, n); return d + n; }

static uint32_t battery_mv(void) { return (uint32_t)batt_adc_read() * 5000u / 4096u; }
static int usb_power(void) { return GPIO_IDT(GPIOE) >> 3 & 1; }

/* Uma tecla por aperto. Segurar POWER por 1,2 s desliga. */
static uint32_t wait_key(void) {
    static uint32_t up;                               /* teclas ja vistas soltas: a que ligou o aparelho nao conta */
    uint32_t power_since = 0, last = 0;
    for (;;) {
        delay_ms(20);
        uint32_t raw = keys_read();
        uint32_t stable = raw & last;
        last = raw;
        up |= ~raw;
        uint32_t k = stable & up;
        if (k & K(KEY_POWER)) {
            if (!power_since) power_since = millis() | 1;
            else if (millis() - power_since > 1200) {
                clear(); line(7, "Desligando. Solte a tecla.", C_WHITE);
                delay_ms(500);
                backlight(0);
                power_off();
                for (;;) WDT_CMD = 0xAAAA;
            }
            continue;
        }
        power_since = 0;
        if (k) { up &= ~k; return k; }
    }
}

/* ---- gravacao no disco ---- */
static const char *failure;
static FRESULT last_result;
static int fail(const char *why, FRESULT r) { failure = why; last_result = r; return 0; }

static char *path(char *d, unsigned folder, const char *name) {
    char *p = put(d, "/CALIB");
    *p++ = (char)('0' + folder / 10); *p++ = (char)('0' + folder % 10); *p = 0;
    if (name) { *p++ = '/'; p = put(p, name); }
    return p;
}

static int save(unsigned folder, const char *name, const uint8_t *data, uint32_t bytes) {
    static FIL file;
    char to[32], tmp[32];
    path(to, folder, name);
    path(tmp, folder, "COPIA.TMP");
    FRESULT r = f_open(&file, tmp, FA_WRITE | FA_CREATE_ALWAYS);
    if (r) return fail("criar arquivo", r);
    for (uint32_t at = 0; at < bytes && !r; ) {
        UINT n = bytes - at < sizeof buffer ? bytes - at : sizeof buffer, done = 0;
        memcpy(buffer, data + at, n);
        r = f_write(&file, buffer, n, &done);
        if (!r && done != n) r = FR_DENIED;           /* disco cheio */
        at += n;
    }
    FRESULT c = f_close(&file);
    if (r || c) return fail("gravar arquivo", r ? r : c);
    if ((r = f_open(&file, tmp, FA_READ))) return fail("reabrir arquivo", r);
    int equal = f_size(&file) == bytes;
    for (uint32_t at = 0; at < bytes && equal && !r; ) {
        UINT n = bytes - at < sizeof buffer ? bytes - at : sizeof buffer, done = 0;
        r = f_read(&file, buffer, n, &done);
        equal = done == n && !memcmp(buffer, data + at, n);
        at += n;
    }
    c = f_close(&file);
    if (r || c || !equal) return fail("conferir arquivo", r ? r : c);
    if ((r = f_rename(tmp, to))) return fail("renomear arquivo", r);
    return 1;
}

static char report[1600];
static uint32_t make_report(void) {
    char *p = put(report, "Leitor de calibracao " VERSAO " - ZT-702S / AOS02\r\nMCU ");
    p = hex(p, DEBUG_IDCODE, 8);
    p = put(p, "  UID ");
    for (int i = 2; i >= 0; i--) p = hex(p, UID[i], 8);
    p = put(p, "  EOPB0 "); p = hex(p, USD_EOPB0, 4);
    p = put(p, "\r\nArquivo, endereco, tamanho, CRC32 (hexadecimal):\r\n");
    for (unsigned i = 0; i < REGIONS; i++) {
        p = put(p, regions[i].name); p = put(p, " "); p = hex(p, regions[i].base, 8);
        p = put(p, " "); p = hex(p, regions[i].bytes, 8);
        p = put(p, " "); p = hex(p, crcs[i], 8);
        p = put(p, regions[i].optional && blank[i] ? " VAZIA, sem arquivo; " : " "); p = put(p, regions[i].what); p = put(p, "\r\n");
    }
    p = put(p, "Guarde esta pasta em mais de um lugar. Os arquivos so servem para este aparelho.\r\n");
    return (uint32_t)(p - report);
}

/* O FatFs decide entre FAT12 e FAT16 pelo numero de clusters, e este disco fica bem no limite (4085). Se o proprio
   disco indicar outra coisa, nada e gravado: com o tipo errado, os arquivos existentes seriam danificados. */
static int fat_type_ok(void) {
    if (fs.fs_type != FS_FAT12 && fs.fs_type != FS_FAT16) return 0;
    sflash_read((uint32_t)fs.volbase * 4096, buffer, 64);
    if (!memcmp(buffer + 54, "FAT12", 5) && fs.fs_type != FS_FAT12) return 0;
    if (!memcmp(buffer + 54, "FAT16", 5) && fs.fs_type != FS_FAT16) return 0;
    BYTE media = buffer[21];                          /* a FAT comeca com este byte; apagada por um corte de energia, com 0xFF */
    sflash_read((uint32_t)fs.fatbase * 4096, buffer, 4);
    if (media < 0xF0 || media == 0xFF || buffer[0] != media || buffer[1] != 0xFF) return 0;
    return fs.fs_type == FS_FAT12 || (buffer[2] == 0xFF && (buffer[3] & 0x3F) == 0x3F);
}

static int save_all(unsigned *folder) {
    FRESULT r = f_mount(&fs, "", 1);
    if (r) return fail("abrir o disco", r);
    if (!fat_type_ok()) return fail("identificar o disco", FR_NO_FILESYSTEM);
    uint32_t need = 8;                                /* LEIAME, pasta e folga, em setores */
    for (unsigned i = 0; i < REGIONS; i++) if (!(regions[i].optional && blank[i])) need += (regions[i].bytes + 4095) / 4096 + 1;
    DWORD clusters; FATFS *volume;
    if ((r = f_getfree("", &clusters, &volume))) return fail("ler espaco livre", r);
    if (clusters * volume->csize < need) return fail("disco cheio", FR_DENIED);
    char name[32];
    unsigned n = 1;
    FILINFO info;
    for (; n < 100; n++) {                            /* sempre uma pasta nova: nunca escreve sobre uma copia anterior */
        path(name, n, 0);
        r = f_stat(name, &info);
        if (r == FR_NO_FILE) break;
        if (r) return fail("procurar pasta", r);
    }
    if (n == 100) return fail("ja ha 99 copias", FR_EXIST);
    if ((r = f_mkdir(name))) return fail("criar pasta", r);
    *folder = n;
    for (unsigned i = 0; i < REGIONS; i++) {
        if (regions[i].optional && blank[i]) continue;
        char text[40];
        put(put(put(text, "Copiando "), regions[i].name), " ...");
        line(5, text, C_WHITE);
        if (!save(n, regions[i].name, (const uint8_t *)regions[i].base, regions[i].bytes)) return 0;
    }
    if (!save(n, "LEIAME.TXT", (const uint8_t *)report, make_report())) return 0;
    if ((r = f_mount(0, "", 0))) return fail("fechar o disco", r);
    return 1;
}

static void screen_save(void) {
    char text[41], *p;
    unsigned folder = 0;
    clear();
    line(1, "SALVAR NO DISCO", C_CYAN);
    if (battery_mv() < 3500 && !usb_power()) {
        line(4, "Bateria baixa. Ligue o cabo USB", C_RED);
        line(5, "e tente de novo.", C_RED);
    } else {
        line(3, "Nao desligue.", C_YELLOW);
        failure = 0;
        if (save_all(&folder)) {
            line(3, "PRONTO: copia gravada e conferida.", C_GREEN);
            path(text, folder, 0);
            char full[41]; put(put(full, "Pasta no disco: "), text + 1);
            line(5, full, C_WHITE);
            line(7, "Agora copie essa pasta para o PC", C_WHITE);
            line(8, "(F3 no menu abre o disco no USB).", C_WHITE);
        } else {
            line(3, "NAO FOI SALVO.", C_RED);
            p = put(text, "Erro ao "); p = put(p, failure); p = put(p, " ("); fmt_u(p, last_result, 1); p += strlen(p); put(p, ")");
            line(5, text, C_RED);
            f_mount(0, "", 0);
            line(7, "A calibracao segue intacta.", C_WHITE);
            line(8, "Use os QR codes (F2 no menu).", C_WHITE);
        }
    }
    line(13, "Qualquer tecla: menu", C_YELLOW);
    wait_key();
}

/* ---- QR codes ---- */
static uint8_t qr[qrcodegen_BUFFER_LEN_FOR_VERSION(12)], qr_temp[qrcodegen_BUFFER_LEN_FOR_VERSION(12)];

static uint8_t qr_blocks[PAGES_BYTES / QR_BLOCK], qr_count;   /* so os blocos que nao estao vazios (tudo 0xFF) */
static char *two(char *d, unsigned v) { *d++ = (char)('0' + v / 10); *d++ = (char)('0' + v % 10); *d = 0; return d; }

/* "01/02 FF000 CRC32 dados": numero, endereco (080FF000), CRC32 do bloco e os 256 bytes em hexadecimal. */
static void draw_qr(unsigned index) {
    static char text[560];
    const uint8_t *data = (const uint8_t *)PAGES + qr_blocks[index] * QR_BLOCK;
    char n[6], *p = two(n, index + 1);
    *p++ = '/'; two(p, qr_count);
    p = put(text, n); *p++ = ' ';
    p = hex(p, (uint32_t)data, 5); *p++ = ' ';
    p = hex(p, crc32(data, QR_BLOCK), 8); *p++ = ' ';
    for (unsigned i = 0; i < QR_BLOCK; i++) p = hex(p, data[i], 2);
    clear();
    if (!qrcodegen_encodeText(text, qr_temp, qr, qrcodegen_Ecc_LOW, 12, 12, qrcodegen_Mask_AUTO, false)) {
        line(5, "Erro ao gerar o QR code", C_RED);
        return;
    }
    int size = qrcodegen_getSize(qr), x0 = 10 + 12, y0 = (LCD_H - size * 3) / 2;
    lcd_fill(10, (uint16_t)(y0 - 12), (uint16_t)(size * 3 + 24), (uint16_t)(size * 3 + 24), C_WHITE);
    for (int y = 0; y < size; y++)
        for (int x = 0; x < size; x++)
            if (qrcodegen_getModule(qr, x, y)) lcd_fill((uint16_t)(x0 + x * 3), (uint16_t)(y0 + y * 3), 3, 3, C_BLACK);
    lcd_text_xy(238, 30, n, 2, C_CYAN, C_BLACK);
    lcd_text(30, 6, "Fotografe", C_WHITE, C_BLACK);
    lcd_text(30, 7, "todos.", C_WHITE, C_BLACK);
    lcd_text(30, 9, "< e >", C_YELLOW, C_BLACK);
    lcd_text(30, 10, "trocam", C_YELLOW, C_BLACK);
    lcd_text(30, 12, "F1: menu", C_YELLOW, C_BLACK);
}

static void screen_qr(void) {
    unsigned index = 0;
    qr_count = 0;
    for (unsigned i = 0; i < sizeof qr_blocks; i++)
        if (!is_blank((const uint8_t *)PAGES + i * QR_BLOCK, QR_BLOCK)) qr_blocks[qr_count++] = (uint8_t)i;
    if (!qr_count) {
        clear();
        line(5, "As duas paginas estao vazias.", C_RED);
        line(13, "Qualquer tecla: menu", C_YELLOW);
        wait_key();
        return;
    }
    for (;;) {
        draw_qr(index);
        uint32_t k = wait_key();
        if (k & K(F1)) return;
        if (k & K(LEFT)) index = (index + qr_count - 1u) % qr_count;
        else if (k & (K(RIGHT) | K(F2))) index = (index + 1) % qr_count;
    }
}

/* O mesmo caminho do firmware original (0x080032D8) para o modo disco do bootloader: duas palavras na RAM e reset. */
static void usb_disk(void) {
    clear();
    if (USD_EOPB0 & 1) {
        line(5, "Desligue, segure F1 e ligue", C_WHITE);
        line(6, "para abrir o disco no USB.", C_WHITE);
        line(13, "Qualquer tecla: menu", C_YELLOW);
        wait_key();
        return;
    }
    line(5, "Abrindo o disco no USB ...", C_WHITE);
    line(7, "Se desligar: segure F1 e ligue.", C_WHITE);
    delay_ms(800);
    __asm volatile ("cpsid i");
    REG32(BOOT_HANDOVER) = BOOT_MAGIC0;
    REG32(BOOT_HANDOVER + 4) = BOOT_MAGIC1;
    __asm volatile ("dsb");
    SCB_AIRCR = (SCB_AIRCR & 0x700) | 0x05FA0004;
    for (;;) WDT_CMD = 0xAAAA;
}

int main(void) {
    char text[41], *p;
    keys_init();
    lcd_init();
    GPIO_SCR(GPIOB) = 1u << 11;                       /* como no original, depois de iniciar a tela */
    batt_adc_init();
    backlight(1);
    line(1, "LEITOR DE CALIBRACAO " VERSAO, C_CYAN);
    line(3, "Lendo ...", C_WHITE);
    for (unsigned i = 0; i < REGIONS; i++) {
        const uint8_t *data = (const uint8_t *)regions[i].base;
        blank[i] = (uint8_t)is_blank(data, regions[i].bytes);
        crcs[i] = crc32(data, regions[i].bytes);
    }
    for (;;) {
        clear();
        line(0, "LEITOR DE CALIBRACAO " VERSAO, C_CYAN);
        line(1, "So le a memoria interna.", C_GRAY);
        p = put(text, "Calibracao: ");
        if (blank[0]) put(p, "vazia (usa o padrao)"); else hex(p, crcs[0], 8);
        line(3, text, blank[0] ? C_YELLOW : C_GREEN);
        p = put(text, "Preferenc.: "); if (blank[1]) put(p, "vazia"); else hex(p, crcs[1], 8);
        line(2, text, C_WHITE);
        p = put(text, "Bootloader: "); hex(p, crcs[3], 8);
        line(4, text, C_WHITE);
        p = put(text, "MCU "); p = hex(p, DEBUG_IDCODE, 8); p = put(p, "  EOPB0 "); hex(p, USD_EOPB0, 4);
        line(5, text, C_WHITE);
        p = put(text, "Bateria: "); fmt_u(p, battery_mv(), 1); p += strlen(p); put(p, usb_power() ? " mV  USB ligado" : " mV");
        line(6, text, C_WHITE);
        line(8, "F1: salvar no disco", C_YELLOW);
        line(9, "F2: calibracao em QR codes", C_YELLOW);
        line(10, "F3: abrir o disco no USB", C_YELLOW);
        line(11, "Segure POWER: desligar", C_YELLOW);
        uint32_t k = wait_key();
        if (k & K(F1)) screen_save();
        else if (k & K(F2)) screen_qr();
        else if (k & K(F3)) usb_disk();
    }
}
