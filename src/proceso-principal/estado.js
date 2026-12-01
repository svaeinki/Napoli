// Estado compartido del proceso principal: los objetos que varios módulos necesitan leer o
// reemplazar mientras la app corre (ventana, servicio de base de datos, sesión de Dropbox,
// registro de diagnóstico y la marca de "restauración en curso").
// Se importa como `estadoApp` y se lee siempre como propiedad (estadoApp.dbService) para ver
// el valor actual. Lo usan casi todos los módulos de src/proceso-principal/. No depende de nada.
module.exports = {
    mainWindow: undefined,
    dbService: undefined,
    dropboxManager: undefined,
    diagnostics: undefined,
    restauracionEnCurso: false
};
