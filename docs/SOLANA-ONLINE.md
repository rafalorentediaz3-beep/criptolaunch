# Cabezones: partidas online y SOL

La implementación incluye un servidor autoritativo de partidas, autenticación
Wallet Standard / Sign In With Solana y un programa compacto Pinocchio de depósitos iguales.
El despliegue inicial permanece en devnet. No se ha desplegado ni auditado el
programa y no se ha habilitado dinero real.

## Qué está funcionando y qué falta

- Probados localmente: física, salas, dos navegadores con identidades distintas,
  firma Ed25519, mensaje off-chain v1, reconexión y controles remotos. La prueba
  de navegador incluye Phantom directo simulado y el caso de dos jugadores que
  crean salas separadas: ambos ven la otra sala en vivo y pueden cambiar a ella.
- Implementados: depósito de SOL, comprobación de cuenta y dos aportaciones
  iguales, pago al ganador, cancelación, caducidad y recuperación independiente
  del servidor. Las **10 pruebas del programa en un validador local** de
  `solana/tests/escrow.test.mjs` pasan con Solana CLI 4.3.2 y Anchor 1.2.2 en WSL2.
  Comprueban pagos exactos a cualquiera de los jugadores, firmas/destinatarios
  indebidos, doble pago, devoluciones netas, el 4% fijo y el ciclo completo de
  propuestas cofirmadas con un árbitro sin fondos. Usan SOL local, sin valor real.
- Pendientes para apostar: revisar el programa, desplegarlo en devnet y
  configurar el árbitro. Para mainnet se necesita además una wallet de despliegue
  financiada y el servicio de elegibilidad. El dinero real sigue desactivado.
- La compilación completa de Next se ha ejecutado en Vercel. La web, la pasarela
  WSS y el servicio permanente de partidas se publican en el mismo proyecto.
- Supabase PostgreSQL conserva salas, resultados, sesiones con tokens hasheados
  y órdenes. El esquema privado `cabezones` aplica RLS y revoca el acceso a
  `PUBLIC`, `anon` y `authenticated`; solo el servidor accede con sus credenciales.
  La conexión TLS verifica certificado y nombre del servidor usando la CA pública
  de Supabase. Ninguna clave de base de datos se envía al navegador.

## Modelo de confianza y reglas

El servidor ejecuta `stepMatch` a 120 Hz. Los clientes mandan únicamente botones,
con secuencia creciente y límite de frecuencia; nunca mandan posiciones, goles
o ganadores. Se publican instantáneas a 20 Hz para el dibujo.

El resultado depende del árbitro del servidor: **no es un resultado trustless**.
Su clave solo autoriza el inicio y la liquidación de un depósito cuyo importe y
participantes ya están fijados. El programa no permite al árbitro desviar el bote
a una tercera dirección ni acceder a otros fondos de las wallets.

Cada jugador deposita la misma cantidad de lamports; se permiten hasta nueve
decimales de SOL. No se usan flotantes para comparar apuestas. El ganador recibe
el depósito neto de ambas apuestas. Al aportar, el 4% de cada apuesta se envía a
`52Ke8gokk8pyBn2irSzTdC7tAtepD8onfw9QLg2KiWyH`, dirección pública validada y
confirmada por el propietario. Esa comisión no se devuelve al cancelar. Por
ejemplo, 0,10 + 0,10 SOL producen 0,008 SOL de comisión y 0,192 SOL de premio.
Los lamports fraccionarios de la comisión se redondean hacia abajo por depósito.
Las tasas de red van aparte y las pagan los jugadores: el creador firma y paga
su depósito; el invitado firma y paga depósito + inicio atómicos; el ganador
firma y paga el cobro. El árbitro cofirma mensajes exactos, sin enviar ni pagar
transacciones. El navegador reconstruye las instrucciones, verifica su firma,
rechaza transferencias adicionales y limita la tasa de red. El creador recupera
la reserva de la cuenta cerrando el recibo después de resolver los depósitos.

Un empate a los 90 segundos entra en gol de oro. Hay 30 segundos de gracia para
reconectar; si un jugador no vuelve, pierde. Si ambos desaparecen, se devuelven
los depósitos netos. Un encuentro que no logra terminar antes del vencimiento se
cancela y permite recuperar esos depósitos, conservando la comisión ya cobrada.

El creador puede cancelar antes de que el rival iguale el depósito. El plazo para
aportar es de cuatro minutos. La caducidad de recuperación de una partida
financiada se fija al crear la sala (28 min 20 s); no puede alargarse después.
Una vez vencida, cualquiera puede ejecutar la devolución a los participantes
originales aunque el árbitro esté caído. La web permite descubrir depósitos por
wallet directamente en Solana, además de guardar sus referencias públicas.

## Desarrollo local (Node 24)

En `web`:

```text
npm ci
npm test
npm run online:server
npm run dev
```

`online:server` carga `.env.online` si existe. Copiar su plantilla
`.env.online.example`. Sin programa y árbitro configurados el servidor permite
partidas sin apuesta y rechaza depósitos. En PowerShell usar `npm.cmd` si está
restringida la ejecución de `npm.ps1`.

En este workspace de Windows la ruta completa supera el límite de Turbopack;
el build se ha verificado con `npm run build -- --webpack`, junto con `npm test`
y el chequeo TypeScript. Este límite local no afecta al build Linux en Vercel.

La vista previa alternativa es `node scripts/preview-soccer.mjs` en el puerto
3107. Las comprobaciones de navegador están en `scripts/check-soccer-browser.mjs`
y `scripts/check-online-browser.mjs`; requieren Chrome con CDP en el puerto 9227.
Las wallets sintéticas nunca firman transacciones. La prueba admite páginas
locales y el dominio de producción exacto, comprobando que las apuestas están
desactivadas antes de acceder a producción.

## Compilar y validar el programa

Instalar herramientas según la [documentación oficial de Solana](https://solana.com/docs/intro/installation).
El proyecto fija Anchor 1.2.2. En Linux/macOS/WSL, desde `solana`:

```text
anchor build
bash scripts/build-compact.sh
NO_DNA=1 anchor test --skip-build --validator legacy
```

El ID público preparado es `8gbAH18mKiaQwghgDNXDXLKadL3ZiYBbF4ianpftQtn3`;
todavía no está desplegado en una red pública. En CI se genera una identidad
local antes de sincronizar. Anchor sirve de referencia y genera el layout IDL;
**el binario de producción es el de `compact/`**, que aplica el 4%. No desplegar
el binario Anchor de referencia. Las pruebas rechazan RPC que
no sea local y cubren apuestas desiguales, firmas ajenas, redirección del bote,
doble cobro, devolución, caducidad y recuperación de reserva. El flujo manual
de GitHub Actions `Solana escrow validation` prepara el mismo entorno.

Antes de publicar, hacer una revisión independiente de seguridad. Después,
desplegar en devnet con la identidad de despliegue del operador:

```text
solana program deploy target/compact/cabezones_escrow_compact.so --url devnet --program-id <clave-del-programa> --keypair <wallet-devnet>
```

Las claves del operador se configuran como archivos privados/secretos del
servicio. No se introducen en el navegador ni en el repositorio, y no deben
enviarse por chat. El árbitro puede funcionar con **0 SOL**: solamente cofirma;
los jugadores envían las transacciones y pagan sus propias tasas.

## Publicar el servidor y la web

El proyecto Vercel `criptolaunch` publica la web y `/api/online/socket` como
pasarela WebSocket. `web/vercel.json` configura un daemon permanente en `iad1`
con `web/Dockerfile.online`. La integración existente suministra
`POSTGRES_URL_NON_POOLING`; se necesita conexión directa o pooler en modo sesión
para `LISTEN/NOTIFY` y bloqueos de sesión. El pooler de transacciones no sirve.

Un bloqueo consultivo de PostgreSQL elige un único árbitro. Las funciones
comparten eventos, órdenes y sesiones mediante la base de datos. Las conexiones
se recuperan con tokens opacos sin pedir una firma nueva cada vez. Las salas
terminadas se conservan 30 días; los tokens caducan en una hora y las órdenes
procesadas se purgan al día. `/api/online/health` comprueba el latido del árbitro.

### Servidor de partidas en Render

`render.yaml` sitúa la instancia gratuita en Virginia, cerca de PostgreSQL. El contenedor
ejecuta el mismo árbitro PostgreSQL y ofrece `/health` y `/socket`. La web
sigue alojada en Vercel. El origen autorizado para los jugadores es
`https://criptolaunch.vercel.app`.

1. Conecta a Render la rama que contiene el Blueprint y los archivos del
   servidor. En sus variables privadas configura la URL de PostgreSQL con
   pooler de sesión y un rol limitado a leer y escribir las tablas de
   `cabezones`, la configuración de Solana y la misma clave del árbitro
   que firmó los tickets existentes. Las variables marcadas `sync: false` se
   suministran desde el panel de Render. El rol necesita las políticas RLS
   correspondientes y acceso a la secuencia de órdenes. El migrador de Vercel
   conserva la responsabilidad de los cambios de esquema.
2. Comprueba que `https://<servicio>.onrender.com/health` y
   `https://criptolaunch.vercel.app/api/online/health` devuelven 200, y que
   `wss://<servicio>.onrender.com/socket` devuelve la red y el programa
   esperados en el mensaje `hello`. Prueba una sala sin apuesta antes del cambio.
3. Configura `NEXT_PUBLIC_MATCH_SERVER_URL=wss://<servicio>.onrender.com/socket`
   en Vercel y vuelve a desplegar la web. Los mensajes de los jugadores deben
   llegar directamente a Render para que el servicio reconozca el uso real.
   Retira la configuración `daemons.matches` de Vercel en el mismo despliegue
   de corte para evitar que compita por el liderazgo cuando recupere su cuota.
4. Vuelve a comprobar la lista pública, el acceso con wallet, el chequeo de
   edad y una partida de dos jugadores sin fondos reales en la URL final.

El modo gratuito se suspende tras 15 minutos sin tráfico entrante. Para eliminar
esa espera, cambia **el mismo servicio** a la instancia de 0,5 CPU y 512 MB
(`0.5c-512mb`, antes Starter) en Render. Si aplicas el Blueprint de nuevo,
actualiza también su campo `plan`. La URL de WebSocket, la base de datos y el
contrato pueden seguir siendo los mismos.

Para alojar el servidor fuera de Vercel, `Dockerfile.match` y `compose.online.yml`
ofrecen la alternativa SQLite. Esa alternativa debe tener:

- Una única réplica por base de datos y disco persistente para `/app/data`.
- Un proxy HTTPS/WSS con conexiones WebSocket y timeout de al menos 30 minutos.
- `ALLOWED_ORIGINS` con el origen HTTPS exacto de la web, sin comodines.
- `SOLANA_CLUSTER=devnet`, RPC, ID del programa desplegado y la ruta al secreto
  `REFEREE_KEYPAIR_FILE` según `.env.online.example`.
- Copias de seguridad de SQLite y un mecanismo externo de custodia del secreto.

No lanzar dos procesos autoritativos independientes sobre la misma base o URL.
Esta instancia admite hasta 32 partidas simultáneas para acotar su carga.
Para escalar se necesita asignar cada sala a un único proceso y coordinar el
directorio de salas; este paquete no implementa un clúster de árbitros.

Configurar en Vercel las variables públicas de `web/.env.example`:

```text
NEXT_PUBLIC_SITE_URL=https://criptolaunch.vercel.app
NEXT_PUBLIC_MATCH_SERVER_URL=wss://criptolaunch.vercel.app/api/online/socket
NEXT_PUBLIC_SOLANA_CLUSTER=devnet
NEXT_PUBLIC_SOLANA_RPC_URL=https://api.devnet.solana.com
NEXT_PUBLIC_SOLANA_ESCROW_PROGRAM_ID=<ID-real-del-programa>
```

El ID y la red deben coincidir en servidor y web. Las claves privadas y tokens
del servicio de elegibilidad nunca llevan prefijo `NEXT_PUBLIC_`.

## Mainnet y reputación de wallets

### Saldo de juego y liquidación automática

La cabecera muestra las aportaciones netas de la wallet conectada que
siguen depositadas en escrows de partidas. El menú de wallet enlaza con el
depósito de una partida y el cobro o la recuperación que permita su estado.
El saldo reutilizable será un depósito en una cuenta del programa asociada
a la wallet del jugador. Se publicará junto con el flujo completo de apuestas,
tras probarlo en local.

- El jugador firma el depósito y cada retirada con la misma wallet personal.
  Un permiso de juego se puede revocar en cualquier momento, no caduca y
  cubre hasta el 100 % del saldo disponible. La clave delegada puede autorizar
  apuestas y carece de autoridad para retirar fondos.
- Cada apuesta debe quedar bloqueada en el programa antes de iniciar el
  partido. Las operaciones concurrentes deben observar el saldo disponible
  real. Cada identificador de partido debe poder liquidarse una sola vez.
- Al finalizar, el árbitro firma el resultado y una cuenta de servicio presenta
  la liquidación. El programa abona el premio a la wallet del ganador. La pérdida
  sale de lo que ya se bloqueó en la partida. Cada retirada del saldo de juego
  sigue requiriendo la firma de la wallet propietaria.
- Antes de publicar la liquidación automática, hay que probar la política de
  comisiones y quién las adelanta, los resultados repetidos, el reembolso
  cuando el árbitro falla, las revocaciones y la compatibilidad con escrows ya
  abiertos. La actualización en Mainnet requiere la firma de la autoridad del
  programa y una cotización del binario definitivo.

La opción de compilación `vault-preview` incluye el saldo reutilizable. El
jugador puede depositar sin crear una sala, pagar la apuesta desde su saldo de
juego o depositar directamente para una sola partida. El 4 % se descuenta
cuando se compromete la apuesta. La primera aportación al saldo incluye la
reserva recuperable de su cuenta Solana. Al usar el saldo, el anfitrión paga
también la reserva recuperable de la partida y el saldo reembolsa al pagador
por la comisión de red. Cada confirmación de apuesta desde saldo requiere el
árbitro y una firma de la clave del navegador que el jugador autorizó. El
privilegio de retirar el saldo pertenece a la wallet propietaria.

El servidor habilita `PLAY_BALANCE_ENABLED=true` con un pagador de
liquidaciones configurado. En Mainnet valida `PLAY_BALANCE_PROGRAM_DATA_SHA256`
contra los bytes finalizados de la cuenta `ProgramData` a partir del byte 45,
incluyendo el relleno. Tras verificar la actualización y el servidor, activa
`NEXT_PUBLIC_SOLANA_PLAY_BALANCE_ENABLED=true` en Vercel. Este último valor
permite gestionar el saldo incluso cuando el servidor de partidas está caído.
El build normal excluye `vault-preview`; conserva el binario publicado por
separado del candidato a actualizar.

`LOCAL_SETTLEMENT_PAYER_KEYPAIR` habilita la liquidación
automática del escrow actual en localnet, con una cuenta de servicio que paga
la red y el árbitro que firma el resultado. El mismo mecanismo para el escrow
actual admite `MAINNET_AUTOMATIC_SETTLEMENT_ENABLED=true` y una clave dedicada
`AUTOMATIC_SETTLEMENT_PAYER_KEYPAIR` guardada como secreto del servidor.
Comprueba el saldo de ese pagador antes de habilitarlo. El premio del contrato
actual se abona a la wallet del ganador. Cuando la liquidación automática no
está disponible, sigue disponible el cobro firmado por el jugador.

### Wallet actual y firma desde Solflare

El propietario eligió `2p5hSHE2dsU1mURatBWWWjUUAADTFA946qJ1kBXFpHAz` como
pagador y autoridad de actualización. Su clave permanece en Solflare u otra
wallet del navegador. La dirección anterior `BdDu…` no se utiliza para financiar
ni firmar este despliegue. La tesorería del 4% sigue siendo `52Ke…KiWyH`.

Desde `web`, `node scripts/deployment-wallet-server.mjs` sirve un firmador local
en `http://127.0.0.1:3219`. Solo escucha loopback, exige origen/Host/token local y
verifica binario, instrucciones, firmas, autoridad y máximo de 10 USD antes de
enviar. No pide la clave del pagador: el usuario conecta la wallet elegida y
firma un lote de operaciones pequeñas. El programa y el buffer se cofirman con
sus identidades locales; el control final queda en la wallet del usuario.

El constructor de operaciones se ha probado publicando un programa aleatorio en
un validador local con SOL ficticio y verificando bytes y autoridad. La página
local también carga sin errores en un navegador limpio y bloquea el despliegue
sin wallet o saldo suficiente. Un despliegue finalizado produce
`solana/deployment-receipt.json`. Ese recibo y el RPC deben verificarse antes de
anunciar mainnet. El mero hecho de conectar la wallet no publica el contrato.

El modo online ya firma y envía transacciones Solana reales mediante la wallet
conectada. La configuración de ejemplo usa devnet; para fondos reales, configura
la misma red y el mismo ID de programa en la web y en el árbitro:

```text
# Web (Vercel)
NEXT_PUBLIC_SOLANA_CLUSTER=mainnet-beta
NEXT_PUBLIC_SOLANA_RPC_URL=<RPC-mainnet-confiable>
NEXT_PUBLIC_SOLANA_ESCROW_PROGRAM_ID=<programa-desplegado-en-mainnet>

# Árbitro (solo servidor)
SOLANA_CLUSTER=mainnet-beta
SOLANA_RPC_URL=<RPC-mainnet-confiable>
SOLANA_ESCROW_PROGRAM_ID=<programa-desplegado-en-mainnet>
REFEREE_KEYPAIR_FILE=<ruta-segura-a-la-clave-del-arbitro>
```

No cambies estos valores a mainnet hasta desplegar y revisar el programa y
proteger la clave del árbitro. Las apuestas mainnet siguen desactivadas hasta
configurar además el servicio de elegibilidad indicado abajo. Sin esos valores,
la web y el servidor no pueden crear ni liquidar apuestas reales.

### Preparar el despliegue del escrow

El ID actual de `declare_id!` es
`8gbAH18mKiaQwghgDNXDXLKadL3ZiYBbF4ianpftQtn3`, generado localmente y todavía
sin desplegar en una red pública. El binario compilado y el IDL se guardan en
`solana/target/`, ignorado por Git. La clave del programa se conserva únicamente
en WSL, en `/home/rafa/cabezones-build/solana/target/deploy/cabezones_escrow-keypair.json`;
no es la wallet que pagará las comisiones ni la identidad de prueba local.
Prepara el despliegue en WSL2/Linux con Rust/Solana SBF y Anchor `1.2.2`; las
instrucciones de instalación se mantienen en la [guía oficial de Anchor](https://www.anchor-lang.com/docs/installation).

En una instalación nueva, desde `solana/`, crea una clave para fijar el ID del
programa. En este equipo conserva la ya generada: no la regeneres. La carpeta
`target/` está ignorada por Git, pero protege y respalda esta clave fuera del
repositorio. No la confundas con la wallet que paga el despliegue ni con la
clave operativa del árbitro:

```bash
cd solana
mkdir -p target/deploy
solana-keygen new --outfile target/deploy/cabezones_escrow-keypair.json
avm install 1.2.2
avm use 1.2.2
anchor keys sync
anchor build
solana-keygen pubkey target/deploy/cabezones_escrow-keypair.json
```

Revisa el ID impreso y el diff de `Anchor.toml` y `programs/cabezones-escrow/src/lib.rs`.
No despliegues si el build falla o el ID no coincide con la clave del programa.
Antes de usar dinero real, revisa el código y ejecuta las pruebas locales y una
partida completa en devnet. El workflow `.github/workflows/solana-escrow.yml`
contiene el build y las pruebas locales.

Para probar con el validador instalado, usa `anchor test --skip-build --validator
legacy` y una wallet de prueba local. Anchor 1.2.2 selecciona Surfpool por defecto;
el parámetro `legacy` utiliza `solana-test-validator`. El build ya comprobado tiene
**14.736 bytes** con el 4% incorporado. La consulta de solo lectura al RPC mainnet
el 14/11/2026 dio 75.737.720 lamports para ProgramData (14.781 bytes) y 833.120
para Program (36 bytes): **0,07657084 SOL** de reserva, más tasas de despliegue.
El presupuesto máximo autorizado es **10 USD**. `node scripts/deploy-compact.mjs`
comprueba binario, claves públicas, red, alquiler, cotización SOL/USD, tasas y
saldo sin mover dinero. Solo `--execute` despliega, y rechaza superar ese límite.
Utiliza un buffer persistente, comisión de prioridad cero y verifica después
el binario y la autoridad en mainnet. La reserva puede recuperarse cerrando el
programa cuando no queden depósitos; las tasas de red no se recuperan. Ampliar
el programa exige la reserva por el espacio adicional y tasas de actualización.

El despliegue requiere una wallet CLI separada con SOL suficiente para el
alquiler del programa y las comisiones. Calcula el coste a partir del `.so`
compilado; no hay una cantidad fija. Comprueba dos veces la URL mainnet y el ID
antes de ejecutar este comando: envía una transacción de despliegue y gasta SOL.

```bash
MAINNET_RPC_URL="<RPC-mainnet-confiable>"
DEPLOY_AUTHORITY_KEYPAIR="<ruta-segura-a-la-wallet-cli-de-despliegue>"
PROGRAM_ID="$(solana-keygen pubkey target/deploy/cabezones_escrow-keypair.json)"
solana balance --url "$MAINNET_RPC_URL" --keypair "$DEPLOY_AUTHORITY_KEYPAIR"
solana program deploy target/compact/cabezones_escrow_compact.so \
  --url "$MAINNET_RPC_URL" \
  --keypair "$DEPLOY_AUTHORITY_KEYPAIR" \
  --program-id target/deploy/cabezones_escrow-keypair.json
solana program show "$PROGRAM_ID" --url "$MAINNET_RPC_URL"
```

Guarda el ID confirmado. El ID de programa fija la dirección de las cuentas
escrow, así que debe ser el mismo en web y servidor. La wallet de despliegue
queda como autoridad de actualización; conserva su clave con seguridad y
considera transferir esa autoridad a una multisig antes de abrirlo al público.

### Activar la operación mainnet

En Vercel, configura los tres valores públicos `NEXT_PUBLIC_SOLANA_*` de arriba
como `mainnet-beta` y el ID desplegado. En el entorno del daemon de partidas,
configura `SOLANA_CLUSTER=mainnet-beta`, el mismo RPC e ID, una clave de árbitro
separada y `ELIGIBILITY_MODE=declaration`. Vercel puede guardar la clave del
árbitro como variable sensible `REFEREE_KEYPAIR` (JSON de 64 bytes); para Docker
independiente usa `REFEREE_KEYPAIR_FILE`. Nunca añadas ninguna de esas claves a
`NEXT_PUBLIC_*`, Git o el chat.

El árbitro del servidor decide qué resultado liquida el programa; el contrato
solo permite enviar el bote a uno de los jugadores o devolverlo. No es un
intercambio trustless. Revisa ese modelo y la normativa aplicable antes de
habilitar `MAINNET_WAGERS_ENABLED=true`. Comprueba `/api/online/health` y que
devuelva `wagers: true`, `cluster: "mainnet-beta"` y `eligibilityMode: "declaration"`
antes de anunciar apuestas mainnet.

El modo elegido por el operador permite todos los países y exige indicar país
y marcar una casilla de 18 años o más. Es una declaración, sin verificación de
documentos ni edad. El gateway la guarda en PostgreSQL, asociada al hash de la
sesión autenticada, wallet, origen y vencimiento original de una hora. Reconectar
no añade firmas ni prolonga la sesión. Revocarla o caducar bloquea nuevas
apuestas y depósitos; los cobros ganados y devoluciones siguen disponibles.
`MAINNET_WAGERS_ENABLED=true` habilita este modo si el programa está desplegado
y el árbitro configurado. El modo alternativo `ELIGIBILITY_MODE=external`
conserva el adaptador HTTPS autenticado `{address, origin, product}` →
`{eligible, address, expiresAt}`. La declaración no acredita cumplimiento legal.

Programa mainnet publicado el 19 de noviembre de 2026:
`8gbAH18mKiaQwghgDNXDXLKadL3ZiYBbF4ianpftQtn3`.
La autoridad permanece en `2p5hSHE2dsU1mURatBWWWjUUAADTFA946qJ1kBXFpHAz`;
la comisión del 4% va a `52Ke8gokk8pyBn2irSzTdC7tAtepD8onfw9QLg2KiWyH`.
El recibo verificable y hash del binario están en `solana/deployment-receipt.json`.

La autenticación usa un dominio exacto, nonce de un solo uso y firma off-chain;
los depósitos se construyen en la web para el programa permitido y se simulan
antes de pedir firma. No hay permisos generales sobre tokens ni transferencias
para iniciar sesión. La aplicación no oculta ni desactiva advertencias de wallets.

La web usa la extensión Phantom inyectada directamente; no necesita Phantom
Portal ni un dominio propio para conectar. Phantom puede mostrar temporalmente
un aviso de dominio nuevo; su documentación indica que suele desaparecer tras
unos días de revisión automática. Si persiste más de una semana, contacta a
Phantom. Si aparece “This dApp could be malicious” al firmar una transacción,
la web simula primero y ahora pide a Phantom solo la firma, después la envía al
RPC con preflight activado. Phantom aún puede advertir si no logra predecir el
resultado. Consulta los [avisos de dominio y transacción](https://docs.phantom.com/developer-powertools/domain-and-transaction-warnings)
y la [guía para resolver avisos de simulación](https://docs.phantom.com/recipes/transactions/resolve-transaction-simulation-warnings).
