// Puente seguro entre la interfaz y el proceso principal (preload de Electron).
// Expone window.electronAPI con una función por cada canal IPC (db:*, pago:*, backup:*, dropbox:*,
// config:*, imprimir, diag:*, app:*); la interfaz no tiene acceso directo a Node ni a la base.
// Lo carga la ventana creada en src/proceso-principal/ventana.js. Depende de electron (contextBridge, ipcRenderer).

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    // Base de datos
    insertarArticulo: (articulo) => ipcRenderer.invoke('db:insertar', articulo),
    obtenerTodos: () => ipcRenderer.invoke('db:obtenerTodos'),
    obtenerPorId: (id) => ipcRenderer.invoke('db:obtenerPorId', id),
    actualizarEstado: (id, estado) => ipcRenderer.invoke('db:actualizarEstado', id, estado),
    eliminar: (id) => ipcRenderer.invoke('db:eliminar', id),
    buscar: (termino) => ipcRenderer.invoke('db:buscar', termino),
    obtenerEstadisticas: () => ipcRenderer.invoke('db:obtenerEstadisticas'),
    migrarDesdeLocalStorage: (datos) => ipcRenderer.invoke('db:migrarDesdeLocalStorage', datos),

    // Pagos y abonos
    pagoRegistrarAbono: (articuloId, monto, metodoPago, observaciones) =>
        ipcRenderer.invoke('pago:registrarAbono', articuloId, monto, metodoPago, observaciones),
    pagoObtenerAbonos: (articuloId) => ipcRenderer.invoke('pago:obtenerAbonos', articuloId),
    pagoActualizarValor: (articuloId, nuevoValor) =>
        ipcRenderer.invoke('pago:actualizarValor', articuloId, nuevoValor),

    // Backups
    crearBackup: () => ipcRenderer.invoke('backup:crear'),
    exportarJSON: () => ipcRenderer.invoke('backup:exportarJSON'),
    exportarExcel: () => ipcRenderer.invoke('backup:exportarExcel'),
    abrirCarpetaBackups: () => ipcRenderer.invoke('backup:abrirCarpeta'),
    backupSeleccionarArchivoDB: () => ipcRenderer.invoke('backup:seleccionarArchivoDB'),
    backupValidarDB: (rutaArchivo) => ipcRenderer.invoke('backup:validarDB', rutaArchivo),
    backupRestaurarDB: (rutaBackup) => ipcRenderer.invoke('backup:restaurarDB', rutaBackup),
    backupObtenerEstado: () => ipcRenderer.invoke('backup:estado'),

    // Dropbox
    dropboxIniciarAutorizacion: (appKey) => ipcRenderer.invoke('dropbox:iniciarAutorizacion', appKey),
    dropboxCompletarAutorizacion: (codigo) => ipcRenderer.invoke('dropbox:completarAutorizacion', codigo),
    dropboxVerificar: () => ipcRenderer.invoke('dropbox:verificar'),
    dropboxEstaConfigurado: () => ipcRenderer.invoke('dropbox:estaConfigurado'),
    dropboxDesconectar: () => ipcRenderer.invoke('dropbox:desconectar'),
    dropboxListarBackups: () => ipcRenderer.invoke('dropbox:listarBackups'),
    dropboxSubirBackupAhora: () => ipcRenderer.invoke('dropbox:subirBackupAhora'),

    // Impresión
    imprimir: (opciones) => ipcRenderer.invoke('imprimir', opciones),

    // Configuración
    obtenerConfiguracion: () => ipcRenderer.invoke('config:obtener'),
    guardarConfiguracion: (config) => ipcRenderer.invoke('config:guardar', config),

    // Diagnóstico y runtime
    diagEvent: (payload) => ipcRenderer.invoke('diag:event', payload),
    obtenerRuntimeInfo: () => ipcRenderer.invoke('app:runtimeInfo')
});
