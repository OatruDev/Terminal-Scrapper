/**
 * MTG Box Scraper v3.2 (Monolítico - Architect Edition)
 * ====================================================
 * - Strategy pattern con Extracción de JSON-LD.
 * - Discovery paramétrico usando Serper.dev.
 * - [FIX] Scryfall API User-Agent inyectado para evitar baneos (EV a 0€).
 * - [FEAT] Inyección de descubrimientos directamente a la BBDD.
 */

'use strict';

const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

const nodeFetch = globalThis.fetch ?? require('node-fetch');

const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH     = path.join(__dirname, 'data', 'historico.json');

// He subido esto a 4.50 temporalmente para que el Discovery atrape algo y lo veas funcionar.
const MAX_PRECIO_SOBRE = 4.50; 
let USD_TO_EUR = 0.92;

// ============================================================================
// 1. EXTRACCIÓN SEMÁNTICA (JSON-LD)
// ============================================================================
function getPriceFromJsonLd($) {
    let extractedPrice = null;
    $('script[type="application/ld+json"]').each((_, el) => {
        try {
            const data = JSON.parse($(el).html());
            const findPrice = (obj) => {
                if (!obj) return null;
                if (obj.price) return obj.price;
                if (obj.offers) {
                    if (Array.isArray(obj.offers)) return obj.offers[0].price;
                    if (obj.offers.price) return obj.offers.price;
                }
                return null;
            };
            const found = findPrice(data) || (Array.isArray(data) ? findPrice(data[0]) : null);
            if (found) extractedPrice = found;
        } catch(e) {}
    });
    return extractedPrice;
}

// ============================================================================
// 2. DICCIONARIO DE ESTRATEGIAS
// ============================================================================
const ESTRATEGIAS = {
    'games-island': {
        tipo: 'hostil',
        costoEnvio: () => 15.00,
        extraerPrecio: ($) => getPriceFromJsonLd($) || $('meta[property="product:price:amount"]').attr('content') || $('.product-detail-price').first().text(),
        ajusteExtra: (precio) => parseFloat((precio / 1.19 * 1.21).toFixed(2))
    },
    'lichcards': {
        tipo: 'amigable',
        costoEnvio: (precio) => precio >= 50 ? 0 : 6.00,
        extraerPrecio: ($) => getPriceFromJsonLd($) || $('.price-item--sale').first().text() || $('.price-item--regular').first().text()
    },
    'manavortex': {
        tipo: 'amigable',
        costoEnvio: () => 5.95,
        extraerPrecio: ($) => getPriceFromJsonLd($) || $('.summary.entry-summary .price').first().text()
    },
    'magicbarcelona': {
        tipo: 'amigable',
        costoEnvio: () => 5.95,
        extraerPrecio: ($) => getPriceFromJsonLd($) || $('.summary.entry-summary .price').first().text()
    },
    'bazaarofmagic': {
        tipo: 'amigable',
        costoEnvio: () => 9.95,
        extraerPrecio: ($) => getPriceFromJsonLd($) || $('meta[itemprop="price"]').attr('content') || $('.price').first().text()
    },
    'industria61': {
        tipo: 'amigable',
        costoEnvio: (precio) => precio >= 60 ? 0 : 4.95,
        extraerPrecio: ($) => getPriceFromJsonLd($) || $('p.price ins .woocommerce-Price-amount bdi').first().text() || $('p.price .woocommerce-Price-amount bdi').first().text()
    }
};

// ============================================================================
// 3. UTILIDADES DE RED Y SISTEMA
// ============================================================================
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function limpiarPrecio(rawPrice) {
    const s = (rawPrice || '').toString();
    const matches = s.match(/\d+[\.,]\d{2}/g);
    if (matches && matches.length > 0) return parseFloat(matches[0].replace(',', '.'));
    return parseFloat(s.replace(/[^\d,.]/g, '').replace(',', '.')) || 0;
}

function getStealthHeaders(tipo) {
    if (tipo === 'hostil') {
        return {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
            'upgrade-insecure-requests': '1'
        };
    }
    return { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Accept': 'text/html' };
}

async function fetchConReintentos(url, opciones, sku, maxReintentos = 2) {
    for (let intento = 0; intento <= maxReintentos; intento++) {
        try {
            const res = await nodeFetch(url, opciones);
            if (res.ok) return await res.text();
            if (res.status === 404) return null;
        } catch (err) {}
        if (intento < maxReintentos) await delay(2000 * (intento + 1));
    }
    return null;
}

// ============================================================================
// 4. MOTOR FINANCIERO (SCRYFALL EV)
// ============================================================================
async function actualizarTipoCambio() {
    try {
        const res = await nodeFetch('https://open.er-api.com/v6/latest/USD', { timeout: 5000 });
        if (res.ok) {
            const data = await res.json();
            if (data?.rates?.EUR > 0) USD_TO_EUR = data.rates.EUR;
        }
    } catch (e) { }
}

function aplicarGEM(precioUsd) {
    if (!precioUsd || precioUsd <= 0) return 0.10;
    if (precioUsd < 1.00) return 0.15;
    if (precioUsd < 10.00) return precioUsd * 0.65;
    return precioUsd * 0.75;
}

async function preCalcularEVs(config) {
    const evCacheBase = {};
    const setsUnicos = [...new Set(config.map(item => item.setCode))];

    console.log(`\n[⚙️] Calculando EV en Scryfall para ${setsUnicos.length} sets...`);

    for (const setCode of setsUnicos) {
        let cards = [];
        let url = `https://api.scryfall.com/cards/search?q=set:${setCode}+(rarity:r+OR+rarity:m)+-is:promo+-is:extra`;
        try {
            while (url) {
                // FIX: Inyectamos un User-Agent real para que Scryfall no bloquee a GitHub Actions
                const res = await nodeFetch(url, {
                    headers: { 'User-Agent': 'MTGMarketTerminal/3.2', 'Accept': 'application/json' }
                });
                
                if (!res.ok) {
                    if (res.status !== 404) console.log(`[!] Scryfall HTTP ${res.status} al buscar el set ${setCode}`);
                    break;
                }
                const data = await res.json();
                if (data.data) cards.push(...data.data);
                url = data.has_more ? data.next_page : null;
                if (url) await delay(200);
            }
            
            if (cards.length > 0) {
                const rares = cards.filter(c => c.rarity === 'rare').map(c => parseFloat(c.prices.usd || 0));
                const mythics = cards.filter(c => c.rarity === 'mythic').map(c => parseFloat(c.prices.usd || 0));
                const avgRare = rares.length > 0 ? rares.reduce((a, b) => a + aplicarGEM(b), 0) / rares.length : 0;
                const avgMythic = mythics.length > 0 ? mythics.reduce((a, b) => a + aplicarGEM(b), 0) / mythics.length : 0;
                evCacheBase[setCode] = parseFloat((((avgRare * 0.875) + (avgMythic * 0.125)) * USD_TO_EUR).toFixed(3));
            } else { evCacheBase[setCode] = 0; }
        } catch (e) { 
            console.log(`[!] Error Scryfall en ${setCode}: ${e.message}`);
            evCacheBase[setCode] = 0; 
        }
        await delay(250);
    }
    return evCacheBase;
}

// ============================================================================
// 5. MÓDULO DE DISCOVERY PARAMÉTRICO
// ============================================================================
const DOMINIOS_YA_RASTREADOS = new Set([
    'games-island.eu', 'lichcards.nl', 'manavortex.es', 'magicbarcelona.net', 'bazaarofmagic.eu', 'industria61.com',
    'amazon.es', 'amazon.de', 'amazon.fr', 'amazon.it', 'amazon.nl', 'ebay.es', 'ebay.de', 'cardmarket.com',
]);

async function ejecutarDiscovery(config, apiKey) {
    if (!apiKey) return [];
    console.log(`\n[🔍] Iniciando Discovery paramétrico en UE (Filtro temporal <=${MAX_PRECIO_SOBRE} EUR/sobre)...`);
    
    const oportunidades = [];
    const yaVisto = new Set();
    const setsUnicos = [...new Map(config.map(item => [item.setCode, item])).values()];
    const negKeywords = "-boxbreak -empty -proxy -digital -art -oversized";

    for (const item of setsUnicos) {
        const searchVectors = [
            { query: `MTG "${item.nombre}" Play Booster Box ${negKeywords}`, packQty: 36, type: 'Play Box' },
            { query: `MTG "${item.nombre}" Draft Booster Box ${negKeywords}`, packQty: 36, type: 'Draft Box' },
            { query: `MTG "${item.nombre}" Set Booster Box ${negKeywords}`, packQty: 30, type: 'Set Box' },
            { query: `MTG "${item.nombre}" Bundle ${negKeywords}`, packQty: 9, type: 'Bundle' }
        ];

        for (const vector of searchVectors) {
            try {
                const res = await nodeFetch('https://google.serper.dev/shopping', {
                    method: 'POST',
                    headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ q: vector.query, gl: 'es' })
                });
                
                if (!res.ok) continue;
                const data = await res.json();
                const resultados = data.shopping || [];

                for (const r of resultados) {
                    let dominio;
                    try { dominio = new URL(r.link).hostname.replace(/^www\./, ''); } catch { continue; }

                    const claveDedup = `${dominio}::${item.setCode}::${vector.type}`;
                    if (DOMINIOS_YA_RASTREADOS.has(dominio) || yaVisto.has(claveDedup)) continue;
                    yaVisto.add(claveDedup);

                    const precio = limpiarPrecio(r.price);
                    if (precio < 1 || precio > 1500) continue;

                    const precioSobre = parseFloat((precio * Math.pow(vector.packQty, -1)).toFixed(2));
                    
                    if (precioSobre <= MAX_PRECIO_SOBRE) {
                        oportunidades.push({
                            tienda: dominio,
                            nombreProducto: r.title,
                            tipoEstimado: vector.type,
                            url: r.link,
                            precioTotal: precio,
                            precioSobre: precioSobre,
                            cantidadSobres: vector.packQty
                        });
                        console.log(`[🎯] CHOLLO DISCOVERY: [${dominio}] ${r.title} — ${precio}€ / ${vector.packQty} = ${precioSobre}€/sobre`);
                    }
                }
            } catch (e) { }
            await delay(1000);
        }
    }
    return oportunidades;
}

// ============================================================================
// 6. ORQUESTADOR CORE
// ============================================================================
async function run() {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    let db = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
    const timestamp = new Date().toISOString();

    await actualizarTipoCambio();

    const ultimosPrecios = {};
    db.forEach(item => { ultimosPrecios[item.sku] = item.precioCaja; });

    const evCacheBase = await preCalcularEVs(config);
    const nuevosRegistros = [];

    const itemsPorTienda = config.reduce((acc, item) => {
        if (!acc[item.tienda]) acc[item.tienda] = [];
        acc[item.tienda].push(item);
        return acc;
    }, {});

    const promesasDeTiendas = Object.entries(itemsPorTienda).map(async ([, items]) => {
        for (const item of items) {
            
            const est = ESTRATEGIAS[item.tienda];
            if (!est) continue;

            await delay(Math.floor(Math.random() * 2000) + 1000);

            let targetUrl = item.url;
            let opcionesFetch = { headers: getStealthHeaders(est.tipo) };

            if (est.tipo === 'hostil' && process.env.SCRAPER_API_KEY) {
                targetUrl = `http://api.scraperapi.com/?api_key=${process.env.SCRAPER_API_KEY}&url=${encodeURIComponent(item.url)}&render=true&country_code=es`;
                opcionesFetch = {};
            }

            const html = await fetchConReintentos(targetUrl, opcionesFetch, item.sku, 2);
            if (!html) continue;

            const $ = cheerio.load(html);
            let precio = limpiarPrecio(est.extraerPrecio($));
            if (est.ajusteExtra && precio > 0) precio = est.ajusteExtra(precio);

            if (precio < 1 || precio > 1500) continue;

            const costoEnvio   = est.costoEnvio(precio);
            const total        = parseFloat((precio + costoEnvio).toFixed(2));
            const precioSobre  = parseFloat((total * Math.pow(item.sobres, -1)).toFixed(2));
            const evCaja       = parseFloat(((evCacheBase[item.setCode] || 0) * item.sobres * 0.80).toFixed(2));
            const precioAnterior = ultimosPrecios[item.sku] || precio;
            const pasaFiltro = precioSobre <= MAX_PRECIO_SOBRE;

            nuevosRegistros.push({
                fecha: timestamp, sku: item.sku, nombre: item.nombre,
                precioCaja: precio, precioSobre,
                variacion: parseFloat((precio - precioAnterior).toFixed(2)),
                ev: evCaja, roi: evCaja > 0 ? parseFloat(((evCaja / total - 1) * 100).toFixed(1)) : null,
                envio: costoEnvio, total, pasaFiltro, link: item.url
            });
            
            console.log(`[${pasaFiltro ? '✅' : '⛔'}] ${item.sku}: ${precio}€`);
        }
    });

    await Promise.all(promesasDeTiendas);

    const descubrimientos = await ejecutarDiscovery(config, process.env.SERPER_API_KEY);

    for (const d of descubrimientos) {
        nuevosRegistros.push({
            fecha: timestamp, 
            sku: `[🔍 DISCOVERY]`, 
            nombre: `⚠️ ${d.nombreProducto.substring(0, 45)}...`, 
            precioCaja: d.precioTotal, 
            precioSobre: d.precioSobre,
            variacion: 0,
            ev: "???", 
            roi: null,
            envio: "?", 
            total: d.precioTotal, 
            pasaFiltro: true, 
            link: d.url
        });
    }

    if (nuevosRegistros.length > 0) {
        db.push(...nuevosRegistros);
        db.sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
        fs.writeFileSync(DB_PATH, JSON.stringify(db.slice(-2500), null, 2));
    }

    imprimirResumen(nuevosRegistros, descubrimientos);
}

function imprimirResumen(registros, descubrimientos) {
    console.log('\n' + '═'.repeat(70));
    console.log(`  RESUMEN DEL RUN (FILTRO <= ${MAX_PRECIO_SOBRE} EUR/sobre)`);
    console.log('═'.repeat(70));

    const enFiltro = registros.filter(r => r.pasaFiltro && r.sku !== '[🔍 DISCOVERY]').sort((a, b) => a.precioSobre - b.precioSobre);
    if (enFiltro.length > 0) {
        console.log(`\n🟢 STOCK CATALOGADO RENTABLE (${enFiltro.length}):\n`);
        enFiltro.forEach((r, i) => {
            const roi = r.roi !== null ? ` | ROI EV: ${r.roi}%` : '';
            console.log(`  ${i + 1}. ${r.nombre} @ ${r.precioCaja}EUR -> ${r.precioSobre}EUR/sobre${roi}`);
        });
    }

    if (descubrimientos.length > 0) {
        console.log(`\n🔍 DESCUBRIMIENTOS GOOGLE SHOPPING (${descubrimientos.length}):\n`);
        descubrimientos.sort((a, b) => a.precioSobre - b.precioSobre).forEach((d, i) => {
            console.log(`  ${i + 1}. [${d.tienda}] ${d.nombreProducto}`);
            console.log(`     Tipo: ${d.tipoEstimado} (${d.cantidadSobres} sobres) -> Total: ${d.precioTotal} EUR | Coste/Sobre: ${d.precioSobre} EUR`);
        });
    } else {
        console.log(`\n🔍 Sin nuevos descubrimientos por debajo de ${MAX_PRECIO_SOBRE} EUR/sobre en el mercado libre.`);
    }
    console.log('═'.repeat(70) + '\n');
}

run().catch(err => { console.error('[💥] Error fatal:', err); process.exit(1); });