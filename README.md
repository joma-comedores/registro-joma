# registro-joma (app de registro sin conexión)

App web instalable (PWA) para un aparato fijo del comedor (tablet o celular). Sigue marcando entrada y salida sin internet, con la hora del aparato, y manda las marcas al panel cuando vuelve la conexión.

## Cómo funciona
1. **Con internet** pide al servidor (Apps Script, `doPost`) la lista de personas con su horario de hoy y lo que ya hicieron, y la guarda en el aparato.
2. **Sin internet** marca contra esa lista (número escrito o gafete en el lector, `JOMA0042` o `JOMAX0042` para turno extra) y guarda cada marca en el aparato con su hora y un ID.
3. **Al volver el internet** manda las marcas de 40 en 40. El servidor las revisa con las mismas reglas del registro normal; lo que no acepta sale en «No se aceptaron» con el motivo. Reenviar una marca no la duplica (el ID).
4. En el panel salen con la etiqueta **Sin conexión** y todas quedan en la hoja `MARCAS_SIN_CONEXION`.

## Turno extra (sin botón en la pantalla)
- Código **JOMAX + número** (reverso del gafete digital): la entrada se registra como turno extra.
- **Día de descanso**: el servidor lo detecta solo y lo toma como turno extra.
- **Llega antes de su hora**: sale la pregunta «¿Vienes a cubrir un turno extra?». «Sí» registra la entrada como turno extra; «No» cancela.
En el panel el turno extra queda marcado «Extra» y por revisar (no cuenta retardo) hasta que un administrador lo confirma en «Turnos extra».

## Poner un aparato
1. Panel ▸ Personal ▸ **Registro sin conexión** ▸ nombre del aparato (y su lugar) ▸ **Agregar aparato**. Da un enlace que se ve UNA sola vez.
2. Abrir ese enlace en la tablet **con internet**. Baja sola la lista del personal (de EMPLEADOS) y pide **crear el PIN del encargado** (4 a 6 números, dos veces; no se puede saltar).
3. «Agregar a la pantalla de inicio / Instalar app». Listo: puede apagarse el wifi.

## Ajustes con PIN (engrane arriba a la derecha)
- Con el PIN: ver la lista del personal con sus números (buscar por número o nombre, y qué hizo hoy cada quien), **Actualizar la lista**, **Cambiar PIN** y **Cambiar clave del aparato**. Se cierra solo a los 3 minutos sin tocarlo.
- Abrir un enlace con otra clave también pide el PIN. 5 PIN equivocados = 5 minutos de espera.
- Mientras los ajustes están abiertos, el lector de gafetes no marca.
- En el aparato solo se guarda la huella del PIN (SHA-256 con sal), no el PIN.
- **PIN olvidado:** en el panel quitar el aparato y agregar otro; al abrir su enlace nuevo en la tablet, como la clave vieja ya no vale, se acepta sin PIN y pide crear uno nuevo.

## Archivos
`index.html`, `app.js`, `sw.js` (guarda la app para abrir sin internet), `manifest.webmanifest`, iconos y `logo.jpg`. `probar-local.js` es el servidor falso para probar en la computadora y **no se sube**.

## Cambiar la app
Editar, subir `VERSION` en `sw.js` y el `?v=` de `app.js` en `index.html`, commit y `git push` (igual que gafete-app). Dirección esperada: `https://joma-comedores.github.io/registro-joma/` (`URL_APP_REGISTRO_SC_` en `SinConexion.js`; la propiedad `SIN_CONEXION_APP_URL` la reemplaza).

## Probar en la computadora
```
node registro-offline/probar-local.js
```
Abrir `http://localhost:8812/#k=clavedepruebaabcdefghij0123`. Cortar el «internet»: `http://localhost:8812/falso/modo?m=caido`; volver: `?m=ok`; ver lo que llegó: `/falso/estado`.
