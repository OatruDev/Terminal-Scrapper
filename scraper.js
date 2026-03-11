const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH = path.join(__dirname, 'data', 'historico.json');

const client = axios.create({ timeout: 30000, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36' } });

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

        const rares = cards.filter(c => c.rarity === 'rare').map(c => parseFloat(c.prices.usd || 0));
        const mythics = cards.filter(c => c.rarity === 'mythic').map(c => parseFloat(c.prices.usd || 0));

        const avgRare = rares.length > 0 ? rares.reduce((a, b) => a + aplicarGEM(b), 0) / rares.length : 0;
        const avgMythic = mythics.length > 0 ? mythics.reduce((a, b) => a + aplicarGEM(b), 0) / mythics.length : 0;

        const evSlotRaroUsd = (avgRare * 0.875) + (avgMythic * 0.125);
        const evCajaUsd = evSlotRaroUsd * numEquivSobres;
        
        return parseFloat((evCajaUsd * 0.80).toFixed(2));
    } catch (e) {
        return 0;
    }
}

async function run() {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    let db = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
    const timestamp = new Date().toISOString();
    let nuevosDatos = false;

    const ultimosPrecios = {};
    db.forEach(item => { ultimosPrecios[item.sku] = item.precioCaja; });

    for (const item of config) {
        try {
            const response = await client.get(item.url);
            const $ = cheerio.load(response.data);
            
            // Lógica unificada para extraer precios (ManaVortex y MagicBarcelona usan las mismas clases de WooCommerce)
            let precioCaja = 0;
            if (item.tienda === 'games-island') {
                precioCaja = parseFloat($('meta[itemprop="price"]').attr('content')) || 0;
            } else if (item.tienda === 'lichcards') {
                const precioRaw = $('.price-item--sale').first().text() || $('.price-item--regular').first().text();
                precioCaja = parseFloat(precioRaw.replace(/[^\d,.]/g, '').replace(',', '.')) || 0;
            } else if (item.tienda === 'manavortex' || item.tienda === 'magicbarcelona') {
                const precioRaw = $('.woocommerce-Price-amount').first().text() || $('meta[itemprop="price"]').attr('content');
                precioCaja = parseFloat((precioRaw || "").replace(/[^\d,.]/g, '').replace(',', '.')) || 0;
            }

            if (precioCaja <= 0) continue;

            const precioSobre = parseFloat((precioCaja / item.sobres).toFixed(2));
            const evCaja = await obtenerEV_DawnglareEU(item.setCode, item.sobres);
            
            const precioAnterior = ultimosPrecios[item.sku] || precioCaja;
            const variacion = parseFloat((precioCaja - precioAnterior).toFixed(2));

            // Lógica de envíos actualizada con la nueva tienda
            let envio = 6.00;
            if (item.tienda === 'games-island') envio = 15.00;
            if (item.tienda === 'manavortex' || item.tienda === 'magicbarcelona') envio = 5.95;
            if (item.tienda === 'lichcards' && precioCaja >= 50) envio = 0;

            const total = parseFloat((precioCaja + envio).toFixed(2));

            db.push({ 
                fecha: timestamp, 
                sku: item.sku, 
                nombre: item.nombre, 
                precioSobre, 
                precioCaja, 
                variacion, 
                ev: evCaja, 
                envio, 
                total, 
                link: item.url 
            });
            nuevosDatos = true;
        } catch (err) { console.error(`[X] Error ${item.sku}`); }
    }
    // Aumentamos el límite de guardado a 500 para acomodar más productos por tirada
    if (nuevosDatos) fs.writeFileSync(DB_PATH, JSON.stringify(db.slice(-500), null, 2));
}
run();