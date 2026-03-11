const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

// Configuración
const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH = path.join(__dirname, 'data', 'historico.json');
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const CHAT_ID = process.env.CHAT_ID;

// Función para simular un navegador real y evitar bloqueos (CORS/Cloudflare)
const getHeaders = () => ({
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'es-ES,es;q=0.8,en-US;q=0.5,en;q=0.3',
    'Connection': 'keep-alive'
});

// Tu fórmula GEM v4.0 adaptada
function calcularEV(preciosMKM, metodo = 'credit') {
    const lambda = metodo === 'credit' ? 
        { bulk: 0.15, mid: 0.65, chase: 0.75 } : 
        { bulk: 0.10, mid: 0.50, chase: 0.60 };

    let evTotal = 0;
    preciosMKM.forEach(precio => {
        if (precio < 1.00) evTotal += lambda.bulk;
        else if (precio < 10.00) evTotal += (precio * lambda.mid);
        else evTotal += (precio * lambda.chase);
    });
    return evTotal;
}

// Obtener EV desde Scryfall
async function obtenerEVSeryfall(setCode) {
    try {
        const res = await axios.get(`https://api.scryfall.com/cards/search?q=set:${setCode}+is:booster`);
        const precios = res.data.data.map(c => parseFloat(c.prices.eur || 0)).filter(p => p > 0);
        if (precios.length === 0) return 0; // Si el set no tiene precios aún
        
        const evSet = calcularEV(precios, 'credit');
        // EV aproximado por caja (simplificación: EV del set ajustado por la rareza y cantidad de sobres)
        return parseFloat((evSet / (precios.length / 30)).toFixed(2)); 
    } catch (e) {
        console.error(`[!] Error Scryfall para ${setCode}:`, e.message);
        return 0;
    }
}

// Motor de extracción de precios HTML
function extraerPrecioHTML($, tienda) {
    let priceText = "";
    
    if (tienda === 'games-island') {
        // Intenta buscar el meta tag (más exacto) o el texto visual
        priceText = $('meta[itemprop="price"]').attr('content') || $('.product-detail-price').text() || $('.price--content').text();
    } else if (tienda === 'manavortex') {
        priceText = $('.woocommerce-Price-amount bdi').first().text() || $('.price').first().text();
    } else if (tienda === 'lichcards') {
        priceText = $('.price-item--sale').first().text() || $('.price-item--regular').first().text() || $('.price').first().text();
    }

    // Buscamos un número con formato 115,00 o 115.00
    const match = (priceText || "").match(/(\d+[\.,]\d{2})/);
    if (match) {
        return parseFloat(match[1].replace(',', '.'));
    }
    return 0;
}

// Scraper principal
async function run() {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
    const timestamp = new Date().toISOString();

    for (const item of config) {
        try {
            console.log(`> Analizando: ${item.nombre} en ${item.tienda}...`);
            
            // 1. Scraping de la tienda real
            const res = await axios.get(item.url, { headers: getHeaders() });
            const $ = cheerio.load(res.data);
            
            let precioCaja = extraerPrecioHTML($, item.tienda);
            let envio = 0;

            if (precioCaja === 0) {
                console.error(`[X] No se pudo extraer el precio de ${item.url}. Revisa los selectores.`);
                continue; // Saltamos este producto si falla
            }

            // Lógica de envíos
            if (item.tienda === 'games-island') envio = 15.00;
            else if (item.tienda === 'manavortex') envio = 6.00;
            else if (item.tienda === 'lichcards') envio = precioCaja >= 50 ? 0 : 8.00;

            // 2. Cálculos
            const precioSobre = parseFloat((precioCaja / item.sobres).toFixed(2));
            const evCaja = await obtenerEVSeryfall(item.setCode);

            console.log(`  - Caja: ${precioCaja}€ | Sobre: ${precioSobre}€ | EV: ${evCaja}€`);

            // 3. Evaluar Alarma (EV adecuado y precio sobre <= 3.33)
            if (precioSobre <= 3.33 && evCaja >= precioCaja) {
                const msj = `🚨 [ALERTA MTG]\n\nProducto: ${item.nombre}\nCaja: ${precioCaja}€\nSobre: ${precioSobre}€\nEV: ${evCaja}€\nLink: ${item.url}`;
                if (TELEGRAM_TOKEN && CHAT_ID) {
                    await axios.post(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
                        chat_id: CHAT_ID, text: msj
                    });
                }
                console.log("  [!] ¡Alarma disparada a Telegram!");
            }

            // 4. Guardar en DB
            db.push({
                fecha: timestamp,
                sku: item.sku,
                nombre: item.nombre,
                precioSobre: precioSobre,
                precioCaja: precioCaja,
                ev: evCaja,
                envio: envio,
                link: item.url
            });

        } catch (err) {
            console.error(`[X] Error crítico procesando ${item.sku}:`, err.message);
        }
    }

    // Mantener solo los últimos 100 registros para no saturar el archivo
    const dbLimpia = db.slice(-100);
    fs.writeFileSync(DB_PATH, JSON.stringify(dbLimpia, null, 2));
    console.log("> Scraping finalizado y DB actualizada.");
}

run();