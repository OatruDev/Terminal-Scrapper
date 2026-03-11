const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH = path.join(__dirname, 'data', 'historico.json');
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const CHAT_ID = process.env.CHAT_ID;

const client = axios.create({ timeout: 30000, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36' } });

// FÓRMULA GEM v4.0: Protege el EV de cartas burbuja o bulk inútil
function calcularGEMv4(precios) {
    let evTotal = 0;
    precios.forEach(p => {
        if (p < 1.00) evTotal += 0.15; // Bulk
        else if (p < 10.00) evTotal += (p * 0.65); // Mid-tier
        else evTotal += (p * 0.75); // Chase cards
    });
    return evTotal;
}

async function obtenerEV(setCode, numSobres) {
    try {
        const res = await axios.get(`https://api.scryfall.com/cards/search?q=set:${setCode}+is:booster`);
        const precios = res.data.data.map(c => parseFloat(c.prices.eur || 0)).filter(p => p > 0);
        if (precios.length === 0) return 0;
        const evPorSobre = calcularGEMv4(precios) / (precios.length / 15); // Normalizado a 15 cartas
        return parseFloat((evPorSobre * numSobres).toFixed(2));
    } catch (e) { return 0; }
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
            
            // Extracción de precio
            const precioRaw = $('.woocommerce-Price-amount').first().text() || $('meta[itemprop="price"]').attr('content');
            const precioCaja = parseFloat((precioRaw || "").replace(/[^\d,.]/g, '').replace(',', '.')) || 0;
            if (precioCaja <= 0) continue;

            // LÓGICA DE DIVISOR: Draft Night (12+5) vs Normal
            let divisor = item.sobres;
            if (item.nombre.toLowerCase().includes('draft night')) {
                divisor = 17; // 12 Play + 1 Collector (que vale por 5)
            }

            const precioSobre = parseFloat((precioCaja / divisor).toFixed(2));
            const evCaja = await obtenerEV(item.setCode, item.sobres);
            
            let envio = item.tienda === 'manavortex' ? 5.95 : (item.tienda === 'games-island' ? 15.00 : 6.00);
            const total = parseFloat((precioCaja + envio).toFixed(2));

            db.push({ fecha: timestamp, sku: item.sku, nombre: item.nombre, precioSobre, precioCaja, ev: evCaja, envio, total, link: item.url });
            nuevosDatos = true;
        } catch (err) { console.error(`Error en ${item.sku}`); }
    }
    if (nuevosDatos) fs.writeFileSync(DB_PATH, JSON.stringify(db.slice(-200), null, 2));
}
run();