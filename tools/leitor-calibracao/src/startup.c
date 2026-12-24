// Partida e vetores. Baseado em boards/zt702s/startup/startup.c do OpenOSC-ZT702S (GPL-3.0).
#include <stdint.h>
#include "board.h"
#include "lcd.h"

extern uint32_t _estack, _sidata, _sdata, _edata, _sbss, _ebss;
int main(void);

__attribute__((used, noreturn)) static void start(void) {
    power_hold_early();                               /* PC14: mantem a alimentacao; nao usa variaveis */
    uint32_t *src = &_sidata, *dst = &_sdata;
    while (dst < &_edata) *dst++ = *src++;
    for (dst = &_sbss; dst < &_ebss; ) *dst++ = 0;
    board_init();
    main();
    for (;;) { }
}

__attribute__((naked, section(".text.reset"), used)) void Reset_Handler(void) {
    __asm volatile ("cpsid i\n ldr r0, =_stack_top\n msr msp, r0\n isb\n b start\n .ltorg");
}

/* Falha: mostra e desliga ao segurar POWER. O watchdog tambem nao deixa o aparelho travado: aqui ele e recarregado. */
__attribute__((used)) static void fault_report(uint32_t *frame) {
    char b[12];
    if (lcd_ready) {
        backlight(1);
        int c = lcd_text(0, 14, " FALHA pc ", C_BLACK, C_RED);
        c = lcd_text(c, 14, fmt_x(b, frame[6], 8), C_BLACK, C_RED);
        lcd_text(c, 14, " segure POWER ", C_BLACK, C_RED);
    }
    keys_init();
    for (uint32_t up = 0, held = 0;;) {
        WDT_CMD = 0xAAAA;
        for (volatile uint32_t i = SystemCoreClock / 8000; i; i--) { }
        uint32_t k = keys_read() & (1u << KEY_POWER);
        if (!k) up = 1;
        held = k && up ? held + 1 : 0;
        if (held > 1500) { backlight(0); power_off(); }
    }
}

__attribute__((naked)) void Default_Handler(void) {
    __asm volatile ("tst lr, #4\n ite eq\n mrseq r0, msp\n mrsne r0, psp\n b fault_report");
}
void SysTick_Handler(void);

#pragma GCC diagnostic ignored "-Woverride-init"
/* 16 + 60 entradas = 0x130 bytes, como na tabela original. */
__attribute__((section(".isr_vector"), used))
const void *const vectors[16 + 60] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 6] = Default_Handler,
    [11 ... 12] = Default_Handler,
    [14] = Default_Handler,
    [15] = SysTick_Handler,
    [16 ... 16 + 59] = Default_Handler,
};
