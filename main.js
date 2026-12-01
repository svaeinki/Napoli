// Punto de entrada de Napoli (proceso principal de Electron; package.json lo declara en "main").
// Solo arranca la app: registra el ciclo de vida (ventana, base de datos, Dropbox, respaldos) y
// los handlers IPC que usa la interfaz. El código está en src/proceso-principal/.
const { DB_PATH, BACKUPS_PATH } = require('./src/proceso-principal/rutas');
const { registrarCicloDeVida } = require('./src/proceso-principal/ciclo-vida');
const { registrarHandlersIpc } = require('./src/proceso-principal/ipc');

registrarCicloDeVida();
registrarHandlersIpc();

console.log('✅ Napoli - Reparadora de Calzado iniciada');
console.log('📂 Base de datos:', DB_PATH);
console.log('💾 Backups:', BACKUPS_PATH);
