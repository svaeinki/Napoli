// Utilidades comunes del proceso principal: medir operaciones de base de datos, registrar
// diagnóstico, bloquear operaciones durante una restauración, armar respuestas de error,
// timeouts, escritura atómica de JSON y validación básica de los datos que llegan por IPC.
// Lo usan los handlers IPC y los módulos de respaldos, restauración, exportaciones y configuración.
// Depende de estado.js y de src/backup-filename.js.
const fs = require('fs');
const estadoApp = require('./estado');
const { createUniqueTimestampGenerator } = require('../backup-filename');

const RESTORE_BUSY_MESSAGE = 'Restauración en curso. Intente nuevamente al terminar.';
const generarTimestampUnico = createUniqueTimestampGenerator();

function logDiag(type, payload = {}) {
    if (estadoApp.diagnostics && typeof estadoApp.diagnostics.log === 'function') {
        estadoApp.diagnostics.log(type, payload);
    }
}

async function medirOperacionDb(op, fn) {
    const startedAt = Date.now();
    let ok = false;
    try {
        const result = await fn();
        ok = true;
        return result;
    } finally {
        const durationMs = Date.now() - startedAt;
        logDiag('db:operation', {
            op,
            ok,
            durationMs,
            mode: estadoApp.dbService ? estadoApp.dbService.getMode() : 'unavailable'
        });
    }
}

function timestampIsoSeguro() {
    return generarTimestampUnico();
}

function escribirJsonAtomico(ruta, datos) {
    // Escribir a un temporal y renombrar: un corte a mitad de escritura no deja el archivo corrupto.
    const temporal = `${ruta}.${process.pid}.tmp`;
    fs.writeFileSync(temporal, JSON.stringify(datos, null, 2));
    try {
        fs.renameSync(temporal, ruta);
    } catch (error) {
        try {
            fs.unlinkSync(temporal);
        } catch (_) {
            // noop: conservar error original.
        }
        throw error;
    }
}

const LIMITE_STRING_CAMPO = 2000;
const LIMITE_OBSERVACIONES = 5000;

function sanitizarArticuloInput(articulo) {
    if (!articulo || typeof articulo !== 'object') {
        return { valid: false, error: 'Datos de artículo inválidos' };
    }

    const camposString = ['rut', 'nombreCliente', 'telefono', 'tipoArticulo', 'descripcion', 'numeroBodega', 'metodoPagoInicial'];
    for (const campo of camposString) {
        if (articulo[campo] !== null && articulo[campo] !== undefined && typeof articulo[campo] !== 'string') {
            return { valid: false, error: `Campo "${campo}" debe ser texto` };
        }
        if (typeof articulo[campo] === 'string' && articulo[campo].length > LIMITE_STRING_CAMPO) {
            return { valid: false, error: `Campo "${campo}" excede el límite de ${LIMITE_STRING_CAMPO} caracteres` };
        }
    }

    if (typeof articulo.observaciones === 'string' && articulo.observaciones.length > LIMITE_OBSERVACIONES) {
        return { valid: false, error: `Observaciones exceden el límite de ${LIMITE_OBSERVACIONES} caracteres` };
    }
    if (typeof articulo.observacionesAbonoInicial === 'string' && articulo.observacionesAbonoInicial.length > LIMITE_OBSERVACIONES) {
        return { valid: false, error: `Observaciones del abono inicial exceden el límite de ${LIMITE_OBSERVACIONES} caracteres` };
    }

    return { valid: true };
}

function operacionBloqueadaPorRestore() {
    return estadoApp.restauracionEnCurso;
}


function respuestaBloqueoRestoreEscritura() {
    if (!operacionBloqueadaPorRestore()) {
        return null;
    }
    return { success: false, error: RESTORE_BUSY_MESSAGE, code: 'RESTORE_BUSY' };
}

function payloadErrorOperacion(error) {
    const mensaje = error && error.message ? error.message : 'Error desconocido';
    const payload = { success: false, error: mensaje };
    if (error && error.code) {
        payload.code = error.code;
    }
    return payload;
}

function withTimeout(promise, timeoutMs, timeoutMessage) {
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
    });

    return Promise.race([promise, timeoutPromise]).finally(() => {
        clearTimeout(timeoutId);
    });
}

module.exports = {
    logDiag,
    medirOperacionDb,
    timestampIsoSeguro,
    escribirJsonAtomico,
    LIMITE_STRING_CAMPO,
    LIMITE_OBSERVACIONES,
    sanitizarArticuloInput,
    respuestaBloqueoRestoreEscritura,
    payloadErrorOperacion,
    withTimeout
};
