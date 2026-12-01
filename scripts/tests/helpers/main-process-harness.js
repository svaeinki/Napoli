// Carga main.js en un sandbox (vm) con electron, better-sqlite3, DBService y Dropbox simulados,
// junto con los módulos de src/proceso-principal/ que main.js va pidiendo, para probar handlers IPC
// y lógica del proceso principal sin levantar Electron.
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..', '..');
const MAIN_PATH = path.join(ROOT, 'main.js');
const PROCESO_PRINCIPAL_DIR = path.join(ROOT, 'src', 'proceso-principal');

class FakeDBService {
    constructor() {
        this.calls = [];
        this.mode = 'worker';
        this.crearBackupImpl = async (ruta) => {
            fs.writeFileSync(ruta, 'backup-completo');
            return { success: true, path: ruta };
        };
    }
    async init() { return { success: true, mode: this.mode, warning: null }; }
    getMode() { return this.mode; }
    getWarning() { return null; }
    async crearBackup(ruta) {
        this.calls.push(['crearBackup', ruta]);
        return this.crearBackupImpl(ruta);
    }
    async closeForRestore() { this.calls.push(['closeForRestore']); }
    async reopenAfterRestore() { this.calls.push(['reopenAfterRestore']); }
    async closeAll() { this.calls.push(['closeAll']); }
    async obtenerTodos() { return []; }
}

// better-sqlite3 falso: toda base "abre" con integridad ok y las tablas requeridas.
class FakeBetterSqlite {
    prepare(sql) {
        if (/integrity_check/i.test(sql)) {
            return { all: () => [{ integrity_check: 'ok' }], get: () => ({ integrity_check: 'ok' }) };
        }
        if (/sqlite_master/i.test(sql)) {
            return { all: () => [{ name: 'articulos' }, { name: 'abonos' }, { name: 'auditoria' }] };
        }
        return { get: () => ({ total: 0 }), all: () => [] };
    }
    close() {}
}

function cargarMainProcess({ dropboxFactory = null, configInicial = null, encryptionAvailable = true } = {}) {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'napoli-main-'));
    if (configInicial !== null) {
        fs.writeFileSync(
            path.join(userData, 'config.json'),
            typeof configInicial === 'string' ? configInicial : JSON.stringify(configInicial)
        );
    }

    const handlers = new Map();
    const dbService = new FakeDBService();
    const abiertos = [];
    let resolverListo;
    const listo = new Promise((resolve) => { resolverListo = resolve; });

    const electronMock = {
        app: {
            getPath: () => userData,
            whenReady: () => ({
                then: (fn) => {
                    Promise.resolve().then(fn).then(() => resolverListo());
                }
            }),
            on: () => {},
            quit: () => {}
        },
        BrowserWindow: class {
            constructor() {
                this.webContents = { setWindowOpenHandler() {}, on() {}, print() {} };
            }
            loadFile() {}
            on() {}
            isDestroyed() { return false; }
            static getAllWindows() { return []; }
        },
        ipcMain: { handle: (canal, fn) => handlers.set(canal, fn) },
        shell: {
            openPath: async () => '',
            openExternal: async (url) => { abiertos.push(url); }
        },
        safeStorage: {
            isEncryptionAvailable: () => encryptionAvailable,
            encryptString: (texto) => Buffer.from(`enc:${texto}`),
            decryptString: (buffer) => {
                const texto = buffer.toString();
                if (!texto.startsWith('enc:')) throw new Error('no cifrado');
                return texto.slice(4);
            }
        },
        dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
    };

    // Módulos de terceros simulados (se piden por nombre).
    const mocksPorNombre = {
        electron: electronMock,
        'better-sqlite3': FakeBetterSqlite
    };
    // Módulos propios simulados (se identifican por ruta absoluta, sin importar desde qué archivo
    // se pidan: './src/db-service' desde main.js o '../db-service' desde src/proceso-principal/).
    const mocksPorRuta = {
        [path.join(ROOT, 'src', 'db-service.js')]: function DBServiceMock() { return dbService; },
        [path.join(ROOT, 'src', 'dropbox.js')]: dropboxFactory || function DropboxMock() {
            this.estaConfigurado = () => true;
        },
        [path.join(ROOT, 'src', 'diagnostics.js')]: {
            DiagnosticsLogger: class {
                init() {}
                log() {}
                startEventLoopMonitor() {}
                stopEventLoopMonitor() {}
            }
        }
    };

    // Los módulos del proceso principal (src/proceso-principal/) se cargan dentro del mismo sandbox,
    // como lo haría Node (función envoltorio de CommonJS), para que también usen los mocks.
    const modulosCargados = new Map();

    const crearRequire = (directorio) => (nombre) => {
        if (Object.prototype.hasOwnProperty.call(mocksPorNombre, nombre)) return mocksPorNombre[nombre];
        if (!nombre.startsWith('.')) return require(nombre);

        const rutaAbsoluta = require.resolve(path.resolve(directorio, nombre));
        if (Object.prototype.hasOwnProperty.call(mocksPorRuta, rutaAbsoluta)) return mocksPorRuta[rutaAbsoluta];
        if (rutaAbsoluta.startsWith(PROCESO_PRINCIPAL_DIR + path.sep)) return cargarModulo(rutaAbsoluta);
        return require(rutaAbsoluta);
    };

    const cargarModulo = (rutaAbsoluta) => {
        if (modulosCargados.has(rutaAbsoluta)) return modulosCargados.get(rutaAbsoluta).exports;
        const modulo = { exports: {} };
        modulosCargados.set(rutaAbsoluta, modulo);
        const codigo = fs.readFileSync(rutaAbsoluta, 'utf8');
        const envoltorio = vm.runInContext(
            `(function (exports, require, module, __filename, __dirname) {${codigo}\n})`,
            sandbox,
            { filename: rutaAbsoluta }
        );
        const directorio = path.dirname(rutaAbsoluta);
        envoltorio.call(modulo.exports, modulo.exports, crearRequire(directorio), modulo, rutaAbsoluta, directorio);
        return modulo.exports;
    };

    const sandbox = {
        require: crearRequire(ROOT),
        __dirname: ROOT,
        __filename: MAIN_PATH,
        module: { exports: {} },
        process,
        Buffer,
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        // Los intervalos (backup cada 24 h, reintento de worker) no deben mantener vivo el test.
        setInterval: () => 0,
        clearInterval: () => {}
    };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(MAIN_PATH, 'utf8'), sandbox, { filename: MAIN_PATH });

    return {
        userData,
        dbPath: path.join(userData, 'napoli.db'),
        backupsPath: path.join(userData, 'backups'),
        configPath: path.join(userData, 'config.json'),
        dbService,
        abiertos,
        listo,
        invocar: (canal, ...args) => {
            const handler = handlers.get(canal);
            if (!handler) throw new Error(`Handler IPC no registrado: ${canal}`);
            return handler({}, ...args);
        },
        tieneHandler: (canal) => handlers.has(canal),
        // Acceso a funciones internas del proceso principal: primero las globales de main.js y,
        // si no están ahí, las exportadas por los módulos de src/proceso-principal/.
        sandbox: new Proxy(sandbox, {
            get(objetivo, nombre) {
                if (nombre in objetivo) return objetivo[nombre];
                for (const modulo of modulosCargados.values()) {
                    if (modulo.exports && nombre in modulo.exports) return modulo.exports[nombre];
                }
                return undefined;
            }
        }),
        limpiar: () => fs.rmSync(userData, { recursive: true, force: true })
    };
}

module.exports = { cargarMainProcess, FakeDBService };
