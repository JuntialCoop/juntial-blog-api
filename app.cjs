// Entrada compatible con el arranque de Hostinger (LiteSpeed/Passenger carga con require)
import('./src/index.js').catch((e) => { console.error('Fallo al arrancar:', e); process.exit(1); });
