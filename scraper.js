const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH = path.join(__dirname, 'data', 'historico.json');

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// ============================================================================
// 1. CONFIGURACIÓN Y ESTRATEGIAS DE TIENDAS (STRATEGY PATTERN)
// ============================================================================
const ESTRATEGIAS = {
    'games-island': {
        tipo: 'hostil',
        costoEnvio: () => 15.00,
        extraerPrecio: ($) => $('meta[property="product:price:amount"]').attr('content') || $('.product-detail-price').first().text()
    },
    'itaca': {
        tipo: 'hostil',
        costoEnvio: () => 4.25,
        extraerPrecio: ($) => $('.current-price').first().text() || $('.price').first().text()
    },
    'lichcards': {
        tipo: 'amigable',
        costoEnvio: (precio) => precio >= 50 ? 0 : 6.00,
        extraerPrecio: ($) => $('meta[property="og:price:amount"]').attr('content') || $('.price-item--sale').first().text() || $('.price-item--regular').first().text()
    },
    'manavortex': {
        tipo: 'amigable',
        costoEnvio: () => 5.95,
        extraerPrecio: ($) => {
            let p = $('.summary.entry-summary .price').first();
            if (p.length === 0) p = $('.product .price').first();
            return p.text();
        }
    },
    'magicbarcelona': {
        tipo: 'amigable',
        costoEnvio: () => 5.95,
        extraerPrecio: ($) => {
            let p = $('.summary.entry-summary .price').first();
            if (p.length === 0) p = $('.product .price').first();
            return p.text();
        }
    },
    'bazaarofmagic': {
        tipo: 'amigable',
        costoEnvio: () => 9.95,
        extraerPrecio: ($) => $('meta[itemprop="price"]').attr('content') || $('.price').first().text()
    }
};

// ============================================================================
// 2. MOTORES AUXILIARES (SCRYFALL, HEADERS, LIMPIEZA)
// ============================================================================
function aplicarGEM(precioUsd) {
    if (!precioUsd || precioUsd <= 0) return 0.10;
    if (precioUsd < 1.00) return 0.15;
    if (precioUsd < 10.00) return precioUsd * 0.65;
    return precioUsd * 0.75;
}

// Pre-calcula el EV base (por sobre) de todos los sets necesarios de golpe
async function preCalcularEVs(config) {
    const evCacheBase = {};
    const setsUnicos = [...new Set(config.map(item => item.setCode))];

    console.log(`[+] Pre-calculando EV para ${setsUnicos.length} colecciones...`);
    
    for (const setCode of setsUnicos) {
        let cards = [];
        let url = `https://api.scryfall.com/cards/search?q=set:${setCode}+(rarity:r+OR+rarity:m)+-is:promo+-is:extra`;
        
        try {
            while (url) {
                const res = await fetch(url);
                if (!res.ok) break;
                const data = await res.json();
                if (data.data) cards.push(...data.data);
                url = data.has_more ? data.next_page : null;
                if (url) await delay(100);
            }

            if (cards.length > 0) {
                const rares = cards.filter(c => c.rarity === 'rare').map(c => parseFloat(c.prices.usd || 0));
                const mythics = cards.filter(c => c.rarity === 'mythic').map(c => parseFloat(c.prices.usd || 0));
                const avgRare = rares.length > 0 ? rares.reduce((a, b) => a + aplicarGEM(b), 0) / rares.length : 0;
                const avgMythic = mythics.length > 0 ? mythics.reduce((a, b) => a + aplicarGEM(b), 0) / mythics.length : 0;
                
                // Guardamos el EV de un "Slot Raro" estándar para este set
                evCacheBase[setCode] = (avgRare * 0.875) + (avgMythic * 0.125);
            } else {
                evCacheBase[setCode] = 0;
            }
        } catch (e) {
            console.error(`[!] Error obteniendo datos de Scryfall para ${setCode}: ${e.message}`);
            evCacheBase[setCode] = 0;
        }
        await delay(200); // Pausa de cortesía entre sets
    }
    return evCacheBase;
}

function getStealthHeaders(tipo) {
    const humanAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';
    const botAgent = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

    if (tipo === 'hostil') {
        return {
            'User-Agent': humanAgent,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
            'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
            'sec-ch-ua': '"Not(A:Brand";v="99", "Google Chrome";v="133", "Chromium";v="133"',
            'sec-ch-ua-mobile': '?0',
            'sec-ch-ua-platform': '"Windows"',
            'sec-fetch-dest': 'document',
            'sec-fetch-mode': 'navigate',
            'sec-fetch-site': 'none',
            'sec-fetch-user': '?1',
            'upgrade-insecure-requests': '1'
        };
    }
    return { 'User-Agent': botAgent, 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9' };
}

function limpiarPrecio(rawPrice, $) {
    let precio = 0;
    // Se añade .toString() por seguridad en caso de que cheerio devuelva un objeto no serializable
    const priceMatches = (rawPrice || "").toString().match(/\d+[\.,]\d{2}/g);
    if (priceMatches && priceMatches.length > 0) {
        precio = parseFloat(priceMatches[priceMatches.length - 1].replace(',', '.'));
    } else {
        precio = parseFloat((rawPrice || "").toString().replace(/[^\d,.]/g, '').replace(',', '.')) || 0;
    }

    if (precio <= 0) {
        const metaPrice = $('meta[property="product:price:amount"]').attr('content') || $('meta[itemprop="price"]').attr('content');
        precio = parseFloat(metaPrice) || 0;
    }
    return precio;
}

function shuffle(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}

// ============================================================================
// 3. FLUJO PRINCIPAL REFACTORIZADO
// ============================================================================
async function run() {
    const originalConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    const config = shuffle([...originalConfig]); 
    let db = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
    const timestamp = new Date().toISOString();
    let nuevosDatos = false;

    // 1. Pre-cargar el EV de Scryfall (Optimización)
    const evCacheBase = await preCalcularEVs(config);

    // 2. Mapa de precios anteriores
    const ultimosPrecios = {};
    db.forEach(item => { ultimosPrecios[item.sku] = item.precioCaja; });

    // 3. Ejecución Secuencial Sigilosa
    for (const item of config) {
        try {
            const estrategia = ESTRATEGIAS[item.tienda];
            if (!estrategia) {
                console.error(`[!] No hay estrategia definida para la tienda: ${item.tienda}`);
                continue;
            }

            const waitTime = Math.floor(Math.random() * 3000) + 2000;
            await delay(waitTime);

            let targetUrl = item.url;
            let opcionesFetch = { headers: getStealthHeaders(estrategia.tipo) };

            // Redirección de tiendas hostiles a través de ScraperAPI
            if (estrategia.tipo === 'hostil') {
                const apiKey = process.env.SCRAPER_API_KEY;
                if (!apiKey) {
                    console.log(`[!] API Key no encontrada. Saltando tienda hostil: ${item.tienda}`);
                    continue;
                }
                
                // Añadido country_code=es para forzar IP de España
                targetUrl = `http://api.scraperapi.com/?api_key=${apiKey}&url=${encodeURIComponent(item.url)}&render=true&country_code=es`;
                opcionesFetch = {}; // ScraperAPI pone las cabeceras por nosotros
            }

            const response = await fetch(targetUrl, opcionesFetch);

            if (!response.ok) {
                console.log(`[!] Bloqueo HTTP ${response.status} en ${item.tienda} (${item.sku}).`);
                continue;
            }

            const html = await response.text();
            const $ = cheerio.load(html);
            
            // Extracción usando el patrón de estrategia
            const rawPrice = estrategia.extraerPrecio($);
            const precioCaja = limpiarPrecio(rawPrice, $);

            // Validación de Cordura (Sanity Check) y Volcado de Debug
            if (precioCaja < 10 || precioCaja > 1000) {
                console.log(`[!] Precio anómalo (${precioCaja}€) ignorado en ${item.sku}.`);
                if (precioCaja === 0 && estrategia.tipo === 'hostil') {
                    console.log(`[DEBUG] HTML recibido para ${item.sku}:`, $.html().substring(0, 500));
                }
                continue;
            }

            // Cálculos Finales
            const evCaja = parseFloat(((evCacheBase[item.setCode] || 0) * item.sobres * 0.80).toFixed(2));
            const precioSobre = parseFloat((precioCaja / item.sobres).toFixed(2));
            const precioAnterior = ultimosPrecios[item.sku] || precioCaja;
            const variacion = parseFloat((precioCaja - precioAnterior).toFixed(2));
            const envio = estrategia.costoEnvio(precioCaja);
            const total = parseFloat((precioCaja + envio).toFixed(2));

            db.push({ fecha: timestamp, sku: item.sku, nombre: item.nombre, precioCaja, precioSobre, variacion, ev: evCaja, envio, total, link: item.url });
            nuevosDatos = true;
            console.log(`[OK] ${item.sku} procesado.`);

        } catch (err) { 
            console.error(`[X] Error en ${item.sku}: ${err.message}`); 
        }
    }
    
    if (nuevosDatos) fs.writeFileSync(DB_PATH, JSON.stringify(db.slice(-1000), null, 2));
}
run();