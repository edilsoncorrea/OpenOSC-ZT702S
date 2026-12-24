// Ponte entre o FatFs e a flash SPI externa (o disco DISK). So este arquivo grava algo, e so nessa flash externa.
#include <string.h>
#include "ff.h"
#include "diskio.h"
#include "board.h"
#include "sflash.h"

#define SECTOR 4096u
#define SECTORS 4096u           /* 16 MiB */
static BYTE check[SECTOR];
static DSTATUS state = STA_NOINIT;

DSTATUS disk_initialize(BYTE drive) {
    if (drive) return STA_NOINIT;
    sflash_init();
    uint16_t id = sflash_id();
    state = (id & 0xFF) == 0x17 ? 0 : STA_NOINIT;       /* 0x17 = 16 MiB; outro tamanho nao e o aparelho conhecido */
    return state;
}
DSTATUS disk_status(BYTE drive) { return drive ? STA_NOINIT : state; }

DRESULT disk_read(BYTE drive, BYTE *data, LBA_t sector, UINT count) {
    if (drive || state) return RES_NOTRDY;
    if (sector >= SECTORS || count > SECTORS - sector) return RES_PARERR;
    for (; count; count--, sector++, data += SECTOR) {
        sflash_read(sector * SECTOR, data, SECTOR);
        WDT_CMD = 0xAAAA;
    }
    return RES_OK;
}

static int same(uint32_t address, const BYTE *data) {
    sflash_read(address, check, SECTOR);
    WDT_CMD = 0xAAAA;
    return !memcmp(check, data, SECTOR);
}

DRESULT disk_write(BYTE drive, const BYTE *data, LBA_t sector, UINT count) {
    if (drive || state) return RES_NOTRDY;
    if (sector >= SECTORS || count > SECTORS - sector) return RES_PARERR;
    for (; count; count--, sector++, data += SECTOR) {
        uint32_t address = sector * SECTOR;
        int done = same(address, data);
        for (int attempt = 0; attempt < 3 && !done; attempt++) {
            if (sflash_erase4k(address)) continue;
            int error = 0;
            for (uint32_t page = 0; page < SECTOR && !error; page += 256) error = sflash_program(address + page, data + page, 256);
            done = !error && same(address, data);
        }
        if (!done) return RES_ERROR;
    }
    return RES_OK;
}

DRESULT disk_ioctl(BYTE drive, BYTE command, void *data) {
    if (drive || state) return RES_NOTRDY;
    if (command == CTRL_SYNC) return sflash_status() & 1 ? RES_ERROR : RES_OK;
    if (command == GET_SECTOR_COUNT) { *(LBA_t *)data = SECTORS; return RES_OK; }
    if (command == GET_BLOCK_SIZE) { *(DWORD *)data = 1; return RES_OK; }
    return RES_PARERR;
}
