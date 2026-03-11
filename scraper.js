const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH = path.join(__dirname, 'data', 'historico.json');

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function aplicarGEM(precioUsd) {
    if (!precioUsd || precioUsd <= 0) return 0.10;
    if (precioUsd < 1.00) return 0.15;
    if (precioUsd < 10.00) return precioUsd * 0.65;
    return precioUsd * 0.75;
}

async function obtenerEV_DawnglareEU(setCode, numEquivSobres) {
    try {
        const url = `https://api.scryfall.com/cards/search?q=set:${setCode}+(rarity:r+OR+rarity:m)+-is:promo+-is:extra`;
        const res = await fetch(url);
        if (!res.ok) return 0;
        
        const data = await res.json();
        const cards = data.data || [];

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
            const waitTime = Math.floor(Math.random() * 2000) + 1500;
            await delay(waitTime);

            let precioCaja = 0;
            let usadoBackdoorAPI = false;
            const humanAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

            // 1. TÁCTICA BACKDOOR: WooCommerce REST API (Magic Barcelona)
            if (item.tienda === 'magicbarcelona') {
                try {
                    const slugMatch = item.url.match(/\/product\/([^\/]+)/);
                    if (slugMatch) {
                        const slug = slugMatch[1].replace(/\/$/, "");
                        const apiUrl = `https://www.magicbarcelona.net/wp-json/wc/store/products?slug=${slug}`;
                        
                        const apiRes = await fetch(apiUrl, { 
                            headers: { 'User-Agent': humanAgent, 'Accept': 'application/json' } 
                        });

                        if (apiRes.ok) {
                            const data = await apiRes.json();
                            if (data && data.length > 0 && data[0].prices) {
                                const rawApiPrice = data[0].prices.price;
                                const minorUnit = data[0].prices.currency_minor_unit || 2;
                                precioCaja = parseInt(rawApiPrice) / Math.pow(10, minorUnit);
                                usadoBackdoorAPI = true;
                            }
                        }
                    }
                } catch (e) { console.log(`[!] Backdoor falló en ${item.sku}. Pasando a Plan B (HTML).`); }
            }

            // 2. TÁCTICA FRONTDOOR: HTML Parser (Resto de tiendas o si falló la API)
            if (!usadoBackdoorAPI) {
                const botAgent = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
                const ua = (item.tienda === 'games-island' || item.tienda === 'itaca') ? botAgent : humanAgent;

                const response = await fetch(item.url, {
                    headers: { 'User-Agent': ua, 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9', 'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8' }
                });

                if (!response.ok) {
                    console.log(`[!] Bloqueo HTTP ${response.status} en ${item.tienda} (${item.sku}).`);
                    continue;
                }

                const html = await response.text();
                const $ = cheerio.load(html);
                let rawPrice = "";

                if (item.tienda === 'games-island') {
                    rawPrice = $('meta[property="product:price:amount"]').attr('content') || 
                               $('meta[itemprop="price"]').attr('content');
                } else if (item.tienda === 'lichcards') {
                    // Fix del -0.99€: Vamos directo al dato estructurado de Shopify en lugar del DOM visual
                    rawPrice = $('meta[property="og:price:amount"]').attr('content') || 
                               $('meta[property="product:price:amount"]').attr('content');
                } else if (item.tienda === 'manavortex' || item.tienda === 'magicbarcelona') {
                    rawPrice = $('.woocommerce-Price-amount bdi').first().text();
                } else if (item.tienda === 'itaca') {
                    rawPrice = $('.price').first().text() || $('.current-price').first().text();
                }

                // Fallback general solo si todo falla
                if (!rawPrice || rawPrice.trim() === '') {
                    const match = $('body').text().match(/(\d+[\.,]\d{2})\s*€|€\s*(\d+[\.,]\d{2})/);
                    if (match) rawPrice = match[1] || match[2];
                }

                precioCaja = parseFloat((rawPrice || "").replace(/[^\d,.]/g, '').replace(',', '.')) || 0;
            }

            if (precioCaja <= 0) {
                console.log(`[!] Precio no detectado en ${item.sku}.`);
                continue;
            }

            const precioSobre = parseFloat((precioCaja / item.sobres).toFixed(2));
            const evCaja = await obtenerEV_DawnglareEU(item.setCode, item.sobres);
            
            const precioAnterior = ultimosPrecios[item.sku] || precioCaja;
            const variacion = parseFloat((precioCaja - precioAnterior).toFixed(2));

            // Ajuste de envíos
            let envio = 6.00;
            if (item.tienda === 'games-island') envio = 15.00;
            if (item.tienda === 'manavortex' || item.tienda === 'magicbarcelona') envio = 5.95;
            if (item.tienda === 'itaca') envio = 4.25;
            if (item.tienda === 'lichcards' && precioCaja >= 50) envio = 0;

            const total = parseFloat((precioCaja + envio).toFixed(2));

            db.push({ fecha: timestamp, sku: item.sku, nombre: item.nombre, precioCaja, precioSobre, variacion, ev: evCaja, envio, total, link: item.url });
            nuevosDatos = true;
        } catch (err) { console.error(`[X] Error en ${item.sku}: ${err.message}`); }
    }
    if (nuevosDatos) fs.writeFileSync(DB_PATH, JSON.stringify(db.slice(-500), null, 2));
}
run();