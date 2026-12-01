// Handlers IPC de pagos y abonos (pago:*): registrar abono, listar abonos de un artículo y
// actualizar el valor total. Llaman a estadoApp.dbService, que llega a src/database.js.
// Lo registra ipc/index.js; el renderer los llama vía window.electronAPI (src/preload.js).
// Depende de estado.js y utilidades.js.
const { ipcMain } = require('electron');
const estadoApp = require('../estado');
const {
    medirOperacionDb,
    LIMITE_STRING_CAMPO,
    LIMITE_OBSERVACIONES,
    respuestaBloqueoRestoreEscritura,
    payloadErrorOperacion
} = require('../utilidades');

function registrar() {
    ipcMain.handle('pago:registrarAbono', async (_event, articuloId, monto, metodoPago, observaciones) => {
        const bloqueo = respuestaBloqueoRestoreEscritura();
        if (bloqueo) return bloqueo;
        if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
        if (typeof metodoPago === 'string' && metodoPago.length > LIMITE_STRING_CAMPO) {
            return { success: false, error: `Método de pago excede el límite de ${LIMITE_STRING_CAMPO} caracteres` };
        }
        if (typeof observaciones === 'string' && observaciones.length > LIMITE_OBSERVACIONES) {
            return { success: false, error: `Observaciones exceden el límite de ${LIMITE_OBSERVACIONES} caracteres` };
        }
        try {
            return await medirOperacionDb('pago:registrarAbono', () =>
                estadoApp.dbService.registrarAbono(articuloId, monto, metodoPago, observaciones)
            );
        } catch (error) {
            return payloadErrorOperacion(error);
        }
    });

    ipcMain.handle('pago:obtenerAbonos', async (_event, articuloId) => {
        const bloqueo = respuestaBloqueoRestoreEscritura();
        if (bloqueo) return bloqueo;
        if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
        try {
            return await medirOperacionDb('pago:obtenerAbonos', () => estadoApp.dbService.obtenerAbonosArticulo(articuloId));
        } catch (error) {
            return payloadErrorOperacion(error);
        }
    });

    ipcMain.handle('pago:actualizarValor', async (_event, articuloId, nuevoValor) => {
        const bloqueo = respuestaBloqueoRestoreEscritura();
        if (bloqueo) return bloqueo;
        if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
        try {
            return await medirOperacionDb('pago:actualizarValor', () =>
                estadoApp.dbService.actualizarValorTotal(articuloId, nuevoValor)
            );
        } catch (error) {
            return payloadErrorOperacion(error);
        }
    });
}

module.exports = { registrar };
