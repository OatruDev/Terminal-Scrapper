const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

// Configuración de rutas
const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH = path.join(__dirname, 'data', 'historico.json');
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const CHAT_ID = process.env.CHAT_ID;

// Cliente Axios con cabeceras de alta fidelidad
const client = axios.create({
    timeout: 20000,
    headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
        'sec-ch-ua': '"Chromium";v="122", "Not(A:Brand";v="24", "Google Chrome";v="122"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"Windows"',
        'Upgrade-Insecure-Requests': '1'
    }
});

function calcularEV(preciosMKM, metodo = 'credit') {
    const lambda = metodo === 'credit' ? { bulk: 0.15, mid: 0.65, chase: 0.75 } : { bulk: 0.10, mid: 0.50, chase: 0.60 };
    let evTotal = 0;
    preciosMKM.forEach(precio => {
        if (precio < 1.00) evTotal += lambda.bulk;
        else if (precio < 10.00) evTotal += (precio * lambda.mid);
        else evTotal += (precio * lambda.chase);
    });
    return evTotal;
}

async function obtenerEVSeryfall(setCode) {
    try {
        const res = await axios.get(`https://api.scryfall.com/cards/search?q=set:${setCode}+is:booster`);
        const precios = res.data.data.map(c => parseFloat(c.prices.eur || 0)).filter(p => p > 0);
        if (precios.length === 0) return 0;
        const evSet = calcularEV(precios, 'credit');
        return parseFloat((evSet / (precios.length / 30)).toFixed(2));
    } catch (e) { return 0; }
}

function extraerPrecio($, tienda) {
    let rawPrice = "";

    if (tienda === 'games-island') {
        // Buscamos en el meta tag (invisible pero suele estar siempre)
        rawPrice = $('meta[itemprop="price"]').attr('content') || 
                   $('.product-detail-price').first().text() || 
                   $('.price--content').first().text();
    } else if (tienda === 'manavortex') {
        rawPrice = $('.woocommerce-Price-amount bdi').first().text();
    } else if (tienda === 'lichcards') {
        rawPrice = $('.price-item--sale').first().text() || $('.price-item--regular').first().text();
    }

    // Si sigue vacío, buscamos el símbolo € en cualquier parte
    if (!rawPrice) {
        const found = $('body').text().match(/(\d+[\.,]\d{2})\s*€/);
        if (found) rawPrice = found[1];
    }

    // Limpieza total del string: quitamos todo lo que no sea número, coma o punto
    const cleanNumber = (rawPrice || "").replace(/[^\d,.]/g, '').replace(',', '.');
    return parseFloat(cleanNumber) || 0;
}

async function run() {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    let db = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
    const timestamp = new Date().toISOString();
    let nuevosDatos = false;

    for (const item of config) {
        try {
            console.log(`> Scrapeando: ${item.nombre}...`);
            const response = await client.get(item.url);
            const $ = cheerio.load(response.data);
            
            const precioCaja = extraerPrecio($, item.tienda);
            if (precioCaja <= 0) {
                console.log(`  [!] Error: Precio no encontrado en ${item.tienda}.`);
                continue;
            }

            const evCaja = await obtenerEVSeryfall(item.setCode);
            const precioSobre = parseFloat((precioCaja / item.sobres).toFixed(2));
            const envio = item.tienda === 'games-island' ? 15.0 : 6.0;

            console.log(`  [OK] Caja: ${precioCaja}€ | Sobre: ${precioSobre}€`);

            db.push({
                fecha: timestamp,
                sku: item.sku,
                nombre: item.nombre,
                precioSobre,
                precioCaja,
                ev: evCaja,
                envio,
                link: item.url
            });
            nuevosDatos = true;

        } catch (err) {
            console.error(`  [X] Fallo en ${item.sku}: ${err.message}`);
        }
    }

    if (nuevosDatos) {
        fs.writeFileSync(DB_PATH, JSON.stringify(db.slice(-100), null, 2));
        console.log("> Fin del proceso: Datos guardados.");
    }
}

run();