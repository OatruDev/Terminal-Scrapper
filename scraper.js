const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

// Configuración
const CONFIG_PATH = path.join(__dirname, 'data', 'config.json');
const DB_PATH = path.join(__dirname, 'data', 'historico.json');
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const CHAT_ID = process.env.CHAT_ID;

// Configuración de Axios con Cookies y Headers de Navegador Real
const bot = axios.create({
    timeout: 15000,
    headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache'
    }
});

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

async function obtenerEVSeryfall(setCode) {
    try {
        const res = await axios.get(`https://api.scryfall.com/cards/search?q=set:${setCode}+is:booster`);
        const precios = res.data.data.map(c => parseFloat(c.prices.eur || 0)).filter(p => p > 0);
        if (precios.length === 0) return 0;
        const evSet = calcularEV(precios, 'credit');
        return parseFloat((evSet / (precios.length / 30)).toFixed(2)); 
    } catch (e) {
        return 0;
    }
}

function extraerPrecioHTML($, tienda) {
    let priceText = "";
    
    // 1. Intentar por selectores conocidos
    if (tienda === 'games-island') {
        priceText = $('.product-detail-price').first().text() || $('.price--content').first().text();
    } else if (tienda === 'manavortex') {
        priceText = $('.woocommerce-Price-amount').first().text();
    } else if (tienda === 'lichcards') {
        priceText = $('.price-item--sale').first().text() || $('.price-item--regular').first().text();
    }

    // 2. Si falla, buscar cualquier texto que contenga el símbolo € y números
    if (!priceText || priceText.trim() === "") {
        const bodyText = $('body').text();
        const genericMatch = bodyText.match(/(\d+[\.,]\d{2})\s*€/) || bodyText.match(/€\s*(\d+[\.,]\d{2})/);
        if (genericMatch) priceText = genericMatch[1];
    }

    const match = (priceText || "").match(/(\d+[\.,]\d{2})/);
    if (match) {
        return parseFloat(match[1].replace(',', '.'));
    }
    return 0;
}

async function run() {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
    const timestamp = new Date().toISOString();
    let cambios = false;

    for (const item of config) {
        try {
            console.log(`> Analizando: ${item.nombre} en ${item.tienda}...`);
            
            const res = await bot.get(item.url);
            console.log(`  [HTTP ${res.status}] Conexión establecida.`);
            
            const $ = cheerio.load(res.data);
            let precioCaja = extraerPrecioHTML($, item.tienda);

            if (precioCaja === 0) {
                console.log(`  [!] No se detectó precio en el HTML. Posible bloqueo o cambio de diseño.`);
                continue;
            }

            let envio = item.tienda === 'games-island' ? 15.0 : (item.tienda === 'manavortex' ? 6.0 : (precioCaja >= 50 ? 0 : 8.0));
            const precioSobre = parseFloat((precioCaja / item.sobres).toFixed(2));
            const evCaja = await obtenerEVSeryfall(item.setCode);

            console.log(`  [OK] Precio: ${precioCaja}€ | Sobre: ${precioSobre}€ | EV: ${evCaja}€`);

            if (precioSobre <= 3.33 && evCaja >= precioCaja) {
                if (TELEGRAM_TOKEN && CHAT_ID) {
                    await axios.post(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
                        chat_id: CHAT_ID,
                        text: `🚨 [ALERTA MTG]\n\n${item.nombre}\nCaja: ${precioCaja}€\nSobre: ${precioSobre}€\nEV: ${evCaja}€\nLink: ${item.url}`
                    });
                }
            }

            db.push({ fecha: timestamp, sku: item.sku, nombre: item.nombre, precioSobre, precioCaja, ev: evCaja, envio, link: item.url });
            cambios = true;

        } catch (err) {
            console.error(`  [X] Error en ${item.sku}: ${err.message}`);
        }
    }

    if (cambios) {
        fs.writeFileSync(DB_PATH, JSON.stringify(db.slice(-100), null, 2));
        console.log("> DB actualizada correctamente.");
    } else {
        console.log("> No hubo datos nuevos para guardar.");
    }
}

run();