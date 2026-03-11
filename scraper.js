const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH = path.join(__dirname, 'data', 'historico.json');

const client = axios.create({ timeout: 30000, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36' } });

// GEM v4.0: Peso real de venta/crédito
function aplicarGEM(precio) {
    if (!precio || precio <= 0) return 0.10; // Valor bulk mínimo
    if (precio < 1.00) return 0.15;
    if (precio < 10.00) return precio * 0.65;
    return precio * 0.75;
}

async function obtenerEV(setCode, numEquivSobres) {
    try {
        // Query más robusta para sets especiales: Raras y Míticas no promocionales
        const url = `https://api.scryfall.com/cards/search?q=set:${setCode}+(rarity:r+OR+rarity:m)+-is:promo+-is:extra`;
        const res = await axios.get(url);
        const cards = res.data.data;

        const rares = cards.filter(c => c.rarity === 'rare').map(c => parseFloat(c.prices.eur || 0));
        const mythics = cards.filter(c => c.rarity === 'mythic').map(c => parseFloat(c.prices.eur || 0));

        const avgRare = rares.length > 0 ? rares.reduce((a, b) => a + aplicarGEM(b), 0) / rares.length : 0;
        const avgMythic = mythics.length > 0 ? mythics.reduce((a, b) => a + aplicarGEM(b), 0) / mythics.length : 0;

        // Probabilidad estándar: 1 raras/míticas por sobre (7/8 Rare, 1/8 Mythic)
        const evSlotRaro = (avgRare * 0.875) + (avgMythic * 0.125);
        
        // EV Total = EV del slot de valor x número de sobres equivalentes
        return parseFloat((evSlotRaro * numEquivSobres).toFixed(2));
    } catch (e) {
        console.error(`[!] Error EV ${setCode}: ${e.message}`);
        return 0;
    }
}

async function run() {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    let db = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
    const timestamp = new Date().toISOString();
    let nuevosDatos = false;

    for (const item of config) {
        try {
            const response = await client.get(item.url);
            const $ = cheerio.load(response.data);
            
            const precioRaw = $('.woocommerce-Price-amount').first().text() || $('meta[itemprop="price"]').attr('content');
            const precioCaja = parseFloat((precioRaw || "").replace(/[^\d,.]/g, '').replace(',', '.')) || 0;
            if (precioCaja <= 0) continue;

            // LÓGICA DE DIVISOR Y EQUIVALENCIA
            let divisor = item.sobres;
            let equivEV = item.sobres;

            if (item.nombre.toLowerCase().includes('draft night')) {
                divisor = 17; // 12 Play + 5 (Collector)
                equivEV = 17;
            }

            const precioSobre = parseFloat((precioCaja / divisor).toFixed(2));
            const evCaja = await obtenerEV(item.setCode, equivEV);
            
            let envio = item.tienda === 'manavortex' ? 5.95 : (item.tienda === 'games-island' ? 15.00 : 6.00);
            const total = parseFloat((precioCaja + envio).toFixed(2));

            db.push({ fecha: timestamp, sku: item.sku, nombre: item.nombre, precioSobre, precioCaja, ev: evCaja, envio, total, link: item.url });
            nuevosDatos = true;
        } catch (err) { console.error(`[X] Error ${item.sku}`); }
    }
    if (nuevosDatos) fs.writeFileSync(DB_PATH, JSON.stringify(db.slice(-200), null, 2));
}
run();