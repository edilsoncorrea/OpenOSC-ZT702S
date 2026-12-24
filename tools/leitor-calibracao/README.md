# Leitor de calibração (ZOYI ZT-702S / ANENG AOS02)

Firmware temporário que copia, de dentro do multímetro, os dados que não existem em nenhum arquivo da fabricante: a **calibração** do osciloscópio, as preferências e o **bootloader**. A leitura por SWD está bloqueada, então só um programa rodando no aparelho consegue lê-los.

> **Estado: testado só em simulação no PC. Nunca foi executado em um multímetro real.** Instalar qualquer firmware tem risco, inclusive o de o aparelho não ligar mais. Se a falha for na instalação do próprio leitor, não haverá cópia.

## O que ele faz

- **Memória interna:** só lê. Não há código para apagar ou gravar. Quem grava o leitor na área do firmware é o bootloader de fábrica, como em qualquer atualização.
- **Disco `DISK`:** cria uma pasta nova (`CALIB01`, `CALIB02`...) e confere cada arquivo depois de gravar. Não substitui cópias anteriores.
- **QR codes:** mostra as duas páginas (calibração e preferências) sem gravar nada no disco. As partes vazias são omitidas; no uso normal devem ser 2 códigos.

| Tecla | Função |
|---|---|
| F1 | Salvar no disco |
| F2 | Calibração em QR codes (setas trocam, F1 volta) |
| F3 | Abrir o disco no USB |
| Segurar POWER | Desligar |

## Passo a passo

**Antes:** carregue bem a bateria, com um carregador comum de 5 V. Tire as pontas de prova. Use um cabo USB confiável.

### 1. Instalar o leitor
1. Com o aparelho desligado, segure **F1** e ligue. Aparece o disco `DISK` no PC.
2. **Copie para o PC tudo o que já está no disco.**
3. Copie `para-instalar/1-leitor/ZOYI-702S-FW-V90.ZTK` para a pasta `firmware` do disco. O nome já está certo; não renomeie no aparelho.
4. Confira a cópia. O resultado deve ser igual ao que `python build.py` mostrou (troque `E:` pela letra do disco):
   ```powershell
   Get-FileHash E:\firmware\ZOYI-702S-FW-V90.ZTK
   ```
5. Ejete o disco pelo Windows. Se a instalação não começar sozinha, aperte **F2**. **Não desligue durante a gravação.**

### 2. Fazer a cópia
1. No menu, confira a linha `Calibracao`. Verde: há dados. Amarela: a página está vazia e a V58 usa valores padrão, o que pode ser normal se você nunca fez a calibração pelo menu.
2. Aperte **F2** e fotografe todos os QR codes. Faça isso primeiro, porque não grava nada.
3. Volte com **F1** e aperte **F1** para salvar no disco. **Não desligue** até aparecer `PRONTO`.
4. Aperte **F3** para abrir o disco no USB. Se o aparelho desligar, segure F1 e ligue.
5. Copie a pasta `CALIB01` para o PC e confira:
   ```powershell
   python ferramentas/conferir.py C:\caminho\CALIB01
   ```
6. Só continue se aparecer `COPIA CONFERIDA`. Guarde a pasta em mais de um lugar.

### 3. Voltar para a V58
Repita a etapa 1 com `para-instalar/2-voltar-V58/ZOYI-702S-FW-V90.ZTK`. É o V58 original, só com outro nome. Ele não faz parte deste repositório: `build.py` só cria essa pasta se encontrar `ZOYI-702S-FW-V58.ZTK` no PC (variável `V58_ZTK`). **Tenha esse arquivo antes de instalar o leitor.**

**Por que os dois se chamam V90:** o bootloader só aceita nomes nesse formato, e a documentação do OpenOSC diz que ele recusa um número menor que o último instalado.

## Se algo der errado

- **`NAO FOI SALVO`:** a calibração continua no aparelho. Use os QR codes.
- **Faltou energia ao salvar:** o disco pode perder arquivos, porque tem só uma tabela de arquivos. A memória interna não é afetada.
- **A barra de instalação recomeça várias vezes:** não insista. Mantenha o aparelho ligado e no USB e procure ajuda antes de desligar.

## Usar os QR codes

Leia todos com um aplicativo de QR code e cole os textos em um arquivo, um por linha. O script monta `QRFF000.BIN` e `QRFF800.BIN` e os compara com os arquivos da cópia:

```powershell
python ferramentas/conferir.py --qr textos.txt C:\caminho\CALIB01
```

## Arquivos da cópia

| Arquivo | Endereço | Conteúdo |
|---|---|---|
| `PAGFF000.BIN` | `0x080FF000` | Calibração de linha de base do osciloscópio |
| `PAGFF800.BIN` | `0x080FF800` | Preferências |
| `BOOTVET.BIN` | `0x08000000` | Bootloader, vetores |
| `BOOTCOD.BIN` | `0x080C0000` | Bootloader, código |
| `OPTION.BIN` | `0x1FFFF800` | Option bytes |
| `EXTRA081.BIN`, `EXTRA0D2.BIN` | `0x08081000`, `0x080D2000` | Só se essas áreas não estiverem vazias |
| `LEIAME.TXT` | | Endereços, tamanhos e CRC32 |

**Qual página é qual:** a documentação do OpenOSC chama `0x080FF000` de configurações e `0x080FF800` de calibração. No código do V58 é o contrário: a rotina de calibração de linha de base grava em `0x080FF000`. O leitor salva as duas.

**Restaurar por SWD exige apagar o chip inteiro e ainda não foi comprovado neste modelo.** O chip do multímetro (DM1109EN) tem uma EEPROM própria, que este leitor não copia.

Esses arquivos contêm código da fabricante e dados do seu aparelho: não os publique.

## Compilar e testar

Precisa do GCC ARM do PlatformIO e do Node.js. Execute dentro de `tools/leitor-calibracao`.

```powershell
python build.py
python testes/so_leitura.py
node testes/testar.js
```

`testes/chip.js` simula o processador e executa o binário final. Ele para com erro em qualquer escrita na memória interna. O simulador não reproduz os tempos reais, a elétrica nem o bootloader de fábrica.

## Licença

GPL-3.0, como o resto deste projeto, porque usa os drivers de [boards/zt702s](../../boards/zt702s). Também inclui FatFs (ChaN) e QR Code generator (Project Nayuki, MIT).
