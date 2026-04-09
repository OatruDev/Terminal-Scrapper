const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH = path.join(__dirname, 'data', 'historico.json');

function updateSKU(sku, nombre) {
    let parts = sku.split('-');
    
    // 1. Detectar si es sobre suelto (identificado por el -1 final o nombre)
    let isPack = false;
    if (parts[parts.length - 1] === '1') {
        isPack = true;
        parts.pop(); // Elimina el -1 del array
    } else if (nombre.toLowerCase().includes('(sobre)')) {
        isPack = true;
    }
    
    // 2. Identificar la tienda y actualizar a 3 letras
    let storeIndex = parts.length - 1;
    if (parts[storeIndex] === 'ES' || parts[storeIndex] === 'BOX') {
        storeIndex--;
    }
    
    const storeMap = {
        'MB': 'MBa',
        'BM': 'BaM',
        'MV': 'MVo',
        'LC': 'LiC',
        'GI': 'GaI'
    };
    if (storeMap[parts[storeIndex]]) {
        parts[storeIndex] = storeMap[parts[storeIndex]];
    }
    
    // 3. Arreglar nomenclaturas de productos (BOOP para sobres, y prefijos P/D/S)
    let typeIndex = 1; 
    let nombreLower = nombre.toLowerCase();
    let isPlay = nombreLower.includes('play');
    let isDraft = nombreLower.includes('draft');
    let isSet = nombreLower.includes('set');
    
    if (isPack) {
        if (isDraft) parts[typeIndex] = 'DBOOP';
        else if (isSet) parts[typeIndex] = 'SBOOP';
        else if (isPlay) parts[typeIndex] = 'PBOOP';
        else parts[typeIndex] = parts[typeIndex].replace('BOOB', 'BOOP');
    } else {
        // Es caja. Estandarizamos BOOB a PBOOB, DBOOB o SBOOB según el nombre
        if (parts[typeIndex] === 'BOOB') {
            if (isPlay) parts[typeIndex] = 'PBOOB';
            else if (isDraft) parts[typeIndex] = 'DBOOB';
            else if (isSet) parts[typeIndex] = 'SBOOB';
        }
    }
    
    return parts.join('-');
}

// Proceso de Config
let config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
config.forEach(item => {
    item.sku = updateSKU(item.sku, item.nombre);
});
fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));

// Proceso de Histórico
let db = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
db.forEach(item => {
    item.sku = updateSKU(item.sku, item.nombre);
});
fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));

console.log("¡Migración de SKUs completada con éxito en local!");