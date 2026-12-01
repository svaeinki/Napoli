// Registra todos los handlers IPC del proceso principal (los canales que el renderer llama a
// través de window.electronAPI, definido en src/preload.js), en este orden: diagnóstico,
// artículos (db:*), pagos (pago:*), respaldos (backup:*), Dropbox (dropbox:*),
// configuración (config:*) e impresión.
// Lo llama main.js una vez al iniciar. Depende de los demás archivos de esta carpeta.
const diagnostico = require('./diagnostico');
const articulos = require('./articulos');
const pagos = require('./pagos');
const respaldos = require('./respaldos');
const dropbox = require('./dropbox');
const configuracion = require('./configuracion');
const impresion = require('./impresion');

function registrarHandlersIpc() {
    diagnostico.registrar();
    articulos.registrar();
    pagos.registrar();
    respaldos.registrar();
    dropbox.registrar();
    configuracion.registrar();
    impresion.registrar();
}

module.exports = { registrarHandlersIpc };
