/* Leitor de calibracao: uma imagem so, instalada pelo bootloader de fabrica em 0x08001000.
   Limite de 60 KiB: o checksum do .ZTK so cobre o tamanho modulo 64 KiB, e assim cobre a imagem inteira.
   A RAM usada fica nos primeiros 96 KiB, que existem com qualquer valor de EOPB0. */
MEMORY
{
  FLASH (rx)  : ORIGIN = 0x08001000, LENGTH = 60K
  RAM   (rwx) : ORIGIN = 0x20000000, LENGTH = 96K
}
_stack_top = ORIGIN(RAM) + LENGTH(RAM);
_stack_size = 16K;
_estack = 0x20037F00;   /* valor do vetor, igual ao do OpenOSC; Reset_Handler troca por _stack_top antes de usar a pilha */
ENTRY(Reset_Handler)
SECTIONS
{
  /* Reset_Handler logo apos a tabela de 0x130 bytes: o endereco 0x080011xx e exigido pelo checksum do .ZTK. */
  .isr_vector : { KEEP(*(.isr_vector)) KEEP(*(.text.reset)) } > FLASH
  .text : { *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH
  .ARM.exidx : { *(.ARM.exidx*) } > FLASH
  .data : { _sdata = .; *(.data*) . = ALIGN(4); _edata = .; } > RAM AT > FLASH
  _sidata = LOADADDR(.data);
  .bss (NOLOAD) : { _sbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } > RAM
  ASSERT(_ebss + _stack_size <= _stack_top, "RAM insuficiente")
}
