const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH = path.join(__dirname, 'data', 'historico.json');

const client = axios.create({ timeout: 30000, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36' } });

// GEM v4.0 adaptado para USD
function aplicarGEM(precioUsd) {
    if (!precioUsd || precioUsd <= 0) return 0.10;
    if (precioUsd < 1.00) return 0.15;
    if (precioUsd < 10.00) return precioUsd * 0.65;
    return precioUsd * 0.75;
}

async function obtenerEV_DawnglareEU(setCode, numEquivSobres) {
    try {
        const url = `https://api.scryfall.com/cards/search?q=set:${setCode}+(rarity:r+OR+rarity:m)+-is:promo+-is:extra`;
        const res = await axios.get(url);
        const cards = res.data.data;

        // Extraemos USD (TCGPlayer - Alta Liquidez) en lugar de EUR
        const rares = cards.filter(c => c.rarity === 'rare').map(c => parseFloat(c.prices.usd || 0));
        const mythics = cards.filter(c => c.rarity === 'mythic').map(c => parseFloat(c.prices.usd || 0));

        const avgRare = rares.length > 0 ? rares.reduce((a, b) => a + aplicarGEM(b), 0) / rares.length : 0;
        const avgMythic = mythics.length > 0 ? mythics.reduce((a, b) => a + aplicarGEM(b), 0) / mythics.length : 0;

        const evSlotRaroUsd = (avgRare * 0.875) + (avgMythic * 0.125);
        const evCajaUsd = evSlotRaroUsd * numEquivSobres;
        
        // CONVERSIÓN DAWNALARE -> EUROPA (x0.80)
        return parseFloat((evCajaUsd * 0.80).toFixed(2));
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

    // Obtener los precios de la última tanda para calcular la variación
    const ultimosPrecios = {};
    db.forEach(item => { ultimosPrecios[item.sku] = item.precioCaja; });

    for (const item of config) {
        try {
            const response = await client.get(item.url);
            const $ = cheerio.load(response.data);
            
            const precioRaw = $('.woocommerce-Price-amount').first().text() || $('meta[itemprop="price"]').attr('content');
            const precioCaja = parseFloat((precioRaw || "").replace(/[^\d,.]/g, '').replace(',', '.')) || 0;
            if (precioCaja <= 0) continue;

            let divisor = item.sobres;
            let equivEV = item.sobres;

            if (item.nombre.toLowerCase().includes('draft night')) {
                divisor = 17;
                equivEV = 17;
            }

            const precioSobre = parseFloat((precioCaja / divisor).toFixed(2));
            const evCaja = await obtenerEV_DawnglareEU(item.setCode, equivEV);
            
            // Cálculo de Variación
            const precioAnterior = ultimosPrecios[item.sku] || precioCaja;
            const variacion = parseFloat((precioCaja - precioAnterior).toFixed(2));

            let envio = item.tienda === 'manavortex' ? 5.95 : (item.tienda === 'games-island' ? 15.00 : 6.00);
            const total = parseFloat((precioCaja + envio).toFixed(2));

            db.push({ 
                fecha: timestamp, 
                sku: item.sku, 
                nombre: item.nombre, 
                precioSobre, 
                precioCaja, 
                variacion, // Nuevo campo
                ev: evCaja, 
                envio, 
                total, 
                link: item.url 
            });
            nuevosDatos = true;
        } catch (err) { console.error(`[X] Error ${item.sku}`); }
    }
    if (nuevosDatos) fs.writeFileSync(DB_PATH, JSON.stringify(db.slice(-200), null, 2));
}
run();